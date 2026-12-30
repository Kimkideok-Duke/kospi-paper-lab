import{test}from'node:test';import assert from'node:assert/strict';
import{initialState}from'../server/engine.mjs';import{upgradePaper,executePaper}from'../server/paper-model.mjs';import{enableStagedEntry}from'../server/staged-entry.mjs';import{enableRegimeAllocation,ALLOCATION_VERSION}from'../server/regime-allocation.mjs';import{enableLiquidityPolicy}from'../server/liquidity-policy.mjs';import{planTacticalOrders,TACTICAL_VERSION,enableTactical,tacticalCash,tacticalMarket,tacticalSignal,prepareTacticalScan}from'../server/tactical-intraday.mjs';import{technicalIndicators}from'../server/technical-indicators.mjs';
const date='2026-12-11',start=Date.parse(date+'T09:00:00+09:00'),now=start+60*60000,end=start+380*60000;
function fixture(direction='UP'){
 const s=upgradePaper(initialState(),'KR',now);enableStagedEntry(s,now);enableLiquidityPolicy(s,'KR',now);enableRegimeAllocation(s,now-86400000);s.calendar={date,result:{today:{date,integrated:{regularMarket:{startTime:new Date(start).toISOString(),singlePriceAuctionStartTime:new Date(end).toISOString()}}},previousBusinessDay:{date:'2026-12-10'}}};const a=s.regimeAllocation;a.signal={ready:true,metrics:{'069500':{volume20:1e8}}};a.signalDate=date;a.weights={'069500':.2};a.metadata={'069500':{date,factor:1}};a.eligibility={'069500':{date,allowed:true,time:now,lower:1000,upper:20000}};
 const symbol=direction==='UP'?'005930':'114800';const context=(time=now,price=10000,volume=1e6,monitor=false)=>({market:'KR',now:time,regularStart:start,regularEnd:end,sessionKind:'REGULAR',quotes:new Map([['069500',{price:10000,time}],[symbol,{price,time}]]),books:new Map(['069500',symbol].map(s=>[s,{currency:'KRW',timestamp:new Date(time).toISOString(),asks:[{price:s==='069500'?10005:price+5,volume}],bids:[{price:s==='069500'?9995:price-5,volume}]}])),candidates:[],monitor,reasonFor:()=>null});
 executePaper(s,context());a.weights={'069500':.4};enableTactical(s,now);s.tacticalIntraday.date=date;s.tacticalIntraday.market={start,time:now,good:true,confirmed:true,direction};s.tacticalIntraday.signals[symbol]={symbol,name:'test',type:direction==='UP'?'주식':'ETF',direction,start,time:now,barTime:now-60000,kind:'TREND_CONTINUATION',scalp:{firm:true,active:false,movement:true,score:4,rvol:.9,atrPct:.4},reference:10000,riskPct:.01,stop:9900,target:10200,lower:1000,upper:20000,eligibilityAt:now,...(direction==='DOWN'?{factor:-1,metadataAt:now,inverse:{version:TACTICAL_VERSION}}:{})};
 s.adaptiveStrategy={enabled:true,start,assets:{[symbol]:{indicators:{status:'ready',asOf:now,barTime:now-60000,turnover5:1e11,turnover15:3e11,activeBars5:5,activeBars15:15,largestBarShare15:.1,vwap:9900,close:10000}}}};s.liquiditySnapshot={status:'ready',rankedAt:now,entries:{[symbol]:{rank:1}}};return{s,symbol,context};
}
test('explicit opt-in preserves balances, holdings and fills; enabling twice is inert',()=>{const f=fixture(),s=structuredClone(f.s);delete s.tacticalIntraday;const before=structuredClone({cash:s.cash,positions:s.positions,trades:s.trades,paperOrders:s.paperOrders});assert.equal(enableTactical(s,now),true);assert.equal(enableTactical(s,now+1),false);assert.deepEqual({cash:s.cash,positions:s.positions,trades:s.trades,paperOrders:s.paperOrders},before);});
for(const direction of ['UP','DOWN'])test(direction+' cash sleeve fills without selling/adopting allocation and leaves target cash reserved',()=>{const f=fixture(direction),before=structuredClone(f.s.positions),available=tacticalCash(f.s,f.context().quotes,now),trades=executePaper(f.s,f.context()),buy=trades.find(t=>t.symbol===f.symbol&&t.side==='BUY');assert.ok(buy);assert.ok(buy.cashAmount>3e6);assert.ok(buy.cashAmount<=available);assert.ok(f.s.cash>=0);assert.ok(trades.every(t=>t.side!=='SELL'));const p=f.s.positions.find(p=>p.symbol===f.symbol);assert.equal(p.regimeAllocation,undefined);assert.equal(p.tacticalIntraday.version,TACTICAL_VERSION);assert.ok(p.intraday);assert.equal(f.s.positions.find(p=>p.symbol==='069500').quantity,before[0].quantity);assert.equal(f.s.positions[0].regimeAllocation.version,ALLOCATION_VERSION);assert.ok(buy.tacticalIntraday);if(direction==='DOWN')assert.equal(p.inverse,undefined,'old inverse strategy must not own the tactical holding');});
test('full allocation target and other buy reservations leave no cash to spend twice',()=>{const f=fixture(),ctx=f.context();f.s.regimeAllocation.weights={'069500':1};assert.equal(tacticalCash(f.s,ctx.quotes,now),0);assert.ok(executePaper(f.s,ctx).every(t=>t.symbol!==f.symbol));const g=fixture(),cash=tacticalCash(g.s,g.context().quotes,now);g.s.paperOrders.push({side:'BUY',status:'PENDING',limitPrice:10000,quantity:100,filledQuantity:0});assert.ok(tacticalCash(g.s,g.context().quotes,now)<cash-1e6);});
test('old ETF holdings cannot fund a different allocation target before the rotation sale fills',()=>{const f=fixture(),q=f.context().quotes,prior=tacticalCash(f.s,q,now),oldValue=f.s.positions[0].quantity*10000;f.s.regimeAllocation.weights={'357870':.4};const next=tacticalCash(f.s,q,now);assert.ok(Math.abs(prior-next-oldValue)<=1);});
test('stop and closing exit only the tactical holding while ETF stays overnight',()=>{for(const closing of [false,true]){const f=fixture();executePaper(f.s,f.context());const qty=f.s.positions.find(p=>p.symbol==='069500').quantity,time=closing?end-4*60000:now+5000,price=closing?10000:9800;const trades=executePaper(f.s,f.context(time,price,1e6,true));assert.ok(trades.some(t=>t.symbol===f.symbol&&t.side==='SELL'));assert.equal(f.s.positions.find(p=>p.symbol==='069500').quantity,qty);assert.ok(!f.s.positions.some(p=>p.symbol===f.symbol));}});
test('out-of-session residual retries are sells only and cannot buy allocation in NXT',()=>{const f=fixture();executePaper(f.s,f.context());const ctx=f.context(end+5*60000,10000,1e6,true);ctx.regularEnd=end+120*60000;ctx.sessionKind='NXT_AFTER';const trades=executePaper(f.s,ctx);assert.ok(trades.some(t=>t.symbol===f.symbol&&t.side==='SELL'));assert.ok(trades.every(t=>t.side==='SELL'));assert.ok(f.s.positions.some(p=>p.symbol==='069500'));});
test('stale quotes, wrong direction, missing 1x metadata and rank31 cannot buy',()=>{for(const mutate of [f=>f.s.tacticalIntraday.market.direction='DOWN',f=>f.s.liquiditySnapshot.entries[f.symbol].rank=31,f=>f.s.tacticalIntraday.market.time=now-7*60000]){const f=fixture();mutate(f);assert.ok(executePaper(f.s,f.context()).every(t=>t.symbol!==f.symbol));}const inverse=fixture('DOWN');inverse.s.tacticalIntraday.signals['114800'].factor=2;assert.ok(executePaper(inverse.s,inverse.context()).every(t=>t.symbol!=='114800'));});
test('partial fills share actual book depth and fixed cash; changed market cancels remainder',()=>{const f=fixture(),ctx=f.context();ctx.books.get(f.symbol).asks=[{price:10005,volume:3000},{price:10020,volume:3000}];ctx.books.get(f.symbol).bids=[{price:10000,volume:100000}];const initial=tacticalCash(f.s,ctx.quotes,now);executePaper(f.s,ctx);const p=f.s.positions.find(p=>p.symbol===f.symbol),qty=p.quantity;executePaper(f.s,{...ctx,monitor:true});assert.equal(p.quantity,qty);assert.ok(p.costKrw<=initial);f.s.tacticalIntraday.market.direction='DOWN';executePaper(f.s,f.context(now+5000,10000,1e6,true));assert.ok(f.s.paperOrders.filter(o=>o.symbol===f.symbol&&o.side==='BUY').every(o=>o.status!=='PENDING'&&o.status!=='PARTIAL_FILLED'));});
for(const direction of ['UP','DOWN'])test(direction+' continuation executes with low relative volume but still refuses insufficient absolute liquidity',()=>{const f=fixture(direction),g=f.s.tacticalIntraday.signals[f.symbol];g.kind='TREND_CONTINUATION';const m=f.s.adaptiveStrategy.assets[f.symbol].indicators;m.adx14=17;m.rvol=.38;assert.ok(executePaper(f.s,f.context()).some(t=>t.symbol===f.symbol&&t.side==='BUY'&&t.tacticalIntraday.kind==='TREND_CONTINUATION'));const bad=fixture(direction);bad.s.tacticalIntraday.signals[bad.symbol].kind='TREND_CONTINUATION';bad.s.adaptiveStrategy.assets[bad.symbol].indicators.turnover5=1;assert.ok(executePaper(bad.s,bad.context()).every(t=>t.symbol!==bad.symbol));assert.ok(bad.s.tacticalIntraday.decisions.some(x=>['order','liquidity'].includes(x.phase)&&x.reason.includes('거래대금')));});
test('market gate supports both directions and rejects directionless/insufficient data',()=>{const m={status:'ready',adx14:25,close:10100,vwap:10050,ema9:10100,ema21:10000,emaSlopePct:.1};assert.equal(tacticalMarket(m,10000),'UP');assert.equal(tacticalMarket({...m,close:9900,vwap:9950,ema9:9900,ema21:10000,emaSlopePct:-.1},10000),'DOWN');assert.equal(tacticalMarket({...m,adx14:10},10000),'UP');assert.equal(tacticalMarket({...m,status:'insufficient'},10000),null);});
function signalFixture(){const candles=Array.from({length:60},(_,i)=>{const price=10000+3*i+20*Math.sin(i*.9);return{timestamp:new Date(start+(i+1)*60000).toISOString(),currency:'KRW',openPrice:price-1,highPrice:price+2,lowPrice:price-2,closePrice:price,volume:i>54?200000:100000};}),p=candles.at(-2);candles.at(-1).closePrice=p.closePrice+5;candles.at(-1).highPrice=p.closePrice+7;candles.at(-1).lowPrice=Math.min(candles.at(-1).openPrice,candles.at(-1).closePrice)-2;return{series:{candles},opening:{start,high:p.closePrice+3,low:9900,open:9900,close:9950}};}
test('ORB uses only completed bars; future spikes cannot change its entry or stop',()=>{const f=signalFixture(),signal=tacticalSignal(f.series,{start,now,opening:f.opening});assert.equal(signal?.kind,'ORB15');assert.ok(signal.stop<signal.reference&&signal.target>signal.reference);f.series.candles.push({...f.series.candles.at(-1),timestamp:new Date(now+60000).toISOString(),closePrice:1e9,highPrice:1e9});assert.deepEqual(tacticalSignal(f.series,{start,now,opening:f.opening}),signal);assert.equal(tacticalSignal({candles:f.series.candles.slice(-4)},{start,now,opening:f.opening}),null);});

function pullbackSeries(shift=0){const f=signalFixture();for(const[i,b]of f.series.candles.entries()){const p=10000+2.5*i+20*Math.sin(i*.9);Object.assign(b,{timestamp:new Date(start+(i+1)*60000+shift).toISOString(),openPrice:p-1,highPrice:p+2,lowPrice:p-2,closePrice:p});}const prev=f.series.candles.at(-2),last=f.series.candles.at(-1);last.closePrice=prev.closePrice+5;last.highPrice=prev.closePrice+7;last.lowPrice=Math.min(last.openPrice,last.closePrice)-2;prev.lowPrice=technicalIndicators(f.series,{start,now:now+shift,currency:'KRW'}).vwap;return f.series;}
test('VWAP pullback is a live signal without fabricated opening range',()=>{assert.equal(tacticalSignal(pullbackSeries(),{start,now})?.kind,'VWAP_PULLBACK');});
for(const direction of ['UP','DOWN'])test(direction+' scan connects supported quote/metadata APIs, two market observations, and completed signal data',async t=>{t.mock.timers.enable({apis:['Date'],now});const f=fixture(direction),s=f.s;s.tacticalIntraday.market=null;s.tacticalIntraday.signals={};s.adaptiveStrategy.version='adaptive-v2-indicators';s.adaptiveStrategy.volumeHistory=[];s.regimeAllocation.assets={'069500':[{close:direction==='UP'?10000:10500}]};let shift=0;const calls=[];const client={async get(path,args){calls.push([path,args]);if(path==='candles'){const series=pullbackSeries(shift);if(args.symbol==='114800')for(const b of series.candles)b.lowPrice-=30;if(direction==='DOWN'&&args.symbol==='069500')for(const b of series.candles){const h=b.highPrice,l=b.lowPrice;b.openPrice=20500-b.openPrice;b.closePrice=20500-b.closePrice;b.highPrice=20500-l;b.lowPrice=20500-h;}return series;}if(path==='stocks/all')return[{symbol:'005930',name:'test',securityType:'STOCK'}];if(path==='rankings')return{rankedAt:new Date(Date.now()).toISOString(),rankings:[{symbol:f.symbol,rank:1}]};if(path==='stocks')return[{symbol:'114800',name:'KODEX 인버스',status:'ACTIVE',currency:'KRW',securityType:'ETF',leverageFactor:'-1'}];if(path==='prices')return[{symbol:f.symbol,currency:'KRW',lastPrice:String(Math.round(pullbackSeries(shift).candles.at(-1).closePrice)),timestamp:new Date(Date.now()).toISOString()}];if(path.endsWith('/warnings'))return[];if(path==='price-limits')return{lowerLimitPrice:'1000',upperLimitPrice:'20000',timestamp:new Date(Date.now()).toISOString()};throw Error('Unexpected '+path);}};const slot={date},quotes=f.context().quotes;await prepareTacticalScan(s,slot,client,{now:Date.now(),start,end,quotes});assert.equal(s.tacticalIntraday.market.confirmed,false);shift=5*60000;t.mock.timers.setTime(now+shift);await prepareTacticalScan(s,slot,client,{now:Date.now(),start,end,quotes});assert.equal(s.tacticalIntraday.market.confirmed,true);assert.equal(s.tacticalIntraday.market.direction,direction);const check=s.tacticalIntraday.decisions.at(-1);assert.ok(check.scalp);if(direction==='UP'){assert.match(check.scalpWait,/거래량/);assert.equal(s.tacticalIntraday.signals[f.symbol],undefined);}else assert.equal(s.tacticalIntraday.signals[f.symbol]?.kind,'VWAP_PULLBACK');assert.ok(quotes.get(f.symbol).price>10000);assert.ok(calls.filter(([p])=>p==='candles').length<=12);if(direction==='DOWN')assert.equal(s.tacticalIntraday.signals[f.symbol].factor,-1);});

import {barStrength,exitLevels,reviewExit} from '../server/tactical-exit.mjs';
const bar={status:'ready',barTime:now,asOf:now,rvol:1.3,barHigh:10025,barOpen:10000,previousHigh:10010,previousClose:10005,close:10020,atr14:30,emaSlopePct:.1};
test('volume and completed candle strength select targets with a cost floor',()=>{
 assert.equal(barStrength(bar),'strong');
 assert.equal(barStrength({...bar,rvol:.9}),'normal');
 assert.equal(barStrength({...bar,rvol:.7,close:10005}),'weak');
 assert.equal(barStrength({...bar,rvol:1,barHigh:10050}),'weak');
 assert.equal(exitLevels(100,1,101,.012,'weak').target,101.5);
 const t={barTime:now,reference:100,initialStop:99,stop:99,high:101,target:102,estimatedCostPct:.003};
 for(const time of [now-1,now+360001])assert.equal(reviewExit(t,bar,{price:101.9},time,true),null);
 assert.equal(t.exitReview.strength,'unknown');
 reviewExit(t,{...bar,close:9999},{price:101},now,true);
 assert.equal(t.stop,100.65);
 reviewExit(t,bar,{price:101},now,true);
 assert.equal(t.stop,100.65);
});
for(const direction of ['UP','DOWN'])test(direction+' weak candle still records the correct comparison mode at net exit',()=>{
 const {s,symbol,context}=fixture(direction);
 executePaper(s,context());
 const p=s.positions.find(p=>p.symbol===symbol);
 s.adaptiveStrategy.assets[symbol].indicators={...bar,close:9999};
 const ctx=context(now+5000,10150,1e6,true);
 const fills=executePaper(s,ctx);
 const sale=fills.find(x=>x.symbol===symbol&&x.side==='SELL');
 assert.ok(sale);assert.equal(p.tacticalIntraday.exitReview.mode,direction==='UP'?'active':'observe');
 if(direction==='DOWN')assert.equal(p.tacticalIntraday.shadowExit.price,10150);
});

for(const direction of ['UP','DOWN'])test(direction+' net 1% uses sale proceeds, remaining cost and fresh bid before 2R',()=>{
 const {s,symbol,context}=fixture(direction);
 executePaper(s,context());
 const p=s.positions.find(p=>p.symbol===symbol),basis=p.costKrw;
 const run=(time,price,stale=false)=>{
   const ctx=context(time,price,1e6,true);
   if(stale)ctx.books.get(symbol).timestamp=new Date(time-31000).toISOString();
   return executePaper(s,ctx).find(x=>x.symbol===symbol&&x.side==='SELL');
 };
 assert.equal(run(now+5000,10055),undefined);
 assert.equal(run(now+10000,10150,true),undefined);
 assert.equal(s.paperOrders.some(o=>o.symbol===symbol&&o.side==='SELL'),false);
 const sale=run(now+15000,10150);
 assert.match(sale.reason,/순수익 1%/);
 assert.ok(sale.realized>=basis*.01);
 assert.equal(sale.tacticalIntraday.netGoal.net,sale.cashAmount);
});

import {scalpEntry,scalpCheck} from '../server/scalp-entry.mjs';
test('scalp waits for a firm close after volume cools and rejects chasing or incomplete data',()=>{
 const score=(changes={},bar={})=>scalpEntry({status:'ready',barTime:now,atr14:4,atrPct:.3,rvol:.8,...changes},
  [{close:100},{time:now,open:100,high:105,low:99,close:104,volume:20,...bar}]);
 assert.equal(scalpCheck('UP',score()),null);
 for(const x of [score({rvol:1}),score({atr14:2}),score({},{high:109}),score({},{time:now+60000}),score({},{volume:0})])assert.ok(scalpCheck('UP',x));
 assert.ok(scalpCheck('DOWN',score({atrPct:.24})));
 assert.equal(scalpCheck('DOWN',score({atrPct:.25})),null);
});
test('ranking selects a stronger lower-ranked stock and discards old signals',()=>{
 const {s,symbol,context}=fixture(),a=s.tacticalIntraday,ctx=context(),other='000660';
 a.signals[other]=structuredClone(a.signals[symbol]);a.signals[other].symbol=other;
 a.signals[other].scalp.score=6;
 s.adaptiveStrategy.assets[other]=structuredClone(s.adaptiveStrategy.assets[symbol]);
 s.liquiditySnapshot.entries[other]={rank:2};
 ctx.books.set(other,ctx.books.get(symbol));ctx.quotes.set(other,ctx.quotes.get(symbol));
 assert.deepEqual(executePaper(s,ctx).filter(t=>t.tacticalIntraday).map(t=>t.symbol),[other]);
 const f=fixture();f.s.tacticalIntraday.signals[f.symbol].barTime=now-121000;
 assert.ok(!executePaper(f.s,f.context()).some(t=>t.tacticalIntraday));
});

import {profitGuard} from '../server/tactical-exit.mjs';
test('net thresholds, weakening volume and trailing high cannot reset protection',()=>{
 assert.equal(profitGuard(null,49.99,'strong'),null);
 const start=profitGuard(null,50,'strong');
 assert.equal(start.reason,null);
 assert.equal(profitGuard(start,50,'strong').reason,null);
 assert.match(profitGuard(start,49,'strong').reason,/보호선/);
 for(const state of ['normal','weak','unknown'])assert.match(profitGuard(null,50,state).reason,/0.5%/);
 const peak=profitGuard(start,91,'strong',25);
 assert.equal(peak.floor,66);
 assert.equal(profitGuard(peak,70,'strong',25).floor,66);
 assert.match(profitGuard(peak,66,'strong',25).reason,/보호선/);
 assert.match(profitGuard(peak,100,'strong',25).reason,/1%/);
});
for(const exit of ['weak','trail','full','stale'])test('net 0.5% holds only on strong volume and trend then exits on '+exit,()=>{
 const {s,symbol,context}=fixture();
 executePaper(s,context());
 const p=s.positions.find(p=>p.symbol===symbol),asset=s.adaptiveStrategy.assets[symbol];
 asset.indicators={...bar};
 const run=(delay,price)=>executePaper(s,context(now+delay,price,1e6,true)).find(t=>t.symbol===symbol&&t.side==='SELL');
 assert.equal(run(5000,10120),undefined);
 assert.ok(p.tacticalIntraday.profitGuard.floor>50);
 if(exit==='weak')asset.indicators.rvol=.9;
 if(exit==='stale')asset.indicators.barTime=now-400000;
 const sale=run(10000,exit==='full'?10155:exit==='trail'?10105:10120);
 assert.match(sale.reason,exit==='full'?/1%/:exit==='trail'?/보호선/:/0.5%/);
 assert.equal(sale.cashAmount,sale.tacticalIntraday.netGoal.net);
});

for(const direction of ['UP','DOWN'])test(direction+' five-minute momentum uses observed prices and never sells an inverse on a timeout',()=>{
 const {s,symbol,context}=fixture(direction);
 executePaper(s,context());
 const tick=(seconds,price)=>executePaper(s,context(now+seconds*1000,price,1e6,true)).find(x=>x.symbol===symbol&&x.side==='SELL');
 assert.equal(tick(299,10015),undefined);
 const sale=tick(300,10000);
 if(direction==='UP')assert.match(sale.reason,/5분간/);
 else assert.equal(sale,undefined);
});
test('earlier rally survives a pullback and a pre-fill signal price cannot qualify',()=>{
 for(const rallied of [true,false]){
  const {s,symbol,context}=fixture();
  executePaper(s,context());
  s.positions.find(p=>p.symbol===symbol).tacticalIntraday.high=10020;
  executePaper(s,context(now+10000,rallied?10016:10000,1e6,true));
  const sale=executePaper(s,context(now+301000,10001,1e6,true)).find(x=>x.symbol===symbol&&x.side==='SELL');
  assert.equal(!!sale,!rallied);
 }
});
test('stock cost gate rejects a marginal setup before ordering',()=>{
 const {s,symbol,context}=fixture();
 s.tacticalIntraday.signals[symbol].stop=9978;
 assert.ok(!executePaper(s,context()).some(x=>x.symbol===symbol));
 assert.match(s.tacticalIntraday.decisions.at(-1).reason,/왕복비용 2배/);
});

test('a wider spread cancels an unfilled stock order even within the absolute spread limit',()=>{
 const {s,symbol,context}=fixture();
 s.tacticalIntraday.signals[symbol].stop=9964;
 planTacticalOrders(s,context());
 const o=s.paperOrders.find(x=>x.symbol===symbol&&x.side==='BUY');
 assert.equal(o.status,'PENDING');
 const ctx=context(now+5000,10000,1e6,true);
 ctx.books.get(symbol).bids[0].price=9986;
 executePaper(s,ctx);
 assert.equal(o.status,'CANCELED');
 assert.match(o.note,/체결 직전.*왕복비용/);
 assert.ok(!s.positions.some(p=>p.symbol===symbol));
});

test('combined KR common-stock top 30 refreshes legacy cache and checks KOSDAQ candidates',async t=>{
 t.mock.timers.enable({apis:['Date'],now});
 const {s,context}=fixture(),calls=[],symbol='053800';
 s.universe={date,stocks:[{symbol:'005930',type:'주식'}]};
 s.tacticalIntraday.signals={};s.tacticalIntraday.market=null;
 s.adaptiveStrategy.version='adaptive-v2-indicators';s.adaptiveStrategy.volumeHistory=[];
 s.regimeAllocation.assets={'069500':[{close:10000}]};
 const stock=symbol=>({symbol,name:symbol,securityType:'STOCK',isCommonShare:true});
 const main=Array.from({length:30},(_,i)=>stock(String(100000+i)));
 const excluded=[{...stock('111111'),securityType:'ETF'},{...stock('222222'),isCommonShare:false}];
 let shift=0,fail=true;
 const client={async get(path,args){
  calls.push([path,args]);
  if(path==='stocks/all')return args.market==='KOSPI'?[...main,...excluded]:fail?[]:[stock(symbol)];
  if(path==='rankings')return{rankedAt:new Date(Date.now()).toISOString(),rankings:[...excluded,stock(symbol),stock(symbol),...main]};
  if(path==='prices')return args.symbols.split(',').map(symbol=>({symbol,currency:'KRW',lastPrice:'10157',timestamp:new Date(Date.now()).toISOString()}));
  if(path==='candles')return pullbackSeries(shift);
  if(path.endsWith('/warnings'))return [];
  if(path==='price-limits')return{lowerLimitPrice:'1000',upperLimitPrice:'20000',timestamp:new Date(Date.now()).toISOString()};
  throw Error(path);
 }};
 const scan=()=>prepareTacticalScan(s,{date},client,{start,end,now:Date.now(),quotes:context().quotes});
 await scan();
 assert.equal(s.universe.scope,undefined);
 assert.equal(s.tacticalIntraday.market.confirmed,false);
 fail=false;await scan();
 assert.equal(s.universe.stocks.find(x=>x.symbol===symbol).exchange,'KOSDAQ');
 assert.equal(s.liquiditySnapshot.symbols.length,30);
 assert.equal(s.liquiditySnapshot.entries[symbol].rank,1);
 assert.equal(s.liquiditySnapshot.entries[main[28].symbol].rank,30);
 assert.equal(s.liquiditySnapshot.entries[main[29].symbol],undefined);
 assert.ok(calls.some(([path,args])=>path==='candles'&&args.symbol===symbol));
 assert.ok(s.tacticalIntraday.decisions.some(d=>d.symbol===symbol&&d.phase==='signal'));
 shift=300000;t.mock.timers.setTime(now+shift);await scan();
 assert.equal(s.tacticalIntraday.market.confirmed,true);
 assert.deepEqual(calls.filter(([path])=>path==='stocks/all').map(([,args])=>args.market),['KOSPI','KOSDAQ','KOSPI','KOSDAQ']);
});
test('KOSDAQ pending entry cancels when removed from combined rank before fill',()=>{
 const {s,symbol,context}=fixture();
 const code='053800',ctx=context(),a=s.tacticalIntraday;
 a.signals[code]={...a.signals[symbol],symbol:code,exchange:'KOSDAQ'};
 delete a.signals[symbol];
 s.adaptiveStrategy.assets[code]=s.adaptiveStrategy.assets[symbol];
 s.liquiditySnapshot.entries[code]={rank:30};
 ctx.books.set(code,ctx.books.get(symbol));ctx.quotes.set(code,ctx.quotes.get(symbol));
 planTacticalOrders(s,ctx);
 const order=s.paperOrders.find(x=>x.symbol===code);
 assert.equal(order.status,'PENDING');
 delete s.liquiditySnapshot.entries[code];
 executePaper(s,{...ctx,monitor:true});
 assert.equal(order.status,'CANCELED');
 assert.match(order.note,/상위30 밖/);
});

import {confirmedBreakout,BREAKOUT} from '../server/scalp-entry.mjs';
function highSeries(index=false){
 return {candles:Array.from({length:60},(_,i)=>{
  const price=index?10000-i*2:i<57?9900:10000;
  return {timestamp:new Date(start+(i+1)*60000).toISOString(),currency:'KRW',openPrice:i===57&&!index?9900:price,highPrice:price+5,lowPrice:price-5-(i===57&&!index?100:0),closePrice:price,volume:i>=57&&!index?600000:100000};
 })};
}
test('independent breakout checks both volume and excess return, close above prior highs and two subsequent holds',()=>{
 const rows=highSeries().candles.map(c=>({time:Date.parse(c.timestamp),open:c.openPrice,close:c.closePrice,high:c.highPrice,low:c.lowPrice,volume:c.volume}));
 const index=rows.map(b=>({...b,close:10000}));
 const m=technicalIndicators(highSeries(),{now,start,currency:'KRW'});
 assert.equal(confirmedBreakout(m,rows,index,now).kind,BREAKOUT);
 for(const change of [(r,i)=>i.at(-1).close=10100,(r,i)=>i.pop(),r=>r.at(-3).volume=100000,r=>r.at(-4).high=10000,r=>r.at(-2).close=9999,r=>r.at(-3).high=10100]){
  const r=structuredClone(rows),i=structuredClone(index);change(r,i);
  assert.equal(confirmedBreakout(m,r,i,now),null);
 }
 assert.equal(confirmedBreakout(m,rows,index,now+120001),null);
});
for(const falling of [true,false])test('independent KR breakout goes through regular cash and execution gates without confirmed market '+falling,async t=>{
 t.mock.timers.enable({apis:['Date'],now});
 const {s,symbol,context}=fixture(),ctx=context();
 s.tacticalIntraday.market=null;s.tacticalIntraday.signals={};
 s.adaptiveStrategy.version='adaptive-v2-indicators';s.adaptiveStrategy.volumeHistory=[];
 s.regimeAllocation.assets={'069500':[{close:falling?10500:9882}]};
 const client={async get(path,args){
  if(path==='candles')return highSeries(args.symbol==='069500');
  if(path==='stocks/all')return [{symbol,name:'주식',securityType:'STOCK'}];
  if(path==='stocks')return [];
  if(path==='rankings')return {rankedAt:new Date(now).toISOString(),rankings:[{symbol}]};
  if(path==='prices')return [{symbol,currency:'KRW',lastPrice:'10000',timestamp:new Date(now).toISOString()}];
  if(path.endsWith('/warnings'))return [];
  if(path==='price-limits')return {lowerLimitPrice:5000,upperLimitPrice:13000,timestamp:new Date(now).toISOString()};
  throw Error(path);
 }};
 await prepareTacticalScan(s,{date},client,{now,start,end,quotes:ctx.quotes});
 assert.equal(s.tacticalIntraday.market.direction,falling?'DOWN':null);
 assert.equal(s.tacticalIntraday.market.confirmed,false);
 assert.equal(s.tacticalIntraday.signals[symbol].kind,BREAKOUT);
 for(const modify of [draft=>draft.regimeAllocation.weights={'069500':1},draft=>draft.liquiditySnapshot.entries[symbol].rank=31,draft=>draft.tacticalIntraday.signals[symbol].breakout.triggerClose=10001]){
  const draft=structuredClone(s);modify(draft);
  assert.ok(!executePaper(draft,ctx).some(x=>x.symbol===symbol));
 }
 if(falling){
  const draft=structuredClone(s),down=fixture('DOWN');
  draft.tacticalIntraday.market.confirmed=true;
  draft.tacticalIntraday.signals[down.symbol]=down.s.tacticalIntraday.signals[down.symbol];
  draft.adaptiveStrategy.assets[down.symbol]=down.s.adaptiveStrategy.assets[down.symbol];
  const both={...ctx,quotes:new Map(ctx.quotes),books:new Map(ctx.books)};
  both.books.set(down.symbol,down.context().books.get(down.symbol));
  both.quotes.set(down.symbol,down.context().quotes.get(down.symbol));
  assert.deepEqual(executePaper(draft,both).filter(x=>x.tacticalIntraday).map(x=>x.symbol),[down.symbol]);
 }
 const buy=executePaper(s,ctx).find(x=>x.symbol===symbol);
 assert.equal(buy.tacticalIntraday.kind,BREAKOUT);
 assert.ok(buy.tacticalIntraday.breakout.excess>=.5);
});

import {activatePair,syncPeer,executeScalp,splitSignals,scalpView} from '../server/scalp-ledger.mjs';
import {MODEL,momentumEntry} from '../server/momentum-entry.mjs';
import {profitGuard as protect} from '../server/tactical-exit.mjs';
test('new guard can cross 1% only on strong bars and never drops the protected level',()=>{
 assert.ok(protect(null,101,'strong').reason);
 const g=protect(null,100,'strong',10,true);
 assert.equal(g.reason,null);assert.equal(g.floor,100);
 assert.ok(protect(g,99,'strong',10,true).reason);
 const h=protect(g,155,'strong',10,true);
 assert.equal(h.floor,145);assert.equal(h.reason,null);
 assert.ok(protect(h,150,'weak',10,true).reason);
 assert.ok(protect(h,145,'strong',10,true).reason);
});
test('two horizons, trend and complete candles determine the entry style',()=>{
 const rows=Array.from({length:15},(_,i)=>({time:now-(14-i)*60000,close:10000}));
 const run=close=>momentumEntry({close,barTime:now,atr14:55,status:'ready',vwap:9950,emaSlopePct:.1},rows,now);
 assert.equal(run(10010),null);assert.equal(run(10050).kind,'MOMENTUM_DIP');assert.equal(run(10150).kind,'MOMENTUM_FAST');
 rows[4].time++;assert.equal(run(10150),null);
});
function paired(){
 const f=fixture(),{s,symbol}=f,a=s.tacticalIntraday,signals=a.signals,market=a.market;
 activatePair(s,now);activatePair(s,now+1);
 syncPeer(s,{scalpLedger:{started:now,delta:-6000000,positions:[],paperOrders:[]}});
 Object.assign(a,{signals,market:{...market,barTime:now-60000}});
 return f;
}
test('standalone scalp fills against shared KRW balance only and exits in monitor without affecting main',()=>{
 const {s,symbol,context}=paired(),before=structuredClone([s.trades,s.positions,s.cash]);
 splitSignals(s,now);assert.equal(s.tacticalIntraday.signals[symbol],undefined);
 executeScalp(s,context());
 const l=s.scalpLedger;
 const copy=structuredClone(s);
 executeScalp(copy,context(end-4*60000,10000,1e6,true));
 assert.match(copy.scalpLedger.trades.at(-1).reason,/마감/);
 assert.equal(l.trades.length,1);assert.ok(-l.delta<=400000&&-l.delta>200000);
 executeScalp(s,context(now+5000,10200,1e6,true));
 assert.equal(l.positions.length,0);assert.equal(l.trades.length,2);
 assert.equal(l.delta,l.trades[1].realized);
 assert.deepEqual([s.trades,s.positions,s.cash],before);
 assert.equal(scalpView(l,{...l,positions:[],trades:[],delta:0}).cash,1e7+l.delta);
 assert.throws(()=>syncPeer(s,{}));
});
for(const dip of [true,false])test('main momentum order waits for an executable ask if dip='+dip,()=>{
 const {s,symbol,context}=paired();
 s.tacticalIntraday.signals[symbol].candidate={kind:dip?'MOMENTUM_DIP':'MOMENTUM_FAST',model:MODEL};
 splitSignals(s,now);
 const fills=executePaper(s,context()).filter(x=>x.symbol===symbol);
 assert.equal(fills.length,dip?0:1);
 if(dip){assert.ok(s.paperOrders.some(o=>o.symbol===symbol&&o.executionStyle==='RESTING_ENTRY'));executePaper(s,context(now+5000,9975,1e6,true));}
 assert.equal(s.positions.find(p=>p.symbol===symbol)?.tacticalIntraday.model,MODEL);
});

test('identical books: prior strategy takes 1%, new strategy keeps a strong stock and sells on reversal',()=>{
 const {s,symbol,context}=paired();
 s.tacticalIntraday.signals[symbol].candidate={kind:'MOMENTUM_FAST',model:MODEL};
 splitSignals(s,now);
 const tick=ctx=>{executePaper(s,ctx);executeScalp(s,ctx);};
 tick(context());
 const l=s.scalpLedger;
 assert.equal(l.positions.length,1);assert.ok(s.positions.some(p=>p.symbol===symbol));
 s.adaptiveStrategy.assets[symbol].indicators={...bar};
 tick(context(now+5000,10155,1e6,true));
 assert.equal(l.positions.length,0);assert.match(l.trades.at(-1).reason,/1%/);
 const held=s.positions.find(p=>p.symbol===symbol);
 assert.ok(held.tacticalIntraday.profitGuard.floor>=100);
 tick(context(now+10000,10250,1e6,true));
 assert.ok(s.positions.includes(held));
 tick(context(now+15000,10230,1e6,true));
 assert.equal(s.positions.includes(held),false);
 assert.match(s.trades.at(-1).reason,/보호선/);
 assert.ok(s.trades.at(-1).realized>0);
});

import {openingMetrics,runnerSignal,longEquityETF,canWait,RUNNER} from '../server/momentum-entry.mjs';
function runnerBars(n,stock=true){
 return Array.from({length:n},(_,i)=>{
  const c=stock?10000+10*i:10000;
  return {time:start+(i+1)*60000,open:c-(stock?5:0),close:c,high:c+4,low:c-80,volume:i>=n-5?160000:100000};
 });
}
test('15 closed minutes, fresh consecutive benchmark and positive equity leverage only',()=>{
 const rows=runnerBars(20),index=runnerBars(20,false),at=rows.at(-1).time,m=openingMetrics(rows,at);
 assert.equal(openingMetrics(rows.slice(0,14),at),null);
 assert.equal(openingMetrics(rows,at-1),null);
 assert.ok(m.turnover15>2e9);
 assert.equal(runnerSignal(m,rows,index,at,{early:true}).kind,'MOMENTUM_FAST');
 assert.equal(runnerSignal(m,rows,index.slice(0,-1),at,{early:true}),null);
 assert.equal(runnerSignal(m,rows,rows,at,{early:true}),null);
 assert.equal(runnerSignal({...m,rvol:1},rows,index,at,{early:true}).kind,'MOMENTUM_DIP');
 const t={runner:RUNNER,entryLow:9900,barTime:at-300000};
 assert.ok(canWait(t,m,at,m.close));assert.ok(!canWait(t,m,at,9800));assert.ok(!canWait(t,m,at+180000,m.close));
 const etf={status:'ACTIVE',name:'ETF',securityType:'ETF',currency:'USD',symbol:'SOXL',leverageFactor:3};
 assert.ok(longEquityETF(etf,'US'));
 for(const fields of [{symbol:'SOXS'},{symbol:'TMF'},{leverageFactor:-3},{leverageFactor:4},{status:'HALTED'},{currency:'KRW'}])assert.ok(!longEquityETF({...etf,...fields},'US'));
});
for(const [minute,symbol] of [[20,'005930'],[20,'0193T0'],[60,'233740']])test('only main buys '+symbol+' at minute '+minute+' from fresh ranked observations',async t=>{
 const at=start+minute*60000,leveraged=symbol!=='005930';
 t.mock.timers.enable({apis:['Date'],now:at});
 const {s,context}=fixture();activatePair(s,now-3600000);
 const ctx=context(at,10000+10*(minute-1)),quotes=ctx.quotes;
 s.adaptiveStrategy.version='adaptive-v2-indicators';s.adaptiveStrategy.volumeHistory=[];
 s.regimeAllocation.assets={'069500':[{close:10000}]};
 const client={async get(path,args){
  if(path==='candles')return {candles:runnerBars(minute,args.symbol===symbol).map(b=>({timestamp:new Date(b.time).toISOString(),currency:'KRW',openPrice:b.open,closePrice:b.close,highPrice:b.high,lowPrice:b.low,volume:b.volume}))};
  if(path==='stocks/all')return[{symbol:'005930',securityType:'STOCK',name:'주식'}];
  if(path==='stocks')return [{symbol,status:'ACTIVE',name:'레버리지',securityType:'ETF',currency:'KRW',leverageFactor:'2'}];
  if(path==='rankings')return{rankedAt:new Date(at).toISOString(),rankings:[{symbol}]};
  if(path==='prices')return[{symbol,currency:'KRW',lastPrice:10000+10*(minute-1),timestamp:new Date(at).toISOString()}];
  if(path.endsWith('/warnings'))return [];
  if(path==='price-limits')return {timestamp:new Date(at).toISOString(),lowerLimitPrice:5000,upperLimitPrice:15000};
  throw Error(path);
 }};
 {
  const copy=structuredClone(s),bar=at+60000,time=bar+6000;
  const input=context(time,10000+10*(minute-1),1e6,true);
  const code=symbol;input.books.set(code,input.books.get('005930'));
  const options={date,now:time,start,end,quotes:input.quotes};
  const minuteClient={async get(path,args){
   const result=await client.get(path,args);
   if(path==='candles')for(const c of result.candles)c.timestamp=new Date(Date.parse(c.timestamp)+60000).toISOString();
   if(path==='prices')for(const q of result)q.timestamp=new Date(time).toISOString();
   if(path==='rankings')result.rankedAt=new Date(time).toISOString();
   if(path==='price-limits')result.timestamp=new Date(time).toISOString();
   return result;
  }};
  const before=structuredClone(copy.scalpLedger);
  assert.equal(await prepareMainMinute(copy,minuteClient,{...options,now:at+6000}),null);
  t.mock.timers.setTime(time);
  const minuteEntry=await prepareMainMinute(copy,minuteClient,options);
  assert.equal(minuteEntry,bar,copy.tacticalIntraday.status);
  assert.equal(await prepareMainMinute(copy,minuteClient,options),null);
  const run=(state,entry)=>executeKr(state,{...input,minuteEntry:entry});
  assert.ok(!run(structuredClone(copy),null).some(x=>x.symbol===code));
  assert.ok(run(copy,minuteEntry).some(x=>x.symbol===code&&x.side==='BUY'),JSON.stringify(copy.tacticalIntraday.decisions.at(-1)));
  assert.equal(copy.tacticalIntraday.lastEntryCheck.consumed,true);
  assert.equal(run(copy,minuteEntry).length,0);
  assert.deepEqual(copy.scalpLedger.trades,before.trades);
  assert.deepEqual(copy.scalpLedger.tacticalIntraday.signals,before.tacticalIntraday.signals);
  t.mock.timers.setTime(at);
 }
 await prepareTacticalScan(s,{date},client,{now:at,start,end,quotes});
 splitSignals(s,at);assert.equal(s.scalpLedger.tacticalIntraday.signals[symbol],undefined);
 const a=s.tacticalIntraday;
 assert.doesNotMatch(s.scalpLedger.tacticalIntraday.status,/레버리지 ETF/);
 assert.equal(a.signals[symbol]?.runner,RUNNER,a.status+JSON.stringify(a.decisions.at(-1)));
 ctx.books.set(symbol,ctx.books.get('005930'));
 const fail=structuredClone(s);
 if(leveraged)fail.runnerRank.entries={};else fail.liquiditySnapshot.entries={};
 assert.ok(!executePaper(fail,ctx).some(x=>x.symbol===symbol));
 const trade=executePaper(s,ctx).find(x=>x.symbol===symbol);
 assert.equal(trade?.side,'BUY',JSON.stringify(a.decisions.at(-1)));
 assert.equal(trade.tacticalIntraday.leveraged,leveraged);
 const held=s.positions.find(p=>p.symbol===symbol);
 assert.ok(!held.intraday);
 held.tacticalIntraday.momentum5={deadline:at+300000,high:held.price*1.003,failed:false};
 const close=context(end-4*60000,held.price,1e6,true);
 close.books.set(symbol,close.books.get('005930'));close.quotes.set(symbol,close.quotes.get('005930'));
 assert.ok(!executePaper(s,close).some(x=>x.symbol===symbol&&x.side==='SELL'));
 held.entryTime-=86400000;
 assert.equal(executePaper(s,close).length,0);
 held.tacticalIntraday.stop=held.price+1;
 assert.ok(executePaper(s,close).some(x=>x.symbol===symbol&&x.reason.includes('손절')));
});

for(const mode of ['missing','late','future','pending sell'])test('KR delayed bond isolates '+mode+' while fresh stock fills with allocation reserve',()=>{
 const {s,symbol,context}=fixture(),ctx=context(),bond=s.positions[0];
 const expected=tacticalCash(s,ctx.quotes,now);
 bond.symbol='148070';s.regimeAllocation.weights={'148070':.4};
 ctx.quotes.delete('069500');
 if(mode!=='missing')ctx.quotes.set('148070',{price:500,time:now+(mode==='future'?4000:-91000)});
 if(mode==='pending sell')s.paperOrders.push({symbol:'148070',side:'SELL',quantity:bond.quantity,filledQuantity:0,status:'PENDING',expiresAt:now+60000,regimeAllocation:bond.regimeAllocation});
 const cash=s.cash,qty=bond.quantity,mark=bond.price;
 assert.equal(tacticalCash(s,ctx.quotes,now),expected);
 const trades=executePaper(s,ctx);
 assert.ok(trades.every(t=>t.symbol===symbol));assert.ok(trades.length>0);
 assert.equal(bond.quantity,qty);assert.equal(bond.price,mark);assert.ok(s.cash>=cash-expected);
});
test('delayed stock cannot buy or sell on old price and resumes on current quote',()=>{
 const {s,symbol,context}=fixture(),ctx=context();
 ctx.quotes.get(symbol).time=now-90001;
 assert.equal(executePaper(s,ctx).some(t=>t.symbol===symbol),false);
 assert.ok(executePaper(s,context()).some(t=>t.symbol===symbol&&t.side==='BUY'));
 const late=context(now+5000,9700,1e6,true);late.quotes.get(symbol).time=now-100000;
 assert.ok(!executePaper(s,late).some(t=>t.symbol===symbol));
 assert.ok(executePaper(s,context(now+10000,9700,1e6,true)).some(t=>t.symbol===symbol&&t.side==='SELL'));
});

import {execute as executeKr} from '../server/engine.mjs';
import {minuteScalp,prepareMainMinute} from '../server/scalp-ledger.mjs';
for(const mode of ['flat','loss','profit','warning','budget','old','book','close','occupied','429','rangeWeak','rangeStrong','holdingETF'])test('minute scalp '+mode,async t=>{
 const {s,symbol,context}=paired(),l=s.scalpLedger;
 splitSignals(s,now);
 const at=mode==='close'?end-10*60000:now+20000;
 t.mock.timers.enable({apis:['Date'],now:at});
 const ctx=context(at,10000);
 Object.assign(l.tacticalIntraday.market,{confirmed:false,direction:null,time:at});
 s.liquiditySnapshot.start=start;
 s.universe={date,stocks:[{symbol,name:'test',type:'주식'}]};
 s.adaptiveStrategy.readBudget={bucket:Math.floor(at/300000),used:mode==='budget'?12:7};
 if(['loss','profit'].includes(mode))l.trades.push({symbol,side:'SELL',realized:mode==='loss'?-1:1,time:at-180000});
 if(mode.startsWith('range')){
  l.tacticalIntraday.market.dayDirection='RANGE';
  Object.assign(s.tacticalIntraday.market,{barTime:now,return5:mode==='rangeWeak'?2:0});
 }
 if(mode==='holdingETF')l.positions.push({symbol:'229200',quantity:1,price:10000,tacticalIntraday:{kind:'KOSDAQ_OPEN_30',version:TACTICAL_VERSION}});
 if(mode==='occupied')l.positions.push({symbol:'other'});
 const before=structuredClone([s.positions,s.trades,s.cash,s.tacticalIntraday]);
 let reads=0;
 const client={async get(path){
  if(path==='candles'){
   reads++;
   if(mode==='429')throw Object.assign(Error('limit'),{status:429});
   return {candles:Array.from({length:60},(_,i)=>{
    const c=10000-(59-i)*4-(i%2?0:12);
    return {currency:'KRW',timestamp:new Date(start+(i+(mode==='old'?0:1))*60000).toISOString(),openPrice:c-10,highPrice:c+5,lowPrice:c-30,closePrice:c,volume:200000};
   })};
  }
  if(path.endsWith('warnings'))return mode==='warning'?[{}]:[];
  if(path==='price-limits')return {lowerLimitPrice:5000,upperLimitPrice:15000,timestamp:new Date(at).toISOString()};
  if(path==='orderbook')return mode==='book'?null:ctx.books.get(symbol);
  throw Error(path);
 }};
 const run=()=>minuteScalp(s,client,{date,market:'KR',start,end,now:at,fx:{rate:1,from:at,until:at+60000},load:async()=>ctx.quotes,peer:async()=>({scalpLedger:{started:now,delta:0,positions:[],paperOrders:[]}})});
 await run();await run();
 assert.equal(reads,['close','occupied','loss'].includes(mode)?0:1);
 assert.equal(l.trades.some(x=>x.side==='BUY'),['flat','profit','budget','rangeStrong','holdingETF'].includes(mode),JSON.stringify(l.tacticalIntraday.decisions.at(-1)));
 assert.deepEqual([s.positions,s.trades,s.cash,s.tacticalIntraday],before);
});

test('idle minute compares 30 in one call, skips a stale leader and reuses only matching completed bars',async t=>{
 const {s}=paired(),a=s.scalpLedger.tacticalIntraday,at=now+20000,minute=Math.floor(at/60000);
 t.mock.timers.enable({apis:['Date'],now:at});
 splitSignals(s,now);
 const stocks=Array.from({length:31},(_,i)=>({symbol:String(100000+i),type:'주식'}));
 s.universe={date,stocks};
 s.liquiditySnapshot.start=start;
 s.liquiditySnapshot.entries=Object.fromEntries(stocks.map(({symbol},i)=>[symbol,{rank:i+1}]));
 s.adaptiveStrategy.readBudget={bucket:Math.floor(at/300000),used:7};
 a.batchPrices=Object.fromEntries(stocks.map(({symbol})=>[symbol,{minute:minute-1,price:10000,time:at-60000}]));
 const cached=barTime=>({m:{status:'ready',barTime},setup:{signal:null,reasons:['대기']}});
 a.batchBars={'100001':cached(now),'100029':cached(now-60000)};
 const calls=[],reads=[];
 const load=async(_,symbols)=>{
  calls.push(symbols);
  return new Map(symbols.map((symbol,i)=>[symbol,{price:10000+i,time:i===28?at-95000:at}]));
 };
 const client={async get(path,{symbol}){reads.push([path,symbol]);return {candles:[]};}};
 const ctx={market:'KR',date,start,end,now:at,load};
 await minuteScalp(s,client,ctx);await minuteScalp(s,client,ctx);
 assert.deepEqual(calls,[stocks.slice(0,30).map(x=>x.symbol)]);
 assert.deepEqual(reads[0],['candles','100029']);
 assert.equal(reads.length,6);
 const tick=async time=>{t.mock.timers.setTime(time);await minuteScalp(s,client,{...ctx,now:time});};
 for(let i=1;i<=5;i++)await tick(at+i*5000);
 assert.equal(reads.length,28);
 assert.equal(new Set(reads.map(x=>x[1])).size,28);
 assert.ok(!reads.some(x=>x[1]==='100028'));
 assert.equal(a.batch.checked,1);
 assert.equal(a.batch.reused,1);
 assert.equal(a.batch.fresh,29);
 assert.equal(s.adaptiveStrategy.readBudget.used,7);
 const later=at+60000;
 t.mock.timers.setTime(later);
 a.market.time=later;
 s.adaptiveStrategy.readBudget.used=12;
 await minuteScalp(s,client,{...ctx,now:later});
 assert.equal(calls.length,2);
 assert.equal(reads.length,34);
 for(let i=1;i<=5;i++)await tick(later+i*5000);
 assert.equal(a.batch.requested,29);
 assert.equal(a.batch.reused,0);
 assert.equal(s.adaptiveStrategy.readBudget.used,12);
 assert.equal(a.batch.checked,0);
});

for(const limited of [false,true])test('30-stock minute sweep respects supplier throttling '+limited,async t=>{
 const {s}=paired(),at=now+20000;
 t.mock.timers.enable({apis:['Date'],now:at});
 splitSignals(s,now);
 const a=s.scalpLedger.tacticalIntraday;
 const stocks=Array.from({length:30},(_,i)=>({symbol:String(100000+i),type:'주식'}));
 s.universe={date,stocks};
 s.liquiditySnapshot.start=start;
 s.liquiditySnapshot.entries=Object.fromEntries(stocks.map(({symbol},i)=>[symbol,{rank:i+1}]));
 s.adaptiveStrategy.readBudget={bucket:Math.floor(at/300000),used:12};
 const series={candles:Array.from({length:60},(_,i)=>({timestamp:new Date(start+(i+1)*60000).toISOString(),currency:'KRW',
  openPrice:10000,highPrice:10025,lowPrice:9970,closePrice:10000+i%2*5,volume:100000}))};
 const seen=new Set();
 const client={async get(path,{symbol}){
  seen.add(symbol);
  if(limited)throw Object.assign(Error('limited'),{status:429});
  return series;
 }};
 let loads=0;
 const load=async(_,symbols)=>{loads++;return new Map(symbols.map(x=>[x,{price:10000,time:at}]))};
 for(let i=0;i<6;i++){
  const time=at+i*5000;
  t.mock.timers.setTime(time);
  await minuteScalp(s,client,{date,market:'KR',start,end,now:time,load});
 }
 assert.equal(loads,1);
 assert.equal(seen.size,limited?1:30);
 assert.equal(a.batch.requested,limited?1:30);
 assert.equal(a.batch.checked,limited?0:30);
 assert.equal(a.minuteQueue.length,0);
 assert.equal(s.scalpLedger.trades.length,0);
});

test('paired KR scans all ranked stocks after legacy budget exhaustion and shares bars without main orders',async t=>{
 t.mock.timers.enable({apis:['Date'],now});
 const s=fixture().s;
 activatePair(s,now);
 s.adaptiveStrategy={enabled:true,version:'adaptive-v2-indicators',start,assets:{},volumeHistory:[],readBudget:{bucket:Math.floor(now/300000),used:12,startedAt:now}};
 const currency='KRW',benchmark='069500',price=10000;
 s.regimeAllocation.assets={[benchmark]:[{close:price}]};
 const symbols=Array.from({length:31},(_,i)=>String(100000+i));
 const calls=[],quotes=new Map();
 const client={async get(path,args){
  if(path==='stocks/all')return symbols.map(symbol=>({symbol,name:symbol,securityType:'STOCK'}));
  if(path==='rankings')return {rankedAt:new Date(now).toISOString(),rankings:symbols.map(symbol=>({symbol,currency}))};
  if(path==='prices')return symbols.map(symbol=>({symbol,currency,lastPrice:price,timestamp:new Date(now).toISOString()}));
  throw Error(path);
 },async rankedMinuteChart(symbol){
  calls.push(symbol);
  return {candles:Array.from({length:60},(_,i)=>({timestamp:new Date(start+(i+1)*60000).toISOString(),currency,
   openPrice:price,highPrice:price+20,lowPrice:price-20,closePrice:price+i%2*5,volume:1e6}))};
 }};
 await prepareTacticalScan(s,{date},client,{now,start,end,quotes});
 const a=s.tacticalIntraday;
 assert.equal(a.barScan.ready,30,JSON.stringify(a.barScan)+a.status);
 assert.equal(calls.length,31);
 assert.deepEqual(new Set(calls),new Set([benchmark,...symbols.slice(0,30)]));
 assert.equal(Object.keys(s.scalpLedger.tacticalIntraday.batchBars).length,30);
 assert.deepEqual(a.signals,{});
 splitSignals(s,now);
 const time=now+65000;
 t.mock.timers.setTime(time);
 const load=async()=>new Map(symbols.map(x=>[x,{price,time}]));
 const read={async get(path,{symbol}){
  assert.equal(path,'candles');
  const data=await client.rankedMinuteChart(symbol);
  for(const c of data.candles)c.timestamp=new Date(Date.parse(c.timestamp)+60000).toISOString();
  return data;
 }};
 await minuteScalp(s,read,{date,start,end,market:'KR',now:time,load,observeOnly:true});
 assert.equal(s.adaptiveStrategy.assets[symbols[0]].indicators.barTime,now+60000);
 assert.equal(s.scalpLedger.trades.length,0);
 assert.deepEqual(a.signals,{});
 const close=end-30*60000;
 t.mock.timers.setTime(close);
 const closingClient={...client,async get(path,args){
  const result=await client.get(path,args);
  if(path==='rankings')result.rankedAt=new Date(close).toISOString();
  return result;
 },async rankedMinuteChart(symbol){
  const data=await client.rankedMinuteChart(symbol);
  for(const c of data.candles)c.timestamp=new Date(Date.parse(c.timestamp)+close-now).toISOString();
  return data;
 }};
 await prepareTacticalScan(s,{date},closingClient,{now:close,start,end,quotes});
 splitSignals(s,close);
 assert.equal(a.barScan.time,close);
 assert.equal(a.barScan.ready,30);
 assert.match(a.status,/신규 진입 종료/);
 assert.deepEqual(a.signals,{});
 assert.deepEqual(s.scalpLedger.tacticalIntraday.signals,{});
});

test('main minute requires consecutive fresh benchmark bars and leaves the separate five-minute direction intact',async t=>{
 const {s}=paired(),a=s.tacticalIntraday;
 splitSignals(s,now);
 const before=structuredClone(s.scalpLedger.tacticalIntraday.market);
 a.market=null;
 s.adaptiveStrategy.version='adaptive-v2-indicators';s.adaptiveStrategy.volumeHistory=[];
 s.regimeAllocation.assets={'069500':[{close:9900}]};
 t.mock.timers.enable({apis:['Date'],now});
 const run=async (offset,lag=0)=>{
  const bar=now+offset*60000,time=bar+6000;
  t.mock.timers.setTime(time);
  const client={async get(path){
   if(path==='candles')return{candles:runnerBars(60).map(b=>({timestamp:new Date(b.time+(offset-lag)*60000).toISOString(),currency:'KRW',openPrice:b.open,closePrice:b.close,highPrice:b.high,lowPrice:b.low,volume:b.volume}))};
   if(path==='stocks/all')return [{symbol:'005930',securityType:'STOCK',name:'주식'}];
   if(path==='rankings')return {rankedAt:new Date(time).toISOString(),rankings:[]};
   throw Error(path);
  }};
  return prepareMainMinute(s,client,{date,now:time,start,end,quotes:new Map()});
 };
 assert.equal(await run(1),now+60000);
 assert.equal(a.market.confirmed,false);
 assert.equal(await run(2),now+120000);
 assert.equal(a.market.confirmed,true);
 assert.equal(await run(3,1),null);
 assert.equal(await run(4),now+240000);
 assert.equal(a.market.confirmed,false);
 assert.equal(await run(5),null);
 assert.equal(await run(351),null);
 assert.deepEqual(s.scalpLedger.tacticalIntraday.market,before);
});

import {reviewAllocationMinute} from '../server/regime-scan.mjs';
test('KR allocation addition needs consecutive minutes and 10 minutes from last fill',async t=>{
 const {s,context}=paired();
 const symbol='069500',base=10000,price=base*1.02;
 const p=s.positions.find(x=>x.symbol===symbol),a=s.regimeAllocation;
 const initial=p.quantity;
 t.mock.timers.enable({apis:['Date'],now});
 async function check(n,missing=false){
  const bar=now+n*60000,time=bar+6000;
  t.mock.timers.setTime(time);
  const ctx=context(time,price,1e6,true);
  ctx.fx??={rate:1,from:time-1000,until:time+60000};
  ctx.quotes.set(symbol,{price,time:missing?time-95000:time});
  const book=ctx.books.get(symbol);
  book.asks[0].price=price*1.0005;book.bids[0].price=price*.9995;
  const m={status:'ready',asOf:time,barTime:bar,close:price,previousClose:base*1.01,rsi14:60,previousRsi14:55,
    ema9:base*1.01,ema21:base*1.005,emaSlopePct:.1,macd:{histogram:.2,previousHistogram:.1},
    bollinger:{previousLower:base*.98,lower:base*.98,percentB:.6},atrPct:.5,atr14:base*.005,adx14:30,plusDI:30,minusDI:10,
    stochastic:{k:60,previousK:50,d:55},vwap:base*1.008,rvol:1.2,obvPressure:.5};
  Object.assign(s.adaptiveStrategy,{version:'adaptive-v2-indicators',regime:'UP',at:time,assets:{[symbol]:{at:time,indicators:m}}});
  const client={get(){throw Error('duplicate chart read')}};
  const count=s.stagedEntryReviews?.length??0;
  for(const monitor of [true,false])await reviewAllocationMinute(s,client,{...ctx,monitor});
  assert.equal(s.stagedEntryReviews.length,count+1);
  return ctx;
 }
 await check(8);await check(9);
 assert.equal(a.stageApprovals[symbol],null);
 await check(10,true);await check(11);
 assert.equal(a.stageApprovals[symbol],null);
 await check(13);
 assert.equal(a.stageApprovals[symbol],null);
 const ctx=await check(14);
 assert.equal(a.stageApprovals[symbol]?.phase,'ADD',JSON.stringify(s.stagedEntryReviews.at(-1)));
 const fills=executePaper(s,ctx);
 assert.ok(fills.some(x=>x.symbol===symbol&&x.side==='BUY'));
 assert.ok(p.quantity>initial);
 assert.equal(p.stagedEntry.lastFillAt,ctx.now);
 await check(15);await check(16);
 assert.equal(a.stageApprovals[symbol],null);
});

import {losingScalpToday,scalpCostAllowed} from '../server/scalp-entry.mjs';
test('round-trip loss uses all fills, not just the last partial sale',()=>{
 const fills=[['BUY',2,0],['SELL',1,-100],['SELL',1,20]].map(([side,quantity,realized])=>({side,quantity,realized,symbol:'A',time:now}));
 assert.ok(losingScalpToday(fills,'A',start));
 assert.ok(!losingScalpToday(fills,'A',now+1));
 assert.ok(!losingScalpToday(fills,'B',start));
 fills[2].realized=120;
 assert.ok(!losingScalpToday(fills,'A',start));
 assert.ok(scalpCostAllowed('KR',.005));assert.ok(!scalpCostAllowed('KR',.00501));
 assert.ok(scalpCostAllowed('US',.0075));assert.ok(!scalpCostAllowed('US',.00751));
});
test('scalp only: cost and volatility determine eligibility, losing re-entry and expensive spread blocked',()=>{
 function run(rvol,mode){
  const {s,symbol,context}=paired(),ctx=context();splitSignals(s,now);
  s.scalpLedger.tacticalIntraday.signals[symbol].scalp.rvol=rvol;
  if(mode==='lowRange')s.scalpLedger.tacticalIntraday.signals[symbol].scalp.atrPct=.1;
  if(mode==='cost')ctx.books.get(symbol).bids[0].price=9990;
  if(mode==='loss')s.scalpLedger.trades.push({side:'SELL',symbol,realized:-100,time:now-25*60000,quantity:2});
  executeScalp(s,ctx);
  return s.scalpLedger.trades.find(x=>x.side==='BUY')?.quantity??0;
 }
 const full=run(1);assert.ok(full>0);assert.equal(run(.9),full);assert.equal(run(1.21),0);
 assert.equal(run(1,'lowRange'),0);
 assert.equal(run(.9,'lowRange'),0);
 assert.equal(run(1,'cost'),0);assert.equal(run(1,'loss'),0);
});

for(const mode of ['up','down','flat','stale','missing','spread','warning','factor','late','US','cash','thin'])test('scalp opening ETF '+mode,async t=>{
 const {s}=paired(),l=s.scalpLedger,at=start+30*60000+(mode==='late'?61000:16000);
 t.mock.timers.enable({apis:['Date'],now:at});
 const down=mode==='down',symbol=down?'251340':'229200',stamp=new Date(at).toISOString();
 const before=structuredClone([s.trades,s.positions,s.cash,s.tacticalIntraday]);
 let reads=0;
 const client={async get(path,args){
  reads++;
  if(path==='candles')return {candles:Array.from({length:mode==='missing'?29:30},(_,i)=>({
   timestamp:new Date(start+(i+1)*60000).toISOString(),currency:'KRW',volume:mode==='thin'?10:200000,
   openPrice:i===0&&args.symbol==='229200'&&mode!=='flat'?(down?10200:9800):10000,
   highPrice:10200,lowPrice:9800,closePrice:10000}))};
  if(path==='stocks')return [{symbol,status:'ACTIVE',name:'ETF',currency:'KRW',securityType:'ETF',leverageFactor:mode==='factor'?2:down?-1:1}];
  if(path.endsWith('warnings'))return mode==='warning'?[{}]:[];
  if(path==='price-limits')return {lowerLimitPrice:5000,upperLimitPrice:15000,timestamp:stamp};
  if(path==='orderbook')return {timestamp:stamp,currency:'KRW',asks:[{price:10005,volume:5000}],bids:[{price:mode==='spread'?9900:9995,volume:5000}]};
  throw Error(path);
 }};
 const run=()=>minuteScalp(s,client,{market:mode==='US'?'US':'KR',date,start,end,now:at,fx:{rate:1,from:at,until:at+60000},
  load:async()=>new Map([[symbol,{price:10000,time:mode==='stale'?at-100000:at}]]),
  peer:async()=>({scalpLedger:{started:now,delta:mode==='cash'?-10000000:0,positions:[],paperOrders:[]}})});
 await run();const count=reads;await run();assert.equal(count,reads);
 assert.deepEqual([s.trades,s.positions,s.cash,s.tacticalIntraday],before);
 assert.equal(l.paperOrders.length,0);
 if(!['up','down'].includes(mode)){assert.equal(l.trades.length,0);return;}
 assert.equal(l.positions[0]?.symbol,symbol,JSON.stringify(l.tacticalIntraday.opening));
 assert.ok(-l.delta<=1e6&&l.delta<0);
 function tick(time,price){
  executeScalp(s,{market:'KR',regularStart:start,regularEnd:end,now:time,sessionKind:'REGULAR',monitor:true,
   quotes:new Map([[symbol,{time,price}]]),books:new Map([[symbol,{currency:'KRW',timestamp:new Date(time).toISOString(),
     bids:[{price:price-5,volume:5000}],asks:[{price:price+5,volume:5000}]}]])});
 }
 tick(at+60000,10500);assert.equal(l.positions.length,1);
 tick(down?at+120000:start+150*60000,down?9700:10400);
 assert.equal(l.positions.length,0);assert.match(l.trades.at(-1).reason,down?/손절/:/시간 청산/);
});

import {US_ALLOCATION_VERSION} from '../server/regime-allocation.mjs';
import {defaults as feeConfig} from '../server/paper-model.mjs';
import {US_TACTICAL_VERSION} from '../server/tactical-intraday.mjs';
for(const mode of ['KR-up','KR-down','US-up','US-down','US-fx','US-limit','US-cost','US-earlyClose'])test('opening pair isolation '+mode,async t=>{
 const {s}=paired(),l=s.scalpLedger,us=mode.startsWith('US'),market=us?'US':'KR',down=mode.endsWith('down');
 const open=us?Date.parse(date+'T14:30Z'):start,close=open+(mode==='US-earlyClose'?140:380)*60000,at=open+30*60000+15000;
 t.mock.timers.enable({apis:['Date'],now:at});
 const currency=us?'USD':'KRW',stamp=new Date(at).toISOString();
 if(us){
  s.calendar.result.today.regularMarket={startTime:new Date(open).toISOString(),endTime:new Date(close).toISOString()};
  s.regimeAllocation.market=market;s.regimeAllocation.version=US_ALLOCATION_VERSION;
  s.tacticalIntraday.version=l.tacticalIntraday.version=US_TACTICAL_VERSION;
  s.liquidityPolicy=null;enableLiquidityPolicy(s,market,at);s.paperModel.config=feeConfig(market);
 }
 if(!us)delete s.regimeAllocation.market;
 const price=symbol=>symbol==='SPY'?700:symbol==='SH'?40:10000;
 const client={async get(path,{symbol,symbols}){
  const p=price(symbol);
  if(path==='candles')return {candles:Array.from({length:30},(_,i)=>({
   timestamp:new Date(open+(i+1)*60000).toISOString(),currency,volume:200000,
   openPrice:i===0?p*(down?1.02:.98):p,highPrice:p*1.02,lowPrice:p*.98,closePrice:p}))};
  if(path==='stocks')return [{symbol:symbols,status:'ACTIVE',name:symbols,currency,securityType:'ETF',leverageFactor:down?-1:1}];
  if(path.endsWith('warnings'))return [];
  if(path==='price-limits'&&!us)return {lowerLimitPrice:5000,upperLimitPrice:15000,timestamp:stamp};
  if(path==='orderbook')return {timestamp:stamp,currency,asks:[{price:p*1.0005,volume:5000}],bids:[{price:p*(mode==='US-cost' ? .995 : .9995),volume:5000}]};
  throw Error(path);
 }};
 const fx={rate:us?(mode==='US-limit'?1500:1300):1,from:at,until:mode==='US-fx'?at:at+60000};
 const run=()=>minuteScalp(s,client,{market,date,start:open,end:close,now:at,fx,
  load:async(_,symbols)=>new Map(symbols.map(sym=>[sym,{price:price(sym),time:at}])),
  peer:async()=>({scalpLedger:{started:now,delta:0,positions:[],paperOrders:[]}})});
 await run();await run();
 if(!mode.endsWith('up')&&!down){assert.equal(l.trades.length,0);return;}
 const expected=us?[down?'SH':'SPY']:down?['251340','114800']:['229200','069500'];
 assert.deepEqual(l.positions.map(p=>p.symbol),expected,JSON.stringify(l.tacticalIntraday.openings));
 assert.equal(l.positions.at(-1).quantity,1);
 assert.equal(l.trades.length,expected.length);assert.equal(l.paperOrders.length,0);
 if(us){
  assert.ok(l.trades[0].costs.fxSpread>0&&l.trades[0].fxRate===1300);
  assert.ok(-l.delta<=1e6);
 }
 const time=open+150*60000;
 executeScalp(s,{market,regularStart:open,regularEnd:close,now:time,sessionKind:'REGULAR',monitor:true,fx:{...fx,from:time,until:time+60000},
  quotes:new Map(expected.map(sym=>[sym,{time,price:price(sym)}])),
  books:new Map(expected.map(sym=>[sym,{currency,timestamp:new Date(time).toISOString(),bids:[{price:price(sym),volume:5000}],asks:[{price:price(sym)*1.0005,volume:5000}]}]))});
 assert.equal(l.positions.length,0);assert.equal(l.trades.length,2*expected.length);
 assert.equal(l.delta+Math.round((l.usdFlow??0)*fx.rate),l.trades.reduce((n,x)=>n+x.realized,0));
 if(us){
  assert.ok(l.usdFlow>0);
  assert.equal(l.trades.at(-1).costs.fxSpread,0);
  assert.equal(l.trades.at(-1).wallet.balance,l.usdFlow);
 }
});

import {BOX,boxWindow} from '../server/scalp-direction.mjs';
for(const mode of ['confirm','flatConfirm','lateConfirm','missingConfirm','profit','profitThin','profitStop','profitStale','long','inverse','weak','stale','factor','spread','US','early'])test('replacement box '+mode,async t=>{
 const {s}=paired(),l=s.scalpLedger,waiting=mode.toLowerCase().includes('confirm');let at=start+(mode==='early'?90:91)*60000+12000;
 l.strategy=BOX;
 t.mock.timers.enable({apis:['Date'],now:at});
 const symbol=mode==='inverse'?'252670':'122630';let stamp=new Date(at).toISOString();
 let reads=0;
 const client={async get(path,args){
  reads++;
  if(path==='candles')return {candles:Array.from({length:waiting&&mode!=='missingConfirm'&&at>start+92*60000?32:31},(_,i)=>{
   if(i===31)return {timestamp:new Date(start+92*60000).toISOString(),currency:'KRW',volume:200000,openPrice:10000,lowPrice:9995,highPrice:10010,closePrice:mode==='flatConfirm'?10000:10005};
   const cross=i===30&&symbol===args.symbol;
   return {timestamp:new Date(start+(61+i)*60000).toISOString(),currency:'KRW',volume:cross&&mode!=='weak'?300000:200000,
    openPrice:9980,lowPrice:!waiting&&mode!=='inverse'&&i>=26?9970:9960,highPrice:cross?10005:9990,closePrice:cross?10000:9980};
  })};
  if(path==='stocks')return [{symbol,status:'ACTIVE',name:'ETF',currency:'KRW',securityType:'ETF',leverageFactor:mode==='factor'?1:mode==='inverse'?-2:2}];
  if(path.endsWith('warnings'))return [];
  if(path==='price-limits')return {lowerLimitPrice:5000,upperLimitPrice:15000,timestamp:stamp};
  if(path==='orderbook')return {timestamp:stamp,currency:'KRW',asks:[{price:10005,volume:5000}],bids:[{price:mode==='spread'?9700:9995,volume:5000}]};
  throw Error(path);
 }};
 const run=()=>minuteScalp(s,client,{market:mode==='US'?'US':'KR',date,start,end,now:at,fx:{rate:1,from:at,until:at+60000},
  load:async()=>new Map([[symbol,{price:10000,time:mode==='stale'?at-100000:at}]]),
  peer:async()=>({scalpLedger:{started:now,delta:0,positions:[],paperOrders:[]}})});
 await run();const count=reads;await run();assert.equal(reads,count);
 assert.equal(l.paperOrders.length,0);
 if(waiting){
  assert.equal(l.trades.length,0);assert.ok(l.box.pendingBreakout);
  const advance=async n=>{at+=n*60000;stamp=new Date(at).toISOString();t.mock.timers.setTime(at);await run()};
  await advance(mode==='lateConfirm'?2:1);
  assert.equal(l.box.done,date);assert.ok(!l.box.pendingBreakout);
  assert.equal(l.trades.length,mode==='confirm'?1:0,JSON.stringify(l.box));
  if(mode!=='confirm'){await advance(1);assert.equal(l.trades.length,0)}
  else assert.equal(l.positions[0].tacticalIntraday.barTime,start+92*60000);
  return;
 }
 if(!mode.startsWith('profit')&&!['long','inverse'].includes(mode)){assert.equal(l.trades.length,0);return;}
 assert.equal(l.positions[0]?.symbol,symbol,JSON.stringify(l.box));
 assert.equal(l.positions[0].quantity,99);
 assert.equal(l.positions[0].tacticalIntraday.stop,10005*.993);
 assert.ok(-l.delta<=1e6&&l.delta<0);
 function tick(time,price,volume=5000){
  executeScalp(s,{market:'KR',regularStart:start,regularEnd:end,now:time,sessionKind:'REGULAR',monitor:true,
   quotes:new Map([[symbol,{time,price}]]),books:new Map([[symbol,{timestamp:new Date(time).toISOString(),currency:'KRW',asks:[{price:price+5,volume:5000}],bids:[{price,volume}]}]]),fx:{rate:1,from:time,until:time+60000}});
 }
 if(mode.startsWith('profit')){
  const time=at+5*60000,bar=Math.floor(time/60000)*60000;
  t.mock.timers.tick(5*60000);
  const feed={async get(path,{symbol}){
   assert.equal(path,'candles');
   return {candles:Array.from({length:31},(_,i)=>({
    timestamp:new Date(bar-(30-i)*60000).toISOString(),currency:'KRW',volume:i>=28?40:100,
    openPrice:10030,lowPrice:10020,closePrice:10030,highPrice:i===27?10070:10040
   }))};
  }};
  await minuteScalp(s,feed,{market:'KR',date,start,end,now:time,fx:{rate:1,from:time,until:time+60000}});
  const plan=l.positions[0].tacticalIntraday;
  assert.deepEqual(plan.profitSignal,{bar,step:1});
  if(mode==='profitStop'){tick(time,9900);assert.equal(l.positions.length,0);return;}
  if(mode==='profitStale'){tick(time+60000,10040);assert.equal(l.positions[0].quantity,99);return;}
  tick(time,10010);assert.equal(l.positions[0].quantity,99);
  tick(time+1000,10040,mode==='profitThin'?3:5000);
  const left=mode==='profitThin'?96:75;
  assert.equal(l.positions[0].quantity,left);
  assert.equal(l.paperOrders.length,0);
  tick(time+2000,10040);assert.equal(l.positions[0].quantity,left);
  assert.equal(plan.profitStage,1);
  plan.profitSignal={bar:bar+60000,step:2};
  tick(time+60000,9990);assert.equal(l.positions[0].quantity,Math.ceil(left/2));
  tick(at+7200000,9990);assert.equal(l.positions.length,0);
  assert.equal(boxRounds(l.trades,0).length,1);
  return;
 }
 tick(at+60000,10200);tick(at+600000,10000);assert.equal(l.positions.length,1);
 tick(at+1200000,mode==='long'?9900:10000);
 if(mode==='inverse'){assert.equal(l.positions.length,1);tick(at+7200000,10000);}
 assert.equal(l.positions.length,0);
 assert.match(l.trades.at(-1).reason,mode==='long'?/0.7% 손절/:/시간 청산/);
 assert.equal(l.box.done,date);
});
test('box clock leaves full holding window before flatten',()=>{
 assert.ok(boxWindow(start,start+380*60000,start+253*60000));
 assert.ok(!boxWindow(start,start+380*60000,start+254*60000));
});

import {boxRounds,reentryView} from '../server/scalp-ledger.mjs';
test('box comparison uses net round trips only, including partial exits',()=>{
 const fill=(side,quantity,cashAmount,time)=>({side,quantity,cashAmount,time,symbol:'122630',tacticalIntraday:{kind:BOX,barTime:now}});
 const rows=[fill('BUY',3,30010,now),fill('SELL',1,10005,now+1)];
 assert.equal(boxRounds(rows,now).length,0);
 rows.push(fill('SELL',2,20015,now+2));
 assert.equal(boxRounds(rows,now)[0].pnl,10);
 assert.equal(boxRounds(rows,now+1).length,0);
});
for(const mode of ['same','opposite','timeLoss','profit'])test('independent box reentry '+mode,async t=>{
 const {s}=paired(),l=s.scalpLedger;
 l.strategy=BOX;
 let at=start+91*60000+12000,symbol='122630',price=10000,volume=300000,reads=0;
 t.mock.timers.enable({apis:['Date'],now:at});
 const client={async get(path,args){
  const stamp=new Date(at).toISOString();
  if(path==='candles'){
   reads++;
   return {candles:Array.from({length:31},(_,i)=>{
    const cross=i===30&&symbol===args.symbol;
    return {timestamp:new Date(Math.floor(at/60000)*60000-(30-i)*60000).toISOString(),currency:'KRW',volume:cross?volume:200000,
     openPrice:price-20,lowPrice:price-(at===start+91*60000+12000&&i>=26?30:40),highPrice:cross?price+5:price-10,closePrice:cross?price:price-20};
   })};
  }
  if(path==='stocks')return [{symbol,status:'ACTIVE',name:'ETF',currency:'KRW',securityType:'ETF',leverageFactor:symbol==='122630'?2:-2}];
  if(path.endsWith('warnings'))return [];
  if(path==='price-limits')return {lowerLimitPrice:5000,upperLimitPrice:15000,timestamp:stamp};
  if(path==='orderbook')return {timestamp:stamp,currency:'KRW',asks:[{price:price+5,volume:5000}],bids:[{price:price-5,volume:5000}]};
  throw Error(path);
 }};
 const load=async()=>new Map([[symbol,{price,time:at}]]);
 const run=async minutes=>{
  at+=minutes*60000;t.mock.timers.setTime(at);
  await minuteScalp(s,client,{market:'KR',date,start,end,now:at,fx:{rate:1,from:at,until:at+60000},load,
   peer:async()=>({scalpLedger:{started:now,delta:0,positions:[],paperOrders:[]}})});
 };
 await run(0);
 assert.equal(l.positions.length,1);
 const timed=['timeLoss','profit'].includes(mode);
 at+=(timed?120:1)*60000;t.mock.timers.setTime(at);
 price=timed?(mode==='profit'?10300:10000):9900;
 executeScalp(s,{market:'KR',regularStart:start,regularEnd:end,now:at,sessionKind:'REGULAR',monitor:true,
  quotes:await load(),books:new Map([[symbol,await client.get('orderbook')]]),fx:{rate:1,from:at,until:at+60000}});
 assert.equal(l.positions.length,0);
 const original=()=>structuredClone([l.trades,l.delta,l.paperOrders,l.positions,l.liquidityUsage,l.box,s.trades,s.cash]);
 const before=original(),count=reads;
 await run(21);assert.equal(reads,count);
 if(mode==='same'){
  volume=400000;price=10000;await run(1);assert.equal(l.reentry.positions.length,0);
  volume=300000;price=10100;await run(1);assert.equal(l.reentry.positions.length,0);
 }
 if(mode==='opposite'){symbol='252670';price=9900;}
 else{price=10100;volume=400000;}
 await run(1);
 assert.deepEqual(original(),before);
 if(mode==='timeLoss'){assert.equal(l.reentry.trades.length,0);assert.match(l.reentry.status,/순이익 미달/);return;}
 assert.equal(l.reentry.positions[0]?.symbol,symbol,l.reentry.status);
 assert.equal(reentryView(l).extra.count,0);
 const entries=l.reentry.trades.length;
 await run(0);assert.equal(l.reentry.trades.length,entries);
 price-=150;await run(1);
 const r=reentryView(l);
 assert.equal(r.base.count,1);assert.equal(r.extra.count,1);assert.ok(r.extra.pnl<0);
 assert.equal(r.extra.pnl,l.reentry.delta);assert.equal(r.base.pnl,l.delta);
 assert.equal(r.combined.pnl,l.delta+l.reentry.delta);
 assert.deepEqual(original(),before);
});

import {inverseView} from '../server/scalp-ledger.mjs';
for(const mode of ['stop','time','flat','stale','weak','wrong','spread','base','simultaneous','relaxed','recover','tooWeak'])test('independent 1x inverse trial '+mode,async t=>{
 const {s}=paired(),l=s.scalpLedger;
 l.strategy=BOX;
 let at=start+91*60000+12000,price=10000,reads=0;
 t.mock.timers.enable({apis:['Date'],now:at});
 const client={async get(path,args){
  const stamp=new Date(at).toISOString();
  if(path==='candles'){
   if(args.symbol==='069500')reads++;
   const idx=args.symbol==='069500',inv=args.symbol==='114800';
   return {candles:Array.from({length:31},(_,i)=>{
    const time=args.before?start+(1+i)*60000:Math.floor(at/60000)*60000-(30-i)*60000;
    const bull=args.symbol==='122630'&&['base','simultaneous'].includes(mode);
    const close=idx?(args.before||mode==='flat'?10000:['relaxed','recover'].includes(mode)?9980-2*i:9900-3*i):inv?['relaxed','recover'].includes(mode)?9850+i*5:mode==='tooWeak'?9910+i*3:9790+i*7:bull&&i===30?10000:9960;
    return {timestamp:new Date(time-(mode==='stale'&&inv?60000:0)).toISOString(),currency:'KRW',
     volume:inv&&mode==='weak'&&i>25?100000:bull&&i===30?400000:200000,
     openPrice:args.before?10000:close-5,lowPrice:close-10,highPrice:close+2,closePrice:close};
   })};
  }
  if(path==='stocks')return [{symbol:args.symbols,status:'ACTIVE',name:'ETF',currency:'KRW',securityType:'ETF',leverageFactor:args.symbols==='122630'?2:mode==='wrong'?-2:-1}];
  if(path.endsWith('warnings'))return [];
  if(path==='price-limits')return {lowerLimitPrice:5000,upperLimitPrice:15000,timestamp:stamp};
  if(path==='orderbook')return {timestamp:stamp,currency:'KRW',asks:[{price:price+5,volume:5000}],bids:[{price:price-(mode==='spread'?50:5),volume:5000}]};
  throw Error(path);
 }};
 const run=async minutes=>{
  at+=minutes*60000;t.mock.timers.setTime(at);
  await minuteScalp(s,client,{market:'KR',date,start,end,now:at,fx:{rate:1,from:at,until:at+60000},
   load:async(_,symbols)=>new Map(symbols.map(symbol=>[symbol,{price,time:at}])),
   peer:async()=>({scalpLedger:{started:now,delta:0,positions:[],paperOrders:[]}})});
 };
 if(mode==='base')l.box={done:date,bar:at-60000};
 const snapshot=()=>structuredClone([s.cash,s.trades,s.positions,l.delta,l.positions,l.trades,l.liquidityUsage,l.paperOrders]);
 const before=snapshot();
 await run(0);
 const trial=l.inverseStudy;
 assert.equal(reads,mode==='base'?0:2);
 const primary=['stop','time','simultaneous','relaxed','recover'].includes(mode);
 if(!primary)assert.deepEqual(snapshot(),before);
 else{
  assert.deepEqual(snapshot().slice(0,3),before.slice(0,3));
  assert.equal(l.positions[0]?.symbol,'114800');
  assert.equal(l.positions[0].tacticalIntraday.primaryInverse,true);
  assert.equal(l.positions[0].quantity,99);
  assert.equal(l.box.done,date);
  assert.equal(l.positions[0].tacticalIntraday.stop,10005*.993);
  assert.ok(l.delta<0&&l.delta>=-1000000);
 }
  if(mode==='recover'){
   let pages=0;
   const feed={async get(path,args){
    assert.equal(path,'candles');
    const index=args.symbol==='069500';
    if(args.before)pages++;
    const last=Math.floor(((args.before?Date.parse(args.before)-60000:at)-start)/60000);
    return {candles:Array.from({length:Math.min(last,200)},(_,i)=>{
     const m=last-Math.min(last,200)+1+i;
     const close=index?(m<200?10000:m<206?10020:10050):10060;
     return {timestamp:new Date(start+m*60000).toISOString(),currency:'KRW',
      volume:m===200?160:100,openPrice:close-1,lowPrice:close-2,highPrice:close+2,closePrice:close};
    })};
   }};
   const scan=async minutes=>{
    at+=minutes*60000;t.mock.timers.setTime(at);
    await minuteScalp(s,feed,{market:'KR',date,start,end,now:at});
   };
   const tick=bid=>executeScalp(s,{market:'KR',regularStart:start,regularEnd:end,now:at,sessionKind:'REGULAR',monitor:true,
    quotes:new Map([['114800',{time:at,price:bid}]]),books:new Map([['114800',{currency:'KRW',timestamp:new Date(at).toISOString(),
     asks:[{price:bid+5,volume:5000}],bids:[{price:bid,volume:5000}]}]]),fx:{rate:1,from:at,until:at+60000}});
   await scan(110);assert.equal(pages,1);
   tick(10060);tick(10060);assert.equal(l.positions[0].quantity,75);
   assert.match(l.trades.at(-1).reason,/VWAP/);
   await scan(5);tick(10010);assert.equal(l.positions[0].quantity,75);
   tick(10040);assert.equal(l.positions[0].quantity,38);
   assert.match(l.trades.at(-1).reason,/저점 상승/);
   tick(9900);assert.equal(l.positions.length,0);
   assert.equal(boxRounds(l.trades,0).length,1);
   assert.equal(trial.trades.length,0);
   return;
  }
 if(mode==='relaxed'){
  assert.equal(trial.trades.length,0);
  await run(1);assert.equal(l.trades.length,1);
  return;
 }
 assert.equal(l.reentry.trades.length,0);
 if(!['stop','time','simultaneous'].includes(mode)){assert.equal(trial.trades.length,0);return;}
 assert.equal(trial.positions[0]?.symbol,'114800',trial.status);
 assert.equal(trial.positions[0].quantity,99);
 assert.ok(-trial.delta<=1e6&&trial.delta<0);
 assert.equal(inverseView(l).pending,1);
 const afterPrimary=snapshot();
 price=mode==='stop'?9900:10200;
 await run(mode==='stop'?1:120);
 assert.equal(trial.positions.length,0);
 if(mode==='simultaneous'){
  assert.equal(l.positions[0].symbol,'114800');
  assert.equal(inverseView(l).combined.count,0);
  return;
 }
 assert.deepEqual(snapshot(),afterPrimary);
 executeScalp(s,{market:'KR',regularStart:start,regularEnd:end,now:at,sessionKind:'REGULAR',monitor:true,
  quotes:new Map([['114800',{time:at,price}]]),books:new Map([['114800',await client.get('orderbook',{})]]),fx:{rate:1,from:at,until:at+60000}});
 assert.equal(l.positions.length,0);
 assert.equal(l.trades.length,2);
 assert.match(l.trades.at(-1).reason,mode==='stop'?/손절/:/시간 청산/);
 const view=inverseView(l);
 assert.equal(view.inverse.pnl,trial.delta);assert.equal(view.combined.pnl,trial.delta);
 assert.equal(view.base.count,1);assert.equal(view.history[0].delta,trial.delta-l.delta);
 assert.equal(view.inverse.wins,mode==='time'?1:0);
 await run(1);assert.equal(trial.trades.length,2);
 assert.equal(l.trades.length,2);
});
test('1x comparison replaces a same-day primary fill, and carries earlier shared results once',()=>{
 const fill=(barTime,side,cashAmount,symbol='122630')=>({symbol,time:barTime,quantity:1,side,cashAmount,tacticalIntraday:{kind:BOX,barTime}});
 const trade=(at,pnl,symbol)=>[fill(at,'BUY',10000,symbol),fill(at,'SELL',10000+pnl,symbol)];
 const date=new Date(now+32400000).toISOString().slice(0,10);
 const view=inverseView({positions:[],trades:[...trade(now-86400000,500),...trade(now,200)],inverseStudy:{
  since:now-86400000,attempts:{[date]:{bar:now}},positions:[],trades:trade(now,-100,'114800')}});
 assert.equal(view.base.pnl,700);assert.equal(view.combined.pnl,400);assert.equal(view.inverse.pnl,-100);
 assert.equal(view.history[0].delta,-300);assert.equal(view.combined.count,2);
});

import {boxProfitSignal} from '../server/box-profit.mjs';
test('box profit keeps aligned momentum, flips direction for inverse and rejects incomplete series',()=>{
 const rows=Array.from({length:31},(_,i)=>({time:(i+1)*60000,volume:i>=28?40:100,close:10030,open:10030,high:i===27?10070:10040}));
 const index=rows.map(r=>({...r,close:10000}));
 const input={rows,index,bar:31*60000,entryBar:26*60000,price:10000,factor:2};
 index.at(-1).close=10030;
 assert.equal(boxProfitSignal(input),undefined);
 assert.equal(boxProfitSignal({...input,factor:-2}).step,1);
 index.at(-1).close=9970;
 assert.equal(boxProfitSignal({...input,factor:-2}),undefined);
 assert.equal(boxProfitSignal(input).step,1);
 assert.equal(boxProfitSignal({...input,rows:rows.slice(1)}),undefined);
 rows.at(-1).high=10080;
 assert.equal(boxProfitSignal(input),undefined);
});
test('box reversal requires both VWAP closes and double volume on a red candle after first fill',()=>{
 const rows=Array.from({length:31},(_,i)=>({time:(i+1)*60000,volume:100,close:i>=29?9980:10000,open:10000,high:10000}));
 const x={rows,index:rows,bar:31*60000,entryBar:26*60000,price:10000,factor:2,stage:1};
 assert.equal(boxProfitSignal(x),undefined);
 rows.at(-1).volume=200;
 assert.equal(boxProfitSignal(x).step,2);
 assert.equal(boxProfitSignal({...x,stage:2}),undefined);
 rows.at(-2).close=10000;
 assert.equal(boxProfitSignal(x),undefined);
});

import {inverseProfitSignal} from '../server/box-profit.mjs';
test('inverse recovery requires session coverage, two closes, a volume surge and a prior profit peak',()=>{
 const index=Array.from({length:100},(_,i)=>({time:(i+1)*60000,volume:i===98?150:100,close:i<98?10000:10020,open:10000}));
 const rows=index.slice(-9).map(r=>({...r,high:10050,close:10030}));
 const x={rows,index,start:0,bar:100*60000,entryBar:91*60000,price:10000};
 assert.equal(inverseProfitSignal(x).step,1);
 assert.equal(inverseProfitSignal({...x,index:index.slice(1)}),undefined);
 assert.equal(inverseProfitSignal({...x,rows:rows.slice(1)}),undefined);
 assert.equal(inverseProfitSignal({...x,price:10005}),undefined);
 index[98].volume=149;assert.equal(inverseProfitSignal(x),undefined);
 index[98].volume=150;index[99].close=9999;assert.equal(inverseProfitSignal(x),undefined);
});

for(const blocked of ['069500','100002'])test('KR chart queue timeout at '+blocked+' preserves only completed candidates',async t=>{
 t.mock.timers.enable({apis:['Date'],now});
 const s=fixture().s;
 activatePair(s,now);
 s.adaptiveStrategy={enabled:true,version:'adaptive-v2-indicators',start,assets:{},volumeHistory:[],readBudget:{bucket:Math.floor(now/300000),used:12,startedAt:now}};
 const currency='KRW',benchmark='069500',price=10000;
 s.regimeAllocation.assets={[benchmark]:[{close:price}]};
 const symbols=Array.from({length:31},(_,i)=>String(100000+i));
 const calls=[],quotes=new Map();
 const client={async get(path,args){
  if(path==='stocks/all')return symbols.map(symbol=>({symbol,name:symbol,securityType:'STOCK'}));
  if(path==='rankings')return {rankedAt:new Date(now).toISOString(),rankings:symbols.map(symbol=>({symbol,currency}))};
  if(path==='prices')return symbols.map(symbol=>({symbol,currency,lastPrice:price,timestamp:new Date(now).toISOString()}));
  throw Error(path);
 },async rankedMinuteChart(symbol){
  calls.push(symbol);
  if(symbol===blocked)throw Object.assign(Error('private'),{status:429,code:'chart-queue-timeout',retryAfter:4});
  return {candles:Array.from({length:60},(_,i)=>({timestamp:new Date(start+(i+1)*60000).toISOString(),currency,
   openPrice:price,highPrice:price+20,lowPrice:price-20,closePrice:price+i%2*5,volume:1e6}))};
 }};
 await prepareTacticalScan(s,{date},client,{now,start,end,quotes});
 const a=s.tacticalIntraday,scan=a.barScan;
 assert.equal(scan.issue,'분봉 대기 시간 초과');
 assert.equal(scan.retryAfter,4);
 assert.equal(calls.length,blocked===benchmark?1:5);
 assert.equal(scan.ready,blocked===benchmark?0:3);
 assert.equal(!!scan.failed,blocked===benchmark);
 assert.equal(a.signals[blocked],undefined);
 assert.equal(JSON.stringify(scan).includes('private'),false);
});

import {entryTickStress,tacticalExecutionPlan as stressPlan} from '../server/tactical-intraday.mjs';
test('KR entry screens round-trip tick cost without rewriting targets or real fills',()=>{
 const config={commissionBps:1.5,taxBps:20};
 const plan=stressPlan({type:'주식',stop:9950},config,'KR',10000,9990);
 const before=structuredClone(plan);
 assert.ok(plan.allowed);
 const check=entryTickStress('KR','주식',plan,config);
 assert.equal(check.pass,false);
 assert.ok(Math.abs(check.stressedCostPct-(10010/9980-1+.0023))<1e-10);
 assert.ok(entryTickStress('KR','주식',{...plan,target:10120},config).pass);
 assert.deepEqual(plan,before);
});
test('KR lower tick at an exact price boundary and ETF tax exemption',()=>{
 const c={commissionBps:1.5,taxBps:20};
 for(const [type,entry,up,down] of [['주식',20000,50,10],['주식',200000,500,100],['ETF',2000,5,1],['ETF',4000,5,5]]){
  const plan=stressPlan({type,stop:entry*.99},c,'KR',entry,entry);
  const r=entryTickStress('KR',type,plan,c);
  assert.ok(Math.abs(r.stressedCostPct-((entry+up)/(entry-down)-1+(type==='ETF'?.0003:.0023)))<1e-10);
 }
});

test('US main cost stress includes both FX charges and commissions once without KR tax',()=>{
 const config={commissionBps:10,fxSpreadBps:10,taxBps:20};
 for(const type of ['ETF','주식']){
  const plan=stressPlan({type,leveraged:type==='ETF',stop:37.15416*(1-.0062561)},config,'US',37.15416,37.08);
  assert.ok(plan.allowed);
  const stress=entryTickStress('US',type,plan,config);
  assert.equal(stress.pass,false);
  assert.ok(Math.abs(stress.stressedCostPct-(37.16416/37.07-1+.004))<1e-10);
  assert.ok(entryTickStress('US',type,{...plan,target:38},config).pass);
 }
});
test('US tick stress uses the lower increment below one dollar',()=>{
 const config={commissionBps:10,fxSpreadBps:10};
 const plan={reference:1,target:1.05,costBuffer:2,estimatedCostPct:.004};
 const stress=entryTickStress('US','주식',plan,config);
 assert.ok(Math.abs(stress.stressedCostPct-(1.01/.9999-1+.004))<1e-10);
});

import {inverseRangePass} from '../server/scalp-direction.mjs';
import {MAIN_ENTRY_VERSION} from '../server/main-entry-policy.mjs';
test('main allocation-only policy blocks new cash buys while keeping a held stop executable',()=>{
 const {s,symbol,context}=paired();s.tacticalIntraday.signals[symbol].candidate={kind:'MOMENTUM_FAST',model:MODEL};splitSignals(s,now);
 const untouched=structuredClone(s.scalpLedger),before=s.cash;
 s.tacticalIntraday.entryQuality={version:MAIN_ENTRY_VERSION,enabled:true,policy:'allocation-only'};
 assert.equal(executePaper(s,context()).filter(t=>t.symbol===symbol).length,0);assert.equal(s.cash,before);assert.deepEqual(s.scalpLedger,untouched);
 delete s.tacticalIntraday.entryQuality;assert.equal(executePaper(s,context()).filter(t=>t.symbol===symbol&&t.side==='BUY').length,1);
 s.tacticalIntraday.entryQuality={version:MAIN_ENTRY_VERSION,enabled:true,policy:'allocation-only'};
 executePaper(s,context(now+5000,9800,1e6,true));assert.ok(!s.positions.some(p=>p.symbol===symbol));assert.match(s.trades.findLast(t=>t.symbol===symbol).reason,/손절/);
});
for(const excess of [.01,10])test('main quality filters only weak cost-relative stock entries: '+excess,()=>{
 const {s,symbol,context}=paired();s.tacticalIntraday.signals[symbol].candidate={kind:'MOMENTUM_FAST',model:MODEL,excess};splitSignals(s,now);
 s.tacticalIntraday.entryQuality={version:MAIN_ENTRY_VERSION,enabled:true,policy:'excess-cost-v1'};
 const fills=executePaper(s,context()).filter(t=>t.symbol===symbol&&t.side==='BUY');assert.equal(fills.length,excess===10?1:0);
 if(fills.length)assert.equal(fills[0].tacticalIntraday.entryQuality.policy,'excess-cost-v1');else assert.equal(s.tacticalIntraday.decisions.at(-1).phase,'entry-quality');
});
test('primary inverse uses the bid, ask, tick size and round-trip fees',()=>{
 assert.ok(inverseRangePass(9,1000,999,.0003));
 assert.ok(!inverseRangePass(8,1000,999,.0003));
 assert.ok(!inverseRangePass(9,1000,998,.0003));
 assert.ok(!inverseRangePass(9,1000,999,.001));
 assert.ok(!inverseRangePass(19,2000,1999,.0003));
 assert.ok(inverseRangePass(20,2000,1999,.0003));
 assert.ok(!inverseRangePass(undefined,1000,999,.0003));
});
