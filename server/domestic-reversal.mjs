// Paper-only operating variant: consolidated Toss daily OHLC, never intraday daily bars.
export const REVERSAL_VERSION = 'kr-reversal-atr5-ma5-v1';
export const REVERSAL_ALLOCATION_VERSION = 'free-allocation-20-v1';
const active = o => ['PENDING','PARTIAL_FILLED'].includes(o.status);
export const reversalEnabled = s => s.domesticReversal?.enabled === true;
const dateOf = time => Number.isFinite(time) ? new Date(time+9*3600000).toISOString().slice(0,10) : null;
const clamp = n => Math.max(1,Math.min(20,n));

export function enableDomesticReversal(state, market, now) {
  if(market!=='KR')return false;
  if(state.domesticReversal?.version===REVERSAL_VERSION){
    const a=state.domesticReversal;
    if(a.allocationVersion===REVERSAL_ALLOCATION_VERSION)return false;
    // Allocation-only migration: never reinitialize frozen ATR, signals or the ledger.
    a.allocationVersion=REVERSAL_ALLOCATION_VERSION;a.allocationAppliedAt=now;
    if(state.capitalRisk){state.capitalRisk.maxPositions=20;state.capitalRisk.sizingLimits=false;}
    state.versions??=[];
    state.paperModel.version=state.paperModel.code+':'+(state.versions.length+1)+':'+REVERSAL_VERSION+':'+REVERSAL_ALLOCATION_VERSION;
    state.versions.push({id:state.paperModel.version,time:now,tradeCount:state.trades.length,
      baseline:state.cash+state.positions.reduce((s,p)=>s+p.price*p.quantity,0),
      rules:'국내 반등 전략 비중 수정 · 최대20종목 · 종목별50% 제한 해제 · 수수료/예약금 제외 가용 현금 · 확정ATR/기존 주문/거래/당일손실 기준 보존'});
    return true;
  }
  state.domesticReversal={enabled:true,version:REVERSAL_VERSION,allocationVersion:REVERSAL_ALLOCATION_VERSION,allocationAppliedAt:now,appliedAt:now,source:'TOSS_KRX_NXT_DAILY',assets:{},attempts:{},decisions:{}};
  if(state.capitalRisk){state.capitalRisk.maxPositions=20;state.capitalRisk.sizingLimits=false;}
  if(state.adaptiveStrategy)state.adaptiveStrategy.enabled=false;
  for(const o of state.paperOrders??[])if(active(o)&&(o.side==='BUY'||o.executionStyle==='RESTING_TAKE_PROFIT')){
    o.status='CANCELED';o.note='국내 반등 전략 교체: 이전 진입·목표가 주문 재평가';
  }
  for(const p of state.positions){
    // Until ATR is confirmed, retain protection without continuing old profit/trend rules.
    p.reversal={version:REVERSAL_VERSION,adoptedAt:now,temporaryStop:p.adaptive?.stopPrice??(p.entryPrice??p.entry)*.93};
    delete p.adaptive;
  }
  state.versions??=[];
  state.paperModel.version=state.paperModel.code+':'+(state.versions.length+1)+':'+REVERSAL_VERSION;
  state.versions.push({id:state.paperModel.version,time:now,tradeCount:state.trades.length,
    baseline:state.cash+state.positions.reduce((s,p)=>s+p.price*p.quantity,0),
    rules:'국내계좌 전체 반등 전략 교체 · 기존 원장 보존 · 전일 RSI5≤25/종가<SMA5 · ATR5×1(1~20%) · 전일 5일선 회복/5거래일 청산 · 최대20종목/비중 제한 없이 가용 현금 · 통합일봉 운영 변형(ETF 연구와 다름)'});
  return true;
}

export function dailyReversalMetrics(series, date, previousDate) {
  if(!previousDate||previousDate>=date||!Array.isArray(series?.candles))return null;
  const byDate=new Map();
  for(const c of series.candles){
    const d=String(c.timestamp).slice(0,10);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(d)||d>=date)continue;
    const row={date:d,open:Number(c.openPrice),high:Number(c.highPrice),low:Number(c.lowPrice),close:Number(c.closePrice),volume:Number(c.volume)};
    if(c.currency!=='KRW'||![row.open,row.high,row.low,row.close].every(n=>Number.isFinite(n)&&n>0)||!Number.isFinite(row.volume)||row.volume<0||row.high<Math.max(row.open,row.close,row.low)||row.low>Math.min(row.open,row.close))return null;
    if(byDate.has(d)&&JSON.stringify(byDate.get(d))!==JSON.stringify(row))return null;
    byDate.set(d,row);
  }
  const rows=[...byDate.values()].sort((a,b)=>a.date.localeCompare(b.date));
  if(rows.length<6||rows.at(-1).date!==previousDate)return null;
  const tail=rows.slice(-6);let gain=0,loss=0,tr=0;
  for(let i=1;i<6;i++){
    const delta=tail[i].close-tail[i-1].close;gain+=Math.max(0,delta);loss+=Math.max(0,-delta);
    tr+=Math.max(tail[i].high-tail[i].low,Math.abs(tail[i].high-tail[i-1].close),Math.abs(tail[i].low-tail[i-1].close));
  }
  return {asOf:date,lastDate:previousDate,dates:rows.map(r=>r.date),sampleDates:tail.map(r=>r.date),close:tail.at(-1).close,
    average:tail.slice(1).reduce((s,r)=>s+r.close,0)/5,rsi:loss===0?(gain?100:50):100-100/(1+gain/loss),atr:tr/5};
}

export function reversalMetrics(state,symbol,now){
  const a=state.domesticReversal,calendar=state.calendar?.result;
  const m=a?.assets[symbol],date=dateOf(now);
  const reference=a?.assets['069500'];
  return m?.asOf===date&&m.lastDate===calendar?.previousBusinessDay?.date&&reference?.asOf===date&&
    JSON.stringify(m.sampleDates)===JSON.stringify(reference.sampleDates)?m:null;
}

export async function refreshReversalDaily(state,client,date,now,{limit=20}={}){
  if(!reversalEnabled(state))return;
  const a=state.domesticReversal,previousDate=state.calendar?.result?.previousBusinessDay?.date;
  if(!previousDate)return;
  const held=new Set(state.positions.map(p=>p.symbol));
  const symbols=[...new Set(['069500',...held,...(state.universe?.stocks??[]).map(p=>p.symbol)])]
    .filter(s=>a.assets[s]?.asOf!==date&&now-(a.attempts[s]?.time??0)>=300000)
    .sort((x,y)=>(x==='069500'?-2:held.has(x)?-1:0)-(y==='069500'?-2:held.has(y)?-1:0)||(a.attempts[x]?.time??0)-(a.attempts[y]?.time??0)||x.localeCompare(y));
  let count=0;
  for(const symbol of symbols){
    if(count++>=limit||(client.requests??0)>=32)break;
    const series=await client.get('candles',{symbol,interval:'1d',count:40,adjusted:false,before:date+'T00:00:00+09:00'},true);
    const metrics=dailyReversalMetrics(series,date,previousDate);
    a.attempts[symbol]={time:now,status:metrics?'ready':'missing'};
    if(metrics)a.assets[symbol]={...metrics,checkedAt:now};
  }
  for(const p of state.positions)attachReversalPosition(state,p,now);
  a.lastRefresh=now;
}

function elapsedDays(state,from,now){
  const m=reversalMetrics(state,'069500',now),date=dateOf(from),today=dateOf(now);
  if(!m||!date||date>today)return null;
  return m.dates.filter(d=>d>date).length+(today>date?1:0);
}
export function reversalDecisionWindow(state,now){
  const day=state.calendar?.result?.today,regular=day?.integrated?.regularMarket;
  const start=Date.parse(regular?.startTime),end=Date.parse(regular?.singlePriceAuctionStartTime??regular?.endTime);
  return day?.date===dateOf(now)&&now>=start+31*60000&&now<Math.min(start+37*60000,end);
}
export function reversalCanEnter(state,symbol,now){
  if(!reversalDecisionWindow(state,now))return false;
  const m=reversalMetrics(state,symbol,now);
  if(!m||!(m.atr>0)||m.rsi>25||m.close>=m.average)return false;
  const stopped=state.trades.findLast(t=>t.symbol===symbol&&t.side==='SELL'&&t.reason?.includes('손절'));
  if(stopped){const elapsed=elapsedDays(state,stopped.time,now);if(elapsed===null||elapsed<=5)return false;}
  return true;
}
export function attachReversalPosition(state,p,now,atr=null){
  p.reversal??={version:REVERSAL_VERSION,adoptedAt:now};
  const r=p.reversal,entry=p.entryPrice??p.entry;
  if(!r.stopPct){
    const value=atr??reversalMetrics(state,p.symbol,now)?.atr;
    if(value>0&&entry>0){r.atr=value;r.stopPct=clamp(value/entry*100);r.stopPrice=entry*(1-r.stopPct/100);r.frozenAt=now;delete r.temporaryStop;}
  }else r.stopPrice=Math.max(r.stopPrice,entry*(1-r.stopPct/100));
  return r;
}
export function manageReversalPosition(state,p,q,now){
  const r=attachReversalPosition(state,p,now),stop=r.stopPrice??r.temporaryStop;
  if(q.price<=stop){r.stopTriggeredAt??=now;return r.exitReason='국내 반등 ATR5×1 손절'+(r.stopPrice?'':' (ATR 확인 전 기존 보호선)');}
  if(r.exitReason)return r.exitReason;
  const m=reversalMetrics(state,p.symbol,now),start=Date.parse(state.calendar?.result?.today?.integrated?.regularMarket?.startTime);
  // A missed decision is not replayed later in the session. Stops still run every monitor.
  if(m&&now>=start+31*60000&&now<start+37*60000){
    const elapsed=elapsedDays(state,p.entryTime??r.adoptedAt,now);
    if(m.close>=m.average)return r.exitReason='국내 반등 전일 종가 5일선 회복 청산';
    if(elapsed!==null&&elapsed>=5)return r.exitReason='국내 반등 최대 5거래일 보유 청산';
  }
  return null;
}
export function reversalView(state,now){
  if(!reversalEnabled(state))return null;
  const a=state.domesticReversal;
  return {version:a.version,appliedAt:a.appliedAt,source:a.source,scope:'국내계좌 전체 · 기존 코스피·ETF 대상',
    ready:Object.keys(a.assets).filter(s=>reversalMetrics(state,s,now)).length,total:state.universe?.stocks?.length??0,lastRefresh:a.lastRefresh??null,
    maxPositions:20,positionWeightPct:null,allocationVersion:a.allocationVersion,allocationAppliedAt:a.allocationAppliedAt,lastDecision:a.lastDecision??null,
    note:'통합 일봉 운영 변형 · 전체 종목 성과 미검증 · 당일 일봉 제외 · 자료 부족 시 신규 진입 보류'};
}
