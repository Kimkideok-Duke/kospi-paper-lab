import {marketDateAt} from '../web/trading-time.mjs';
export function tradingSessions(state,market){
  const sessions=new Map();
  for(const [date,s] of Object.entries(state.reviewSessions??{}))if(Number.isFinite(s.start)&&Number.isFinite(s.end)&&s.end>s.start)sessions.set(date,{date,start:s.start,end:s.end});
  for(const day of Object.values(state.calendar?.result??{})){
    if(!day?.date)continue;const regular=market==='US'?day.regularMarket:day.integrated?.regularMarket,start=Date.parse(regular?.startTime),end=Date.parse(regular?.endTime);
    if(Number.isFinite(start)&&Number.isFinite(end)&&end>start)sessions.set(day.date,{date:day.date,start,end});
    else if(market==='US'?Object.hasOwn(day,'regularMarket'):day.integrated===null||Object.hasOwn(day.integrated??{},'regularMarket'))sessions.delete(day.date);
  }
  return [...sessions.values()].sort((a,b)=>a.start-b.start);
}
export function tradingDays(state,market){
  const dates=new Set(),closed=new Set(),date=t=>marketDateAt(t,market);
  for(const [day,s] of Object.entries(state.reviewSessions??{}))if(Number.isFinite(s.start)&&Number.isFinite(s.end)&&s.end>s.start)dates.add(day);
  for(const day of Object.values(state.calendar?.result??{})){
    if(!day?.date)continue;const regular=market==='US'?day.regularMarket:day.integrated?.regularMarket;
    if(Number.isFinite(Date.parse(regular?.startTime))&&Date.parse(regular.endTime)>Date.parse(regular.startTime))dates.add(day.date);
    else if(market==='US'?Object.hasOwn(day,'regularMarket'):day.integrated===null||Object.hasOwn(day.integrated??{},'regularMarket'))closed.add(day.date);
  }
  // Actual fills and fresh benchmark observations are also evidence of an open day.
  for(const row of [...(state.trades??[]),...Object.values(state.benchmarks??{}).flatMap(b=>b.points??[])])if(Number.isFinite(row.time))dates.add(date(row.time));
  return [...dates].filter(d=>!closed.has(d)).sort();
}
