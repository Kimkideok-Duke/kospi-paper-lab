import{inverseFrame}from'./bearish-inverse.mjs';
import{marketDate}from'./strategy-policy.mjs';
import{leverageBuyAllowed}from'./leverage-intraday.mjs';
export const ROTATION_VERSION='relative-strength-rotation-v1';
const MIN=60000,active=o=>['PENDING','PARTIAL_FILLED'].includes(o.status);
export function enableRotation(s,now){
 if(s.rotationPolicy)return false;
 s.rotationPolicy={version:ROTATION_VERSION,enabled:true,appliedAt:now};
 s.versions.push({id:ROTATION_VERSION+':'+now,time:now,tradeCount:s.trades.length,rules:'사용자 요청: 기존 매도 조건과 별도로 상대강도/반등 확인2회와 비용 여유를 둔 현금 확보 교체 매도 · 대금 확보 후 새 조건 재확인'});return true;
}
export function rotationExitReason(s,p,now){const i=s.rotation?.intent;
 return i?.from===p.symbol&&now<i.expiresAt?i.reason:null;
}
export function rotationBuyAllowed(s,c,now){const i=s.rotation?.intent;return !i||now>=i.expiresAt||i.to!==c.symbol||c.rotationApproved===true;}
export async function collectRotation(s,client,{market,now,start,end,quotes,candidates}){
 if(!s.rotationPolicy?.enabled||now<start+35*MIN||now>=end-10*MIN)return;
 const r=s.rotation??={samples:[],history:[]},currency=market==='US'?'USD':'KRW';
 if(r.intent&&now<r.intent.expiresAt){
  const target=candidates.find(c=>c.symbol===r.intent.to);
  // The sale never borrows buying power. The ordinary engine spends settled cash only.
  if(!s.positions.some(p=>p.symbol===r.intent.from)&&target&&leverageBuyAllowed(s,target,market,now)){
   const q=quotes.get(target.symbol);
   if(!q||q.time<start||now-q.time>90000||q.time>now+3000)return;
   try{const frame=inverseFrame(await client.get('candles',{symbol:target.symbol,interval:'1m',count:61,adjusted:false},true),currency,now,start);
    if(frame&&frame.momentum>=.3&&q.price>frame.vwap){target.score=2000;target.rotation={...r.intent};target.rotationApproved=true;target.momentum=frame.momentum;}
   }catch{/* Re-check is required after cash actually settles. */}
  }
  return;
 }
 if(r.intent){r.history.push({...r.intent,status:s.positions.some(p=>p.symbol===r.intent.from)?'EXPIRED_REMAINDER':'SALE_COMPLETED_TARGET_RECHECK'});r.history=r.history.slice(-100);delete r.intent;}
 if(r.lastRotationAt&&now-r.lastRotationAt<20*MIN)return;
 if((client.requests??0)>37)return;
 const fresh=q=>q&&q.price>0&&Number.isFinite(q.time)&&q.time>=start&&q.time<=now+3000&&now-q.time<=90000;
 const next=candidates.find(c=>!c.directional&&!c.inverse&&!s.positions.some(p=>p.symbol===c.symbol)&&!s.paperOrders.some(o=>o.symbol===c.symbol&&active(o))&&leverageBuyAllowed(s,c,market,now)&&fresh(quotes.get(c.symbol))&&c.validPrice(quotes.get(c.symbol).price));
 if(!next)return;
 const cashNeeded=quotes.get(next.symbol).price*(market==='US'?s.fx?.rate??0:1)*(1+(s.paperModel.config.commissionBps+s.paperModel.config.fxSpreadBps+s.paperModel.config.limitBps)/10000);
 if(s.cash>=cashNeeded&&s.positions.length<20)return;
 const held=s.positions.filter(p=>!p.directional&&!p.inverse&&fresh(quotes.get(p.symbol))&&!s.paperOrders.some(o=>o.symbol===p.symbol&&active(o)))
  .sort((a,b)=>quotes.get(a.symbol).price/(market==='US'?a.entryUsd:a.entryPrice??a.entry)-quotes.get(b.symbol).price/(market==='US'?b.entryUsd:b.entryPrice??b.entry))[0];
 if(!held)return;
 try{
  const series=await client.get('candles',{symbol:next.symbol,interval:'1m',count:61,adjusted:false},true);
  const oldSeries=await client.get('candles',{symbol:held.symbol,interval:'1m',count:61,adjusted:false},true);
  const a=inverseFrame(series,currency,now,start),b=inverseFrame(oldSeries,currency,now,start);
  if(!a||!b)return;
  const book=await client.get('orderbook',{symbol:held.symbol}),time=Date.parse(book?.timestamp);
  const ask=Math.min(...(book?.asks??[]).filter(l=>Number(l.volume)>0).map(l=>Number(l.price))),bid=Math.max(...(book?.bids??[]).filter(l=>Number(l.volume)>0).map(l=>Number(l.price)));
  if(book?.currency!==currency||!Number.isFinite(time)||time<start||now-time>30000||time>now+3000||!(ask>=bid&&bid>0)||!Number.isFinite(ask)||(ask/bid-1)*100>.2)return;
  const cfg=s.paperModel.config,tax=market==='US'||held.type==='ETF'?0:cfg.taxBps;
  const costPct=(2*cfg.commissionBps+2*cfg.fxSpreadBps+tax)/100+.4;
  const gap=a.momentum-b.momentum,qualified=a.momentum>=.3&&quotes.get(next.symbol).price>a.vwap&&(b.momentum<=0||quotes.get(held.symbol).price<b.vwap)&&gap>=Math.max(.5,costPct+.3);
  const sample={time:now,date:marketDate(now,market),from:held.symbol,to:next.symbol,qualified,gap,costPct,newMomentum:a.momentum,oldMomentum:b.momentum,barTime:a.time};
  if(!r.samples.length||Math.floor(r.samples.at(-1).time/(5*MIN))!==Math.floor(now/(5*MIN)))r.samples.push(sample);
  r.samples=r.samples.slice(-3);r.checkedAt=now;r.evidence=sample;
  const prev=r.samples.at(-2),last=r.samples.at(-1);
  if(!qualified||!prev?.qualified||prev.from!==sample.from||prev.to!==sample.to||prev.date!==sample.date||last.time-prev.time<4*MIN||last.time-prev.time>12*MIN||last.barTime<=prev.barTime)return;
  r.intent={version:ROTATION_VERSION,from:held.symbol,to:next.symbol,createdAt:now,expiresAt:Math.min(now+10*MIN,end-5*MIN),reason:'종목 교체: 상대강도·반등 확인 2회 · '+held.symbol+' 매도로 '+next.symbol+' 진입 현금 확보',evidence:sample};
  r.lastRotationAt=now;
 }catch{/* No quote/volume evidence means no discretionary liquidation. */}
}
