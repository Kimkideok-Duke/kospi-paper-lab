import{test}from'node:test';import assert from'node:assert/strict';
import{collectBearishInverse,BULLISH_MARKETS,inverseFrame,bullishCanEnter,manageBullishPosition,attachBullishPosition,collectDirectionalCandidates}from'../server/bearish-inverse.mjs';
import{upgradePaper,executePaper}from'../server/paper-model.mjs';import{initialState}from'../server/engine.mjs';import{initialUsState}from'../server/us-engine.mjs';
import{refreshReversalDaily}from'../server/domestic-reversal.mjs';
const date='2026-12-04',MIN=60000;
function fixture(market){
 const cfg=BULLISH_MARKETS[market],scale=market==='KR'?100:1,start=Date.parse(date+(market==='KR'?'T09:00:00+09:00':'T09:30:00-05:00')),end=start+(market==='KR'?380:390)*MIN;
 const s=upgradePaper(market==='KR'?initialState():initialUsState(),market,start);
 s.calendar={result:{today:{date,...(market==='KR'?{integrated:{regularMarket:{startTime:new Date(start).toISOString(),singlePriceAuctionStartTime:new Date(end).toISOString(),endTime:new Date(end+10*MIN).toISOString()}}}:{regularMarket:{startTime:new Date(start).toISOString(),endTime:new Date(end).toISOString()}})},previousBusinessDay:{date:'2026-12-03'}}};
 s[market==='KR'?'domesticReversal':'usReversal']={enabled:true,assets:{}};
 const universe=[{symbol:cfg.symbol,name:cfg.name,type:'ETF'}],calls=[];let time=start+60*MIN,leverage=1,mode='up';
 const daily=()=>({candles:['2026-11-26','2026-11-27','2026-11-30','2026-12-01','2026-12-02','2026-12-03'].map(d=>({timestamp:d+'T00:00:00Z',currency:cfg.currency,openPrice:String(100*scale),highPrice:String(101*scale),lowPrice:String(99*scale),closePrice:String(100*scale),volume:'100000'}))});
 const minute=symbol=>({candles:Array.from({length:31},(_,i)=>{const v=(100+(mode==='up'?1:-1)*i*.05)*scale;return {timestamp:new Date(time-(30-i)*MIN).toISOString(),currency:cfg.currency,openPrice:String(v),closePrice:String(v),highPrice:String(v+.01*scale),lowPrice:String(v-.01*scale),volume:'10000'};})});
 const price=101.5*scale;
 const book=()=>({currency:cfg.currency,timestamp:new Date(time).toISOString(),asks:[{price:String(price+.01*scale),volume:'10000'}],bids:[{price:String(price-.01*scale),volume:'10000'}]});
 const client={requests:0,async get(path,p){calls.push(path);assert.ok(!path.includes('orders'));
  if(path==='candles')return p.interval==='1d'?daily():minute(p.symbol);
  if(path==='stocks')return[{symbol:cfg.symbol,status:'ACTIVE',currency:cfg.currency,securityType:'ETF',leverageFactor:String(leverage)}];
  if(path==='orderbook')return book();if(path.endsWith('/warnings'))return[];
  if(path==='price-limits')return{timestamp:new Date(time).toISOString(),lowerLimitPrice:50*scale,upperLimitPrice:200*scale};throw Error(path);}};
 const opts=()=>({market,date,now:time,start,end,universe,quotes:new Map([[cfg.benchmark,{price:(mode==='up'?101.5:98.5)*scale,time}]])});
 return{s,cfg,start,end,scale,price,client,calls,opts,book,minute,setTime:t=>time=t,setMode:v=>mode=v,setLeverage:v=>leverage=v};
}
const collect=f=>collectBearishInverse(f.s,f.client,{...f.opts(),bullish:true});
for(const market of ['KR','US'])test(market+' bullish direction accepts 2525ms quote/depth skew but rejects excess skew without fabricating observations',async()=>{
 const f=fixture(market),get=f.client.get.bind(f.client);let skew=2525;
 f.client.get=async(path,p)=>{const r=await get(path,p);return path==='orderbook'?{...r,timestamp:new Date(f.opts().now+skew).toISOString()}:r;};
 const opts=()=>{const o=f.opts();for(const q of o.quotes.values())q.time+=skew;return {...o,bullish:true};};
 await collectBearishInverse(f.s,f.client,opts());assert.equal(f.s.bullishIndex.samples.length,1);
 f.setTime(f.opts().now+5*MIN);skew=3000;assert.ok((await collectBearishInverse(f.s,f.client,opts()))?.directional);
 f.setTime(f.opts().now+5*MIN);skew=3001;const count=f.s.bullishIndex.samples.length;
 assert.equal(await collectBearishInverse(f.s,f.client,opts()),null);assert.equal(f.s.bullishIndex.status,'UNAVAILABLE');assert.equal(f.s.bullishIndex.samples.length,count);
});
const context=(f,candidates=[],time=f.opts().now,volume=10000)=>({market:f.opts().market,now:time,regularStart:f.start,regularEnd:f.end,
 quotes:new Map([[f.cfg.symbol,{price:f.price,time}]]),books:new Map([[f.cfg.symbol,{...f.book(),timestamp:new Date(time).toISOString(),bids:[{price:String(f.price-.01*f.scale),volume:String(volume)}]}]]),
 candidates,fx:{rate:f.opts().market==='US'?1400:1,from:time-1000,until:time+MIN},reasonFor:()=>null});
for(const market of ['KR','US'])test(market+' directional entry is independent of RSI, attributed through fills and exits after two weakening observations',async()=>{
 const f=fixture(market);assert.equal(await collect(f),null);assert.equal(f.s.bullishIndex.status,'CONFIRMING');
 await collect(f);assert.equal(f.s.bullishIndex.confirmed,false);
 f.setTime(f.opts().now+5*MIN);const c=await collect(f);assert.ok(c?.directional);assert.equal(c.inverse,undefined);
 const fills=executePaper(f.s,context(f,[c]));assert.equal(fills.length,1);assert.equal(fills[0].side,'BUY');assert.ok(fills[0].directional);assert.equal(fills[0].reversal,null);
 assert.ok(f.s.positions[0].directional);assert.equal(f.s.positions[0].reversal,undefined);assert.ok(f.s.cash>=0);
 const count=f.s.paperOrders.length;executePaper(f.s,context(f,[c]));assert.equal(f.s.paperOrders.length,count,'no purpose mixing or averaging');
 f.setMode('down');f.setTime(f.opts().now+5*MIN);await collect(f);assert.notEqual(f.s.bullishIndex.status,'WEAKENED');
 f.setTime(f.opts().now+5*MIN);await collect(f);assert.equal(f.s.bullishIndex.status,'WEAKENED');
 executePaper(f.s,{...context(f),monitor:true});assert.equal(f.s.positions.length,0);assert.match(f.s.trades.at(-1).reason,/추세 이탈 2회/);assert.ok(f.s.trades.at(-1).directional);
});
for(const market of ['KR','US'])test(market+' closing liquidation handles partial depth, carries remaining exit and never re-enters at close/extended session',async()=>{
 const f=fixture(market);await collect(f);f.setTime(f.opts().now+5*MIN);const c=await collect(f);executePaper(f.s,context(f,[c]));
 const held=f.s.positions[0].quantity;assert.ok(held>1);const close=f.end-5*MIN;
 executePaper(f.s,{...context(f,[],close,1),monitor:true});const o=f.s.paperOrders.at(-1);
 assert.equal(o.side,'SELL');assert.equal(o.status,'PARTIAL_FILLED');assert.equal(o.filledQuantity,1);assert.match(o.reason,/마감 전/);
 executePaper(f.s,{...context(f,[],close+5000,held),monitor:true});assert.equal(o.status,'FILLED');assert.equal(f.s.positions.length,0);
 assert.ok(f.s.trades.at(-1).directional);assert.equal(bullishCanEnter(f.s,f.cfg.symbol,close,market),false);
 executePaper(f.s,context(f,[c],close+10000));assert.equal(f.s.positions.length,0);
 assert.equal(await collectBearishInverse(f.s,f.client,{...f.opts(),bullish:true,now:f.end+MIN}),null);
});
test('classification preserves existing holdings and records one policy version, without retagging same-symbol reversal positions',async()=>{
 const f=fixture('KR');const p={symbol:f.cfg.symbol,type:'ETF',name:f.cfg.name,quantity:3,entryPrice:f.price,entry:f.price,price:f.price,costKrw:f.price*3,reversal:{version:'prior'}};
 f.s.positions.push(p);const before=structuredClone(p),cash=f.s.cash,history=structuredClone(f.s.trades),versions=f.s.versions.length;
 upgradePaper(f.s,'KR',f.opts().now);upgradePaper(f.s,'KR',f.opts().now);assert.deepEqual(p,before);assert.equal(f.s.versions.length,versions);assert.equal(f.s.cash,cash);assert.deepEqual(f.s.trades,history);
 await collect(f);f.setTime(f.opts().now+5*MIN);assert.equal(await collect(f),null);assert.equal(p.directional,undefined);
});
test('daily reversal refresh cannot adopt a directional holding or alter its frozen stop',async()=>{
 const f=fixture('KR');await collect(f);f.setTime(f.opts().now+5*MIN);const c=await collect(f);executePaper(f.s,context(f,[c]));
 const p=f.s.positions[0],before=structuredClone(p.directional);f.s.domesticReversal.attempts={};
 await refreshReversalDaily(f.s,f.client,date,f.opts().now);assert.equal(p.reversal,undefined);assert.deepEqual(p.directional,before);
});
test('directional stop stays fixed on partial fills; failed metadata, stale evidence, cooldown and missing data prevent entry',async()=>{
 const f=fixture('US');await collect(f);f.setTime(f.opts().now+5*MIN);f.setLeverage(2);assert.equal(await collect(f),null);assert.equal(f.s.bullishIndex.status,'UNAVAILABLE');
 f.setLeverage(1);f.setTime(f.opts().now+5*MIN);await collect(f);f.setTime(f.opts().now+5*MIN);const c=await collect(f);assert.ok(c);
 const p={entryUsd:100};attachBullishPosition(p,c.directional,'US');const stop=p.directional.stopPrice;p.entryUsd=90;attachBullishPosition(p,c.directional,'US');assert.equal(p.directional.stopPrice,stop);
 assert.match(manageBullishPosition(f.s,p,{price:stop-1},f.opts().now,'US'),/손절/);assert.match(manageBullishPosition(f.s,p,{price:110},f.opts().now+MIN,'US'),/손절/);
 assert.equal(bullishCanEnter(f.s,f.cfg.symbol,f.opts().now+7*MIN,'US'),false);
 f.s.trades.push({symbol:f.cfg.symbol,side:'SELL',time:f.opts().now,reason:'ATR5 손절'});assert.equal(bullishCanEnter(f.s,f.cfg.symbol,f.opts().now,'US'),false);
 const broken=fixture('KR');broken.client.get=async()=>null;assert.equal(await collect(broken),null);assert.equal(broken.s.bullishIndex.status,'UNAVAILABLE');
});
test('combined directional scan shares identical candle reads and preserves inverse/downside state',async()=>{
 const f=fixture('KR');await collectDirectionalCandidates(f.s,f.client,f.opts());
 assert.ok(f.s.bearishInverse);assert.ok(f.s.bullishIndex);assert.equal(f.calls.filter(p=>p==='candles').length,2,'one benchmark daily and one minute read');
 assert.equal(f.s.bearishInverse.status,'CLEAR');assert.equal(f.s.bullishIndex.status,'CONFIRMING');
});
