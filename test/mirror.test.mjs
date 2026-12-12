import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {start,step,createMirror,sectorSignal} from '../server/mirror.mjs';
import {brokerRead} from '../server/broker-reader.mjs';

test('only fixed GETs and no order path',async()=>{
  const calls=[];
  const transport={request:async(path,opts)=>{calls.push([path,opts.method]);return {result:[]};}};
  for(const kind of ['accounts','holdings','cash','prices','book','calendar','kospi'])
    await brokerRead(transport,'fake',kind,{accountSeq:1,currency:'KRW',symbol:'005930',symbols:['005930']});
  await brokerRead(transport,'fake','daily',{symbol:'091160'});
  await assert.rejects(brokerRead(transport,'fake','daily',{symbol:'005930'}));
  assert.equal(calls.length,8);
  assert.ok(calls.every(([path,m])=>m==='GET'&&!path.includes('orders')));
  await assert.rejects(brokerRead(transport,'fake','orders'));
});
const now=Date.parse('2026-12-14T10:00:00+09:00');
const holding={symbol:'0167A0',currency:'KRW',qty:100,price:10000,avg:10100};
const market=(t,px)=>({time:t,open:now-3600000,end:now+3600000,price:px,kospi:7500,
  book:{currency:'KRW',timestamp:new Date(t).toISOString(),asks:[{price:px,volume:500}],bids:[{price:px-5,volume:500}]}});
const portfolio=()=>start({positions:[{...holding,qty:103}],cash:{KRW:0},time:now});
function frame(i,px,close,direction='약세'){
  const t=now+i*86400000;
  const prev=new Date(t-(i?1:3)*86400000).toISOString().slice(0,10);
  return {...market(t,px),prev,sector:{prev,direction,close},open:t-3600000,end:t+3600000};
}
test('sector requires matching completed daily bars and both funds',()=>{
  const page=last=>({candles:Array.from({length:21},(_,i)=>({
    timestamp:new Date(now-(i+2)*86400000).toISOString(),currency:'KRW',closePrice:i===0?900:i<=5?last:100
  }))});
  const prev='2026-12-11';
  const weak=sectorSignal([page(90),page(90),page(110)],prev);
  assert.equal(weak.direction,'약세');
  assert.equal(weak.rows[0].ma20,97.5);
  assert.equal(weak.close,110);
  assert.equal(sectorSignal([page(90),page(110),page(90)],prev).direction,'혼조');
  assert.equal(sectorSignal([page(110),page(110),page(90)],prev).direction,'강세');
  assert.equal(sectorSignal([page(90),page(90),page(90)],'2026-12-13'),null);
});
test('mixed, missing, stale or closed never start a sale',()=>{
  const s=portfolio(),m=frame(0,10005,10000);
  for(const patch of [{sector:null},{prev:'2026-12-10'},{time:now-100000},{open:NaN},{sector:{...m.sector,direction:'혼조'}}])
    step(s,{...m,...patch},now);
  assert.equal(s.log.length,0);
});
test('partial sale, duplicate book, daily limit, rebuy and both odd-lot exits',()=>{
  const s=portfolio(),m=frame(0,10005,10000);
  m.book.bids[0].volume=20;
  step(s,m,now);
  step(s,m,now);
  assert.equal(s.qty,83);
  m.book.timestamp=new Date(now+1000).toISOString();
  step(s,m,now+1000);
  assert.equal(s.qty,72);
  assert.equal(s.sale,10000);
  step(s,frame(0,9000,9000),now+2000);
  assert.equal(s.qty,72);
  for(const [i,px,close,qty] of [[1,9000,9405,72],[2,9000,9400,103],[3,9405,9360,87],[4,9805,9720,72]]){
    const q=frame(i,px,close);
    step(s,q,q.time);
    assert.equal(s.qty,qty);
    assert.ok(s.cash>=0);
  }
  assert.equal(s.sale,9800);
  assert.equal(s.phase,'cash');
  assert.ok(s.avg<holding.avg);
});
test('strong signal cancels partial sale and restores only affordable shares',()=>{
  const s=portfolio(),m=frame(0,10005,10000);
  m.book.bids[0].volume=20;
  step(s,m,now);
  const q=frame(1,11000,11100,'강세');
  step(s,q,q.time);
  assert.equal(s.qty,101);
  assert.ok(s.cash>=0);
  const r=frame(2,950,1000,'강세');
  step(s,r,r.time);
  assert.equal(s.qty,103);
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
