import{test}from'node:test';import assert from'node:assert/strict';
import{collectBearishInverse,INVERSE_MARKETS,inverseFrame,inverseCanEnter,manageInversePosition}from'../server/bearish-inverse.mjs';
import{upgradePaper,executePaper}from'../server/paper-model.mjs';import{initialState}from'../server/engine.mjs';import{initialUsState}from'../server/us-engine.mjs';
const date='2026-12-04',MIN=60000;
function fixture(market){
 const cfg=INVERSE_MARKETS[market],scale=market==='KR'?100:1,start=Date.parse(date+(market==='KR'?'T09:00:00+09:00':'T09:30:00-05:00')),end=start+(market==='KR'?380:390)*MIN;
 const s=upgradePaper(market==='KR'?initialState():initialUsState(),market,start);
 s.calendar={result:{today:{date,...(market==='KR'?{integrated:{regularMarket:{startTime:new Date(start).toISOString(),singlePriceAuctionStartTime:new Date(end).toISOString(),endTime:new Date(end+10*MIN).toISOString()}}}:{regularMarket:{startTime:new Date(start).toISOString(),endTime:new Date(end).toISOString()}})},previousBusinessDay:{date:'2026-12-03'}}};
 s[market==='KR'?'domesticReversal':'usReversal']={enabled:true,assets:{}};
 const universe=[{symbol:cfg.symbol,name:cfg.name,type:'ETF'}],calls=[];let time=start+60*MIN,leverage=-1,mode='down';
 const daily=()=>({candles:['2026-11-26','2026-11-27','2026-11-30','2026-12-01','2026-12-02','2026-12-03'].map(d=>({timestamp:d+'T00:00:00Z',currency:cfg.currency,openPrice:String(100*scale),highPrice:String(101*scale),lowPrice:String(99*scale),closePrice:String(100*scale),volume:'100000'}))});
 const minute=symbol=>({candles:Array.from({length:31},(_,i)=>{const v=(100+(symbol===cfg.symbol||mode==='up'?1:-1)*i*.05)*scale;return {timestamp:new Date(time-(30-i)*MIN).toISOString(),currency:cfg.currency,openPrice:String(v),closePrice:String(v),highPrice:String(v+.01*scale),lowPrice:String(v-.01*scale),volume:'10000'};})});
 const price=101.5*scale;
 const book=()=>({currency:cfg.currency,timestamp:new Date(time).toISOString(),asks:[{price:String(price+.01*scale),volume:'10000'}],bids:[{price:String(price-.01*scale),volume:'10000'}]});
 const client={requests:0,async get(path,p){calls.push(path);assert.ok(!path.includes('orders'));
  if(path==='candles')return p.interval==='1d'?daily():minute(p.symbol);
  if(path==='stocks')return[{symbol:cfg.symbol,status:'ACTIVE',currency:cfg.currency,securityType:'ETF',leverageFactor:String(leverage)}];
  if(path==='orderbook')return book();if(path.endsWith('/warnings'))return[];
  if(path==='price-limits')return{timestamp:new Date(time).toISOString(),lowerLimitPrice:50*scale,upperLimitPrice:200*scale};throw Error(path);}};
 const opts=()=>({market,date,now:time,start,end,universe,quotes:new Map([[cfg.benchmark,{price:(mode==='up'?101.5:98.5)*scale,time}],[cfg.symbol,{price,time}]])});
 return{s,cfg,start,end,scale,price,client,calls,opts,book,minute,setTime:t=>time=t,setMode:v=>mode=v,setLeverage:v=>leverage=v};
}
for(const market of ['KR','US'])test(market+' inverse quote and depth skew tolerates the execution window, rejects beyond 3 seconds and preserves candle cutoffs',async()=>{
 const f=fixture(market),get=f.client.get.bind(f.client);let bookOffset=2525;
 f.client.get=async(path,p)=>{const r=await get(path,p);return path==='orderbook'?{...r,timestamp:new Date(f.opts().now+bookOffset).toISOString()}:r;};
 const opts=offset=>{const o=f.opts();for(const q of o.quotes.values())q.time+=offset;return o;};
 await collectBearishInverse(f.s,f.client,opts(2525));assert.equal(f.s.bearishInverse.status,'CONFIRMING');
 f.setTime(f.opts().now+5*MIN);assert.ok((await collectBearishInverse(f.s,f.client,opts(3000)))?.inverse);
 const bad=fixture(market);const b=bad.opts();b.quotes.get(bad.cfg.benchmark).time+=3001;
 assert.equal(await collectBearishInverse(bad.s,bad.client,b),null);assert.equal(bad.calls.length,0);
 b.quotes.get(bad.cfg.benchmark).time=NaN;assert.equal(await collectBearishInverse(bad.s,bad.client,b),null);
 b.quotes.get(bad.cfg.benchmark).time=b.now-90001;assert.equal(await collectBearishInverse(bad.s,bad.client,b),null);
 bookOffset=3001;f.setTime(f.opts().now+5*MIN);assert.equal(await collectBearishInverse(f.s,f.client,opts(0)),null);
 const series=f.minute(f.cfg.benchmark);series.candles.at(-1).timestamp=new Date(f.opts().now+MIN).toISOString();
 assert.equal(inverseFrame(series,f.cfg.currency,f.opts().now,f.start),null,'never admit incomplete/future candles');
});
for(const market of ['KR','US'])test(market+' confirms fresh market declines twice, buys a verified 1x inverse independently of RSI, preserves cash and exits on recovery',async()=>{
 const f=fixture(market);let candidate=await collectBearishInverse(f.s,f.client,f.opts());assert.equal(candidate,null);assert.equal(f.s.bearishInverse.status,'CONFIRMING');
 await collectBearishInverse(f.s,f.client,f.opts());assert.equal(f.s.bearishInverse.confirmed,false,'same scan cannot count twice');
 f.setTime(f.opts().now+5*MIN);candidate=await collectBearishInverse(f.s,f.client,f.opts());assert.ok(candidate?.inverse);assert.equal(f.s.bearishInverse.status,'BEARISH');
 const context=()=>({market,now:f.opts().now,regularStart:f.start,regularEnd:f.end,quotes:f.opts().quotes,books:new Map([[f.cfg.symbol,f.book()]]),candidates:[candidate],fx:{rate:market==='US'?1400:1,from:f.opts().now-1000,until:f.opts().now+MIN},reasonFor:()=>null});
 const rows=executePaper(f.s,context());assert.equal(rows.length,1);assert.equal(rows[0].side,'BUY');assert.ok(rows[0].inverse);assert.equal(f.s.positions[0].symbol,f.cfg.symbol);assert.ok(f.s.positions[0].inverse.stopPrice<f.price);assert.ok(f.s.cash>=0);
 const count=f.s.paperOrders.length;executePaper(f.s,context());assert.equal(f.s.paperOrders.length,count,'no repeated averaging');
 f.setMode('up');f.setTime(f.opts().now+5*MIN);await collectBearishInverse(f.s,f.client,f.opts());f.setTime(f.opts().now+5*MIN);await collectBearishInverse(f.s,f.client,f.opts());assert.equal(f.s.bearishInverse.status,'RECOVERED');
 executePaper(f.s,{...context(),candidates:[],monitor:true});assert.equal(f.s.positions.length,0);assert.match(f.s.trades.at(-1).reason,/시장 회복/);
 assert.equal(f.calls.includes('price-limits'),market==='KR');
});
for(const market of ['KR','US'])test(market+' refuses leveraged/unknown products, stale and future bars, extended or close-time entries and missing evidence',async()=>{
 const f=fixture(market);await collectBearishInverse(f.s,f.client,f.opts());f.setTime(f.opts().now+5*MIN);f.setLeverage(-2);
 assert.equal(await collectBearishInverse(f.s,f.client,f.opts()),null);assert.equal(f.s.bearishInverse.status,'UNAVAILABLE');assert.equal(inverseCanEnter(f.s,f.cfg.symbol,f.opts().now,market),false);
 const series=f.minute(f.cfg.benchmark);series.candles.pop();assert.equal(inverseFrame(series,f.cfg.currency,f.opts().now,f.start),null);
 assert.equal(await collectBearishInverse(f.s,f.client,{...f.opts(),now:f.end-5*MIN}),null);
 const p={inverse:{stopPrice:f.price*.99},entryTime:f.opts().now};assert.match(manageInversePosition(f.s,p,{price:f.price*.98},f.opts().now,market),/손절/);
 assert.match(manageInversePosition(f.s,p,{price:f.price},f.opts().now+MIN,market),/손절/,'partial/unfilled stop retains its reason');
 assert.match(manageInversePosition(f.s,{...p,inverse:{stopPrice:f.price*.99}},{price:f.price},f.end-5*MIN,market),/마감 전/);
});
