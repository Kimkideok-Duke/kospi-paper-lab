// Offline stop sensitivity study; no broker clients, account DBs or operating settings.
import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {loadDay} from './candle-cache.mjs';
import {ExperimentAccount,makeConfig} from './iterative-strategies.mjs';

export const STOP_GRID=Object.freeze([1,1.5,2,2.5,3,4,5,6,7,8,9,10,12,15,20]);
export const ATR_GRID=Object.freeze([.75,1,1.25,1.5,2,2.5,3]);
export const STOP_REASON='연구 단조 보호선 도달';
export function stopConfigs(base){
  return [
    ...STOP_GRID.map(stop=>({...makeConfig({...base,stop}),id:'stop-fixed-'+stop,stopMode:'fixed',label:'고정 손절 '+stop+'%'})),
    ...ATR_GRID.map(atrMultiple=>({...makeConfig(base),id:'stop-atr5-'+atrMultiple,stopMode:'atr',atrMultiple,label:'ATR5 × '+atrMultiple})),
    {...makeConfig(base),id:'stop-none',stopMode:'none',label:'가격 손절 없음 · 기존 5일/반등 청산 유지'},
  ];
}
export function priorAtr(features,index,day,period=5){
  if(!Number.isInteger(day)||day<period+1)return null;
  let total=0;
  for(let d=day-period;d<day;d++){
    const row=features.rows[d]?.[index],previous=features.rows[d-1]?.[index];
    if(!row||!previous||![row.high,row.low,previous.close].every(v=>Number.isFinite(v)&&v>0)||row.high<row.low)return null;
    total+=Math.max(row.high-row.low,Math.abs(row.high-previous.close),Math.abs(row.low-previous.close));
  }
  return total/period;
}
export class StopStudyAccount extends ExperimentAccount{
  constructor(stocks,strategy,slippageBps=5){super(stocks,strategy,slippageBps);this.stopWidths=[];}
  protect(now){
    if(this.strategy.family!=='search'){super.protect(now);return;}
    if(this.state.positions.some(p=>now-(this.quotes.get(p.symbol)?.time??0)>90000))this.orders=this.orders.filter(o=>o.side!=='BUY');
    for(const p of this.state.positions){
      const q=this.quotes.get(p.symbol);if(!q||now-q.time>90000||this.quarantine.has(p.symbol))continue;
      if(this.strategy.stopMode==='none')continue;
      if(p.studyStopPct===undefined){
        const atr=this.strategy.stopMode==='atr'?priorAtr(this.features,p.index,this.dayIndex):null;
        if(this.strategy.stopMode==='atr'&&atr===null)throw Error('Missing completed-day ATR at entry');
        p.studyStopPct=this.strategy.stopMode==='atr'?Math.max(1,Math.min(20,atr*this.strategy.atrMultiple/p.entryPrice*100)):this.strategy.stop;
        if(!(p.studyStopPct>0&&p.studyStopPct<=20))throw Error('Invalid research stop');
        this.stopWidths.push(p.studyStopPct);
      }
      // Unlike the legacy experiment's .93 initializer, wider stops actually take effect.
      // Width is fixed at entry and the price line may never move down afterwards.
      const proposed=p.entryPrice*((100-p.studyStopPct)/100);
      p.searchStop=Math.max(p.searchStop??proposed,proposed);
      if(q.price>p.searchStop||this.orders.some(o=>o.side==='SELL'&&o.symbol===p.symbol))continue;
      this.orders=this.orders.filter(o=>o.symbol!==p.symbol);this.order('SELL',p,now,{style:'MARKET',reason:STOP_REASON});
    }
  }
  summary(){const r=super.summary();return {...r,stopExits:this.cycles.filter(c=>c.reason===STOP_REASON).length,
    stopWidth:this.stopWidths.length?{count:this.stopWidths.length,min:Math.min(...this.stopWidths),max:Math.max(...this.stopWidths),mean:this.stopWidths.reduce((s,v)=>s+v,0)/this.stopWidths.length}:null};}
}
export function selectStop(train,trainStress,validation,validationStress,indexReturns){
  const result=new Map([train,trainStress,validation,validationStress].map((rows,i)=>[i,new Map(rows.map(r=>[r.scenario.id,r]))]));
  const ranked=[];
  for(const r of train.filter(r=>r.strategy.family==='search'&&r.strategy.stopMode!=='none')){
    const rows=[0,1,2,3].map(i=>result.get(i).get(r.scenario.id));
    if(rows.some(v=>!v))throw Error('Missing candidate/cost comparison');
    const reasons=[];
    for(let i=0;i<4;i++){
      const b=(i<2?(i===0?train:trainStress):(i===2?validation:validationStress)).find(v=>v.scenario.id==='kospi-hold');
      const value=rows[i],phase=i<2?'train':'validation';
      if(value.status!=='approximate')reasons.push(phase+':ambiguous');
      if(!(value.netReturnPct>0&&value.netReturnPct>b.netReturnPct&&value.netReturnPct>indexReturns[phase]))reasons.push(phase+':return');
      if(value.maxDrawdownPct>10)reasons.push(phase+':drawdown');
      if(value.closedCycles<3)reasons.push(phase+':samples');
    }
    const worstReturn=Math.min(rows[1].netReturnPct,rows[3].netReturnPct),worstDrawdown=Math.max(rows[1].maxDrawdownPct,rows[3].maxDrawdownPct);
    ranked.push({id:r.scenario.id,strategy:r.strategy,eligible:!reasons.length,reasons:[...new Set(reasons)],worstReturn,worstDrawdown,score:worstReturn-.5*worstDrawdown});
  }
  ranked.sort((a,b)=>Number(b.eligible)-Number(a.eligible)||b.score-a.score||a.worstDrawdown-b.worstDrawdown||a.id.localeCompare(b.id));
  const qualified=ranked.filter(r=>r.eligible),best=qualified[0];
  // A fixed stop within 0.25 percentage points of the top score wins the simplicity tie.
  const selected=best?(qualified.find(r=>r.strategy.stopMode==='fixed'&&r.score>=best.score-.25)??best):null;
  return {selected,ranked};
}
export async function subsetCache(cache,features,symbols,output){
  if(new Set(symbols).size!==symbols.length)throw Error('Duplicate subset symbol');
  const sources=symbols.map(symbol=>{const s=cache.stocks.find(s=>s.symbol===symbol);if(!s)throw Error('Missing ETF '+symbol);return s;});
  const signature=createHash('sha256').update(JSON.stringify({schema:'stop-etf-subset-v1',base:cache.signature,special:cache.specialSession?.sourceHash,symbols})).digest('hex');
  const directory=join(output,'stop-subset',signature),meta=join(directory,'cache.json');
  try{const saved=JSON.parse(await readFile(meta));if(saved.signature!==signature)throw Error('Subset signature mismatch');return {cache:saved,features:JSON.parse(await readFile(join(directory,'features.json')))};}catch(e){if(e.code!=='ENOENT')throw e;}
  await mkdir(directory,{recursive:true});const hash=createHash('sha256');let bars=0;
  for(const date of cache.days){
    const rows=await loadDay(cache,date),chunks=[];
    for(const [index,source]of sources.entries()){
      const a=rows.get(source.index);if(!a)continue;const copy=new Float64Array(a);
      for(let n=0;n<copy.length;n+=7)copy[n]=index;
      chunks.push(Buffer.from(copy.buffer));bars+=copy.length/7;
    }
    const bytes=Buffer.concat(chunks);hash.update(date).update(bytes);await writeFile(join(directory,date+'.0.bin'),bytes);
  }
  const subset={...cache,cache:directory,signature,stocks:sources.map((s,index)=>({...s,index})),dataDirectory:directory,parts:[{slot:0,days:cache.days}],overrides:{},
    parentSignature:cache.signature,subsetHash:hash.digest('hex'),subsetBars:bars};
  const daily={...features,signature,rows:features.rows.map(row=>Object.fromEntries(sources.map((s,index)=>[index,row[s.index]])))};
  await writeFile(join(directory,'features.json'),JSON.stringify(daily));await writeFile(meta,JSON.stringify(subset));return {cache:subset,features:daily};
}
