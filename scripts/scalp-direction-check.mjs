// Offline only. Minute timestamps denote bar ends. No historical order book.
import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {openingDirection,openingMetrics} from '../server/scalp-direction.mjs';
import {rowsOf} from '../server/tactical-intraday.mjs';
const root=process.env.LOCALAPPDATA+'/MarketLab/research/';
function load(symbol){
 const days=new Map(),dir=root+symbol;
 for(const file of fs.readdirSync(dir).filter(f=>f.endsWith('.json.gz'))){
  for(const c of JSON.parse(gunzipSync(fs.readFileSync(dir+'/'+file))).candles){
   const date=c.timestamp.slice(0,10);
   if(date<'2026-05-04'||date>'2026-11-26')continue;
   if(!days.has(date))days.set(date,[]);
   days.get(date).push(c);
  }
 }
 const output=new Map();
 for(const [date,candles] of days){
  const start=Date.parse(date+'T09:00:00+09:00');
  const rows=rowsOf({candles},start,start+151*60000);
  if(rows.length===151)output.set(date,rows);
 }
 return output;
}
const long=load('229200'),inverse=load('251340');
const cases=[];
for(const date of [...long.keys()].sort()){
 const index=long.get(date),signal=openingDirection(index.slice(0,30));
 if(!signal)continue;
 const bars=signal.factor===1?index:inverse.get(date);
 if(!bars)continue;
 const m=openingMetrics(bars.slice(0,30),bars[29].time);
 if(m.turnover5<5e8||m.turnover15<2e9||m.activeBars5<4||m.activeBars15<12||m.largestBarShare15>.6)continue;
 cases.push({date,bars,index,m});
}
function simulate({date,bars,index,m},delay,cost,stop){
 const i=30+delay,entry=bars[i].open;
 const qty=Math.floor(Math.min(1e6/(entry*1.00015),m.volumeCap,m.turnover5*.01/entry,m.turnover15*.003/entry));
 if(!qty||Math.abs(entry/m.close-1)>.003)return null;
 let exit=bars[150].open;
 if(stop)for(const b of bars.slice(i,150)){
  const floor=entry*(1-m.stopPct);
  if(b.low<=floor){exit=Math.min(floor,b.open);break;}
 }
 const weight=qty*entry/1e6;
 return {date,net:weight*((exit/entry-1)*100-cost),benchmark:weight*((index[150].open/index[i].open-1)*100-cost)};
}
for(const stop of [false,true])for(const delay of [0,1])for(const cost of [.13,.23]){
 const trades=cases.map(x=>simulate(x,delay,cost,stop)).filter(Boolean);
 for(const part of ['May-Sep','Oct-Nov','all']){
  const sample=trades.filter(t=>part==='all'||(t.date<'2026-10-01')===(part==='May-Sep'));
  let total=0,peak=0,drawdown=0,benchmark=0;
  for(const t of sample){
   total+=t.net;benchmark+=t.benchmark;peak=Math.max(peak,total);drawdown=Math.min(drawdown,total-peak);
  }
  console.log(stop?'ATR':'time',delay,cost,part,sample.length,sample.filter(t=>t.net>0).length,
    ...[total/sample.length,benchmark/sample.length,drawdown,Math.min(...sample.map(t=>t.net))].map(v=>v.toFixed(3)));
 }
}
