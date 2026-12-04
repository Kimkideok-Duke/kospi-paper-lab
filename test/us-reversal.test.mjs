import test from 'node:test';
import assert from 'node:assert/strict';
import {initialUsState,usLocalTime,executeUs} from '../server/us-engine.mjs';
import {initialState} from '../server/engine.mjs';
import {upgradePaper} from '../server/paper-model.mjs';
import {enableUsReversal} from '../server/us-reversal.mjs';
import {enableAdaptive} from '../server/adaptive-strategy.mjs';
import {dailyReversalMetrics,reversalCanEnter,reversalDecisionWindow,reversalMetrics,manageReversalPosition,refreshReversalDaily} from '../server/domestic-reversal.mjs';
import {scanUs} from '../server/us-paper.mjs';
const date='2026-12-02',start=usLocalTime(date,'09:30'),now=usLocalTime(date,'10:05');
const dates=['2026-11-23','2026-11-24','2026-11-25','2026-11-27','2026-11-30','2026-12-01'];
function bars(){return {candles:dates.map((d,i)=>{const c=110-i*2;return {timestamp:new Date(usLocalTime(d,'00:00')).toISOString(),currency:'USD',openPrice:String(c),highPrice:String(c+5),lowPrice:String(c-5),closePrice:String(c),volume:'100000'};})};}
function state(){const s=upgradePaper(initialUsState(),'US',start);s.calendar={date,result:{today:{date,regularMarket:{startTime:new Date(start).toISOString(),endTime:new Date(usLocalTime(date,'16:00')).toISOString()}},previousBusinessDay:{date:'2026-12-01'}}};enableUsReversal(s,'US',now);for(const symbol of ['SPY','AAPL','MSFT','AMZN'])s.usReversal.assets[symbol]=dailyReversalMetrics(bars(),date,'2026-12-01',{market:'US'});return s;}
const fx={rate:1500,from:now-1000,until:now+60000};
function context(price=100){return {now,slot:{date,regularStart:start,regularEnd:usLocalTime(date,'16:00'),sessionKind:'REGULAR'},fx,quotes:new Map([['AAPL',{price,time:now}]]),books:new Map([['AAPL',{currency:'USD',timestamp:new Date(now).toISOString(),asks:[{price:String(price),volume:'1000000'}],bids:[{price:String(price-.01),volume:'1000000'}]}]]),candidates:[{symbol:'AAPL',name:'Apple',type:'주식',reason:'US reversal',validPrice:()=>true}]};}
test('US execution never charges domestic transaction tax from a legacy pending order or reintroduced config',()=>{
 const s=state();s.paperModel.config.taxBps=20;executeUs(s,context());
 const p=s.positions[0],historic=structuredClone(s.trades);
 s.paperOrders.push({id:'legacy-tax',symbol:p.symbol,name:p.name,type:p.type,side:'SELL',quantity:p.quantity,filledQuantity:0,status:'PENDING',reference:100,limitPrice:80,executionStyle:'MARKETABLE_LIMIT',createdAt:now,expiresAt:now+60000,reason:'기존 보호 매도',config:{...s.paperModel.config,taxBps:20}});
 const sold=executeUs(s,{...context(89),now:now+10000,monitor:true,candidates:[]});
 assert.ok(sold.length);assert.ok(sold.every(t=>t.costs.transactionTax===0));assert.equal(s.costs.transactionTax,0);assert.deepEqual(s.trades.slice(0,historic.length),historic);
});
test('US migration preserves account and FX/risk history, adopts USD protection and corrects only future simulated tax',()=>{
  const s=upgradePaper(initialUsState(),'US',start);enableAdaptive(s,start);s.paperModel.config.taxBps=20;s.trades=[{side:'SELL',costs:{transactionTax:123}}];s.fx={rate:1400};s.riskSession={baseline:10000000,paused:true};
  s.positions=[{symbol:'AAPL',quantity:3,entryUsd:100,entry:140000,costKrw:420000,valueKrw:450000,adaptive:{stopPrice:97}}];s.paperOrders=[{side:'BUY',status:'PARTIAL_FILLED'},{side:'SELL',status:'PENDING',executionStyle:'RESTING_TAKE_PROFIT'},{side:'SELL',status:'PENDING',executionStyle:'MARKETABLE_LIMIT',config:{...s.paperModel.config}}];
  const snapshot=JSON.stringify({cash:s.cash,trades:s.trades,fx:s.fx,risk:s.riskSession});assert.equal(enableUsReversal(s,'KR',now),false);assert.equal(enableUsReversal(s,'US',now),true);
  assert.equal(JSON.stringify({cash:s.cash,trades:s.trades,fx:s.fx,risk:s.riskSession}),snapshot);assert.equal(s.positions[0].reversal.temporaryStop,97);assert.equal(s.positions[0].entry,140000);assert.equal(s.paperModel.config.taxBps,0);assert.equal(s.paperOrders[2].config.taxBps,0);assert.equal(s.trades[0].costs.transactionTax,123);assert.deepEqual(s.paperOrders.map(o=>o.status),['CANCELED','CANCELED','PENDING']);assert.equal(enableAdaptive(s,now),false);assert.equal(enableUsReversal(s,'US',now+1),false);
  const kr=upgradePaper(initialState(),'KR',start),before=JSON.stringify(kr);assert.equal(enableUsReversal(kr,'KR',now),false);assert.equal(JSON.stringify(kr),before);
});
test('US decision uses New York date across Korean midnight, DST, early closes and missing/currency-invalid history',()=>{
  const s=state();assert.equal(new Date(now+9*3600000).toISOString().slice(0,10),'2026-12-03');assert.ok(reversalCanEnter(s,'AAPL',now));assert.equal(reversalCanEnter(s,'AAPL',start+30*60000),true);assert.equal(reversalDecisionWindow(s,start+37*60000),true);
  for(const d of ['2026-03-09','2026-11-02']){const t=usLocalTime(d,'10:05');s.calendar.result.today={date:d,regularMarket:{startTime:new Date(usLocalTime(d,'09:30')).toISOString(),endTime:new Date(usLocalTime(d,'13:00')).toISOString()}};assert.ok(reversalDecisionWindow(s,t));assert.equal(reversalDecisionWindow(s,usLocalTime(d,'16:05')),false);}
  const bad=bars();bad.candles[0].currency='KRW';assert.equal(dailyReversalMetrics(bad,date,'2026-12-01',{market:'US'}),null);
  const missing=state();delete missing.usReversal.assets.SPY;assert.equal(reversalCanEnter(missing,'AAPL',now),false);
});
test('USD entry/stop remains independent of won entry and FX, permits free allocation and charges no Korean sales tax',()=>{
  const s=state();executeUs(s,context());const p=s.positions[0];assert.ok(p.costKrw>5000000);assert.equal(p.entryUsd,100);assert.equal(p.reversal.stopPrice,90);assert.equal(p.reversal.stopPct,10);assert.ok(s.cash>=0);
  const quantity=p.quantity;executeUs(s,{...context(),now:now+5000,monitor:true,candidates:[],fx:{rate:1700,from:now-1000,until:now+60000}});assert.equal(s.positions[0].quantity,quantity);assert.equal(s.positions[0].reversal.stopPrice,90);
  executeUs(s,{...context(89),now:now+10000,monitor:true,candidates:[]});assert.equal(s.positions.length,0);assert.ok(s.trades.filter(t=>t.side==='SELL').every(t=>t.costs.transactionTax===0&&t.reason.includes('미국 반등')));
});
test('US early-exit signals and 5-session cooldown use US exchange dates, including Thanksgiving holiday',()=>{
  const s=state(),p={symbol:'AAPL',entryUsd:100,entry:150000,entryTime:usLocalTime('2026-11-24','10:05')};assert.match(manageReversalPosition(s,p,{price:100},now),/5거래일/);
  s.trades=[{symbol:'MSFT',side:'SELL',reason:'미국 반등 손절',time:usLocalTime('2026-11-24','10:05')}];assert.equal(reversalCanEnter(s,'MSFT',now),false);s.trades[0].time=usLocalTime('2026-11-23','10:05');assert.ok(reversalCanEnter(s,'MSFT',now));
  const q={symbol:'AMZN',entryUsd:100,entry:150000,entryTime:now};s.usReversal.assets.AMZN.close=110;assert.match(manageReversalPosition(s,q,{price:102},now),/미국 반등.*5일선/);
});
test('US daily preparation uses SPY/held/liquidity candidates and the existing bounded client, not KR symbols',async()=>{
  const s=state();s.usReversal.assets={};s.usReversal.candidateSymbols=['AAPL','MSFT'];s.positions=[{symbol:'AAPL',entryUsd:100}];const calls=[];
  await refreshReversalDaily(s,{requests:0,async get(path,args){assert.equal(path,'candles');assert.equal(args.before,date+'T00:00:00Z');calls.push(args.symbol);return bars();}},date,now,{limit:3});assert.deepEqual(calls,['SPY','AAPL','MSFT']);assert.equal(s.positions[0].reversal.stopPrice,90);assert.ok(reversalMetrics(s,'MSFT',now));
});
test('US scan uses reversal in the regular decision only, retaining rankings, FX and no-live-order safeguards',async t=>{
  t.mock.method(Date,'now',()=>now);const s=state();s.universe={date,stocks:['AAPL','MSFT','AMZN'].map(symbol=>({symbol,name:symbol,type:'주식',marketCountry:'US'}))};const calls=[];
  const client={requests:0,missing:new Set(),async get(path,args={}){calls.push(path);this.requests++;
    if(path==='rankings')return {rankedAt:new Date(now).toISOString(),rankings:s.universe.stocks.map(r=>({...r,currency:'USD',price:{basePrice:'110'},tradingAmount:'100000000'}))};
    if(path==='prices')return args.symbols.split(',').map(symbol=>({symbol,currency:'USD',lastPrice:'100',timestamp:new Date(now).toISOString()}));
    if(path==='exchange-rate')return {baseCurrency:'USD',quoteCurrency:'KRW',midRate:'1500',validFrom:new Date(now-1000).toISOString(),validUntil:new Date(now+60000).toISOString()};
    if(path==='orderbook')return context().books.get('AAPL');if(path.endsWith('/warnings'))return [];if(path==='candles')return bars();throw Error('Unexpected '+path);
  }};
  const slot={date,index:7,id:'us:decision',regularStart:start,regularEnd:usLocalTime(date,'16:00'),sessionKind:'REGULAR'};
  const result=await scanUs(s,slot,client,s.calendar.result);assert.ok(result.trades.length);assert.ok(result.trades.every(t=>t.reason.includes('미국 반등')));assert.equal(s.usReversal.lastDecision.signals,3);assert.equal(calls.some(p=>p.includes('orders')),false);
  s.positions=[];s.paperOrders=[];s.cash=10000000;client.requests=0;await scanUs(s,slot,client,s.calendar.result);assert.ok(s.positions.length>0);
  s.positions=[];s.paperOrders=[];s.cash=10000000;await scanUs(s,{...slot,manual:true},client,s.calendar.result);assert.equal(s.positions.length,0);
});
