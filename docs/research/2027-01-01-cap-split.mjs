import{readFile,writeFile,mkdir}from'node:fs/promises';
import{createHash}from'node:crypto';
import assert from'node:assert/strict';
import{DailyPortfolio,prepare,feature,marketRegime,sliceResult}from'../../research/regime-search.mjs';
import{allocationResponse}from'../../server/allocation-response.mjs';

const root='outputs/research/cap-split-2027-01-01';
await mkdir(root,{recursive:true});
const inputBytes=await readFile('outputs/research/loss-repair-2026-12-30/allocation-inputs-private.json'),inputs=JSON.parse(inputBytes),prior=JSON.parse(await readFile('outputs/research/risk-overlays-2026-12-31/report-private.json','utf8')),hash=x=>createHash('sha256').update(x).digest('hex');

const variants=['gold-only','except-gold'],symbols=['069500','229200','360750','411060','148070','357870'],windows=[['2025','2025-01-02','2025-12-31'],['2026-H1','2026-01-01','2026-06-30'],['2026-H2','2026-07-01',inputs.end]];

const plan={createdAt:new Date().toISOString(),inputHash:hash(inputBytes),sourceHashes:Object.fromEntries(await Promise.all(['outputs/research/2027-01-01-cap-split.mjs','research/regime-search.mjs','server/allocation-response.mjs'].map(async p=>[p,hash(await readFile(p))]))),from:inputs.start,until:inputs.end,bases:['native','public'],costBps:[5,10],variants,controls:['leader-own-vol25-cap','response-08','hold-200','hold-kospi','cash'],newHypotheses:2,paths:28,selection:'Every basis/cost: improve baseline return and both2026 half returns, beat both ETF controls after costs, no higher full drawdown/costs, >=5closed trades. Retrospective component only; independent forward validation required; no automatic promotion.',rules:{'gold-only':'Prior own-vol cap on 411060 only','except-gold':'Prior own-vol cap except 411060 and cash','leader-own-vol25-cap':'Prior control: min(response08,.25/max(.01,vol20)) for noncash leaders'},limitations:['Same previously examined unadjusted surviving ETF daily data throughDec29; no newDec30 benchmark dueHTTP403.','Component only, not staged/intraday/news/books/exactoperating replay. Existing simulator scenario commissions/tax/volume; no distribution totalreturn.','No API, account DB, realorders or active policy writes in this experiment.']};
await writeFile(root+'/plan-before-results.json',JSON.stringify(plan,null,2),{flag:'wx'});

const results=[];
for(const basis of plan.bases){const data=prepare(inputs,basis);
for(const bps of plan.costBps){const accounts=[{id:'response-08'},{id:'leader-own-vol25-cap'},...variants.map(id=>({id})),{id:'hold-200',symbol:'069500'},{id:'hold-kospi',symbol:'226490'},{id:'cash'}].map(c=>{const a=new DailyPortfolio(c,bps);
a.basis=basis;
return a;
});
for(let at=0;
at<data.dates.length;
at++){const date=data.dates[at];
if(date<plan.from||date>plan.until)continue;
const regime=marketRegime(data,at),metrics=Object.fromEntries(symbols.map(s=>{const t=feature(data,s,at,60),m=feature(data,s,at,20),l=feature(data,s,at,120);
return[s,{close:t.close,ma60:t.ma,ma20:m.ma,momentum20:m.momentum,momentum120:l.momentum,vol20:m.vol}];
}));
for(const a of accounts){let weights={};
if(!['hold-200','hold-kospi','cash'].includes(a.config.id)){const r=allocationResponse({metrics,symbols,benchmark:'069500',cashSymbol:'357870',date,leader:a.leader,rotationDate:a.rotationDate});
assert.ok(r.ready);
a.leader=r.leader;
a.rotationDate=r.rotationDate;
weights={...r.weights};
for(const[s,w]of Object.entries(weights)){const f=metrics[s];
if(s!=='357870'&&(a.config.id==='leader-own-vol25-cap'||(a.config.id==='gold-only'&&s==='411060')||(a.config.id==='except-gold'&&s!=='411060')))weights[s]=Math.min(w,.25/Math.max(.01,f.vol20));
}assert.ok(Object.values(weights).reduce((n,w)=>n+w,0)<=1+1e-12);
}else if(a.config.symbol)weights={[a.config.symbol]:1};
a.rebalance(data,at,weights);
a.mark(data,at,regime);
}}for(const a of accounts){const r=a.result();
r.windows=Object.fromEntries(windows.map(([id,from,to])=>[id,sliceResult(r,from,to)]));
if(!variants.includes(r.id)){const p=prior.results.find(p=>p.id===r.id&&p.bps===bps&&p.basis===basis);
assert.equal(r.returnPct,p.returnPct);
assert.equal(r.maxDrawdownPct,p.maxDrawdownPct);
assert.equal(r.costs,p.costs);
assert.deepEqual(r.daily,p.daily);
}results.push(r);
}}}
const rankings=variants.map(id=>{const paths=results.filter(r=>r.id===id).map(r=>{const peers=results.filter(x=>x.bps===r.bps&&x.basis===r.basis),b=peers.find(x=>x.id==='response-08'),controls=peers.filter(x=>x.id.startsWith('hold-'));
return{basis:r.basis,bps:r.bps,returnPct:r.returnPct,maxDrawdownPct:r.maxDrawdownPct,costs:r.costs,closedTrades:r.closedTrades,exposurePct:r.averageExposurePct,improvementPp:r.returnPct-b.returnPct,excessEtfsPp:r.returnPct-Math.max(...controls.map(x=>x.returnPct)),drawdownChangePp:r.maxDrawdownPct-b.maxDrawdownPct,costChange:r.costs-b.costs,H1ImprovementPp:r.windows['2026-H1'].returnPct-b.windows['2026-H1'].returnPct,H2ImprovementPp:r.windows['2026-H2'].returnPct-b.windows['2026-H2'].returnPct};
});
return{id,paths,minimumImprovementPp:Math.min(...paths.map(p=>p.improvementPp)),minimumExcessEtfsPp:Math.min(...paths.map(p=>p.excessEtfsPp)),passes:paths.every(p=>p.improvementPp>0&&p.excessEtfsPp>0&&p.drawdownChangePp<=0&&p.costChange<=0&&p.closedTrades>=5&&p.H1ImprovementPp>0&&p.H2ImprovementPp>0)};
});
const report={...plan,generatedAt:new Date().toISOString(),sessions:inputs.days.length,baselineDailyPathMatches:true,independentForwardValidation:false,promote:false,rankings,results};
await writeFile(root+'/report-private.json',JSON.stringify(report));
console.log(JSON.stringify({sessions:report.sessions,paths:results.length,baselineDailyPathMatches:true,rankings:rankings.map(({paths,...r})=>r),native5:rankings.map(r=>({id:r.id,...r.paths.find(p=>p.basis==='native'&&p.bps===5)}))},null,2));
