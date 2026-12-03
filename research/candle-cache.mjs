// Offline derived cache. Never imports the running server, credentials or an API client.
import { readFile, readdir, mkdir, appendFile, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { resolve, join } from 'node:path';
import { normalizeCandle } from '../server/chart-candles.mjs';

export const CACHE_SCHEMA = 'regular-f64-v1';
export const ALLOWED_TYPES = new Set(['STOCK','FOREIGN_STOCK','DEPOSITARY_RECEIPT','REIT','INFRASTRUCTURE_FUND','ETF','FOREIGN_ETF']);
export function regularBar(raw, start, end) {
  const c = normalizeCandle(raw, 'KRW');
  if (!c) throw new Error('Invalid KRW OHLCV');
  const local = new Date(c.time + 9*3600000).toISOString();
  const date = local.slice(0,10), minute = +local.slice(11,13)*60 + +local.slice(14,16) - 540;
  if (date < start || date > end || minute < 0 || minute > 390) return null;
  if (c.time % 60000 !== 0) throw new Error('Non-minute timestamp');
  return { ...c, date, minute };
}
export function uniqueBar(map, c) {
  const old = map.get(c.time);
  if (old && ['open','high','low','close','volume'].some(k => old[k] !== c[k])) throw new Error('Conflicting duplicate candle');
  if (!old) map.set(c.time,c);
  return !!old;
}
async function workerMain({root, cache, stocks, slot, start, end}) {
  const hash = createHash('sha256'), pending = new Map(), days = new Set();
  const quality = { symbols:0, pages:0, sourceBars:0, regularBars:0, duplicates:0, missingMinutes:0, symbolDays:0, emptySymbols:0 };
  async function flush() {
    for (const [day, chunks] of pending) await appendFile(join(cache,`${day}.${slot}.bin`),Buffer.concat(chunks));
    pending.clear();
  }
  for (const stock of stocks) {
    const files = (await readdir(join(root,stock.symbol))).filter(n=>/^\d+\.json\.gz$/.test(n)).sort((a,b)=>parseInt(a)-parseInt(b));
    const bars = new Map(); let previousPage = null;
    for (let base=0;base<files.length;base+=24) {
      const buffers = await Promise.all(files.slice(base,base+24).map(n=>readFile(join(root,stock.symbol,n))));
      for (let j=0;j<buffers.length;j++) {
        if (parseInt(files[base+j])!==base+j) throw new Error(`Page sequence gap: ${stock.symbol}`);
        const buf=buffers[j], page=JSON.parse(gunzipSync(buf));
        if (page.symbol!==stock.symbol || !Array.isArray(page.candles)) throw new Error(`Invalid page: ${stock.symbol}`);
        if (previousPage && Date.parse(previousPage.nextBefore)!==Date.parse(page.before)) throw new Error(`Broken cursor: ${stock.symbol}`);
        previousPage={nextBefore:page.nextBefore};
        hash.update(stock.symbol+'/'+files[base+j]+'\0').update(buf);
        quality.pages++; quality.sourceBars+=page.candles.length;
        for (const raw of page.candles) {
          const c=regularBar(raw,start,end); if (!c) continue;
          if (uniqueBar(bars,c)) quality.duplicates++;
        }
      }
    }
    const byDay=new Map();
    for (const c of [...bars.values()].sort((a,b)=>a.time-b.time)) {
      if(!byDay.has(c.date))byDay.set(c.date,[]);
      byDay.get(c.date).push(c);
    }
    for(const [day,rows] of byDay) {
      const out=new Float64Array(rows.length*7);
      for(let i=0;i<rows.length;i++)out.set([stock.index,rows[i].minute,rows[i].open,rows[i].high,rows[i].low,rows[i].close,rows[i].volume],i*7);
      quality.regularBars+=rows.length; quality.symbolDays++;
      // A gap is an observation, not proof of bad data: zero-trade minutes may be omitted.
      for(let i=1;i<rows.length;i++) quality.missingMinutes+=Math.max(0,rows[i].minute-rows[i-1].minute-1);
      if(!pending.has(day))pending.set(day,[]);
      pending.get(day).push(Buffer.from(out.buffer)); days.add(day);
    }
    if(!bars.size)quality.emptySymbols++;
    quality.symbols++;
    if(quality.symbols%20===0){await flush();parentPort.postMessage({progress:quality.symbols,slot,pages:quality.pages});}
  }
  await flush();
  return {slot,quality,days:[...days].sort(),sourceHash:hash.digest('hex')};
}
export async function buildCache(root, output, {workers=4, maxSymbols=Infinity}={}) {
  root=resolve(root); output=resolve(output);
  const manifestBytes=await readFile(join(root,'manifest.json')), m=JSON.parse(manifestBytes);
  if(m.status!=='finished' || m.completed.length!==m.total)throw new Error('Collection is not complete');
  const stocks=m.stocks.filter(s=>ALLOWED_TYPES.has(s.type)).slice(0,maxSymbols).map((s,index)=>({...s,index}));
  if(stocks.some(s=>!m.completed.includes(s.symbol)||!/^[A-Za-z0-9]+$/.test(s.symbol)))throw new Error('Invalid completed universe');
  const signature=createHash('sha256').update(manifestBytes).update(CACHE_SCHEMA+':'+stocks.length+':'+workers).digest('hex');
  const cache=join(output,'candle-cache',signature), index=join(cache,'cache.json');
  try {const existing=JSON.parse(await readFile(index));if(existing.signature===signature&&existing.schema===CACHE_SCHEMA)return {...existing,cache};}catch(e){if(e.code!=='ENOENT')throw e;}
  // Unique run directory prevents stale append parts being mixed with a restarted incomplete build.
  const run=join(cache,'run-'+Date.now()); await mkdir(run,{recursive:true});
  const parts=await Promise.all(Array.from({length:workers},(_,slot)=>new Promise((yes,no)=>{
    const w=new Worker(new URL(import.meta.url),{execArgv:[],workerData:{kind:'candle-cache',root,cache:run,stocks:stocks.filter(s=>s.index%workers===slot),slot,start:m.start,end:m.end}});
    w.on('message',msg=>{if(msg.result)yes(msg.result);else console.log('cache',JSON.stringify(msg));});w.on('error',no);w.on('exit',code=>{if(code!==0)no(new Error('Cache worker exit '+code));});
  })));
  const quality={};for(const p of parts)for(const [k,v]of Object.entries(p.quality))quality[k]=(quality[k]??0)+v;
  const result={schema:CACHE_SCHEMA,signature,start:m.start,end:m.end,sourceManifestHash:createHash('sha256').update(manifestBytes).digest('hex'),sourceUniverse:m.stocks.length,excludedTypes:m.stocks.filter(s=>!ALLOWED_TYPES.has(s.type)).length,stocks,quality,parts,days:[...new Set(parts.flatMap(p=>p.days))].sort(),dataDirectory:run};
  await writeFile(index,JSON.stringify(result,null,2)); return {...result,cache};
}
export async function loadDay(cache, date) {
  const grouped=new Map();
  const files=cache.overrides?.[date]?[cache.overrides[date]]:cache.parts.filter(p=>p.days.includes(date)).map(p=>join(cache.dataDirectory,`${date}.${p.slot}.bin`));
  for(const file of files) {
    const bytes=await readFile(file);
    if(bytes.length%56!==0)throw new Error('Truncated candle cache');
    const a=new Float64Array(bytes.buffer,bytes.byteOffset,bytes.length/8);
    for(let at=0;at<a.length;) {
      const index=a[at];let end=at+7;while(end<a.length&&a[end]===index)end+=7;
      if(grouped.has(index))throw new Error('Duplicate symbol-day cache segment');
      grouped.set(index,a.subarray(at,end));at=end;
    }
  }
  return grouped;
}
if(!isMainThread&&workerData?.kind==='candle-cache')workerMain(workerData).then(result=>parentPort.postMessage({result})).catch(e=>{throw e;});
