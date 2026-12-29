import {boxProfitSignal,inverseProfitSignal} from './box-profit.mjs';

import {gapView} from './gap-trial.mjs';
import {walletFor,usdMark} from './scalp-wallet.mjs';
import {BOX,fallingMarket,inverseImpulse,risingBoxLow,confirmLeverBreakout,boxSignal,boxPair,boxWindow,OPENING,openingPairs,openingDirection,openingMetrics,openingOrder} from './scalp-direction.mjs';
import {allocationMarket} from './regime-allocation.mjs';
import {activeOrder,executePaper} from './paper-model.mjs';
import {technicalIndicators} from './technical-indicators.mjs';
import {scalpEntry} from './scalp-entry.mjs';
import {liquidityDecision} from './liquidity-policy.mjs';
import {tradeQuoteFresh} from './quote-valuation.mjs';
import {tacticalCash,syncTacticalEntryPolicy,prepareTacticalScan,rowsOf,tacticalSetup,isTactical,tacticalEnabled} from './tactical-intraday.mjs';
import {MODEL,RUNNER} from './momentum-entry.mjs';

async function reviewBoxProfit(l,client,{market,start,end,now}){
 const p=l.positions[0],t=p?.tacticalIntraday,bar=Math.floor(now/60000)*60000;
 const inverse=p?.symbol==='114800'&&t?.primaryInverse&&t.factor===-1;
 if(market!=='KR'||t?.kind!==BOX||t.inverseTrial||(!inverse&&(p.symbol!=='122630'||boxPair[p.symbol]!==t.factor))||
    !(t.barTime>=start&&bar>=t.barTime+(inverse?2:4)*60000&&now<t.exitAt&&now<end-300000)||
    t.stopTriggered||t.profitStage===2||t.profitChecked===bar||now-bar<5000||l.paperOrders.some(activeOrder))return;
 t.profitChecked=bar;
 delete t.profitSignal;
 try{
  const read=async(symbol,count)=>rowsOf(await client.get('candles',{symbol,interval:'1m',count,adjusted:false}),start,bar);
  const rows=await read(p.symbol,200);
  if(inverse&&!(rows.at(-1)?.close>t.reference*1.0013))return;
  let index=await read('069500',inverse?200:61);
  if(inverse&&index.length&&index[0].time>start+60000&&index.at(-1).time===bar){
   const before=new Date(index[0].time).toISOString();
   const prior=await client.get('candles',{symbol:'069500',interval:'1m',count:200,before,adjusted:false});
   index=[...rowsOf(prior,start,index[0].time-60000,'KRW'),...index];
  }
  const evaluate=inverse?inverseProfitSignal:boxProfitSignal;
  const signal=evaluate({rows,index,start,bar,entryBar:t.barTime,price:t.reference,factor:t.factor,
   stage:t.profitStage,filledBar:t.profitFilledBar});
  if(signal&&Date.now()<bar+60000)t.profitSignal=signal;
 }catch(e){
  if(e.status===401)throw e;
  // Missing candles disable this minute's discretionary exit only.
  t.profitReadFailedAt=bar;
 }
}

const principal=10_000_000;
export function activatePair(s,now){
 if(s.scalpLedger)return;
 if(!tacticalEnabled(s)||!s.paperModel?.enabled)throw Error('모의 단타 계좌 필요');
 const a=s.tacticalIntraday;
 s.scalpLedger={started:now,delta:0,positions:[],paperOrders:[],nextPaperOrder:0,trades:[],
  liquidityUsage:{},costs:{commission:0,transactionTax:0,fxSpread:0,slippage:0},
  tacticalIntraday:{...structuredClone(a),appliedAt:now,signals:{},market:null,usedSignals:{},decisions:[],status:'첫 정기 분석 대기',availableCash:principal,checkedAt:null}};
 a.model=MODEL;a.signals={};a.market=null;a.status='모멘텀 모델 · 새 시장 확인 대기';a.decisions=[];
 for(const o of s.paperOrders)if(activeOrder(o)&&isTactical(o)&&o.side==='BUY'){o.status='CANCELED';o.note='모델 변경 후 재평가';}
 s.versions.push({time:now,id:MODEL,tradeCount:s.trades.length,rules:'주식 모멘텀·눌림 / 강세 순수익 1% 이상 추적 · 기존 초단타는 한미 통합 별도 원장'});
}

// Both markets are serialized under the same campaign lease. Persist only each
// market's net cash flow, never a second copy of the starting principal.
export function syncPeer(s,other,now=Date.now()){
 const l=s.scalpLedger,p=other?.scalpLedger;
 if(!l)return;
 if(p?.started!==l.started||!Number.isSafeInteger(p.delta))throw Error('통합 단타 상대 원장 확인 필요');
 l.peer=p.delta;l.peerUsd=p.usdFlow??0;l.peerBps=p.usdBps??10;
 l.peerValue=p.positions.reduce((n,x)=>n+value(x),0);
 l.peerStocks=p.positions.filter(x=>x.type==='주식').reduce((n,x)=>n+value(x),0);
 l.peerBusy=p.paperOrders.some(o=>activeOrder(o)&&o.side==='BUY'&&o.expiresAt>now);
}
const value=p=>p.valueKrw??Math.floor(p.price*p.quantity);
export function scalpSymbols(s,scan=false){
 const l=s.scalpLedger;
 if(!l)return [];
 return [...new Set([...l.positions,...l.paperOrders.filter(activeOrder),...(scan&&l.strategy!==BOX?Object.values(l.tacticalIntraday.signals):[])].map(p=>p.symbol))];
}
export function executeScalp(s,ctx){
 const l=s.scalpLedger;
 if(!l||ctx.sessionKind!=='REGULAR')return;
 if(!Number.isSafeInteger(l.peer))throw Error('단타 통합 현금 조회 필요');
 const cash=principal+l.peer+l.delta;
 if(!Number.isSafeInteger(cash)||cash<0)throw Error('통합 단타 현금 불일치');
 const market=ctx.market,a=s.regimeAllocation,t=l.tacticalIntraday;
 if(market==='US')l.usdBps=s.paperModel.config.fxSpreadBps;
 const wallet=walletFor(l,market,ctx.fx,ctx.now);
 const boxEnabled=l.strategy===BOX;
 if(boxEnabled)l.paperOrders=l.paperOrders.filter(o=>o.side!=='BUY');
 const state={...l,boxEnabled,cash:cash+wallet.marked,wallet,minuteScalp:true,calendar:s.calendar,paperModel:s.paperModel,fx:ctx.fx,
  liquidityPolicy:s.liquidityPolicy,liquiditySnapshot:s.liquiditySnapshot,adaptiveStrategy:s.adaptiveStrategy,
  eventWatch:s.eventWatch,stagedEntryPolicy:s.stagedEntryPolicy,leverageInfo:s.leverageInfo,
  regimeAllocation:{enabled:true,version:a.version,market,signal:{ready:true},signalDate:s.calendar.result.today.date,weights:{},assets:{}}};
 if(t.minuteMetric&&t.signals[t.minuteMetric.symbol]?.kind==='MINUTE_TREND')
  state.runnerMetrics={[t.minuteMetric.symbol]:t.minuteMetric.metrics};
 if(ctx.openingETF&&boxEnabled===(ctx.openingETF.kind===BOX)&&(!boxEnabled||!l.positions.length)&&!l.peerBusy&&tacticalEnabled(state)&&l.positions.every(p=>p.tacticalIntraday?.kind===OPENING&&p.symbol!==ctx.openingETF.symbol)&&!l.paperOrders.some(activeOrder)){
  syncTacticalEntryPolicy(state,ctx.now);
  state.openingETF=ctx.openingETF;
  state.runnerMetrics={[ctx.openingETF.symbol]:ctx.openingETF.metrics};
  openingOrder(state,ctx,t.version,tacticalCash(state,ctx.quotes,ctx.now));
 }
 const fills=executePaper(state,{...ctx,monitor:boxEnabled||ctx.monitor||l.peerBusy});
 if(!Number.isSafeInteger(state.cash)||state.cash<0||fills.some(f=>!isTactical(f)))throw Error('단타 모의 체결 검증 실패');
 for(const f of fills){f.total+=l.peerValue+(wallet.rate?0:usdMark(wallet.usd,l.usdFx));f.totalPnl=f.total-principal;}
 if(state.cash<wallet.marked)throw Error('단타 원화 정산 불일치');
 // A discretionary slice gets one book only. Never let an unfilled slice block a stop.
 for(const o of state.paperOrders.filter(o=>o.boxProfitStep)){
  if(activeOrder(o))o.status='CANCELED';
  const t=state.positions.find(p=>p.symbol===o.symbol)?.tacticalIntraday;
  if(t&&o.filledQuantity>0){t.profitStage=o.boxProfitStep;if(t.primaryInverse)t.profitFilledBar=Math.floor(ctx.now/60000)*60000;delete t.profitSignal;}
 }
 l.delta+=state.cash-wallet.marked-cash;
 l.usdFlow=wallet.usd-(l.peerUsd??0);
 l.positions=state.positions;l.nextPaperOrder=state.nextPaperOrder;
 l.paperOrders=state.paperOrders.filter(o=>activeOrder(o)&&!(o.side==='BUY'&&(boxEnabled||o.tacticalIntraday?.kind===OPENING)));l.updatedAt=ctx.now;
 l.status=t.status;
}
// Compare identical first fills. Group partial fills by signal, not by sell order.
export function boxRounds(trades,since){
 const groups=new Map();
 for(const f of trades){
  const t=f.tacticalIntraday;
  if(t?.kind!==BOX||!Number.isFinite(t.barTime)||t.barTime<since)continue;
  const key=f.symbol+':'+t.barTime;
  if(f.side==='BUY'&&!groups.has(key))groups.set(key,{symbol:f.symbol,entered:f.time,bar:t.barTime,
   high:t.triggerHigh,volume:t.triggerVolume,quantity:0,remaining:0,paid:0,received:0});
  const r=groups.get(key);
  if(!r)continue;
  if(f.side==='BUY'){r.quantity+=f.quantity;r.remaining+=f.quantity;r.paid+=f.cashAmount;}
  else{
   r.remaining-=f.quantity;r.received+=f.cashAmount;
   r.stop=!!(r.stop||t.stopTriggered);
   if(r.remaining===0){r.closed=f.time;r.pnl=r.received-r.paid;r.ret=100*r.pnl/r.paid;}
  }
 }
 return [...groups.values()].filter(r=>r.closed&&r.remaining===0);
}
const summary=rows=>{
  let pnl=0,peak=0,drawdown=0,paid=0,wins=0;
  for(const r of rows){
   paid+=r.paid;pnl+=r.pnl;if(r.pnl>0)wins++;
   peak=Math.max(peak,pnl);drawdown=Math.min(drawdown,pnl-peak);
  }
  return {count:rows.length,wins,pnl,drawdown,ret:paid?100*pnl/paid:null,capitalRet:100*pnl/principal};
 };
const newTrial=(l,now)=>({since:Math.floor(now/60000)*60000,strategy:BOX,started:now,delta:0,peer:0,peerValue:0,peerStocks:0,
  positions:[],paperOrders:[],trades:[],nextPaperOrder:0,liquidityUsage:{},costs:{commission:0,transactionTax:0,fxSpread:0,slippage:0},
  tacticalIntraday:{enabled:true,version:l.tacticalIntraday.version,signals:{},usedSignals:{},decisions:[]}});
const sessionDate=time=>new Date(time+9*3600000).toISOString().slice(0,10);
export function inverseView(l){
 const t=l.inverseStudy;
 if(!t)return {status:'다음 정규장부터 비교 시작',principal};
 const pending=new Set([...t.positions,...l.positions].filter(p=>p.tacticalIntraday?.kind===BOX&&p.tacticalIntraday.barTime>=t.since)
  .map(p=>sessionDate(p.tacticalIntraday.barTime)));
 const closed=ledger=>boxRounds(ledger.trades,t.since).filter(r=>!pending.has(sessionDate(r.bar)));
 const base=closed(l),inverse=closed(t);
 const byDate=rows=>new Map(rows.map(r=>[sessionDate(r.bar),r]));
 const first=byDate(base),alt=byDate(inverse),combined=[],history=[];
 for(const date of [...new Set([...first.keys(),...Object.keys(t.attempts)])].sort()){
  if(pending.has(date))continue;
  const regular=first.get(date),attempt=t.attempts[date],selected=attempt?alt.get(date):regular;
  if(selected)combined.push(selected);
  history.push({date,regular,selected,attempt,delta:(selected?.pnl??0)-(regular?.pnl??0)});
 }
 const p=t.positions[0];
 return {since:t.since,principal,status:t.status,checked:t.checked,market:t.market,pending:pending.size,
  base:summary(base),combined:summary(combined),inverse:summary(inverse),
  holding:p?{quantity:p.quantity,stop:p.tacticalIntraday.stop,exitAt:p.tacticalIntraday.exitAt}:null,
  history:history.slice(-100).reverse()};
}
// Share completed candles only for this scan. Each ledger evaluates its own thresholds.
function inverseScanner(l,client,start){
 const cache=new Map();
 return async(bar,primary=false)=>{
  const candles=(symbol,before)=>{
   const key=[bar,symbol,before].join(':');
   if(!cache.has(key))cache.set(key,(async()=>rowsOf(await client.get('candles',{
    symbol,interval:'1m',count:61,adjusted:false,...(before?{before:new Date(before).toISOString()}:{})
   }),start,bar,'KRW'))());
   return cache.get(key);
  };
  if(l.inverseOpen?.start!==start){
   const opening=(await candles('069500',start+30*60000)).find(x=>x.time===start+60000&&x.volume>0);
   if(!opening)return {reason:'코스피200 시가 확인 대기'};
   l.inverseOpen={start,price:opening.open};
  }
  const market=fallingMarket(await candles('069500'),bar,l.inverseOpen.price,primary);
  if(!market)return {reason:'코스피200 최근 31분봉 확인 대기'};
  if(!market.falling)return {market,reason:'하락장 조건 대기'};
  const candidate=inverseImpulse(await candles('114800'),bar,market);
  return {market,candidate,reason:candidate?'1배 인버스 신호':'하락장 · 인버스 상승세 대기'};
 };
}
async function monitorInverse(s,client,{market,start,end,date,now,fx,load,scanInverse}){
 const l=s.scalpLedger;
 if(market!=='KR'||now<start||now>=end||s.calendar?.result?.today?.date!==date)return;
 const t=l.inverseStudy??={...newTrial(l,now),inverseTrial:true,attempts:{}};
 const branch={...s,scalpLedger:t,adaptiveStrategy:undefined};
 const bar=Math.floor(now/60000)*60000;
 const note=reason=>{t.checked=now;t.status=reason;};
 try{
  if(t.positions.length){
   const quotes=await load(client,['114800']),book=await client.get('orderbook',{symbol:'114800'},true);
   executeScalp(branch,{market,now:Date.now(),regularStart:start,regularEnd:end,sessionKind:'REGULAR',
    monitor:true,quotes,books:new Map([['114800',book]]),fx});
   return note(t.positions.length?'인버스 보유 · 청산 감시':'인버스 청산 완료');
  }
  if(t.attempts[date])return note(t.attempts[date].reason);
  if(l.box?.done===date&&l.box.bar<bar)return note('기본 신호 우선 · 같은 체결 사용');
  if(!boxWindow(start,end,bar))return note(bar<start+91*60000?'진입 시간 대기':'진입 시간 종료');
  if(now-bar<5000||now-bar>=50000||t.lastBar===bar||!tacticalEnabled(s)||!s.paperModel?.enabled||!s.liquidityPolicy?.enabled)return;
  t.lastBar=bar;t.market=null;
  const {market:frame,candidate,reason}=await scanInverse(bar);
  t.market=frame??null;
  if(!candidate)return note(reason);
  // Same-bar inverse priority, including failed attempts, as in the one-attempt replay.
  const attempt=t.attempts[date]={bar,reason:'인버스 미체결'};
  await checkBox(branch,client,{market,start,end,date,now,fx,load,inverse:candidate});
  attempt.reason=t.box?.bar===bar?t.box.reason:'인버스 미체결';
  note(attempt.reason);
 }catch(e){
  if(e.status===401)throw e;
  note('인버스 비교 자료 지연 · 다음 관측 재시도');
 }
}

export function reentryView(l){
 const trial=l.reentry;
 if(!trial)return null;
 const base=boxRounds(l.trades,trial.since),extra=boxRounds(trial.trades,trial.since);
 const p=trial.positions[0];
 return {since:trial.since,principal,status:trial.status,checked:trial.checked,base:summary(base),extra:summary(extra),
  combined:summary([...base,...extra].sort((a,b)=>a.closed-b.closed)),
  holding:p?{symbol:p.symbol,quantity:p.quantity,stop:p.tacticalIntraday.stop,exitAt:p.tacticalIntraday.exitAt}:null,
  history:extra.slice(-100).reverse()};
}
async function monitorReentry(s,client,ctx){
 const {market,start,end,date,now,fx,load}=ctx,l=s.scalpLedger;
 if(market!=='KR'||now<start||now>=end)return;
 const trial=l.reentry??=newTrial(l,now);
 const branch={...s,adaptiveStrategy:undefined,scalpLedger:trial};
 const note=msg=>{trial.status=msg;trial.checked=now;};
 try{
  // Independent cash, order sequence and depth accounting. Keep servicing exits outside the entry window.
  if(trial.positions.length){
   const symbol=trial.positions[0].symbol;
   const quotes=await load(client,[symbol]);
   const book=await client.get('orderbook',{symbol},true);
   executeScalp(branch,{market,now:Date.now(),regularStart:start,regularEnd:end,sessionKind:'REGULAR',
    monitor:true,quotes,books:new Map([[symbol,book]]),fx});
   return note(trial.positions.length?'재진입 보유 · 손절 및 시간 청산 감시':'재진입 청산 완료');
  }
  if(l.positions.length||l.paperOrders.some(activeOrder))return note('기본 거래 청산 대기');
  const first=boxRounds(l.trades,Math.max(start,trial.since)).at(-1);
  if(!first||l.box?.done!==date)return note(l.box?.done===date?'오늘 비교할 첫 체결 없음':now>end-127*60000?'재진입 시간 종료':'오늘 첫 거래 체결 및 청산 대기');
  const prev=boxRounds(trial.trades,first.closed).at(-1)??first;
  if(!prev.stop&&prev.pnl<=0)return note('시간 청산 순이익 미달 · 당일 재진입 종료');
  const bar=Math.floor(now/60000)*60000;
  if(!boxWindow(start,end,bar))return note('재진입 시간 종료');
  if(bar<Math.ceil(prev.closed/60000)*60000+21*60000)return note('청산 후 새 20분 박스 형성 대기');
  if(trial.box?.bar===bar||now-bar<5000||now-bar>=50000)return;
  await checkBox(branch,client,{...ctx,prior:prev});
  note(trial.box?.reason??'재진입 조건 대기');
 }catch(e){
  if(e.status===401)throw e;
  note('재진입 모의 평가 지연 · 다음 관측 재시도');
 }
}

async function checkBox(s,client,{market,start,end,date,now,fx,load,peer,scanInverse,prior=null,inverse=null}){
 const l=s.scalpLedger,bar=Math.floor(now/60000)*60000;
 const waiting=!prior&&!l.inverseTrial&&l.box?.done===date&&l.box.symbol==='122630'&&l.box.pendingBreakout;
 if(market!=='KR'||!boxWindow(start,end,bar)||now-bar<5000||now-bar>=50000||
    (!prior&&l.box?.done===date&&!waiting)||l.box?.bar===bar||l.positions.length||l.paperOrders.some(activeOrder)||
    s.calendar?.result?.today?.date!==date||!tacticalEnabled(s)||!s.paperModel?.enabled||!s.liquidityPolicy?.enabled)return;
 const log=l.box={bar,time:now,date,reason:'박스 돌파 대기',checked:0};
 if(waiting){
  Object.assign(log,{done:date,symbol:'122630'});
  if(waiting.metrics.barTime+60000!==bar)return log.reason='레버리지 확인봉 시각 경과';
 }
 if(scanInverse&&!prior&&!inverse&&!waiting){
  try{
   const result=await scanInverse(bar,true);
   log.inverseReason=result.reason;
   inverse=result.candidate;
  }catch(e){
   if(e.status===401)throw e;
   log.inverseReason='인버스 자료 지연';
  }
 }
 let setup,book,quotes;
 try{
  for(const [symbol,factor] of Object.entries(waiting?{'122630':2}:inverse?{'114800':-1}:boxPair)){
   let candidate=inverse;
   if(!inverse){
    const series=await client.get('candles',{symbol,interval:'1m',count:61,adjusted:false});
    const rows=rowsOf(series,start,bar,'KRW');
    if(rows.at(-1)?.time!==bar){log.reason=waiting?'레버리지 확인봉 누락 · 진입 종료':'최신 완료봉 대기';continue;}
    log.checked++;
    if(waiting){
     candidate=confirmLeverBreakout(rows,bar,waiting);
     if(!candidate)return log.reason='레버리지 다음 봉 상승 지속 미확인';
    }else{
     candidate=boxSignal(rows,bar);
     if(candidate&&!prior&&symbol==='122630'&&!risingBoxLow(rows)){
      Object.assign(log,{done:date,symbol});
      if(!boxWindow(start,end,bar+60000))return log.reason='레버리지 확인봉 시간 부족';
      log.pendingBreakout=candidate;
      return log.reason='레버리지 저점 상승 미확인 · 다음 1분봉 종가 확인 대기';
     }
    }
   }
   if(!candidate)continue;
   if(prior&&symbol===prior.symbol&&!(candidate.metrics.close>prior.high&&candidate.volume>prior.volume)){
    log.reason='직전 돌파봉 고점·거래량 초과 대기';continue;
   }
   // The primary and inverse comparison each have one attempt per day.
   Object.assign(log,{done:date,symbol,high:candidate.high,low:candidate.low});
   const info=(await client.get('stocks',{symbols:symbol},true))?.find(x=>x.symbol===symbol);
   if(info?.status!=='ACTIVE'||info.currency!=='KRW'||!String(info.securityType).includes('ETF')||Number(info.leverageFactor)!==factor)
    return log.reason='ETF 거래 상태·배율 미확인';
   const warnings=await client.get('stocks/'+symbol+'/warnings',{},true);
   if(!Array.isArray(warnings)||warnings.length)return log.reason='종목 경고 확인 필요';
   const limits=await client.get('price-limits',{symbol},true);
   const lower=+limits?.lowerLimitPrice,upper=+limits?.upperLimitPrice;
   if(!(upper>lower&&lower>0&&Math.abs(Date.parse(limits.timestamp)-now)<=90000))return log.reason='가격제한 확인 필요';
   setup={...candidate,symbol,factor,kind:BOX,name:info.name,start,lower,upper};
   quotes=await load(client,[symbol]);
   book=await client.get('orderbook',{symbol},true);
   break;
  }
 }catch(e){
  if(e.status===401)throw e;
  log.reason='박스 돌파 자료 조회 지연';return;
 }
 if(!setup)return;
 if(!prior&&!l.inverseTrial)syncPeer(s,await peer(),Date.now());
 const finish=Date.now();
 if(l.peerBusy||finish>=bar+60000||!(fx?.until>finish))return log.reason='계좌·진입 시각 확인 실패';
 executeScalp(s,{market,now:finish,regularStart:start,regularEnd:end,sessionKind:'REGULAR',monitor:true,
  quotes,books:new Map([[setup.symbol,book]]),fx,openingETF:setup});
 log.reason=l.positions.some(p=>p.tacticalIntraday?.kind===BOX)?(inverse?'1배 인버스 모의 체결':'박스 돌파 모의 체결'):'가격·비용·잔량·유동성·현금 조건 미충족';
}

export async function minuteScalp(s,client,{market,start,end,date,now,fx,load,peer,observeOnly=false}){
 const l=s.scalpLedger,t=l?.tacticalIntraday,minute=Math.floor(now/60000);
 const shared=!!s.tacticalIntraday?.barScan;
 const replaced=l?.strategy===BOX;
 if(replaced){
  await reviewBoxProfit(l,client,{market,start,end,now});
  const scanInverse=inverseScanner(l,client,start);
  await checkBox(s,client,{market,start,end,date,now,fx,load,peer,scanInverse});
  await monitorReentry(s,client,{market,start,end,date,now:Date.now(),fx,load});
  await monitorInverse(s,client,{market,start,end,date,now:Date.now(),fx,load,scanInverse});
  if(!shared)return;
 }
 const occupied=l?.positions.some(p=>p.tacticalIntraday?.kind!==OPENING)||l?.paperOrders.some(activeOrder);
 const busy=replaced||now>=end-30*60000||occupied||(observeOnly&&!l?.positions.length);
 if(t&&market===allocationMarket(s)&&s.tacticalIntraday?.model===MODEL&&tacticalEnabled(s)&&s.paperModel?.enabled&&s.liquidityPolicy?.enabled&&
    !busy&&now>=start+30*60000+5000&&now<start+31*60000&&end>start+150*60000&&
    date===s.calendar?.result?.today?.date){
  t.openings??={};
  for(const [pair,rule] of Object.entries(openingPairs)){
   const prior=t.openings[pair]??(pair==='KOSDAQ'?t.opening:null);
   if(rule.market!==market||prior?.done===date||now-(prior?.time??0)<12000||
      Date.now()>=start+31*60000||l.positions.some(p=>[rule.bull,rule.bear].includes(p.symbol)))continue;
   await checkOpening(s,client,{market,pair,date,start,end,now,fx,load,peer});
  }
  return;
 }
 // Spread a single ranked sweep across monitor ticks. The main five-minute budget stays independent.
 if(!l||!t||s.tacticalIntraday?.model!==MODEL||!tacticalEnabled(s)||t.date!==date||(t.minuteChecked===minute&&!t.minuteQueue?.length)||
    now<start+35*60000||now>=end-(shared?5:30)*60000||now%300000<15000||now%60000<5000||now%60000>50000||
    (!shared&&busy)||
    s.liquiditySnapshot?.start!==start||s.liquiditySnapshot.status!=='ready'||s.universe?.date!==date||
    !s.liquidityPolicy?.enabled||s.adaptiveStrategy?.start!==start||t.market?.start!==start||
    !Number.isFinite(t.market.time)||now<t.market.time||now-t.market.time>300000)return;
 const primaryScan=s.tacticalIntraday.barScan;
 if(primaryScan?.issue&&Math.floor(primaryScan.time/60000)===minute){
  t.minuteQueue=[];t.status=primaryScan.issue+' · 다음 분 재검토';return;
 }
 const ranked=s.liquiditySnapshot.entries;
 const pool=(s.universe.stocks??[]).filter(x=>x.type==='주식'&&ranked[x.symbol]?.rank<=30)
  .sort((a,b)=>ranked[a.symbol].rank-ranked[b.symbol].rank).slice(0,30);
 if(!pool.length||!(now-s.liquiditySnapshot.rankedAt<=s.liquidityPolicy.rankTtlMs&&s.liquiditySnapshot.rankedAt<=now+3000))return;
 if(t.minuteChecked!==minute){
  t.minuteChecked=minute;t.minuteQueue=[];
  t.batch={time:now,total:pool.length,fresh:0,checked:0,reused:0,requested:0};
  t.checkedAt=now;
  let quotes;
  try{quotes=await load(client,pool.map(x=>x.symbol));}
  catch(e){if(e.status===401)throw e;t.status='일괄 시세 조회 지연';return;}
  const previous=t.batchPrices??{},prices=t.batchPrices={},candidates=[];
  for(const stock of pool){
   const {symbol}=stock,q=quotes.get(symbol);
   if(!tradeQuoteFresh(q,Date.now(),start))continue;
   t.batch.fresh++;
   prices[symbol]={price:q.price,time:q.time,minute};
   const last=l.trades.findLast(x=>x.side==='SELL'&&x.symbol===symbol);
   if(!shared&&last&&now-last.time<(last.realized>0?2:10)*60000)continue;
   const prior=previous[symbol];
   const change=prior?.minute===minute-1&&prior.time>=start&&q.time>prior.time&&q.time-prior.time<=120000?q.price/prior.price-1:0;
   candidates.push({stock,change});
  }
  // Stable ties retain turnover rank. Snapshot changes prioritize reads only, never authorize entry.
  candidates.sort((a,b)=>b.change-a.change);
  t.status=!t.batch.fresh?'최신 시세 대기':!candidates.length?'재진입 대기':'분봉 확인 중';
  t.minuteQueue=candidates.map(x=>x.stock.symbol);
 }
 const scan=t.batch;
 if(!scan||!t.minuteQueue.length||now-(scan.lastTick??0)<3500)return;
 scan.lastTick=now;
 const quotes=new Map(Object.entries(t.batchPrices));
 // At most one pass per symbol per minute; abandon unfinished work at the next bar.
 for(let n=0;n<6&&t.minuteQueue.length;n++){
  if(Date.now()>=minute*60000+55000||Date.now()-now>=1800)break;
  const symbol=t.minuteQueue.shift(),stock=pool.find(x=>x.symbol===symbol);
  if(!stock)continue;
  const cached=t.batchBars?.[symbol],reuse=cached?.m?.barTime===minute*60000;
  if(reuse)scan.reused++;else scan.requested++;
  const last=l.trades.findLast(x=>x.side==='SELL'&&x.symbol===symbol);
  const blocked=busy||last&&now-last.time<(last.realized>0?2:10)*60000;
  const stop=await checkMinuteStock(s,client,{market,start,end,now,fx,peer,quotes,stock,minute,load,blocked,cached:reuse?cached:null});
  const entered=l.positions.some(p=>p.tacticalIntraday?.kind!==OPENING)||l.paperOrders.length;
  if(stop||(!shared&&entered)){t.minuteQueue=[];break;}
  if(!busy&&entered)break;
 }
}

async function checkMinuteStock(s,client,{market,start,end,now,fx,peer,quotes,stock,minute,load,blocked,cached}){
 const l=s.scalpLedger,t=l.tacticalIntraday,{symbol}=stock;
 const note=reason=>{
  t.checkedAt=now;t.status='1분 추가 탐색 · '+reason;
  t.decisions=[...(t.decisions??[]),{time:now,symbol,phase:'minute',reason}].slice(-12);
 };
 const currency=market==='US'?'USD':'KRW';
 let g,book;
 try{
  let snapshot=cached;
  if(!snapshot){
   const series=await client.get('candles',{symbol,interval:'1m',count:61,adjusted:false});
   const m=technicalIndicators(series,{now,start,currency}),rows=rowsOf(series,start,now,currency);
   snapshot={m,setup:tacticalSetup(m,rows,{start,now}),scalp:scalpEntry(m,rows)};
  }
  const {m,setup,scalp}=snapshot;
  if(m.status!=='ready'||m.barTime!==minute*60000)return note('최신 완료봉 대기');
  t.batch.checked++;
  // The main model receives completed indicators only, never the scalp signal.
  if(s.tacticalIntraday.barScan&&!cached){
   const assets=s.adaptiveStrategy.assets??={};
   if((assets[symbol]?.indicators?.barTime??0)<m.barTime)
    assets[symbol]={...assets[symbol],indicators:m,indicatorStatus:'ready',indicatorReason:null};
  }
  if(blocked)return note(now>=end-30*60000?'신규 진입 종료 · 마감 전 분봉 감시':'기본 모델 분봉 갱신 · 단타 보유·주문 또는 재진입 대기');
  if(!setup.signal||!(setup.return5>=.1&&scalp?.firm&&scalp.rvol>=.8&&scalp.advances>=2))
   return note(setup.reasons[0]??'5분 상승률·거래량·양봉 상단 마감·3분 중 2회 상승 대기');
  const benchmark=s.tacticalIntraday.market;
  if(t.market.dayDirection==='RANGE'&&!(scalp.rvol>=1&&benchmark?.barTime===m.barTime&&
     Number.isFinite(benchmark.return5)&&setup.return5>benchmark.return5))
   return note('보합장 · 거래량 및 같은 5분 지수 대비 초과 상승 확인 대기');
  const liq=liquidityDecision({...s,runnerMetrics:{[symbol]:m}},stock,now);
  if(!liq.allowed)return note(liq.reason);
  const warnings=await client.get('stocks/'+symbol+'/warnings',{},true);
  if(!Array.isArray(warnings)||warnings.length)return note('종목 경고 확인 필요');
  const limits=market==='US'?{lowerLimitPrice:1e-9,upperLimitPrice:Number.MAX_VALUE,timestamp:new Date(now).toISOString()}:await client.get('price-limits',{symbol},true);
  const lower=Number(limits?.lowerLimitPrice),upper=Number(limits?.upperLimitPrice),eligibilityAt=Date.parse(limits?.timestamp);
  if(!(lower>0&&upper>lower&&Number.isFinite(eligibilityAt)))return note('가격 제한 확인 필요');
  syncPeer(s,await peer(),now);
  if(l.peerBusy){note('다른 시장 매수 대기');return true;}

  if(Date.now()-t.batch.time>5000)quotes=await load(client,[symbol]);
  if(!tradeQuoteFresh(quotes.get(symbol),Date.now(),start))return note('최신 시세 대기');
  book=await client.get('orderbook',{symbol},true);
  g={...stock,...setup.signal,kind:'MINUTE_TREND',direction:'UP',independent:true,return5:setup.return5,scalp,start,lower,upper,eligibilityAt};
 }catch(e){
  if(e.status===401)throw e;
  note(e.status===429?'토스 차트 호출 제한 · 다음 분 재검토':'추가 자료 조회 지연');return true;
 }
 const finish=Date.now();
 if(finish>=g.barTime+60000||!(fx?.until>finish))return note('분봉 또는 환율 갱신 대기');
 note('개별 추세 확인 · 비용과 호가 검토');
 t.market={...t.market,confirmed:false};
 t.minuteMetric={symbol,metrics:g.metrics};
 t.signals={[symbol]:g};
 executeScalp(s,{market,now:finish,regularStart:start,regularEnd:end,sessionKind:'REGULAR',quotes,books:new Map([[symbol,book]]),fx});
 t.status='1분 추가 탐색 · '+(l.positions.length?'모의 매수 체결':l.paperOrders.length?'모의 주문 대기':t.decisions.at(-1)?.reason);
}
function scalpStatus(t){
 if(t.status?.includes('레버리지 ETF'))return t.market?.reason??'기존 초단타 신호 확인 대기';
 if(t.status?.startsWith('신규 모델'))return '단타 신규 진입 시간 외 · 개장35분~마감30분 전';
 return t.status;
}
export function scalpView(kr,us){
 if(!kr||!us||kr.started!==us.started)return {enabled:false};
 const both=[kr,us],krw=principal+kr.delta+us.delta;
 const fx=(kr.usdFx?.checked??0)>(us.usdFx?.checked??0)?kr.usdFx:us.usdFx;
 const usd=Math.max(0,(kr.usdFlow??0)+(us.usdFlow??0)),usdKrw=usdMark(usd,fx),cash=krw+usdKrw;
 const merged=key=>both.flatMap((l,i)=>l[key].map(x=>({...x,market:i?'US':'KR'})));
 const positions=merged('positions').map(p=>({...p,value:value(p)}));
 const total=cash+positions.reduce((n,p)=>n+p.value,0);
 const trades=merged('trades').sort((a,b)=>b.time-a.time);
 return {enabled:true,box:kr.strategy===BOX?{...kr.box,appliedAt:kr.strategyAt}:null,principal,started:kr.started,cash,krw,usd,usdKrw,usdFx:fx,
  inverseStudy:kr.strategy===BOX?inverseView(kr):null,reentry:reentryView(kr),gap:gapView(kr.gapTrial),conversionFees:trades.reduce((n,t)=>n+(t.wallet?t.costs.fxSpread:0),0),total,positions,orders:merged('paperOrders').filter(o=>activeOrder(o)&&o.expiresAt>Date.now()),
  trades,realized:trades.reduce((n,t)=>n+t.realized,0),markets:both.map(l=>({openings:Object.values(l.tacticalIntraday.openings??{}),batch:l.tacticalIntraday.batch,time:l.updatedAt,status:scalpStatus(l.tacticalIntraday),checkedAt:l.tacticalIntraday.checkedAt,decision:l.tacticalIntraday.decisions.at(-1)}))};
}

// Share observations only. Positions, fills, signal consumption and budgets are independent.
// The existing scheduled scan owns minutes divisible by five. On other minutes
// the monitor may request one fresh main entry decision without trading the scalp ledger.
export async function prepareMainMinute(s,client,{date,now,start,end,quotes}){
 const a=s.tacticalIntraday,bar=Math.floor(now/60000)*60000;
 if(!s.scalpLedger||a?.model!==MODEL||!tacticalEnabled(s)||!s.paperModel?.enabled||
    s.calendar?.result?.today?.date!==date||!Number.isFinite(start)||!Number.isFinite(end)||
    now<start+15*60000||now>=end-30*60000||bar%300000===0||
    now-bar<5000||now-bar>=45000||a.lastEntryCheck?.bar===bar||
    a.barScan?.time>=bar)return null;
 const check=a.lastEntryCheck={bar,time:now,ready:false,candidates:0};
 a.signals={};
 await prepareTacticalScan(s,{date,minuteEntry:true},client,{now,start,end,quotes});
 const finish=Date.now();
 if(finish>=bar+60000||a.market?.barTime!==bar||a.market.time<now||a.barScan?.failed){
  a.signals={};return null;
 }
 splitSignals(s,finish,true);
 for(const [symbol,g] of Object.entries(a.signals)){
  if(g.barTime!==bar||g.time<now)delete a.signals[symbol];
 }
 check.ready=true;
 check.candidates=Object.keys(a.signals).length;
 return bar;
}
export function splitSignals(s,now,mainOnly=false){
 const l=s.scalpLedger;if(!l)return;
 const a=s.tacticalIntraday,t=mainOnly?{}:l.tacticalIntraday;
 if(a.model!==MODEL)throw Error('모델 불일치');
 if(t.date!==a.date)t.usedSignals={};
 Object.assign(t,{date:a.date,market:structuredClone(a.market),checkedAt:a.checkedAt,status:scalpStatus(a),
  decisions:structuredClone(a.decisions.slice(-12)),signals:{}});
 if(!mainOnly&&t.market&&!a.barScan?.failed&&a.scalpConfirmed!=null){
  t.market.confirmed=a.scalpConfirmed;
  if(t.market.good){
   t.market.reason=a.scalpConfirmed?'단타 시장 방향 5분 간격 2회 확인':'단타 시장 방향 5분 간격 재확인 대기';
   t.status=t.market.reason;
  }
 }
 for(const [symbol,g] of Object.entries(a.signals)){
  if(g.runner===RUNNER&&g.independent&&g.time>=a.checkedAt&&now-g.time<=120000)continue;
  if(g.model===MODEL||now-g.time>360000){delete a.signals[symbol];continue;}
  const {candidate,...original}=g;
  if(l.strategy!==BOX)t.signals[symbol]=structuredClone(original);
  if(g.type!=='주식')continue;
  if(g.kind==='RELATIVE_HIGH'){g.model=MODEL;continue;}
  if(!candidate){
   delete a.signals[symbol];
   a.decisions.push({symbol,time:now,phase:'momentum',reason:'분봉 상승 동력 또는 추세 조건 대기'});
  }else a.signals[symbol]={...original,...candidate};
 }
 if(a.runnerVersion===RUNNER){
  if(a.checkedAt<a.market?.start+35*60000){t.status='단타 신규 진입 시간 외 · 개장35분~마감30분 전';t.market=null;t.decisions=[];}
  t.decisions=t.decisions.filter(d=>!d.reason?.includes('레버리지 ETF')&&!d.runnerOnly);
 }
 a.decisions=a.decisions.slice(-100);
}

async function checkOpening(s,client,{market,pair,date,start,end,now,fx,load,peer}){
 const rule=openingPairs[pair],currency=market==='US'?'USD':'KRW';
 const l=s.scalpLedger,t=l.tacticalIntraday,log=t.openings[pair]={date,time:now,pair};
 if(pair==='KOSDAQ')t.opening=log;
 const note=reason=>{log.reason=rule.label+' · '+reason;t.status=log.reason;};
 const read=async symbol=>{
  const series=await client.get('candles',{symbol,interval:'1m',count:61,adjusted:false});
  const rows=rowsOf(series,start,start+30*60000,currency);
  return rows.length===30&&rows.every((r,i)=>r.time===start+(i+1)*60000)?rows:null;
 };
 let setup,quotes,book;
 try{
  const index=await read(rule.bull);
  if(!index)return note('개장 30분 완료봉 대기');
  const direction=openingDirection(index,pair);
  if(!direction){log.done=date;return note('개장 30분 ±1% 미달');}
  const {symbol,factor}=direction;
  Object.assign(log,direction);
  const rows=factor===1?index:await read(symbol);
  if(!rows)return note('인버스 개장 30분 완료봉 대기');
  const metrics=openingMetrics(rows,now);
  const info=(await client.get('stocks',{symbols:symbol},true))?.find(x=>x.symbol===symbol);
  if(info?.status!=='ACTIVE'||info.currency!==currency||!String(info.securityType).includes('ETF')||Number(info.leverageFactor)!==factor)
   return note('방향성 ETF 거래 상태·배율 확인 필요');
  const warnings=await client.get('stocks/'+symbol+'/warnings',{},true);
  if(!Array.isArray(warnings)||warnings.length)return note('방향성 ETF 경고 확인 필요');
  const limits=market==='US'?{lowerLimitPrice:1e-9,upperLimitPrice:Number.MAX_VALUE,timestamp:new Date(now).toISOString()}:await client.get('price-limits',{symbol},true);
  const lower=+limits?.lowerLimitPrice,upper=+limits?.upperLimitPrice;
  if(!(upper>lower&&lower>0&&Math.abs(Date.parse(limits.timestamp)-now)<=90000))return note('방향성 ETF 가격제한 확인 필요');
  setup={...direction,metrics,start,lower,upper,name:info.name};
  quotes=await load(client,[symbol]);
  book=await client.get('orderbook',{symbol},true);
 }catch(e){
  if(e.status===401)throw e;
  return note('방향성 ETF 시세 조회 지연');
 }
 syncPeer(s,await peer(),Date.now());
 const finish=Date.now();
 if(l.peerBusy||finish>=start+31*60000||!(fx?.until>finish))return note('방향성 ETF 계좌·시간 확인 대기');
 executeScalp(s,{market,now:finish,regularStart:start,regularEnd:end,sessionKind:'REGULAR',monitor:true,
  quotes,books:new Map([[setup.symbol,book]]),fx,openingETF:setup});
 log.done=date;
 note(l.positions.some(p=>p.symbol===setup.symbol&&p.tacticalIntraday?.kind===OPENING)?'방향성 ETF 모의 체결':'방향성 ETF 시세·잔량·비용·가용 현금 조건 미충족');
}
