import {conversionBps} from './scalp-wallet.mjs';
import {tradeQuoteFresh} from './quote-valuation.mjs';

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
 const pair=openingPairs[g.pair],us=ctx.market==='US',fx=us?ctx.fx?.rate:1;
 if(!matchesOpening(g,ctx.market)||!(fx>0&&Number.isFinite(fx))||
   (us&&!(ctx.fx.from<=now+3000&&ctx.fx.until>now)))return;
 const fee=(config.commissionBps+(us?config.fxSpreadBps:0))/10000;
 const cost=ask/bid-1+(2*config.commissionBps+conversionBps(s,Math.min(pair.shares*ask*fx,budget,1e6)))/10000;
 if(!(ask>=bid&&bid>0&&cost<=(us ? .006 : .0023)+1e-10&&ask<=q?.price*(1+config.limitBps/10000)))return;
 const capacity=(rows,px)=>rows.filter(x=>+x.price===px).reduce((n,x)=>n+Math.floor(x.volume*config.participationPct/100),0);
 const quantity=Math.floor(Math.min(pair.shares,(Math.min(budget,1e6)-(us?2:0))/(ask*fx*(1+fee)),
  capacity(book.asks,ask),capacity(book.bids,bid),m.volumeCap,m.turnover5*.01/ask,m.turnover15*.003/ask));
 if(!(quantity>0))return;
 const order={symbol,name,type:'ETF',side:'BUY',quantity,filledQuantity:0,status:'PENDING',reference:q.price,
  limitPrice:ask,createdAt:now,expiresAt:start+31*minute,executionStyle:'MARKETABLE_LIMIT',config:{...config},
  strategyVersion:version+':'+OPENING,source:'monitor',reason:pair.label+' 개장 30분 '+(g.change*100).toFixed(2)+'% · '+(factor===1?'상승 ETF':'인버스')+' · 변동성 손절/개장 150분 청산',
  tacticalIntraday:{version,kind:OPENING,pair:g.pair,indexChange:g.change,barTime:m.barTime,direction:factor===1?'UP':'DOWN',factor,
   reference:ask,stop:ask*(1-m.stopPct),riskPct:m.stopPct,high:ask,exitAt:start+150*minute,estimatedCostPct:cost}};
 if(!openingAllowed(s,order,q,now,start,end))return;
 order.id='sim:'+ctx.market+':'+(++s.nextPaperOrder);
 s.paperOrders.push(order);
}
