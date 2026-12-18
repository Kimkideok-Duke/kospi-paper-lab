// Completed KRX minutes, cumulative turnover proxy. Independent signal results, not a cash portfolio.
import {readFile} from 'node:fs/promises';
import {loadDay} from './candle-cache.mjs';
import {longEtfs,openingMetrics,runnerSignal,canWait,momentumEntry} from '../server/momentum-entry.mjs';
import {technicalIndicators} from '../server/technical-indicators.mjs';
import {scalpEntry,scalpCheck} from '../server/scalp-entry.mjs';
import {tacticalMarketAssessment,tacticalSetup} from '../server/tactical-intraday.mjs';
import {barStrength,exitLevels,profitGuard} from '../server/tactical-exit.mjs';
const cache=JSON.parse(await readFile('../marketlab-candle-backtest/outputs/research/candle-cache/0fcfcae6cb81c0c9cdc085b7bfe040af493068e92ab72b207b844b8ebfafca2f/cache.json'));
const raw=JSON.parse(await readFile(process.env.LOCALAPPDATA+'/MarketLab/equity-extension-2026-12-10/daily-native.json'));
const slip=process.argv.includes('--stress') ? .001 : .0005,shift=process.argv.includes('--shift')?1:0,results={};
const modes=['old','regular','early','etf','all','allDip','noGrace','select','selectDip','selectFast','selectNoGrace','selectEarly','selectEtf','selectFirm','selectSurge','selectTrend','selectTight','selectLimited','selectFirmOpen','selectFirmETF','selectFirmNoGrace'];
for(const day of cache.days.filter(x=>x!=='2026-11-19')){
 const grouped=await loadDay(cache,day),start=Date.parse(day+'T09:00:00+09:00'),previous=raw.assets['069500'].filter(b=>b.date<day).at(-1)?.close;
 const pool=cache.stocks.map((x,i)=>({...x,data:grouped.get(i),at:0,value:0})).filter(x=>x.data?.length);
 const benchmark=pool.find(x=>x.symbol==='069500');if(!benchmark)continue;
 const frames=new Map(),cool={};
 function series(x){
  if(x.bars)return x.bars;
  const a=x.data,bars=[];
  for(let i=0;i<a.length;i+=7)bars[a[i+1]+1]={time:start+(a[i+1]+1)*60000,open:a[i+2],high:a[i+3],low:a[i+4],close:a[i+5],volume:a[i+6]};
  return x.bars=bars;
 }
 function frame(x,i){
  const k=x.symbol+'/'+i;if(frames.has(k))return frames.get(k);
  const rows=series(x).slice(Math.max(1,i-60),i+1).filter(Boolean),now=start+i*60000;
  const candles=rows.map(b=>({timestamp:new Date(b.time).toISOString(),currency:'KRW',openPrice:b.open,highPrice:b.high,lowPrice:b.low,closePrice:b.close,volume:b.volume}));
  const m=i<35?openingMetrics(rows,now):technicalIndicators({candles},{start,now,currency:'KRW'});
  const f={rows,now,m};frames.set(k,f);return f;
 }
 let prior,cursor=0,other=0,openingCursor=0;
 for(let i=15+shift;i<350;i+=5){
  for(const x of pool){const a=x.data;while(x.at<a.length&&a[x.at+1]<i){x.value+=a[x.at+5]*a[x.at+6];x.at+=7;}}
  const sorted=pool.filter(x=>x.value>0).sort((a,b)=>b.value-a.value).slice(0,100);
  const early=i<35,index=frame(benchmark,i),dir=early?null:tacticalMarketAssessment(index.m,previous).direction;
  const confirmed=dir==='UP'&&prior===dir;prior=dir;
  const equities=sorted.filter(x=>x.type==='STOCK').slice(0,30),offset=early?openingCursor:dir==='UP'?cursor:other;
  if(early)openingCursor+=4;else if(dir==='UP')cursor+=4;else other+=4;
  const chosen=Array.from({length:Math.min(4,equities.length)},(_,j)=>equities[(offset+j)%equities.length]);
  chosen.push(...sorted.slice(0,30).filter(x=>longEtfs.KR.includes(x.symbol)).slice(0,2));
  const picks=[];
  for(const x of chosen){
   const {m,rows,now}=frame(x,i),lev=longEtfs.KR.includes(x.symbol);
   if(!(m?.status==='ready'&&m.turnover5>=5e8&&m.turnover15>=2e9&&m.activeBars5>=4&&m.activeBars15>=12&&m.largestBarShare15<=.6&&m.close>=1000))continue;
   const profile=scalpEntry(m,rows);if(!profile)continue;
   const first=series(x).slice(1,16).filter(Boolean),opening=first.length===15?{start,high:Math.max(...first.map(b=>b.high)),low:Math.min(...first.map(b=>b.low)),open:first[0].open,close:first.at(-1).close}:null;
   const standard=!!(!lev&&confirmed&&!scalpCheck('UP',profile)&&tacticalSetup(m,rows,{start,now,opening}).signal);
   const g=runnerSignal(m,rows,index.rows,now,{early,leveraged:lev,standard});
   const old=standard?momentumEntry(m,rows,now):null;
   if(g||old)picks.push({x,g,old,lev,m,score:profile.score});
  }
  picks.sort((a,b)=>b.score-a.score);
  for(const mode of modes)for(const {x,g,old,lev,m} of picks){
   if(early&&['old','regular','etf'].includes(mode)||lev&&['old','regular','early'].includes(mode))continue;
   if((mode==='selectEarly'||mode==='selectFirmOpen')&&lev||(mode==='selectEtf'||mode==='selectFirmETF')&&early)continue;
   if(g?.independent){
    if(mode.startsWith('selectFirm')&&!scalpEntry(m,frame(x,i).rows)?.firm)continue;
    if(mode==='selectSurge'&&g.kind!=='MOMENTUM_FAST')continue;
    if(mode==='selectTrend'&&!(m.rvol>=1&&g.excess>=.5&&m.close>m.previousHigh))continue;
    if(mode==='selectTight'&&!(g.excess>=.5&&m.rvol>=1.2&&m.close>m.previousHigh&&g.momentum>=1))continue;
    if(mode==='selectLimited'&&!(g.excess>=.5&&m.rvol>=1.2&&m.close>m.previousHigh&&g.momentum>=1&&g.momentum<=2.5))continue;
   }
   if(mode.startsWith('select')&&!early&&!lev&&g?.independent&&(mode!=='selectFast'||g?.kind!=='MOMENTUM_FAST'))continue;
   const signal=mode==='old'?old:g,key=mode+x.symbol;if(!signal||cool[key]>i)continue;
   const dip=mode==='allDip'||mode==='selectDip'||signal.kind==='MOMENTUM_DIP',fee=lev ? .0003 : .0023,limit=m.close*(dip ? .998 : 1.002);
   if((limit-signal.stop)/limit<(fee+(dip?slip:1.002/(1-slip)-1)))continue;
   const bars=series(x);let j=i+1;
   if(dip){while(j<=i+2&&!(bars[j]?.low*(1+slip)<=limit))j++;if(j>i+2)break;}
   if(!bars[j]||bars[j].open<=signal.stop)break;
   const buy=dip?limit:bars[j].open*(1+slip),risk=buy-signal.stop;
   if(buy>limit||Math.abs(buy/m.close-1)>.003||risk/buy>.025)break;
   let peak=buy,stop=signal.stop,guard=null,below=0,latest=m,grace=false;
   for(let t=j;t<=375;t++){
    if(!bars[t]||!bars[t+1])break;
    const q=bars[t].close;peak=Math.max(peak,q);
    if(t%5===shift){latest=frame(x,t).m;if(latest?.status==='ready')below=q<latest.vwap?below+1:0;}
    const strength=barStrength(latest);
    if(peak>=buy+risk)stop=Math.max(stop,peak*(1-risk/buy));
    const levels=exitLevels(buy,risk,peak,fee+.003,strength);stop=Math.max(stop,levels.floor);
    guard=profitGuard(guard,(q*(1-slip)/buy-1-fee)*10000,strength,10,true);
    const age=t-j+1;
    if(age===5&&mode!=='old'&&mode!=='noGrace'&&!mode.endsWith('NoGrace')&&peak<buy*1.001)grace=canWait(signal,latest,bars[t].time,q);
    const stall=age>=(grace?10:5)&&peak<buy*1.001;
    if(stall||guard?.reason||q<=stop||below>=2||!guard&&q>=levels.target||t===375){
     const net=100*(bars[t+1].open*(1-slip)/buy-1-fee);
     for(const group of [mode,mode+(day<'2026-10-01'?'First':'Last'),mode+(early?'Open':'Day')+(lev?'ETF':'Stock')]){
      const z=results[group]??={n:0,sum:0,wins:0,grace:0};z.n++;z.sum+=net;z.wins+=+(net>0);z.grace+=+grace;
     }
     cool[key]=t+10;break;
    }
   }
   break;
  }
 }
}
console.log(JSON.stringify(results));
