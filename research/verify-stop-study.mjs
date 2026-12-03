import assert from 'node:assert/strict';
import {readFile,writeFile,stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {checkAccount} from './verify-iterative-study.mjs';

export async function main(args=process.argv.slice(2)){
 const opt=k=>args.find(a=>a.startsWith('--'+k+'='))?.split('=').slice(1).join('='),output=resolve(opt('output')??'outputs/research');
 const r=JSON.parse(await readFile(join(output,'stop-study.json'))),candidate=await readFile(new URL('candidates/2026-12-03-index-reversal.json',import.meta.url));
 const sources=await Promise.all(r.sourceNames.map(n=>readFile(new URL(n,import.meta.url))));
 assert.equal(createHash('sha256').update(Buffer.concat([candidate,...sources])).digest('hex'),r.codeHash);
 assert.equal(createHash('sha256').update(await readFile(opt('index')??join(output,'kospi-daily.json'))).digest('hex'),r.indexHash);
 const plan=JSON.parse(await readFile(join(r.runDirectory,'plan-before-results.json'))),frozen=JSON.parse(await readFile(join(r.runDirectory,'selection-before-november.json')));
 assert.equal(plan.codeHash,r.codeHash);assert.equal(plan.manifestHash,r.manifestHash);assert.equal(plan.indexHash,r.indexHash);assert.equal(plan.createdAt,r.createdAt);assert.deepEqual(plan.configs,r.configs);assert.equal(plan.configs.length,23);assert.deepEqual(frozen.selection,r.selection);assert.equal(frozen.trainedThrough,'2026-10-31');
 assert.ok(Date.parse(plan.createdAt)<=Date.parse(frozen.selectedAt));
 let accounts=0,days=0;
 for(const [phase,costs]of Object.entries(r.results))for(const [cost,rows]of Object.entries(costs)){
  const saved=JSON.parse(await readFile(join(r.runDirectory,phase+'-'+cost+'.json')));assert.deepEqual(saved.results,rows);assert.equal(saved.codeHash,r.codeHash);
  if(phase==='test')assert.ok((await stat(join(r.runDirectory,phase+'-'+cost+'.json'))).mtimeMs+1>=Date.parse(frozen.selectedAt));
  for(const a of rows){
   checkAccount(a);assert.equal(a.status,'approximate');accounts++;days+=a.daily.length;
   let value=a.initial;for(const m of a.months){assert.equal(m.start,value);assert.equal(m.end-m.start,m.pnl);value=m.end;}assert.equal(value,a.finalEquity);
   assert.ok(a.daily.every(d=>d.date>=r.phases[phase].start&&d.date<=r.phases[phase].end));
   if(a.strategy.stopMode==='fixed'&&a.stopWidth){assert.equal(a.stopWidth.min,a.strategy.stop);assert.equal(a.stopWidth.max,a.strategy.stop);}
   if(a.strategy.stopMode==='none'){assert.equal(a.stopExits,0);assert.equal(a.stopWidth,null);}
   if(a.strategy.stopMode==='atr'&&a.stopWidth)assert.ok(a.stopWidth.min>=1&&a.stopWidth.max<=20);
  }
 }
 assert.equal(accounts,r.verification.accountsChecked);
 // Independent arithmetic checks of the selected candidate's pre-November guard/score.
 if(r.selection.selected){
  const selected=r.selection.selected,rows=[];
  for(const phase of ['train','validation'])for(const cost of ['base','stress']){
   const a=r.results[phase][cost].find(x=>x.scenario.id===selected.id),b=r.results[phase][cost].find(x=>x.scenario.id==='kospi-hold');
   assert.ok(a.netReturnPct>0&&a.netReturnPct>b.netReturnPct&&a.netReturnPct>r.indexReturns[phase]&&a.maxDrawdownPct<=10&&a.closedCycles>=3);if(cost==='stress')rows.push(a);
  }
  assert.equal(Math.min(...rows.map(a=>a.netReturnPct))-.5*Math.max(...rows.map(a=>a.maxDrawdownPct)),selected.score);
 }
 const previous=JSON.parse(await readFile(opt('prior-report')??join(output,'iterative-study.json')));
 for(const [phase,old]of [['full',previous.full[0]],['late',previous.walkforward[0]]]){
  const current=r.results[phase].base.find(a=>a.scenario.id==='stop-fixed-7');
  assert.deepEqual(current.daily.map(d=>[d.date,d.cash,d.equity,d.netEquity]),old.daily.map(d=>[d.date,d.cash,d.equity,d.netEquity]));
 }
 const subset=JSON.parse(await readFile(join(r.subsetDirectory,'cache.json'))),hash=createHash('sha256');
 for(const date of subset.days)hash.update(date).update(await readFile(join(subset.dataDirectory,date+'.0.bin')));
 assert.equal(hash.digest('hex'),r.subsetHash);
 const result={verifiedAt:new Date().toISOString(),codeHash:r.codeHash,accountsChecked:accounts,accountDaysChecked:days,selectionFrozenBeforeNovember:true,legacySevenPctDailyReproduced:true,subsetHash:r.subsetHash,promote:false};
 await writeFile(join(output,'stop-study-verification.json'),JSON.stringify(result,null,2));console.log('STOP_VERIFIED',JSON.stringify(result));return result;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{console.error(e);process.exitCode=1;});
