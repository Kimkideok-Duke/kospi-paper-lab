// Deterministic completed-daily-bar allocation rules, shared by offline comparisons.
const week=date=>{const d=new Date(date+'T00:00:00Z');d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);return d.toISOString().slice(0,10);};
export const ALLOCATION_RESPONSES=Object.freeze(['response-08','weekly-relative-120-v1','weekly-fast-20-v1','core70-fast20-v1']);
export function allocationResponse({metrics,symbols,benchmark,cashSymbol,date,leader=null,rotationDate=null,policy='response-08'}){
 if(!ALLOCATION_RESPONSES.includes(policy))throw Error('Unsupported allocation response');
 const index=metrics[benchmark];if(!index||symbols.some(s=>!metrics[s]))return {ready:false,reason:'동일한 완료 일봉 지표 대기'};
 const baseline=policy==='response-08',monthly=!rotationDate||date.slice(0,7)!==rotationDate.slice(0,7),weekly=!rotationDate||week(date)!==week(rotationDate);
 const review=baseline?monthly||index.vol20>.35&&weekly:weekly;
 const fast=['weekly-fast-20-v1','core70-fast20-v1'].includes(policy),key=fast?'momentum20':'momentum120';
 if(review){leader=symbols.filter(s=>metrics[s][key]>0&&metrics[s].close>metrics[s].ma60).sort((a,b)=>metrics[b][key]-metrics[a][key]||a.localeCompare(b))[0]??null;rotationDate=date;}
 const riskOn=index.close>index.ma60&&index.momentum20>0;
 let relativeRedirect=false;
 if(policy==='weekly-relative-120-v1'&&riskOn&&leader&&metrics[leader].momentum20<index.momentum20){leader=benchmark;relativeRedirect=true;}
 let weights={};if(leader){const f=metrics[leader];if(leader===cashSymbol||!(f.close<f.ma60&&f.momentum20<=0))weights[leader]=1;}
 if(policy==='core70-fast20-v1'&&riskOn){weights=Object.fromEntries(Object.entries(weights).map(([s,w])=>[s,w*.3]));weights[benchmark]=(weights[benchmark]??0)+.7;}
 const vol=baseline?index.vol20:Math.max(index.vol20,Object.entries(weights).reduce((v,[s,w])=>v+w*metrics[s].vol20,0));
 const scale=Math.min(1,.25/Math.max(.01,vol));weights=Object.fromEntries(Object.entries(weights).map(([s,w])=>[s,w*scale]));
 return{ready:true,weights,leader,rotationDate,review,reviewReason:baseline?(monthly?'월간 리더 재검토':'고변동 새 주 리더 재검토'):'주간 리더 재검토',relativeRedirect,riskOn,volatilityPct:vol*100};
}
