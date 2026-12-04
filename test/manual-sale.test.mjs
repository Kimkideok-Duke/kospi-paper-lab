import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {initialState} from '../server/engine.mjs';
import {upgradePaper,executePaper} from '../server/paper-model.mjs';
import {enqueuePaperSale} from '../server/manual-sale.mjs';
import '../scripts/build.mjs';
const {default:app}=await import('../dist/server/index.js');
const now=Date.parse('2026-12-04T11:00:00+09:00'),start=now-7200000,end=now+14400000;
function fixture(market='KR'){
 const s=upgradePaper(initialState(),market,now);s.capitalRisk.enabled=false;
 const symbol=market==='KR'?'0046A0':'MSFT';
 s.calendar={result:{today:{date:'2026-12-04',...(market==='KR'?{integrated:{regularMarket:{startTime:new Date(start).toISOString(),singlePriceAuctionStartTime:new Date(end).toISOString()}}}:{regularMarket:{startTime:'2026-12-04T14:30:00Z',endTime:'2026-12-04T21:00:00Z'}})}}};
 s.positions=[{symbol,name:'테스트',type:'ETF',quantity:10,entry:10000,entryPrice:10000,price:10000,priceUsd:100,entryUsd:100,quoteTime:now,costKrw:100000,nativeCost:market==='KR'?100000:1000}];return s;
}
test('manual sale replaces only its symbol orders, preserves ledger and deduplicates retries after fill',()=>{
 const s=fixture();s.paperOrders.push({id:'old',symbol:'0046A0',side:'BUY',status:'PENDING'},{id:'other',symbol:'005930',side:'BUY',status:'PENDING'});
 const cash=s.cash,trades=structuredClone(s.trades),id=randomUUID();
 const r=enqueuePaperSale(s,'KR','0046A0',id,now);
 assert.equal(r.quantity,10);assert.equal(s.paperOrders[0].status,'CANCELED');assert.equal(s.paperOrders[1].status,'PENDING');
 assert.equal(s.cash,cash);assert.deepEqual(s.trades,trades);assert.equal(s.manualSaleBlocks['0046A0'].until,end);
 assert.equal(enqueuePaperSale(s,'KR','0046A0',randomUUID(),now).orderId,r.orderId);
 s.positions=[];s.paperOrders.at(-1).status='FILLED';s.paperOrders.at(-1).filledQuantity=10;
 assert.equal(enqueuePaperSale(s,'KR','0046A0',id,now).status,'FILLED');
 assert.throws(()=>enqueuePaperSale(s,'KR','005930',id,now),{status:409});
});
test('manual sale rejects missing/stale quotes, absent holdings, invalid requests and closed sessions without orders',()=>{
 for(const mutate of [s=>delete s.positions[0].quoteTime,s=>s.positions[0].quoteTime=now-91000,s=>s.positions=[],s=>s.calendar.result.today.date='2026-12-03']){
  const s=fixture();mutate(s);assert.throws(()=>enqueuePaperSale(s,'KR','0046A0',randomUUID(),now),{status:409});assert.equal(s.paperOrders.length,0);
 }
 assert.throws(()=>enqueuePaperSale(fixture(),'KR','0046A0','bad',now),{status:400});
 assert.throws(()=>enqueuePaperSale(fixture(),'KR','0046A0',randomUUID(),end),{status:409});
});
test('manual sale uses observed partial depth, never repeats liquidity, retains user reason and blocks rebuys',()=>{
 const s=fixture();s.positions.push({symbol:'005930',name:'other',quantity:1,entry:10000,price:10000});
 const r=enqueuePaperSale(s,'KR','0046A0',randomUUID(),now),cash=s.cash;
 const ctx=(time,volume)=>({market:'KR',now:time,regularStart:start,regularEnd:end,monitor:true,reasonFor:()=>null,
  quotes:new Map([['0046A0',{price:10000,time}]]),books:new Map([['0046A0',{currency:'KRW',timestamp:new Date(time).toISOString(),asks:[{price:10005,volume:100}],bids:[{price:9995,volume}]}]])});
 const first=executePaper(s,ctx(now,3));assert.equal(first[0].quantity,3);assert.equal(first[0].source,'manual');assert.equal(s.paperOrders.at(-1).status,'PARTIAL_FILLED');
 assert.equal(executePaper(s,ctx(now,3)).length,0);
 const last=executePaper(s,ctx(now+5000,7));assert.equal(last[0].quantity,7);assert.equal(last[0].source,'manual');
 assert.equal(s.positions.length,1);assert.equal(s.positions[0].symbol,'005930');assert.equal(s.paperOrders.find(o=>o.id===r.orderId).status,'FILLED');
 assert.equal(s.cash-cash,[...first,...last].reduce((a,t)=>a+t.cashAmount,0));assert.ok(first[0].costs.commission>0);
 const c={symbol:'0046A0',name:'테스트',type:'ETF',momentum:2,validPrice:()=>true,reason:'test'};
 const count=s.paperOrders.length;executePaper(s,{...ctx(now+10000,100),monitor:false,candidates:[c]});assert.equal(s.paperOrders.length,count);
});
test('US manual order uses dollars and current exchange session, with extended-session eligibility required',()=>{
 const s=fixture('US'),at=Date.parse('2026-12-04T15:00:00Z');s.positions[0].quoteTime=at;
 const r=enqueuePaperSale(s,'US','MSFT',randomUUID(),at);assert.equal(s.paperOrders.at(-1).reference,100);assert.equal(r.quantity,10);
 const cash=s.cash,fx={rate:1400,from:at-1000,until:at+60000};
 const fills=executePaper(s,{market:'US',now:at,regularStart:Date.parse('2026-12-04T14:30:00Z'),regularEnd:Date.parse('2026-12-04T21:00:00Z'),monitor:true,reasonFor:()=>null,fx,
  quotes:new Map([['MSFT',{price:100,time:at}]]),books:new Map([['MSFT',{currency:'USD',timestamp:new Date(at).toISOString(),asks:[{price:100.01,volume:100}],bids:[{price:99.99,volume:100}]}]])});
 assert.equal(fills[0].quantity,10);assert.equal(fills[0].source,'manual');assert.equal(s.cash-cash,fills[0].cashAmount);assert.equal(s.positions.length,0);
 const a=fixture('US');a.calendar.result.today.afterMarket={startTime:'2026-12-04T21:00:00Z',endTime:'2026-12-05T01:00:00Z'};
 const late=Date.parse('2026-12-04T22:00:00Z');a.positions[0].quoteTime=late;
 assert.throws(()=>enqueuePaperSale(a,'US','MSFT',randomUUID(),late),{status:409});
 a.usAfterEligibility={MSFT:{eligible:true,checkedAt:late}};enqueuePaperSale(a,'US','MSFT',randomUUID(),late);assert.equal(a.paperOrders.at(-1).sessionKind,'US_AFTER');
});
test('sale endpoints enforce authentication/origin, commit under lease and keep US ledger separate',async t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 for(const file of ['0000_campaign.sql','0001_us_campaign.sql'])db.exec(readFileSync(new URL('../drizzle/'+file,import.meta.url),'utf8'));
 t.mock.method(Date,'now',()=>now);
 db.prepare('INSERT INTO campaign(id,state) VALUES(1,?)').run(JSON.stringify(fixture()));
 const us=fixture('US');db.prepare('INSERT INTO us_campaign(id,state) VALUES(1,?)').run(JSON.stringify(us));
 const env={DB:{prepare(sql){const st=db.prepare(sql),bind=(...p)=>({first:async()=>st.get(...p)??null,run:async()=>({meta:{changes:st.run(...p).changes}})});return {...bind(),bind};}}};
 t.mock.method(globalThis,'fetch',async()=>{throw Error('No broker or real-order calls allowed');});
 const call=(path,auth=true,origin='http://localhost',id=randomUUID())=>app.fetch(new Request('http://localhost'+path,{method:'POST',headers:{origin,'content-type':'application/json',...(auth?{'oai-authenticated-user-id':'owner'}:{})},body:JSON.stringify({symbol:'0046A0',requestId:id})}),env);
 assert.equal((await call('/api/sell',false)).status,401);assert.equal((await call('/api/sell',true,'https://other.example')).status,403);
 const id=randomUUID(),r=await call('/api/sell',true,'http://localhost',id);assert.equal(r.status,200);
 assert.equal((await call('/api/sell',true,'http://localhost',id)).status,200);
 assert.equal(JSON.parse(db.prepare('SELECT state FROM campaign').get().state).paperOrders.length,1);
 assert.deepEqual(JSON.parse(db.prepare('SELECT state FROM us_campaign').get().state),us);
 assert.equal(db.prepare('SELECT lock_until FROM campaign').get().lock_until,0);
});
