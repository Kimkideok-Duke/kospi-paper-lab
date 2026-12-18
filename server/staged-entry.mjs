export const STAGED_ENTRY_VERSION='staged-entry-initial-free-add30-v2';
const active=o=>['PENDING','PARTIAL_FILLED'].includes(o.status),MIN=60000;
export function enableStagedEntry(s,now){
 if(s.stagedEntryPolicy?.version===STAGED_ENTRY_VERSION)return false;
 s.stagedEntryPolicy={version:STAGED_ENTRY_VERSION,initialPct:null,additionPct:30,minDelayMs:10*MIN,confirmations:2,appliedAt:now};
 for(const o of s.paperOrders)if(o.side==='BUY'&&active(o)){if(o.stagedEntry?.phase==='ADD')o.stagedEntry.version=STAGED_ENTRY_VERSION;else{o.status='CANCELED';o.note='초기30% 상한 해제: 미체결 초기 매수 잔량 재검토';}}
 for(const p of s.positions){const last=s.trades.findLast(t=>t.symbol===p.symbol&&t.side==='BUY'),native=p.marketCountry==='US'||s.usReversal?last?.priceUsd:last?.price;
  p.stagedEntry??={version:STAGED_ENTRY_VERSION,stage:1,lastFillAt:now,lastFillPrice:Number.isFinite(native)&&native>0?native:p.entryUsd??p.entryPrice??p.entry,reviews:[],adopted:true};p.stagedEntry.version=STAGED_ENTRY_VERSION;}
 if(s.regimeAllocation){s.regimeAllocation.operatingVariant='초기 비중 상한 없음·목표/가용현금 내 진입·추가30%/확인2회·실제 호가·통합 일봉';for(const a of Object.values(s.regimeAllocation.stageApprovals??{}))if(a)a.version=STAGED_ENTRY_VERSION;}
 s.paperModel.version=s.paperModel.code+':'+(s.versions.length+1)+':'+STAGED_ENTRY_VERSION;
 s.versions.push({id:s.paperModel.version,time:now,tradeCount:s.trades.length,rules:'사용자 요청: 초기30% 상한 해제·전략 목표/가용현금 내 진입 · 추가 단계당 평가자산30% 이내(비용 포함) · 5분 추적2회/직전 체결 후10분 · 수익/추세 확인 후 증액 · 기존 보유/체결/매도 및 추가 주문 보존'});return true;
}
export function heldStageCandidates(s,quotes,{now,start,end,market}){
 if(!s.stagedEntryPolicy||now<start||now>=end-5*MIN)return [];
 return s.positions.filter(p=>p.quantity>0&&p.stagedEntry&&!s.paperOrders.some(o=>o.symbol===p.symbol&&active(o)&&(o.side==='BUY'||o.executionStyle!=='RESTING_TAKE_PROFIT'))&&!p.reversal?.exitReason&&!p.adaptive?.exitReason&&!p.inverse?.exitReason&&!p.directional?.exitReason)
  .sort((a,b)=>(s.adaptiveStrategy?.assets[a.symbol]?.indicators?.asOf??0)-(s.adaptiveStrategy?.assets[b.symbol]?.indicators?.asOf??0))
  .flatMap(p=>{const q=quotes.get(p.symbol);return q&&q.time>=start&&q.time<=now+3000&&now-q.time<=90000?[{symbol:p.symbol,name:p.name,type:p.type,q,score:0,isAddition:true,reversal:p.reversal,inverse:p.inverse,directional:p.directional,
    reason:'추적 검토 후 단계 추가매수',validPrice:price=>price>0&&Math.abs(price/q.price-1)<=.008}]:[];});
}
function profitable(p,q,market,fx){const entry=market==='US'?p.entryUsd:p.entryPrice??p.entry;return q.price>entry&&q.price*(market==='US'?fx:1)*p.quantity>p.costKrw;}
function strongPlan(plan,q,now){const m=plan?.indicators;return !!(plan?.canBuy&&m&&m.barTime<=now&&now-m.barTime<=120000&&q.price>=m.vwap&&m.close>=m.vwap&&m.ema9>m.ema21&&m.macd.histogram>0&&m.rvol>=1&&m.obvPressure>=0&&m.rsi14>=40&&m.rsi14<=70&&plan.targetPct>plan.costPct*2);}
export function reviewStageCandidates(s,candidates,{now,market,quotes,fx=1,minuteReview=false}){
 if(!s.stagedEntryPolicy)return candidates;
 return candidates.filter(c=>{
  if(!c.isAddition)return true;const p=s.positions.find(p=>p.symbol===c.symbol),q=quotes.get(c.symbol),plan=c.indicatorEntry,m=plan?.indicators,r=p?.stagedEntry;
  if(!p||!r)return false;
  const bar=Math.floor(now/MIN)*MIN;
  if(minuteReview&&r.reviews?.at(-1)?.reviewBar===bar)return false;
  const qualified=!!((!minuteReview||m?.barTime===bar)&&q&&Number.isFinite(q.price)&&Number.isFinite(q.time)&&q.time<=now+3000&&now-q.time<=90000&&strongPlan(plan,q,now)&&profitable(p,q,market,fx)&&q.price>r.lastFillPrice);
  r.reviews??=[];const sample={time:now,...(minuteReview?{reviewBar:bar}:{}),barTime:m?.barTime??null,qualified,price:q?.price??null};
  if(minuteReview||!r.reviews.length||Math.floor(r.reviews.at(-1).time/(5*MIN))!==Math.floor(now/(5*MIN)))r.reviews.push(sample);
  r.reviews=r.reviews.slice(-3);const previous=r.reviews.at(-2),last=r.reviews.at(-1);
  const approved=qualified&&now-r.lastFillAt>=s.stagedEntryPolicy.minDelayMs&&previous?.qualified&&previous.time>=r.lastFillAt&&last.barTime>previous.barTime&&
   (minuteReview?previous.reviewBar===bar-MIN&&previous.barTime===bar-MIN:last.time-previous.time>=4*MIN&&last.time-previous.time<=12*MIN);
  s.stagedEntryReviews??=[];s.stagedEntryReviews.push({symbol:p.symbol,time:now,qualified,approved:!!approved,stage:r.stage+1,note:!qualified?'수익·추세·거래량 확인 대기':!approved?'10분 경과·새 완료봉 2회 확인 대기':'단계 추가매수 승인'});s.stagedEntryReviews=s.stagedEntryReviews.slice(-100);
  if(!approved)return false;
  c.stagedEntry={version:STAGED_ENTRY_VERSION,phase:'ADD',stage:r.stage+1,...(minuteReview?{reviewBar:bar}:{}),approvedAt:now,baseFillAt:r.lastFillAt,basePrice:r.lastFillPrice,evidence:[previous,last]};c.momentum=0;c.score=0;return true;
 });
}
export function stageBuyAllowed(s,order,p,q,{now,market,fx=1,plan}){
 if(!s.stagedEntryPolicy||!order.isAddition&&order.stagedEntry?.phase!=='ADD')return true;
 const a=order.stagedEntry,r=p?.stagedEntry;if(!p||!r||!q||!a||a.phase!=='ADD'||a.version!==STAGED_ENTRY_VERSION||now-a.approvedAt>6*MIN||a.approvedAt>now)return false;
 if(a.reviewBar!=null&&(a.reviewBar!==Math.floor(now/MIN)*MIN||plan?.indicators?.barTime!==a.reviewBar))return false;
 const partial=r.orderId===order.id&&r.stage===a.stage;
 return !!((partial||a.stage===r.stage+1&&a.baseFillAt===r.lastFillAt)&&q.price>a.basePrice&&profitable(p,q,market,fx)&&strongPlan(plan,q,now)&&!p.reversal?.exitReason&&!p.adaptive?.exitReason&&!p.inverse?.exitReason&&!p.directional?.exitReason&&!p.intraday?.exitReason&&!p.intradayLeverage?.exitReason);
}
export function recordStageFill(s,p,o,amount,price,now){
 if(!s.stagedEntryPolicy||!o.stagedEntry)return;
 o.stagedEntry.spentKrw=(o.stagedEntry.spentKrw??0)+amount;
 p.stagedEntry={version:STAGED_ENTRY_VERSION,stage:o.stagedEntry.stage,orderId:o.id,lastFillAt:now,lastFillPrice:price,reviews:[]};
}
