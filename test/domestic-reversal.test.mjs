import test from 'node:test';
import assert from 'node:assert/strict';
import { initialState } from '../server/engine.mjs';
import { upgradePaper, executePaper } from '../server/paper-model.mjs';
import { scan } from '../server/toss.mjs';
import { enableAdaptive } from '../server/adaptive-strategy.mjs';
import { enableDomesticReversal, dailyReversalMetrics, reversalMetrics, reversalCanEnter, reversalDecisionWindow, attachReversalPosition, manageReversalPosition, refreshReversalDaily } from '../server/domestic-reversal.mjs';
const start=Date.parse('2026-12-03T09:00:00+09:00'),now=start+35*60000;
const dates=['2026-11-25','2026-11-26','2026-11-27','2026-11-30','2026-12-01','2026-12-02'];
function series(closes=[110,108,106,104,102,100]){return {candles:closes.map((close,i)=>({timestamp:dates[i]+'T00:00:00+09:00',currency:'KRW',openPrice:String(close),highPrice:String(close+5),lowPrice:String(close-5),closePrice:String(close),volume:'100000'}))};}
function state(){const s=upgradePaper(initialState(),'KR',start);s.calendar={date:'2026-12-03',result:{today:{date:'2026-12-03',integrated:{regularMarket:{startTime:new Date(start).toISOString(),singlePriceAuctionStartTime:new Date(start+380*60000).toISOString()}}},previousBusinessDay:{date:'2026-12-02'}}};enableDomesticReversal(s,'KR',now);for(const sym of ['069500','A','B','C'])s.domesticReversal.assets[sym]=dailyReversalMetrics(series(),'2026-12-03','2026-12-02');return s;}
function ctx(symbols=['A','B','C'],price=100){return {market:'KR',now,regularStart:start,regularEnd:start+380*60000,
  quotes:new Map(symbols.map(s=>[s,{price,time:now}])),books:new Map(symbols.map(s=>[s,{currency:'KRW',timestamp:new Date(now).toISOString(),asks:[{price:String(price),volume:'1000000'}],bids:[{price:String(price*.999),volume:'1000000'}]}])),reasonFor:()=>'+5% old exit',
  candidates:symbols.map(symbol=>({symbol,name:symbol,type:'주식',reason:'new model',validPrice:()=>true}))};}
test('migration preserves ledger, cash, holdings and loss latch; replaces old BUY/target only, is KR-only/idempotent',()=>{
  const s=upgradePaper(initialState(),'KR',start);s.positions=[{symbol:'A',quantity:3,entry:100,price:99,entryTime:start-86400000,costKrw:300,adaptive:{stopPrice:97}}];s.trades=[{id:'old',side:'BUY'}];s.riskSession={paused:true,baseline:123};
  s.paperOrders=[{side:'BUY',status:'PARTIAL_FILLED'},{side:'SELL',executionStyle:'RESTING_TAKE_PROFIT',status:'PENDING'},{side:'SELL',executionStyle:'MARKETABLE_LIMIT',status:'PENDING'}];enableAdaptive(s,start);s.paperOrders[0].status='PARTIAL_FILLED';
  const before=structuredClone({cash:s.cash,trades:s.trades,cost:s.positions[0].costKrw,risk:s.riskSession});
  assert.equal(enableDomesticReversal(s,'US',now),false);assert.equal(enableDomesticReversal(s,'KR',now),true);assert.equal(enableAdaptive(s,now),false);
  assert.deepEqual({cash:s.cash,trades:s.trades,cost:s.positions[0].costKrw,risk:s.riskSession},before);assert.deepEqual(s.paperOrders.map(o=>o.status),['CANCELED','CANCELED','PENDING']);assert.equal(s.adaptiveStrategy.enabled,false);assert.equal(enableDomesticReversal(s,'KR',now),false);
});
test('simple RSI5 and TR include overnight gaps; current/future bars excluded; stale/corrupt/currency gaps fail closed',()=>{
  const raw=series(),m=dailyReversalMetrics(raw,'2026-12-03','2026-12-02');assert.equal(m.rsi,0);assert.equal(m.average,104);assert.equal(m.atr,10);
  raw.candles.push({...raw.candles[0],timestamp:'2026-12-03T00:00:00+09:00',closePrice:'100000'});assert.deepEqual(dailyReversalMetrics(raw,'2026-12-03','2026-12-02'),m);
  const gap=series([200,100,98,96,94,92]);assert.equal(dailyReversalMetrics(gap,'2026-12-03','2026-12-02').atr,29);
  assert.equal(dailyReversalMetrics(series(),'2026-12-03','2026-12-01'),null);
  const bad=series();bad.candles[0].currency='USD';assert.equal(dailyReversalMetrics(bad,'2026-12-03','2026-12-02'),null);
  const s=state();s.domesticReversal.assets.A.sampleDates=['missing'];assert.equal(reversalMetrics(s,'A',now),null);
});
test('decision remains available throughout the regular session; never pre/after or without daily history',()=>{
  const s=state();assert.ok(reversalCanEnter(s,'A',now));assert.equal(reversalCanEnter(s,'A',start+30*60000),true);assert.equal(reversalDecisionWindow(s,start+37*60000),true);
  s.calendar.result.today.integrated.regularMarket.startTime=new Date(start+3600000).toISOString();assert.equal(reversalCanEnter(s,'A',now),false);assert.ok(reversalCanEnter(s,'A',now+3600000));delete s.domesticReversal.assets.A;assert.equal(reversalCanEnter(s,'A',now+3600000),false);
});
test('ATR is frozen at first actual fill, may exceed 7%; partial average change never lowers established stop',()=>{
  const s=state(),p={symbol:'A',entryPrice:100};const r=attachReversalPosition(s,p,now);assert.equal(r.stopPct,10);assert.equal(r.stopPrice,90);
  s.domesticReversal.assets.A.atr=1;attachReversalPosition(s,p,now+1);assert.equal(r.stopPrice,90);p.entryPrice=110;attachReversalPosition(s,p,now+2);assert.equal(r.stopPrice,99);p.entryPrice=90;attachReversalPosition(s,p,now+3);assert.equal(r.stopPrice,99);
});
test('no fixed target or legacy trend exits; fresh stop preempts MA recovery and persists through partial exits',()=>{
  const s=state(),p={symbol:'A',entryPrice:100,entryTime:now};assert.equal(manageReversalPosition(s,p,{price:108},now),null);s.domesticReversal.assets.A.close=110;
  assert.match(manageReversalPosition(s,p,{price:89},now),/손절/);assert.match(manageReversalPosition(s,p,{price:120},now+1),/손절/);
  const q={symbol:'B',entryPrice:100,entryTime:now};s.domesticReversal.assets.B.close=104;assert.match(manageReversalPosition(s,q,{price:103},now),/5일선 회복/);
  assert.match(manageReversalPosition(s,q,{price:89},now+5000),/손절/,'stop supersedes an earlier signal liquidation');
});
test('max holding/cooldown count exchange trading sessions including holidays, not elapsed calendar days',()=>{
  const s=state(),p={symbol:'A',entryPrice:100,entryTime:Date.parse('2026-11-26T09:35:00+09:00')};assert.match(manageReversalPosition(s,p,{price:100},now),/5거래일/);
  s.trades=[{symbol:'B',side:'SELL',time:p.entryTime,reason:'손절'}];assert.equal(reversalCanEnter(s,'B',now),false);s.trades[0].time=Date.parse('2026-11-25T09:35:00+09:00');assert.equal(reversalCanEnter(s,'B',now),true);
});
test('domestic reversal permits more than 50% allocation, retains costs/reserves and no averaging; retired day-loss pause does not block',()=>{
  const s=state();executePaper(s,ctx());assert.ok(s.positions[0].costKrw>5000000);assert.ok(s.positions.every(p=>p.reversal.stopPct>7));assert.ok(s.cash>=0);assert.equal(s.paperOrders.some(o=>o.executionStyle==='RESTING_TAKE_PROFIT'),false);
  const quantities=s.positions.map(p=>p.quantity);executePaper(s,{...ctx(),now:now+5000,monitor:true});assert.deepEqual(s.positions.map(p=>p.quantity),quantities);
  const paused=state();paused.riskSession={start,baseline:10000000,paused:true};executePaper(paused,ctx());assert.ok(paused.positions.length>0);assert.equal(paused.riskSession.paused,false);
});
test('allocation migration preserves frozen ATR, caches, decisions, all orders, cash and ledger, and runs once',()=>{
  const s=state();s.positions=[{symbol:'A',quantity:10,entry:100,price:100,reversal:{stopPct:10,stopPrice:90,frozenAt:now}}];
  s.paperOrders=[{side:'BUY',status:'PARTIAL_FILLED',quantity:100,filledQuantity:2},{side:'SELL',status:'PENDING'}];s.riskSession={start,baseline:10000000,paused:true};s.domesticReversal.lastDecision={date:'2026-12-03',signals:3};
  delete s.domesticReversal.allocationVersion;s.capitalRisk.maxPositions=2;
  const preserved=JSON.stringify({cash:s.cash,trades:s.trades,positions:s.positions,orders:s.paperOrders,risk:s.riskSession,assets:s.domesticReversal.assets,decision:s.domesticReversal.lastDecision});
  const count=s.versions.length;assert.equal(enableDomesticReversal(s,'KR',now+1),true);assert.equal(s.capitalRisk.maxPositions,20);assert.equal(s.versions.length,count+1);
  assert.equal(JSON.stringify({cash:s.cash,trades:s.trades,positions:s.positions,orders:s.paperOrders,risk:s.riskSession,assets:s.domesticReversal.assets,decision:s.domesticReversal.lastDecision}),preserved);assert.equal(enableDomesticReversal(s,'KR',now+2),false);
});
test('domestic reversal allows twentieth stock and caps both reserved symbols and actual fills at twenty',()=>{
  const s=state();const held=Array.from({length:19},(_,i)=>'H'+i);
  s.positions=held.map(symbol=>({symbol,name:symbol,type:'주식',quantity:1,entry:100,entryPrice:100,price:100,quoteTime:now,costKrw:100,nativeCost:100,entryTime:now}));s.cash-=1900;
  const c=ctx([...held,'A','B']);c.candidates=c.candidates.filter(p=>['A','B'].includes(p.symbol));executePaper(s,c);
  assert.equal(s.positions.length,20);assert.ok(s.positions.some(p=>p.symbol==='A'));assert.equal(s.paperOrders.some(o=>o.symbol==='B'),false);
  // A stale competing pending BUY may not produce a twenty-first holding.
  const buy=s.paperOrders.find(o=>o.side==='BUY');s.paperOrders.push({...buy,id:'overflow',symbol:'B',quantity:1,filledQuantity:0,status:'PENDING',createdAt:now});
  executePaper(s,{...c,now:now+5000,monitor:true,candidates:[]});assert.equal(s.positions.length,20);assert.equal(s.trades.some(t=>t.symbol==='B'),false);assert.ok(s.cash>=0);
});
test('fresh bids execute adopted stop while stale books defer; unfilled liquidation keeps its reason',()=>{
  const s=state();s.positions=[{symbol:'A',name:'A',type:'주식',quantity:10,entryPrice:100,entry:100,price:100,costKrw:1000,nativeCost:1000,entryTime:now,quoteTime:now}];s.cash-=1000;
  const c=ctx(['A'],89);executePaper(s,{...c,candidates:[],monitor:true,books:new Map()});assert.equal(s.positions.length,1);assert.match(s.paperOrders.at(-1).reason,/손절/);
  executePaper(s,{...c,candidates:[],monitor:true,now:now+5000});assert.equal(s.positions.length,0);assert.match(s.trades.at(-1).reason,/손절/);
});
test('MA liquidation remainder becomes a recorded stop after a later drop, without duplicating sell quantities',()=>{
  const s=state();s.positions=[{symbol:'A',name:'A',type:'주식',quantity:10,entryPrice:100,entry:100,price:100,costKrw:1000,nativeCost:1000,entryTime:now,quoteTime:now}];s.cash-=1000;s.domesticReversal.assets.A.close=110;
  executePaper(s,{...ctx(['A'],103),candidates:[],monitor:true,books:new Map()});const order=s.paperOrders.at(-1);assert.match(order.reason,/5일선/);
  executePaper(s,{...ctx(['A'],89),candidates:[],monitor:true,now:now+5000});
  assert.equal(s.paperOrders.length,1);assert.match(order.previousReason,/5일선/);assert.match(s.trades.at(-1).reason,/손절/);assert.equal(s.positions.length,0);assert.equal(reversalCanEnter(s,'A',now+5000),false);
});
test('daily refresh uses existing client bounded reads, prioritizes held data and never emits real orders',async()=>{
  const s=state();s.domesticReversal.assets={};s.positions=[{symbol:'B',entryPrice:100}];s.universe={stocks:Array.from({length:100},(_,i)=>({symbol:'S'+i}))};const calls=[];
  await refreshReversalDaily(s,{requests:0,get:async(path,args)=>{assert.equal(path,'candles');assert.equal(args.interval,'1d');assert.ok(args.before.startsWith('2026-12-03'));calls.push(args.symbol);return series();}},'2026-12-03',now,{limit:12});
  assert.equal(calls.length,12);assert.deepEqual(calls.slice(0,2),['069500','B']);assert.ok(reversalMetrics(s,'B',now));
  assert.equal(s.positions[0].reversal.stopPct,10,'adopt existing holding once its prior daily ATR is confirmed');
});
test('production scan replaces momentum shortlist for ordinary stocks and reevaluates repeated scheduled entries on the same day',async t=>{
  t.mock.method(Date,'now',()=>now);const s=state();s.universe={date:'2026-12-03',stocks:['A','B','C'].map(symbol=>({symbol,name:symbol,type:'주식'}))};
  s.scans=[{news:{until:start,sources:[{},{}]}}];
  const calls=[],client={requests:0,missing:new Set(),async get(path,args={}){
    calls.push(path);this.requests++;
    if(path==='prices')return args.symbols.split(',').map(symbol=>({symbol,currency:'KRW',lastPrice:'100',timestamp:new Date(now).toISOString()}));
    if(path==='orderbook')return ctx(['A']).books.get('A');
    if(path.endsWith('/warnings'))return [];
    if(path==='price-limits')return {timestamp:new Date(now).toISOString(),lowerLimitPrice:'70',upperLimitPrice:'130'};
    if(path==='rankings')return {rankedAt:new Date(now).toISOString(),rankings:[]};
    if(path==='market-indicators/prices')return [];
    if(path==='candles')return series();
    if(path.endsWith('/investor-trading'))return {records:[]};
    return null;
  }};
  const slot={date:'2026-12-03',hour:9,minute:35,id:'2026-12-03T09:35'};
  await scan(s,slot,client,now);assert.equal(s.positions.length,1);assert.ok(s.positions[0].costKrw>5000000);assert.ok(s.trades.every(t=>t.reason.includes('전일 RSI5')));assert.equal(s.domesticReversal.lastDecision.signals,3);
  assert.equal(calls.some(p=>p.includes('orders')),false);
  // A prior decision on this date does not exhaust subsequent regular scans.
  s.positions=[];s.paperOrders=[];s.cash=10000000;client.requests=0;
  await scan(s,slot,client,now);assert.ok(s.positions.length>0);
  // Event/manual scans do not introduce another entry strategy.
  s.positions=[];s.paperOrders=[];s.cash=10000000;await scan(s,{...slot,event:true},client,now);assert.equal(s.positions.length,0);
});
