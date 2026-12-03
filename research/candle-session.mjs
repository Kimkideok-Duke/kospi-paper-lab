import {readFile,readdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {normalizeCandle} from '../server/chart-candles.mjs';
import {uniqueBar,loadDay} from './candle-cache.mjs';

export const SPECIAL_DATE='2026-11-19';
export const SPECIAL_SOURCE='https://nextrade.co.kr/menu/notice/view.do?scBbsKndCode=notice&scNttCl=general&scNttNo=46';
export function sessionStart(date){return Date.parse(date+(date===SPECIAL_DATE?'T10:00:00+09:00':'T09:00:00+09:00'));}
export async function specialSession(cache,root) {
  if(!cache.days.includes(SPECIAL_DATE))return cache;
  const file=join(cache.cache,'special-2026-11-19.bin'),meta=file+'.json';
  const apply=info=>({...cache,overrides:{[SPECIAL_DATE]:file},specialSession:info,quality:{...cache.quality,regularBars:cache.quality.regularBars-info.replacedBars+info.bars,specialSessionReplacedBars:info.replacedBars,specialSessionBars:info.bars}});
  try{const info=JSON.parse(await readFile(meta));if(info.signature!==cache.signature)throw Error('Special session cache signature mismatch');return apply(info);}catch(e){if(e.code!=='ENOENT')throw e;}
  const start=sessionStart(SPECIAL_DATE),end=start+390*60000,output=[],hash=createHash('sha256');let done=0,bars=0;
  for(let batch=0;batch<cache.stocks.length;batch+=16) {
    const results=await Promise.all(cache.stocks.slice(batch,batch+16).map(async stock=>{
      const dir=join(root,stock.symbol),names=(await readdir(dir)).filter(n=>/^\d+\.json\.gz$/.test(n)).sort((a,b)=>parseInt(a)-parseInt(b)),memo=new Map(),sources=[];
      async function page(i){if(memo.has(i))return memo.get(i);const bytes=await readFile(join(dir,names[i])),p=JSON.parse(gunzipSync(bytes));memo.set(i,p);sources.push({name:names[i],bytes});return p;}
      let lo=0,hi=names.length;
      // Saved page order is newest-first. Locate the page straddling the delayed close.
      while(lo<hi){const mid=Math.floor((lo+hi)/2),p=await page(mid),oldest=Date.parse(p.candles.at(-1)?.timestamp??'1970-01-01');if(oldest<=end)hi=mid;else lo=mid+1;}
      const found=new Map();
      for(let i=lo;i<names.length;i++){
        const p=await page(i);
        for(const raw of p.candles){const c=normalizeCandle(raw,'KRW');if(!c)throw Error('Invalid special-session candle');if(c.time>=start&&c.time<=end)uniqueBar(found,c);}
        const oldest=Date.parse(p.candles.at(-1)?.timestamp??'1970-01-01');if(oldest<start)break;
      }
      const rows=[...found.values()].sort((a,b)=>a.time-b.time),encoded=new Float64Array(rows.length*7);
      for(let i=0;i<rows.length;i++){const c=rows[i];encoded.set([stock.index,(c.time-start)/60000,c.open,c.high,c.low,c.close,c.volume],i*7);}
      return {stock,rows:rows.length,encoded,sources};
    }));
    for(const r of results){output.push(Buffer.from(r.encoded.buffer));bars+=r.rows;for(const p of r.sources)hash.update(r.stock.symbol+'/'+p.name+'\0').update(p.bytes);}
    done+=results.length;if(done%160===0)console.log('special-session',done+'/'+cache.stocks.length);
  }
  const old=await loadDay(cache,SPECIAL_DATE),replacedBars=[...old.values()].reduce((s,r)=>s+r.length/7,0);
  const info={signature:cache.signature,date:SPECIAL_DATE,start:new Date(start).toISOString(),source:SPECIAL_SOURCE,bars,replacedBars,sourceHash:hash.digest('hex')};
  await writeFile(file,Buffer.concat(output));await writeFile(meta,JSON.stringify(info,null,2));return apply(info);
}
