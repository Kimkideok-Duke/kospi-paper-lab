import {liquidityRankDecision,liquidityDecision} from './liquidity-policy.mjs';
import { technicalIndicators } from './technical-indicators.mjs';
import { INDICATOR_VERSION, indicatorPlan, indicatorPurpose, manageIndicatorPosition } from './indicator-policy.mjs';
// Bounded, causal paper-only rules. All inputs come from existing reads.
export const ADAPTIVE_VERSION = 'adaptive-v1';
const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
const median=xs=>{const a=xs.filter(Number.isFinite).sort((a,b)=>a-b);return a.length?a[Math.floor(a.length/2)]:null;};
const change=(a,b)=>(a/b-1)*100;
export function enableAdaptive(state,now){
  if(state.domesticReversal?.enabled||state.usReversal?.enabled||state.adaptiveStrategy?.version===INDICATOR_VERSION)return false;
  if(state.adaptiveStrategy?.version===ADAPTIVE_VERSION)return false;
  state.adaptiveStrategy={version:ADAPTIVE_VERSION,enabled:true,appliedAt:now,session:null,samples:[],assets:{},volumeHistory:[],transitions:[]};
  for(const o of state.paperOrders??[])if(o.side==='BUY'&&['PENDING','PARTIAL_FILLED'].includes(o.status)){o.status='CANCELED';o.note='종목별 동적 전략 적용 후 재평가';}
  for(const p of state.positions){const entry=p.entryUsd??p.entryPrice??p.entry;if(entry>0)p.adaptive={version:ADAPTIVE_VERSION,appliedAt:now,originalEntry:entry,initialStopPrice:entry*.93,stopPrice:entry*.93,high:0,targetPrice:entry*1.05,mode:'WARMUP',observations:[]};}
  state.versions??=[];
  if(state.paperModel)state.paperModel.version=state.paperModel.code+':'+(state.versions.length+1)+':'+ADAPTIVE_VERSION;
  state.versions.push({id:state.paperModel?.version??ADAPTIVE_VERSION+':'+now,time:now,tradeCount:state.trades.length,rules:'종목별 변동성·거래량·추세 동적 기준; 손절선 하향 금지; 일손실 중단 유지; 추가매수 없음'});
  return true;
}
export function enableAdaptiveIndicators(state,market,now){
  if(state.adaptiveStrategy?.version===INDICATOR_VERSION)return false;
  const previous=state.adaptiveStrategy;
  state.adaptiveStrategy={version:INDICATOR_VERSION,enabled:true,overlay:true,market,appliedAt:now,session:null,samples:[],assets:{},volumeHistory:previous?.volumeHistory??[],transitions:[],decisions:[]};
  for(const o of state.paperOrders??[])if(o.side==='BUY'&&['PENDING','PARTIAL_FILLED'].includes(o.status)){o.status='CANCELED';o.note='종목별 보조지표 활성화 후 재평가';}
  for(const p of state.positions){const entry=market==='US'?p.entryUsd:p.entryPrice??p.entry;if(!(entry>0))continue;const stop=Math.max(entry*.93,p.adaptive?.stopPrice??0,p.adaptive?.trailingStop??0,p.reversal?.stopPrice??p.reversal?.temporaryStop??0,p.inverse?.stopPrice??0,p.directional?.stopPrice??0);p.adaptive={version:INDICATOR_VERSION,appliedAt:now,originalEntry:entry,initialStopPrice:stop,stopPrice:stop,high:0,targetPrice:null,observations:[]};}
  state.versions??=[];if(state.paperModel)state.paperModel.version=state.paperModel.code+':'+(state.versions.length+1)+':'+INDICATOR_VERSION;
  state.versions.push({id:state.paperModel?.version??INDICATOR_VERSION,time:now,tradeCount:state.trades.length,config:{...state.paperModel?.config},rules:'사용자 요청: 국내·미국 종목별 동적 보완 재활성화 · 완료1분봉 RSI14/EMA9·21/MACD12·26·9/볼린저20·2/ATR14/ADX14/스토캐스틱14·3/VWAP/RVOL/OBV · 기존 반등/지수/인버스·당일청산 유지 · 보호선 하향 금지 · 일손실 매수중지 재도입 없음'});return true;
}
export function adaptiveBuyPlan(state,stock,now){if(!state.adaptiveStrategy?.enabled)return null;return state.adaptiveStrategy?.version===INDICATOR_VERSION?indicatorPlan(state,stock.symbol,now,{purpose:indicatorPurpose(stock),type:stock.type}):adaptivePlan(state,stock.symbol,now);}
async function readIndicatorCandles(state,client,symbol,{now,start,currency}){
 const a=state.adaptiveStrategy,bucket=Math.floor(now/300000);if(a.readBudget?.bucket!==bucket)a.readBudget={bucket,used:0,startedAt:Date.now()};
 if(a.readBudget.used>=12||Date.now()-a.readBudget.startedAt>=15000)return false;a.readBudget.used++;
 try{const series=await client.get('candles',{symbol,interval:'1m',count:61,adjusted:false},true);observeCandles(state,symbol,series,{now:Date.now(),start,currency});return true;}catch{return false;}
}
export async function prepareAdaptiveCandidates(state,client,candidates,{now,start,currency,read=true}){
 if(state.adaptiveStrategy?.version!==INDICATOR_VERSION||!state.adaptiveStrategy.enabled)return candidates;
 const a=state.adaptiveStrategy,accepted=[];
 for(const c of candidates){
  const rank=liquidityRankDecision(state,c,Date.now());if(!rank.allowed){a.decisions.push({time:Date.now(),symbol:c.symbol,accepted:false,note:rank.reason,liquidity:rank});continue;}
  if(c.technicalSeries)observeCandles(state,c.symbol,c.technicalSeries,{now:Date.now(),start,currency});
  const cached=a.assets[c.symbol]?.indicators;if(read&&(!cached||now-cached.asOf>=300000))await readIndicatorCandles(state,client,c.symbol,{now:Date.now(),start,currency});
  const liquidity=liquidityDecision(state,c,Date.now());if(!liquidity.allowed){a.decisions.push({time:Date.now(),symbol:c.symbol,accepted:false,note:liquidity.reason,liquidity});continue;}
  const plan=adaptiveBuyPlan(state,c,Date.now());a.decisions.push({time:Date.now(),symbol:c.symbol,purpose:plan.purpose,accepted:plan.canBuy,note:plan.note,indicators:plan.indicators,liquidity});
  if(plan.canBuy){const {technicalSeries,...stock}=c;accepted.push({...stock,liquidity,indicatorEntry:plan,reason:c.reason+' · 보조지표 '+plan.mode+' 복합 확인'});}
 }
 a.decisions=a.decisions.slice(-100);return accepted;
}
export function observeMarket(state,{market,date,kind='REGULAR',start,now,quotes}){
  const a=state.adaptiveStrategy;if(!a?.enabled)return;
  const key=[market,date,kind,start].join(':');
  if(a.session!==key){a.session=key;a.market=market;a.date=date;a.kind=kind;a.start=start;a.samples=[];a.regime='WARMUP';a.pending=null;a.assets={};}
  if(now-(a.samples.at(-1)?.time??0)<240000)return;
  const benchmark=market==='US'?'SPY':'069500';
  const wanted=new Set([benchmark,...(state.positions??[]).map(p=>p.symbol),...quotes.keys()]);
  let count=0;
  const prices={};for(const symbol of wanted){const q=quotes.get(symbol);if(q&&q.time>=start&&q.time<=now+3000&&now-q.time<=90000&&q.price>0){prices[symbol]=q.price;count++;}if(count>=1500)break;}
  if(!count)return;
  if(a.samples.length&&now-a.samples.at(-1).time>420000){a.samples=[];a.regime='WARMUP';a.pending=null;}
  a.samples.push({time:now,prices});a.samples=a.samples.slice(-13);
  const old=a.samples.at(-4),last=a.samples.at(-1);
  if(a.directionBasis!=='BENCHMARK_15MIN'){a.regime='WARMUP';a.pending=null;}
  a.directionBasis='BENCHMARK_15MIN';a.benchmark=benchmark;
  a.direction=old?.prices[benchmark]>0&&last.prices[benchmark]>0?change(last.prices[benchmark],old.prices[benchmark]):null;
  const stocks=new Set((state.universe?.stocks??[]).filter(s=>s.type==='주식'||s.type==='STOCK'||s.type==='FOREIGN_STOCK').map(s=>s.symbol));
  const stockReturns=old?Object.keys(last.prices).filter(s=>stocks.has(s)&&old.prices[s]>0).map(s=>change(last.prices[s],old.prices[s])):[];
  a.breadth=stockReturns.length>=5?stockReturns.filter(v=>v>0).length/stockReturns.length:null;a.breadthBasis='CLASSIFIED_STOCKS_ONLY';
  const next=a.direction===null?'WARMUP':a.direction<-.5?'DOWN':a.direction>.3?'UP':'RANGE';
  if(next==='WARMUP'){a.regime='WARMUP';a.pending=null;}
  else if(next===a.regime)a.pending=null;
  else if(a.pending?.name===next){a.regime=next;a.pending=null;a.transitions.push({time:now,regime:next,direction:a.direction,breadth:a.breadth});a.transitions=a.transitions.slice(-100);}
  else a.pending={name:next,since:now};
  a.at=now;
}
export function observeCandles(state,symbol,series,{now,start,currency}){
  const a=state.adaptiveStrategy;if(!a?.enabled||a.start!==start)return;
  if(a.version===INDICATOR_VERSION){const indicators=technicalIndicators(series,{now,start,currency});a.assets[symbol]={...a.assets[symbol],at:now,indicatorStatus:indicators.status,indicatorReason:indicators.reason??null,indicators:indicators.status==='ready'?indicators:null};}
  const bars=(series?.candles??[]).filter(c=>c.currency===currency&&Date.parse(c.timestamp)>=start&&Date.parse(c.timestamp)<=now&&now-Date.parse(c.timestamp)<=65*60000&&Number(c.closePrice)>0&&Number(c.volume)>=0)
    .sort((x,y)=>Date.parse(x.timestamp)-Date.parse(y.timestamp));
  // Never combine gaps, duplicate bars or unfinished most-recent bars.
  const unique=[...new Map(bars.filter(c=>Date.parse(c.timestamp)<=now-60000).map(c=>[c.timestamp,c])).values()];
  const recent=unique.slice(-30);if(recent.length<15||now-Date.parse(recent.at(-1).timestamp)>180000)return;
  for(let i=1;i<recent.length;i++)if(Date.parse(recent[i].timestamp)-Date.parse(recent[i-1].timestamp)!==60000)return;
  const rets=recent.slice(1).map((c,i)=>change(Number(c.closePrice),Number(recent[i].closePrice)));
  const volatility=Math.sqrt(rets.reduce((s,r)=>s+r*r,0)/rets.length)*Math.sqrt(5);
  const direction=change(Number(recent.at(-1).closePrice),Number(recent.at(-15).closePrice));
  const volume=recent.slice(-5).reduce((s,c)=>s+Number(c.volume),0);
  const bucket=Math.floor((Date.parse(recent.at(-1).timestamp)-start)/300000);
  const historic=a.volumeHistory.filter(r=>r.symbol===symbol&&r.kind===a.kind&&r.bucket===bucket&&r.date<a.date).slice(-20);
  const historicalBase=historic.length>=3?median(historic.map(r=>r.volume)):null;
  const prior=recent.slice(-15,-5),localBase=prior.length===10?prior.reduce((s,c)=>s+Number(c.volume),0)/2:null;
  const base=historicalBase??localBase;
  const volumeRatio=base>0?volume/base:null;
  const volumeBasis=historicalBase!==null?'SAME_SESSION_TIME':'RECENT_10_MINUTES';
  a.assets[symbol]={...a.assets[symbol],at:now,barTime:Date.parse(recent.at(-1).timestamp),volatility,direction,volumeRatio,volumeBasis,bars:recent.length};
  const identity=r=>r.symbol===symbol&&r.kind===a.kind&&r.date===a.date&&r.bucket===bucket;
  if(!a.volumeHistory.some(identity))a.volumeHistory.push({symbol,kind:a.kind,date:a.date,bucket,volume});
  const oldestDate=new Date(now-35*86400000).toISOString().slice(0,10);
  a.volumeHistory=a.volumeHistory.filter(r=>r.date>=oldestDate).slice(-12000);
}
export async function observeHeldCandles(state,client,{now,start,currency}){
  const a=state.adaptiveStrategy;if(!a?.enabled)return;
  // Legacy: two reads. Indicator overlay: up to eight held symbols within twelve total new reads per five-minute bucket.
  const symbols=state.positions.map(p=>p.symbol).filter(s=>!a.assets[s]||now-a.assets[s].at>=600000)
    .sort((x,y)=>(a.assets[x]?.at??0)-(a.assets[y]?.at??0)).slice(0,a.version===INDICATOR_VERSION?8:2);
  for(const symbol of symbols){if(a.version===INDICATOR_VERSION){if(a.readBudget?.bucket===Math.floor(Date.now()/300000)&&a.readBudget.used>=12)break;await readIndicatorCandles(state,client,symbol,{now:Date.now(),start,currency});continue;}if(client.requests>=38)break;const series=await client.get('candles',{symbol,interval:'1m',count:61},true);observeCandles(state,symbol,series,{now:Date.now(),start,currency});}
}
function ownMetrics(a,symbol,now){
  const candle=a.assets[symbol];if(candle&&candle.at<=now+3000&&now-candle.at<=900000)return {...candle,basis:'MINUTE_CANDLES'};
  const rows=a.samples.filter(r=>r.prices[symbol]>0);
  if(rows.length<4)return null;
  const recent=rows.slice(-4);for(let i=1;i<recent.length;i++)if(recent[i].time-recent[i-1].time>420000)return null;
  const returns=recent.slice(1).map((r,i)=>change(r.prices[symbol],recent[i].prices[symbol]));
  return {volatility:Math.sqrt(returns.reduce((s,r)=>s+r*r,0)/returns.length),direction:change(recent.at(-1).prices[symbol],recent[0].prices[symbol]),volumeRatio:null,volumeBasis:'UNAVAILABLE',basis:'FIVE_MINUTE_QUOTES'};
}
export function adaptivePlan(state,symbol,now=Date.now()){
  const a=state.adaptiveStrategy;if(!a?.enabled)return null;
  if(a.version===INDICATOR_VERSION)return indicatorPlan(state,symbol,now);
  const own=ownMetrics(a,symbol,now),fresh=a.at<=now+3000&&now-a.at<=720000;
  const ready=fresh&&a.regime!=='WARMUP'&&!!own;
  const v=own?.volatility??null,d=own?.direction??null,vr=own?.volumeRatio??null;
  const mode=!ready?'WARMUP':d<-.5?'DOWN':vr!==null&&vr<.6?'THIN':v>.8?'VOLATILE':d>.3?'UP':'RANGE';
  const stopPct=ready?clamp(v*3,1.5,7):7;
  const targetPct=ready?clamp(v*(mode==='UP'?6:3),mode==='UP'?3:2,8):5;
  return {version:ADAPTIVE_VERSION,at:now,marketRegime:fresh?a.regime:'STALE',mode,...own,stopPct,targetPct,
    trailPct:ready?clamp(v*2,1,3):null,trailActivationPct:targetPct/2,
    minimumMomentumPct:ready?clamp(v*(mode==='UP'?.6:1),.15,.6):.6,
    maximumSpreadPct:mode==='THIN'||mode==='VOLATILE'?.2:.35,
    canBuy:ready&&a.regime!=='DOWN'&&!['DOWN','THIN'].includes(mode)&&vr!==null&&vr>=.8,
    note:!fresh?'시장 자료 만료':!own?'종목 자료 수집 중':a.regime==='WARMUP'?'시장 방향 확인 중':vr===null?'종목 거래량 확인 불가':mode};
}
export function adaptiveEntry(state,symbol,base,now=Date.now()){
  const plan=adaptivePlan(state,symbol,now);return plan?{...base,minimumMomentumPct:Math.max(base.minimumMomentumPct,plan.minimumMomentumPct),maximumSpreadPct:Math.min(base.maximumSpreadPct,plan.maximumSpreadPct),adaptive:plan}:base;
}
export function manageAdaptivePosition(state,p,q,{market,now}){
  if(state.adaptiveStrategy?.enabled&&state.adaptiveStrategy.version===INDICATOR_VERSION)return manageIndicatorPosition(state,p,q,{market,now});
  const plan=adaptivePlan(state,p.symbol,now);if(!plan)return null;
  const entry=market==='US'?p.entryUsd:p.entryPrice??p.entry;
  if(!(entry>0&&q.price>0))return null;
  let rule=p.adaptive;
  if(!rule){rule=p.adaptive={version:ADAPTIVE_VERSION,appliedAt:now,originalEntry:entry,initialStopPrice:entry*.93,stopPrice:entry*.93,high:q.price,targetPrice:entry*1.05,observations:[]};}
  const was=rule.mode;
  rule.high=Math.max(rule.high,q.price);
  rule.stopPrice=Math.max(rule.stopPrice,entry*(1-plan.stopPct/100),rule.initialStopPrice);
  if(plan.mode!=='WARMUP'){
    rule.targetPrice=entry*(1+plan.targetPct/100);
    if(change(rule.high,entry)>=plan.trailActivationPct)rule.trailingStop=Math.max(rule.trailingStop??0,rule.high*(1-plan.trailPct/100));
  }
  rule.mode=plan.mode;rule.marketRegime=plan.marketRegime;rule.lastEvaluatedAt=now;rule.plan=plan;
  if(was!==rule.mode){rule.observations.push({time:now,mode:rule.mode,stopPrice:rule.stopPrice,targetPrice:rule.targetPrice,plan});rule.observations=rule.observations.slice(-40);}
  if(q.price<=rule.stopPrice)return '종목별 동적 손절 기준 도달 (손절선 하향 금지)';
  if(rule.trailingStop&&q.price<=rule.trailingStop)return '종목별 추적 익절 보호선 도달';
  if(q.price>=rule.targetPrice)return '종목별 동적 목표가 익절 기준 도달';
  if(plan.mode==='DOWN'&&plan.direction<=-Math.max(.8,(plan.volatility??0)*2))return '종목별 단기 추세 약화로 보호 매도';
  if(['RANGE','THIN'].includes(plan.mode)&&now-rule.appliedAt>=45*60000&&Math.abs(change(q.price,entry))<.5)return '종목별 횡보 지속 45분으로 시간 청산';
  return {hold:true,target:rule.targetPrice};
}
export function adaptiveView(state,now){const a=state.adaptiveStrategy;return a?.enabled?{version:a.version,appliedAt:a.appliedAt,at:a.at??null,regime:now-(a.at??0)>720000?'STALE':a.regime,kind:a.kind??null,direction:a.direction??null,directionBasis:a.directionBasis??null,benchmark:a.benchmark??null,breadth:a.breadth??null,breadthBasis:a.breadthBasis??null,sampleCount:a.samples.length,overlay:!!a.overlay,indicatorDecisions:(a.decisions??[]).slice(-20),transitions:a.transitions.slice(-12),positions:state.positions.map(p=>({symbol:p.symbol,plan:adaptivePlan(state,p.symbol,now),rule:p.adaptive??null}))}:null;}
