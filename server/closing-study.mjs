import { normalizeCandle } from './chart-candles.mjs';

// Observations only: never imports an execution engine or creates an order.
export const CLOSING_STUDY_POLICY = Object.freeze({version:'closing-observation-v1',maxCandidates:5,windowMinutes:10,
  momentumPct:.5,nearHighPct:1,amountRatio:1.5,minimumAmount:200000000});
const MIN=60000;
const pct=(a,b)=>(a/b-1)*100;
function study(state){return state.closingStudy??={version:CLOSING_STUDY_POLICY.version,policy:{...CLOSING_STUDY_POLICY},days:[]};}
export function closingSignal(series,now,start,price){
  const unique=new Map();
  for(const raw of series?.candles??[]){const c=normalizeCandle(raw,'KRW');if(c&&c.time>start&&c.time<=Math.floor(now/MIN)*MIN)unique.set(c.time,c);}
  const bars=[...unique.values()].sort((a,b)=>a.time-b.time).slice(-45);
  if(bars.length<45||now-bars.at(-1).time>90000||bars.some((b,i)=>i&&b.time-bars[i-1].time!==MIN))return null;
  const recent=bars.slice(-15),prior=bars.slice(-30,-15);
  const amount=xs=>xs.reduce((n,b)=>n+b.close*b.volume,0);
  const lastAmount=amount(recent),priorAmount=amount(prior),ratio=priorAmount>0?lastAmount/priorAmount:0;
  const momentum=pct(price,bars.at(-31).close),distance=pct(Math.max(...bars.map(b=>b.high)),price);
  const valid=momentum>=CLOSING_STUDY_POLICY.momentumPct&&distance<=CLOSING_STUDY_POLICY.nearHighPct
    &&ratio>=CLOSING_STUDY_POLICY.amountRatio&&lastAmount>=CLOSING_STUDY_POLICY.minimumAmount&&recent.at(-1).close>=recent[0].open;
  return {eligible:valid,momentumPct:momentum,distanceToHighPct:distance,amountRatio:ratio,last15Amount:lastAmount,prior15Amount:priorAmount,
    score:momentum+Math.log2(Math.max(1,ratio)),lastBarAt:bars.at(-1).time};
}
export async function collectClosingCandidates(state,client,{date,start,end,nextDay,quotes,rankings,universe,now}){
  if(now<end-CLOSING_STUDY_POLICY.windowMinutes*MIN||now>=end-2*MIN)return;
  const s=study(state);
  if(s.days.some(d=>d.date===date))return;
  const next=nextDay?.integrated?.regularMarket;
  const nextStart=Date.parse(next?.startTime),nextEnd=Date.parse(next?.singlePriceAuctionStartTime??next?.endTime);
  if(!(nextDay?.date>date&&Number.isFinite(nextStart)&&nextEnd>nextStart))return;
  const stocks=new Map(universe.filter(u=>u.type==='주식').map(u=>[u.symbol,u]));
  const rankedAt=Date.parse(rankings?.rankedAt);
  const day={date,capturedAt:now,version:s.version,status:'complete',checked:0,candidates:[],errors:0,
    nextDate:nextDay.date,nextStart,nextEnd,entryWindowEnd:end,policy:{...s.policy}};
  // Fixed top-five liquid stocks, independent of account cash, holdings or trade signals.
  const pool=Number.isFinite(rankedAt)&&now-rankedAt<=90000&&rankedAt<=now+3000
    ?(rankings.rankings??[]).filter(r=>stocks.has(r.symbol)).slice(0,5):[];
  if(!pool.length){day.status='unavailable';day.errors++;}
  for(const row of pool){
    const q=quotes.get(row.symbol);
    if(!q||!(q.price>0)||q.time<start||now-q.time>90000||q.time>now){day.errors++;continue;}
    try{
      const series=await client.get('candles',{symbol:row.symbol,interval:'1m',count:61,adjusted:false});
      const signal=closingSignal(series,now,start,q.price);day.checked++;
      if(!signal){day.errors++;continue;}
      if(!signal.eligible)continue;
      const c=state.paperModel?.config??{};
      day.candidates.push({symbol:row.symbol,name:stocks.get(row.symbol).name,type:'주식',referencePrice:q.price,referenceAt:q.time,
        signal,commissionBps:c.commissionBps??1.5,taxBps:c.taxBps??20,outcomes:{}});
    }catch{day.errors++;}
  }
  if(day.errors)day.status=day.checked?'partial':'unavailable';
  day.candidates.sort((a,b)=>b.signal.score-a.signal.score);
  s.days.push(day);s.lastCheck=now;
}
const targets=day=>({early:day.nextStart+5*MIN,halfHour:day.nextStart+30*MIN,late:day.nextEnd-5*MIN});
export function closingStudySymbols(state,now){
  const symbols=new Set();
  for(const day of state.closingStudy?.days??[])for(const c of day.candidates)
    if(Object.entries(targets(day)).some(([key,t])=>!c.outcomes[key]&&now>=t&&now<=t+90000))symbols.add(c.symbol);
  return [...symbols];
}
export function observeClosingStudy(state,quotes,now){
  for(const day of state.closingStudy?.days??[])for(const c of day.candidates)for(const[key,target]of Object.entries(targets(day))){
    if(c.outcomes[key]||now<target)continue;
    const q=quotes.get(c.symbol);
    if(q&&q.price>0&&q.time>=target&&q.time<=target+90000&&q.time<=now&&now-q.time<=90000){
      const gross=pct(q.price,c.referencePrice);
      const net=(q.price/c.referencePrice*(1-(c.commissionBps+c.taxBps)/10000)/(1+c.commissionBps/10000)-1)*100;
      c.outcomes[key]={status:'observed',price:q.price,time:q.time,observedAt:now,grossPct:gross,costAdjustedPct:net};
    }else if(now>target+90000)c.outcomes[key]={status:'missed',reason:'해당 시간에 유효 시세를 관측하지 못함'};
  }
}
export function closingStudyView(state){
  const s=state.closingStudy;
  const days=s?.days??[],observed=days.flatMap(d=>d.candidates.flatMap(c=>c.outcomes.early?.status==='observed'?[c.outcomes.early]:[]));
  return {version:s?.version??CLOSING_STUDY_POLICY.version,policy:s?.policy??CLOSING_STUDY_POLICY,days:[...days].reverse(),lastCheck:s?.lastCheck??null,
    summary:{days:days.length,candidates:days.reduce((n,d)=>n+d.candidates.length,0),observed:observed.length,
      meanPct:observed.length?observed.reduce((n,o)=>n+o.costAdjustedPct,0)/observed.length:null,
      positivePct:observed.length?observed.filter(o=>o.costAdjustedPct>0).length/observed.length*100:null}};
}
