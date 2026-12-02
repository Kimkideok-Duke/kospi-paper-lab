// Full-period views; never mutate saved trading/equity/benchmark observations.
const capital=10000000;
export function comparisonStart(state){return Math.min(...[...(state.trades??[]),...(state.history??[])].map(r=>r.time).filter(t=>Number.isFinite(t)&&t>0));}
export function fullPeriodPoints(points,limit=1200){
  const all=[...new Map(points.filter(p=>Number.isFinite(p.time)&&Number.isFinite(p.strategyPct)&&Number.isFinite(p.benchmarkPct)).sort((a,b)=>a.time-b.time).map(p=>[p.time,p])).values()];
  if(all.length<=limit)return all;
  const buckets=Math.max(1,Math.floor((limit-2)/4)),chosen=new Map([[all[0].time,all[0]],[all.at(-1).time,all.at(-1)]]);
  for(let i=0;i<buckets;i++){const part=all.slice(1+Math.floor(i*(all.length-2)/buckets),1+Math.floor((i+1)*(all.length-2)/buckets));for(const key of ['strategyPct','benchmarkPct'])for(const sign of [1,-1]){const row=part.reduce((a,b)=>!a||b[key]*sign>a[key]*sign?b:a,null);if(row)chosen.set(row.time,row);}}
  return [...chosen.values()].sort((a,b)=>a.time-b.time);
}
function wealth(b,p){return b.basePrice*b.baseFx*(1+p.benchmarkPct/100);}
function existingAnchor(state,b,start){
  if(b.campaignAnchor?.start===start)return b.campaignAnchor;
  if(b.since<=start&&start-b.since<=90000)return {start,value:b.basePrice*b.baseFx,quoteTime:b.since};
  const p=(b.points??[]).filter(p=>p.time<=start&&start-p.time<=90000).at(-1);
  return p?{start,value:wealth(b,p),quoteTime:p.time}:null;
}
export function benchmarkViews(state){
  const start=comparisonStart(state),history=[...(state.history??[]),...(state.trades??[]).filter(t=>Number.isFinite(t.total))].sort((a,b)=>a.time-b.time);
  function strategyAt(time){let lo=0,hi=history.length;while(lo<hi){const mid=(lo+hi)>>1;if(history[mid].time<=time)lo=mid+1;else hi=mid;}return ((history[lo-1]?.total??capital)/capital-1)*100;}
  return Object.values(state.benchmarks??{}).map(b=>{
    if(!Number.isFinite(start)||!(b.basePrice>0&&b.baseFx>0))return {...b,points:fullPeriodPoints(b.points??[])};
    const anchor=existingAnchor(state,b,start),since=anchor?start:b.since,base=anchor?.value??b.basePrice*b.baseFx;
    if(!anchor)return {...b,comparisonStart:start,startMissing:true,points:fullPeriodPoints(b.points??[])};
    const old=(b.points??[]).filter(p=>p.time>=since).map(p=>({time:p.time,benchmarkPct:(wealth(b,p)/base-1)*100,strategyPct:Number.isFinite(b.baseStrategy)?(b.baseStrategy*(1+p.strategyPct/100)/capital-1)*100:strategyAt(p.time)}));
    const back=(b.campaignPoints??[]).filter(p=>p.time>=since&&p.time<b.since).map(p=>({time:p.time,benchmarkPct:(p.value/base-1)*100,strategyPct:strategyAt(p.time)}));
    const points=[...(anchor?[{time:start,benchmarkPct:0,strategyPct:strategyAt(start)}]:[]),...back,...old];
    const last=old.at(-1)??back.at(-1);
    return {...b,since,comparisonStart:Number.isFinite(start)?start:null,startMissing:!anchor,baseStrategy:capital,
      strategyPct:last?.strategyPct??b.strategyPct,returnPct:last?.benchmarkPct??b.returnPct,points:fullPeriodPoints(points)};
  });
}
export async function backfillBenchmarkStart(state,market,client,now){
  const start=comparisonStart(state);if(!Number.isFinite(start))return {status:'waiting'};
  let requests=0,confirmed=0;
  for(const b of Object.values(state.benchmarks??{}).slice(0,3)){
    if(existingAnchor(state,b,start)&&b.campaignBackfill?.status!=='partial'){confirmed++;continue;}
    if(b.campaignBackfill?.checkedAt&&now-b.campaignBackfill.checkedAt<3600000)continue;
    b.campaignBackfill={checkedAt:now,status:'unavailable'};
    // Historical KR gap can be restored exactly in KRW. USD gaps require observed FX.
    const currency=market==='US'?'USD':'KRW';
    const fxAt=time=>market==='KR'?1:(state.history??[]).filter(r=>r.time<=time&&time-r.time<=90000&&r.fxRate>0).at(-1)?.fxRate;
    try{
      const anchorPage=await client.get('candles',{symbol:b.symbol,interval:'1m',count:3,before:new Date(start).toISOString(),adjusted:false});requests++;
      const bars=(anchorPage?.candles??[]).filter(c=>c.currency===currency&&Date.parse(c.timestamp)<=start&&start-Date.parse(c.timestamp)<=90000&&Number(c.closePrice)>0).sort((a,b)=>Date.parse(b.timestamp)-Date.parse(a.timestamp));
      const first=bars[0],fx=fxAt(start);if(!first||!(fx>0))continue;
      b.campaignAnchor={start,value:Number(first.closePrice)*fx,quoteTime:Date.parse(first.timestamp),source:'TOSS_HISTORICAL_1M'};b.campaignBackfill.status='partial';
      const points=new Map();let before=new Date(b.since).toISOString(),complete=false;
      for(let page=0;page<5&&requests<8;page++){
        const data=await client.get('candles',{symbol:b.symbol,interval:'1m',count:200,before,adjusted:false});requests++;
        const raw=data?.candles??[];for(const c of raw){const time=Date.parse(c.timestamp),fx=fxAt(time);if(c.currency===currency&&time>=start&&time<b.since&&Number(c.closePrice)>0&&fx>0)points.set(time,{time,value:Number(c.closePrice)*fx});}
        const oldest=Math.min(...raw.map(c=>Date.parse(c.timestamp)).filter(Number.isFinite));if(oldest<=start){complete=true;break;}if(!data.nextBefore||!Number.isFinite(Date.parse(data.nextBefore))||Date.parse(data.nextBefore)>=Date.parse(before))break;before=data.nextBefore;
      }
      b.campaignPoints=[...points.values()].sort((a,b)=>a.time-b.time);b.campaignBackfill.status=complete?'complete':'partial';confirmed++;
    }catch{/* Preserve old observations and explicit unavailable status. */}
  }
  return {status:confirmed===Object.keys(state.benchmarks??{}).length?'ready':'partial',confirmed,requests};
}
