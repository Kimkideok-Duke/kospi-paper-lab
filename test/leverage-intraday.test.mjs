import{test}from'node:test';import assert from'node:assert/strict';
import{leverageDecision,leverageBuyAllowed,leverageExitReason,refreshLeverageInfo,enableIntradayPolicy,intradayExitReason}from'../server/leverage-intraday.mjs';
import{analyticsView}from'../server/paper-analytics.mjs';
import{upgradePaper,executePaper}from'../server/paper-model.mjs';
import{initialState}from'../server/engine.mjs';import{initialUsState}from'../server/us-engine.mjs';
const MIN=60000,date='2026-12-04';
function fixture(market){
 const start=Date.parse(market==='KR'?date+'T09:00:00+09:00':date+'T09:30:00-05:00'),end=start+(market==='KR'?380:210)*MIN,now=start+60*MIN;
 const s=upgradePaper(market==='KR'?initialState():initialUsState(),market,now);s.capitalRisk.enabled=false;
 const r={startTime:new Date(start).toISOString(),endTime:new Date(end).toISOString(),...(market==='KR'?{singlePriceAuctionStartTime:new Date(end).toISOString()}:{})};
 s.calendar={result:{today:{date,...(market==='KR'?{integrated:{regularMarket:r}}:{regularMarket:r})}}};
 const stock={symbol:market==='KR'?'122630':'SQQQ',type:'ETF',name:'레버리지 ETF',quantity:10,price:10000,priceUsd:100,entry:10000,entryPrice:10000,entryUsd:100,entryTime:now,costKrw:100000,nativeCost:market==='KR'?100000:1000};
 return {s,market,start,end,now,stock};
}
function ctx(f,time,volume=100){const price=f.market==='KR'?10000:100;return{market:f.market,now:time,regularStart:f.start,regularEnd:f.end,monitor:true,reasonFor:()=>null,
 fx:{rate:1,from:time-1000,until:time+MIN},quotes:new Map([[f.stock.symbol,{price,time}]]),books:new Map([[f.stock.symbol,{currency:f.market==='KR'?'KRW':'USD',timestamp:new Date(time).toISOString(),asks:[{price:price*1.0001,volume}],bids:[{price:price*.9999,volume}]}]])};}
for(const market of ['KR','US'])test(market+' all-strategy day-trading policy exits ordinary stocks, blocks after-close buys, preserves history and never pauses at the 2% goal',()=>{
 const f=fixture(market);f.stock={...f.stock,symbol:market==='KR'?'005930':'AAPL',name:'일반 주식',type:'주식'};f.s.positions.push(f.stock);
 const cash=f.s.cash,history=structuredClone(f.s.trades),count=f.s.versions.length;assert.equal(enableIntradayPolicy(f.s,market,f.now),true);assert.equal(enableIntradayPolicy(f.s,market,f.now),false);assert.equal(f.s.versions.length,count+1);assert.equal(f.s.cash,cash);assert.deepEqual(f.s.trades,history);
 assert.equal(leverageBuyAllowed(f.s,f.stock,market,f.end+MIN),false);assert.equal(leverageBuyAllowed(f.s,f.stock,market,f.now),true);
 executePaper(f.s,ctx(f,f.end-5*MIN));assert.equal(f.s.positions.length,0);assert.match(f.s.trades.at(-1).reason,/전 전략 당일매매/);
 const ordinary={...f.stock,entryTime:f.now-86400000};assert.match(intradayExitReason(f.s,ordinary,market,f.now),/전 전략 당일매매/);
 f.s.daily=[{date,open:10000000,close:10250000}];const goal=analyticsView(f.s,market).dailyGoal;assert.equal(goal.achieved,true);assert.equal(goal.stopTradingOnTarget,false);assert.equal(goal.targetAmount,200000);assert.equal(leverageBuyAllowed(f.s,f.stock,market,f.now),true);
});
for(const market of ['KR','US'])test(market+' leveraged and inverse leveraged entry allowed only before closing cutoff, including early close and extended sessions',()=>{
 const f=fixture(market);assert.equal(leverageBuyAllowed(f.s,f.stock,market,f.now),true);
 for(const t of [f.start-MIN,f.end-5*MIN,f.end+MIN])assert.equal(leverageBuyAllowed(f.s,f.stock,market,t),false);
 const pending={...f.stock,side:'BUY',id:'old',status:'PENDING',quantity:10,filledQuantity:0,createdAt:f.now,expiresAt:f.end};f.s.paperOrders.push(pending);
 executePaper(f.s,{...ctx(f,f.end-5*MIN),monitor:false,candidates:[{...f.stock,momentum:1,validPrice:()=>true,reason:'any strategy'}]});
 assert.equal(pending.status,'CANCELED');assert.equal(f.s.positions.length,0);assert.equal(f.s.paperOrders.length,1);
});
for(const market of ['KR','US'])test(market+' existing leveraged holdings exit regardless of strategy or loss, partially then completely, without rewriting prior fills',()=>{
 const f=fixture(market);f.s.positions.push({...f.stock,reversal:{version:'legacy',stopPrice:1}});
 f.s.trades.push({id:'prior',symbol:f.stock.symbol,side:'BUY',quantity:10,reason:'legacy purpose'});const prior=structuredClone(f.s.trades[0]);
 f.s[market==='KR'?'domesticReversal':'usReversal']={enabled:true,assets:{}};
 const time=f.end-5*MIN;executePaper(f.s,ctx(f,time,3));const o=f.s.paperOrders.at(-1);
 assert.equal(o.side,'SELL');assert.equal(o.status,'PARTIAL_FILLED');assert.equal(o.filledQuantity,3);assert.match(o.reason,/レ|레버리지 당일매매/);
 assert.ok(o.intradayLeverage);executePaper(f.s,ctx(f,time+5000,10));assert.equal(o.status,'FILLED');assert.equal(f.s.positions.length,0);
 assert.deepEqual(f.s.trades[0],prior);assert.ok(f.s.trades.at(-1).intradayLeverage);
});
test('unknown ETF entries fail closed; a normal inverse and ultra-short bond are not mistaken for leverage',async()=>{
 const f=fixture('KR'),unknown={symbol:'900000',type:'ETF',name:'알 수 없는 ETF'};
 assert.equal(leverageBuyAllowed(f.s,unknown,'KR',f.now),false);
 const calls=[],client={async get(path,p){calls.push(p.symbols);return [{symbol:'900000',securityType:'ETF',currency:'KRW',status:'ACTIVE',leverageFactor:'-1'}];}};
 await refreshLeverageInfo(f.s,client,[unknown],'KR',f.now);assert.equal(leverageDecision(f.s,unknown,'KR',f.now).leveraged,false);assert.equal(leverageBuyAllowed(f.s,unknown,'KR',f.end+MIN),true);
 await refreshLeverageInfo(f.s,client,[unknown],'KR',f.now+MIN);assert.equal(calls.length,1,'daily cache');
 const bond={symbol:'900001',type:'ETF',name:'Ultra Short Treasury ETF'};assert.equal(leverageDecision(f.s,bond,'KR',f.now).leveraged,false);
 assert.equal(leverageDecision(f.s,{symbol:'251340',type:'ETF',name:'KODEX 코스닥150선물인버스'},'KR',f.now).leveraged,false);
 const fail=fixture('US');await refreshLeverageInfo(fail.s,{get:async()=>{throw Error('unavailable');}},[unknown],'US',fail.now);assert.equal(leverageBuyAllowed(fail.s,unknown,'US',fail.now),false);
});
test('official positive and negative leverage metadata marks existing holdings; overnight remainder exits next premarket',async()=>{
 const f=fixture('US');f.stock={...f.stock,symbol:'NEWETF',name:'New fund',entryTime:f.now-86400000};f.s.positions=[f.stock];
 await refreshLeverageInfo(f.s,{get:async()=>[{symbol:'NEWETF',securityType:'ETF',currency:'USD',status:'ACTIVE',leverageFactor:'-2'}]},[],'US',f.now);
 assert.ok(f.stock.intradayLeverage);assert.match(leverageExitReason(f.s,f.stock,'US',f.start-60*MIN),/마감 전 청산/);
 assert.equal(leverageExitReason(f.s,f.stock,'US',f.now),f.stock.intradayLeverage.exitReason);
 const before=structuredClone(f.s.positions),trades=structuredClone(f.s.trades),cash=f.s.cash,versions=f.s.versions.length;
 upgradePaper(f.s,'US',f.now);upgradePaper(f.s,'US',f.now);assert.equal(f.s.versions.length,versions);assert.deepEqual(f.s.positions,before);assert.deepEqual(f.s.trades,trades);assert.equal(f.s.cash,cash);
});
