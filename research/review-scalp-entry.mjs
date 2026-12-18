// Offline next-open exit comparison. No portfolio or historical order book simulation. No account/API access.
import{readFile}from'node:fs/promises';import{join,resolve}from'node:path';import{loadDay}from'./candle-cache.mjs';import{technicalIndicators}from'../server/technical-indicators.mjs';import{tacticalMarketAssessment,tacticalSetup}from'../server/tactical-intraday.mjs';
const root=join(process.env.LOCALAPPDATA,'MarketLab');
const cachePath=resolve('../marketlab-candle-backtest/outputs/research/candle-cache/0fcfcae6cb81c0c9cdc085b7bfe040af493068e92ab72b207b844b8ebfafca2f/cache.json'),cacheBytes=await readFile(cachePath),cache=JSON.parse(cacheBytes),rawBytes=await readFile(join(root,'equity-extension-2026-12-10/daily-native.json')),raw=JSON.parse(rawBytes);
const prior=(symbol,date,n=1)=>(raw.assets[symbol]??[]).filter(b=>b.date<date).slice(-n),indexOf=new Map(cache.stocks.map((s,i)=>[s.symbol,i]));
const days=cache.days.filter(d=>d!=='2026-11-19'),results={};
import {barStrength as policy,exitLevels,profitGuard} from '../server/tactical-exit.mjs';
import {scalpEntry,scalpCheck,relativeBreakout,confirmedBreakout} from '../server/scalp-entry.mjs';
import {momentumEntry} from '../server/momentum-entry.mjs';
const diagnose=process.argv.includes('--diagnose'),offsetMinute=Number(process.argv.find(x=>x.startsWith('--offset='))?.slice(9)??0);
if(!Number.isInteger(offsetMinute)||offsetMinute<0||offsetMinute>4)throw Error('Use --offset=0 through 4');
const hybrid=diagnose||process.argv.includes('--momentum');
const breakout=process.argv.includes('--breakout');
const costs=hybrid||breakout||process.argv.includes('--costs'),stress=process.argv.includes('--stress');
const guards=costs||process.argv.includes('--guard');
const modes=diagnose?['baseline','baseRun','baseDip','baseDipRun','baseRelative','bothCap','bothRun','bothImmediate','bothDip','bothSlow','bothEarly','bothLate','bothFive','bothRetest','bothRelative']:hybrid?['baseline','cap','runner','calmCap','calmRun','bothCap','bothRun']:breakout?['30','60','1','2']:costs?['old','1.25','2','2.5','3']:guards?['100','50','trail10','trail15','trail25']:['deployed','current','rank','impulse','firm','movement','combined','volume','quiet','hold','cool','calm','base'];
const rotate=costs||process.argv.includes('--rotate');
for(const day of days){
const grouped=await loadDay(cache,day),start=Date.parse(day+'T09:00:00+09:00'),previous=prior('069500',day)[0]?.close;
 const liquid=raw.stocks.filter(s=>s.type==='STOCK').map(s=>{const history=prior(s.symbol,day,20),amounts=history.map(b=>b.amount??b.close*b.volume).sort((a,b)=>a-b);return{symbol:s.symbol,close:history.at(-1)?.close,amount:history.length===20?amounts[10]:0};}).filter(x=>x.close>=1000&&x.amount>=1e9).sort((a,b)=>b.amount-a.amount).slice(0,30).map(s=>s.symbol);
 const series={};for(const symbol of ['069500','114800',...liquid]){const values=grouped.get(indexOf.get(symbol));if(!values)continue;const rows=[];for(let at=0;at<values.length;at+=7)rows.push({minute:values[at+1]+1,time:start+(values[at+1]+1)*60000,open:values[at+2],high:values[at+3],low:values[at+4],close:values[at+5],volume:values[at+6]});series[symbol]=rows;}
 const seen={};function frame(symbol,minute){const key=symbol+':'+minute;if(seen[key])return seen[key];const all=(series[symbol]??[]).filter(b=>b.minute<=minute),rows=all.slice(-61),candles=rows.map(b=>({timestamp:new Date(b.time).toISOString(),currency:'KRW',openPrice:b.open,highPrice:b.high,lowPrice:b.low,closePrice:b.close,volume:b.volume})),m=technicalIndicators({candles},{start,now:start+minute*60000,currency:'KRW'}),first=all.filter(b=>b.minute<=15),opening=first.length===15?{start,open:first[0].open,close:first.at(-1).close,high:Math.max(...first.map(b=>b.high)),low:Math.min(...first.map(b=>b.low))}:null;return seen[key]={rows,m,opening};}

 let prev,cursor=0,other=0;
 const next={};
 for(let minute=35+offsetMinute;minute<350;minute+=5){
 const dir=tacticalMarketAssessment(frame('069500',minute).m,previous).direction,ok=dir&&dir===prev;prev=dir;if(!dir&&!breakout)continue;
 const offset=dir==='UP'?cursor:other;
 const pool=!breakout&&dir==='DOWN'?['114800']:rotate?Array.from({length:Math.min(4,liquid.length)},(_,i)=>liquid[(offset+i)%liquid.length]):liquid;
 if(dir==='UP')cursor+=4;else other+=4;
 if(!breakout&&(!ok||(costs&&dir==='DOWN')))continue;
 const candidates=[];
 for(const symbol of pool){
 const {rows,m,opening}=frame(symbol,minute);
 if(!(m.turnover5>=5e8&&m.turnover15>=2e9&&m.activeBars5>=4&&m.activeBars15>=12&&m.largestBarShare15<=.6))continue;
 if(hybrid){
  const profile=scalpEntry(m,rows),now=start+minute*60000;
  const base=tacticalSetup(m,rows,{start,now,opening}).signal,mom=momentumEntry(m,rows,now);
  for(const mode of modes){
   let g=mode.startsWith('base')?base:mom;
   if(!g||!profile)continue;
   if(mode.startsWith('calm')&&profile.active)continue;
   if(mode.startsWith('both')&&(scalpCheck(dir,profile)||!base))continue;
   if(mode==='bothEarly'&&minute>120||mode==='bothLate'&&minute<=120)continue;
   if(mode==='bothRelative'||mode==='baseRelative'){
    const idx=frame('069500',minute).rows;
    if(!(100*(m.close/rows.at(-6).close-1)>=100*(idx.at(-1).close/idx.at(-6).close-1)+.3))continue;
   }
   if(mode==='bothImmediate'||mode==='bothDip'||mode.startsWith('baseDip'))g={...g,kind:mode!=='bothImmediate'?'MOMENTUM_DIP':'MOMENTUM_FAST'};
   candidates.push({symbol,profile,g,m,mode});
  }
  continue;
 }
 if(breakout){
  const profile=scalpEntry(m,rows);
  for(const mode of modes){
   const g=(Number(mode)<3?confirmedBreakout:relativeBreakout)(m,rows,frame('069500',minute).rows,start+minute*60000,Number(mode));
   if(g&&profile)candidates.push({symbol,profile,g,m,mode});
  }
  continue;
 }
 const g=tacticalSetup(m,rows,{start,now:start+minute*60000,opening}).signal;if(!g)continue;
 const profile=scalpEntry(m,rows);candidates.push({symbol,profile,g,m});
 }
 for(const mode of modes){
 const sorted=mode==='current'?[...candidates].sort((a,b)=>liquid.indexOf(a.symbol)-liquid.indexOf(b.symbol)):candidates.filter(c=>c.profile).sort((a,b)=>b.profile.score-a.profile.score);
 for(const {symbol,profile,g,m,mode:window} of sorted){
 if((breakout||hybrid)&&mode!==window)continue;
 if((!hybrid||mode.startsWith('base'))&&!breakout&&(guards||mode==='deployed')&&scalpCheck(dir,profile))continue;
 if(mode==='combined'&&!(profile.movement&&profile.firm)||mode==='volume'&&!profile.active||['movement','impulse','firm'].includes(mode)&&!profile[mode])continue;
 if(mode==='quiet'&&profile.active||mode==='hold'&&(profile.active||!profile.firm)||mode==='cool'&&(profile.active||!profile.movement)||mode==='calm'&&(profile.rvol>1.5||profile.body>1||profile.location<.5)||mode==='base'&&(profile.active||profile.body>1||profile.location<.5))continue;
 const key=mode+symbol;if(next[key]>minute)continue;
 const slip=costs && stress ? .001 : .0005;
 if(costs){
  const dip=g.kind==='MOMENTUM_DIP';
  const limit=g.reference*(dip ? .998 : 1.002),bid=(dip?limit:g.reference)*(1-slip);
  const ratio=2*(limit-g.stop)/limit/(limit/bid-1+.0023);
  if(ratio<(hybrid||breakout?2:mode==='old'?1.25:Number(mode)))continue;
 }
 let bars=series[symbol].filter(b=>b.minute>minute&&b.minute<=376);
 if(bars[0]?.minute!==minute+1||bars.at(-1)?.minute!==376||bars.length!==376-minute)break;
 const fee=!breakout&&dir==='DOWN'?.0003:.0023;
 const dip=g.kind==='MOMENTUM_DIP';
 let buy=bars[0].open*(1+slip);
 if(dip){
  const i=bars.slice(0,2).findIndex(b=>b.low*(1+slip)<=g.reference*.998);
  if(i<0)break;
  if(mode==='bothRetest'){
   const b=bars[i];if(b.close<g.reference||b.close<=b.open||!bars[i+1])break;
   bars=bars.slice(i+1);buy=bars[0].open*(1+slip);
  }else{
  bars=bars.slice(i);buy=g.reference*.998;
  if(bars[0].open<=g.stop)break;
  }
 }
 const r=buy-g.stop;
 if(!(r>0&&r/buy<=.025&&2*r/buy>(fee+.001)*1.25&&Math.abs(buy/g.reference-1)<=.003))break;
 if(breakout&&bars[0].open<g.breakout.triggerClose)break;
 const dynamic=breakout||dir==='UP';
 let strength=policy(m);
 let guard=null,held=false,extended=false;
 let peak=buy,stop=g.stop,below=0;
 for(let i=0;i<bars.length-1;i++){
 const b=bars[i],q=b.close;peak=Math.max(peak,q);
 if(b.minute%5===offsetMinute)strength=policy(frame(symbol,b.minute).m);
 if(peak>=buy+r){stop=Math.max(stop,peak*(1-r/buy));}
 if(b.minute%5===offsetMinute){let a=frame(symbol,b.minute).m;if(a.status==='ready')below=a.close<a.vwap?below+1:0;}
 const levels=exitLevels(buy,r,peak,fee+.003,strength);
 if(dynamic)stop=Math.max(stop,levels.floor);
 const standard=dynamic?levels.target:buy+2*r;
 const goal=buy*(1+fee+.01)/(1-slip);
 const bps=(q*(1-slip)/buy-1-fee)*10000;
 if(mode!=='bothFive'&&(costs||mode.startsWith('trail'))){
   guard=profitGuard(guard,bps,strength,costs?10:Number(mode.slice(5)),mode==='runner'||mode.endsWith('Run')||diagnose&&mode.startsWith('both')&&mode!=='bothCap');
   if(guard&&!guard.reason){held=true;if(guard.peak>=100)extended=true;}
 }
 const target=mode==='bothFive'?buy*1.05:mode==='50'?Math.min(standard,buy*(1+fee+.005)/(1-slip)):guard?Infinity:Math.min(goal,standard);
 const stalled=costs&&mode!=='old'&&i+1>=(mode==='bothSlow'?10:5)&&peak<buy*1.001;
 if(stalled||guard?.reason||q<=stop||q>=target||below>=2||b.minute>=375){
 const net=(bars[i+1].open*(1-slip)/buy-1-fee)*10000;
 const k=(day<'2026-10-01'?'first':'last')+(breakout?(dir??'MIXED'):dir)+mode;
 const z=results[k]??={n:0,sum:0,wins:0,minutes:0,repeat:0,loss:0};
 {z.hits=(z.hits??0)+Number(net>=100);z.hitMinutes=(z.hitMinutes??0)+(net>=100?i+1:0);}
 if(guards){z.half=(z.half??0)+Number(net>=50);z.held=(z.held??0)+Number(held);z.slip=(z.slip??0)+Number(!!guard&&net<50);}
 if(costs)z.lossCount=(z.lossCount??0)+Number(net<0);
 if(hybrid){z.extended=(z.extended??0)+Number(extended);z.dips=(z.dips??0)+Number(dip);}
 if(diagnose){
   const why=stalled?'stall':q<=stop?'stop':below>=2?'vwap':guard?.reason?'guard':'other';
   for(const group of [dip?'dip':'fast',why]){
    const v=z[group]??={n:0,sum:0};v.n++;v.sum+=net;
   }
   z.gross=(z.gross??0)+net+fee*10000;
 }
 z.n++;z.sum+=net;z.wins+=+(net>0);z.minutes+=b.minute-minute;z.repeat+=+(key in next);z.loss+=Math.min(0,net);
 next[key]=b.minute+10;break;
 }
 }
 break;
 }
 }
 }
}
if(guards){console.log(JSON.stringify(results));process.exit(0);}
console.log('period/direction/model, count, sum bp, mean bp, win %, minutes, repeat, negative bp, scalp only: net >=1% count and mean minutes');
for(const [k,z] of Object.entries(results))if(!process.argv.includes("--brief")||/current|deployed/.test(k))console.log(k,z.n,Math.round(z.sum),+(z.sum/z.n).toFixed(2),Math.round(z.wins/z.n*100),Math.round(z.minutes/z.n),z.repeat,Math.round(z.loss),...[z.hits,z.hits?Math.round(z.hitMinutes/z.hits):'-']);
