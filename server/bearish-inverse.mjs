import {normalizeCandle} from './chart-candles.mjs';
import {dailyReversalMetrics} from './domestic-reversal.mjs';
import {marketDate} from './strategy-policy.mjs';
export const INVERSE_VERSION='bearish-inverse-v1';
export const INVERSE_MARKETS=Object.freeze({KR:{symbol:'114800',benchmark:'069500',name:'KODEX 인버스',currency:'KRW'},US:{symbol:'SH',benchmark:'SPY',name:'ProShares Short S&P500',currency:'USD'}});
export const BULLISH_VERSION='bullish-index-v1';
export const BULLISH_MARKETS=Object.freeze({KR:{symbol:'069500',benchmark:'069500',name:'KODEX 200',currency:'KRW'},US:{symbol:'SPY',benchmark:'SPY',name:'SPDR S&P 500 ETF',currency:'USD'}});
export function bullishView(s,market){const a=s.bullishIndex;return {version:BULLISH_VERSION,...BULLISH_MARKETS[market],status:a?.status??'WAITING',checkedAt:a?.checkedAt??null,note:a?.note??'정규장 30분 자료 수집 대기',evidence:a?.evidence??null};}
export function inverseView(s,market){const a=s.bearishInverse;return {version:INVERSE_VERSION,...INVERSE_MARKETS[market],status:a?.status??'WAITING',checkedAt:a?.checkedAt??null,note:a?.note??'정규장 30분 자료 수집 대기',evidence:a?.evidence??null};}
const MIN=60000;
// Match quote/depth execution checks; completed candle boundaries stay strict.
const freshQuote=(q,now,start)=>q&&Number.isFinite(q.price)&&q.price>0&&Number.isFinite(q.time)&&q.time>=start&&now-q.time<=90000&&q.time<=now+3000;
const regularOf=(s,m)=>m==='KR'?s.calendar?.result?.today?.integrated?.regularMarket:s.calendar?.result?.today?.regularMarket;
const regularEnd=(s,m)=>{const r=regularOf(s,m);return Date.parse(r?.singlePriceAuctionStartTime??r?.endTime);};
export function inverseFrame(series,currency,now,start){
  const bars=new Map();for(const raw of series?.candles??[]){const c=normalizeCandle(raw,currency);if(c&&c.time>start&&c.time<=Math.floor(now/MIN)*MIN)bars.set(c.time,c);}
  const xs=[...bars.values()].sort((a,b)=>a.time-b.time).slice(-31);
  if(xs.length<31||now-xs.at(-1).time>90000||xs.some((c,i)=>i&&c.time-xs[i-1].time!==MIN))return null;
  const volume=xs.reduce((n,c)=>n+c.volume,0);if(!(volume>0))return null;
  return {momentum:(xs.at(-1).close/xs[0].close-1)*100,vwap:xs.reduce((n,c)=>n+c.close*c.volume,0)/volume,
    time:xs.at(-1).time,last:xs.at(-1).close,amount:xs.reduce((n,c)=>n+c.close*c.volume,0)};
}
export function bearishMarketActive(s,now,market){
  const a=s.bearishInverse,r=regularOf(s,market),start=Date.parse(r?.startTime),end=regularEnd(s,market);
  return a?.market===market&&a.status==='BEARISH'&&a.confirmed&&a.date===marketDate(now,market)&&now-a.checkedAt<=6*MIN&&now>=a.checkedAt&&now>=start&&now<end;
}
export function inverseCanEnter(s,symbol,now,market){
  if(!bearishMarketActive(s,now,market)||s.bearishInverse.symbol!==symbol||now>=regularEnd(s,market)-5*MIN)return false;
  const stopped=s.trades.findLast(t=>t.symbol===symbol&&t.side==='SELL'&&t.reason?.includes('손절'));
  return !stopped||now-stopped.time>=30*MIN;
}
export async function collectBearishInverse(s,client,{market,date,now,start,end,quotes,universe,bullish=false}){
  const config=(bullish?BULLISH_MARKETS:INVERSE_MARKETS)[market],key=bullish?'bullishIndex':'bearishInverse',version=bullish?BULLISH_VERSION:INVERSE_VERSION;
  if(now<start+31*MIN||now>=end-5*MIN)return null;
  const a=s[key]??={version,market,symbol:config.symbol,benchmark:config.benchmark,appliedAt:now,samples:[]};
  const fail=note=>{a.status='UNAVAILABLE';a.confirmed=false;a.checkedAt=now;a.note=note;return null;};
  try{
    const q=quotes.get(config.benchmark);
    if(!freshQuote(q,now,start))return fail('시장 최신 시세 확인 대기');
    const prev=s.calendar?.result?.previousBusinessDay?.date;
    const daily=async(symbol)=>{
      a.daily??={};let m=a.daily[symbol];if(m?.asOf===date&&m.lastDate===prev)return m;
      const response=await client.get('candles',{symbol,interval:'1d',count:40,before:date+(market==='US'?'T00:00:00Z':'T00:00:00+09:00'),adjusted:false},true);
      m=dailyReversalMetrics(response,date,prev,{market});if(m)a.daily[symbol]=m;return m;
    };
    const base=await daily(config.benchmark);
    const marketSeries=await client.get('candles',{symbol:config.benchmark,interval:'1m',count:61,adjusted:false},true);
    const frame=inverseFrame(marketSeries,config.currency,now,start);
    if(!base||!frame)return fail('시장 완료 일봉·연속 30분봉 자료 부족');
    const dayPct=(q.price/base.close-1)*100,bearish=bullish?dayPct>=.75&&frame.momentum>=.3&&q.price>frame.vwap:dayPct<=-.75&&frame.momentum<=-.3&&q.price<frame.vwap;
    const recovered=bullish?q.price<=frame.vwap&&frame.momentum<=0:q.price>=frame.vwap&&frame.momentum>=0;
    const sample={time:now,barTime:frame.time,bearish,recovered,dayPct,momentum:frame.momentum,vwap:frame.vwap,price:q.price};
    if(a.date!==date)a.samples=[];
    if(!a.samples.length||Math.floor(a.samples.at(-1).time/(5*MIN))!==Math.floor(now/(5*MIN)))a.samples.push(sample);
    a.samples=a.samples.slice(-3);a.date=date;a.checkedAt=now;a.evidence=sample;
    const last=a.samples.at(-1),previous=a.samples.at(-2),pair=previous&&last.time-previous.time>=4*MIN&&last.time-previous.time<=12*MIN&&last.barTime>previous.barTime;
    a.confirmed=Boolean(pair&&last.bearish&&previous.bearish);
    a.status=a.confirmed?(bullish?'BULLISH':'BEARISH'):pair&&last.recovered&&previous.recovered?(bullish?'WEAKENED':'RECOVERED'):bearish?'CONFIRMING':'CLEAR';
    a.note=bullish?(a.confirmed?'전일 대비 +0.75%·30분 +0.3%·30분 거래량 가중평균 위를 2회 확인':'상승 조건 2회 확인 대기 또는 조건 해제'):a.status==='BEARISH'?'전일 대비 −0.75%·30분 −0.3%·30분 거래량 가중평균 아래를 2회 확인':'하락 조건 2회 확인 대기 또는 조건 해제';
    if(!(bullish?bullishCanEnter(s,config.symbol,now,market):inverseCanEnter(s,config.symbol,now,market)))return null;
    if(s.positions.some(p=>p.symbol===config.symbol)||s.paperOrders?.some(o=>o.symbol===config.symbol&&['PENDING','PARTIAL_FILLED'].includes(o.status)))return null;
    const stock=universe.find(x=>x.symbol===config.symbol&&x.type==='ETF');
    const iq=quotes.get(config.symbol);if(!stock||!freshQuote(iq,now,start))return null;
    if(a.metadataDate!==date){
      const info=(await client.get('stocks',{symbols:config.symbol}))?.find(x=>x.symbol===config.symbol);
      if(!info||info.status!=='ACTIVE'||info.currency!==config.currency||!String(info.securityType).includes('ETF')||Number(info.leverageFactor)!==(bullish?1:-1))return fail(bullish?'활성 일반 1배 지수 ETF 정보 확인 대기':'활성 1배 인버스 ETF 정보 확인 대기');
      a.metadataDate=date;
    }
    const im=await daily(config.symbol);if(!im||!(im.atr>0))return null;
    const [book,warnings,limits,series]=await Promise.all([
      client.get('orderbook',{symbol:config.symbol}),client.get('stocks/'+config.symbol+'/warnings',{},true),
      market==='KR'?client.get('price-limits',{symbol:config.symbol},true):null,config.symbol===config.benchmark?null:client.get('candles',{symbol:config.symbol,interval:'1m',count:61,adjusted:false},true)]);
    const own=config.symbol===config.benchmark?frame:inverseFrame(series,config.currency,now,start);
    const asks=(book?.asks??[]).filter(l=>Number(l.volume)>0).map(l=>Number(l.price)).filter(p=>p>0),bids=(book?.bids??[]).filter(l=>Number(l.volume)>0).map(l=>Number(l.price)).filter(p=>p>0);
    const ask=Math.min(...asks),bid=Math.max(...bids),stamp=Date.parse(book?.timestamp),lo=Number(limits?.lowerLimitPrice),hi=Number(limits?.upperLimitPrice);
    const limitsTime=Date.parse(limits?.timestamp),validLimits=market==='US'||lo>0&&hi>iq.price&&iq.price>lo&&Number.isFinite(limitsTime)&&marketDate(limitsTime,market)===date&&limitsTime<=now+3000;
    if(!own||own.momentum<=0||own.amount<(market==='US'?20000:20000000)||iq.price<own.vwap||!Array.isArray(warnings)||warnings.length||book?.currency!==config.currency||now-stamp>30000||stamp>now+3000||stamp<start||!Number.isFinite(stamp)||!(bid>0&&ask>bid)||(ask/bid-1)*100>.2||!validLimits)return null;
    return {...stock,technicalSeries:config.symbol===config.benchmark?marketSeries:series,score:1000,momentum:own.momentum,news:{caution:false},[bullish?'directional':'inverse']:{version,market,benchmark:config.benchmark,atr:im.atr,signal:sample},
      reason:(bullish?'상승장 1배 지수추종':'하락장 1배 인버스')+' · 시장 전일 '+dayPct.toFixed(2)+'% / 30분 '+frame.momentum.toFixed(2)+'% · 2회 확인 · ATR5 손절/추세 해제·마감 전 청산',
      validPrice:p=>p>0&&(market==='US'||p>lo&&p<hi)&&Math.abs(p/iq.price-1)<=.008};
  }catch{return fail(bullish?'지수 방향성 관측 API 자료 확인 실패':'인버스 관측 API 자료 확인 실패');}
}
export function attachInversePosition(p,metadata,market){
  const entry=market==='US'?p.entryUsd:p.entryPrice??p.entry;
  const pct=Math.max(1,Math.min(20,metadata.atr/entry*100));
  p.inverse={...metadata,stopPrice:Math.max(p.inverse?.stopPrice??0,entry*(1-pct/100)),stopPct:pct};
}
export function manageInversePosition(s,p,q,now,market){
  const stop=p.inverse.stopPrice;
  if(q.price<=stop)return p.inverse.exitReason='하락장 인버스 ATR5 손절';
  if(p.inverse.exitReason)return p.inverse.exitReason;
  const a=s.bearishInverse;
  if(a?.date===marketDate(now,market)&&a.status==='RECOVERED'&&now>=a.checkedAt&&now-a.checkedAt<=6*MIN)return p.inverse.exitReason='하락장 인버스 시장 회복 2회 확인 청산';
  const end=regularEnd(s,market),start=Date.parse(regularOf(s,market)?.startTime);
  if(now>=end-5*MIN||p.entryTime<start)return p.inverse.exitReason='하락장 인버스 정규장 마감 전 청산';
  return null;
}
export function bullishCanEnter(s,symbol,now,market){
 const a=s.bullishIndex,r=regularOf(s,market),start=Date.parse(r?.startTime),end=regularEnd(s,market);
 if(a?.market!==market||a.symbol!==symbol||a.status!=='BULLISH'||!a.confirmed||a.date!==marketDate(now,market)||now<a.checkedAt||now-a.checkedAt>6*MIN||now<start||now>=end-5*MIN||bearishMarketActive(s,now,market))return false;
 const stopped=s.trades.findLast(t=>t.symbol===symbol&&t.side==='SELL'&&t.reason?.includes('손절'));
 return !stopped||now-stopped.time>=30*MIN;
}
export function attachBullishPosition(p,metadata,market){
 const entry=market==='US'?p.entryUsd:p.entryPrice??p.entry,pct=Math.max(1,Math.min(20,metadata.atr/entry*100));
 p.directional={...metadata,stopPrice:Math.max(p.directional?.stopPrice??0,entry*(1-pct/100)),stopPct:pct};
}
export function manageBullishPosition(s,p,q,now,market){
 if(q.price<=p.directional.stopPrice)return p.directional.exitReason='상승장 지수추종 ATR5 손절';
 if(p.directional.exitReason)return p.directional.exitReason;
 const a=s.bullishIndex;
 if(a?.date===marketDate(now,market)&&a.status==='WEAKENED'&&now>=a.checkedAt&&now-a.checkedAt<=6*MIN)return p.directional.exitReason='상승장 지수추종 추세 이탈 2회 확인 청산';
 const end=regularEnd(s,market),start=Date.parse(regularOf(s,market)?.startTime);
 if(now>=end-5*MIN||p.entryTime<start)return p.directional.exitReason='상승장 지수추종 정규장 마감 전 청산';
 return null;
}
export async function collectDirectionalCandidates(s,client,opts){
 // Reuse identical historical reads within this scan; broker pacing stays shared.
 const cache=new Map(),shared={get(path,params,optional){
  if(path!=='candles')return client.get(path,params,optional);
  const key=JSON.stringify([path,params,optional]);if(!cache.has(key))cache.set(key,client.get(path,params,optional));return cache.get(key);
 }};
 const inverse=await collectBearishInverse(s,shared,opts);
 const bullish=await collectBearishInverse(s,shared,{...opts,bullish:true});
 return {inverse,bullish};
}
