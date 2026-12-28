import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {END,slotFor} from '../server/engine.mjs';
import {usSlots,usLocalTime,usSlotFor} from '../server/us-engine.mjs';
import {startBatch} from '../server/batch.mjs';
import {startUsBatch} from '../server/us-batch.mjs';
import '../scripts/build.mjs';
const {default:app}=await import('../dist/server/index.js');
test('no deadline across year boundaries; session and pre-start gates still apply',()=>{
  assert.equal(END,null);
  for(const date of ['2026-12-28','2027-01-04','2030-01-07']){
    assert.equal(slotFor(Date.parse(date+'T10:00:00+09:00')).date,date);
    const day={date,regularMarket:{startTime:new Date(usLocalTime(date,'09:30')).toISOString(),endTime:new Date(usLocalTime(date,'16:00')).toISOString()}};
    assert.ok(usSlots(day).length);assert.ok(usSlotFor({today:day},usLocalTime(date,'10:00')));
    assert.equal(usSlotFor({today:day},usLocalTime(date,'20:30')),null);
  }
  assert.equal(slotFor(Date.parse('2026-11-24T10:00:00+09:00')),null);
  assert.equal(slotFor(Date.parse('2027-01-02T10:00:00+09:00')),null);
  assert.deepEqual(usSlots({date:'2027-01-01',regularMarket:null}),[]);
});
for(const [market,start] of [['KR',startBatch],['US',startUsBatch]])test(market+' scheduler continues after former deadline and still stops explicitly',async t=>{
  const now=market==='KR'?Date.parse('2027-01-04T10:00:00+09:00'):usLocalTime('2027-01-04','10:00');
  t.mock.timers.enable({apis:['Date','setTimeout'],now});let calls=0;
  const stop=start(async()=>{calls++;return {status:'ok',message:'test'};},()=>{});t.after(stop);
  await new Promise(setImmediate);assert.equal(calls,1);
  t.mock.timers.tick(300000);await new Promise(setImmediate);assert.equal(calls,2);
  stop();t.mock.timers.tick(300000);await new Promise(setImmediate);assert.equal(calls,2);
});
test('KR/US API exposes no end, no finished flag and a bounded future schedule after old deadline',async t=>{
  t.mock.method(Date,'now',()=>Date.parse('2027-01-04T10:00:00+09:00'));
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  for(const f of ['0000_campaign.sql','0001_us_campaign.sql'])db.exec(readFileSync(new URL('../drizzle/'+f,import.meta.url),'utf8'));
  const env={MARKETLAB_KEY:'01'.repeat(32),MARKETLAB_BATCH:true,DB:{prepare(sql){const stmt=db.prepare(sql);const bind=(...params)=>({first:async()=>stmt.get(...params)??null,run:async()=>({meta:{changes:stmt.run(...params).changes}})});return {...bind(),bind};}}};
  for(const path of ['/api/state','/api/us/state']){const response=await app.fetch(new Request('https://test.local'+path,{headers:{'oai-authenticated-user-id':'owner'}}),env);assert.equal(response.status,200);const s=await response.json();assert.equal(s.end,null);assert.equal(s.finished,false);if(path==='/api/state')assert.ok(s.next>Date.now());}
});
