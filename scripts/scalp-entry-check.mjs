// Offline diagnostic for completed minute signals. Never loads credentials or sends orders.
import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {technicalIndicators} from '../server/technical-indicators.mjs';
import {rowsOf,tacticalSetup} from '../server/tactical-intraday.mjs';
import {scalpEntry,scalpStockWait} from '../server/scalp-entry.mjs';
const root=process.env.LOCALAPPDATA+'/MarketLab/';
function bars(symbol){
 const dir=root+'research/'+symbol, data=new Map();
 for(const file of fs.readdirSync(dir).filter(f=>f.endsWith('.json.gz'))){
  for(const c of JSON.parse(gunzipSync(fs.readFileSync(dir+'/'+file))).candles)data.set(Date.parse(c.timestamp),c);
 }
 return data;
}
export function diagnose(days,index,currency){
 const cost=currency==='USD'?.4:.33,estimate=currency==='USD'?.5:.45;
 const samples=[];
 for(const {start,candles} of days){
  const seen=new Set(),date=new Date(start).toISOString().slice(0,10);
  for(let i=34;i<candles.length-20;i++){
   const c=candles[i],now=Date.parse(c.timestamp),at=j=>+index.get(now+j*60000)?.closePrice;
   if(now>=start+350*60000||Date.parse(candles[i+20].timestamp)!==now+1200000||+c.closePrice<=+c.openPrice||!at(-5)||!at(0)||!at(20))continue;
   const series={candles:candles.slice(Math.max(0,i-60),i+1)},m=technicalIndicators(series,{now,start,currency}),rows=rowsOf(series,start,now,currency);
   const setup=tacticalSetup(m,rows,{start,now}),p=scalpEntry(m,rows);
   if(!setup.signal||!(setup.return5>=.1&&p?.firm&&p.rvol>=.8&&p.advances>=2&&m.turnover5>=(currency==='USD'?5e5:5e8)&&m.turnover15>=(currency==='USD'?2e6:2e9)))continue;
   const idx=100*(at(0)/at(-5)-1),excess=setup.return5-idx;
   const strong=setup.return5>=estimate&&excess>=.2&&p.rvol>=1&&2*p.atrPct>=estimate;
   const guard=!scalpStockWait(currency==='USD'?'US':'KR',{scalp:p},estimate/100);
   const modes={base:true,strong,guard};
   for(const [mode,ok] of Object.entries(modes)){
    if(!ok||seen.has(mode))continue;
    seen.add(mode);
    const price=+candles[i+1].openPrice,stop=setup.signal.stop;
    let ret,benchmark;
    for(let j=1;j<=20;j++){
     const b=candles[i+j],hit=+b.lowPrice<=stop;
     ret=100*((hit?Math.min(+b.openPrice,stop):+b.closePrice)/price-1);
     benchmark=100*(at(j)/at(0)-1);
     if(hit||ret>=cost+.5||j===5&&ret<.1||j===20)break;
    }
    if(Number.isFinite(ret+benchmark))samples.push({mode,date,net:ret-cost,benchmark});
   }
   if(seen.size===3)break;
  }
 }
 for(const mode of ['base','strong','guard']){
  for(const late of [false,true]){
   const r=samples.filter(x=>x.mode===mode&&(x.date>=(currency==='USD'?'2026-12-10':'2026-10-01'))===late);
   if(!r.length)continue;
   const avg=k=>(r.reduce((n,x)=>n+x[k],0)/r.length).toFixed(3);
   console.log(currency,mode,late?'late':'early',r.length,r.filter(x=>x.net>0).length,avg('net'),avg('benchmark'),Math.min(...r.map(x=>x.net)).toFixed(2));
  }
 }
}
export function domestic(){
 const days=[];
 for(const symbol of ['005930','000660','012450','005380','307950','035420','000270','012330']){
  const groups=new Map();
  for(const [time,c] of bars(symbol)){
   const start=Math.floor(time/86400000)*86400000;
   if(time<=start||time>start+380*60000)continue;
   if(!groups.has(start))groups.set(start,[]);
   groups.get(start).push(c);
  }
  for(const [start,arr] of groups)days.push({start,candles:arr.sort((a,b)=>Date.parse(a.timestamp)-Date.parse(b.timestamp))});
 }
 diagnose(days,bars('069500'),'KRW');
}
if(process.argv[1]?.endsWith('scalp-entry-check.mjs'))domestic();
