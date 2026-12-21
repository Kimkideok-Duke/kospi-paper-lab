import {tradeQuoteFresh} from './quote-valuation.mjs';
import {refreshScalpRate} from './scalp-wallet.mjs';
import {executeScalp,scalpSymbols,splitSignals} from './scalp-ledger.mjs';
import {allocationAssets,allocationMarket,allocationRegular,refreshAllocationDaily,allocationWindow} from './regime-allocation.mjs';
import {quoteMap,execute,account} from './engine.mjs';
import {usdQuoteMap,validFx,executeUs,usAccount} from './us-engine.mjs';
import {markPaper} from './paper-model.mjs';
import {recordAnalytics} from './paper-analytics.mjs';
import {recordReviewEvidence} from './daily-review.mjs';
import {observeMarket,observeCandles,adaptiveBuyPlan} from './adaptive-strategy.mjs';
import {reviewStageCandidates} from './staged-entry.mjs';
import {allowsCarry,prepareTacticalScan,tacticalEnabled} from './tactical-intraday.mjs';
// Both the five-minute batch and monitor may reach this minute. Only one
// observation may count, including when the quote or the completed bar is missing.
export async function reviewAllocationMinute(state,client,{now,quotes,fx,monitor=false}){
 const a=state.regimeAllocation,bar=Math.floor(now/60000)*60000;
 if(!allowsCarry(state)||!state.stagedEntryPolicy||!a?.enabled||!a.signal?.ready||
    !allocationWindow(state,now)||a.signalDate!==state.calendar.result.today.date||
    (monitor&&now-bar<5000))return;
 const market=allocationMarket(state),start=Date.parse(allocationRegular(state).startTime);
 for(const target of allocationAssets(state)){
  const symbol=target.symbol;
  if(!(a.weights[symbol]>0)||!state.positions.some(p=>p.symbol===symbol&&p.regimeAllocation?.version===a.version&&p.stagedEntry))continue;
  a.reviewMinutes??={};a.stageApprovals??={};
  if(a.reviewMinutes[symbol]===bar)continue;
  a.reviewMinutes[symbol]=bar;
  a.stageApprovals[symbol]=null;
  let plan=null;
  if(tradeQuoteFresh(quotes.get(symbol),now,start)&&
     (market==='KR'||(fx?.rate>0&&fx.from<=now+3000&&fx.until>now))){
   const existing=state.adaptiveStrategy?.assets?.[symbol]?.indicators;
   if(existing?.barTime!==bar){
    const series=await client.get('candles',{symbol,interval:'1m',count:61,adjusted:false},true);
    observeCandles(state,symbol,series,{now:Date.now(),start,currency:market==='US'?'USD':'KRW'});
   }
   plan=adaptiveBuyPlan(state,target,Date.now());
  }
  const finish=Date.now();
  if(finish>=bar+60000||!allocationWindow(state,finish))continue;
  const candidate={...target,isAddition:true,indicatorEntry:plan};
  const approved=reviewStageCandidates(state,[candidate],{now:finish,market,quotes,fx:market==='KR'?1:fx?.until>finish?fx.rate:NaN,minuteReview:true});
  a.stageApprovals[symbol]=approved[0]?.stagedEntry??null;
 }
}

export async function scanAllocation(state,slot,client,now){
 const market=allocationMarket(state),currency=market==='US'?'USD':'KRW',assets=allocationAssets(state),benchmark=market==='US'?'SPY':'069500',date=slot.date,r=allocationRegular(state),start=Date.parse(r?.startTime),end=Date.parse(r?.singlePriceAuctionStartTime??r?.endTime);
 if(state.calendar?.result?.today?.date!==date||!Number.isFinite(start)||!Number.isFinite(end)||now<start||now>=end&&!slot.review||slot.sessionKind&&slot.sessionKind!=='REGULAR')return{status:'outside',message:'대응형 배분 신규 분석은 정규장에서만 실행합니다.',trades:[]};
 await refreshAllocationDaily(state,client,date,now);
 if(market==='KR')await refreshScalpRate(state.scalpLedger,client,Date.now());
 let fx=market==='US'?validFx(await client.get('exchange-rate',{baseCurrency:'USD',quoteCurrency:'KRW'}),Date.now()):{rate:1,from:now,until:now+60000};if(market==='US')state.fx=fx;
 const a=state.regimeAllocation,symbols=[...new Set([...scalpSymbols(state),...assets.map(x=>x.symbol),...state.positions.map(x=>x.symbol),...state.paperOrders.filter(o=>['PENDING','PARTIAL_FILLED'].includes(o.status)).map(x=>x.symbol)])],raw=await client.get('prices',{symbols:symbols.join(',')}),quotes=market==='US'?usdQuoteMap(raw):quoteMap(raw);
 let index,indexObservedAt=Date.now(),previousIndex;
 if(market==='KR'){index=(await client.get('market-indicators/prices',{symbols:'KOSPI'},true))?.find(x=>x.symbol==='KOSPI');indexObservedAt=Date.now();const series=await client.get('market-indicators/KOSPI/candles',{interval:'1d',count:3},true);previousIndex=Number(series?.candles?.find(x=>String(x.timestamp).slice(0,10)===state.calendar.result.previousBusinessDay?.date)?.closePrice);}else{const q=quotes.get('SPY');index=q?{lastPrice:q.price,timestamp:new Date(q.time).toISOString()}:null;previousIndex=a.assets.SPY?.at(-1)?.close;}
 const target=assets.find(x=>a.weights[x.symbol]>0),books=new Map();
 if(target){a.eligibility??={};const warnings=await client.get('stocks/'+target.symbol+'/warnings',{},true),limits=market==='KR'?await client.get('price-limits',{symbol:target.symbol},true):{lowerLimitPrice:1e-9,upperLimitPrice:Number.MAX_VALUE,timestamp:new Date(Date.now()).toISOString()};a.eligibility[target.symbol]={date,allowed:Array.isArray(warnings)&&warnings.length===0,lower:Number(limits?.lowerLimitPrice),upper:Number(limits?.upperLimitPrice),time:Date.parse(limits?.timestamp)};}
 observeMarket(state,{market,date,kind:'REGULAR',start,now:Date.now(),quotes});
 if(allowsCarry(state)&&!slot.manual&&!slot.event&&!slot.review)
  await reviewAllocationMinute(state,client,{now:Date.now(),quotes,fx});
 else if(target&&state.positions.some(p=>p.symbol===target.symbol&&p.regimeAllocation)&&!slot.manual&&!slot.event&&!slot.review&&allocationWindow(state,Date.now())){
  const series=await client.get('candles',{symbol:target.symbol,interval:'1m',count:61,adjusted:false},true);observeCandles(state,target.symbol,series,{now:Date.now(),start,currency});
  const candidate={...target,isAddition:true,indicatorEntry:adaptiveBuyPlan(state,target,Date.now())},approved=reviewStageCandidates(state,[candidate],{now:Date.now(),market,quotes,fx:fx.rate});a.stageApprovals[target.symbol]=approved[0]?.stagedEntry??null;
 }
 await prepareTacticalScan(state,slot,client,{now:Date.now(),start,end,quotes});
 if(!slot.manual&&!slot.event&&!slot.review)splitSignals(state,Date.now());
 const tacticalSymbols=tacticalEnabled(state)?Object.values(state.tacticalIntraday.signals).filter(g=>Date.now()-g.time<=360000).map(g=>g.symbol):[];
 for(const symbol of [...new Set([...state.positions.map(p=>p.symbol),...(target?[target.symbol]:[]),...tacticalSymbols,...scalpSymbols(state,true),...state.paperOrders.filter(o=>['PENDING','PARTIAL_FILLED'].includes(o.status)).map(o=>o.symbol)])])if(tradeQuoteFresh(quotes.get(symbol),Date.now(),start))books.set(symbol,await client.get('orderbook',{symbol},true));
 if(market==='US'&&Date.now()>=fx.until-1000){fx=validFx(await client.get('exchange-rate',{baseCurrency:'USD',quoteCurrency:'KRW'}),Date.now());state.fx=fx;}
 const finish=Date.now();markPaper(state,market,quotes,fx,finish);const before=market==='US'?usAccount(state).total:account(state).total;
 const trades=market==='US'?executeUs(state,{now:finish,slot:{...slot,regularStart:start,regularEnd:end,sessionKind:'REGULAR'},quotes,books,fx,candidates:[],event:slot.event}):execute(state,{now:finish,regularStart:start,regularEnd:end,sessionKind:'REGULAR',quotes,books,candidates:[],manual:slot.manual,event:slot.event});
 executeScalp(state,{market,now:finish,regularStart:start,regularEnd:end,sessionKind:'REGULAR',quotes,books,fx,manual:slot.manual,event:slot.event,review:slot.review});
 state.latest={at:finish,observed:quotes.size,universe:6+(tacticalEnabled(state)?((state.tacticalIntraday.market?.direction==='DOWN'?1:0)+(market==='US'&&state.tacticalIntraday.market?.direction!=='UP'?0:(state.universe?.stocks??[]).filter(s=>s.type==='주식').length)):0),etfs:6+(tacticalEnabled(state)&&state.tacticalIntraday.market?.direction==='DOWN'?1:0),candidates:(target?1:0)+tacticalSymbols.length,index:Number(index?.lastPrice)||null,indexAt:Date.parse(index?.timestamp)||null,indexObservedAt,indexDate:date,indexName:market==='US'?'SPY(S&P500 ETF)':'KOSPI',indexPreviousClose:previousIndex||null,indexChange:Number(index?.lastPrice)>0&&previousIndex>0?(Number(index.lastPrice)/previousIndex-1)*100:null,missing:[...(client.missing??[])]};
 state.history.push({time:finish,total:market==='US'?usAccount(state).total:account(state).total,...(market==='US'?{fxRate:fx.rate}:{})});
 const benchmarks=quotes.has(benchmark)?[{symbol:benchmark,name:benchmark,price:quotes.get(benchmark).price,time:quotes.get(benchmark).time,fx:fx.rate}]:[];
 if(market==='KR'&&Number(index?.lastPrice)>0)benchmarks.push({symbol:'KOSPI',name:'코스피',price:Number(index.lastPrice),time:Date.parse(index.timestamp),fx:1});
 recordAnalytics(state,market,finish,benchmarks,before);recordReviewEvidence(state,market,quotes,fx,finish);
 return{status:slot.review?'review':'ok',message:(market==='US'?'미국 ':'국내 ')+'대응형 자산배분 · '+a.status+' · 목표 '+(target?.name??'현금')+(tacticalEnabled(state)?' · 현금 단타 '+state.tacticalIntraday.status:'')+' · '+trades.length+'건 모의 체결',trades};
}
