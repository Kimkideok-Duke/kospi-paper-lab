import assert from 'node:assert/strict';
import {readFile,readdir,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {buildCache} from './candle-cache.mjs';
import {specialSession} from './candle-session.mjs';
import {dailyFeatures,simulatePhase} from './benchmark-study.mjs';
import {ExperimentAccount,chooseExperiment} from './iterative-strategies.mjs';

const near=(a,b,message)=>assert.ok(Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<.02,message+': '+a+' / '+b);
export function checkAccount(r){
  const last=r.daily.at(-1);assert.ok(last,'Missing account days');
  near(last.cash+r.openPositions.reduce((s,p)=>s+p.quantity*p.mark,0),r.finalEquity,'cash and marks');
  near(r.realizedPnl+r.unrealizedPnl,r.pnl,'realized and unrealized');
  near(r.finalEquity-r.estimatedTerminalCosts,r.estimatedNetEquity,'terminal costs');
  near((r.estimatedNetEquity/r.initial-1)*100,r.netReturnPct,'net return');
  let previous=r.initial,mdd=0;
  for(const d of r.daily){assert.ok(d.cash>=0&&d.positions<=20);near(d.equity-previous,d.pnl,'no hidden cash reset');assert.ok(d.observedMdd>=mdd-1e-8);mdd=d.observedMdd;previous=d.equity;}
  near(last.netEquity,r.estimatedNetEquity,'last day net');near(last.observedMdd,r.maxDrawdownPct,'running drawdown');
}
export async function main(args=process.argv.slice(2)){
  const opt=k=>args.find(a=>a.startsWith('--'+k+'='))?.split('=').slice(1).join('='),output=resolve(opt('output')??'outputs/research');
  const report=JSON.parse(await readFile(join(output,'iterative-study.json'))),source=await Promise.all(report.sourceFiles.map(n=>readFile(new URL(n,import.meta.url))));
  assert.equal(createHash('sha256').update(Buffer.concat(source)).digest('hex'),report.codeHash,'Run source must match the current checkout');
  let accounts=0,ambiguous=0;
  const files=(await readdir(report.runDirectory)).filter(n=>/^(round-\d+-(base|stress)|history-(base|stress)|walk-forward-(base|stress)|full-diagnostic)\.json$/.test(n));
  for(const file of files){const result=JSON.parse(await readFile(join(report.runDirectory,file)));assert.equal(result.codeHash,report.codeHash);for(const r of result.results){checkAccount(r);accounts++;if(r.status!=='approximate')ambiguous++;}}
  for(const r of [...report.walkforward,...report.walkStress])assert.equal(r.status,'approximate');
  const history=JSON.parse(await readFile(join(report.runDirectory,'history-stress.json'))).results;
  for(const s of report.schedule){assert.ok(s.trainedThrough<s.start);if(s.strategy.family==='control')continue;const r=history.find(r=>r.scenario.id===s.strategy.id),past=r.daily.filter(d=>d.date<=s.trainedThrough).at(-1);assert.ok(past.observedMdd<=10);assert.ok(past.netEquity-r.initial>past.largestKnownWinner);assert.ok(r.cycles.filter(c=>new Date(c.closed+9*3600000).toISOString().slice(0,10)<=s.trainedThrough).length>=3);}
  const root=opt('data')??join(process.env.LOCALAPPDATA,'MarketLab','research'),cache=await specialSession(await buildCache(root,output,{workers:4}),root),features=await dailyFeatures(cache,output);
  const strategies=report.full.map(r=>r.strategy);
  const fullStress=await simulatePhase(cache,features,{id:'full-stress-verification',start:cache.start,end:cache.end},{strategies,slippageBps:10,accountClass:ExperimentAccount,choose:chooseExperiment,sparseBars:true,quiet:true});
  for(const r of fullStress){checkAccount(r);accounts++;}
  const verification={verifiedAt:new Date().toISOString(),codeHash:report.codeHash,accountPathsChecked:accounts,ambiguousPathsExcluded:ambiguous,fullStress,
    note:'Accounting verification is separate from investment-performance validation. Terminal prices, market impact and ETF tax proxy remain modeled.'};
  await writeFile(join(output,'iterative-verification.json'),JSON.stringify(verification,null,2));
  console.log('VERIFICATION',JSON.stringify({accounts,ambiguous,fullStress:fullStress.map(r=>({id:r.scenario.id,net:r.netReturnPct,mdd:r.maxDrawdownPct}))}));return verification;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{console.error(e);process.exitCode=1;});
