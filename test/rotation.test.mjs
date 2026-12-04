import{test}from'node:test';import assert from'node:assert/strict';
import{enableRotation,collectRotation,rotationBuyAllowed}from'../server/rotation.mjs';
import{enableIntradayPolicy}from'../server/leverage-intraday.mjs';import{initialState}from'../server/engine.mjs';import{initialUsState}from'../server/us-engine.mjs';import{upgradePaper,executePaper}from'../server/paper-model.mjs';
const MIN=60000,date='2026-12-04';
function fixture(market){const start=Date.parse(market==='KR'?date+'T09:00:00+09:00':date+'T09:30:00-05:00'),end=start+380*MIN;let time=start+60*MIN,mode='up';
 const s=upgradePaper(market==='KR'?initialState():initialUsState(),market,time);s.capitalRisk.enabled=false;s.cash=0;s.fx={rate:1};
 s.calendar={result:{today:{date,...(market==='KR'?{integrated:{regularMarket:{startTime:new Date(start).toISOString(),singlePriceAuctionStartTime:new Date(end).toISOString()}}}:{regularMarket:{startTime:new Date(start).toISOString(),endTime:new Date(end).toISOString()}})}}};
 const old=market==='KR'?'005930':'AAPL',next=market==='KR'?'000660':'MSFT',currency=market==='KR'?'KRW':'USD';
 s.positions=[{symbol:old,name:'old',type:'주식',quantity:10,entry:100,entryPrice:100,entryUsd:100,entryTime:time,costKrw:1000,nativeCost:1000,price:98.5,priceUsd:98.5,valueKrw:985}];enableIntradayPolicy(s,market,time);enableRotation(s,time);
 const c={symbol:next,name:'new',type:'주식',score:90,momentum:1.5,reason:'반등 후보',validPrice:()=>true};
 const quotes=()=>new Map([[old,{price:98.5,time}],[next,{price:101.5,time}]]);
 const book=symbol=>({currency,timestamp:new Date(time).toISOString(),asks:[{price:(symbol===old?98.5:101.5)+.01,volume:10000}],bids:[{price:(symbol===old?98.5:101.5)-.01,volume:10000}]});
 const series=symbol=>({candles:Array.from({length:31},(_,i)=>{const v=100+(symbol===next&&mode==='up'?1:-1)*i*.05;return{timestamp:new Date(time-(30-i)*MIN).toISOString(),currency,openPrice:v,closePrice:v,highPrice:v+.01,lowPrice:v-.01,volume:10000};})});
 const client={async get(path,p){if(path==='candles')return series(p.symbol);if(path==='orderbook')return book(p.symbol);throw Error('unexpected broker path '+path);}};
 const opts=()=>({market,now:time,start,end,quotes:quotes(),candidates:[c]});
 const ctx=()=>({market,now:time,regularStart:start,regularEnd:end,quotes:quotes(),books:new Map([[old,book(old)],[next,book(next)]]),candidates:[c],fx:{rate:1,from:time-1000,until:time+MIN},reasonFor:()=>null});
 return {s,c,old,next,start,end,client,opts,ctx,setTime:t=>time=t,setMode:m=>mode=m};
}
for(const market of ['KR','US'])test(market+' replacement needs two observations, sells without ordinary exit, and buys only after proceeds and a fresh confirmation',async()=>{
 const f=fixture(market);await collectRotation(f.s,f.client,f.opts());assert.equal(f.s.rotation.intent,undefined);
 await collectRotation(f.s,f.client,f.opts());assert.equal(f.s.rotation.samples.length,1);
 f.setTime(f.opts().now+5*MIN);await collectRotation(f.s,f.client,f.opts());assert.equal(f.s.rotation.intent.from,f.old);assert.equal(f.s.rotation.intent.to,f.next);
 assert.equal(rotationBuyAllowed(f.s,f.c,f.opts().now),false);const sale=executePaper(f.s,f.ctx());assert.equal(sale.length,1);assert.equal(sale[0].side,'SELL');assert.ok(sale[0].rotation);assert.match(sale[0].reason,/종목 교체/);assert.equal(f.s.positions.length,0);assert.ok(f.s.cash>0);
 f.setTime(f.opts().now+5*MIN);await collectRotation(f.s,f.client,f.opts());assert.equal(f.c.rotationApproved,true);const buy=executePaper(f.s,f.ctx());assert.equal(buy[0].symbol,f.next);assert.equal(buy[0].side,'BUY');assert.ok(buy[0].rotation);assert.ok(f.s.cash>=0);
});
test('replacement refuses missing evidence, sufficient cash and stale/future quotes, and never buys a deteriorated target after sale',async()=>{
 const f=fixture('US');f.s.cash=100000;await collectRotation(f.s,f.client,f.opts());assert.equal(f.s.rotation.samples.length,0);f.s.cash=0;
 await collectRotation(f.s,{get:async()=>null},f.opts());assert.equal(f.s.rotation.intent,undefined);
 await collectRotation(f.s,f.client,f.opts());f.setTime(f.opts().now+5*MIN);await collectRotation(f.s,f.client,f.opts());executePaper(f.s,f.ctx());
 f.setTime(f.opts().now+5*MIN);f.setMode('down');await collectRotation(f.s,f.client,f.opts());assert.equal(f.c.rotationApproved,undefined);assert.equal(rotationBuyAllowed(f.s,f.c,f.opts().now),false);
 const before=f.s.trades.length;executePaper(f.s,f.ctx());assert.equal(f.s.trades.length,before);
 const late=fixture('KR');await collectRotation(late.s,late.client,{...late.opts(),now:late.end-10*MIN});assert.equal(late.s.rotation,undefined);
});
test('partial rotation sale cannot pre-fund the target and missing/newer-than-allowed quotes never start a rotation',async()=>{
 const f=fixture('US');const stale=f.opts();stale.quotes.get(f.next).time-=90001;await collectRotation(f.s,f.client,stale);assert.equal(f.s.rotation.intent,undefined);
 const future=f.opts();future.quotes.get(f.next).time+=3001;await collectRotation(f.s,f.client,future);assert.equal(f.s.rotation.intent,undefined);
 await collectRotation(f.s,f.client,f.opts());f.setTime(f.opts().now+5*MIN);await collectRotation(f.s,f.client,f.opts());
 const ctx=f.ctx();ctx.books.get(f.old).bids[0].volume=1;executePaper(f.s,ctx);assert.equal(f.s.positions[0].quantity,9);
 f.setTime(f.opts().now+5*MIN);await collectRotation(f.s,f.client,f.opts());assert.equal(rotationBuyAllowed(f.s,f.c,f.opts().now),false);assert.equal(f.c.rotationApproved,undefined);
});
