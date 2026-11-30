import {test} from 'node:test';import assert from 'node:assert/strict';
import {tradingTimeline,marketDateAt} from '../web/trading-time.mjs';
import {tradingDays,tradingSessions} from '../server/trading-days.mjs';
import {publicPortfolio} from '../server/public-watch.mjs';
test('both charts remove weekend days from coordinates and tick labels while preserving intraday spacing and hover timestamp round trips',()=>{
  const dates=['2026-11-27','2026-11-30'],at=s=>Date.parse(s+'+09:00'),times=[at('2026-11-27T10:00:00'),at('2026-11-27T11:00:00'),at('2026-11-28T12:00:00'),at('2026-11-30T10:00:00')];
  const timeline=tradingTimeline(times,dates,'KR');assert.equal(timeline.accept(times[2]),false);
  assert.equal(timeline.encode(times[3])-timeline.encode(times[0]),86400000);assert.equal(timeline.encode(times[1])-timeline.encode(times[0]),3600000);
  for(let i=0;i<=100;i++){const time=timeline.decode(timeline.from+(timeline.until-timeline.from)*i/100);assert.ok(dates.includes(marketDateAt(time,'KR')));}
  for(const time of [times[0],times[1],times[3]])assert.equal(timeline.decode(timeline.encode(time)),time);
});
test('regular-session coordinates remove nights as well as weekends for equity, benchmarks and tick/hover mapping',()=>{
  const at=s=>Date.parse(s+'+09:00'),fri={date:'2026-11-27',start:at('2026-11-27T09:00:00'),end:at('2026-11-27T15:30:00')},mon={date:'2026-11-30',start:at('2026-11-30T09:00:00'),end:at('2026-11-30T15:30:00')};
  const a=at('2026-11-27T10:00:00'),b=at('2026-11-30T10:00:00'),timeline=tradingTimeline([a,b],[], 'KR',[fri,mon]);
  assert.equal(timeline.encode(b)-timeline.encode(a),6.5*3600000);assert.equal(timeline.encode(fri.end),timeline.encode(mon.start));
  assert.equal(timeline.accept(fri.end+1),false);assert.equal(timeline.accept(mon.start-1),false);assert.equal(timeline.accept(fri.end),true);
  for(let i=0;i<=100;i++)assert.ok(timeline.accept(timeline.decode(timeline.from+(timeline.until-timeline.from)*i/100)));
  assert.equal(timeline.decode(timeline.encode(a)),a);assert.equal(timeline.decode(timeline.encode(b)),b);
  const state={cash:10000000,reviewSessions:{[fri.date]:fri,[mon.date]:mon},history:[a,fri.end+1000,mon.start-1000,b].map(time=>({time,total:10000000})),benchmarks:{B:{symbol:'069500',points:[a,fri.end+1000,b].map(time=>({time,benchmarkPct:1,strategyPct:2}))}}};
  const view=publicPortfolio(state,'KR');assert.deepEqual(view.history.map(p=>p.time),[a,b]);assert.deepEqual(view.benchmarks[0].points.map(p=>p.time),[a,b]);assert.deepEqual(view.tradingSessions,[fri,mon]);assert.equal(state.history.length,4);
});
test('US early close and DST use actual session instants; late marks and holiday sessions cannot extend a chart',()=>{
  const fri={date:'2026-11-27',start:Date.parse('2026-11-27T09:30:00-05:00'),end:Date.parse('2026-11-27T13:00:00-05:00')},mon={date:'2026-11-30',start:Date.parse('2026-11-30T09:30:00-05:00'),end:Date.parse('2026-11-30T16:00:00-05:00')};
  const a=fri.end-3600000,b=mon.start+1800000,timeline=tradingTimeline([a,b],[], 'US',[fri,mon]);assert.equal(timeline.encode(b)-timeline.encode(a),90*60000);assert.equal(timeline.accept(fri.end+60000),false);
  const dst=[{start:Date.parse('2026-10-30T09:30:00-04:00'),end:Date.parse('2026-10-30T16:00:00-04:00')},{start:Date.parse('2026-11-02T09:30:00-05:00'),end:Date.parse('2026-11-02T16:00:00-05:00')}];
  const t=tradingTimeline([dst[0].end-3600000,dst[1].start+1800000],[],'US',dst);assert.equal(t.until-t.from,90*60000);
  assert.deepEqual(tradingSessions({reviewSessions:{'2026-11-27':fri},calendar:{result:{today:{date:'2026-11-27',regularMarket:null},nextBusinessDay:{date:mon.date,regularMarket:{startTime:new Date(mon.start).toISOString(),endTime:new Date(mon.end).toISOString()}}}}},'US'),[mon]);
});
test('US holiday calendar differs from Korea, closed-day state marks are excluded and benchmark returns/ledger are preserved',()=>{
  const at=s=>Date.parse(s+'-05:00'),wed=at('2026-11-25T12:00:00'),holiday=at('2026-11-26T12:00:00'),fri=at('2026-11-27T12:00:00');
  const s={cash:10000000,trades:[],positions:[],calendar:{result:{today:{date:'2026-11-26',regularMarket:null},previousBusinessDay:{date:'2026-11-25'}}},reviewSessions:{'2026-11-25':{start:wed-3600000,end:wed+3600000},'2026-11-27':{start:fri-3600000,end:fri+3600000}},history:[wed,holiday,fri].map(time=>({time,total:10000000})),benchmarks:{SPY:{symbol:'SPY',name:'SPY',returnPct:2,strategyPct:1,points:[wed,holiday,fri].map(time=>({time,benchmarkPct:2,strategyPct:1}))}}},original=structuredClone(s);
  const dates=tradingDays(s,'US');assert.deepEqual(dates,['2026-11-25','2026-11-27']);const p=publicPortfolio(s,'US');assert.deepEqual(p.history.map(p=>p.time),[wed,fri]);assert.deepEqual(p.benchmarks[0].points.map(p=>p.time),[wed,fri]);assert.equal(p.benchmarks[0].returnPct,2);assert.deepEqual(s,original);
  const timeline=tradingTimeline([wed,fri],dates,'US');assert.equal(timeline.encode(fri)-timeline.encode(wed),86400000);
  const kr=tradingTimeline([Date.parse('2026-11-26T11:00:00+09:00')],['2026-11-26'],'KR');assert.ok(kr.accept(Date.parse('2026-11-26T11:00:00+09:00')));
});
