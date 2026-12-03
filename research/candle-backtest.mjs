// A candle-only approximation, deliberately separate from the strict historical replay.
import { enableAdaptive, observeMarket, observeCandles, adaptiveEntry, adaptivePlan, manageAdaptivePosition } from '../server/adaptive-strategy.mjs';
import { loadDay } from './candle-cache.mjs';
import { sessionStart } from './candle-session.mjs';

export const SCENARIOS = Object.freeze([
  {id:'adaptive-5bp',adaptive:true,slippageBps:5},
  {id:'fixed-5bp',adaptive:false,slippageBps:5},
  {id:'adaptive-10bp',adaptive:true,slippageBps:10},
]);
const MIN=60000, change=(p,b)=>(p/b-1)*100, clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
export function settlement(price,quantity,side,type) {
  const gross=side==='BUY'?Math.ceil(price*quantity):Math.floor(price*quantity);
  const commission=Math.ceil(gross*1.5/10000),tax=side==='SELL'&&type!=='ETF'&&type!=='FOREIGN_ETF'?Math.floor(gross*20/10000):0;
  return {gross,commission,tax,cash:side==='BUY'?gross+commission:gross-commission-tax};
}
export function candleFill(order, bar, start, slipBps, capacity) {
  // The order must exist before this bar opens. Its high/low never creates its own signal.
  if(order.created>start || start>=order.expires || !(capacity>0) || !(bar.volume>0))return null;
  const slip=slipBps/10000;
  const price=order.style==='MARKET'?bar.open*(order.side==='SELL'?1-slip:1+slip):order.limit;
  if(order.style!=='MARKET' && !(order.side==='BUY'?bar.low*(1+slip)<price:bar.high*(1-slip)>price))return null;
  return {price,quantity:Math.min(order.remaining,capacity)};
}
export class CandleAccount {
  constructor(stocks,scenario,{initial=10_000_000,keepTrace=false}={}) {
    this.stocks=stocks;this.scenario=scenario;this.initial=initial;this.keepTrace=keepTrace;
    this.state={cash:initial,positions:[],trades:[],versions:[],paperOrders:[]};
    if(scenario.adaptive)enableAdaptive(this.state,0);
    this.quotes=new Map();this.previous=new Map();this.previousClose=new Map();this.recent=new Map();
    this.amounts=new Map();this.orders=[];this.cooldown=new Map();this.quarantine=new Set();
    this.daily=[];this.cycles=[];this.trace=[];this.breaks=[];this.peak=initial;this.drawdown=0;this.fees=0;this.tax=0;this.fillCount=0;this.ordersPlaced=0;this.realized=0;this.pausedDays=0;this.freshGaps=0;
  }
  equity(){return this.state.cash+this.state.positions.reduce((n,p)=>n+p.quantity*(this.quotes.get(p.symbol)?.price??p.entryPrice),0);}
  reserved(){return this.orders.filter(o=>o.side==='BUY').reduce((s,o)=>s+settlement(o.limit,o.remaining,'BUY',o.type).cash,0);}
  beginDay(date) {
    this.date=date;this.start=sessionStart(date);this.end=this.start+380*MIN;
    this.dayStart=this.equity();this.paused=false;this.dayFreshGaps=0;
    this.quotes=new Map(); // No previous-session quote may masquerade as a fresh intraday price.
    // Keep prior marks for held positions while waiting for this session's actual candles.
    for(const p of this.state.positions)this.quotes.set(p.symbol,{price:p.lastPrice??p.entryPrice,time:p.lastTime??0});
    this.previous=new Map();this.recent=new Map();this.amounts=new Map();this.orders=[];this.seenToday=new Set();
  }
  order(side,p,now,{style='LIMIT',limit,reason,quantity,ttl}={}) {
    const o={symbol:p.symbol,type:p.type,index:p.index,side,style,limit,reason,remaining:quantity??p.quantity,created:now,expires:ttl??this.end};
    this.orders.push(o);this.ordersPlaced++;
    if(this.keepTrace)this.trace.push({event:'ORDER',...o});return o;
  }
  fill(o,fill,time) {
    const s=this.state,stock=this.stocks[o.index];let p=s.positions.find(p=>p.symbol===o.symbol);
    let quantity=fill.quantity;
    if(o.side==='SELL')quantity=Math.min(quantity,p?.quantity??0);
    if(o.side==='BUY') {
      if(!p&&s.positions.length>=20)return;
      quantity=Math.min(quantity,Math.floor(s.cash/(fill.price*1.00015)));
      while(quantity>0&&settlement(fill.price,quantity,'BUY',o.type).cash>s.cash)quantity--;
    }
    if(quantity<1)return;
    const totals=settlement(fill.price,quantity,o.side,o.type);
    this.fees+=totals.commission;this.tax+=totals.tax;this.fillCount++;
    if(o.side==='BUY') {
      s.cash-=totals.cash;
      if(!p){p={symbol:o.symbol,index:o.index,type:stock.type,name:stock.name,quantity:0,entryPrice:fill.price,cost:0,buyCost:0,sellProceeds:0,opened:time};s.positions.push(p);}
      p.entryPrice=(p.entryPrice*p.quantity+fill.price*quantity)/(p.quantity+quantity);
      p.quantity+=quantity;p.cost+=totals.cash;p.buyCost+=totals.cash;p.lastPrice=fill.price;
      this.quotes.set(o.symbol,{price:fill.price,time});
    } else {
      const cost=quantity===p.quantity?p.cost:p.cost*quantity/p.quantity;
      s.cash+=totals.cash;p.quantity-=quantity;p.cost-=cost;p.sellProceeds+=totals.cash;
      this.realized+=totals.cash-cost;
      if(o.reason?.includes('손절'))this.cooldown.set(o.symbol,time+30*MIN);
      if(!p.quantity){this.cycles.push({symbol:o.symbol,name:p.name,opened:p.opened,closed:time,buyCost:p.buyCost,sellProceeds:p.sellProceeds,pnl:p.sellProceeds-p.buyCost,reason:o.reason});s.positions=s.positions.filter(x=>x!==p);this.orders=this.orders.filter(x=>x.symbol!==o.symbol||x===o);}
    }
    o.remaining-=quantity;
    if(this.keepTrace)this.trace.push({event:'FILL',symbol:o.symbol,side:o.side,time,price:fill.price,quantity,reason:o.reason,...totals});
    if(s.cash<0)throw Error('Negative cash');
  }
  executeBars(bars, minute) {
    const time=this.start+minute*MIN;
    this.orders=this.orders.filter(o=>o.expires>time&&o.remaining>0);
    if(minute>=380)return;
    const capacities=new Map([...bars].map(([i,b])=>[i,Math.floor(b.volume*.1)]));
    const priorities=o=>o.style==='MARKET'?0:o.side==='SELL'?1:2;
    for(const o of [...this.orders].sort((a,b)=>priorities(a)-priorities(b))) {
      if(!this.orders.includes(o))continue;
      const b=bars.get(o.index);if(!b||this.quarantine.has(o.symbol))continue;
      const fill=candleFill(o,b,time,this.scenario.slippageBps,capacities.get(o.index));if(!fill)continue;
      const before=o.remaining;this.fill(o,fill,time+MIN);
      capacities.set(o.index,capacities.get(o.index)-(before-o.remaining));
    }
    this.orders=this.orders.filter(o=>o.remaining>0);
  }
  markBars(bars,minute) {
    const now=this.start+(minute+1)*MIN;
    const timestamp=new Date(this.start+minute*MIN).toISOString();
    const held=new Map(this.state.positions.map(p=>[p.symbol,p]));
    for(const [index,b] of bars) {
      const stock=this.stocks[index],symbol=stock.symbol;
      if(!this.seenToday.has(symbol)) {
        const prior=this.previousClose.get(symbol);
        if(prior>0&&Math.abs(change(b.open,prior))>35&&!this.quarantine.has(symbol)){
          this.quarantine.add(symbol);this.breaks.push({date:this.date,symbol,previous:prior,open:b.open,held:this.state.positions.some(p=>p.symbol===symbol)});
        }
        this.seenToday.add(symbol);
      }
      const quoteTime=b.volume>0?now:(this.quotes.get(symbol)?.time??0);
      this.quotes.set(symbol,{price:b.close,time:quoteTime});
      const p=held.get(symbol);if(p){p.lastPrice=b.close;p.lastTime=quoteTime;}
      const list=this.recent.get(symbol)??[];
      list.push({timestamp,openPrice:b.open,highPrice:b.high,lowPrice:b.low,closePrice:b.close,volume:b.volume,currency:'KRW'});
      if(list.length>61)list.shift();this.recent.set(symbol,list);
      this.amounts.set(symbol,(this.amounts.get(symbol)??0)+b.close*b.volume);
    }
    const total=this.equity();this.peak=Math.max(this.peak,total);this.drawdown=Math.max(this.drawdown,(1-total/this.peak)*100);
    if(total<=this.dayStart*.99)this.paused=true;
    if(this.paused)this.orders=this.orders.filter(o=>o.side!=='BUY');
    return now;
  }
  manage(now) {
    if(this.state.positions.some(p=>now-(this.quotes.get(p.symbol)?.time??0)>90000))this.orders=this.orders.filter(o=>o.side!=='BUY');
    for(const p of [...this.state.positions]) {
      const q=this.quotes.get(p.symbol);if(!q||now-q.time>90000||this.quarantine.has(p.symbol))continue;
      let reason=null,target=p.entryPrice*1.05;
      if(this.scenario.adaptive) {
        const managed=manageAdaptivePosition(this.state,p,q,{market:'KR',now});
        if(typeof managed==='string')reason=managed;
        target=p.adaptive?.targetPrice??target;
        // The operating engine uses its fixed fallback during adaptive warmup.
        if(p.adaptive?.mode==='WARMUP')reason??=this.fixedExit(p,q);
      }else reason=this.fixedExit(p,q);
      if(this.orders.some(o=>o.symbol===p.symbol&&o.side==='SELL'&&o.style==='MARKET'))continue;
      if(reason&&(!reason.includes('익절')||reason.includes('추적'))) {
        this.orders=this.orders.filter(o=>o.symbol!==p.symbol);
        this.order('SELL',p,now,{style:'MARKET',reason});
      }else{
        const existing=this.orders.find(o=>o.symbol===p.symbol&&o.side==='SELL');
        if(existing&&existing.remaining===p.quantity&&Math.abs(existing.limit-target)<1e-7)continue;
        this.orders=this.orders.filter(o=>o.symbol!==p.symbol||o.side!=='SELL');
        this.order('SELL',p,now,{limit:target,reason:'목표 지정가 익절'});
      }
    }
    if(this.scenario.adaptive)this.orders=this.orders.filter(o=>o.side!=='BUY'||adaptivePlan(this.state,o.symbol,now)?.canBuy);
    this.orders=this.orders.filter(o=>{
      if(o.side!=='BUY')return true;const q=this.quotes.get(o.symbol);
      return !q||now-q.time>90000||!(q.price<o.reference*.985||q.price>o.reference*1.01);
    });
  }
  fixedExit(p,q) {
    if(change(q.price,p.entryPrice)<=-7+1e-9)return '고정 손절 −7%';
    if(change(q.price,p.entryPrice)>=5)return '고정 익절 +5%';
    const prior=this.previous.get(p.symbol);if(prior>0&&change(q.price,prior)<=-1.5)return '정기 분석 대비 추세 약화';
    return null;
  }
  scan(now) {
    const quotes=new Map(this.stocks.map(s=>[s.symbol,this.quotes.get(s.symbol)]).filter(([,q])=>q&&q.time>=this.start&&now-q.time<=90000));
    if(this.scenario.adaptive) {
      observeMarket(this.state,{market:'KR',date:this.date,start:this.start,now,quotes});
      const a=this.state.adaptiveStrategy;
      for(const p of [...this.state.positions].filter(p=>!a.assets[p.symbol]||now-a.assets[p.symbol].at>=10*MIN).sort((p,q)=>(a.assets[p.symbol]?.at??0)-(a.assets[q.symbol]?.at??0)).slice(0,2))this.observe(p.symbol,now);
    }
    const ranked=[];
    for(const stock of this.stocks) {
      const {symbol}=stock,q=quotes.get(symbol);
      if(!q||q.price<1000||q.price>this.state.cash||this.quarantine.has(symbol)||this.state.positions.some(p=>p.symbol===symbol))continue;
      const old=this.previous.get(symbol),base=this.previousClose.get(symbol);
      const hourly=old>0?change(q.price,old):null,sessionChange=base>0?change(q.price,base):null;
      if(hourly!==null&&hourly<-.15)continue;
      if(hourly===null&&(sessionChange===null||sessionChange<.25||sessionChange>12))continue;
      const score=2*clamp(hourly??0,-3,3)+.5*clamp(sessionChange??0,-5,5)+.25*Math.log10(1+(this.amounts.get(symbol)??0)/1e8);
      ranked.push({...stock,q,hourly,score});
    }
    ranked.sort((a,b)=>b.score-a.score||a.symbol.localeCompare(b.symbol));
    const candidates=[];
    for(const c of ranked.slice(0,7)) {
      this.observe(c.symbol,now);
      const rows=(this.recent.get(c.symbol)??[]).filter(b=>now-Date.parse(b.timestamp)<=65*MIN);
      if(rows.length<3||now-Date.parse(rows.at(-1).timestamp)>3*MIN)continue;
      const momentum=change(c.q.price,rows[Math.max(0,rows.length-15)].closePrice);
      const amount=rows.slice(-15).reduce((s,b)=>s+b.volume,0)*c.q.price;
      const policy=this.scenario.adaptive?adaptiveEntry(this.state,c.symbol,{minimumMomentumPct:.20,maximumSpreadPct:.2},now):{minimumMomentumPct:.20};
      if((policy.adaptive&&!policy.adaptive.canBuy)||amount<20e6||momentum<=policy.minimumMomentumPct||momentum>=2||(c.hourly!==null&&c.hourly<.2))continue;
      candidates.push({...c,momentum,score:c.score+clamp(momentum,0,3)});
    }
    candidates.sort((a,b)=>b.score-a.score||a.symbol.localeCompare(b.symbol));
    const fresh=this.state.positions.every(p=>quotes.has(p.symbol));
    if(!fresh){this.freshGaps++;this.dayFreshGaps++;}
    if(!this.paused&&fresh&&!this.breaks.some(b=>b.held))for(const c of candidates.slice(0,5)) {
      if((this.cooldown.get(c.symbol)??0)>now||this.orders.some(o=>o.symbol===c.symbol))continue;
      const occupied=new Set([...this.state.positions.map(p=>p.symbol),...this.orders.filter(o=>o.side==='BUY').map(o=>o.symbol)]);if(occupied.size>=20)break;
      const budget=this.state.cash-this.reserved(),limit=c.q.price*.998;
      let quantity=Math.floor(budget/(limit*1.00015));
      while(quantity>0&&settlement(limit,quantity,'BUY',c.type).cash>budget)quantity--;
      if(quantity<1)continue;
      const o=this.order('BUY',c,now,{limit,quantity,ttl:Math.min(now+15*MIN,this.end),reason:'완료 분봉 상승세·거래대금 순위'});o.reference=c.q.price;
    }
    return new Map([...quotes].map(([s,q])=>[s,q.price]));
  }
  observe(symbol,now) {
    if(this.scenario.adaptive)observeCandles(this.state,symbol,{candles:this.recent.get(symbol)??[]},{now,start:this.start,currency:'KRW'});
  }
  endDay() {
    const total=this.equity(),stale=this.state.positions.filter(p=>!this.seenToday.has(p.symbol)||this.start+391*MIN-(this.quotes.get(p.symbol)?.time??0)>15*MIN).map(p=>p.symbol);
    this.daily.push({date:this.date,equity:total,cash:this.state.cash,pnl:total-this.dayStart,returnPct:change(total,this.dayStart),paused:this.paused,positions:this.state.positions.length,staleSymbols:stale});
    if(this.paused)this.pausedDays++;
    for(const [s,q]of this.quotes)if(q.time>=this.start)this.previousClose.set(s,q.price);
    this.orders=[];
  }
  summary() {
    const end=this.equity(),won=this.cycles.filter(c=>c.pnl>0),lost=this.cycles.filter(c=>c.pnl<0),grossGain=won.reduce((s,c)=>s+c.pnl,0),grossLoss=-lost.reduce((s,c)=>s+c.pnl,0);
    const months=[];let prior=this.initial;
    for(const month of [...new Set(this.daily.map(d=>d.date.slice(0,7)))]){const rows=this.daily.filter(d=>d.date.startsWith(month)),last=rows.at(-1);months.push({month,days:rows.length,start:prior,end:last.equity,pnl:last.equity-prior,returnPct:change(last.equity,prior)});prior=last.equity;}
    return {scenario:this.scenario,status:this.breaks.some(b=>b.held)?'valuation-ambiguous':'approximate',promote:false,initial:this.initial,finalEquity:end,pnl:end-this.initial,returnPct:change(end,this.initial),maxDrawdownPct:this.drawdown,closedCycles:this.cycles.length,winRatePct:this.cycles.length?won.length/this.cycles.length*100:null,profitFactor:grossLoss?grossGain/grossLoss:null,realizedPnl:this.realized,unrealizedPnl:this.state.positions.reduce((s,p)=>s+p.quantity*(this.quotes.get(p.symbol)?.price??p.entryPrice)-p.cost,0),fees:this.fees,tax:this.tax,fillCount:this.fillCount,ordersPlaced:this.ordersPlaced,openPositions:this.state.positions.map(p=>({symbol:p.symbol,name:p.name,quantity:p.quantity,entry:p.entryPrice,mark:this.quotes.get(p.symbol)?.price,cost:p.cost})),pausedDays:this.pausedDays,freshnessBlockedScans:this.freshGaps,quarantinedCount:this.quarantine.size,priceDiscontinuities:this.breaks,months,daily:this.daily,cycles:this.cycles};
  }
}
export async function runCandleBacktest(cache,{scenarios=SCENARIOS,keepTrace=false}={}) {
  const accounts=scenarios.map(s=>new CandleAccount(cache.stocks,s,{keepTrace}));
  for(const [dayIndex,date]of cache.days.entries()) {
    const data=await loadDay(cache,date),cursors=new Map([...data.keys()].map(i=>[i,0]));
    for(const account of accounts)account.beginDay(date);
    for(let minute=0;minute<=390;minute++) {
      const bars=new Map();
      for(const [index,rows]of data){const at=cursors.get(index);if(at<rows.length&&rows[at+1]===minute){bars.set(index,{open:rows[at+2],high:rows[at+3],low:rows[at+4],close:rows[at+5],volume:rows[at+6]});cursors.set(index,at+7);}}
      for(const a of accounts) {
        // Detect the first observed overnight discontinuity BEFORE any queued fill.
        for(const [index,b]of bars){const s=cache.stocks[index].symbol,prior=a.previousClose.get(s);if(!a.seenToday.has(s)&&prior>0&&Math.abs(change(b.open,prior))>35){if(!a.quarantine.has(s)){a.breaks.push({date,symbol:s,previous:prior,open:b.open,held:a.state.positions.some(p=>p.symbol===s)});a.quarantine.add(s);}}}
        a.executeBars(bars,minute);const now=a.markBars(bars,minute);
        if(minute<379){
          const completed=minute+1;
          const prior=(completed===3||completed%5===0)?a.scan(now):null;
          a.manage(now);
          if(prior)a.previous=prior;
        }
      }
    }
    for(const a of accounts)a.endDay();
    console.log('replay',dayIndex+1+'/'+cache.days.length,date,accounts.map(a=>a.scenario.id+':'+Math.round(a.equity())+'원/'+a.cycles.length+'건').join(' '));
  }
  return accounts.map(a=>({...a.summary(),...(keepTrace?{trace:a.trace}:{})}));
}
