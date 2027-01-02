import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {DailyPortfolio,prepare,feature,marketRegime} from '../../research/regime-search.mjs';
import {allocationResponse} from '../../server/allocation-response.mjs';
const root='outputs/research/start-risk-2027-01-02',hash=b=>createHash('sha256').update(b).digest('hex');
await mkdir(root,{recursive:true});
const bytes=await readFile('outputs/research/loss-repair-2026-12-30/allocation-inputs-private.json');
const inputs=JSON.parse(bytes),symbols=['069500','229200','360750','411060','148070','357870'];
const plan={createdAt:new Date().toISOString(),inputHash:hash(bytes),basis:'native',costBps:[5,10],
 models:[{id:'response-08'},{id:'leader-own-vol25-cap'},{id:'hold-200',symbol:'069500'},{id:'hold-kospi',symbol:'226490'}],
 startMonths:Array.from({length:12},(_,i)=>'2025-'+String(i+1).padStart(2,'0')),
 months:12,capital:10000000,newStrategies:0,paths:96,promote:false,
 diagnostic:'Fresh cash each month, 12 calendar months, previous bars for indicators. Count strict wins vs each ETF and both, negative returns, cap vs response, MDD and cost. Overlapping retrospective windows only. No selection.'};
await writeFile(root+'/plan-before-results.json',JSON.stringify(plan,null,2),{flag:'wx'});
const data=prepare(inputs,plan.basis),results=[];
for(const start of plan.startMonths)for(const bps of plan.costBps){
 const accounts=plan.models.map(c=>new DailyPortfolio(c,bps));
 const until='2026'+start.slice(4);
 for(let at=0;at<data.dates.length;at++){
  const date=data.dates[at];
  if(date<start||date>=until)continue;
  const regime=marketRegime(data,at),metrics=Object.fromEntries(symbols.map(s=>{
   const t=feature(data,s,at,60),m=feature(data,s,at,20),l=feature(data,s,at,120);
   return [s,{close:t.close,ma60:t.ma,momentum20:m.momentum,momentum120:l.momentum,vol20:m.vol}];
  }));
  for(const a of accounts){
   let weights={};
   if(a.config.symbol)weights[a.config.symbol]=1;
   else{
    const r=allocationResponse({metrics,symbols,benchmark:'069500',cashSymbol:'357870',date,leader:a.leader,rotationDate:a.rotationDate});
    assert.ok(r.ready);
    a.leader=r.leader;a.rotationDate=r.rotationDate;
    weights={...r.weights};
    if(a.config.id==='leader-own-vol25-cap')for(const [s,w] of Object.entries(weights)){
     if(s!=='357870')weights[s]=Math.min(w,.25/Math.max(.01,metrics[s].vol20));
    }
   }
   a.rebalance(data,at,weights);a.mark(data,at,regime);
  }
 }
 for(const a of accounts){
  const p=a.result();assert.equal(p.monthly.length,12);
  results.push({...p,start,basis:plan.basis});
 }
}
assert.equal(results.length,plan.paths);
await writeFile(root+'/report-private.json',JSON.stringify({plan,results}),{flag:'wx'});
