// Completed-bar entry checks; does not alter prices, risk lines or existing positions.
export const MOMENTUM_QUALITY_POLICIES=Object.freeze(['baseline','daily-trend-v1','excess-cost-v1','aligned-breakout-v1']);
export function momentumQuality(policy,{signal,metrics,rows,indexRows,daily=[],marketDate,stressedCostPct}){
 if(!MOMENTUM_QUALITY_POLICIES.includes(policy))throw Error('Unsupported momentum quality policy');
 if(policy==='baseline'||signal.type!=='주식')return {pass:true};
 const prior=daily.filter(x=>typeof marketDate==='string'&&x.date<marketDate).slice(-21),trend=prior.length===21&&prior.every(x=>x?.close>0)&&prior.at(-1).close>prior.slice(-20).reduce((n,x)=>n+x.close,0)/20&&prior.at(-1).close>prior[0].close;
 if(policy==='daily-trend-v1')return {pass:trend,reason:'전일 완료 일봉20일 추세·모멘텀 확인'};
 const tail=rows.slice(-6),index=indexRows.slice(-6),aligned=tail.length===6&&index.length===6&&tail.every((r,i)=>r.close>0&&r.time===metrics.barTime-(5-i)*60000)&&index.every((r,i)=>r.close>0&&r.time===tail[i].time);
 if(!aligned)return {pass:false,reason:'종목·지수 동일 완료5분 자료 대기'};
 const excess=tail[5].close/tail[0].close-index[5].close/index[0].close;
 if(policy==='excess-cost-v1')return {pass:Number.isFinite(stressedCostPct)&&stressedCostPct>0&&excess>=2*stressedCostPct,reason:'최근5분 지수 초과폭이 불리한 왕복비용2배 미만',excess};
 return {pass:trend&&signal.kind==='RELATIVE_HIGH'&&index[5].close>index[0].close,reason:'전일 상승 추세·완료봉 상대강도 돌파·지수5분 상승 확인'};
}
