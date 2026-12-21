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
function best(book,now,start,buy){
 const stamp=Date.parse(book?.timestamp);
 if(book?.currency!=='KRW'||!(stamp>=start&&now-stamp<=30000&&stamp<=now+3000))return;
 const levels=side=>(book[side]??[]).filter(l=>+l.volume>=1&&+l.price>0&&Number.isSafeInteger(+l.price));
 const bid=Math.max(...levels('bids').map(l=>+l.price)),ask=Math.min(...levels('asks').map(l=>+l.price));
 if(!(ask>=bid&&bid>0&&Number.isFinite(ask))||(buy&&ask/bid>1.002000001))return;
 return buy?ask:bid;
}
// A paired one-share observation, entirely separate from both account order books.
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
 if(now-(g.checked??0)<(p&&!selling?60000:10000)&&g.selling===selling&&g.attemptDate===date)return;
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
  if(!p||selling)for(const symbol of symbols)books.set(symbol,await client.get('orderbook',{symbol},true));
  const at=Date.now();
  if(at>=end||(!p&&at>=enter+MIN))return wait('호가 조회 중 거래 시간 종료');
  const quote=quotes.get(entry.symbol);
  if(!tradeQuoteFresh(quote,at,start))return wait('신선한 시세 대기');
  if(p&&!selling){p.mark=quote.price;p.markAt=quote.time;g.status='보유 중 · 시간 청산 대기';return;}
  const price=best(books.get(entry.symbol),at,start,!p),indexPrice=best(books.get(BULL),at,start,!p);
  if(!price)return wait(selling?'매도 호가 재확인 중':'매수 호가 재확인 중');
  if(!p){
   if(!indexPrice||!tradeQuoteFresh(quotes.get(BULL),at,start))return wait('비교 지수 호가 대기');
   if(!(entry.lower>0&&price>entry.lower&&price<entry.upper&&Math.abs(price/entry.reference-1)<=.003))return wait('가격 이탈 · 매수 보류');
   const paid=cost(price,entry.bps,true);
   if(paid>seed+(g.realized??0))return wait('별도 원장 잔고 부족');
   g.position={...entry,price,paid,indexPaid:cost(indexPrice,entry.bps,true),time:at,mark:quote.price,markAt:quote.time};
   g.done=date;g.status='1주 모의 매수 · 시간 청산 대기';return;
  }
  const pnl=cost(price,p.bps,false)-p.paid;
  const benchmark=indexPrice?100*(cost(indexPrice,p.bps,false)-p.indexPaid)/p.indexPaid:null;
  g.history.push({...p,soldAt:at,sold:price,pnl,ret:100*pnl/p.paid,benchmark});
  g.realized=(g.realized??0)+pnl;g.position=null;g.done=date;g.status='모의 청산 완료';
 }catch{wait(selling?'청산 시세 조회 재시도':'갭 전략 자료 조회 재시도');}
}
export function gapView(g){
 const history=g?.history??[],trades=history.filter(x=>Number.isFinite(x.pnl)),paired=trades.filter(x=>Number.isFinite(x.benchmark));
 const mean=(list,f)=>list.length?list.reduce((n,x)=>n+f(x),0)/list.length:null;
 let realized=0,high=0,dd=0;
 for(const x of trades){realized+=x.pnl;high=Math.max(high,realized);dd=Math.min(dd,realized-high);}
 const p=g?.position,unrealized=p?cost(p.mark,p.bps,false)-p.paid:0;
 return {seed,realized,dd,unrealized,total:seed+realized+unrealized,position:p,status:g?.status??'정규장 대기',
  count:trades.length,wins:trades.filter(x=>x.pnl>0).length,average:mean(trades,x=>x.ret),
  excess:mean(paired,x=>x.ret-x.benchmark),paired:paired.length,history:history.slice(-100).reverse()};
}
