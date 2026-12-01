import assert from 'node:assert/strict';
import {test} from 'node:test';
import {closingSignal,collectClosingCandidates,observeClosingStudy,closingStudySymbols,closingStudyView} from '../server/closing-study.mjs';
import {initialState} from '../server/engine.mjs';
import '../scripts/build.mjs';
const {default:app}=await import('../dist/server/index.js');
const at=(day,time)=>Date.parse(day+'T'+time+':00+09:00');
const date='2026-12-04',now=at(date,'15:10'),start=at(date,'09:00'),end=at(date,'15:20');
const nextDay={date:'2026-12-07',integrated:{regularMarket:{startTime:'2026-12-07T09:00:00+09:00',singlePriceAuctionStartTime:'2026-12-07T15:20:00+09:00',endTime:'2026-12-07T15:30:00+09:00'}}};
const series=()=>({candles:Array.from({length:45},(_,i)=>({timestamp:new Date(now-(44-i)*60000).toISOString(),currency:'KRW',
  openPrice:String(9970+i),closePrice:String(9971+i),highPrice:String(9972+i),lowPrice:String(9969+i),volume:String(i>=30?10000:1000)}))});
function context(){return {date,now,start,end,nextDay,quotes:new Map([['A',{price:10050,time:now}]]),rankings:{rankedAt:new Date(now).toISOString(),rankings:[{symbol:'A',tradingAmount:'1000000000'}]},universe:[{symbol:'A',name:'관측 예시',type:'주식'}]};}
test('signal uses only complete contiguous pre-decision candles and requires volume acceleration',()=>{
  const s=series();assert.equal(closingSignal(s,now,start,10050).eligible,true);
  const base=closingSignal(s,now,start,10050);
  s.candles.push({...s.candles[0],timestamp:new Date(now+60000).toISOString(),highPrice:'999999',closePrice:'999999'});
  assert.deepEqual(closingSignal(s,now,start,10050),base);
  s.candles.splice(20,1);assert.equal(closingSignal(s,now,start,10050),null);
  const weak=series();weak.candles.forEach(c=>c.volume='1000');assert.equal(closingSignal(weak,now,start,10050).eligible,false);
});
test('candidate collection is independent of holdings/cash, freezes once, preserves the entire trading ledger',async()=>{
  const state={...initialState(),cash:0,positions:[{symbol:'A'}],paperOrders:[{id:'keep'}],trades:[{id:'old'}]};
  const before=structuredClone(state);let calls=0;const client={async get(){calls++;return series();}};
  await collectClosingCandidates(state,client,context());
  assert.equal(state.closingStudy.days[0].candidates.length,1);assert.equal(state.closingStudy.days[0].nextDate,'2026-12-07');
  const {closingStudy,...ledger}=state;assert.deepEqual(ledger,before);
  await collectClosingCandidates(state,client,{...context(),now:now+300000});assert.equal(calls,1);
  assert.equal(closingStudy.days[0].capturedAt,now);
});
test('selection never backfills, skips ETF, future/stale quotes and unknown next sessions',async()=>{
  for(const change of [{now:end},{now:now-600000},{nextDay:null},{quotes:new Map([['A',{price:10050,time:now+1}]])},{universe:[{symbol:'A',type:'ETF'}]}]){
    const state=initialState();await collectClosingCandidates(state,{get:async()=>series()},{...context(),...change});
    assert.equal(state.closingStudy?.days.flatMap(d=>d.candidates).length??0,0);
  }
});
test('source failures produce an unavailable observation, not a zero-return result or ledger mutation',async()=>{
  const state=initialState();await collectClosingCandidates(state,{get:async()=>{throw Error('offline');}},context());
  assert.equal(state.closingStudy.days[0].status,'unavailable');assert.equal(closingStudyView(state).summary.meanPct,null);
  assert.deepEqual(state.trades,[]);assert.equal(state.cash,10000000);
});
test('next actual trading session observations are immutable, cost adjusted, and missing prices stay missing',async()=>{
  const state=initialState();await collectClosingCandidates(state,{get:async()=>series()},context());
  const time=at('2026-12-07','09:05');assert.deepEqual(closingStudySymbols(state,at('2026-12-05','09:05')),[]);
  assert.deepEqual(closingStudySymbols(state,time),['A']);
  observeClosingStudy(state,new Map([['A',{price:10200,time}]]),time);
  const c=state.closingStudy.days[0].candidates[0],saved=structuredClone(c.outcomes.early);
  assert.ok(saved.costAdjustedPct<saved.grossPct);
  observeClosingStudy(state,new Map([['A',{price:99999,time:time+1000}]]),time+1000);assert.deepEqual(c.outcomes.early,saved);
  observeClosingStudy(state,new Map(),at('2026-12-07','16:00'));
  assert.equal(c.outcomes.halfHour.status,'missed');assert.equal(c.outcomes.late.status,'missed');
  assert.equal(closingStudyView(state).summary.observed,1);assert.deepEqual(state.trades,[]);
});
test('authenticated state and tab expose saved study without writes; anonymous API stays protected',async()=>{
  const state=initialState();await collectClosingCandidates(state,{get:async()=>series()},context());
  const env={DB:{prepare(){return {first:async()=>({state:JSON.stringify(state)}),run:async()=>{throw Error('must not write');}};}}};
  const req=path=>new Request('https://example.test'+path,{headers:{'oai-authenticated-user-id':'owner'}});
  const r=await app.fetch(req('/api/state'),env);assert.equal(r.status,200);assert.equal((await r.json()).closingStudy.summary.candidates,1);
  const html=await app.fetch(req('/closing-study'),env);assert.equal(html.status,200);assert.match(await html.text(),/종가 베팅 관측/);
  assert.equal((await app.fetch(new Request('https://example.test/api/state'),env)).status,401);
});
