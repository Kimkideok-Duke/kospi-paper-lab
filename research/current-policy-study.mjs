// Price/volume approximation only. No server startup, database, credentials or API.
import {technicalIndicators} from '../server/technical-indicators.mjs';
import {indicatorPlan,manageIndicatorPosition} from '../server/indicator-policy.mjs';
import {observeMarket} from '../server/adaptive-strategy.mjs';
import {reversalAssetDecision} from '../server/reversal-assets.mjs';
import {settlement} from './candle-backtest.mjs';
import {CategoryTape,CATEGORY_MODELS} from './category-flow-study.mjs';
export const STUDY_MODELS=Object.freeze([
 {id:'current-proxy',label:'현행 가격·거래량 근사',kind:'reversal'},
 {id:'rearm-proxy',label:'청산 후 신호 재성립 확인',kind:'reversal',rearm:true},
 {id:'trend-intraday',label:'상위30 추세 추종 당일매매',kind:'trend'},
 {id:'index-trend20',label:'지수ETF 20일 추세 보유',kind:'swing'},
 {id:'index-hold',label:'KODEX200 단순 보유',kind:'passive'},...CATEGORY_MODELS
]);
const MIN=60000,chg=(a,b)=>(a/b-1)*100,clamp=(a,l,h)=>Math.max(l,Math.min(h,a));
export function daySignal(history){
 if(history.length<6||history.slice(-6).some(b=>!b))return null;
 const six=history.slice(-6),delta=six.slice(1).map((b,i)=>b.close-six[i].close),up=delta.reduce((n,d)=>n+Math.max(0,d),0),down=delta.reduce((n,d)=>n+Math.max(0,-d),0);
 const atr=six.slice(1).reduce((n,b,i)=>n+Math.max(b.high-b.low,Math.abs(b.high-six[i].close),Math.abs(b.low-six[i].close)),0)/5;
 const last=six.at(-1),ma5=six.slice(-5).reduce((n,b)=>n+b.close,0)/5,twenty=history.slice(-20),ma20=history.length>=20&&twenty.every(Boolean)?twenty.reduce((n,b)=>n+b.close,0)/20:null;
 return {rsi:down===0?(up?100:50):100-100/(1+up/down),atr,close:last.close,ma5,ma20,momentum20:history.length>=21&&history.at(-21)?chg(last.close,history.at(-21).close):null,discontinuous:six.some((b,i)=>i&&Math.abs(chg(b.open,six[i-1].close))>35)};
}
export function executionPrice(open,side,bps,type){const tick=type==='ETF'||type==='FOREIGN_ETF'?5:1;return open+(side==='BUY'?1:-1)*Math.max(open*bps/10000,tick);}
export class PolicyAccount{
 constructor(stocks,model,bps){this.stocks=stocks;this.model=model;this.bps=bps;this.cash=1e7;this.positions=new Map();this.orders=[];this.daily=[];this.fills=[];this.closed=[];this.peak=1e7;this.mdd=0;this.fees=0;this.tax=0;this.slippage=0;this.turnover=0;this.cooldown=new Map();this.rearm=new Map();this.sawReset=new Set();this.addCounts=new Map();this.exposure=0;this.samples=0;this.missingExits=0;this.gapHeld=0;}
 equity(quotes){return this.cash+[...this.positions.values()].reduce((n,p)=>n+p.quantity*(quotes.get(p.index)?.price??p.last??p.entryPrice),0);}
 beginDay(day,date){this.day=day;this.date=date;this.orders=this.orders.filter(o=>o.side==='SELL');this.addCounts.clear();this.sawReset.clear();this.rearm.clear();this.tradedToday=new Set();}
 place(index,side,quantity,price,minute,{budget=Infinity,minPrice=null,reason='',signal=null,protective=false,addition=false}={}){
  if(this.orders.some(o=>o.index===index&&o.side===side))return;
  if(side==='SELL')this.orders=this.orders.filter(o=>o.index!==index);
  this.orders.push({index,side,remaining:quantity,created:minute,expires:side==='BUY'?minute+5:390,limit:side==='BUY'?price*1.002:0,budget,spent:0,minPrice,reason,signal,protective,addition});
 }
 execute(bars,minute){
  this.orders=this.orders.filter(o=>o.remaining>0&&minute<=o.expires);
  const used=new Map();
  for(const o of [...this.orders].sort((a,b)=>(a.side==='SELL'?0:1)-(b.side==='SELL'?0:1))){
   if(o.created>=minute||minute>=(this.continuousEnd??380))continue;
   const b=bars.get(o.index),stock=this.stocks[o.index];if(!b||!(b.volume>0))continue;
   const price=executionPrice(b.open,o.side,this.bps,stock.type);if(!(price>0)||o.side==='BUY'&&price>o.limit||o.minPrice!==null&&price<o.minPrice)continue;
   let qty=Math.min(o.remaining,Math.max(0,Math.floor(b.volume*.1)-(used.get(o.index)??0)));if(o.side==='SELL')qty=Math.min(qty,this.positions.get(o.index)?.quantity??0);
   else{const available=Math.min(this.cash,o.budget-o.spent);qty=Math.min(qty,Math.floor(available/(price*1.00015)));while(qty>0&&settlement(price,qty,'BUY',stock.type).cash>available)qty--;}
   if(!(qty>0))continue;
   const c=settlement(price,qty,o.side,stock.type);let realized=null;
   if(o.side==='BUY'){
    this.cash-=c.cash;o.spent+=c.cash;
    let p=this.positions.get(o.index);if(!p){const stop=price*(1-clamp((o.signal?.atr??price*.07)/price*100,1,20)/100);p={index:o.index,symbol:stock.symbol,type:stock.type,quantity:0,cost:0,entryPrice:price,reversal:{stopPrice:stop},opened:this.day,realized:0,stage:0};this.positions.set(o.index,p);}
    p.quantity+=qty;p.cost+=c.cash;p.entryPrice=p.cost/p.quantity/1.00015;p.last=price;p.lastBuy=price;p.lastMinute=minute;this.tradedToday.add(o.index);
    if(o.addition&&!o.stageRegistered){p.stage++;o.stageRegistered=true;}this.addCounts.delete(o.index);
   }else{
    const p=this.positions.get(o.index),basis=p.cost*qty/p.quantity;realized=c.cash-basis;p.realized+=realized;p.cost-=basis;p.quantity-=qty;this.cash+=c.cash;
    if(o.reason==='stop')this.cooldown.set(o.index,this.day+5);
    if(p.quantity<=0){this.closed.push({date:this.date,day:this.day,index:o.index,opened:p.opened,realized:p.realized});this.positions.delete(o.index);this.rearm.set(o.index,true);this.sawReset.delete(o.index);}
   }
   this.fees+=c.commission;this.tax+=c.tax;this.turnover+=c.gross;this.slippage+=Math.abs(price-b.open)*qty;o.remaining-=qty;used.set(o.index,(used.get(o.index)??0)+qty);
   this.fills.push({date:this.date,minute,index:o.index,side:o.side,quantity:qty,price,cost:c.commission+c.tax,realized,reason:o.reason,addition:!!o.addition});
  }
  this.orders=this.orders.filter(o=>o.remaining>0&&(o.side==='BUY'||this.positions.has(o.index)));
 }
 mark(quotes){for(const p of this.positions.values())if(quotes.get(p.index)?.price>0)p.last=quotes.get(p.index).price;const e=this.equity(quotes);this.peak=Math.max(this.peak,e);this.mdd=Math.max(this.mdd,(1-e/this.peak)*100);this.exposure+=(e-this.cash)/Math.max(e,1);this.samples++;return e;}
 protect(quotes,minute,state,now){
  if(['passive','swing'].includes(this.model.kind))return;
  for(const p of this.positions.values()){
   const q=quotes.get(p.index);if(!q||now-q.time>90000||q.time>now)continue;
   let reason=null,minPrice=null;
   if(p.opened<this.day||minute>=(this.liquidationMinute??375))reason='intraday';
   else {const managed=manageIndicatorPosition(state,p,{price:q.price},{market:'KR',now});if(typeof managed==='string'){reason=/손절/.test(managed)?'stop':/목표가/.test(managed)?'target':'exit';if(reason==='target')minPrice=p.adaptive.targetPrice;}}
   if(reason){const old=this.orders.find(o=>o.index===p.index&&o.side==='SELL');if(old&&old.reason==='target'&&reason!=='target')this.orders=this.orders.filter(o=>o!==old);this.place(p.index,'SELL',p.quantity,q.price,minute,{reason,minPrice,protective:reason!=='target'});}
  }
 }
 summary(quotes){const equity=this.equity(quotes),first=1e7;return {id:this.model.id,label:this.model.label,slippageBps:this.bps,returnPct:(equity/first-1)*100,equity,cash:this.cash,holdings:[...this.positions.values()].map(p=>({index:p.index,quantity:p.quantity,price:quotes.get(p.index)?.price??p.last??p.entryPrice})),maxDrawdownPct:this.mdd,costs:this.fees+this.tax,commission:this.fees,tax:this.tax,modeledSlippage:this.slippage,turnoverMultiple:this.turnover/first,fillCount:this.fills.length,closedTrades:this.closed.length,winningTrades:this.closed.filter(c=>c.realized>0).length,remainingPositions:this.positions.size,unclosedIntradayDays:this.missingExits,corporateActionHeld:this.gapHeld,averageExposurePct:100*this.exposure/Math.max(1,this.samples),daily:this.daily,closed:this.closed,fills:this.fills};}
}
export function arrayBar(rows,at){return {open:rows[at+2],high:rows[at+3],low:rows[at+4],close:rows[at+5],volume:rows[at+6]};}
export function toSeries(rows,end,start){const candles=[];for(let at=Math.max(0,end-61*7);at<end;at+=7)candles.push({timestamp:new Date(start+rows[at+1]*MIN).toISOString(),openPrice:rows[at+2],highPrice:rows[at+3],lowPrice:rows[at+4],closePrice:rows[at+5],volume:rows[at+6],currency:'KRW'});return {candles};}
export function liquidityReady(m){return m?.status==='ready'&&m.turnover5>=5e8&&m.turnover15>=2e9&&m.activeBars5>=4&&m.activeBars15>=12&&m.largestBarShare15<=.6;}
export async function simulatePolicyStudy(cache,{load,session,progress=()=>{},models=STUDY_MODELS,costs=[5,10],from='2025-01-01',until='2026-11-26',categories=null}={}){
 const accounts=costs.flatMap(bps=>models.map(m=>new PolicyAccount(cache.stocks,m,bps))),histories=cache.stocks.map(()=>[]),quotes=new Map(),benchmark=cache.stocks.find(s=>s.symbol==='069500')?.index,bear=cache.stocks.find(s=>s.symbol==='114800')?.index;
 if(benchmark===undefined||bear===undefined)throw Error('Required index/inverse ETF missing');
 const allowed=cache.stocks.map(s=>reversalAssetDecision({},s).allowed),skipGaps=new Set(),tape=categories?new CategoryTape(cache.stocks,categories):null;
 for(let day=0;day<cache.days.length;day++){
  const date=cache.days[day];if(date>until)break;const data=await load(date),window=session(date),start=typeof window==='number'?window:window.start,minutes=typeof window==='number'?390:window.minutes,pointers=new Map([...data].map(([i])=>[i,0])),amounts=new Map(),volumes=new Map(),signals=histories.map(daySignal),daily=new Map(),active=date>=from;tape?.begin();
  const state={positions:[],paperModel:{config:{commissionBps:1.5,taxBps:20,fxSpreadBps:0}},adaptiveStrategy:{version:'adaptive-v2-indicators',enabled:true,market:'KR',assets:{},samples:[],transitions:[]}},counts={bull:0,bear:0};
  skipGaps.clear();for(const a of accounts)if(active){a.beginDay(day,date);a.continuousEnd=minutes-10;a.liquidationMinute=minutes-15;}
  for(let minute=0;minute<=minutes;minute++){
   const bars=new Map();
   for(const [i,rows]of data){let at=pointers.get(i);while(at<rows.length&&rows[at+1]<minute)at+=7;if(at<rows.length&&rows[at+1]===minute){const b=arrayBar(rows,at);bars.set(i,b);amounts.set(i,(amounts.get(i)??0)+b.close*b.volume);volumes.set(i,(volumes.get(i)??0)+b.volume);let d=daily.get(i);if(!d){d={open:b.open,high:b.high,low:b.low,close:b.close};daily.set(i,d);if(signals[i]?.close>0&&Math.abs(chg(b.open,signals[i].close))>35){skipGaps.add(i);for(const a of accounts)if(a.positions.has(i))a.gapHeld++;}}else{d.high=Math.max(d.high,b.high);d.low=Math.min(d.low,b.low);d.close=b.close;}at+=7;}pointers.set(i,at);}
   if(active)for(const a of accounts)a.execute(bars,minute);
   for(const [i,b]of bars)if(b.volume>0)quotes.set(i,{price:b.close,minute,time:start+minute*MIN});
   const now=start+minute*MIN;
   if(active)for(const a of accounts){a.mark(quotes);a.protect(quotes,minute,state,now);}
   if(!active||minute<3||minute>=minutes-15||(minute!==3&&minute%5!==0))continue;
   const bucket=Math.floor(minute/5);tape?.sample(bucket,amounts,volumes);const flows=tape?.candidates(bucket,{amounts,volumes,quotes,signals,daily,start})??[];
   const ranked=[...amounts].filter(([i,v])=>v>0&&quotes.get(i)?.time>=start).sort((a,b)=>b[1]-a[1]).slice(0,30).map(([i])=>i),marketQuotes=new Map(ranked.filter(i=>quotes.has(i)).map(i=>[cache.stocks[i].symbol,quotes.get(i)]));
   observeMarket(state,{market:'KR',date,kind:'REGULAR',start,now,quotes:marketQuotes});
   const wanted=new Set([...ranked,...flows.map(f=>f.i),benchmark,bear,...accounts.flatMap(a=>[...a.positions.keys()])]);
   for(const i of wanted){const rows=data.get(i);if(!rows)continue;const m=technicalIndicators(toSeries(rows,pointers.get(i),start),{now,start,currency:'KRW'});state.adaptiveStrategy.assets[cache.stocks[i].symbol]={indicators:m};}
   const bq=quotes.get(benchmark),bRows=data.get(benchmark),end=pointers.get(benchmark),tail=bRows&&end>=31*7?bRows.subarray(end-31*7,end):null;let marketDirection=null;
   if(tail&&signals[benchmark]){const recent=chg(tail.at(-2),tail[5]),v=Array.from({length:31},(_,j)=>tail[j*7+6]).reduce((n,v)=>n+v,0),vwap=v?Array.from({length:31},(_,j)=>tail[j*7+5]*tail[j*7+6]).reduce((n,v)=>n+v,0)/v:null;marketDirection=bq.price>=signals[benchmark].close*1.0075&&recent>=.3&&bq.price>vwap?'bull':bq.price<=signals[benchmark].close*.9925&&recent<=-.3&&bq.price<vwap?'bear':null;}
   counts.bull=marketDirection==='bull'?counts.bull+1:0;counts.bear=marketDirection==='bear'?counts.bear+1:0;
   for(const a of accounts){
    if(a.model.kind==='passive'||a.model.kind==='swing'){
     const q=quotes.get(benchmark),sig=signals[benchmark];if(!q||q.time<start||minute-q.minute>1||!sig&&a.model.kind!=='passive')continue;const want=a.model.kind==='passive'||sig.ma20&&sig.close>sig.ma20&&sig.momentum20>0;
     if(!want&&a.positions.has(benchmark))a.place(benchmark,'SELL',a.positions.get(benchmark).quantity,q.price,minute,{reason:'trend20-exit'});
     else if(want&&!a.positions.has(benchmark)&&!a.orders.length){const budget=a.cash;a.place(benchmark,'BUY',Math.floor(budget/(q.price*1.00215)),q.price,minute,{budget,reason:'index',signal:sig});}continue;
    }
    // A rearm candidate must first become invalid, then valid again after a close.
    const plans=new Map();for(const i of ranked){const plan=indicatorPlan(state,cache.stocks[i].symbol,now,{type:cache.stocks[i].type==='ETF'?'ETF':'주식',purpose:'reversal'});plans.set(i,plan);if(a.rearm.has(i)&&!plan.canBuy)a.sawReset.add(i);}
    const candidates=[];
    if(a.model.kind==='flow')for(const f of flows.filter(f=>f.groupKind===a.model.groupKind)){const {i}=f,sig=signals[i],q=quotes.get(i),m=state.adaptiveStrategy.assets[cache.stocks[i].symbol]?.indicators,plan=indicatorPlan(state,cache.stocks[i].symbol,now,{type:'주식',purpose:'reversal'});if(!sig||sig.discontinuous||skipGaps.has(i)||!q||minute-q.minute>1||!liquidityReady(m)||(a.cooldown.get(i)??-1)>=day||a.tradedToday.has(i)&&!a.positions.has(i)||a.model.confirmed&&(!plan.canBuy||m.close<m.vwap||m.ema9<m.ema21))continue;candidates.push({i,sig,q,m,plan,purpose:'flow',flow:f});}
    if(a.model.kind!=='flow')for(const i of ranked){const sig=signals[i],q=quotes.get(i),m=state.adaptiveStrategy.assets[cache.stocks[i].symbol]?.indicators,plan=plans.get(i);if(!sig||sig.discontinuous||skipGaps.has(i)||!allowed[i]||!q||minute-q.minute>1||!liquidityReady(m)||!plan.canBuy||(a.cooldown.get(i)??-1)>=day)continue;
     const valid=a.model.kind==='trend'?sig.ma20&&sig.close>sig.ma20&&sig.momentum20>0&&marketDirection==='bull':sig.rsi<=25&&sig.close<sig.ma5&&marketDirection!=='bear';if(!valid)continue;
     if(a.model.rearm&&a.rearm.has(i)&&!a.sawReset.has(i))continue;candidates.push({i,sig,q,m,plan,purpose:'reversal'});
    }
    if(a.model.kind!=='flow')for(const kind of ['bull','bear'])if(counts[kind]>=2){const i=kind==='bull'?benchmark:bear,q=quotes.get(i),sig=signals[i],m=state.adaptiveStrategy.assets[cache.stocks[i].symbol]?.indicators,plan=indicatorPlan(state,cache.stocks[i].symbol,now,{purpose:kind==='bull'?'directional':'inverse',type:'ETF'});if(q&&minute-q.minute<=1&&sig&&!sig.discontinuous&&liquidityReady(m)&&plan.canBuy)candidates.unshift({i,sig,q,m,plan,purpose:kind});}
    candidates.sort((x,y)=>a.model.kind==='flow'?y.flow.score-x.flow.score:((x.purpose==='reversal')-(y.purpose==='reversal'))||(a.model.kind==='trend'?(y.sig.momentum20??0)-(x.sig.momentum20??0):x.sig.rsi-y.sig.rsi)||cache.stocks[x.i].symbol.localeCompare(cache.stocks[y.i].symbol));
    for(const c of candidates){const {i,sig,q,m,plan}=c,p=a.positions.get(i);if(a.orders.some(o=>o.index===i))continue;const distinct=new Set([...a.positions.keys(),...a.orders.filter(o=>o.side==='BUY').map(o=>o.index)]);if(!p&&distinct.size>=20)continue;
     let addition=false;if(p){const good=plan.canBuy&&minute-p.lastMinute>=10&&q.price>p.entryPrice&&q.price>p.lastBuy&&q.price*p.quantity>p.cost&&m.obvPressure>=0&&m.close>=m.vwap;const n=good?(a.addCounts.get(i)??0)+1:0;a.addCounts.set(i,n);if(n<2)continue;addition=true;}
     const reserved=a.orders.filter(o=>o.side==='BUY').reduce((n,o)=>n+Math.min(o.budget-o.spent,o.limit*o.remaining*1.00015),0),budget=Math.min(a.equity(quotes)*.3,Math.max(0,a.cash-reserved));let qty=Math.floor(budget/(q.price*1.00215));qty=Math.min(qty,Math.floor(m.turnover5*.01/q.price),Math.floor(m.turnover15*.003/q.price));if(qty>0){a.place(i,'BUY',qty,q.price,minute,{budget,signal:sig,reason:addition?'stage-add':c.flow?c.flow.groupKind+':'+c.flow.groupName:c.purpose,addition});if(a.model.rearm)a.rearm.delete(i);}
    }
   }
  }
  if(active)for(const a of accounts){const equity=a.equity(quotes);a.daily.push({date,equity,cash:a.cash,positions:a.positions.size,costs:a.fees+a.tax});if(!['passive','swing'].includes(a.model.kind)&&a.positions.size)a.missingExits++;}
  if(minutes===390)tape?.finish();for(let i=0;i<histories.length;i++){histories[i].push(daily.get(i)??null);if(histories[i].length>61)histories[i].shift();}
  if(day%10===0||day===cache.days.length-1)await progress({day:day+1,total:cache.days.length,date,equities:accounts.map(a=>Math.round(a.equity(quotes)))});
 }
 return accounts.map(a=>a.summary(quotes));
}
