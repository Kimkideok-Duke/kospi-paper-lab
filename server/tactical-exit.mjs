// Called with completed indicators only. Missing evidence retains the original 2R exit.
export function barStrength(m){
 if(m?.status!=='ready'||![m.rvol,m.previousHigh,m.previousClose,m.barOpen,m.barHigh,m.close,m.emaSlopePct,m.atr14].every(Number.isFinite)||m.atr14<=0)return 'unknown';
 if(m.rvol>=1.2&&m.close>m.previousHigh&&m.close>m.barOpen&&m.emaSlopePct>0)return 'strong';
 const wick=m.barHigh-Math.max(m.barOpen,m.close);
 if(m.close<m.previousClose||(m.rvol<.8&&m.close<=m.previousClose)||wick>=.5*m.atr14)return 'weak';
 return 'normal';
}

export function exitLevels(entry,risk,peak,cost,strength){
 const multiple=strength==='weak'?1.25:strength==='normal'?1.5:2;
 const distance=Math.min(2*risk,Math.max(multiple*risk,entry*cost*1.25));
 const floor=strength==='weak'&&peak>=entry+risk?entry+.65*(peak-entry):0;
 return {target:entry+distance,floor};
}

export function reviewExit(t,m,q,now,active){
 const strength=m?.barTime<=now&&now-m.barTime<=360000&&m.barTime>=t.barTime&&m.asOf<=now&&now-m.asOf<=360000?barStrength(m):'unknown';
 const risk=t.reference-t.initialStop;
 if(!(risk>0&&Number.isFinite(t.estimatedCostPct)))return null;
 const {target,floor}=exitLevels(t.reference,risk,t.high,t.estimatedCostPct,strength);
 t.exitReview={mode:active?'active':'observe',strength,barTime:m?.barTime,target};
 const priorStop=t.stop;
 if(active)t.stop=Math.max(t.stop,floor);
 else t.shadowFloor=Math.max(t.shadowFloor??0,floor);
 const reason=q.price>priorStop&&q.price<=(active?t.stop:t.shadowFloor)?'수익 보호':q.price>=target&&target<t.target?'조기 익절':null;
 if(!active&&reason&&!t.shadowExit)t.shadowExit={time:now,price:q.price,reason,strength};
 return active&&reason?'단타 봉 흐름 '+reason:null;
}
