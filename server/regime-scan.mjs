import {ALLOCATION_ASSETS,refreshAllocationDaily,allocationWindow} from './regime-allocation.mjs';
import {quoteMap,execute,account} from './engine.mjs';
import {markPaper} from './paper-model.mjs';
import {recordAnalytics} from './paper-analytics.mjs';
import {recordReviewEvidence} from './daily-review.mjs';
import {observeMarket,observeCandles,adaptiveBuyPlan} from './adaptive-strategy.mjs';
import {reviewStageCandidates} from './staged-entry.mjs';
import {prepareTacticalScan,tacticalEnabled} from './tactical-intraday.mjs';
export async function scanAllocation(state,slot,client,now){
 const date=slot.date,r=state.calendar?.result?.today?.integrated?.regularMarket,start=Date.parse(r?.startTime),end=Date.parse(r?.singlePriceAuctionStartTime??r?.endTime);
 if(state.calendar?.result?.today?.date!==date||!Number.isFinite(start)||!Number.isFinite(end)||now<start||now>=end)return {status:'outside',message:'대응형 자산배분은 정규장에서만 실행합니다.',trades:[]};
 await refreshAllocationDaily(state,client,date,now);
 const a=state.regimeAllocation,symbols=[...new Set([...ALLOCATION_ASSETS.map(x=>x.symbol),...state.positions.map(x=>x.symbol),...state.paperOrders.filter(o=>['PENDING','PARTIAL_FILLED'].includes(o.status)).map(x=>x.symbol)])],quotes=quoteMap(await client.get('prices',{symbols:symbols.join(',')}));
 const index=(await client.get('market-indicators/prices',{symbols:'KOSPI'},true))?.find(x=>x.symbol==='KOSPI'),indexObservedAt=Date.now(),indexSeries=await client.get('market-indicators/KOSPI/candles',{interval:'1d',count:3},true),previousIndex=indexSeries?.candles?.find(x=>String(x.timestamp).slice(0,10)===state.calendar.result.previousBusinessDay?.date);
 const target=ALLOCATION_ASSETS.find(x=>a.weights[x.symbol]>0),books=new Map();
 if(target){a.eligibility??={};const warnings=await client.get('stocks/'+target.symbol+'/warnings',{},true),limits=await client.get('price-limits',{symbol:target.symbol},true);a.eligibility[target.symbol]={date,allowed:Array.isArray(warnings)&&warnings.length===0,lower:Number(limits?.lowerLimitPrice),upper:Number(limits?.upperLimitPrice),time:Date.parse(limits?.timestamp)};}
 observeMarket(state,{market:'KR',date,kind:'REGULAR',start,now:Date.now(),quotes});
 if(target&&state.positions.some(p=>p.symbol===target.symbol&&p.regimeAllocation)&&!slot.manual&&!slot.event&&allocationWindow(state,Date.now())){
  const series=await client.get('candles',{symbol:target.symbol,interval:'1m',count:61,adjusted:false},true);observeCandles(state,target.symbol,series,{now:Date.now(),start,currency:'KRW'});
  const candidate={...target,isAddition:true,indicatorEntry:adaptiveBuyPlan(state,target,Date.now())},approved=reviewStageCandidates(state,[candidate],{now:Date.now(),market:'KR',quotes,fx:1});
  a.stageApprovals[target.symbol]=approved[0]?.stagedEntry??null;
 }
 await prepareTacticalScan(state,slot,client,{now:Date.now(),start,end,quotes});
 const tacticalSymbols=tacticalEnabled(state)?Object.values(state.tacticalIntraday.signals).filter(g=>Date.now()-g.time<=360000).map(g=>g.symbol):[];
 for(const symbol of [...new Set([...state.positions.map(p=>p.symbol),...(target?[target.symbol]:[]),...tacticalSymbols,...state.paperOrders.filter(o=>['PENDING','PARTIAL_FILLED'].includes(o.status)).map(o=>o.symbol)])])books.set(symbol,await client.get('orderbook',{symbol},true));
 const finish=Date.now();markPaper(state,'KR',quotes,null,finish);const before=account(state).total;
 const trades=execute(state,{now:finish,regularStart:start,regularEnd:end,sessionKind:'REGULAR',quotes,books,candidates:[],manual:slot.manual,event:slot.event});
 state.latest={at:finish,observed:quotes.size,universe:6+(tacticalEnabled(state)?(state.tacticalIntraday.market?.direction==='DOWN'?1:(state.universe?.stocks??[]).filter(s=>s.type==='주식').length):0),etfs:6+(tacticalEnabled(state)&&state.tacticalIntraday.market?.direction==='DOWN'?1:0),candidates:(target?1:0)+tacticalSymbols.length,index:Number(index?.lastPrice)||null,indexAt:Date.parse(index?.timestamp)||null,indexObservedAt,indexDate:date,indexName:'KOSPI',indexPreviousClose:Number(previousIndex?.closePrice)||null,indexChange:Number(index?.lastPrice)>0&&Number(previousIndex?.closePrice)>0?(Number(index.lastPrice)/Number(previousIndex.closePrice)-1)*100:null,missing:[...(client.missing??[])]};
 state.history.push({time:finish,total:account(state).total});
 recordAnalytics(state,'KR',finish,[...(quotes.has('069500')?[{symbol:'069500',name:'KODEX 200',price:quotes.get('069500').price,time:quotes.get('069500').time,fx:1}]:[]),...(Number(index?.lastPrice)>0?[{symbol:'KOSPI',name:'코스피',price:Number(index.lastPrice),time:Date.parse(index.timestamp),fx:1}]:[])],before);recordReviewEvidence(state,'KR',quotes,{rate:1},finish);
 return {status:'ok',message:'대응형 자산배분 · '+a.status+' · 목표 '+(target?.name??'현금')+(tacticalEnabled(state)?' · 현금 단타 '+state.tacticalIntraday.status:'')+' · '+trades.length+'건 모의 체결',trades};
}
