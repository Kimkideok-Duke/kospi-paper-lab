const eastern=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
const localDate=t=>{const p=Object.fromEntries(eastern.formatToParts(t).map(p=>[p.type,p.value]));return `${p.year}-${p.month}-${p.day}`;};
export function usTradeSessions(day){
  const start=Date.parse(day?.regularMarket?.startTime),end=Date.parse(day?.regularMarket?.endTime);
  if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start||localDate(start)!==day.date||localDate(end-1)!==day.date)return [];
  const windows=[{kind:'REGULAR',start,end,riskStart:start}];
  const afterStart=Date.parse(day.afterMarket?.startTime),afterEnd=Date.parse(day.afterMarket?.endTime);
  if(Number.isFinite(afterStart)&&Number.isFinite(afterEnd)&&afterStart>=end&&afterEnd>afterStart&&localDate(afterStart)===day.date&&localDate(afterEnd-1)===day.date)
    windows.push({kind:'US_AFTER',start:afterStart,end:afterEnd,riskStart:start});
  return windows;
}
export const usTradeWindow=(day,now)=>usTradeSessions(day).find(w=>now>=w.start&&now<w.end)??null;
// No per-stock after-hours permission is exposed by StockInfo. ACTIVE USD listings
// plus fresh after-session quotes/depth are required; this is paper simulation only.
export async function usAfterEligibleSymbols(state,client,symbols,now){
  const cache=state.usAfterEligibility??={},unique=[...new Set(symbols)],missing=unique.filter(s=>!cache[s]||now-cache[s].checkedAt>=60000||cache[s].checkedAt>now);
  for(let i=0;i<missing.length;i+=200){const batch=missing.slice(i,i+200),rows=await client.get('stocks',{symbols:batch.join(',')});if(!Array.isArray(rows))throw Error('미국 애프터 종목 상태 확인 실패');
    const bySymbol=new Map(rows.map(r=>[r.symbol,r]));for(const symbol of batch){const r=bySymbol.get(symbol);cache[symbol]={checkedAt:now,eligible:r?.status==='ACTIVE'&&r.currency==='USD'&&['NASDAQ','NYSE','AMEX'].includes(r.market)};}}
  return unique.filter(s=>cache[s]?.eligible===true&&now-cache[s].checkedAt<60000);
}
