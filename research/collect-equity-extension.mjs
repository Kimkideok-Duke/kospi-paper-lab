// Derived research data only: no live client, credentials, or account DB access.
import{readFile,writeFile,mkdir}from'node:fs/promises';import{join,resolve}from'node:path';import{createHash}from'node:crypto';import{loadDay}from'./candle-cache.mjs';
const host=join(process.env.LOCALAPPDATA,'MarketLab'),out=join(host,'equity-extension-2026-12-10');await mkdir(out,{recursive:true});
const earlier=JSON.parse(await readFile(join(host,'offline-2025-study','jan-cache-pointer.json')));
earlier.overrides={'2025-11-13':join(host,'offline-2025-study','special-2025-11-13.bin')};
const laterRoot=process.env.MARKETLAB_EQUITY_LATER_ROOT??resolve('../marketlab-candle-backtest/outputs/research'),later=JSON.parse(await readFile(join(laterRoot,'benchmark-daily.json'))),cache=JSON.parse(await readFile(join(laterRoot,'candle-cache',later.signature,'cache.json')));
const etfs=new Set(['069500','226490','229200','114800','411060','148070','360750','357870']);
const stocks=earlier.stocks.filter(s=>s.type==='STOCK'),all=[...stocks,...earlier.stocks.filter(s=>etfs.has(s.symbol))],wanted=new Set(all.map(s=>s.symbol)),assets=Object.fromEntries(all.map(s=>[s.symbol,[]]));
const cachePath=join(out,'daily-native.json');let old=null;try{old=JSON.parse(await readFile(cachePath));}catch{}
const inputKey=createHash('sha256').update(JSON.stringify([earlier.signature,later.signature,later.specialHash,all.map(s=>s.symbol)])).digest('hex');
if(old?.inputKey===inputKey){console.log(JSON.stringify({status:'reused',path:cachePath,stocks:stocks.length}));}else{
 for(const [i,date]of earlier.days.entries()){
  const rows=await loadDay(earlier,date);
  for(const [index,a]of rows){const symbol=earlier.stocks[index]?.symbol;if(!wanted.has(symbol))continue;let volume=0,amount=0,high=-Infinity,low=Infinity;
   for(let n=0;n<a.length;n+=7){high=Math.max(high,a[n+3]);low=Math.min(low,a[n+4]);volume+=a[n+6];amount+=a[n+5]*a[n+6];}
   assets[symbol].push({date,open:a[2],close:a.at(-2),high,low,volume,amount,source:'owned-regular-minute'});
  }
  if((i+1)%20===0)console.log('DAILY',JSON.stringify({done:i+1,total:earlier.days.length,date}));
 }
 for(let i=0;i<later.days.length;i++)for(const [index,b]of Object.entries(later.rows[i])){const symbol=cache.stocks[+index]?.symbol;if(wanted.has(symbol))assets[symbol].push({date:later.days[i],...b,source:'owned-regular-minute'});}
 const source={inputKey,generatedAt:new Date().toISOString(),stocks:all,assets,start:'2025-01-02',end:'2026-11-26',earlierSignature:earlier.signature,laterSignature:later.signature,laterSpecialHash:later.specialHash,earlierSpecialHash:createHash('sha256').update(await readFile(earlier.overrides['2025-11-13'])).digest('hex')};
 await writeFile(cachePath,JSON.stringify(source));console.log(JSON.stringify({status:'built',path:cachePath,stocks:stocks.length,days:earlier.days.length+later.days.length}));
}
