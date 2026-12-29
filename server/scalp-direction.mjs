import {conversionBps} from './scalp-wallet.mjs';
import {tradeQuoteFresh} from './quote-valuation.mjs';

export const BOX='KOSPI_BOX_120_V1';
export const boxPair={'122630':2,'252670':-2};
export function boxWindow(start,end,time){
 return time>=start+91*minute&&time<=Math.min(start+253*minute,end-127*minute);
}
function boxBars(rows,barTime){
 const a=rows.slice(-31);
 if(a.length!==31||!a.every((x,i)=>x.time===barTime-(30-i)*minute&&x.volume>0&&
  [x.low,x.high,x.open,x.close,x.volume].every(Number.isFinite)&&x.low>0&&x.low<=Math.min(x.open,x.close)&&x.high>=Math.max(x.open,x.close)))return null;
 return a;
}
export function risingBoxLow(rows){
 const low=a=>Math.min(...a.map(x=>x.low));
 return low(rows.slice(-5))>low(rows.slice(-10,-5));
}
export function confirmLeverBreakout(rows,barTime,signal){
 const a=boxBars(rows,barTime);
 if(!a||signal.metrics.barTime!==barTime-minute||a[29].close!==signal.metrics.close||
    a[30].close<=signal.metrics.close||a[30].close<=signal.high)return null;
 return {...signal,breakoutClose:signal.metrics.close,metrics:{...openingMetrics(a.slice(1),barTime),stopPct:.007}};
}
export function boxSignal(rows,barTime){
 const a=boxBars(rows,barTime);
 if(!a)return null;
 const last=a[30],past=a.slice(10,30);
 const high=Math.max(...past.map(x=>x.high)),low=Math.min(...past.map(x=>x.low));
 const average=a.slice(10,25).reduce((n,x)=>n+x.volume,0)/15;
 const turnover=a.slice(25,30).reduce((n,x)=>n+x.volume*x.close,0);
 if(!(high/low<1.012&&last.close>high&&last.close>last.open&&last.close>=last.low+.6*(last.high-last.low)&&
  last.volume>average&&turnover>=2e8))return null;
 return {high,low,average,triggerHigh:last.high,volume:last.volume,turnover,metrics:{...openingMetrics(a.slice(1),barTime),stopPct:.007}};
}
export function matchesBox(g,market){
 return market==='KR'&&g?.kind===BOX&&Object.hasOwn(boxPair,g.symbol)&&boxPair[g.symbol]===g.factor&&
  g.metrics?.stopPct===.007&&g.metrics.close>g.high&&g.high>=g.low&&g.low>0&&g.high/g.low<1.012&&g.volume>g.average&&g.turnover>=2e8;
}

// The comparison retains the original thresholds. The primary ledger uses the relaxed set.
const volume=rows=>rows.reduce((n,x)=>n+x.volume,0);
const averagePrice=rows=>rows.reduce((n,x)=>n+x.close*x.volume,0)/volume(rows);
function completed(rows,bar){
 return rows.length===31&&rows.every((x,i)=>x.time===bar-(30-i)*minute&&x.volume>0&&x.close>0);
}
export function fallingMarket(rows,bar,open,primary=false){
 const a=rows.slice(-31),price=a.at(-1)?.close;
 if(!completed(a,bar)||!(Number.isFinite(open)&&open>0))return null;
 const day=price/open-1,recent=price/a[15].close-1;
 return {day,recent,bar,primary,falling:day<=(primary?-.005:-.01)+1e-10&&recent<=(primary?-.0015:-.0025)+1e-10&&price<averagePrice(a)};
}
// Only the primary 114800 paper sleeve. Stress both sides without changing fills.
export function inverseRangePass(width,ask,bid,fees){
 const adverseBid=bid-(bid<=2000?1:5);
 const cost=adverseBid>0?(ask+(ask<2000?1:5))/adverseBid-1+fees:Infinity;
 return Number.isFinite(width)&&ask>=bid&&width/ask>=2.5*cost;
}
export function inverseImpulse(rows,bar,market){
 const a=rows.slice(-31),x=a.at(-1);
 if(!market?.falling||market.bar!==bar||!completed(a,bar))return null;
 const recent=a.slice(-5),prior=a.slice(-15,-5),metrics=openingMetrics(a.slice(1),bar);
 if(!(x.close>x.open&&x.close>a[29].close&&x.close>=x.low+.6*(x.high-x.low)&&
  x.close>=a[25].close*(market.primary?1.002:1.003)&&x.close>averagePrice(a)&&2*volume(recent)>=volume(prior)&&metrics.turnover5>=2e8))return null;
 if(market.primary){
  const window=a.slice(-15);
  metrics.range15=Math.max(...window.map(r=>r.high))-Math.min(...window.map(r=>r.low));
 }
 return {kind:BOX,...(market.primary?{primaryInverse:true}:{inverseTrial:true}),symbol:'114800',factor:-1,market,metrics:{...metrics,stopPct:.007}};
}
export function eligibleBox(s,g,market){
 if(!s.inverseTrial&&!g?.primaryInverse)return matchesBox(g,market);
 const route=s.inverseTrial?g?.inverseTrial&&!g?.market?.primary:g?.primaryInverse&&g?.market?.primary&&!g?.inverseTrial;
 return !!(market==='KR'&&g?.kind===BOX&&route&&g.symbol==='114800'&&g.factor===-1&&
  g.market?.falling&&g.market.bar===g.metrics?.barTime&&g.metrics?.stopPct===.007);
}

export const OPENING='KOSDAQ_OPEN_30'; // Persisted opening-lot marker, including legacy KOSDAQ lots.
export const openingPairs={
 KOSDAQ:{market:'KR',label:'코스닥150',bull:'229200',bear:'251340',shares:Infinity},
 KOSPI:{market:'KR',label:'코스피200',bull:'069500',bear:'114800',shares:1},
 SP500:{market:'US',label:'S&P 500',bull:'SPY',bear:'SH',shares:1}
};
export function matchesOpening(g,market){
 const pair=openingPairs[g?.pair];
 return !!pair&&pair.market===market&&[1,-1].includes(g.factor)&&
  g.symbol===(g.factor===1?pair.bull:pair.bear)&&g.factor*g.change>=.01-1e-10;
}
const minute=60000;
export function openingDirection(rows,pair='KOSDAQ'){
 if(rows.length!==30||!(rows[0].open>0&&rows[29].close>0))return null;
 const change=rows[29].close/rows[0].open-1;
 if(Math.abs(change)<.01-1e-10)return null;
 return {pair,change,symbol:change>0?openingPairs[pair].bull:openingPairs[pair].bear,factor:change>0?1:-1};
}
export function openingMetrics(rows,now){
 if(rows.length!==30)return null;
 const recent=rows.slice(-15),amount=recent.map(r=>r.close*r.volume);
 const turnover15=amount.reduce((a,b)=>a+b,0);
 const atr=recent.slice(1).reduce((sum,r,i)=>sum+Math.max(r.high-r.low,Math.abs(r.high-recent[i].close),Math.abs(r.low-recent[i].close)),0)/14;
 return {status:'ready',barTime:rows.at(-1).time,asOf:now,close:rows.at(-1).close,
  stopPct:Math.min(.02,Math.max(.008,3*atr/rows.at(-1).close)),
  turnover5:amount.slice(-5).reduce((a,b)=>a+b,0),turnover15,largestBarShare15:Math.max(...amount)/turnover15,
  activeBars5:amount.slice(-5).filter(v=>v>0).length,activeBars15:amount.filter(v=>v>0).length,
  volumeCap:Math.floor(recent.slice(-5).reduce((n,r)=>n+r.volume,0)/500)};
}
export function openingAllowed(s,o,q,now,start,end){
 const g=s.openingETF;
 if(o.tacticalIntraday.kind===BOX){
  return !!(s.minuteScalp&&s.boxEnabled&&s.liquidityPolicy?.enabled&&eligibleBox(s,g,s.regimeAllocation?.market)&&
   g.symbol===o.symbol&&o.type==='ETF'&&g.start===start&&boxWindow(start,end,g.metrics.barTime)&&
   g.metrics.barTime===Math.floor(now/minute)*minute&&tradeQuoteFresh(q,now,start)&&
   (s.inverseTrial||g.primaryInverse||q.price>g.high&&o.limitPrice>g.high)&&Math.abs(q.price/g.metrics.close-1)<=.003&&
   (!g.breakoutClose||Math.abs(q.price/g.breakoutClose-1)<=.003)&&
   g.lower<q.price&&q.price<g.upper&&g.lower<o.limitPrice&&o.limitPrice<g.upper&&
   !(s.eventWatch?.blocks?.[o.symbol]?.until>now)&&!(s.manualSaleBlocks?.[o.symbol]?.until>now));
 }
 return !!(s.minuteScalp&&matchesOpening(g,s.regimeAllocation?.market)&&s.liquidityPolicy?.enabled&&g&&
  g.symbol===o.symbol&&o.type==='ETF'&&o.tacticalIntraday.pair===g.pair&&
  g.start===start&&now>=start+30*minute&&now<start+31*minute&&end>start+150*minute&&
  g.metrics.barTime===start+30*minute&&tradeQuoteFresh(q,now,start)&&Math.abs(q.price/g.metrics.close-1)<=.003&&
  g.lower<q.price&&q.price<g.upper&&g.lower<o.limitPrice&&o.limitPrice<g.upper&&
  !(s.eventWatch?.blocks?.[o.symbol]?.until>now)&&!(s.manualSaleBlocks?.[o.symbol]?.until>now));
}
// A single pass against the observed best ask. The ordinary paper engine checks
// available cash, two-sided depth and recent turnover again before each fill.
export function openingOrder(s,ctx,version,budget){
 const g=s.openingETF,{now,quotes,books,regularStart:start,regularEnd:end}=ctx;
 const {symbol,name,metrics:m,factor}=g,book=books.get(symbol),q=quotes.get(symbol),config=s.paperModel.config;
 const ask=Math.min(...(book?.asks??[]).map(x=>+x.price)),bid=Math.max(...(book?.bids??[]).map(x=>+x.price));
 const box=g.kind===BOX,kind=box?BOX:OPENING;
 const pair=box?{label:'코스피200 박스 돌파',shares:Infinity}:openingPairs[g.pair],us=ctx.market==='US',fx=us?ctx.fx?.rate:1;
 if(!(box?eligibleBox(s,g,ctx.market):matchesOpening(g,ctx.market))||!(fx>0&&Number.isFinite(fx))||
   (us&&!(ctx.fx.from<=now+3000&&ctx.fx.until>now)))return;
 const fee=(config.commissionBps+(box?(s.wallet?.bps??0):us?config.fxSpreadBps:0))/10000;
 const fees=(2*config.commissionBps+conversionBps(s,Math.min(pair.shares*ask*fx,budget,1e6)))/10000;
 const cost=ask/bid-1+fees;
 if(box&&g.primaryInverse&&!inverseRangePass(m.range15,ask,bid,fees))return;
 if(!(ask>=bid&&bid>0&&cost<=(us ? .006 : .0023)+1e-10&&ask<=q?.price*(1+config.limitBps/10000)))return;
 const capacity=(rows,px)=>rows.filter(x=>+x.price===px).reduce((n,x)=>n+Math.floor(x.volume*config.participationPct/100),0);
 const quantity=Math.floor(Math.min(pair.shares,(Math.min(budget,1e6)-(us?2:0))/(ask*fx*(1+fee)),
  capacity(book.asks,ask),capacity(book.bids,bid),m.volumeCap,m.turnover5*.01/ask,m.turnover15*.003/ask));
 if(!(quantity>0))return;
 const order={symbol,name,type:'ETF',side:'BUY',quantity,filledQuantity:0,status:'PENDING',reference:q.price,
  limitPrice:ask,createdAt:now,expiresAt:box?m.barTime+minute:start+31*minute,executionStyle:'MARKETABLE_LIMIT',config:{...config},
  strategyVersion:version+':'+kind,source:'monitor',reason:g.primaryInverse?'하락장 1배 인버스 · 0.7% 손절 / 120분 청산':s.inverseTrial?'하락장 1배 인버스 비교 · 0.7% 손절 / 120분 청산':box?'코스피200 '+(factor>0?'레버리지':'인버스 2X')+' · 20분 박스 상단 '+g.high+' 돌파 · 0.7% 손절 / 120분 청산':pair.label+' 개장 30분 '+(g.change*100).toFixed(2)+'% · '+(factor===1?'상승 ETF':'인버스')+' · 변동성 손절/개장 150분 청산',
  tacticalIntraday:{version,kind,...(g.primaryInverse?{primaryInverse:true,market:g.market}:s.inverseTrial?{inverseTrial:true,market:g.market}:box?{boxHigh:g.high,boxLow:g.low,triggerHigh:g.triggerHigh,triggerVolume:g.volume,volumeRatio:g.volume/g.average}:{}),pair:g.pair,indexChange:g.change,barTime:m.barTime,direction:factor>0?'UP':'DOWN',factor,
   reference:ask,stop:ask*(1-m.stopPct),riskPct:m.stopPct,high:ask,exitAt:box?now+120*minute:start+150*minute,estimatedCostPct:cost}};
 if(!openingAllowed(s,order,q,now,start,end))return;
 order.id='sim:'+ctx.market+':'+(++s.nextPaperOrder);
 s.paperOrders.push(order);
}
