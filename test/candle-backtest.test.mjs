import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { candleFill, settlement, CandleAccount, runCandleBacktest, SCENARIOS } from '../research/candle-backtest.mjs';
import { regularBar, uniqueBar, loadDay } from '../research/candle-cache.mjs';
import { enableAdaptive, observeMarket } from '../server/adaptive-strategy.mjs';
import { sessionStart, specialSession } from '../research/candle-session.mjs';
import { runParallel } from '../research/candle-replay-worker.mjs';

const raw=(changes={})=>({timestamp:'2026-05-04T09:00:00+09:00',currency:'KRW',openPrice:'1000.25',highPrice:'1010.5',lowPrice:'990.75',closePrice:'1005.25',volume:'23',...changes});
test('raw normalization preserves decimal prices, rejects invalid bars and duplicate revisions',()=>{
  const b=regularBar(raw(),'2026-05-01','2026-11-26');assert.equal(b.minute,0);assert.equal(b.open,1000.25);
  assert.throws(()=>regularBar(raw({highPrice:'900'}),'2026-05-01','2026-11-26'),/Invalid/);
  assert.equal(regularBar(raw({timestamp:'2026-05-04T08:59:00+09:00'}),'2026-05-01','2026-11-26'),null);
  const m=new Map();assert.equal(uniqueBar(m,b),false);assert.equal(uniqueBar(m,{...b}),true);assert.throws(()=>uniqueBar(m,{...b,close:1000}),/Conflicting/);
});
test('orders cannot fill from their signal bar, mere limit touches or zero-volume bars',()=>{
  const o={created:60000,expires:180000,remaining:100,side:'BUY',style:'LIMIT',limit:100};
  const b={open:101,high:102,low:99,close:101,volume:1000};
  assert.equal(candleFill(o,b,0,5,100),null);
  assert.equal(candleFill(o,{...b,low:100},60000,0,100),null);
  assert.equal(candleFill(o,{...b,volume:0},60000,5,100),null);
  assert.equal(candleFill(o,b,180000,5,100),null);
  assert.deepEqual(candleFill(o,b,60000,5,17),{price:100,quantity:17});
});
test('protective exit realizes an adverse next-open gap instead of guaranteeing its stop price',()=>{
  const o={created:60000,expires:180000,remaining:100,side:'SELL',style:'MARKET',limit:93};
  assert.deepEqual(candleFill(o,{open:85,high:88,low:80,close:82,volume:1000},60000,10,100),{price:84.915,quantity:100});
});
test('cost accounting includes per-fill rounding, stock tax and ETF exemption',()=>{
  assert.deepEqual(settlement(3435,1,'SELL','STOCK'),{gross:3435,commission:1,tax:6,cash:3428});
  assert.equal(settlement(3435,1,'SELL','ETF').cash,3434);
  assert.equal(settlement(1000.25,3,'BUY','STOCK').cash,3002);
});
test('volume capacity is shared across orders and cash remains nonnegative after partial fills',()=>{
  const stocks=[{symbol:'A',index:0,type:'STOCK'}],a=new CandleAccount(stocks,SCENARIOS[1],{initial:1000});a.beginDay('2026-05-04');
  a.order('BUY',stocks[0],a.start,{quantity:20,limit:100,reason:'test'});
  a.order('BUY',stocks[0],a.start,{quantity:20,limit:100,reason:'test'});
  a.executeBars(new Map([[0,{open:101,high:102,low:98,close:100,volume:50}]]),0);
  assert.equal(a.state.positions[0].quantity,5);assert.equal(a.fillCount,1);assert.ok(a.state.cash>=0);
  a.executeBars(new Map([[0,{open:101,high:102,low:98,close:100,volume:1000}]]),1);
  assert.equal(a.state.positions[0].quantity,9);assert.ok(a.state.cash>=0);
});
test('partial sales count a position as one cycle with acquisition and disposal costs',()=>{
  const stocks=[{symbol:'A',index:0,type:'STOCK'}],a=new CandleAccount(stocks,SCENARIOS[1],{initial:20000});a.beginDay('2026-05-04');
  const buy=a.order('BUY',stocks[0],a.start,{quantity:10,limit:1000});a.fill(buy,{price:1000,quantity:10},a.start+MIN);
  const sell=a.order('SELL',a.state.positions[0],a.start+MIN,{quantity:10,style:'MARKET',reason:'손절'});
  a.fill(sell,{price:900,quantity:4},a.start+2*MIN);assert.equal(a.cycles.length,0);
  a.fill(sell,{price:900,quantity:6},a.start+3*MIN);assert.equal(a.cycles.length,1);
  const expected=settlement(900,4,'SELL','STOCK').cash+settlement(900,6,'SELL','STOCK').cash-settlement(1000,10,'BUY','STOCK').cash;
  assert.equal(a.cycles[0].pnl,expected);assert.equal(a.realized,expected);assert.equal(a.state.cash,20000+expected);
});
const MIN=60000;
async function fixture(changeFuture=false){
  const dir=await mkdtemp(join(tmpdir(),'marketlab-candle-test-')),rows=[];
  const stocks=[...Array.from({length:8},(_,index)=>({index,symbol:'S'+index,name:'Stock'+index,type:'STOCK'})),{index:8,symbol:'069500',name:'KODEX200',type:'ETF'}];
  for(const s of stocks)for(let m=0;m<100;m++){
    const p=(10000+s.index*100)*(1+m*.0005)*(changeFuture&&m>=60?.8:1);
    rows.push(s.index,m,p,p*1.004,p*.995,p,100000);
  }
  await writeFile(join(dir,'2026-05-04.0.bin'),Buffer.from(new Float64Array(rows).buffer));
  return {dir,cache:{stocks,days:['2026-05-04'],parts:[{slot:0,days:['2026-05-04']}],dataDirectory:dir}};
}
test('future price changes cannot alter orders or fills before those bars become available',async()=>{
  const a=await fixture(),b=await fixture(true),until=Date.parse('2026-05-04T10:00:00+09:00');
  try{
    const first=await runCandleBacktest(a.cache,{scenarios:[SCENARIOS[0]],keepTrace:true}),second=await runCandleBacktest(b.cache,{scenarios:[SCENARIOS[0]],keepTrace:true});
    const before=r=>r[0].trace.filter(t=>(t.time??t.created)<until);
    assert.ok(before(first).some(t=>t.event==='FILL'),'fixture must actually trade');
    assert.deepEqual(before(first),before(second));
    assert.equal(first[0].promote,false);assert.ok(first[0].ordersPlaced>0);
    const data=await loadDay(a.cache,'2026-05-04');assert.equal(data.size,9);
  }finally{await rm(a.dir,{recursive:true,force:true});await rm(b.dir,{recursive:true,force:true});}
});
test('overnight loss pauses entries and missing quotes never become synthetic candles',()=>{
  const stocks=[{symbol:'A',index:0,type:'STOCK'}],a=new CandleAccount(stocks,SCENARIOS[1]);
  a.state.positions=[{symbol:'A',index:0,type:'STOCK',quantity:1000,entryPrice:10000,lastPrice:10000,lastTime:0,cost:1e7}];a.state.cash=0;
  a.beginDay('2026-05-04');a.markBars(new Map([[0,{open:9800,high:9800,low:9800,close:9800,volume:1000}]]),0);
  assert.equal(a.paused,true);const count=a.recent.get('A').length;
  a.markBars(new Map(),1);assert.equal(a.recent.get('A').length,count);assert.equal(a.quotes.get('A').time,a.start+MIN);
});
test('market sampling retains held-symbol priority, fresh-only selection and its 1500-symbol cap',()=>{
  const s={positions:[{symbol:'H'}],trades:[]};enableAdaptive(s,0);
  const now=1e9,quotes=new Map([['H',{price:42,time:now}],['STALE',{price:1,time:now-100000}],...Array.from({length:1800},(_,i)=>['S'+i,{price:10,time:now}])]);
  observeMarket(s,{market:'KR',date:'2026-05-04',start:now-1000,now,quotes});
  const prices=s.adaptiveStrategy.samples[0].prices;assert.equal(Object.keys(prices).length,1500);assert.equal(prices.H,42);assert.equal(prices.STALE,undefined);assert.equal(prices.S1498,10);assert.equal(prices.S1499,undefined);
});
test('delayed session reads all regular bars through 16:30 without preopen/after-hours leakage',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'marketlab-session-test-'));
  try{
    await mkdir(join(dir,'A'));const day='2026-11-19',start=sessionStart(day),all=[];
    assert.equal(new Date(start).toISOString(),'2026-11-19T01:00:00.000Z');
    for(let m=-60;m<=450;m++)all.push(raw({timestamp:new Date(start+m*MIN).toISOString()}));all.reverse();
    for(let i=0;i<all.length;i+=50)await writeFile(join(dir,'A',String(i/50).padStart(5,'0')+'.json.gz'),gzipSync(JSON.stringify({symbol:'A',candles:all.slice(i,i+50)})));
    await writeFile(join(dir,day+'.0.bin'),Buffer.from(new Float64Array([0,60,1000,1010,990,1000,10]).buffer));
    const cache={cache:dir,signature:'fixture',days:[day],stocks:[{index:0,symbol:'A'}],parts:[{slot:0,days:[day]}],dataDirectory:dir,quality:{regularBars:1}};
    const fixed=await specialSession(cache,dir),loaded=(await loadDay(fixed,day)).get(0);
    assert.equal(loaded.length/7,391);assert.equal(loaded[1],0);assert.equal(loaded[loaded.length-6],390);assert.equal(fixed.quality.regularBars,391);
  }finally{await rm(dir,{recursive:true,force:true});}
});
test('raw overnight discontinuity quarantines a held asset and prevents calling its return valid',()=>{
  const a=new CandleAccount([{index:0,symbol:'A',type:'STOCK'}],SCENARIOS[1]);
  a.state.positions=[{index:0,symbol:'A',quantity:1,type:'STOCK',entryPrice:10000,cost:10000,lastPrice:10000}];a.previousClose.set('A',10000);a.beginDay('2026-05-06');
  a.markBars(new Map([[0,{open:5000,high:5100,low:4900,close:5000,volume:1000}]]),0);a.manage(a.start+MIN);
  assert.equal(a.quarantine.has('A'),true);assert.equal(a.summary().status,'valuation-ambiguous');assert.equal(a.orders.length,0);
});
test('independent scenario workers reproduce the same serial calculation in declared order',async()=>{
  const f=await fixture();
  try{
    const serial=await runCandleBacktest(f.cache,{scenarios:SCENARIOS.slice(0,2)}),parallel=await runParallel(f.cache,{scenarios:SCENARIOS.slice(0,2)});
    assert.deepEqual(parallel,serial);
  }finally{await rm(f.dir,{recursive:true,force:true});}
});
test('zero-volume provider bars preserve indicator rows but cannot refresh a last-trade quote',()=>{
  const a=new CandleAccount([{index:0,symbol:'A',type:'STOCK'}],SCENARIOS[1]);a.beginDay('2026-05-04');
  const b={open:1000,high:1000,low:1000,close:1000,volume:0};
  a.markBars(new Map([[0,b]]),0);assert.equal(a.quotes.get('A').time,0);
  a.markBars(new Map([[0,{...b,volume:100}]]),1);const last=a.start+2*MIN;assert.equal(a.quotes.get('A').time,last);
  a.markBars(new Map([[0,b]]),2);a.markBars(new Map([[0,b]]),3);
  assert.equal(a.quotes.get('A').time,last);assert.equal(a.recent.get('A').length,4);
  assert.equal(a.scan(a.start+4*MIN).has('A'),false);
});
