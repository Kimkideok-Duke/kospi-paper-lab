import assert from "node:assert/strict";
import { test } from "node:test";
import { createMarketTransport, rateGroup } from "../server/market-transport.mjs";
import { TossError } from "../server/toss.mjs";

function fixture(respond, extra = {}) {
  let time = 0;
  const calls = [];
  const transport = createMarketTransport({ now: () => time, wallNow: () => time, sleep: async ms => { time += ms; }, random: () => 0, chartConcurrency:4,
    fetchImpl: async (url, options) => { calls.push({ time, path: url.pathname, search: url.search, method: options.method }); return respond(url, options, calls.length); }, ...extra });
  return { transport, calls, advance: ms => { time += ms; } };
}
const ok = (data = [], headers = {}) => Response.json({ result: data }, { headers });

test('Toss error wrapper preserves only the local chart queue marker',()=>{
  const e=new TossError(429,false,{group:'MARKET_DATA_CHART',endpoint:'/api/v1/candles',retryAfter:2,code:'chart-queue-timeout',body:'private response'});
  assert.equal(e.code,'chart-queue-timeout');assert.equal(e.retryAfter,2);assert.equal(e.body,undefined);
  assert.equal(new TossError(429,false,{code:'untrusted-provider-value'}).code,null);
});

test('chart admission timeout is identified locally without sending a supplier request', async () => {
  const f=fixture(()=>ok([],{ 'X-RateLimit-Limit':'20','X-RateLimit-Remaining':'19','X-RateLimit-Reset':'1' }),{maxWaitMs:50});
  await f.transport.request('/api/v1/candles?symbol=005930&before=first');
  await assert.rejects(()=>f.transport.request('/api/v1/candles?symbol=000020&before=second'),
    e=>e.status===429&&e.code==='chart-queue-timeout'&&e.retryAfter>=1);
  assert.equal(f.calls.length,1);assert.equal(f.transport.status().rateLimited,0);
});
test("stock master calls share a single FIFO lane and obey the one-per-second limit", async () => {
  const f = fixture(() => ok([], { "X-RateLimit-Limit": "1", "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": "1" }));
  await Promise.all(["NASDAQ", "NYSE", "AMEX"].map(market => f.transport.request("/api/v1/stocks/all?market=" + market)));
  assert.equal(f.calls.length, 3); assert.deepEqual(f.calls.map(c => c.time), [0, 1100, 2200]);
  assert.equal(f.transport.status().groups.STOCK_ALL.limit, 1);
});
test("all active categories, authentication and unknown reads are rate-classified", () => {
  const cases = { "/oauth2/token": "AUTH", "/api/v1/accounts": "ACCOUNT", "/api/v1/holdings": "ASSET",
    "/api/v1/stocks/all?market=NYSE": "STOCK_ALL", "/api/v1/stocks/AAPL/warnings": "STOCK",
    "/api/v1/stocks/005930/investor-trading": "STOCK_TRADING_TREND", "/api/v1/candles": "MARKET_DATA_CHART",
    "/api/v1/prices": "MARKET_DATA", "/api/v1/orderbook": "MARKET_DATA", "/api/v1/price-limits": "MARKET_DATA",
    "/api/v1/trades": "MARKET_DATA", "/api/v1/market-calendar/US": "MARKET_INFO", "/api/v1/exchange-rate": "MARKET_INFO",
    "/api/v1/rankings": "RANKING", "/api/v1/market-indicators/prices": "MARKET_INDICATOR_PRICE",
    "/api/v1/market-indicators/KOSPI/candles": "MARKET_INDICATOR_CHART", "/api/v1/market-indicators/KOSPI/investor-trading": "MARKET_INDICATOR",
    "/api/v1/sectors/rankings": "SECTOR_RANKING", "/api/v1/sectors/one": "SECTOR", "/api/v1/new-resource": "OTHER" };
  for (const [path, group] of Object.entries(cases)) assert.equal(rateGroup(path), group);
});
test("response headers can lower the allowed rate and exhausted capacity waits for refill", async () => {
  const f = fixture(() => ok([], { "X-RateLimit-Limit": "1" }));
  await Promise.all(["AAPL", "SPY", "QQQ"].map(symbol => f.transport.request("/api/v1/prices?symbols=" + symbol)));
  assert.deepEqual(f.calls.map(c => c.time), [0, 1100, 2200]);
  const refill = fixture(() => ok([], { "X-RateLimit-Limit": "15", "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": "1.5" }));
  await refill.transport.request("/api/v1/prices?symbols=AAPL"); await refill.transport.request("/api/v1/prices?symbols=SPY");
  assert.ok(refill.calls[1].time >= 1600);
});
test("429 read retries respect Retry-After and update a cooldown shared with subsequent callers", async () => {
  const f = fixture((url, options, count) => count === 1 ? Response.json({}, { status: 429, headers: { "Retry-After": "2", "X-RateLimit-Reset": "1" } }) : ok([1]));
  assert.deepEqual(await f.transport.request("/api/v1/prices?symbols=AAPL"), { result: [1] });
  assert.equal(f.calls.length, 2); assert.ok(f.calls[1].time >= 2100); assert.equal(f.transport.status().retries, 1);
  const blocked = fixture(() => Response.json({}, { status: 429, headers: { "Retry-After": "60" } }), { maxWaitMs: 1000 });
  await assert.rejects(blocked.transport.request("/api/v1/prices?symbols=AAPL"), e => e.status === 429 && e.retryAfter >= 60);
  await assert.rejects(blocked.transport.request("/api/v1/prices?symbols=SPY"), e => e.status === 429);
  assert.equal(blocked.calls.length, 1);
});
test("retries are bounded and token issuance is never blindly repeated", async () => {
  const f = fixture(() => Response.json({}, { status: 429, headers: { "Retry-After": "1" } }));
  await assert.rejects(f.transport.request("/api/v1/prices?symbols=AAPL"), e => e.status === 429);
  assert.equal(f.calls.length, 3);
  const auth = fixture(() => Response.json({}, { status: 429, headers: { "Retry-After": "1" } }));
  await assert.rejects(auth.transport.request("/oauth2/token", { method: "POST", body: new URLSearchParams({ grant_type: "client_credentials" }) }), e => e.status === 429);
  assert.equal(auth.calls.length, 1);
});
test("identical reads are coalesced, cache results are isolated, and expired prices refresh", async () => {
  const f = fixture(() => ok([{ symbol: "AAPL", price: 100 }]));
  const a = f.transport.request("/api/v1/prices?symbols=AAPL", { headers: { authorization: "Bearer private-a" } });
  const b = f.transport.request("/api/v1/prices?symbols=AAPL", { headers: { authorization: "Bearer private-a" } });
  const [x, y] = await Promise.all([a, b]); x.result[0].price = 0;
  assert.equal(y.result[0].price, 100); assert.equal(f.calls.length, 1); assert.equal(f.transport.status().shared, 1);
  await f.transport.request("/api/v1/prices?symbols=AAPL", { headers: { authorization: "Bearer private-a" } }); assert.equal(f.calls.length, 1);
  f.advance(300);
  await f.transport.request("/api/v1/prices?symbols=AAPL", { headers: { authorization: "Bearer private-a" } }); assert.equal(f.calls.length, 2);
  await f.transport.request("/api/v1/prices?symbols=AAPL", { headers: { authorization: "Bearer private-b" } }); assert.equal(f.calls.length, 3);
  assert.ok(!JSON.stringify(f.transport.status()).includes("private-"));
});
test("the paper transport cannot send orders or follow a different API origin", async () => {
  const f = fixture(() => ok());
  await assert.rejects(f.transport.request("/api/v1/orders", { method: "POST" }));
  await assert.rejects(f.transport.request("/api/v1/orders/one/cancel", { method: "POST" }));
  await assert.rejects(f.transport.request("https://other.example/api/v1/prices"));
  assert.equal(f.calls.length, 0);
});

const chartHeaders={"X-RateLimit-Limit":"20","X-RateLimit-Remaining":"19","X-RateLimit-Reset":"0.05"};
const flush=()=>new Promise(resolve=>setImmediate(resolve));
test('chart requests overlap only after confirmed headers, share four slots and preserve global start spacing',async()=>{
 const releases=new Map();
 const f=fixture((url,options,count)=>count===1?ok([],chartHeaders):new Promise(resolve=>releases.set(count,()=>resolve(ok([],chartHeaders)))));
 await f.transport.request('/api/v1/candles?symbol=warm');
 const jobs=Array.from({length:6},(_,i)=>f.transport.request('/api/v1/candles?symbol='+i));
 const duplicate=f.transport.request('/api/v1/candles?symbol=0');
 await flush();assert.equal(f.calls.length,5);assert.equal(f.transport.status().groups.MARKET_DATA_CHART.inFlight,4);
 assert.deepEqual(f.calls.map(c=>c.time),[0,55,110,165,220]);
 releases.get(3)();await flush();assert.equal(f.calls.length,6);
 releases.get(2)();await flush();assert.equal(f.calls.length,7);
 for(const release of releases.values())release();await Promise.all([...jobs,duplicate]);
 assert.equal(f.transport.status().shared,1);assert.equal(f.transport.status().groups.MARKET_DATA_CHART.inFlight,0);
 for(let i=1;i<f.calls.length;i++)assert.ok(f.calls[i].time-f.calls[i-1].time>=55);
});
test('out-of-order chart replies cannot undo a lower limit and queued sends wait for all earlier slots',async()=>{
 const releases=new Map();
 const f=fixture((url,options,count)=>count===1?ok([],chartHeaders):new Promise(resolve=>releases.set(count,headers=>resolve(ok([],headers)))));
 await f.transport.request('/api/v1/candles?symbol=warm');
 const jobs=Array.from({length:5},(_,i)=>f.transport.request('/api/v1/candles?symbol='+i));
 await flush();assert.equal(f.calls.length,5);
 releases.get(5)({'X-RateLimit-Limit':'1','X-RateLimit-Remaining':'0','X-RateLimit-Reset':'1'});await flush();
 releases.get(2)(chartHeaders);releases.get(3)(chartHeaders);await flush();assert.equal(f.calls.length,5);
 assert.equal(f.transport.status().groups.MARKET_DATA_CHART.limit,1);
 releases.get(4)(chartHeaders);await flush();assert.equal(f.calls.length,6);assert.ok(f.calls[5].time-f.calls[4].time>=1100);
 releases.get(6)({'X-RateLimit-Limit':'1','X-RateLimit-Remaining':'0','X-RateLimit-Reset':'1'});await Promise.all(jobs);
});
test('chart cooldown retries remain global and failed requests release admission slots',async()=>{
 const f=fixture((url,options,count)=>count===1?Response.json({}, {status:429,headers:{...chartHeaders,'X-RateLimit-Remaining':'0','Retry-After':'2'}}):ok([],chartHeaders));
 await Promise.all([f.transport.request('/api/v1/candles?symbol=one'),f.transport.request('/api/v1/candles?symbol=two')]);
 assert.equal(f.calls.length,3);assert.ok(f.calls[1].time>=2100);assert.equal(f.transport.status().rateLimited,1);
 let fail=true;
 const broken=fixture((url,options,count)=>count===1||!fail?ok([],chartHeaders):Promise.reject(Error('network')));
 await broken.transport.request('/api/v1/candles?symbol=warm');
 const rejected=await Promise.allSettled(Array.from({length:6},(_,i)=>broken.transport.request('/api/v1/candles?symbol='+i)));
 assert.ok(rejected.every(r=>r.status==='rejected'));assert.equal(broken.transport.status().groups.MARKET_DATA_CHART.inFlight,0);
 fail=false;await broken.transport.request('/api/v1/candles?symbol=recovered');
});
test('eight chart slots still use one paced lane with supplier capacity reservations',async()=>{
 const releases=[];
 const f=fixture((url,options,count)=>count===1?ok([],chartHeaders):new Promise(resolve=>releases.push(()=>resolve(ok([],chartHeaders)))),{chartConcurrency:8});
 await f.transport.request('/api/v1/candles?symbol=warm');
 const jobs=Array.from({length:9},(_,i)=>f.transport.request('/api/v1/candles?symbol='+i));
 await flush();assert.equal(f.calls.length,9);assert.equal(f.transport.status().groups.MARKET_DATA_CHART.inFlight,8);
 releases[0]();await flush();assert.equal(f.calls.length,10);
 for(const release of releases)release();await Promise.all(jobs);
 for(let i=1;i<f.calls.length;i++)assert.ok(f.calls[i].time-f.calls[i-1].time>=55);
});
test('chart rejections retain a slower learned rate despite later headers advertising full capacity',async()=>{
 const f=fixture((url,options,count)=>count===2?Response.json({error:{code:'too-many-requests',message:'not exported'}},{status:429,headers:{...chartHeaders,'X-RateLimit-Remaining':'0','Retry-After':'1'}}):ok([],chartHeaders));
 await f.transport.request('/api/v1/candles?symbol=warm');
 await f.transport.request('/api/v1/candles?symbol=limited');
 await f.transport.request('/api/v1/candles?symbol=after');
 const status=f.transport.status();assert.equal(status.groups.MARKET_DATA_CHART.minimumGapMs,69);
 assert.equal(status.groups.MARKET_DATA_CHART.backoffGapMs,69);assert.equal(status.lastLimited.code,'too-many-requests');
 assert.ok(f.calls.at(-1).time-f.calls.at(-2).time>=69);assert.ok(!JSON.stringify(status).includes('not exported'));
});

test('long running chart service bounds cumulative spacing and recovers after a healthy minute',async()=>{
 let limited=true;
 const f=fixture(()=>{
  if(limited){limited=false;return Response.json({}, {status:429,headers:{...chartHeaders,'Retry-After':'2'}});}
  return ok([],chartHeaders);
 });
 const read=i=>f.transport.request('/api/v1/candles?symbol='+i);
 for(let i=0;i<26;i++){
  limited=true;f.advance(60000);await read(i);
  assert.ok(f.calls.at(-1).time-f.calls.at(-2).time>=2000);
 }
 const status=()=>f.transport.status().groups.MARKET_DATA_CHART;
 assert.equal(status().minimumGapMs,250);
 const before=f.calls.at(-1).time;
 for(let i=0;i<33;i++)await read('batch'+i);
 assert.ok(f.calls.at(-1).time-before<15000);
 f.advance(60000);await read('next');
 assert.equal(status().minimumGapMs,200);
 for(let i=0;i<224;i++)await read('healthy'+i);
 assert.equal(status().minimumGapMs,55);
});
