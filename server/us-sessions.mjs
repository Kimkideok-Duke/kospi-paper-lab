const eastern=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
const localDate=t=>{const p=Object.fromEntries(eastern.formatToParts(t).map(p=>[p.type,p.value]));return `${p.year}-${p.month}-${p.day}`;};
export function usTradeSessions(day){
  const start=Date.parse(day?.regularMarket?.startTime),end=Date.parse(day?.regularMarket?.endTime);
  if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start||localDate(start)!==day.date||localDate(end-1)!==day.date)return [];
  const preStart=Date.parse(day.preMarket?.startTime),preEnd=Date.parse(day.preMarket?.endTime);
  const validPre=Number.isFinite(preStart)&&Number.isFinite(preEnd)&&preEnd>preStart&&preEnd<=start&&localDate(preStart)===day.date&&localDate(preEnd-1)===day.date;
  const riskStart=validPre?preStart:start,windows=validPre?[{kind:'US_PRE',start:preStart,end:preEnd,riskStart,anchorStart:start}]:[];
  windows.push({kind:'REGULAR',start,end,riskStart,anchorStart:start});
  const afterStart=Date.parse(day.afterMarket?.startTime),afterEnd=Date.parse(day.afterMarket?.endTime);
  if(Number.isFinite(afterStart)&&Number.isFinite(afterEnd)&&afterStart>=end&&afterEnd>afterStart&&localDate(afterStart)===day.date&&localDate(afterEnd-1)===day.date)
    windows.push({kind:'US_AFTER',start:afterStart,end:afterEnd,riskStart,anchorStart:start});
  return windows;
}
export const usTradeWindow=(day,now)=>usTradeSessions(day).find(w=>now>=w.start&&now<w.end)??null;
// No per-stock after-hours permission is exposed by StockInfo. ACTIVE USD listings
// plus fresh quotes/depth within the selected pre/after session are required.
export async function usExtendedEligibleSymbols(state,client,symbols,now){
  const cache=state.usAfterEligibility??={},unique=[...new Set(symbols)],missing=unique.filter(s=>!cache[s]||now-cache[s].checkedAt>=60000||cache[s].checkedAt>now);
  for(let i=0;i<missing.length;i+=200){const batch=missing.slice(i,i+200),rows=await client.get('stocks',{symbols:batch.join(',')});if(!Array.isArray(rows))throw Error('미국 시간외 종목 상태 확인 실패');
    const bySymbol=new Map(rows.map(r=>[r.symbol,r]));for(const symbol of batch){const r=bySymbol.get(symbol);cache[symbol]={checkedAt:now,eligible:r?.status==='ACTIVE'&&r.currency==='USD'&&['NASDAQ','NYSE','AMEX'].includes(r.market)};}}
  return unique.filter(s=>cache[s]?.eligible===true&&now-cache[s].checkedAt<60000);
}
export const usAfterEligibleSymbols=usExtendedEligibleSymbols;
