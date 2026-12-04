import {marketDate} from './strategy-policy.mjs';
export const LEVERAGE_POLICY='leverage-intraday-v1';
const active=o=>['PENDING','PARTIAL_FILLED'].includes(o.status);
const known=new Set('122630 233740 252670 TQQQ SQQQ QLD QID SDS SSO SPXU UPRO SPXL SPXS TNA TZA SOXL SOXS FAS FAZ TMF TMV TBT UBT UST PST NUGT DUST LABU LABD TECL TECS UCO SCO BOIL KOLD'.split(' '));
const leveraged=/레버리지|레버리|\b(?:LEVERAGED|ULTRAPRO|ULTRASHORT|[234]X)\b|\bPROSHARES\s+ULTRA\b|인버스\s*[234]|[×x]\s*[234]|[234]\s*배/i;
const etf=x=>['ETF','FOREIGN_ETF'].includes(x?.type??x?.securityType);
export function leverageDecision(s,stock,market,now){
 const info=s.leverageInfo?.[stock.symbol],date=marketDate(now,market);
 if(stock.intradayLeverage?.version===LEVERAGE_POLICY)return {leveraged:true,known:true,reason:'기존 레버리지 당일매매 보유/주문'};
 if(known.has(stock.symbol)||leveraged.test([stock.name,stock.englishName].filter(Boolean).join(' ')))return {leveraged:true,known:true,reason:'레버리지 상품명/코드 식별'};
 if(info?.date===date&&info.checkedAt<=now&&Number.isFinite(info.factor)&&info.factor!==0)return {leveraged:Math.abs(info.factor)>1,known:true,factor:info.factor,reason:'공식 배율 확인'};
 if(stock.directional||stock.inverse)return {leveraged:false,known:true,reason:'별도 일반 1배 전략 검증'};
 return {leveraged:false,known:!etf(stock),reason:etf(stock)?'ETF 배율 확인 대기':'일반 주식'};
}
export function leverageWindow(s,market){
 const day=s.calendar?.result?.today,r=market==='KR'?day?.integrated?.regularMarket:day?.regularMarket;
 return {date:day?.date,start:Date.parse(r?.startTime),end:Date.parse(r?.singlePriceAuctionStartTime??r?.endTime)};
}
export function leverageBuyAllowed(s,stock,market,now){
 const d=leverageDecision(s,stock,market,now);if(!d.known)return false;if(!d.leveraged)return true;
 const w=leverageWindow(s,market);return w.date===marketDate(now,market)&&now>=w.start&&now<w.end-300000;
}
export function leverageExitReason(s,p,market,now){
 if(!leverageDecision(s,p,market,now).leveraged)return null;
 if(p.intradayLeverage?.exitReason)return p.intradayLeverage.exitReason;
 const w=leverageWindow(s,market);
 if(w.date!==marketDate(now,market)||!Number.isFinite(w.start)||!Number.isFinite(w.end))return null;
 // An overnight leftover must be sold in the next eligible pre/regular/after session.
 if(now>=w.end-300000||marketDate(p.entryTime??p.intradayLeverage?.adoptedAt??now,market)<w.date){
  p.intradayLeverage={...p.intradayLeverage,version:LEVERAGE_POLICY,adoptedAt:p.intradayLeverage?.adoptedAt??now,exitReason:'레버리지 당일매매 정규장 마감 전 청산'};
  return p.intradayLeverage.exitReason;
 }
 return null;
}
export async function refreshLeverageInfo(s,client,stocks,market,now){
 s.leverageInfo??={};s.leverageAttempts??={};const date=marketDate(now,market);
 const mark=()=>{for(const p of s.positions){const decision=leverageDecision(s,p,market,now);if(decision.leveraged)p.intradayLeverage??={version:LEVERAGE_POLICY,adoptedAt:now,decision};}};mark();
 const targets=[...new Map([...s.positions,...(s.paperOrders??[]).filter(active),...stocks].filter(etf).map(p=>[p.symbol,p])).values()];
 const missing=targets.filter(p=>s.leverageInfo[p.symbol]?.date!==date&&now-(s.leverageAttempts[p.symbol]??0)>=60000).slice(0,80);
 if(!missing.length)return;for(const p of missing)s.leverageAttempts[p.symbol]=now;
 try{const rows=await client.get('stocks',{symbols:missing.map(p=>p.symbol).join(',')});
  if(!Array.isArray(rows))return;
  for(const p of missing){const r=rows.find(r=>r.symbol===p.symbol),factor=r?.leverageFactor==null?NaN:Number(r.leverageFactor);
   if(r?.status==='ACTIVE'&&String(r.securityType).includes('ETF')&&r.currency===(market==='KR'?'KRW':'USD')&&Number.isFinite(factor)&&factor!==0)
    s.leverageInfo[p.symbol]={date,checkedAt:now,factor,name:r.name,englishName:r.englishName};
  }
 }catch{/* Unknown ETF entry remains blocked; known leveraged holdings can still exit. */}
 mark();
}
