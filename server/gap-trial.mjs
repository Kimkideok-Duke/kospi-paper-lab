import {rowsOf} from './tactical-intraday.mjs';
import {tradeQuoteFresh} from './quote-valuation.mjs';

const MIN=60000,BULL='069500',BEAR='114800',seed=1_000_000;
export function gapChoice(previous,open,close){
 if(![previous,open,close].every(n=>Number.isFinite(n)&&n>0))return null;
 const gap=100*(open/previous-1),move=100*(close/open-1);
 const reason=Math.abs(gap)<.5-1e-9?'시가 갭 0.5% 미달':Math.abs(move)<.25-1e-9?'첫 60분 변동 0.25% 미달':
  gap*move>=0?'시가 갭과 장중 방향 일치':null;
 return {gap,move,reason,symbol:reason?null:gap>0?BULL:BEAR};
}
function validBars(rows,start){
 return rows.length===60&&rows.every((r,i)=>r.time===start+(i+1)*MIN)&&rows[0].volume>0&&rows[59].volume>0;
}
function liquid(rows){
 const v=rows.slice(-15).map(r=>r.close*r.volume),sum=a=>a.reduce((n,x)=>n+x,0);
 return v.every(x=>x>0)&&sum(v)>=2e9&&sum(v.slice(-5))>=5e8&&Math.max(...v)<=sum(v)*.6;
}
const cost=(price,bps,buy)=>price+(buy?1:-1)*Math.ceil(price*bps/10000);
// A single simulated order walks displayed prices, then rounds its fee up once.
export function gapFill(book,now,start,{buy,bps,budget=0,remaining=0,entry,after=0}){
 const stamp=Date.parse(book?.timestamp);
 if(book?.currency!=='KRW'||!(stamp>=start&&stamp>after&&now-stamp<=30000&&stamp<=now+3000))return;
 const levels=side=>(book[side]??[]).map(l=>({price:+l.price,volume:+l.volume}))
  .filter(l=>Number.isSafeInteger(l.volume)&&l.volume>0&&Number.isSafeInteger(l.price)&&l.price>0);
 const bids=levels('bids').sort((a,b)=>b.price-a.price),asks=levels('asks').sort((a,b)=>a.price-b.price);
 if(!bids.length||!asks.length||asks[0].price<bids[0].price||buy&&asks[0].price/bids[0].price>1.002000001)return;
 let gross=0,quantity=0;
 const cap=buy?Math.floor(budget*10000/(10000+bps)):0;
 for(const {price,volume} of buy?asks:bids){
  if(buy&&entry&&!(price>entry.lower&&price<entry.upper&&Math.abs(price/entry.reference-1)<=.003000001))break;
  const n=Math.min(volume,buy?Math.floor((cap-gross)/price):remaining-quantity);
  if(!(n>0))break;
  gross+=n*price;quantity+=n;
 }
 if(!quantity)return;
 const settlement=cost(gross,bps,buy);
 if(buy&&settlement>budget)return;
 return {stamp,gross,quantity,settlement};
}
export async function monitorGap(s,client,{start,end,date,now,load}){
 const l=s.scalpLedger;
 if(!l||!s.paperModel?.enabled||s.calendar?.result?.today?.date!==date||!(now>=start&&now<end))return;
 const g=l.gapTrial??={history:[],started:now};
 const enter=start+60*MIN,exit=Math.min(start+370*MIN,end-10*MIN);
 const p=g.position;
 if(!p&&g.done===date)return;
 if(!p&&now<enter+5000){g.status='개장 60분 완료봉 대기';return;}
 if(!p&&(now>=enter+MIN||exit<=enter+MIN)){
  g.done=date;g.status='진입 시간 종료 · 소급 매수 없음';
  g.history.push({date,reason:g.attemptDate===date?g.lastReason??g.status:g.status});return;
 }
 const selling=!!p&&(date!==p.date||now>=p.exitAt);
 const adding=p?.fillMore&&!selling&&now<enter+MIN;
 if(now-(g.checked??0)<(p&&!selling&&!adding?60000:10000)&&g.selling===selling&&g.attemptDate===date)return;
 g.checked=now;g.selling=selling;g.attemptDate=date;
 function wait(reason){g.lastReason=reason;g.status=reason;}
 try{
  let entry=p;
  if(!p){
   const previous=s.calendar.result.previousBusinessDay?.date;
   const prior=s.regimeAllocation?.assets?.[BULL]?.at(-1);
   if(!previous||previous>=date||prior?.date!==previous)return wait('전 거래일 종가 대기');
   const read=async symbol=>rowsOf(await client.get('candles',{symbol,count:65,interval:'1m',adjusted:false}),start,enter);
   const index=await read(BULL);
   if(!validBars(index,start))return wait('지수 ETF 60분 완료봉 대기');
   const choice=gapChoice(prior.close,index[0].open,index.at(-1).close);
   if(!choice)return wait('기준가격 확인 대기');
   if(choice.reason){g.done=date;g.status=choice.reason;g.history.push({...choice,date});return;}
   const {symbol}=choice,rows=symbol===BULL?index:await read(symbol);
   if(!validBars(rows,start)||!liquid(rows)||!liquid(index))return wait('분봉 거래대금·연속성 미충족');
   const info=(await client.get('stocks',{symbols:symbol},true))?.find(x=>x.symbol===symbol);
   if(info?.status!=='ACTIVE'||info.currency!=='KRW'||!String(info.securityType).includes('ETF')||
    +info.leverageFactor!==(symbol===BULL?1:-1))return wait('거래 상태·배율 확인 대기');
   const alerts=await client.get('stocks/'+symbol+'/warnings',{},true);
   if(!Array.isArray(alerts)||alerts.length||s.eventWatch?.blocks?.[symbol]?.until>now)return wait('종목 경고·이벤트 보류');
   const limits=await client.get('price-limits',{symbol},true);
   if(!(Math.abs(Date.parse(limits?.timestamp)-now)<=90000))return wait('가격 제한 확인 대기');
   entry={...choice,date,exitAt:exit,reference:rows.at(-1).close,lower:+limits.lowerLimitPrice,upper:+limits.upperLimitPrice,
    bps:s.paperModel.config.commissionBps};
  }
  const symbols=[...new Set([entry.symbol,BULL])];
  const quotes=await load(client,symbols),books=new Map();
  if(!p||selling||adding)for(const symbol of symbols){
   try{books.set(symbol,await client.get('orderbook',{symbol},true));}
   catch(e){if(!selling||symbol===entry.symbol)throw e;}
  }
  const at=Date.now();
  if(at>=end||((!p||adding)&&at>=enter+MIN))return wait('호가 조회 중 거래 시간 종료');
  const quote=quotes.get(entry.symbol);
  if(!tradeQuoteFresh(quote,at,start))return wait('신선한 시세 대기');
  if(p&&!selling&&!adding){p.mark=quote.price;p.markAt=quote.time;g.status='보유 중 · 시간 청산 대기';return;}
  const book=books.get(entry.symbol),indexBook=books.get(BULL);
  if(!selling){
   if(s.eventWatch?.blocks?.[entry.symbol]?.until>at)return wait('종목 이벤트 · 추가 매수 보류');
   const budget=p?.budget??Math.min(seed,seed+(g.realized??0));
   const buy=gapFill(book,at,start,{buy:true,bps:entry.bps,budget:budget-(p?.paid??0),entry,after:p?.lastBuy??enter-1});
   if(!buy)return wait(p?'매수 잔량 확인 중':'호가·가격 제한 또는 별도 잔고 확인 대기');
   if(!p){
    const index=gapFill(indexBook,at,start,{buy:true,bps:entry.bps,budget:seed});
    if(!index||!tradeQuoteFresh(quotes.get(BULL),at,start))return wait('비교 지수 호가 대기');
    g.position={...entry,budget,quantity:0,gross:0,paid:0,time:at,indexPaid:index.settlement,indexQuantity:index.quantity};
   }
   const lot=g.position;
   lot.quantity+=buy.quantity;lot.gross+=buy.gross;lot.paid+=buy.settlement;
   lot.price=lot.gross/lot.quantity;lot.lastBuy=buy.stamp;
   lot.mark=quote.price;lot.markAt=quote.time;
   lot.fillMore=lot.budget-lot.paid>=cost(Math.ceil(lot.reference*.997),lot.bps,true);
   g.done=date;g.status=lot.quantity+'주 모의 매수 · '+(lot.fillMore?'잔량 확인 중':'시간 청산 대기');return;
  }
  const quantity=p.quantity??1;
  const sell=gapFill(book,at,start,{buy:false,bps:p.bps,remaining:quantity-(p.soldQty??0),after:p.lastSale??p.exitAt-1});
  if(!sell)return wait('매도 호가 재확인 중');
  p.lastSale=sell.stamp;p.mark=quote.price;p.markAt=quote.time;
  p.soldQty=(p.soldQty??0)+sell.quantity;
  p.soldGross=(p.soldGross??0)+sell.gross;p.received=(p.received??0)+sell.settlement;
  if(p.symbol!==BULL&&p.indexReceived==null){
   const index=gapFill(indexBook,at,start,{buy:false,bps:p.bps,remaining:p.indexQuantity??1});
   if(index?.quantity===(p.indexQuantity??1))p.indexReceived=index.settlement;
  }
  if(p.soldQty<quantity)return wait('부분 청산 · '+(quantity-p.soldQty)+'주 매도 대기');
  const pnl=p.received-p.paid,benchmark=p.symbol===BULL?100*pnl/p.paid:
   p.indexReceived!=null?100*(p.indexReceived-p.indexPaid)/p.indexPaid:null;
  g.history.push({...p,quantity,soldAt:at,sold:p.soldGross/quantity,pnl,ret:100*pnl/p.paid,benchmark});
  g.realized=(g.realized??0)+pnl;g.position=null;g.done=date;g.status=quantity+'주 모의 청산 완료';
 }catch{wait(selling?'청산 시세 조회 재시도':'갭 전략 자료 조회 재시도');}
}
export function gapView(g){
 const history=g?.history??[],trades=history.filter(x=>Number.isFinite(x.pnl)),paired=trades.filter(x=>Number.isFinite(x.benchmark));
 const mean=(list,f)=>list.length?list.reduce((n,x)=>n+f(x),0)/list.length:null;
 let realized=0,high=0,dd=0;
 for(const x of trades){realized+=x.pnl;high=Math.max(high,realized);dd=Math.min(dd,realized-high);}
 const p=g?.position,remaining=p?(p.quantity??1)-(p.soldQty??0):0;
 const unrealized=p?(p.received??0)+cost(p.mark*remaining,p.bps,false)-p.paid:0;
 return {seed,remaining,realized,dd,unrealized,total:seed+realized+unrealized,position:p,status:g?.status??'정규장 대기',
  count:trades.length,wins:trades.filter(x=>x.pnl>0).length,average:mean(trades,x=>x.ret),
  excess:mean(paired,x=>x.ret-x.benchmark),paired:paired.length,history:history.slice(-100).reverse()};
}
