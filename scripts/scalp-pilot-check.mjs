// Read-only replay. The US cache contains 2026 SPY sessions and SH on SPY declines >=0.3%.
// Timestamps are bar ends. Exclude missing entry, opening or exit bars; do not interpolate.
import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {openingMetrics,openingPairs} from '../server/scalp-direction.mjs';
import {rowsOf} from '../server/tactical-intraday.mjs';
const root=process.env.LOCALAPPDATA+'/MarketLab/';
function load(symbol,us){
 const days=new Map();
 for(const folder of us?['opening-bars-v1']:['research/ranges/2025-01-01_2026-04-30/'+symbol,'research/'+symbol]){
  const path=root+folder+'/';
  for(const file of fs.readdirSync(path)){
   if(us?!file.startsWith(symbol)||!file.endsWith('.json'):!file.endsWith('.json.gz'))continue;
   const raw=fs.readFileSync(path+file);
   for(const c of us?JSON.parse(raw):JSON.parse(gunzipSync(raw)).candles){
    const d=us?file.slice(-15,-5):c.timestamp.slice(0,10);
    if(us&&(d<'2026-05-04'||d>'2026-12-18'))continue;
    if(!days.has(d))days.set(d,[]);
    days.get(d).push(c);
   }
  }
 }
 const out=new Map();
 for(const [date,candles] of days){
  const start=Date.parse(date+(us?(date<'2026-11-01'?'T13:30Z':'T14:30Z'):'T09:00+09:00'));
  const bars=[];
  for(const r of rowsOf({candles},start,start+151*60000,us?'USD':'KRW'))bars[(r.time-start)/60000-1]=r;
  if(bars.slice(0,30).filter(Boolean).length===30)out.set(date,bars);
 }
 return out;
}
for(const pair of ['KOSPI','SP500']){
 const {bull,bear}=openingPairs[pair],us=pair==='SP500';
 const long=load(bull,us),inverse=load(bear,us),fx=us?1346.4:1;
 for(const threshold of us?[.01,.005]:[.01])for(const delay of [0,1])for(const cost of us?[.45,.60]:[.13,.23]){
  const stats={};
  for(const d of [...long.keys()].sort()){
   const index=long.get(d),change=index[29].close/index[0].open-1;
   const period=d<'2026-05-01'?'prior':us?'US':'recent';
   const s=stats[period]??={days:0,signals:0,net:[],bench:[],pnl:0,missing:0};
   s.days++;
   if(Math.abs(change)<threshold-1e-10)continue;
   s.signals++;
   const b=change>0?index:inverse.get(d),i=30+delay;
   if(!b?.[i]||!b[150]||!index[150]||!index[i]){s.missing++;continue;}
   const m=openingMetrics(b.slice(0,30),b[29].time),p=b[i].open;
   if(m.turnover5<(us?1e6:5e8)||m.turnover15<(us?5e6:2e9)||m.activeBars5<4||m.activeBars15<12||m.largestBarShare15>.6||
     m.volumeCap<1||p*fx*(us?1.002:1.00015)>1e6-2||Math.abs(p/m.close-1)>.003)continue;
   const stop=p*(1-m.stopPct);
   let exit=b[150].open;
   for(const r of b.slice(i,150))if(r&&r.low<=stop){exit=Math.min(stop,r.open);break;}
   const ret=100*(exit/p-1)-cost;
   s.net.push(ret);s.bench.push(100*(index[150].open/index[i].open-1)-cost);s.pnl+=ret*p*fx/100;
  }
  const mean=a=>a.length?(a.reduce((n,v)=>n+v,0)/a.length).toFixed(3):'n/a';
  for(const [period,s] of Object.entries(stats)){
   let total=0,high=0,dd=0;
   for(const r of s.net){total+=r;high=Math.max(high,total);dd=Math.min(dd,total-high);}
   console.log(pair,period,threshold,delay,cost,s.days,s.signals,s.missing,s.net.length,s.net.filter(x=>x>0).length,mean(s.net),mean(s.bench),dd.toFixed(3),Math.round(s.pnl));
  }
 }
}
