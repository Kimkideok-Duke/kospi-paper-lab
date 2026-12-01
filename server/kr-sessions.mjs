// NXT-compatible paper sessions. Quotes/depth remain KRX+NXT consolidated.
export function krPreSession(day){
  const pre=day?.integrated?.preMarket,start=Date.parse(pre?.startTime),end=Date.parse(pre?.singlePriceAuctionStartTime),regular=Date.parse(day?.integrated?.regularMarket?.startTime);
  return Number.isFinite(start)&&Number.isFinite(end)&&Number.isFinite(regular)&&end>start&&end<=regular&&new Date(start+9*3600000).toISOString().slice(0,10)===day.date&&new Date(end-1+9*3600000).toISOString().slice(0,10)===day.date?{kind:'NXT_PRE',start,end,riskStart:start,anchorStart:regular}:null;
}
export function krTradeWindow(day,now){
  const pre=krPreSession(day);
  if(pre&&now>=pre.start&&now<pre.end)return pre;
  const regular=day?.integrated?.regularMarket;
  const start=Date.parse(regular?.startTime),end=Date.parse(regular?.singlePriceAuctionStartTime??regular?.endTime);
  if(Number.isFinite(start)&&Number.isFinite(end)&&now>=start&&now<end)return {kind:'REGULAR',start,end,riskStart:pre?.start??start,anchorStart:start};
  const after=day?.integrated?.afterMarket;
  // A non-null NXT auction-end field is the calendar's explicit NXT availability evidence.
  const afterStart=Date.parse(after?.singlePriceAuctionEndTime),afterEnd=Date.parse(after?.endTime);
  if(Number.isFinite(afterStart)&&Number.isFinite(afterEnd)&&afterEnd>afterStart&&now>=afterStart&&now<afterEnd)
    return {kind:'NXT_AFTER',start:afterStart,end:afterEnd,riskStart:pre?.start??(Number.isFinite(start)?start:afterStart),anchorStart:start};
  return null;
}
export async function nxtEligibleSymbols(state,client,symbols,now){
  const cache=state.nxtEligibility??={};
  const unique=[...new Set(symbols)];
  const missing=unique.filter(s=>!cache[s]||now-cache[s].checkedAt>=60000||cache[s].checkedAt>now);
  for(let i=0;i<missing.length;i+=200){
    const batch=missing.slice(i,i+200),rows=await client.get('stocks',{symbols:batch.join(',')});
    if(!Array.isArray(rows))throw Error('NXT 종목 지원 상태를 확인하지 못했습니다.');
    const bySymbol=new Map(rows.map(r=>[r.symbol,r]));
    for(const symbol of batch){
      const r=bySymbol.get(symbol),detail=r?.koreanMarketDetail;
      cache[symbol]={checkedAt:now,eligible:r?.status==='ACTIVE'&&detail?.nxtSupported===true
        &&detail.nxtTradingSuspended===false&&detail.liquidationTrading===false};
    }
  }
  return unique.filter(s=>cache[s]?.eligible===true&&now-cache[s].checkedAt<60000);
}
