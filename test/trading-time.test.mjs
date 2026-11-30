import {test} from 'node:test';import assert from 'node:assert/strict';
import {tradingTimeline,marketDateAt} from '../web/trading-time.mjs';
import {tradingDays} from '../server/trading-days.mjs';
import {publicPortfolio} from '../server/public-watch.mjs';
test('both charts remove weekend days from coordinates and tick labels while preserving intraday spacing and hover timestamp round trips',()=>{
  const dates=['2026-11-27','2026-11-30'],at=s=>Date.parse(s+'+09:00'),times=[at('2026-11-27T10:00:00'),at('2026-11-27T11:00:00'),at('2026-11-28T12:00:00'),at('2026-11-30T10:00:00')];
  const timeline=tradingTimeline(times,dates,'KR');assert.equal(timeline.accept(times[2]),false);
  assert.equal(timeline.encode(times[3])-timeline.encode(times[0]),86400000);assert.equal(timeline.encode(times[1])-timeline.encode(times[0]),3600000);
  for(let i=0;i<=100;i++){const time=timeline.decode(timeline.from+(timeline.until-timeline.from)*i/100);assert.ok(dates.includes(marketDateAt(time,'KR')));}
  for(const time of [times[0],times[1],times[3]])assert.equal(timeline.decode(timeline.encode(time)),time);
});
test('US holiday calendar differs from Korea, closed-day state marks are excluded and benchmark returns/ledger are preserved',()=>{
  const at=s=>Date.parse(s+'-05:00'),wed=at('2026-11-25T12:00:00'),holiday=at('2026-11-26T12:00:00'),fri=at('2026-11-27T12:00:00');
  const s={cash:10000000,trades:[],positions:[],calendar:{result:{today:{date:'2026-11-26',regularMarket:null},previousBusinessDay:{date:'2026-11-25'}}},reviewSessions:{'2026-11-25':{start:wed-3600000,end:wed+3600000},'2026-11-27':{start:fri-3600000,end:fri+3600000}},history:[wed,holiday,fri].map(time=>({time,total:10000000})),benchmarks:{SPY:{symbol:'SPY',name:'SPY',returnPct:2,strategyPct:1,points:[wed,holiday,fri].map(time=>({time,benchmarkPct:2,strategyPct:1}))}}},original=structuredClone(s);
  const dates=tradingDays(s,'US');assert.deepEqual(dates,['2026-11-25','2026-11-27']);const p=publicPortfolio(s,'US');assert.deepEqual(p.history.map(p=>p.time),[wed,fri]);assert.deepEqual(p.benchmarks[0].points.map(p=>p.time),[wed,fri]);assert.equal(p.benchmarks[0].returnPct,2);assert.deepEqual(s,original);
  const timeline=tradingTimeline([wed,fri],dates,'US');assert.equal(timeline.encode(fri)-timeline.encode(wed),86400000);
  const kr=tradingTimeline([Date.parse('2026-11-26T11:00:00+09:00')],['2026-11-26'],'KR');assert.ok(kr.accept(Date.parse('2026-11-26T11:00:00+09:00')));
});
