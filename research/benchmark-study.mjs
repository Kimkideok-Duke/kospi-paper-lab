// Offline comparison only. No API clients, production configuration or account DB writes.
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {loadDay} from './candle-cache.mjs';
import {CandleAccount,candleFill,settlement} from './candle-backtest.mjs';

export const LONG='226490', INVERSE='114800';
export const STRATEGIES=Object.freeze([
  {id:'cash',family:'control',label:'현금 대조군'},
  {id:'kospi-hold',family:'passive',symbol:LONG,label:'코스피 ETF 보유'},
  {id:'kospi200-hold',family:'passive',symbol:'069500',label:'코스피200 ETF 참고'},
  {id:'trend20-cash',family:'index',lookback:20,label:'20일 추세·현금 전환'},
  {id:'trend50-cash',family:'index',lookback:50,label:'50일 추세·현금 전환'},
  {id:'trend20-inverse',family:'index',lookback:20,inverse:true,label:'20일 추세·1배 인버스 전환'},
  {id:'momentum-daily',family:'stocks',rank:'momentum',daily:true,gross:1,label:'강세 5종목·매일 교체'},
  {id:'momentum-weekly',family:'stocks',rank:'momentum',gross:1,label:'강세 5종목·매주 교체'},
  {id:'momentum-weekly-half',family:'stocks',rank:'momentum',gross:.5,label:'강세 주간·50% 투자'},
  {id:'momentum-weekly-regime',family:'stocks',rank:'momentum',gross:1,regime:true,label:'시장 추세 확인·강세 주간'},
  {id:'pullback-weekly-regime',family:'stocks',rank:'pullback',gross:1,regime:true,label:'상승 추세 눌림·주간'},
  {id:'lowvol-weekly-regime',family:'stocks',rank:'lowvol',gross:1,regime:true,label:'상승 추세 저변동성·주간'},
]);
export const PHASES=Object.freeze([
  {id:'train',start:'2026-05-01',end:'2026-08-31'},
  {id:'validation',start:'2026-09-01',end:'2026-10-31'},
  {id:'test',start:'2026-11-01',end:'2026-11-26'},
]);
const median=a=>{const x=[...a].sort((a,b)=>a-b);return x[Math.floor(x.length/2)];};
const change=(a,b)=>(a/b-1)*100;
export async function dailyFeatures(cache,output) {
  const path=join(output,'benchmark-daily.json');
  try{const old=JSON.parse(await readFile(path));if(old.signature===cache.signature&&old.specialHash===cache.specialSession?.sourceHash&&old.schema===1)return old;}catch(e){if(e.code!=='ENOENT')throw e;}
  const rows=[];
  for(const [i,date]of cache.days.entries()) {
    const data=await loadDay(cache,date),day={};
    for(const [index,a]of data){let volume=0,amount=0,high=0,low=Infinity,lastTrade=-1;
      for(let at=0;at<a.length;at+=7){high=Math.max(high,a[at+3]);low=Math.min(low,a[at+4]);volume+=a[at+6];amount+=a[at+5]*a[at+6];if(a[at+6]>0)lastTrade=a[at+1];}
      day[index]={open:a[2],close:a.at(-2),high,low,volume,amount,firstMinute:a[1],lastTrade};
    }
    rows.push(day);if((i+1)%20===0)console.log('daily-features',i+1+'/'+cache.days.length);
  }
  const result={schema:1,signature:cache.signature,specialHash:cache.specialSession?.sourceHash,days:cache.days,rows};
  await writeFile(path,JSON.stringify(result));return result;
}
export function metrics(features,index,day,lookback=20) {
  if(day<Math.max(21,lookback))return null;
  const history=features.rows.slice(day-Math.max(21,lookback),day).map(r=>r[index]);
  if(history.some(r=>!r||!(r.close>0)))return null;
  const tail=history.slice(-21),last=tail.at(-1).close;
  const returns=tail.slice(1).map((r,i)=>change(r.close,tail[i].close));
  return {close:last,ma:history.slice(-lookback).reduce((s,r)=>s+r.close,0)/lookback,
    ret20:change(last,tail[0].close),ret5:change(last,tail.at(-6).close),
    volatility:Math.sqrt(returns.reduce((s,r)=>s+r*r,0)/returns.length),amount:median(tail.slice(-20).map(r=>r.amount))};
}
export function marketSignal(features,index,day,lookback=20) {
  const m=metrics(features,index,day,lookback);if(!m)return 'WARMUP';
  return m.close>m.ma*1.005&&m.ret20>0?'UP':m.close<m.ma*.995&&m.ret20<0?'DOWN':'NEUTRAL';
}
export function stockRanks(features,stocks,day,rank,quarantine=new Set()) {
  const rows=stocks.filter(s=>s.type==='STOCK'&&!quarantine.has(s.symbol)).map(s=>({stock:s,m:metrics(features,s.index,day)}))
    .filter(r=>r.m&&r.m.close>=1000&&r.m.amount>=5e9).sort((a,b)=>b.m.amount-a.m.amount||a.stock.symbol.localeCompare(b.stock.symbol)).slice(0,100)
    .filter(r=>r.m.close>r.m.ma&&r.m.ret20>0&&(rank!=='pullback'||r.m.ret5<0));
  rows.sort((a,b)=>(rank==='lowvol'?a.m.volatility-b.m.volatility:rank==='pullback'?a.m.ret5-b.m.ret5:b.m.ret20-a.m.ret20)||a.stock.symbol.localeCompare(b.stock.symbol));
  return rows.map(r=>r.stock);
}
export function weekKey(date){const t=new Date(date+'T12:00:00Z');t.setUTCDate(t.getUTCDate()-(t.getUTCDay()+6)%7);return t.toISOString().slice(0,10);}
export class StudyAccount extends CandleAccount {
  constructor(stocks,strategy,slippageBps=5){super(stocks,{id:strategy.id,adaptive:false,slippageBps});this.strategy=strategy;this.exposureSum=0;this.exposureSamples=0;this.turnover=0;this.blockedUntil=new Map();this.observedQuarantine=new Set();}
  markBars(bars,minute){
    const now=this.start+(minute+1)*60000;
    for(const [index,b]of bars){const s=this.stocks[index].symbol,time=b.volume>0?now:(this.quotes.get(s)?.time??0);this.quotes.set(s,{price:b.close,time});this.seenToday.add(s);const p=this.state.positions.find(p=>p.symbol===s);if(p){p.lastPrice=b.close;p.lastTime=time;}}
    const total=this.equity();this.peak=Math.max(this.peak,total);this.drawdown=Math.max(this.drawdown,(1-total/this.peak)*100);
    this.exposureSum+=total>0?(total-this.state.cash)/total:0;this.exposureSamples++;
    if(this.strategy.family!=='passive'&&total<=this.dayStart*.99)this.paused=true;
    if(this.paused)this.orders=this.orders.filter(o=>o.side!=='BUY');
    return now;
  }
  executeBars(bars,minute){
    const start=this.start+minute*60000;this.orders=this.orders.filter(o=>o.expires>start&&o.remaining>0);if(minute>=380)return;
    const capacity=new Map([...bars].map(([i,b])=>[i,Math.floor(b.volume*.1)]));
    for(const o of [...this.orders].sort((a,b)=>(a.side==='SELL'?0:1)-(b.side==='SELL'?0:1))){
      if(!this.orders.includes(o)||this.quarantine.has(o.symbol))continue;
      const b=bars.get(o.index);if(!b)continue;
      // Conservative impact floor, an assumption rather than historical spread/tick evidence.
      const floor=this.stocks[o.index].type==='ETF'?(this.scenario.slippageBps>=10?10:5):1;
      const bps=Math.max(this.scenario.slippageBps,floor/b.open*10000);
      const f=candleFill(o,b,start,bps,capacity.get(o.index));if(!f)continue;
      f.price=Number((b.open+(o.side==='BUY'?1:-1)*Math.max(b.open*this.scenario.slippageBps/10000,floor)).toFixed(8));
      const before=o.remaining;this.fill(o,f,start+60000);const filled=before-o.remaining;
      capacity.set(o.index,capacity.get(o.index)-filled);this.turnover+=filled*f.price;
      if(o.side==='SELL'&&o.reason==='연구 손절 −7%')this.blockedUntil.set(o.symbol,this.dayIndex+5);
    }
    this.orders=this.orders.filter(o=>o.remaining>0);
  }
  protect(now){
    if(['passive','control'].includes(this.strategy.family))return;
    if(this.state.positions.some(p=>now-(this.quotes.get(p.symbol)?.time??0)>90000))this.orders=this.orders.filter(o=>o.side!=='BUY');
    for(const p of this.state.positions){const q=this.quotes.get(p.symbol);if(!q||now-q.time>90000||this.quarantine.has(p.symbol)||q.price>p.entryPrice*.93)continue;
      if(this.orders.some(o=>o.side==='SELL'&&o.symbol===p.symbol))continue;
      this.orders=this.orders.filter(o=>o.symbol!==p.symbol);this.order('SELL',p,now,{style:'MARKET',reason:'연구 손절 −7%'});
    }
  }
  rebalance(weights,now){
    this.orders=[];const total=this.equity();
    for(const p of this.state.positions)if(!weights.has(p.symbol))this.order('SELL',p,now,{style:'MARKET',reason:'정기 추세·순위 재평가'});
    if(this.paused||this.breaks.some(b=>b.held))return;
    for(const [symbol,weight]of weights){
      if(this.quarantine.has(symbol)||(this.blockedUntil.get(symbol)??0)>this.dayIndex||this.state.positions.some(p=>p.symbol===symbol))continue;
      const q=this.quotes.get(symbol);if(!q||now-q.time>90000)continue;
      const stock=this.stocks.find(s=>s.symbol===symbol),limit=q.price*(1+this.scenario.slippageBps/10000)+5;
      const quantity=Math.floor(total*weight/(limit*1.00015));if(quantity<1)continue;
      this.order('BUY',stock,now,{style:'MARKET',limit,quantity,reason:this.strategy.label,ttl:Math.min(now+60*60000,this.end)});
    }
  }
  summary(){const r=super.summary();let net=this.state.cash;
    for(const p of r.openPositions){const impact=Math.max(p.mark*this.scenario.slippageBps/10000,this.stocks.find(s=>s.symbol===p.symbol).type==='ETF'?(this.scenario.slippageBps>=10?10:5):1);net+=settlement(p.mark-impact,p.quantity,'SELL',this.stocks.find(s=>s.symbol===p.symbol).type).cash;}
    return {...r,label:this.strategy.label,strategy:this.strategy,estimatedNetEquity:net,netReturnPct:change(net,this.initial),estimatedTerminalCosts:r.finalEquity-net,averageExposurePct:this.exposureSum/Math.max(1,this.exposureSamples)*100,turnoverMultiple:this.turnover/this.initial};}
}
export function chooseWeights(a,features,stocks,day,now){
  const config=a.strategy,long=stocks.find(s=>s.symbol===LONG),signal=marketSignal(features,long.index,day,config.lookback??20);
  if(config.family==='control')return new Map();
  if(config.family==='passive')return a.daily.length===0?new Map([[config.symbol,config.weight??1]]):null;
  if(config.family==='index'){
    if(signal==='UP'&&config.weekly&&a.week===weekKey(features.days[day]))return null;
    return new Map(signal==='UP'?[[LONG,1]]:signal==='DOWN'&&config.inverse?[[INVERSE,1]]:[]);
  }
  if(config.regime&&signal!=='UP')return new Map();
  const newWeek=a.week!==weekKey(features.days[day]);
  if(!newWeek&&!config.daily)return null;
  const ranks=stockRanks(features,stocks,day,config.rank,a.quarantine).filter(s=>{const q=a.quotes.get(s.symbol);return q&&now-q.time<=90000&&(a.blockedUntil.get(s.symbol)??0)<=day;}).slice(0,5);
  return new Map(ranks.map(s=>[s.symbol,config.gross/5]));
}
function firstGaps(features,stocks,day,minute){
  const out=[];
  for(const s of stocks){for(let d=1;d<=day;d++){const c=features.rows[d][s.index],p=features.rows[d-1][s.index];if(!c||!p||d===day&&c.firstMinute>minute)continue;if(Math.abs(change(c.open,p.close))>35){out.push(s.symbol);break;}}}
  return out;
}
export async function simulatePhase(cache,features,phase,{strategies=STRATEGIES,slippageBps=5,accountClass=StudyAccount,choose=chooseWeights,sparseBars=false,quiet=false}={}){
  const accounts=strategies.map(s=>new accountClass(cache.stocks,s,slippageBps));
  for(let day=0;day<cache.days.length;day++){
    const date=cache.days[day];if(date<phase.start||date>phase.end)continue;
    const data=await loadDay(cache,date),pointers=new Map([...data.keys()].map(i=>[i,0]));
    const priorQuarantine=firstGaps(features,cache.stocks,day,-1),events=[];
    if(day>0)for(const s of cache.stocks){const c=features.rows[day][s.index],p=features.rows[day-1][s.index];if(c&&p&&Math.abs(change(c.open,p.close))>35)events.push({symbol:s.symbol,minute:c.firstMinute});}
    for(const a of accounts){a.beginDay(date);a.dayIndex=day;a.quarantine=new Set(priorQuarantine);a.beforeSession?.(day,date);}
    let knownQuotes=new Map();
    for(let minute=0;minute<=390;minute++){
      const required=new Set(accounts.flatMap(a=>[...a.state.positions.map(p=>p.index),...a.orders.map(o=>o.index)]));
      const bars=new Map();
      // All symbols are observed only through this minute; decisions use prior-day features.
      for(const [index,rows]of data){if(minute>30&&!required.has(index))continue;let at=pointers.get(index);while(at<rows.length&&rows[at+1]<minute)at+=7;if(at<rows.length&&rows[at+1]===minute){const b={open:rows[at+2],high:rows[at+3],low:rows[at+4],close:rows[at+5],volume:rows[at+6]};if(required.has(index)||minute===30)bars.set(index,b);if(minute<=30&&b.volume>0)knownQuotes.set(cache.stocks[index].symbol,{price:b.close,time:(accounts[0]?.start??0)+(minute+1)*60000});at+=7;}pointers.set(index,at);}
      for(const a of accounts){
        for(const e of events)if(e.minute===minute){a.quarantine.add(e.symbol);if(a.state.positions.some(p=>p.symbol===e.symbol))a.breaks.push({date,symbol:e.symbol,held:true});}
        const own=sparseBars&&minute!==30?new Set([...a.state.positions.map(p=>p.index),...a.orders.map(o=>o.index)]):null;
        const local=own?new Map([...bars].filter(([i])=>own.has(i))):bars;
        a.executeBars(local,minute);const now=a.markBars(local,minute);a.protect(now);
        if(minute===30){
          for(const p of a.state.positions)if(a.quarantine.has(p.symbol)&&!a.breaks.some(b=>b.symbol===p.symbol))a.breaks.push({date,symbol:p.symbol,held:true});
          // Price sizing uses only positive-volume quotes already completed at this instant.
          for(const [s,q]of knownQuotes)a.quotes.set(s,q);
          const weights=choose(a,features,cache.stocks,day,now);if(weights)a.rebalance(weights,now);a.week=weekKey(date);
        }
      }
    }
    for(const a of accounts)a.endDay();
    if(!quiet)console.log('study',phase.id,date,accounts.map(a=>a.strategy.id+':'+Math.round(a.equity())).join(' '));
    else if((day+1)%20===0)console.log('search-progress',phase.id,date,accounts.length+' accounts');
  }
  return accounts.map(a=>a.summary());
}
export function enrich(results,benchmarkReturn){
  const etf=results.find(r=>r.scenario.id==='kospi-hold');
  return results.map(r=>({...r,excessEtfPp:r.netReturnPct-etf.netReturnPct,excessIndexPp:r.netReturnPct-benchmarkReturn,
    upCapture:etf.daily.filter(d=>d.returnPct>0).reduce((s,d)=>s+(r.daily.find(x=>x.date===d.date)?.returnPct??0),0)/etf.daily.filter(d=>d.returnPct>0).reduce((s,d)=>s+d.returnPct,0)*100}));
}
export function selectCandidate(train,validation){
  return validation.filter(v=>!['control','passive'].includes(v.strategy.family)&&v.status==='approximate'&&v.excessEtfPp>0&&v.excessIndexPp>0&&train.some(t=>t.scenario.id===v.scenario.id&&t.status==='approximate'&&t.excessEtfPp>0&&t.excessIndexPp>0))
    .sort((a,b)=>Math.min(b.excessEtfPp,b.excessIndexPp)-Math.min(a.excessEtfPp,a.excessIndexPp)||a.maxDrawdownPct-b.maxDrawdownPct||a.turnoverMultiple-b.turnoverMultiple)[0]??null;
}
