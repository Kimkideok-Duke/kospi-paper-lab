import {activeOrder,executePaper} from './paper-model.mjs';
import {technicalIndicators} from './technical-indicators.mjs';
import {scalpEntry} from './scalp-entry.mjs';
import {liquidityDecision} from './liquidity-policy.mjs';
import {tradeQuoteFresh} from './quote-valuation.mjs';
import {rowsOf,tacticalSetup,isTactical,tacticalEnabled} from './tactical-intraday.mjs';
import {MODEL,RUNNER} from './momentum-entry.mjs';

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
 l.peer=p.delta;
 l.peerValue=p.positions.reduce((n,x)=>n+value(x),0);
 l.peerBusy=p.paperOrders.some(o=>activeOrder(o)&&o.side==='BUY'&&o.expiresAt>now);
}
const value=p=>p.valueKrw??Math.floor(p.price*p.quantity);
export function scalpSymbols(s,scan=false){
 const l=s.scalpLedger;
 if(!l)return [];
 return [...new Set([...l.positions,...l.paperOrders.filter(activeOrder),...(scan?Object.values(l.tacticalIntraday.signals):[])].map(p=>p.symbol))];
}
export function executeScalp(s,ctx){
 const l=s.scalpLedger;
 if(!l||ctx.sessionKind!=='REGULAR')return;
 if(!Number.isSafeInteger(l.peer))throw Error('단타 통합 현금 조회 필요');
 const cash=principal+l.peer+l.delta;
 if(!Number.isSafeInteger(cash)||cash<0)throw Error('통합 단타 현금 불일치');
 const market=ctx.market,a=s.regimeAllocation,t=l.tacticalIntraday;
 const state={...l,cash,minuteScalp:true,calendar:s.calendar,paperModel:s.paperModel,fx:ctx.fx,
  liquidityPolicy:s.liquidityPolicy,liquiditySnapshot:s.liquiditySnapshot,adaptiveStrategy:s.adaptiveStrategy,
  eventWatch:s.eventWatch,stagedEntryPolicy:s.stagedEntryPolicy,leverageInfo:s.leverageInfo,
  regimeAllocation:{enabled:true,version:a.version,market,signal:{ready:true},signalDate:s.calendar.result.today.date,weights:{},assets:{}}};
 if(t.minuteMetric&&t.signals[t.minuteMetric.symbol]?.kind==='MINUTE_TREND')
  state.runnerMetrics={[t.minuteMetric.symbol]:t.minuteMetric.metrics};
 const fills=executePaper(state,{...ctx,monitor:ctx.monitor||l.peerBusy});
 if(!Number.isSafeInteger(state.cash)||state.cash<0||fills.some(f=>!isTactical(f)))throw Error('단타 모의 체결 검증 실패');
 for(const f of fills){f.total+=l.peerValue;f.totalPnl=f.total-principal;}
 l.delta+=state.cash-cash;l.positions=state.positions;l.nextPaperOrder=state.nextPaperOrder;
 l.paperOrders=state.paperOrders.filter(o=>activeOrder(o));l.updatedAt=ctx.now;
 l.status=t.status;
}
export async function minuteScalp(s,client,{market,start,end,date,now,fx,load,peer}){
 const l=s.scalpLedger,t=l?.tacticalIntraday,minute=Math.floor(now/60000),budget=s.adaptiveStrategy?.readBudget;
 // Use only spare reads after the main five-minute scan. Never delay an existing scalp exit.
 if(!l||!t||s.tacticalIntraday?.model!==MODEL||!tacticalEnabled(s)||t.date!==date||t.minuteChecked===minute||
    now<start+35*60000||now>=end-30*60000||now%300000<15000||now%60000<5000||now%60000>50000||
    l.positions.length||l.paperOrders.some(activeOrder)||budget?.bucket!==Math.floor(now/300000)||budget.used>=12||
    s.liquiditySnapshot?.start!==start||s.liquiditySnapshot.status!=='ready'||s.universe?.date!==date||
    !s.liquidityPolicy?.enabled||s.adaptiveStrategy.start!==start||t.market?.start!==start||
    !Number.isFinite(t.market.time)||now<t.market.time||now-t.market.time>300000)return;
 t.minuteChecked=minute;
 const ranked=s.liquiditySnapshot.entries;
 const pool=(s.universe.stocks??[]).filter(x=>x.type==='주식'&&ranked[x.symbol]?.rank<=30)
  .sort((a,b)=>ranked[a.symbol].rank-ranked[b.symbol].rank);
 if(!pool.length)return;
 const stock=pool[(t.minuteCursor??0)%pool.length],{symbol}=stock;
 t.minuteCursor=((t.minuteCursor??0)+1)%pool.length;
 const note=reason=>{
  t.checkedAt=now;t.status='1분 추가 탐색 · '+reason;
  t.decisions=[...(t.decisions??[]),{time:now,symbol,phase:'minute',reason}].slice(-12);
 };
 const currency=market==='US'?'USD':'KRW';
 let g,quotes,book;
 try{
  budget.used++;
  const series=await client.get('candles',{symbol,interval:'1m',count:61,adjusted:false},true);
  const m=technicalIndicators(series,{now,start,currency}),rows=rowsOf(series,start,now,currency);
  if(m.status!=='ready'||m.barTime!==minute*60000)return note('최신 완료봉 대기');
  const setup=tacticalSetup(m,rows,{start,now}),scalp=scalpEntry(m,rows);
  if(!setup.signal||!(setup.return5>=.1&&scalp?.firm&&scalp.rvol>=.8))
   return note(setup.reasons[0]??'5분 상승률·거래량·양봉 상단 마감 대기');
  const liq=liquidityDecision({...s,runnerMetrics:{[symbol]:m}},stock,now);
  if(!liq.allowed)return note(liq.reason);
  const warnings=await client.get('stocks/'+symbol+'/warnings',{},true);
  if(!Array.isArray(warnings)||warnings.length)return note('종목 경고 확인 필요');
  const limits=market==='US'?{lowerLimitPrice:1e-9,upperLimitPrice:Number.MAX_VALUE,timestamp:new Date(now).toISOString()}:await client.get('price-limits',{symbol},true);
  const lower=Number(limits?.lowerLimitPrice),upper=Number(limits?.upperLimitPrice),eligibilityAt=Date.parse(limits?.timestamp);
  if(!(lower>0&&upper>lower&&Number.isFinite(eligibilityAt)))return note('가격 제한 확인 필요');
  syncPeer(s,await peer(),now);
  if(l.peerBusy)return note('다른 시장 매수 대기');
  quotes=await load(client,[symbol]);
  if(!tradeQuoteFresh(quotes.get(symbol),Date.now(),start))return note('최신 시세 대기');
  book=await client.get('orderbook',{symbol},true);
  g={...stock,...setup.signal,kind:'MINUTE_TREND',direction:'UP',independent:true,return5:setup.return5,scalp,start,lower,upper,eligibilityAt};
 }catch(e){
  if(e.status===401)throw e;
  return note('추가 자료 조회 지연');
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
 const both=[kr,us],cash=principal+kr.delta+us.delta;
 const merged=key=>both.flatMap((l,i)=>l[key].map(x=>({...x,market:i?'US':'KR'})));
 const positions=merged('positions').map(p=>({...p,value:value(p)}));
 const total=cash+positions.reduce((n,p)=>n+p.value,0);
 const trades=merged('trades').sort((a,b)=>b.time-a.time);
 return {enabled:true,principal,started:kr.started,cash,total,positions,orders:merged('paperOrders').filter(o=>activeOrder(o)&&o.expiresAt>Date.now()),
  trades,realized:trades.reduce((n,t)=>n+t.realized,0),markets:both.map(l=>({time:l.updatedAt,status:scalpStatus(l.tacticalIntraday),checkedAt:l.tacticalIntraday.checkedAt,decision:l.tacticalIntraday.decisions.at(-1)}))};
}

// Share observations only. Positions, fills, signal consumption and budgets are independent.
export function splitSignals(s,now){
 const l=s.scalpLedger;if(!l)return;
 const a=s.tacticalIntraday,t=l.tacticalIntraday;
 if(a.model!==MODEL)throw Error('모델 불일치');
 if(t.date!==a.date)t.usedSignals={};
 Object.assign(t,{date:a.date,market:structuredClone(a.market),checkedAt:a.checkedAt,status:scalpStatus(a),
  decisions:structuredClone(a.decisions.slice(-12)),signals:{}});
 for(const [symbol,g] of Object.entries(a.signals)){
  if(g.runner===RUNNER&&g.independent&&g.time>=a.checkedAt&&now-g.time<=120000)continue;
  if(g.model===MODEL||now-g.time>360000){delete a.signals[symbol];continue;}
  const {candidate,...original}=g;
  t.signals[symbol]=structuredClone(original);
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
