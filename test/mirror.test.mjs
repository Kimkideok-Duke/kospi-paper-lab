import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {start,step,createMirror} from '../server/mirror.mjs';
import {brokerRead} from '../server/broker-reader.mjs';

test('only fixed GETs and no order path',async()=>{
  const calls=[];
  const transport={request:async(path,opts)=>{calls.push([path,opts.method]);return {result:[]};}};
  for(const kind of ['accounts','holdings','cash','prices','book','calendar','kospi'])
    await brokerRead(transport,'fake',kind,{accountSeq:1,currency:'KRW',symbol:'005930',symbols:['005930']});
  assert.equal(calls.length,7);
  assert.ok(calls.every(([path,m])=>m==='GET'&&!path.includes('orders')));
  await assert.rejects(brokerRead(transport,'fake','orders'));
});
const now=Date.parse('2026-12-14T10:00:00+09:00');
const holding={symbol:'0167A0',currency:'KRW',qty:100,price:10000,avg:10100};
const market=(t,px)=>({time:t,open:now-3600000,end:now+3600000,price:px,kospi:7500,
  book:{currency:'KRW',timestamp:new Date(t).toISOString(),asks:[{price:px,volume:500}],bids:[{price:px-5,volume:500}]}});
test('no stale or duplicated trades, dip budget, cumulative exit and no re-entry',()=>{
  const s=start({positions:[holding],cash:{KRW:600000},time:now});
  step(s,market(now-100000,10000),now);
  step(s,{...market(now,10000),open:NaN},now);
  assert.equal(s.log.length,0);
  step(s,market(now,10000),now);
  assert.equal(s.qty,84);
  step(s,market(now,9400),now);
  assert.equal(s.qty,84);
  step(s,market(now+60000,9400),now+60000);
  assert.equal(s.qty,89);
  for(const i of [2,3,4])step(s,market(now+i*60000,i===4?9000:11000),now+i*60000);
  assert.equal(s.sold,75);
  assert.equal(s.qty,30);
  assert.equal(s.log.length,3);
});
test('trading buy recycles only trimmed shares, including partial fills and both exits',()=>{
  const s=start({positions:[{...holding,avg:18000}],cash:{KRW:0},time:now});
  let t=now;
  function tick(px,volume=100){
    const q=market(t,px);
    q.book.bids[0].volume=volume;
    step(s,q,t);
    t+=60000;
    assert.ok(s.cash>=0 && s.cash===s.reserve);
  }
  tick(10005,3);
  tick(10005);
  assert.equal(s.reference,10000);
  tick(9900);
  assert.equal(s.qty,84);
  tick(9500);
  assert.equal(s.qty,89);
  assert.ok(s.avg<18000);
  tick(10265);
  assert.equal(s.qty,87);
  tick(10930);
  assert.equal(s.qty,84);
  assert.ok(s.cash>159976);
  tick(9500);
  assert.equal(s.qty,89);
});
test('encrypted owner mirror preserves baseline on resync and incomplete reads',async t=>{
  const root=mkdtempSync(join(tmpdir(),'mirror-test-'));
  t.after(()=>rmSync(root,{recursive:true}));
  let qty=100;
  const read=async kind=>({accounts:[{accountType:'BROKERAGE',accountNo:'private-number',accountSeq:1}],
    holdings:{items:[{...holding,name:'private-name',quantity:qty,averagePurchasePrice:10000,lastPrice:9900}]},
    prices:[],calendar:{},kospi:{candles:[]}})[kind];
  const mirror=createMirror(root,'ab'.repeat(32),(kind,p)=>kind==='cash'?{currency:p.currency,cashBuyingPower:0}:read(kind));
  assert.ok(await mirror.update());
  qty=110;
  assert.ok(await mirror.update('sync'));
  assert.equal(mirror.view().sim.qty,100);
  assert.equal(mirror.view().real.positions[0].qty,110);
  qty=null;
  assert.equal(await mirror.update('sync'),false);
  assert.equal(mirror.view().real.positions[0].qty,110);
  assert.ok(!readFileSync(join(root,'mirror.enc')).includes('private-name'));
  assert.ok(!JSON.stringify(mirror.view()).includes('private-number'));
});
