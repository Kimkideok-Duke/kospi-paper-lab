import {tradeQuoteFresh,lastValueKrw} from './quote-valuation.mjs';
// Opt-in KR/US paper allocation. No broker order/API credentials or automatic tenant activation.
import {marketDate} from './strategy-policy.mjs';
import {stageBuyAllowed,STAGED_ENTRY_VERSION} from './staged-entry.mjs';
import {adaptiveBuyPlan} from './adaptive-strategy.mjs';
import {allowsCarry,isTactical} from './tactical-intraday.mjs';
export const ALLOCATION_VERSION='kr-regime-response08-staged-v1';
export const US_ALLOCATION_VERSION='us-regime-response08-staged-v1';
export const US_ALLOCATION_ASSETS=Object.freeze([['SPY','SPDR S&P500'],['QQQ','Invesco QQQ'],['VEA','Vanguard Developed Markets'],['GLD','SPDR Gold Shares'],['IEF','iShares 7-10 Year Treasury'],['SGOV','iShares 0-3 Month Treasury']].map(([symbol,name])=>({symbol,name,type:'ETF',marketCountry:'US'})));
export const allocationMarket=s=>s.regimeAllocation?.version===US_ALLOCATION_VERSION?'US':'KR';
export const allocationAssets=s=>allocationMarket(s)==='US'?US_ALLOCATION_ASSETS:ALLOCATION_ASSETS;
export const allocationRegular=s=>allocationMarket(s)==='US'?s.calendar?.result?.today?.regularMarket:s.calendar?.result?.today?.integrated?.regularMarket;
const versionOf=s=>allocationMarket(s)==='US'?US_ALLOCATION_VERSION:ALLOCATION_VERSION;
const currencyOf=s=>allocationMarket(s)==='US'?'USD':'KRW';
export const ALLOCATION_ASSETS=Object.freeze([
 ['069500','KODEX 200'],['229200','KODEX 코스닥150'],['360750','TIGER 미국S&P500'],
 ['411060','ACE KRX금현물'],['148070','KIWOOM 국고채10년'],['357870','TIGER CD금리투자KIS(합성)']
].map(([symbol,name])=>({symbol,name,type:'ETF'})));
const active=o=>['PENDING','PARTIAL_FILLED'].includes(o.status),mean=a=>a.reduce((n,v)=>n+v,0)/a.length;
export const allocationEnabled=(s,market=allocationMarket(s))=>market===allocationMarket(s)&&s.regimeAllocation?.enabled===true&&s.regimeAllocation.version===versionOf(s);
export function enableRegimeAllocation(s,now,market='KR'){
 if(allocationEnabled(s,market))return false;
 if(!s.paperModel?.enabled)throw Error('기존 모의계좌가 필요합니다.');
 s.regimeAllocation={version:market==='US'?US_ALLOCATION_VERSION:ALLOCATION_VERSION,market,model:'response-08',enabled:true,appliedAt:now,activationDate:marketDate(now,market),assets:{},attempts:{},metadata:{},weights:{},status:'자료 확인 대기',stageApprovals:{},usage:{},research:'2026-12-08-regime-response',operatingVariant:'초기 비중 상한 없음·목표/가용현금 내 진입·추가30%/확인2회·실제 호가·통합 일봉'};
 if(market==='US'){if(s.usReversal)s.usReversal.enabled=false;}else if(s.domesticReversal)s.domesticReversal.enabled=false;
 for(const o of s.paperOrders??[])if(active(o)&&(o.side==='BUY'||o.executionStyle==='RESTING_TAKE_PROFIT')){o.status='CANCELED';o.note='대응형 자산배분 전환: 기존 매수/목표가 잔량 취소';}
 s.versions??=[];s.paperModel.version=s.paperModel.code+':'+(s.versions.length+1)+':'+s.regimeAllocation.version;
 s.versions.push({id:s.paperModel.version,time:now,tradeCount:s.trades.length,baseline:s.cash+s.positions.reduce((v,p)=>v+p.price*p.quantity,0),rules:(market==='US'?'미국 ':'국내 ')+'대응형 자산배분 response-08 운영 변형 · 6개 일반ETF·120일 모멘텀/60일 추세 · 고변동 주간 재검토/일일 위험 점검 · 변동성25% 비중 · 새 전략 보유 당일청산 예외 · 초기 목표/가용현금·추가30%와 확인 유지 · 기존 원장/다른 계좌 보존'});
 return true;
}
export function allocationDaily(series,date,previous,currency='KRW'){
 if(!previous||previous>=date||!Array.isArray(series?.candles))return null;
 const byDate=new Map();for(const c of series.candles){const d=String(c.timestamp).slice(0,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(d)||d>=date)continue;const b={date:d,close:Number(c.closePrice),volume:Number(c.volume)};if(c.currency!==currency||!(b.close>0&&Number.isFinite(b.close))||!Number.isFinite(b.volume)||b.volume<0)return null;if(byDate.has(d)&&JSON.stringify(byDate.get(d))!==JSON.stringify(b))return null;byDate.set(d,b);}
 const rows=[...byDate.values()].sort((a,b)=>a.date.localeCompare(b.date));return rows.length>=121&&rows.at(-1).date===previous?rows.slice(-160):null;
}
function metrics(rows){if(!rows||rows.length<121)return null;const last=rows.at(-1),window=rows.slice(-20),returns=window.slice(1).map((r,i)=>r.close/window[i].close-1),mu=mean(returns);return {close:last.close,ma60:mean(rows.slice(-60).map(r=>r.close)),momentum20:last.close/rows.at(-21).close-1,momentum120:last.close/rows.at(-121).close-1,volume20:mean(window.map(r=>r.volume)),vol20:Math.sqrt(mean(returns.map(r=>(r-mu)**2))*252)};}
const monday=d=>{const t=new Date(d+'T00:00:00Z');t.setUTCDate(t.getUTCDate()-(t.getUTCDay()+6)%7);return t.toISOString().slice(0,10);};
export function allocationSignal(s,date){const codes=allocationAssets(s).map(x=>x.symbol),benchmark=allocationMarket(s)==='US'?'SPY':'069500',cashSymbol=allocationMarket(s)==='US'?'SGOV':'357870';const a=s.regimeAllocation,previous=s.calendar?.result?.previousBusinessDay?.date;
 const series=codes.map(symbol=>a.assets[symbol]),same=series[0]?.slice(-121).map(r=>r.date).join(',');
 if(!previous||series.some(rows=>!rows||rows.at(-1).date!==previous||rows.slice(-121).map(r=>r.date).join(',')!==same))return {ready:false,reason:'6개 ETF의 동일한 전일 완료 일봉121개 확인 대기'};
 const m=Object.fromEntries(codes.map((s,i)=>[s,metrics(series[i])])),vol=m[benchmark].vol20;
 const monthly=!a.rotationDate||date.slice(0,7)!==a.rotationDate.slice(0,7),weekly=!a.rotationDate||monday(date)!==monday(a.rotationDate);
 if(monthly||vol>.35&&weekly){const ranked=codes.filter(s=>m[s].momentum120>0&&m[s].close>m[s].ma60).sort((x,y)=>m[y].momentum120-m[x].momentum120||x.localeCompare(y));a.leader=ranked[0]??null;a.rotationDate=date;a.lastReview={date,sourceDate:previous,reason:monthly?'월간 리더 재검토':'고변동 새 주 리더 재검토'};}
 const weights={};if(a.leader){const f=m[a.leader];if(a.leader===cashSymbol||!(f.close<f.ma60&&f.momentum20<=0))weights[a.leader]=Math.min(1,.25/Math.max(.01,vol));}
 return {ready:true,weights,volatilityPct:vol*100,metrics:m,sourceDate:previous,date,reason:Object.keys(weights).length?'적격 리더·변동성 목표 비중':'선택 자산 추세 위험으로 현금 유지'};
}
export async function refreshAllocationDaily(s,client,date,now){if(!allocationEnabled(s))return;const codes=allocationAssets(s).map(x=>x.symbol),currency=currencyOf(s),market=allocationMarket(s);const a=s.regimeAllocation,previous=s.calendar?.result?.previousBusinessDay?.date;if(!previous)return;
 if((a.retryAfter??0)>now)return;
 try{
 for(const symbol of codes){if(a.assets[symbol]?.at(-1)?.date===previous||now-(a.attempts[symbol]??0)<300000)continue;a.attempts[symbol]=now;const series=await client.get('candles',{symbol,interval:'1d',count:160,adjusted:false,before:market==='US'?new Date(Math.min(now,Date.parse(date+'T12:00:00Z'))).toISOString():date+'T00:00:00+09:00'},true),rows=allocationDaily(series,date,previous,currency);if(rows)a.assets[symbol]=rows;}
 const missing=codes.filter(s=>a.metadata[s]?.date!==date&&now-(a.attempts['meta:'+s]??0)>=300000);if(missing.length){for(const code of missing)a.attempts['meta:'+code]=now;const info=await client.get('stocks',{symbols:missing.join(',')},true);if(Array.isArray(info))for(const r of info)if(codes.includes(r.symbol)&&r.status==='ACTIVE'&&r.currency===currency&&String(r.securityType).includes('ETF')&&Number(r.leverageFactor)===1)a.metadata[r.symbol]={date,factor:1,checkedAt:now};}
 }catch(error){if(error.status===401)throw error;a.retryAfter=now+300000;a.signal={ready:false};a.signalDate=null;a.weights={};a.status='일봉/상품 조회 지연 · 5분 후 재확인';a.refreshError={time:now,status:error.status??null};return;}
 a.refreshError=null;const signal=allocationSignal(s,date);a.signal=signal;a.status=signal.reason+(codes.some(s=>a.metadata[s]?.date!==date)?' · 일부 상품 상태/배율 확인 대기':'');if(signal.ready){a.weights=signal.weights;a.signalDate=date;}else{a.weights={};a.signalDate=null;}
}
export function allocationView(s){if(!allocationEnabled(s))return null;const a=s.regimeAllocation;return {enabled:true,version:a.version,model:a.model,status:a.status,signalDate:a.signalDate,sourceDate:a.signal?.sourceDate??null,weights:a.weights,volatilityPct:a.signal?.volatilityPct??null,leader:a.leader,ready:a.signal?.ready===true,assets:allocationAssets(s),market:allocationMarket(s),variant:a.operatingVariant,appliedAt:a.appliedAt};}
export function allocationWindow(s,now){const day=s.calendar?.result?.today,r=allocationRegular(s),start=Date.parse(r?.startTime),end=Date.parse(r?.singlePriceAuctionStartTime??r?.endTime);return day?.date===marketDate(now,allocationMarket(s))&&now>=start&&now<end-300000;}
const total=s=>s.cash+s.positions.reduce((v,p)=>v+lastValueKrw(p),0);
export function planAllocationOrders(s,{now,quotes,books,monitor=false,fx={rate:1}}){const market=allocationMarket(s),currency=currencyOf(s),version=versionOf(s),assets=allocationAssets(s),codes=assets.map(x=>x.symbol),rate=market==='US'?fx.rate:1,regular=allocationRegular(s);const a=s.regimeAllocation,date=marketDate(now,market),valid=a.signal?.ready&&a.signalDate===date,canBuy=valid&&date>a.activationDate&&allocationWindow(s,now),fresh=q=>tradeQuoteFresh(q,now,Date.parse(regular?.startTime))&&marketDate(q.time,market)===date;
 a.usage??={};if(a.usage.date!==date)a.usage={date,buys:{}};
 for(const o of s.paperOrders.filter(active))if(o.side==='BUY'&&!isTactical(o)&&(!o.regimeAllocation||!canBuy||!(a.weights[o.symbol]>0))){o.status='CANCELED';o.note='자산배분 목표/완료 일봉/적용 시점 재확인';}
 const equity=total(s),targetQuant={};for(const code of codes){const q=quotes.get(code);if(fresh(q))targetQuant[code]=valid?Math.floor(equity*(a.weights[code]??0)/(q.price*rate)):null;}
 function order(stock,side,quantity,reason,stage=null){const q=quotes.get(stock.symbol);if(!fresh(q)||!(quantity>0)||s.paperOrders.some(o=>active(o)&&o.symbol===stock.symbol&&o.side===side))return;const config={...s.paperModel.config},end=Date.parse(regular.singlePriceAuctionStartTime??regular.endTime);s.nextPaperOrder=(s.nextPaperOrder??0)+1;s.paperOrders.push({id:'sim:'+market+':' + s.nextPaperOrder,symbol:stock.symbol,name:stock.name,type:stock.type,side,quantity,filledQuantity:0,status:'PENDING',reference:q.price,limitPrice:q.price*(1+(side==='BUY'?1:-1)*config.limitBps/10000),executionStyle:'MARKETABLE_LIMIT',createdAt:now,expiresAt:Math.min(now+config.ttlSeconds*1000,end),reason,source:monitor?'monitor':'batch',strategyVersion:s.paperModel.version,config,note:'대응형 자산배분 최신 호가 확인',regimeAllocation:{version,market,signalDate:date,targetWeight:a.weights[stock.symbol]??0},...(stage?{stagedEntry:stage,isAddition:stage.phase==='ADD'}:{})});
  if(side==='BUY'){
   // Order-time observation, not a fill or an alternative execution simulation.
   const observations=s.entryObservations??=[];
   observations.push({symbol:stock.symbol,session:Date.parse(regular.startTime),time:now,price:q.price,score:null,momentum:null,decision:stage?.phase==='ADD'?'배분 단계 추가 주문':'배분 초기 주문',version:s.paperModel.version,orderId:s.paperOrders.at(-1).id,purpose:version,observationBasis:'order-created'});
   if(observations.length>3000)observations.splice(0,observations.length-3000);
  }
 }
 for(const p of s.positions){if(isTactical(p))continue;const q=quotes.get(p.symbol);if(!fresh(q))continue;const adopted=p.regimeAllocation?.version===version;
  if(!adopted){const stop=Math.max(p.adaptive?.stopPrice??0,p.adaptive?.trailingStop??0,p.reversal?.stopPrice??p.reversal?.temporaryStop??0,p.directional?.stopPrice??0,p.inverse?.stopPrice??0),regular=allocationRegular(s),closing=!allowsCarry(s)&&now>=Date.parse(regular.singlePriceAuctionStartTime??regular.endTime)-300000,protect=q.price<=stop||(!allowsCarry(s)&&p.intraday?.exitReason)||p.reversal?.exitReason||p.inverse?.exitReason||p.directional?.exitReason||closing;
   if(valid||protect)order(p,'SELL',p.quantity,protect?'기존 전략 보호 매도':'기존 전략 보유분 전환 보호 매도');continue;}
  if(valid){const desired=targetQuant[p.symbol];if(desired!=null&&(desired===0||p.quantity*q.price*rate/equity-(a.weights[p.symbol]??0)>=.03))order(p,'SELL',Math.max(0,p.quantity-desired),'대응형 자산배분 일별 추세 위험/목표 비중 축소');}
 }
 // Only fresh exits take priority. Pending sales never count as available cash.
 if(!canBuy||s.positions.some(p=>!isTactical(p)&&p.regimeAllocation?.version!==version&&fresh(quotes.get(p.symbol)))||s.paperOrders.some(o=>active(o)&&o.side==='SELL'&&fresh(quotes.get(o.symbol))))return;
 for(const stock of assets){const w=a.weights[stock.symbol]??0,q=quotes.get(stock.symbol),p=s.positions.find(p=>p.symbol===stock.symbol),eligibility=a.eligibility?.[stock.symbol];if(!(w>0)||!fresh(q)||a.metadata[stock.symbol]?.date!==date||!eligibility?.allowed||eligibility.date!==date||marketDate(eligibility.time,market)!==date||!(eligibility.lower>0&&eligibility.upper>eligibility.lower&&q.price>eligibility.lower&&q.price<eligibility.upper)||(s.manualSaleBlocks?.[stock.symbol]?.until??0)>now||(s.eventWatch?.blocks?.[stock.symbol]?.until??0)>now)continue;
  const book=books.get(stock.symbol),stamp=Date.parse(book?.timestamp),ask=Math.min(...(book?.asks??[]).filter(x=>+x.volume>0).map(x=>+x.price)),bid=Math.max(...(book?.bids??[]).filter(x=>+x.volume>0).map(x=>+x.price));if(book?.currency!==currency||!Number.isFinite(stamp)||now-stamp>30000||stamp>now+3000||!(bid>0&&ask>=bid&&(ask/bid-1)<=.002))continue;
  const stage=p?a.stageApprovals?.[stock.symbol]:{version:STAGED_ENTRY_VERSION,phase:'INITIAL',stage:1,approvedAt:now};if(p&&(!stage||!stageBuyAllowed(s,{...stock,stagedEntry:stage,isAddition:true},p,q,{now,market,fx:rate,plan:adaptiveBuyPlan(s,stock,now)})))continue;
  const reserved=s.paperOrders.filter(o=>active(o)&&o.side==='BUY').reduce((n,o)=>n+Math.ceil(o.limitPrice*rate*(o.quantity-o.filledQuantity)*(1+(s.paperModel.config.commissionBps+(market==='US'?s.paperModel.config.fxSpreadBps:0))/10000)),0);
  const cap=Math.floor(equity*(p ? .3 : 1)),limit=q.price*(1+s.paperModel.config.limitBps/10000),budget=Math.min(cap,Math.max(0,s.cash-reserved),Math.max(0,equity*w-(p?.quantity??0)*q.price*rate));if(p&&budget/equity<.03)continue;
  const capacity=Math.max(0,Math.floor((a.signal.metrics[stock.symbol]?.volume20??0)*.01)-(a.usage.buys[stock.symbol]??0)),qty=Math.min(capacity,Math.floor(budget/(limit*rate*(1+(s.paperModel.config.commissionBps+(market==='US'?s.paperModel.config.fxSpreadBps:0))/10000))));order(stock,'BUY',qty,'대응형 자산배분 · 120일 모멘텀/60일 추세 · 변동성25% 목표 비중 '+(w*100).toFixed(2)+'% · '+(p?'확인 후 단계 추가':'초기 목표 비중/가용현금 내 진입'),{...stage,capKrw:Math.min(cap,budget),spentKrw:0});
 }
}
export function allocationFillCapacity(s,o,p,q,levelPrice,now,fx={rate:1}){const market=allocationMarket(s),version=versionOf(s),rate=market==='US'?fx.rate:1;if(o.side==='SELL')return p?.quantity??0;if(!o.regimeAllocation||o.regimeAllocation.version!==version)return 0;const a=s.regimeAllocation,date=marketDate(now,market),eligibility=a.eligibility?.[o.symbol];if(!a.signal?.ready||a.signalDate!==date||date<=a.activationDate||!allocationWindow(s,now)||a.metadata[o.symbol]?.date!==date||!(a.weights[o.symbol]>0)||!eligibility?.allowed||eligibility.date!==date||marketDate(eligibility.time,market)!==date||!(levelPrice>eligibility.lower&&levelPrice<eligibility.upper)||(s.eventWatch?.blocks?.[o.symbol]?.until??0)>now||(s.manualSaleBlocks?.[o.symbol]?.until??0)>now)return 0;
 const goal=total(s)*a.weights[o.symbol],remaining=Math.max(0,goal-(p?.quantity??0)*q.price*rate),capacity=Math.max(0,Math.floor((a.signal.metrics[o.symbol]?.volume20??0)*.01)-(a.usage.buys[o.symbol]??0));return Math.min(capacity,Math.floor(remaining/(levelPrice*rate*(1+(o.config.commissionBps+(market==='US'?o.config.fxSpreadBps:0))/10000))));}
export function allocationWithholding(o,p,price,quantity){return (o.regimeAllocation||p?.regimeAllocation)&&o.side==='SELL'&&['360750','411060','148070','357870'].includes(o.symbol)?Math.floor(Math.max(0,price-(p?.entryPrice??p?.entry??price))*quantity*.154):0;}
