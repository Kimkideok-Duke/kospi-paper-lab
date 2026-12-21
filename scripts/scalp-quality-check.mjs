// Offline, fixed-horizon signal diagnostic. No account writes or broker requests.
import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {technicalIndicators} from '../server/technical-indicators.mjs';
import {rowsOf,tacticalSetup} from '../server/tactical-intraday.mjs';
import {scalpEntry} from '../server/scalp-entry.mjs';
const root=process.env.LOCALAPPDATA+'/MarketLab/research/';
const records=[];
for(const symbol of ['005930','000660','012450','005380','307950','035420','000270','012330']){
 const dir=root+symbol;
 if(!fs.existsSync(dir))continue;
 const days=new Map();
 for(const f of fs.readdirSync(dir).filter(f=>f.endsWith('.json.gz'))){
  for(const c of JSON.parse(gunzipSync(fs.readFileSync(dir+'/'+f))).candles){
   const time=Date.parse(c.timestamp),date=new Date(time+32400000).toISOString().slice(0,10),start=Date.parse(date+'T09:00:00+09:00');
   if(time<=start||time>start+380*60000)continue;
   if(!days.has(date))days.set(date,new Map());
   days.get(date).set(time,c);
  }
 }
 for(const [date,map] of days){
  const start=Date.parse(date+'T09:00:00+09:00');
  const bars=[...map.values()].sort((a,b)=>Date.parse(a.timestamp)-Date.parse(b.timestamp));
  for(let i=34;i<bars.length-5;i++){
   const c=bars[i],now=Date.parse(c.timestamp);
   if(now>=start+350*60000||Date.parse(bars[i+5].timestamp)!==now+300000||+c.closePrice<=+c.openPrice)continue;
   const series={candles:bars.slice(Math.max(0,i-59),i+1)},m=technicalIndicators(series,{now,start,currency:'KRW'}),rows=rowsOf(series,start,now);
   const setup=tacticalSetup(m,rows,{start,now}),p=scalpEntry(m,rows);
   if(!setup.signal||!(setup.return5>=.1&&p?.firm&&p.rvol>=.8&&m.turnover5>=5e8&&m.turnover15>=2e9))continue;
   const rises=rows.slice(-3).filter((b,i)=>b.close>rows.at(i-4).close).length;
   const ret=100*(+bars[i+5].closePrice/+bars[i+1].openPrice-1)-.33;
   if(Number.isFinite(ret))records.push({date,ret,rises,rvol:p.rvol});
  }
 }
}
for(const period of ['all','late'])for(const mode of ['base','volume','persistent','both']){
 const set=records.filter(r=>(period==='all'||r.date>='2026-10-01')&&(!['volume','both'].includes(mode)||r.rvol>=1)&&(!['persistent','both'].includes(mode)||r.rises>=2));
 console.log(period,mode,set.length,new Set(set.map(r=>r.date)).size,set.reduce((s,r)=>s+r.ret,0)/set.length,set.filter(r=>r.ret>0).length/set.length);
}