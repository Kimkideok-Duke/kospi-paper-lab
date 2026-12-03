import assert from 'node:assert/strict';
import {readFile,writeFile,stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {checkAccount} from './verify-iterative-study.mjs';

export async function main(args=process.argv.slice(2)){
 const opt=k=>args.find(a=>a.startsWith('--'+k+'='))?.split('=').slice(1).join('='),output=resolve(opt('output')??'outputs/research');
 const r=JSON.parse(await readFile(join(output,'profit-study.json'))),priorBytes=await readFile(opt('stop-report')??join(output,'stop-study.json')),prior=JSON.parse(priorBytes);
 assert.equal(createHash('sha256').update(priorBytes).digest('hex'),r.priorReportHash);
 const sources=await Promise.all(r.sourceNames.map(f=>readFile(new URL(f,import.meta.url))));assert.equal(createHash('sha256').update(Buffer.concat([Buffer.from(JSON.stringify(r.stop)),...sources])).digest('hex'),r.codeHash);
 assert.equal(r.stop.id,'stop-atr5-1');assert.equal(r.stop.stopMode,'atr');assert.equal(r.stop.atrMultiple,1);assert.deepEqual(r.stop,prior.selection.selected.strategy);
 assert.equal(createHash('sha256').update(await readFile(opt('index')??join(output,'kospi-daily.json'))).digest('hex'),r.indexHash);
 const plan=JSON.parse(await readFile(join(r.runDirectory,'plan-before-results.json'))),frozen=JSON.parse(await readFile(join(r.runDirectory,'selection-before-november.json')));
 assert.equal(plan.createdAt,r.createdAt);assert.deepEqual(plan.configs,r.configs);assert.equal(r.configs.length,49);assert.deepEqual(frozen.selection,r.selection);assert.equal(frozen.codeHash,r.codeHash);assert.equal(frozen.trainedThrough,'2026-10-31');assert.ok(Date.parse(plan.createdAt)<=Date.parse(frozen.selectedAt));
 for(const c of r.configs){assert.equal(c.stopMode,'atr');assert.equal(c.atrMultiple,1);assert.equal(c.rsiDays,5);assert.equal(c.entryRsi,25);assert.equal(c.n,2);assert.equal(c.gross,1);assert.equal(c.maxHold,5);}
 let accounts=0,days=0;
 for(const [phase,costs]of Object.entries(r.results))for(const [cost,rows]of Object.entries(costs)){
  const path=join(r.runDirectory,phase+'-'+cost+'.json'),saved=JSON.parse(await readFile(path));assert.equal(saved.codeHash,r.codeHash);assert.deepEqual(saved.results,rows);
  if(phase==='test')assert.ok((await stat(path)).mtimeMs+1>=Date.parse(frozen.selectedAt));
  for(const a of rows){checkAccount(a);assert.equal(a.status,'approximate');accounts++;days+=a.daily.length;
   let equity=a.initial;for(const month of a.months){assert.equal(month.start,equity);assert.equal(month.end-month.start,month.pnl);equity=month.end;}assert.equal(equity,a.finalEquity);
   assert.ok(a.daily.every(d=>d.date>=r.phases[phase].start&&d.date<=r.phases[phase].end));
   if(a.strategy.family==='search'){assert.equal(a.strategy.atrMultiple,1);assert.equal(a.strategy.stopMode,'atr');if(a.stopWidth)assert.ok(a.stopWidth.min>=1&&a.stopWidth.max<=20);}
  }
 }
 assert.equal(accounts,r.verification.accountsChecked);
 if(r.selection.selected){assert.deepEqual(r.scoreTies,r.selection.ranked.filter(c=>c.eligible&&Math.abs(c.score-r.selection.selected.score)<1e-9).map(c=>c.id));
  const same=Object.values(r.results).every(costs=>Object.values(costs).every(rows=>{const a=rows.find(a=>a.scenario.id===r.selection.selected.id),b=rows.find(a=>a.scenario.id==='profit-legacy');return JSON.stringify(a.daily.map(d=>[d.date,d.cash,d.equity,d.netEquity]))===JSON.stringify(b.daily.map(d=>[d.date,d.cash,d.equity,d.netEquity]));}));assert.equal(r.selectedEquivalentToLegacy,same);
 }
 if(r.selection.selected){
  const s=r.selection.selected,stress=[];
  for(const phase of ['train','validation'])for(const cost of ['base','stress']){
   const a=r.results[phase][cost].find(a=>a.scenario.id===s.id),b=r.results[phase][cost].find(a=>a.scenario.id==='kospi-hold');
   assert.ok(a.netReturnPct>0&&a.netReturnPct>b.netReturnPct&&a.netReturnPct>r.indexReturns[phase]&&a.maxDrawdownPct<=10&&a.closedCycles>=3);if(cost==='stress')stress.push(a);
  }
  assert.equal(s.score,Math.min(...stress.map(a=>a.netReturnPct))-.5*Math.max(...stress.map(a=>a.maxDrawdownPct)));
 }
 for(const phase of ['full','late','test'])for(const cost of ['base','stress']){
  const a=r.results[phase][cost].find(a=>a.scenario.id==='profit-legacy'),b=prior.results[phase][cost].find(a=>a.scenario.id==='stop-atr5-1');
  assert.deepEqual(a.daily.map(d=>[d.date,d.cash,d.equity,d.netEquity]),b.daily.map(d=>[d.date,d.cash,d.equity,d.netEquity]));assert.equal(a.fillCount,b.fillCount);assert.equal(a.closedCycles,b.closedCycles);
 }
 const cache=JSON.parse(await readFile(join(r.subsetDirectory,'cache.json'))),hash=createHash('sha256');for(const date of cache.days)hash.update(date).update(await readFile(join(cache.dataDirectory,date+'.0.bin')));assert.equal(hash.digest('hex'),r.subsetHash);
 const result={verifiedAt:new Date().toISOString(),codeHash:r.codeHash,accountsChecked:accounts,accountDaysChecked:days,stopFixedToPriorAtrOne:true,legacyExitDailyReproduced:true,selectionFrozenBeforeNovember:true,subsetHash:r.subsetHash,promote:false};
 await writeFile(join(output,'profit-study-verification.json'),JSON.stringify(result,null,2));console.log('PROFIT_VERIFIED',JSON.stringify(result));return result;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{console.error(e);process.exitCode=1;});
