import {createHash} from 'node:crypto';
import {StudyAccount,chooseWeights,LONG,INVERSE,weekKey} from './benchmark-study.mjs';
import {settlement} from './candle-backtest.mjs';

export const ASSETS=Object.freeze([LONG,'229200','411060','148070','261240']);
export const TAXABLE=new Set(['411060','148070','261240',INVERSE]);
const change=(a,b)=>(a/b-1)*100;
const med=xs=>[...xs].sort((a,b)=>a-b)[Math.floor(xs.length/2)];
const memo=new WeakMap();
export function signalMetrics(features,index,day,momentumDays=20,trendDays=20,stock=false){
  let cache=memo.get(features);if(!cache){cache=new Map();memo.set(features,cache);}
  const key=[index,day,momentumDays,trendDays,stock].join(':');if(cache.has(key))return cache.get(key);
  const length=Math.max(momentumDays+1,trendDays,stock?21:6);
  if(day<length)return null;
  const rows=features.rows.slice(day-length,day).map(r=>r[index]);if(rows.some(r=>!r||!(r.close>0)))return null;
  const last=rows.at(-1).close,tail=rows.slice(-Math.min(21,rows.length)),returns=tail.slice(1).map((r,i)=>change(r.close,tail[i].close));
  const result={close:last,returnPct:change(last,rows.at(-momentumDays-1).close),ma:rows.slice(-trendDays).reduce((s,r)=>s+r.close,0)/trendDays,
    volatility:Math.sqrt(returns.reduce((s,r)=>s+r*r,0)/returns.length),smoothness:returns.filter(r=>r>0).length/returns.length,amount:med(tail.slice(-20).map(r=>r.amount))};
  for(const period of [2,5]){const recent=rows.slice(-period-1),deltas=recent.slice(1).map((r,i)=>r.close-recent[i].close),gains=deltas.reduce((s,d)=>s+Math.max(0,d),0),losses=deltas.reduce((s,d)=>s+Math.max(0,-d),0);result['rsi'+period]=losses===0?(gains?100:50):100-100/(1+gains/losses);}
  cache.set(key,result);return result;
}
export function regime(features,index,day,cfg){
  const votes=[];
  for(let lag=0;lag<(cfg.confirm??1);lag++){
    const m=signalMetrics(features,index,day-lag,cfg.marketMomentum??Math.min(20,cfg.marketDays??20),cfg.marketDays??20);
    if(!m)return 'WARMUP';const band=(cfg.band??.5)/100;
    votes.push(m.close>m.ma*(1+band)&&(cfg.filterPriceOnly||m.returnPct>0)?'UP':m.close<m.ma*(1-band)&&(cfg.filterPriceOnly||m.returnPct<0)?'DOWN':'NEUTRAL');
  }
  return votes.every(x=>x==='UP')?'UP':votes.every(x=>x==='DOWN')?'DOWN':'NEUTRAL';
}
export function makeConfig(input){
  const normalized={family:'search',kind:'stocks',momentum:20,trend:20,marketDays:20,marketMomentum:20,band:.5,confirm:1,n:10,buffer:2,cycle:'weekly',rank:'momentum',gross:1,stop:7,commonOnly:true,core:0,inverse:false,...input};
  if(normalized.marketDays===0){normalized.marketMomentum=0;normalized.band=0;normalized.confirm=1;}
  if(normalized.kind==='index')Object.assign(normalized,{momentum:normalized.marketMomentum,trend:normalized.marketDays,cycle:'daily',n:1,buffer:1,rank:'momentum',core:0,commonOnly:false});
  if(normalized.kind==='stocks')normalized.inverse=false;
  if(normalized.kind==='reversal')Object.assign(normalized,{rsiDays:input.rsiDays??2,entryRsi:input.entryRsi??10,maxHold:input.maxHold??3,cycle:'daily',core:0,rank:'reversal',marketDays:input.marketDays??0,marketMomentum:input.marketDays?Math.min(20,input.marketDays):0,band:input.marketDays?(input.band??0):0,confirm:1,buffer:1,momentum:input.rsiDays??2,trend:5,inverse:false,commonOnly:false});
  delete normalized.id;delete normalized.label;
  const id='s-'+createHash('sha256').update(JSON.stringify(normalized)).digest('hex').slice(0,12);
  return {...normalized,id,label:[normalized.kind,'M'+normalized.momentum,'T'+normalized.trend,normalized.cycle,'N'+normalized.n,normalized.rank,'시장'+normalized.marketDays+'x'+normalized.confirm,'완충'+normalized.buffer,'손절'+normalized.stop,'비중'+normalized.gross,'코어'+normalized.core,...(normalized.kind==='reversal'?['진입'+normalized.entryRsi,'최대'+normalized.maxHold+'일']:[])].join('·')};
}
export function reversalConfigs(){const out=[];for(const rsiDays of [2,5])for(const entryRsi of [10,25])for(const n of [1,2])for(const maxHold of [3,5])out.push(makeConfig({kind:'reversal',rsiDays,entryRsi,n,maxHold}));return out;}
export function guardedReversals(){const out=[];for(const marketDays of [20,50])for(const gross of [.5,1])for(const n of [1,2])out.push(makeConfig({kind:'reversal',rsiDays:5,entryRsi:25,maxHold:5,marketDays,filterPriceOnly:true,band:0,gross,n}));return out;}
export function initialConfigs(){
  const list=[];
  for(const momentum of [10,20,40])for(const cycle of ['weekly','monthly'])for(const rank of ['momentum','riskadj'])list.push(makeConfig({momentum,cycle,rank}));
  for(const momentum of [20,40])list.push(makeConfig({momentum,rank:'smooth',cycle:'monthly'}));
  for(const n of [5,20])for(const cycle of ['weekly','monthly'])list.push(makeConfig({n,cycle}));
  for(const marketDays of [10,50,0])list.push(makeConfig({marketDays,marketMomentum:Math.min(20,marketDays||20)}));
  for(const core of [.5,.7])list.push(makeConfig({core}));
  for(const momentum of [5,10,20,40])for(const n of [1,2])for(const inverse of [false,true])list.push(makeConfig({kind:'rotation',momentum,trend:Math.max(10,momentum),n,inverse,marketDays:0,commonOnly:false}));
  for(const marketDays of [5,10,20,50])for(const inverse of [false,true])list.push(makeConfig({kind:'index',marketDays,marketMomentum:Math.min(20,marketDays),inverse,n:1,commonOnly:false}));
  return [...new Map(list.map(c=>[c.id,c])).values()];
}
export function neighbors(seeds,round){
  const out=[];
  for(const cfg of seeds){
    const changes=cfg.kind==='index'?(round===2?[{stop:5},{confirm:3},{marketDays:10,marketMomentum:5},{marketDays:20,marketMomentum:10},{band:1},{band:0}]:[{gross:.75},{marketMomentum:5},{confirm:2},{band:1.5}])
      :round===2?[{stop:5},{confirm:3},{cycle:cfg.cycle==='weekly'?'monthly':'weekly'},{buffer:cfg.buffer===2?1:2},{momentum:cfg.momentum<=10?20:10},{trend:10}]
      :[{gross:.75},{n:cfg.kind==='rotation'?Math.min(3,cfg.n+1):Math.min(20,cfg.n+5)},{trend:40},{rank:cfg.rank==='riskadj'?'smooth':'riskadj'}];
    for(const patch of changes)out.push(makeConfig({...cfg,...patch}));
  }
  return [...new Map(out.map(c=>[c.id,c])).values()];
}
export class ExperimentAccount extends StudyAccount{
  constructor(stocks,strategy,slippageBps=5){super(stocks,strategy,slippageBps);this.wrapper=strategy;this.switches=[];this.modeledWithholding=0;}
  beforeSession(day,date){
    if(!this.wrapper.schedule)return;
    const item=this.wrapper.schedule.filter(s=>s.start<=date).at(-1);if(!item)throw Error('Missing causal strategy schedule');
    if(item.trainedThrough>=date)throw Error('Future information in strategy schedule');
    if(this.activeId!==item.strategy.id){this.strategy=item.strategy;this.activeId=item.strategy.id;this.lastCycle=null;this.week=undefined;this.switches.push({date,trainedThrough:item.trainedThrough,id:item.strategy.id});}
  }
  fill(order,fill,time){
    const p=this.state.positions.find(p=>p.symbol===order.symbol),entry=p?.entryPrice,before=order.remaining;
    super.fill(order,fill,time);const qty=before-order.remaining;
    if(order.side==='BUY'&&qty){const held=this.state.positions.find(p=>p.symbol===order.symbol);held.openedDay??=this.dayIndex;}
    if(order.side==='SELL'&&qty&&order.reason==='연구 단조 보호선 도달')this.blockedUntil.set(order.symbol,this.dayIndex+5);
    if(order.side!=='SELL'||!qty||!TAXABLE.has(order.symbol))return;
    // Tax-base NAV histories are unavailable. Taxing all positive economic gains is an adverse proxy.
    const tax=Math.floor(Math.max(0,fill.price-entry)*qty*.154);if(!tax)return;
    this.state.cash-=tax;this.tax+=tax;this.modeledWithholding+=tax;this.realized-=tax;
    const remains=this.state.positions.find(p=>p.symbol===order.symbol);
    if(remains)remains.sellProceeds-=tax;
    else{const c=this.cycles.at(-1);c.sellProceeds-=tax;c.pnl-=tax;}
  }
  liquidationValue(p){const mark=this.quotes.get(p.symbol)?.price??p.lastPrice??p.entryPrice;
      const impact=Math.max(mark*this.scenario.slippageBps/10000,p.type==='ETF'?(this.scenario.slippageBps>=10?10:5):1),price=mark-impact;
      let net=settlement(price,p.quantity,'SELL',p.type).cash;
      if(TAXABLE.has(p.symbol))net-=Math.floor(Math.max(0,price-p.entryPrice)*p.quantity*.154);
      return net;
  }
  terminalNet(){return this.state.cash+this.state.positions.reduce((s,p)=>s+this.liquidationValue(p),0);}
  endDay(){super.endDay();const row=this.daily.at(-1);row.netEquity=this.terminalNet();row.fills=this.fillCount;row.exposurePct=(row.equity-row.cash)/row.equity*100;
    row.observedMdd=this.drawdown;
    row.largestKnownWinner=Math.max(0,...this.cycles.map(c=>c.pnl),...this.state.positions.map(p=>this.liquidationValue(p)+p.sellProceeds-p.buyCost));}
  protect(now){
    if(this.strategy.family!=='search'&&!(this.wrapper.schedule&&this.strategy.family==='control')){super.protect(now);return;}
    if(this.state.positions.some(p=>now-(this.quotes.get(p.symbol)?.time??0)>90000))this.orders=this.orders.filter(o=>o.side!=='BUY');
    for(const p of this.state.positions){
      if(this.strategy.core>0&&p.symbol===LONG)continue;
      const q=this.quotes.get(p.symbol);if(!q||now-q.time>90000||this.quarantine.has(p.symbol))continue;
      p.searchHigh=Math.max(p.searchHigh??p.entryPrice,q.price);
      p.searchStop=Math.max(p.searchStop??p.entryPrice*.93,p.entryPrice*(1-(this.strategy.stop??7)/100));
      if(q.price>p.searchStop||this.orders.some(o=>o.side==='SELL'&&o.symbol===p.symbol))continue;
      this.orders=this.orders.filter(o=>o.symbol!==p.symbol);this.order('SELL',p,now,{style:'MARKET',reason:'연구 단조 보호선 도달'});
    }
  }
  summary(){const r=super.summary(),net=this.terminalNet();return {...r,label:this.wrapper.schedule?(this.wrapper.label??'월별 과거 성과로 선택한 연속 계좌'):r.label,wrapper:this.wrapper,estimatedNetEquity:net,netReturnPct:change(net,this.initial),estimatedTerminalCosts:r.finalEquity-net,modeledWithholding:this.modeledWithholding,switches:this.switches};}
}
export function chooseExperiment(a,features,stocks,day,now){
  const cfg=a.strategy;if(cfg.family!=='search')return chooseWeights(a,features,stocks,day,now);
  const bySymbol=new Map(stocks.map(s=>[s.symbol,s])),fresh=s=>{const q=a.quotes.get(s.symbol);return q&&now-q.time<=90000&&!a.quarantine.has(s.symbol)&&(a.blockedUntil.get(s.symbol)??0)<=day;};
  const market=cfg.marketDays===0?'UP':regime(features,bySymbol.get(LONG).index,day,cfg),weights=new Map(cfg.core>0?[[LONG,cfg.core]]:[]);
  if(cfg.kind==='index'){if(market==='UP')weights.set(LONG,cfg.gross);else if(market==='DOWN'&&cfg.inverse)weights.set(INVERSE,cfg.gross);return weights;}
  if(market!=='UP')return weights;
  if(cfg.kind==='reversal'){
    const universe=[LONG,'229200'].map(s=>bySymbol.get(s)).filter(Boolean),heldSymbols=new Set(a.state.positions.map(p=>p.symbol));
    const info=universe.filter(fresh).map(stock=>({stock,m:signalMetrics(features,stock.index,day,cfg.rsiDays,5)})).filter(r=>r.m);
    for(const p of a.state.positions){const r=info.find(r=>r.stock.symbol===p.symbol);if(r&&r.m.close<r.m.ma&&r.m['rsi'+cfg.rsiDays]<70&&day-(p.openedDay??day)<cfg.maxHold)weights.set(p.symbol,cfg.gross/cfg.n);}
    const entries=info.filter(r=>!heldSymbols.has(r.stock.symbol)&&r.m.close<r.m.ma&&r.m['rsi'+cfg.rsiDays]<=cfg.entryRsi).sort((a,b)=>a.m['rsi'+cfg.rsiDays]-b.m['rsi'+cfg.rsiDays]||a.stock.symbol.localeCompare(b.stock.symbol));
    for(const r of entries)if(weights.size<cfg.n)weights.set(r.stock.symbol,cfg.gross/cfg.n);return weights;
  }
  const cycle=cfg.cycle==='monthly'?features.days[day].slice(0,7):weekKey(features.days[day]);if(a.lastCycle===cycle)return null;a.lastCycle=cycle;
  let universe=cfg.kind==='rotation'?[...ASSETS,...(cfg.inverse?[INVERSE]:[])].map(s=>bySymbol.get(s)).filter(Boolean)
    :stocks.filter(s=>s.type==='STOCK'&&(!cfg.commonOnly||!/(우[BC]?|우선주)$/.test(s.name)));
  let ranked=universe.filter(fresh).map(stock=>({stock,m:signalMetrics(features,stock.index,day,cfg.momentum,cfg.trend,cfg.kind==='stocks')}))
    .filter(r=>r.m&&r.m.close>0&&r.m.amount>=(cfg.kind==='stocks'?5e9:1e8)&&r.m.close>r.m.ma&&r.m.returnPct>0);
  if(cfg.kind==='stocks')ranked=ranked.filter(r=>r.m.close>=1000).sort((a,b)=>b.m.amount-a.m.amount||a.stock.symbol.localeCompare(b.stock.symbol)).slice(0,100);
  const score=m=>cfg.rank==='riskadj'?m.returnPct/Math.max(m.volatility,.1):cfg.rank==='smooth'?m.returnPct*m.smoothness:m.returnPct;
  ranked.sort((a,b)=>score(b.m)-score(a.m)||a.stock.symbol.localeCompare(b.stock.symbol));
  const keep=new Set(a.state.positions.filter(p=>ranked.slice(0,cfg.n*cfg.buffer).some(r=>r.stock.symbol===p.symbol)).map(p=>p.symbol));
  const picked=ranked.filter(r=>keep.has(r.stock.symbol));for(const r of ranked.slice(0,cfg.n))if(picked.length<cfg.n&&!picked.includes(r))picked.push(r);
  for(const {stock}of picked.slice(0,cfg.n))weights.set(stock.symbol,cfg.gross*(1-cfg.core)/cfg.n);
  return weights;
}
export function windowResult(result,from,until){
  const rows=result.daily.filter(d=>d.date>=from&&d.date<=until);if(!rows.length)return null;
  const previous=result.daily.filter(d=>d.date<from).at(-1),base=previous?.netEquity??result.initial,last=rows.at(-1);
  let peak=base,mdd=0;for(const d of rows){peak=Math.max(peak,d.netEquity);mdd=Math.max(mdd,(1-d.netEquity/peak)*100);}
  return {returnPct:change(last.netEquity,base),maxDrawdownPct:mdd,days:rows.length,averageExposurePct:rows.reduce((s,d)=>s+d.exposurePct,0)/rows.length,fillCount:last.fills-(previous?.fills??0)};
}
export function rankExperiments(results,indexReturn,{from='2026-05-01',until='2026-08-31'}={}){
  const baseline=windowResult(results.find(r=>r.scenario.id==='kospi-hold'),from,until);
  return results.filter(r=>!['control','passive'].includes(r.strategy.family)&&!r.wrapper?.schedule).map(r=>{const w=windowResult(r,from,until);return {id:r.scenario.id,strategy:r.strategy,status:r.status,...w,excessEtf:w.returnPct-baseline.returnPct,excessIndex:w.returnPct-indexReturn};})
    .filter(r=>r.status==='approximate').sort((a,b)=>Math.min(b.excessEtf,b.excessIndex)-Math.min(a.excessEtf,a.excessIndex)||a.maxDrawdownPct-b.maxDrawdownPct);
}
