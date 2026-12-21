// The two paper ledgers share a lease. Each stores only its own USD flow,
// so a domestic cash conversion never has to rewrite the US record.
export const usdMark=(usd,fx)=>Math.round(usd*(fx?.rate??0));
export const freshRate=(fx,now)=>Number.isFinite(fx?.rate)&&fx.rate>0&&fx.rate<=1e6&&fx.from<=now+3000&&fx.until>now;
export function markScalpRate(l,fx,now){
 if(l&&freshRate(fx,now))l.usdFx={...fx,checked:now};
}
export async function refreshScalpRate(l,client,now){
 if(!l||!(l.peerUsd>0)||now-(l.fxAttempt??0)<30000)return;
 l.fxAttempt=now;
 try{
  const r=await client.get('exchange-rate',{baseCurrency:'USD',quoteCurrency:'KRW'});
  if(r?.baseCurrency==='USD'&&r.quoteCurrency==='KRW')
   markScalpRate(l,{rate:Number(r.midRate),from:Date.parse(r.validFrom),until:Date.parse(r.validUntil)},Date.now());
 }catch(e){if(e.status===401)throw e;} // Unavailable rates leave KRW-only trading intact.
}
export function walletFor(l,market,fx,now){
 if(market==='US')markScalpRate(l,fx,now);
 const usd=(l.usdFlow??0)+(l.peerUsd??0);
 if(!Number.isFinite(usd)||usd< -1e-7)throw Error('단타 달러 잔고 불일치');
 const rate=freshRate(l.usdFx,now)?l.usdFx.rate:0;
 return {market,rate,usd:Math.max(0,usd),marked:Math.round(Math.max(0,usd)*rate),
  bps:(market==='US'?l.usdBps:l.peerBps)??10};
}
// Quoting a fill is side-effect free. Only commit after final quantity checks.
export function walletCosts(s,costs,side){
 const w=s.wallet;
 if(!w)return costs;
 const buy=side==='BUY',base=costs.settlement-(buy?1:-1)*costs.fxSpread;
 let converted=0,delta=0;
 if(w.market==='US'){
  if(!w.rate)throw Error('단타 달러 환율 만료');
  converted=buy?Math.max(0,base-w.marked):0;
  delta=buy?-Math.min(base,w.marked):base;
 }else if(buy){
  const shortage=Math.max(0,base-(s.cash-w.marked));
  converted=Math.ceil(shortage*10000/(10000-w.bps));
  delta=-converted;
 }
 const fxSpread=Math.ceil(converted*w.bps/10000);
 return {...costs,fxSpread,settlement:base+(buy?fxSpread:0),delta,converted};
}
export function settleWallet(s,c){
 const w=s.wallet;
 if(!w)return;
 const before=w.usd;
 if(c.delta){
  if(!w.rate||w.marked+c.delta<0)throw Error('단타 달러 정산 불일치');
  w.marked+=c.delta;
  w.usd=w.marked?before+c.delta/w.rate:0;
  if(w.usd<0||Math.round(w.usd*w.rate)!==w.marked)throw Error('단타 달러 평가 불일치');
 }
 return {rate:w.rate,change:w.usd-before,balance:w.usd,convertedKrw:c.converted,
  direction:!c.converted?null:w.market==='US'?'KRW_USD':'USD_KRW'};
}

// Round-trip estimates include only the conversion needed to fund the buy.
// Returning USD to KRW is a later domestic funding event.
export function conversionBps(state,amount){
 const w=state.wallet;
 if(!w||!(amount>0))return 0;
 const local=w.market==='US'?w.marked:state.cash-w.marked;
 return Math.max(0,1-local/amount)*w.bps;
}
