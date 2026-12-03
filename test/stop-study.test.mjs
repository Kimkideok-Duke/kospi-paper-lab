import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {stopConfigs,priorAtr,StopStudyAccount,selectStop,subsetCache} from '../research/stop-study.mjs';
import {loadDay} from '../research/candle-cache.mjs';

const stocks=[{symbol:'226490',index:0,type:'ETF',name:'index'}];
const configs=()=>stopConfigs({kind:'reversal',rsiDays:5,entryRsi:25,n:2,maxHold:5,gross:1,marketDays:0});
function holding(id){
 const a=new StopStudyAccount(stocks,configs().find(s=>s.id===id));a.beginDay('2026-06-01');a.dayIndex=6;
 const order=a.order('BUY',stocks[0],a.start,{quantity:10,style:'MARKET',limit:1000});a.fill(order,{price:1000,quantity:10},a.start+60000);
 return a;
}
test('stop study fixes one entry model and varies 23 distinct stop configurations',()=>{
 const rows=configs();assert.equal(rows.length,23);assert.equal(new Set(rows.map(r=>r.id)).size,23);
 for(const r of rows){assert.equal(r.n,2);assert.equal(r.gross,1);assert.equal(r.rsiDays,5);assert.equal(r.entryRsi,25);assert.equal(r.maxHold,5);}
 assert.ok(rows.some(r=>r.stop===20));assert.ok(rows.some(r=>r.stopMode==='none'));
});
test('wide research stops actually trigger at their own threshold and never inherit a hidden seven-percent floor',()=>{
 for(const [pct,price]of [[7,930],[10,900],[20,800]]){
  const a=holding('stop-fixed-'+pct),now=a.start+120000;a.quotes.set('226490',{price:price+1,time:now});a.protect(now);
  assert.equal(a.state.positions[0].searchStop,price);assert.equal(a.orders.filter(o=>o.side==='SELL').length,0);
  a.quotes.set('226490',{price,time:now});a.protect(now);assert.equal(a.orders[0].side,'SELL');
 }
});
test('ATR uses completed past sessions only and freezes its entry width without loosening a price line',()=>{
 const features={rows:Array.from({length:12},()=>({0:{high:1010,low:990,close:1000}}))};
 assert.equal(priorAtr(features,0,6),20);features.rows[6][0].high=1e9;assert.equal(priorAtr(features,0,6),20);
 assert.equal(priorAtr(features,0,5),null);
 const a=holding('stop-atr5-1'),now=a.start+120000;a.features=features;a.quotes.set('226490',{price:1000,time:now});a.protect(now);
 assert.equal(a.state.positions[0].searchStop,980);assert.equal(a.state.positions[0].studyStopPct,2);
 features.rows[5][0].high=5000;a.dayIndex=7;a.protect(now);assert.equal(a.state.positions[0].searchStop,980);
 a.state.positions[0].searchStop=990;a.protect(now);assert.equal(a.state.positions[0].searchStop,990);
});
test('the no-price-stop control preserves signal exits while stale observations still block new buys',()=>{
 const a=holding('stop-none'),now=a.start+120000;a.quotes.set('226490',{price:100,time:now});a.protect(now);
 assert.equal(a.orders.filter(o=>o.side==='SELL').length,0);
 a.quotes.set('226490',{price:100,time:a.start});a.protect(now);assert.equal(a.orders.filter(o=>o.side==='BUY').length,0);
});
test('stop signals sell on a later observable bar with adverse impact, and gaps can lose more than the stop',()=>{
 const a=holding('stop-fixed-7'),now=a.start+120000;a.quotes.set('226490',{price:929,time:now});a.protect(now);
 assert.equal(a.state.positions.length,1);a.executeBars(new Map([[0,{open:850,high:860,low:830,close:840,volume:1000}]]),2);
 assert.equal(a.state.positions.length,0);assert.ok(a.cycles[0].pnl< -700);assert.equal(a.blockedUntil.get('226490'),11);
});
function selectionRows(){
 const row=(id,mode,ret=6,mdd=4)=>({scenario:{id},strategy:{id,family:'search',stopMode:mode},status:'approximate',netReturnPct:ret,maxDrawdownPct:mdd,closedCycles:4});
 const rows=[row('fixed','fixed'),row('atr','atr',6.1),{...row('kospi-hold','passive',-20),strategy:{family:'passive'}}];
 return [structuredClone(rows),structuredClone(rows),structuredClone(rows),structuredClone(rows)];
}
test('selection uses both past intervals and both costs, with a declared fixed-stop simplicity tie',()=>{
 const rows=selectionRows(),index={train:-10,validation:-10};assert.equal(selectStop(...rows,index).selected.id,'fixed');
 rows[3][0].netReturnPct=-1;assert.equal(selectStop(...rows,index).selected.id,'atr');
 rows[3][1].maxDrawdownPct=11;assert.equal(selectStop(...rows,index).selected,null);
 assert.throws(()=>selectStop(rows[0],rows[1].slice(1),rows[2],rows[3],index),/Missing candidate/);
});
test('ETF subset reindexes source bars and prior features identically, including a delayed-session override',async t=>{
 const root=await mkdtemp(join(tmpdir(),'marketlab-stop-'));t.after(async()=>{assert.ok(root.startsWith(join(tmpdir(),'marketlab-stop-')));await rm(root,{recursive:true,force:true});});
 const days=['2026-11-18','2026-11-19'],source=join(root,'source');await mkdir(source);
 const universe=[{symbol:'069500',index:1},{symbol:'226490',index:2},{symbol:'229200',index:4}];
 const data=minute=>new Float64Array(universe.flatMap(s=>[s.index,minute,100+s.index,110+s.index,90+s.index,101+s.index,10]));
 for(const date of days)await writeFile(join(source,date+'.0.bin'),Buffer.from(data(2).buffer));
 const override=join(source,'override.bin');await writeFile(override,Buffer.from(data(62).buffer));
 const cache={signature:'fixture',days,stocks:universe,dataDirectory:source,parts:[{slot:0,days}],overrides:{[days[1]]:override},specialSession:{sourceHash:'delayed'}};
 const features={days,rows:days.map(()=>Object.fromEntries(universe.map(s=>[s.index,{close:101+s.index}])))};
 const sub=await subsetCache(cache,features,['226490','229200','069500'],join(root,'output'));
 const rows=await loadDay(sub.cache,days[1]);assert.deepEqual([...rows.keys()],[0,1,2]);assert.equal(rows.get(0)[1],62);assert.equal(rows.get(0)[2],102);assert.equal(sub.features.rows[0][0].close,103);
 const again=await subsetCache(cache,features,['226490','229200','069500'],join(root,'output'));assert.equal(again.cache.subsetHash,sub.cache.subsetHash);
});
