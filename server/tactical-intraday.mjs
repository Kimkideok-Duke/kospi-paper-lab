import {tradeQuoteFresh,lastValueKrw} from './quote-valuation.mjs';
// Explicit opt-in KR paper sleeve. Signals use completed bars; the existing executor owns all fills.
import {MODEL,RUNNER,openingMetrics,longEtfs,longEquityETF,runnerSignal,canWait} from './momentum-entry.mjs';
import {losingScalpToday,scalpStockWait,scalpStockSize,scalpEntry,scalpCheck,confirmedBreakout,BREAKOUT} from './scalp-entry.mjs';
import {reviewExit,profitGuard} from './tactical-exit.mjs';
import {technicalIndicators} from './technical-indicators.mjs';
import {observeCandles} from './adaptive-strategy.mjs';
import {liquidityDecision,updateLiquidityRankings} from './liquidity-policy.mjs';
import {STAGED_ENTRY_VERSION} from './staged-entry.mjs';
import {marketDate} from './strategy-policy.mjs';
import {mainEntryPolicy,mainEntryView,checkMainEntry,prepareMainEntryDaily} from './main-entry-policy.mjs';
export const TACTICAL_VERSION='kr-cash-intraday-v1';
export const US_TACTICAL_VERSION='us-cash-intraday-v1';
export const TACTICAL_ENTRY_POLICY='directional-continuation-v2';
const marketOf=s=>s.regimeAllocation?.market==='US'?'US':'KR';
const currencyOf=s=>marketOf(s)==='US'?'USD':'KRW';
const benchmarkOf=s=>marketOf(s)==='US'?'SPY':'069500';
const inverseOf=s=>marketOf(s)==='US'?'SH':'114800';
const regularOf=s=>marketOf(s)==='US'?s.calendar?.result?.today?.regularMarket:s.calendar?.result?.today?.integrated?.regularMarket;
const rateOf=(s,now)=>marketOf(s)==='KR'?1:s.fx?.rate>0&&s.fx.from<=now+3000&&s.fx.until>now?s.fx.rate:NaN;
const MIN=60000,active=o=>['PENDING','PARTIAL_FILLED'].includes(o.status);
// Only the paired main portfolio carries positions. The isolated scalp ledger still flattens.
export const allowsCarry=s=>!!s.scalpLedger&&s.tacticalIntraday?.model===MODEL;
export const isTactical=p=>[TACTICAL_VERSION,US_TACTICAL_VERSION].includes(p?.tacticalIntraday?.version);
export const tacticalEnabled=s=>s.tacticalIntraday?.enabled===true&&s.tacticalIntraday.version===(marketOf(s)==='US'?US_TACTICAL_VERSION:TACTICAL_VERSION)&&s.regimeAllocation?.enabled===true;
export function syncTacticalEntryPolicy(s,now){
 if(!tacticalEnabled(s)||s.tacticalIntraday.entryPolicy===TACTICAL_ENTRY_POLICY)return false;
 const a=s.tacticalIntraday;a.entryPolicy=TACTICAL_ENTRY_POLICY;a.policyAppliedAt=now;a.market=null;a.signals={};a.decisions=[];a.status='추세 지속 진입 적용 · 새 시장 확인2회 대기';
 for(const o of s.paperOrders??[])if(active(o)&&o.side==='BUY'&&isTactical(o)){o.status='CANCELED';o.note='추세 지속 진입 정책 전환 · 미체결 매수 재평가';}
 s.versions??=[];s.versions.push({id:a.version+':'+TACTICAL_ENTRY_POLICY,time:now,tradeCount:s.trades.length,rules:'상승 주식/하락1배 인버스 대칭 추세 지속 진입 추가 · 시장ADX20 단독 차단 제거 · RVOL 대신 기존 절대 유동성 확인 · 현금/배분/보호 매도 보존'});return true;
}
function decision(s,symbol,phase,reason,now,extra={}){const a=s.tacticalIntraday;if(!a)return;const row={symbol,phase,reason,time:now,...extra},last=a.decisions?.at(-1);if(last?.symbol===symbol&&last.phase===phase&&last.reason===reason&&Math.floor(last.time/300000)===Math.floor(now/300000))return;a.decisions??=[];a.decisions.push(row);a.decisions=a.decisions.slice(-100);}
export function enableTactical(s,now){
 if(tacticalEnabled(s))return false;
 if(!s.regimeAllocation?.enabled||!s.paperModel?.enabled)throw Error('모의 자산배분 계좌가 필요합니다.');
 s.tacticalIntraday={enabled:true,version:marketOf(s)==='US'?US_TACTICAL_VERSION:TACTICAL_VERSION,entryPolicy:TACTICAL_ENTRY_POLICY,appliedAt:now,signals:{},opening:{},usedSignals:{},decisions:[],status:'완료 분봉·시장 추세 확인 대기',market:null};
 s.versions.push({id:s.tacticalIntraday.version,time:now,tradeCount:s.trades.length,rules:(marketOf(s)==='US'?'미국 ':'국내 ')+'자산배분 유지·목표 부족분/예약금 제외 현금으로 주식/1배 인버스 단타 병행 · ORB15/VWAP회복 · 당일청산 · 수익성 미검증 모의 전략'});return true;
}
export function tacticalView(s){if(!tacticalEnabled(s))return null;const a=s.tacticalIntraday,trades=s.trades.filter(isTactical),held=s.positions.filter(isTactical),realized=trades.filter(t=>t.side==='SELL').reduce((n,t)=>n+(t.realized??0),0);let market=a.market;
 // Read-only compatibility for an already stored observation, using exactly its cached bar.
 const m=s.adaptiveStrategy?.assets?.[benchmarkOf(s)]?.indicators,previous=s.regimeAllocation.assets?.[benchmarkOf(s)]?.at(-1)?.close;
 if(market&&market.dayReturnPct===undefined&&m?.status==='ready'&&m.barTime===market.barTime&&Math.abs(m.asOf-market.time)<=30000){const evidence=tacticalMarketAssessment(m,previous);market={...market,...evidence,confirmed:market.confirmed&&evidence.direction===market.direction,reason:evidence.reasons.length?evidence.reason:market.confirmed?market.reason:'새 추세 기준 · 시장 확인2회 대기'};}
 return{enabled:true,...(mainEntryView(s)?{entryQuality:mainEntryView(s)}:{}),allowsCarry:allowsCarry(s),lastEntryCheck:a.lastEntryCheck,barScan:a.barScan,minuteScan:a.barScan?s.scalpLedger?.tacticalIntraday?.batch:null,model:a.model,runnerVersion:a.runnerVersion,version:a.version,entryPolicy:a.entryPolicy??null,status:a.status,market,decisions:(a.decisions??[]).slice(-12),checkedAt:a.checkedAt??null,availableCash:a.availableCash??null,candidates:Object.values(a.signals).map(({symbol,name,kind,time})=>({symbol,name,kind,time})),holdings:held.length,tradeCount:trades.length,realized,openPnl:held.reduce((n,p)=>n+p.price*p.quantity-p.costKrw,0)};}
export function rowsOf(series,start,now,currency='KRW'){const end=Math.floor(now/MIN)*MIN,byTime=new Map();for(const c of series?.candles??[]){const time=Date.parse(c.timestamp);if(time<=start||time>end||!Number.isFinite(time)||c.currency!==currency)continue;const r={time,open:Number(c.openPrice),high:Number(c.highPrice),low:Number(c.lowPrice),close:Number(c.closePrice),volume:Number(c.volume)};if(![r.open,r.high,r.low,r.close,r.volume].every(Number.isFinite)||r.low<=0||r.volume<0||r.high<Math.max(r.open,r.close)||r.low>Math.min(r.open,r.close))return[];if(byTime.has(time)&&JSON.stringify(byTime.get(time))!==JSON.stringify(r))return[];byTime.set(time,r);}return[...byTime.values()].sort((a,b)=>a.time-b.time);}
export function tacticalSignal(series,{start,now,opening=null,currency='KRW'}){
 const m=technicalIndicators(series,{start,now,currency}),rows=rowsOf(series,start,now,currency),last=rows.at(-1),prev=rows.at(-2);
 return tacticalSetup(m,rows,{start,now,opening}).signal;
}
export function tacticalSetup(m,rows,{start,now,opening=null}){
 const last=rows.at(-1),prev=rows.at(-2),reasons=[];
 if(m.status!=='ready'||!last||!prev||!Number.isFinite(m.vwap)||!(m.vwap>0))return{signal:null,reasons:['연속 완료 분봉·VWAP 자료 부족']};
 if(![m.close,m.ema9,m.ema21,m.emaSlopePct,m.rsi14,m.atr14,m.atrPct,m.obvPressure].every(Number.isFinite))return{signal:null,reasons:['가격·추세 지표값 확인 불가']};
 if(m.ema9<=m.ema21||m.close<m.vwap)reasons.push('ETF/주식 자체 EMA·VWAP 상승 방향 미확인');
 if(m.rsi14<40||m.rsi14>78)reasons.push('RSI 회복 부족 또는 과열');
 if(m.obvPressure<0)reasons.push('거래량 흐름 음수');
 const breakout=opening?.start===start&&opening.high>opening.low&&opening.close>opening.open&&prev.close<=opening.high&&last.close>opening.high;
 const pullback=prev.low<=m.vwap*1.001&&prev.close>=m.vwap*.998&&last.close>prev.high&&last.close>last.open&&last.close<=m.vwap*1.01;
 const traditional=(breakout||pullback)&&m.macd?.histogram>0&&m.rvol>=1.2&&m.rsi14>=45&&m.rsi14<=72;
 const return5=rows.length>=6?(last.close/rows.at(-6).close-1)*100:null,extensionPct=(m.close/m.vwap-1)*100,maxExtensionPct=Math.min(2.5,Math.max(1,4*m.atrPct));
 const continuation=return5>=.05&&last.close>=prev.close&&m.emaSlopePct>0&&m.close>=m.ema9&&extensionPct<=maxExtensionPct;
 if(!traditional&&!continuation)reasons.push('돌파/눌림 또는5분 상승 지속·추격 제한 미충족');
 if(!traditional&&extensionPct>maxExtensionPct)reasons.push('VWAP 대비 과도한 추격');
 if(reasons.length)return{signal:null,reasons,return5,extensionPct,adx14:m.adx14,rvol:m.rvol};
 const riskPct=Math.min(.02,Math.max(.004,1.5*m.atr14/m.close));
 return{signal:{kind:traditional?(breakout?'ORB15':'VWAP_PULLBACK'):'TREND_CONTINUATION',entryPolicy:TACTICAL_ENTRY_POLICY,time:now,barTime:m.barTime,reference:m.close,riskPct,stop:m.close*(1-riskPct),target:m.close*(1+2*riskPct),metrics:m},reasons:[],return5,extensionPct,adx14:m.adx14,rvol:m.rvol};
}
export function tacticalMarketAssessment(m,previous){
 const reasons=[],ready=m?.status==='ready'&&previous>0&&[m.close,m.vwap,m.adx14,m.ema9,m.ema21,m.emaSlopePct].every(Number.isFinite),dayReturnPct=ready?(m.close/previous-1)*100:null;
 const dayDirection=ready?(m.close/previous>=1.002?'UP':m.close/previous<=.998?'DOWN':'RANGE'):null;
 if(!ready)reasons.push('완료 분봉/전일 종가 자료 부족');
 else{if(dayDirection==='RANGE')reasons.push('전일 대비 ±0.2% 단타 방향 기준 미충족');
  if(dayDirection==='UP'&&!(m.close>=m.vwap&&m.ema9>m.ema21&&m.emaSlopePct>0)||dayDirection==='DOWN'&&!(m.close<=m.vwap&&m.ema9<m.ema21&&m.emaSlopePct<0))reasons.push('VWAP·EMA·기울기 방향 미확인');}
 return{direction:ready&&reasons.length===0?dayDirection:null,dayDirection,dayReturnPct,adx14:ready?m.adx14:null,requiredAdx:null,adxRole:'DIAGNOSTIC_ONLY',reasons,reason:reasons.join(' · ')||'방향/VWAP/EMA 조건 확인'};
}
export const tacticalMarket=(m,previous)=>tacticalMarketAssessment(m,previous).direction;
// Stress the entry estimate, never the actual order price or ledger settlement.
export function entryTickStress(market,type,plan,config){
 const us=market==='US';
 const tick=p=>us?(p<1 ? .0001 : .01):type==='ETF'?(p<2000?1:5):
  p<2000?1:p<5000?5:p<20000?10:p<50000?50:p<200000?100:p<500000?500:1000;
 const entry=plan.reference;
 const fees=(2*config.commissionBps+(us?2*config.fxSpreadBps:type==='ETF'?0:config.taxBps))/10000;
 // For resting entries the plan uses the spread scaled to the proposed limit.
 const bid=entry/(1+plan.estimatedCostPct-fees);
 const adverseBid=bid-tick(bid-1e-6);
 const stressedCostPct=adverseBid>0?(entry+tick(entry))/adverseBid-1+fees:Infinity;
 const goal=plan.target/entry-1;
 return {stressedCostPct,pass:Number.isFinite(stressedCostPct)&&goal>=stressedCostPct*plan.costBuffer};
}
export function tacticalExecutionPlan(signal,config,market,entry,bid,exchangeBps=null){
 const stop=signal.stop;if(![entry,bid,stop].every(Number.isFinite)||!(entry>stop&&stop>0&&bid>0&&entry>=bid))return{allowed:false,reason:'주문 가격·고정 손절 확인 실패'};
 const riskPct=(entry-stop)/entry,target=entry+2*(entry-stop),estimatedCostPct=(entry/bid-1)+(2*config.commissionBps+(exchangeBps??(market==='US'?2*config.fxSpreadBps:0))+(market==='US'||signal.type==='ETF'?0:config.taxBps))/10000;
 const costBuffer=signal.type==='주식'||signal.leveraged?2:1.25;
 const allowed=riskPct<=.025&&(signal.type==='주식'?2*riskPct>=estimatedCostPct*costBuffer:2*riskPct>estimatedCostPct*costBuffer);
 return{allowed,reason:allowed?'실제 호가·상품별 비용 여유 확인':'손절 거리 또는 목표 대비 왕복비용 '+costBuffer+'배 여유 부족',reference:entry,initialStop:stop,stop,riskPct,target,estimatedCostPct,costBuffer};
}
// Track only post-fill native prices. Order creation prices can precede a fill.
export function stalledStock(p,q,now,m){
 const t=p.tacticalIntraday;
 if((p.type!=='주식'&&!t.leveraged)||t.direction!=='UP'||!Number.isFinite(p.entryTime))return false;
 const deadline=p.entryTime+5*MIN;
 const track=t.momentum5??={deadline,high:null};
 if(q.time>=p.entryTime&&q.time<=track.deadline&&q.time<=now)
  track.high=Math.max(track.high??0,q.price);
 if(now<track.deadline||q.time<track.deadline)return false;
 if(track.failed==null){
  track.reference=p.entryUsd??p.entryPrice;
  track.failed=track.high!=null&&track.high*1000<track.reference*1001;
  if(track.failed&&track.deadline===deadline&&now<deadline+5*MIN&&canWait(t,m,now,q.price)){
   track.deadline+=5*MIN;track.failed=null;track.extended=true;return false;
  }
 }
 return track.failed;
}
export function recordTacticalEntryPrice(p,o){
 if(o.tacticalIntraday?.entryPolicy!==TACTICAL_ENTRY_POLICY)return;
 const t=p.tacticalIntraday,entry=p.entryUsd??p.entryPrice,stop=t.initialStop??o.tacticalIntraday.initialStop??o.tacticalIntraday.stop;
 if(!Number.isFinite(entry)||!(entry>stop&&stop>0))return;
 t.initialStop=stop;t.reference=entry;t.riskPct=(entry-stop)/entry;t.target=entry+2*(entry-stop);t.stop=Math.max(t.stop,stop);
}
export function tacticalCash(s,quotes,now){
 const market=marketOf(s),rate=rateOf(s,now);if(!Number.isFinite(rate))return 0;const a=s.regimeAllocation,date=marketDate(now,market);if(!a?.signal?.ready||a.signalDate!==date)return 0;
 const start=Date.parse(regularOf(s)?.startTime);
 let equity=s.cash;const allocated={};
 for(const p of s.positions){
  const q=quotes.get(p.symbol);
  const value=tradeQuoteFresh(q,now,start)?q.price*p.quantity*rate:lastValueKrw(p);
  equity+=value;
  if(p.regimeAllocation)allocated[p.symbol]=(allocated[p.symbol]??0)+value;
 }
 const weights=Object.values(a.weights??{});if(weights.some(w=>!Number.isFinite(w)||w<0)||weights.reduce((n,w)=>n+w,0)>1.000001)return 0;
 const gap=Object.entries(a.weights??{}).reduce((n,[symbol,w])=>n+Math.max(0,equity*w-(allocated[symbol]??0)),0),fee=((s.paperModel.config.commissionBps??0)+(market==='US'?s.paperModel.config.fxSpreadBps??0:0))/10000;
 let allocationReserved=0,otherReserved=0;for(const o of s.paperOrders.filter(o=>active(o)&&o.side==='BUY')){const n=Math.ceil(o.limitPrice*rate*(o.quantity-o.filledQuantity)*(1+fee));if(o.regimeAllocation)allocationReserved+=n;else otherReserved+=n;}
 return Math.max(0,Math.floor(s.cash-Math.max(gap,allocationReserved)-otherReserved));
}
const KR_SCOPE='KOSPI+KOSDAQ-common-v1';
async function loadKoreanUniverse(s,date,client){
 if(s.universe?.date===date&&s.universe.scope===KR_SCOPE)return;
 const stocks=new Map();
 for(const exchange of ['KOSPI','KOSDAQ']){
  const rows=await client.get('stocks/all',{market:exchange,status:'ACTIVE'},true);
  if(!Array.isArray(rows)||!rows.length)throw Error(exchange+' 종목 목록 부족');
  for(const x of rows){
   if(x.securityType!=='STOCK'||x.isCommonShare===false||!x.name||!x.symbol||stocks.has(x.symbol))continue;
   stocks.set(x.symbol,{symbol:x.symbol,name:x.name,type:'주식',exchange});
  }
 }
 s.universe={date,scope:KR_SCOPE,stocks:[...stocks.values()]};
}
function koreanRankings(s,rank,date){
 if(!Array.isArray(rank?.rankings))return rank;
 const symbols=new Set(s.universe?.date===date&&s.universe.scope===KR_SCOPE?s.universe.stocks.map(x=>x.symbol):[]);
 return {...rank,rankings:rank.rankings.filter(x=>symbols.has(x.symbol))};
}
export async function prepareTacticalScan(s,slot,client,{now,start,end,quotes}){
 if(!tacticalEnabled(s))return;syncTacticalEntryPolicy(s,now);const market=marketOf(s),currency=currencyOf(s),benchmark=benchmarkOf(s),inverse=inverseOf(s);const a=s.tacticalIntraday,date=slot.date;a.checkedAt=now;
 if(a.date!==date){a.date=date;a.signals={};a.opening={};a.usedSignals={};a.market=null;a.decisions=[];a.cursor=0;a.breakoutCursor=0;a.earlyCursor=0;}
 if(slot.manual||slot.event)return;
 const runner=a.model===MODEL&&!!s.scalpLedger;
 const early=runner&&now<start+35*MIN;
 if(runner){
  a.runnerVersion=RUNNER;
  s.scalpLedger.tacticalIntraday.batchBars={};
  s.runnerMetrics={};
  s.runnerRank=null;
 }
 const observeClose=runner&&now>=end-30*MIN;
 if(observeClose)a.signals={};
 if(now<start+(runner?15:35)*MIN||now>=end-(runner?5:30)*MIN){a.status=runner?'신규 모델 · 개장 15분부터 마감 30분 전까지':'단타 신규 진입 시간 외 · 개장35분~마감30분 전';return;}
 const charts=new Map();
 let chartPaused=false;
 const stats=runner?(a.barScan={time:now,stocks:0,ready:0,requested:0,held:0,etfs:0}):null;
 async function read(symbol){
  if(!runner)return legacyRead(symbol);
  if(charts.has(symbol))return charts.get(symbol);
  if(chartPaused)return null;
  if(Date.now()-now>=15000){stats.timedOut=true;return null;}
  stats.requested++;
  charts.set(symbol,null);
  let series;
  try{
   series=client.rankedMinuteChart?await client.rankedMinuteChart(symbol):
    await client.get('candles',{symbol,interval:'1m',count:61,adjusted:false});
  }catch(e){
   if(e.status===429){
    stats.issue=e.code==='chart-queue-timeout'?'분봉 대기 시간 초과':'분봉 호출 제한';
    stats.retryAfter=Number.isFinite(e.retryAfter)?e.retryAfter:null;
    if(symbol===benchmark||market!=='KR')throw e;
    // Keep fresh results already acquired, but send nothing else in this sweep.
    chartPaused=true;
    return null;
   }
   if([401,403].includes(e.status))throw e;
   return null;
  }
  const at=Date.now();
  observeCandles(s,symbol,series,{now:at,start,currency});
  if(early&&Array.isArray(series?.candles)&&series.candles.every(c=>c.volume!=null&&c.volume!==''))
   s.runnerMetrics[symbol]=openingMetrics(rowsOf(series,start,at,currency),at);
  charts.set(symbol,series);
  return series;
 }
 async function prefetch(symbols){
  const unique=[...new Set(symbols)];
  for(let i=0;i<unique.length;i+=4){
   const group=await Promise.allSettled(unique.slice(i,i+4).map(read));
   const failed=group.find(r=>r.status==='rejected');
   if(failed)throw failed.reason;
   if(chartPaused)break;
  }
 }
 async function legacyRead(symbol){const state=s.adaptiveStrategy,bucket=Math.floor(Date.now()/(5*MIN));if(!state)return null;if(state.readBudget?.bucket!==bucket)state.readBudget={bucket,used:0,startedAt:Date.now()};if(state.readBudget.used>=12||Date.now()-state.readBudget.startedAt>=15000)return null;state.readBudget.used++;const series=await client.get('candles',{symbol,interval:'1m',count:61,adjusted:false},true);observeCandles(s,symbol,series,{now:Date.now(),start,currency});
  if(early&&Array.isArray(series?.candles)&&series.candles.every(c=>c.volume!=null&&c.volume!==''))s.runnerMetrics[symbol]=openingMetrics(rowsOf(series,start,Date.now(),currency),Date.now());
  return series;}
 try{
  const marketSeries=await read(benchmark),time=Date.now(),m=technicalIndicators(marketSeries,{now:time,start,currency}),previous=s.regimeAllocation.assets?.[benchmark]?.at(-1)?.close;
  const assessment=tacticalMarketAssessment(m,previous),direction=assessment.direction,good=!!direction;
  const prior=a.market;
  const aligned=p=>good&&p?.good&&p.direction===direction&&p.start===start&&m.barTime>p.barTime;
  const fiveMinute=p=>!!(aligned(p)&&time-p.time>=4*MIN&&time-p.time<=8*MIN);
  const confirmed=runner?!!(aligned(prior)&&m.barTime-prior.barTime===MIN&&m.barTime===Math.floor(time/MIN)*MIN):fiveMinute(prior);
  if(runner&&!slot.minuteEntry){
   a.scalpConfirmed=fiveMinute(a.lastRegularMarket??prior);
   a.lastRegularMarket={good,direction,start,time,barTime:m.barTime};
  }
  const benchmarkRows=rowsOf(marketSeries,start,time,currency);
  const return5=benchmarkRows.length>=6&&benchmarkRows.at(-1).time-benchmarkRows.at(-6).time===5*MIN
   ?100*(benchmarkRows.at(-1).close/benchmarkRows.at(-6).close-1):null;
  a.market={...assessment,return5,start,time,barTime:m.barTime??null,benchmark,direction,good,confirmed,reason:confirmed?(direction==='DOWN'?'하락·인버스 단타 조건 2회 확인':'상승·주식 단타 조건 2회 확인'):good?'새 완료봉 두 번째 시장 확인 대기':assessment.reason};
  a.status=a.market.reason;
  // Refresh held stock bars too; exits are managed by the monitor even if new entry is blocked.
  const held=[...s.positions.filter(isTactical),...(s.scalpLedger?.positions??[])];const heldSymbols=[...new Set(held.map(p=>p.symbol))];
  if(runner){stats.held=heldSymbols.length;await prefetch(heldSymbols);}
  else for(const symbol of heldSymbols.slice(0,6))await read(symbol);
  if(mainEntryPolicy(s)?.policy==='allocation-only'){a.signals={};a.status='자산배분 단독 · 기존 모멘텀 보유 청산 감시';return;}
  const independent=market==='KR'&&m.status==='ready';
  const indexRows=(independent||runner)?rowsOf(marketSeries,start,time,currency):[];
  if(early){
   const benchmarkBar=s.runnerMetrics[benchmark];
   if(!benchmarkBar){a.status='장 초반 지수 15개 연속 완료봉 대기';return;}
   a.market.barTime=benchmarkBar.barTime;
   a.status='장 초반 상대강도·눌림 감시';
  }
  if(!good&&!independent&&!early&&!runner)return;
  if(runner&&!early&&m.status!=='ready')return;
  let listed=false;
  if(market==='KR'&&(direction==='UP'||independent||early)){
   try{await loadKoreanUniverse(s,date,client);listed=true;}
   catch(e){if(direction!=='DOWN'||e.status===401||e.status===429)throw e;}
  }
  if((direction==='UP'||early||runner)&&market==='US'&&s.universe?.date!==date){const listed=[];for(const exchange of ['NASDAQ','NYSE','AMEX']){const rows=await client.get('stocks/all',{market:exchange,status:'ACTIVE'},true);if(!Array.isArray(rows))throw Error('종목 목록 부족');listed.push(...rows);}s.universe={date,stocks:[...new Map(listed.filter(x=>x.securityType==='STOCK'&&x.isCommonShare!==false&&x.name).map(x=>[x.symbol,{symbol:x.symbol,name:x.name,type:'주식'}])).values()]};}
  const rank=await client.get('rankings',{type:'MARKET_TRADING_AMOUNT',marketCountry:market,duration:'realtime',count:100},true);updateLiquidityRankings(s,listed?koreanRankings(s,rank,date):rank,{market,now:Date.now(),start});
  let candidates=(s.universe?.stocks??[]).filter(x=>x.type==='주식'&&Number.isInteger(s.liquiditySnapshot?.entries?.[x.symbol]?.rank)&&s.liquiditySnapshot.entries[x.symbol].rank<=30&&(!s.positions.some(p=>p.symbol===x.symbol)||(s.scalpLedger&&!s.scalpLedger.positions.some(p=>p.symbol===x.symbol)))).sort((a,b)=>s.liquiditySnapshot.entries[a.symbol].rank-s.liquiditySnapshot.entries[b.symbol].rank);
  const stocks=(early||(independent&&listed)||(runner&&market==='US'))?candidates:[];
  if(direction==='DOWN'){
   let info;
   try{info=await client.get('stocks',{symbols:inverse},true);}
   catch(e){if(!independent||e.status===401||e.status===429)throw e;}
   const r=info?.find(x=>x.symbol===inverse);candidates=r?.status==='ACTIVE'&&r.currency===currency&&String(r.securityType).includes('ETF')&&Number(r.leverageFactor)===-1?[{symbol:inverse,name:r.name,type:'ETF',inverse:{version:a.version},factor:-1,metadataAt:Date.now()}]:[];if(!candidates.length){delete a.signals[inverse];decision(s,inverse,'metadata','당일 활성·통화·공식1배 인버스 확인 실패',Date.now());}}
  const pool=direction==='UP'?candidates:stocks;
  const cursor=early?'earlyCursor':direction==='UP'?'cursor':'breakoutCursor';
  const chosen=runner?pool.slice(0,30):Array.from({length:Math.min(4,pool.length)},(_,i)=>pool[((a[cursor]??0)+i)%pool.length]);
  a[cursor]=((a[cursor]??0)+chosen.length)%Math.max(1,pool.length);
  if(direction==='DOWN')chosen.unshift(...candidates);
  if(runner&&Array.isArray(rank?.rankings)){
   const etfs=rank.rankings.slice(0,30).filter(x=>longEtfs[market].includes(x.symbol)&&!s.positions.some(p=>p.symbol===x.symbol));
   if(etfs.length){
    const temp={liquidityPolicy:s.liquidityPolicy};
    updateLiquidityRankings(temp,rank,{market,now:Date.now(),start});
    s.runnerRank=temp.liquiditySnapshot;
    let info;
    try{info=await client.get('stocks',{symbols:etfs.map(x=>x.symbol).join(',')},true);}
    catch(e){if(e.status===401||e.status===429)throw e;}
    for(const x of etfs){
     const r=Array.isArray(info)&&info.find(y=>y.symbol===x.symbol);
     if(!longEquityETF(r,market)||!s.runnerRank?.entries?.[x.symbol])continue;
     chosen.push({symbol:r.symbol,name:r.name,type:'ETF',factor:Number(r.leverageFactor),metadataAt:Date.now(),leveraged:true});
    }
   }
  }
  if(chosen.length){const prices=await client.get('prices',{symbols:chosen.map(x=>x.symbol).join(',')},true);for(const q of prices??[]){const stamp=Date.parse(q.timestamp),price=Number(q.lastPrice);if(q.currency===currency&&Number.isFinite(price)&&(market==='US'||Number.isSafeInteger(price))&&price>0&&Number.isFinite(stamp))quotes.set(q.symbol,{price,time:stamp});}}
  if(runner){
   stats.stocks=chosen.filter(x=>x.type==='주식').length;
   stats.etfs=chosen.length-stats.stocks;
   await prefetch(chosen.map(x=>x.symbol));
  }
  for(const stock of chosen){const series=await read(stock.symbol);if(!series){delete a.signals[stock.symbol];decision(s,stock.symbol,'data','분봉 조회 예산/자료 부족',Date.now());continue;}const now=Date.now(),rows=rowsOf(series,start,now,currency),opening=rows.filter(r=>r.time<=start+15*MIN);if(opening.length===15&&opening.every((r,i)=>r.time===start+(i+1)*MIN))a.opening[stock.symbol]={start,high:Math.max(...opening.map(r=>r.high)),low:Math.min(...opening.map(r=>r.low)),open:opening[0].open,close:opening.at(-1).close};
   const indicators=early?(s.runnerMetrics[stock.symbol]??{status:'insufficient'}):technicalIndicators(series,{start,now,currency}),setup=early?{reasons:['장 초반 상승 동력 대기']}:tacticalSetup(indicators,rows,{start,now,opening:a.opening[stock.symbol]});
   if(runner&&stock.type==='주식'&&indicators.status==='ready'&&indicators.barTime===a.market.barTime)stats.ready++;
   if(runner&&!early&&stock.type==='주식'&&indicators.status==='ready'){
    s.scalpLedger.tacticalIntraday.batchBars[stock.symbol]={m:indicators,setup,scalp:scalpEntry(indicators,rows)};
   }
   if(observeClose)continue;
   // US stocks outside an uptrend are observations for the shared minute
   // monitor only. Keep the original main-model direction requirement.
   if(runner&&market==='US'&&!early&&direction!=='UP'&&stock.type==='주식'){
    delete a.signals[stock.symbol];continue;
   }
   const canBreak=independent&&stock.type==='주식';
   const breakout=canBreak?confirmedBreakout(indicators,rows,indexRows,now,2):null;
   const onlyBreak=canBreak&&direction!=='UP';
   const extra=runner&&(early||stock.leveraged);
   const signal=extra?runnerSignal(indicators,rows,indexRows,now,{early,leveraged:!!stock.leveraged}):breakout??(onlyBreak?null:setup.signal);
   const scalp=signal?scalpEntry(indicators,rows):null,wait=signal&&!breakout&&!extra?scalpCheck(direction,scalp):null;
   const reason=extra?(early?'장 초반 ':'')+(stock.leveraged?'레버리지 ETF':'주식')+(signal&&scalp?.firm?' · '+signal.kind:' · 상대강도·거래량·추세 대기'):breakout?'독립 신고가 돌파 · 거래량·상대강도·2봉 유지 확인':onlyBreak?'독립 돌파 조건 대기':!signal?setup.reasons.join(' · '):market==='KR'&&wait?wait:'진입 신호 '+signal.kind+(market==='US'?' · 초단타 비교 '+(wait??'통과'):' · 초단타 조건 통과');
   decision(s,stock.symbol,'signal',reason,now,{runnerOnly:!!extra,breakout:breakout?.breakout,scalp,scalpWait:wait,adx14:setup.adx14??null,rvol:setup.rvol??null,return5:setup.return5??null,indicatorStatus:indicators.status,indicatorReason:indicators.reason??null,completedBars:indicators.bars??null,receivedBars:rows.length,latestCompletedBar:rows.at(-1)?.time??null});if(!signal||(market==='KR'&&wait)||extra&&!scalp?.firm){delete a.signals[stock.symbol];continue;}
   if(stock.type==='주식')await prepareMainEntryDaily(s,stock.symbol,client,date,now);
   const warnings=await client.get('stocks/'+stock.symbol+'/warnings',{},true),limits=market==='US'?{lowerLimitPrice:1e-9,upperLimitPrice:Number.MAX_VALUE,timestamp:new Date(Date.now()).toISOString()}:await client.get('price-limits',{symbol:stock.symbol},true);if(!Array.isArray(warnings)||warnings.length||!(Number(limits?.lowerLimitPrice)>0)||!(Number(limits?.upperLimitPrice)>Number(limits.lowerLimitPrice))){delete a.signals[stock.symbol];decision(s,stock.symbol,'eligibility','경고/가격제한 확인 실패',now);continue;}
   a.signals[stock.symbol]={...stock,...signal,...(runner&&!extra&&stock.type==='주식'&&!breakout?{candidate:runnerSignal(indicators,rows,indexRows,now,{standard:true})}:{}),scalp,direction:extra||breakout?'UP':direction,lower:Number(limits.lowerLimitPrice),upper:Number(limits.upperLimitPrice),eligibilityAt:Date.parse(limits.timestamp),start};
  }
  if(observeClose){a.status='신규 진입 종료 · 마감 전 분봉 감시';return;}
  const latestDecision=a.decisions?.at(-1);a.status=confirmed?(direction==='DOWN'?'하락장 · 1배 인버스 추세/돌파/눌림 감시':(market==='KR'?'상승장 · 코스피·코스닥 통합 거래대금 상위 30 보통주 감시':'상승장 · 주식 상위30 추세/돌파/눌림 감시'))+(latestDecision&&latestDecision.time>=time?' · '+latestDecision.symbol+' '+latestDecision.reason:''):a.market.reason;
  if(early)a.status='개장 15~35분 · 주식·레버리지 ETF 상대강도 감시';
  if(independent&&listed)a.status+=' · 시장 방향 무관 돌파 감시';
 }catch(e){if(stats){stats.failed=true;stats.issue??=e.status===403?'접근 거절':e.status===429?'시세 호출 제한':'자료 조회 오류';}if(e.status===401)throw e;for(const [symbol,g] of Object.entries(a.signals))if(g.kind===BREAKOUT||g.runner===RUNNER)delete a.signals[symbol];a.market={...(a.market??{}),confirmed:false,reason:'단타 자료 조회 지연 · 신규 매수 보류'};a.status=(stats?.issue??'단타 자료 조회 지연')+' · 신규 매수 보류';}
}
import {conversionBps} from './scalp-wallet.mjs';
import {BOX,OPENING,openingAllowed,openingPairs} from './scalp-direction.mjs';
export function tacticalOrderAllowed(s,o,q,now){
 if(!tacticalEnabled(s)||!isTactical(o))return false;const market=marketOf(s),a=s.tacticalIntraday,g=a.signals[o.symbol],d=marketDate(now,market),r=regularOf(s),end=Date.parse(r?.singlePriceAuctionStartTime??r?.endTime);
 if(s.minuteScalp&&o.side==='BUY'&&o.type==='주식'&&o.tacticalIntraday.qualityVersion!==2)return false;
 if(o.tacticalIntraday.kind===OPENING||o.tacticalIntraday.kind===BOX)return openingAllowed(s,o,q,now,Date.parse(r?.startTime),end);
 const leveraged=g?.type==='ETF'&&g.leveraged&&longEtfs[market].includes(g.symbol)&&g.factor>1&&g.factor<=(market==='US'?3:2)&&
  g.metadataAt<=now+3000&&now-g.metadataAt<=2*MIN&&s.runnerRank?.entries?.[g.symbol]?.rank<=30;
 const extra=g?.runner===RUNNER&&g.model===MODEL&&a.model===MODEL&&a.runnerVersion===RUNNER&&!!s.scalpLedger&&
  g.independent&&g.direction==='UP'&&g.excess>=.3&&now>=g.start+15*MIN&&now<end-30*MIN&&
  (leveraged||g.type==='주식'&&g.early&&now<g.start+35*MIN);
 if((g?.leveraged||g?.early)&&(!extra||!g.scalp?.firm))return false;
 const minute=g?.kind==='MINUTE_TREND'&&s.minuteScalp===true&&g.type==='주식'&&g.direction==='UP'&&
  g.independent&&g.scalp?.firm&&g.scalp.rvol>=.8&&g.return5>=.1&&g.barTime===g.metrics?.barTime&&
  now>=g.barTime&&now-g.barTime<MIN&&(!o.tacticalIntraday.barTime||o.tacticalIntraday.barTime===g.barTime)&&
  now>=g.start+35*MIN&&now<end-30*MIN;
 if(g?.kind==='MINUTE_TREND'&&!minute)return false;
 const independent=minute||extra||market==='KR'&&g?.kind===BREAKOUT&&g.type==='주식'&&g.direction==='UP'&&g.breakout?.delay===2&&
  g.barTime===a.market?.barTime&&g.barTime===g.breakout.triggerTime+2*MIN&&q?.price>g.breakout.priorHigh&&q.price>=g.breakout.triggerClose&&
  now>=g.start+35*MIN&&now<end-30*MIN;
 if(g?.kind===BREAKOUT&&!independent)return false;
 if(g?.model===MODEL&&(now>=end-30*MIN||g.barTime!==a.market?.barTime||now-g.barTime>2*MIN||now<g.barTime||o.tacticalIntraday.barTime&&o.tacticalIntraday.barTime!==g.barTime))return false;
 return !!(a.date===d&&g&&(market!=='KR'||((independent||!scalpCheck(g.direction,g.scalp))&&now>=g.barTime&&now-g.barTime<=2*MIN&&(!o.tacticalIntraday.barTime||o.tacticalIntraday.barTime===g.barTime)))&&(independent||g.direction===a.market?.direction)&&(g.direction==='UP'&&(g.type==='주식'||extra&&leveraged)||g.direction==='DOWN'&&g.symbol===inverseOf(s)&&g.factor===-1&&g.metadataAt<=now+3000&&now-g.metadataAt<=6*MIN)&&g.start===Date.parse(r?.startTime)&&now>=g.time&&now-g.time<=6*MIN&&(independent||a.market?.confirmed)&&now>=a.market.time&&now-a.market.time<=6*MIN&&now<end-5*MIN&&tradeQuoteFresh(q,now,g.start)&&q.price>g.stop&&q.price<g.upper&&q.price>g.lower&&Math.abs(q.price/g.reference-1)<=.003&&now-g.eligibilityAt<=6*MIN&&g.eligibilityAt<=now+3000&&!(s.manualSaleBlocks?.[o.symbol]?.until>now)&&!(s.eventWatch?.blocks?.[o.symbol]?.until>now));
}
// Evaluate the remaining lot against its fee-inclusive KRW basis at the best bid.
// Execution still consumes real displayed depth and may fill in several passes.
function scalpBid(p,book,currency,now,start,netSale){
 const time=Date.parse(book?.timestamp);
 if(!(p.costKrw>0&&p.quantity>0&&book?.currency===currency&&time>=start&&time>=now-30000&&time<=now+3000))return null;
 const bid=Math.max(0,...(book.bids??[]).filter(l=>Number(l.volume)>=1).map(l=>Number(l.price)));
 const ask=Math.min(...(book.asks??[]).map(l=>Number(l.price)));
 if(!(Number.isFinite(ask)&&bid>0&&ask>=bid))return null;
 const net=netSale(p,bid);
 return {bid,net,basis:p.costKrw,time};
}
export function planTacticalOrders(s,{now,quotes,books,monitor,sessionKind,netSale}){
 if(!tacticalEnabled(s))return;syncTacticalEntryPolicy(s,now);const market=marketOf(s),currency=currencyOf(s),rate=rateOf(s,now),version=s.tacticalIntraday.version;const a=s.tacticalIntraday,r=regularOf(s),start=Date.parse(r?.startTime),end=Date.parse(r?.singlePriceAuctionStartTime??r?.endTime),regular=(!sessionKind||sessionKind==='REGULAR')&&now>=start&&now<end;
 const fresh=q=>tradeQuoteFresh(q,now,start);
 function sell(p,reason,goal,slice){for(const o of s.paperOrders.filter(o=>active(o)&&o.symbol===p.symbol&&o.side==='BUY')){o.status='CANCELED';o.note='단타 청산 우선';}if(s.paperOrders.some(o=>active(o)&&o.symbol===p.symbol&&o.side==='SELL'))return;const q=quotes.get(p.symbol);if(!fresh(q))return;s.nextPaperOrder++;s.paperOrders.push({id:'sim:'+market+':'+s.nextPaperOrder,symbol:p.symbol,name:p.name,type:p.type,side:'SELL',quantity:slice?.quantity??p.quantity,...(slice?{boxProfitStep:slice.step}:{}),filledQuantity:0,status:'PENDING',reference:q.price,limitPrice:slice?.bid??goal?.bid??q.price*.998,createdAt:now,expiresAt:now+5*MIN,executionStyle:'MARKETABLE_LIMIT',config:{...s.paperModel.config},strategyVersion:version,source:monitor?'monitor':'batch',reason,tacticalIntraday:{...structuredClone(p.tacticalIntraday),...(goal?{netGoal:goal}:{})}});}
 for(const o of s.paperOrders.filter(o=>active(o)&&o.side==='BUY'&&isTactical(o)))if(!regular||now>=end-5*MIN||!tacticalOrderAllowed(s,o,quotes.get(o.symbol),now)){o.status='CANCELED';o.note='단타 시장/신호/시간 재확인 실패';}
 for(const p of s.positions.filter(isTactical)){const q=quotes.get(p.symbol);if(!fresh(q))continue;const t=p.tacticalIntraday;t.high=Math.max(t.high??q.price,q.price);if((t.kind===OPENING||t.kind===BOX)&&s.minuteScalp){
   const label=t.primaryInverse?'하락장 1배 인버스':t.inverseTrial?'1배 인버스 비교':t.kind===BOX?'박스 돌파':openingPairs[t.pair??'KOSDAQ'].label;
   const bid=scalpBid(p,books.get(p.symbol),currency,now,start,netSale)?.bid;
   if(!regular||now>=t.exitAt||now>=end-5*MIN)sell(p,label+' 방향성 ETF 시간 청산');
   else if(t.stopTriggered||Math.min(bid??q.price,q.price)<=t.stop){
    t.stopTriggered=true;sell(p,label+(t.kind===BOX?' 0.7% 손절':' 방향성 ETF 변동성 손절'));
   }
   else if(market==='KR'&&s.boxEnabled&&t.kind===BOX&&!t.inverseTrial&&bid&&t.profitSignal){
    const {step,bar}=t.profitSignal;
    const quantity=Math.floor(p.quantity/(step===1?4:2));
    if(bar===Math.floor(now/MIN)*MIN&&step===(t.profitStage??0)+1&&quantity>0&&
      (step===2&&!t.primaryInverse||bid>t.reference*1.0013&&netSale({...p,quantity},bid)>Math.round(p.costKrw*quantity/p.quantity))){
     const reason=t.primaryInverse
      ?(step===1?' 지수 당일 VWAP 회복·거래량 증가 25% 익절':' 지수 저점 상승·고점 돌파 잔량 50% 익절')
      :(step===1?' 고점 정체·거래량 감소 25% 익절':' VWAP 하회·음봉 거래량 2배 잔량 50% 청산');
     sell(p,label+reason,null,{step,quantity,bid});
    }
   }
   continue;
  }
  if(t.high>=t.reference*(1+t.riskPct))t.stop=Math.max(t.stop,t.high*(1-t.riskPct));const m=s.runnerMetrics?.[p.symbol]??s.adaptiveStrategy?.assets?.[p.symbol]?.indicators;if(m?.status==='ready'&&now-m.asOf<=6*MIN&&m.barTime!==t.lastExitBar){t.lastExitBar=m.barTime;t.belowVwap=m.close<m.vwap?(t.belowVwap??0)+1:0;}
  const stalled=stalledStock(p,q,now,m);
  const adaptiveExit=reviewExit(t,m,q,now,t.runner===RUNNER||market==='KR'&&t.direction==='UP'&&p.type==='주식');
  const closing=!allowsCarry(s)&&(marketDate(p.entryTime,market)!==marketDate(now,market)||!regular||now>=end-5*MIN);
  const quote=closing||q.price<=t.stop||t.belowVwap>=2?null:scalpBid(p,books.get(p.symbol),currency,now,start,netSale);
  if(quote){
   const bps=(quote.net-quote.basis)*10000/quote.basis;
   const guard=profitGuard(t.profitGuard,bps,t.exitReview?.strength,t.direction==='DOWN'?25:10,t.model===MODEL);
   if(guard){
    t.profitGuard=guard;
    // Do not let a partial entry change the protected basis.
    for(const o of s.paperOrders)if(active(o)&&o.side==='BUY'&&o.symbol===p.symbol&&isTactical(o)){
     o.status='CANCELED';o.note='초단타 수익 보호 시작 · 매수 잔량 취소';
    }
   }
  }
  const goal=quote&&t.profitGuard?.reason?quote:null;
  const reason=closing?'단타 마감/이월 잔량 청산':q.price<=t.stop?'단타 고정/추적 손절':
   t.belowVwap>=2?'단타 VWAP 이탈 2회':goal?t.profitGuard.reason:
   t.profitGuard?null:stalled?(t.runner===RUNNER?'모멘텀 '+(t.momentum5?.extended?10:5)+'분간 매수가 대비 0.1% 상승 미달':'일반주식 단타 5분간 매수가 대비 0.1% 상승 미달'):adaptiveExit??(q.price>=t.target?'단타 2R 익절':null);
  if(reason)sell(p,reason,goal);
 }
 a.availableCash=tacticalCash(s,quotes,now);
 if(mainEntryPolicy(s)?.policy==='allocation-only')return;
 if(monitor||!regular||now<start+(a.model===MODEL?15:35)*MIN||now>=end-30*MIN||!a.market||s.positions.length>=20||s.paperOrders.some(o=>active(o)&&o.side==='SELL'&&fresh(quotes.get(o.symbol))))return;
 for(const g of Object.values(a.signals).sort((x,y)=>Number(x.kind===BREAKOUT)-Number(y.kind===BREAKOUT)||(market==='KR'?(y.scalp?.score??0)-(x.scalp?.score??0):0)||(s.liquiditySnapshot?.entries?.[x.symbol]?.rank??101)-(s.liquiditySnapshot?.entries?.[y.symbol]?.rank??101))){
  if(allowsCarry(s)&&a.barScan&&g.barTime!==Math.floor(now/MIN)*MIN)continue;
  if(!a.market.confirmed&&g.kind!==BREAKOUT&&!g.independent)continue;
  if(now<start+35*MIN&&!g.early)continue;
  if(s.positions.some(p=>p.symbol===g.symbol)||s.paperOrders.some(o=>active(o)&&o.symbol===g.symbol)||a.usedSignals[g.symbol]===g.barTime)continue;
  const scalpStock=s.minuteScalp&&g.type==='주식';
  if(scalpStock&&losingScalpToday(s.trades,g.symbol,start)){
   decision(s,g.symbol,'reentry','오늘 손실로 청산한 종목 · 다음 거래일까지 재진입 보류',now);continue;
  }
  if(scalpStock&&g.kind==='MINUTE_TREND'&&!(g.scalp?.advances>=2)){
   decision(s,g.symbol,'signal','최근 3분 중 2회 이상 종가 상승 대기',now);continue;
  }
  const lastSell=s.trades.findLast(t=>t.symbol===g.symbol&&t.side==='SELL');if(lastSell&&now-lastSell.time<(s.minuteScalp&&lastSell.realized>0?2:10)*MIN)continue;
  if(market==='KR'&&(!g.scalp||now-g.barTime>2*MIN)){decision(s,g.symbol,'order','초단타 완료봉 2분 초과 또는 새 분석 필요',now);delete a.signals[g.symbol];continue;}
  const q=quotes.get(g.symbol),book=books.get(g.symbol),probe={symbol:g.symbol,tacticalIntraday:{version}};if(!fresh(q)||!tacticalOrderAllowed(s,probe,q,now)||q.price*rate<1000){decision(s,g.symbol,'order','시세·방향·신호·가격 신선도 확인 실패',now);continue;}
  const budget=tacticalCash(s,quotes,now),config=s.paperModel.config,dip=g.kind==='MOMENTUM_DIP',cap=q.price*(1+config.limitBps/10000),limit=dip?q.price*(1-config.limitBps/10000):cap,stamp=Date.parse(book?.timestamp);if(book?.currency!==currency||!Number.isFinite(stamp)||now-stamp>30000||stamp>now+3000){decision(s,g.symbol,'book','최신 통화·호가 시각 확인 실패',now);continue;}
  const m=s.runnerMetrics?.[g.symbol]??s.adaptiveStrategy?.assets?.[g.symbol]?.indicators,askCapacity=(book.asks??[]).filter(x=>Number(x.price)<=cap).reduce((n,x)=>n+Math.max(0,Math.floor(Number(x.volume)*config.participationPct/100)-(s.liquidityUsage?.[g.symbol+':BUY:'+stamp+':'+Number(x.price)]?.quantity??0)),0);
  const bestBid=Math.max(...(book.bids??[]).map(x=>Number(x.price))),bidCapacity=(book.bids??[]).filter(x=>Number(x.price)>=bestBid*.998).reduce((n,x)=>n+Math.max(0,Math.floor(Number(x.volume)*config.participationPct/100)-(s.liquidityUsage?.[g.symbol+':SELL:'+stamp+':'+Number(x.price)]?.quantity??0)),0);
  const capacity=Math.min(Math.floor(budget/(limit*rate*(1+(config.commissionBps+(market==='US'?config.fxSpreadBps:0))/10000))),askCapacity,bidCapacity,Math.floor((m?.turnover5??0)*.01/limit),Math.floor((m?.turnover15??0)*.003/limit));
  const execution=tacticalExecutionPlan(g,config,market,limit,dip?limit*bestBid/q.price:bestBid,
    s.wallet?conversionBps(s,capacity*limit*rate*(1+config.commissionBps/10000)):null);
  let sizing;
  if(scalpStock){
   if(!execution.allowed){decision(s,g.symbol,'cost',execution.reason,now);continue;}
   const wait=scalpStockWait(market,g,execution.estimatedCostPct);
   if(wait){decision(s,g.symbol,'cost',wait,now,{estimatedCostPct:execution.estimatedCostPct});continue;}
   let equity=s.cash+s.peerValue,exposure=s.peerStocks;
   for(const p of s.positions){
    const quote=quotes.get(p.symbol);
    const value=tradeQuoteFresh(quote,now,start)?quote.price*p.quantity*rate:lastValueKrw(p);
    equity+=value;
    if(p.type==='주식')exposure+=value;
   }
   const fee=(config.commissionBps+Math.max(config.fxSpreadBps,s.wallet?.bps??0))/10000;
   for(const o of s.paperOrders)if(active(o)&&o.side==='BUY'&&o.type==='주식')
    exposure+=Math.ceil(o.limitPrice*rate*(o.quantity-o.filledQuantity)*(1+fee));
   sizing=scalpStockSize({equity,exposure,unit:limit*rate,fee,execution});
   if(!sizing){decision(s,g.symbol,'order','일반주 총액·종목 한도 또는 손절 위험 예산으로 1주 미달',now);continue;}
  }
  const desired=Math.min(capacity,sizing?.quantity??capacity);if(!(desired>0)){decision(s,g.symbol,'order',budget<=0?'배분 목표/예약금 제외 가용 현금 없음':'현금·호가 잔량·절대 거래대금 대비 주문 수량 부족',now);continue;}
  const liq=liquidityDecision(s,g,now,{book,quantity:desired,price:cap,requireBook:true});if(!liq.allowed){decision(s,g.symbol,'liquidity',liq.reason,now);continue;}
  if(!execution.allowed){decision(s,g.symbol,'cost',execution.reason,now,{estimatedCostPct:execution.estimatedCostPct??null});continue;}
  if((market==='KR'||market==='US')&&!s.minuteScalp&&a.model===MODEL&&g.model===MODEL){
   const stress=entryTickStress(market,g.type,execution,config);
   if(!stress.pass){
    decision(s,g.symbol,'cost','매수·매도 각 한 호가 불리할 때 목표 대비 비용 여유 부족',now,
     {estimatedCostPct:execution.estimatedCostPct,stressedCostPct:stress.stressedCostPct});
    continue;
   }
   execution.stressedCostPct=stress.stressedCostPct;
  }
  const quality=checkMainEntry(s,g,execution);
  if(!quality.pass){decision(s,g.symbol,'entry-quality',quality.reason,now,{excess:quality.excess??null,stressedCostPct:quality.stressedCostPct??null});continue;}
  if(mainEntryPolicy(s))execution.entryQuality={policy:mainEntryPolicy(s).policy,...quality};
  s.nextPaperOrder++;s.paperOrders.push({id:'sim:'+market+':'+s.nextPaperOrder,symbol:g.symbol,name:g.name,type:g.type,side:'BUY',quantity:desired,filledQuantity:0,status:'PENDING',reference:q.price,limitPrice:limit,createdAt:now,expiresAt:Math.min(now+config.ttlSeconds*1000,end-5*MIN,...(g.model===MODEL?[g.barTime+2*MIN]:[])),executionStyle:dip?'RESTING_ENTRY':'MARKETABLE_LIMIT',config:{...config},strategyVersion:version+':'+TACTICAL_ENTRY_POLICY+(g.runner===RUNNER?':'+RUNNER:g.model===MODEL?':'+MODEL:market==='KR'?':scalp-v1':''),source:'batch',reason:(g.model===MODEL?'모멘텀 '+(dip?'눌림 지정가':'즉시 지정가')+(Number.isFinite(g.momentum)?' · 최근 분봉 '+g.momentum.toFixed(2)+'% · 5분 '+g.recent.toFixed(2)+'%':'')+' · 순수익 0.5% 보호·강세 시 1% 이상 추적 · ':'초단타 순수익 0.5% 보호·강세 시 1% 목표 · ')+g.kind+' · '+(g.leveraged?'레버리지 ETF':g.early?'장 초반 주식':g.kind==='MINUTE_TREND'?'시장 독립 1분 추세':g.kind===BREAKOUT?'시장 독립 신고가 돌파':g.direction==='DOWN'?'하락장 1배 인버스':'상승장 주식')+'/VWAP/추세 · ATR 손절/'+(market==='KR'&&g.direction==='UP'?'거래량·봉 흐름 1.25~2R':'2R')+(allowsCarry(s)?' 청산/익일 보유 가능':' 청산/당일청산'),liquidity:liq,...(g.inverse?{inverse:g.inverse}:{}),tacticalIntraday:{version,...(scalpStock?{qualityVersion:2,sizing}:{}),entryPolicy:TACTICAL_ENTRY_POLICY,kind:g.kind,model:g.model,runner:g.runner,early:g.early,leveraged:g.leveraged,factor:g.factor,excess:g.excess,entryLow:g.entryLow,momentum:g.momentum,recent:g.recent,breakout:g.breakout,scalp:g.scalp,barTime:g.barTime,direction:g.direction,...execution,high:q.price},stagedEntry:{version:STAGED_ENTRY_VERSION,phase:'INITIAL',stage:1,approvedAt:now,capKrw:sizing?.budget??budget,spentKrw:0}});a.usedSignals[g.symbol]=g.barTime;decision(s,g.symbol,'order','시장·추세·비용·유동성 확인 · 매수 주문 생성',now);
  if(market==='KR'||g.runner===RUNNER)break;
 }
}
