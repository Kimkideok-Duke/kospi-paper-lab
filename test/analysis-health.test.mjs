import {test} from 'node:test';import assert from 'node:assert/strict';
import {beginAnalysis,finishAnalysis,analysisHealthView,ensureAnalysisHealth,ANALYSIS_INTERVAL_MS} from '../server/analysis-health.mjs';
test('five-minute operating review persists, separates scheduled samples and never switches automatically',()=>{
  const start=Date.parse('2026-11-30T00:00:00Z'),s={trades:[{id:1}],cash:100,positions:[{symbol:'A'}],reviews:{old:true}},original=structuredClone(s);
  let stats={sent:10,rateLimited:0,retries:0},transport={status:()=>({...stats})};
  for(let i=0;i<12;i++){const time=start+i*ANALYSIS_INTERVAL_MS,begin=beginAnalysis(s,transport,time);stats.sent+=30;finishAnalysis(s,begin,transport,{id:String(i)},'ok',time+3000);}
  const view=analysisHealthView(s,start+55*60000+3000);assert.equal(view.status,'reviewable');assert.equal(view.samples,12);assert.equal(view.p95Ms,3000);assert.equal(view.autoSwitch,false);assert.equal(view.intervalMinutes,5);
  assert.deepEqual({...s,analysisHealth:undefined},{...original,analysisHealth:undefined});
  assert.deepEqual(analysisHealthView(JSON.parse(JSON.stringify(s)),start+55*60000+3000),view);
  assert.equal(analysisHealthView(s,start+25*3600000).status,'collecting');
  s.analysisHealth.samples.at(-1).rateLimited=1;assert.equal(analysisHealthView(s,start+55*60000+3000).status,'hold');
  s.analysisHealth.samples.at(-1).rateLimited=0;s.analysisHealth.samples.at(-1).durationMs=31000;assert.equal(analysisHealthView(s,start+55*60000+3000).status,'hold');
  s.analysisHealth.samples.at(-1).durationMs=3000;s.analysisHealth.missed.push(start+60000);assert.equal(analysisHealthView(s,start+55*60000+3000).status,'hold');
  s.analysisHealth.missed=[];s.analysisHealth.samples[0].kind='event';assert.equal(analysisHealthView(s,start+55*60000+3000).status,'collecting');
  const empty={};ensureAnalysisHealth(empty,start);assert.equal(empty.analysisHealth.appliedAt,start);
});
