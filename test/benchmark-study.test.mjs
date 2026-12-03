import test from 'node:test';
import assert from 'node:assert/strict';
import {metrics,marketSignal,stockRanks,selectCandidate,StudyAccount,weekKey,LONG,chooseWeights} from '../research/benchmark-study.mjs';

function fixture(){return {days:Array.from({length:60},(_,i)=>new Date(Date.UTC(2026,4,1+i)).toISOString().slice(0,10)),rows:Array.from({length:60},(_,i)=>({0:{close:10000+i*100,amount:1e10},1:{close:20000+i*50,amount:2e10},2:{close:1000+i*100,amount:100}}))};}
test('trend and stock rankings use only past complete days and enforce warmup/liquidity',()=>{
  const f=fixture(),stocks=[{symbol:LONG,index:0,type:'ETF'},{symbol:'A',index:1,type:'STOCK'},{symbol:'B',index:2,type:'STOCK'}];
  assert.equal(metrics(f,0,20),null);assert.equal(marketSignal(f,0,25),'UP');assert.equal(marketSignal(f,0,25,50),'WARMUP');
  const before=metrics(f,0,30);for(let i=30;i<60;i++)f.rows[i][0].close=1;
  assert.deepEqual(metrics(f,0,30),before);
  assert.deepEqual(stockRanks(f,stocks,30,'momentum').map(s=>s.symbol),['A']);
  assert.deepEqual(stockRanks(f,stocks,30,'momentum',new Set(['A'])),[]);
});
test('selection excludes controls and failed train/validation; November cannot select the winner',()=>{
  const make=(id,train,val,family='stocks')=>({t:{scenario:{id},status:'approximate',excessEtfPp:train,excessIndexPp:train},v:{scenario:{id},status:'approximate',strategy:{id,family},excessEtfPp:val,excessIndexPp:val,maxDrawdownPct:10,turnoverMultiple:2}});
  const xs=[make('cash',20,99,'control'),make('test-winner-but-train-loser',-1,30),make('A',2,3),make('B',1,7),make('validation-loser',10,-1)];
  assert.equal(selectCandidate(xs.map(x=>x.t),xs.map(x=>x.v)).scenario.id,'B');
  assert.equal(selectCandidate([xs[1].t],[xs[1].v]),null);
});
test('market execution waits until the following bar and applies the ETF impact floor and volume cap',()=>{
  const stocks=[{index:0,symbol:LONG,type:'ETF',name:'test'}],a=new StudyAccount(stocks,{id:'test',family:'index',label:'test'});a.beginDay('2026-05-04');a.dayIndex=0;
  const now=a.start+31*60000;a.quotes.set(LONG,{price:1000,time:now});a.rebalance(new Map([[LONG,1]]),now);
  const b=new Map([[0,{open:1000,high:1001,low:999,close:1000,volume:1000}]]);
  a.executeBars(b,30);assert.equal(a.fillCount,0);a.executeBars(b,31);assert.equal(a.state.positions[0].quantity,100);assert.equal(a.state.positions[0].entryPrice,1005);assert.ok(a.state.cash>=0);
});
test('retained holdings are never averaged down and terminal estimated costs are not invented fills',()=>{
  const stocks=[{index:0,symbol:LONG,type:'ETF',name:'test'}],a=new StudyAccount(stocks,{id:'test',family:'index',label:'test'});a.beginDay('2026-05-04');a.dayIndex=0;
  const now=a.start+31*60000;a.quotes.set(LONG,{price:1000,time:now});a.rebalance(new Map([[LONG,.1]]),now);
  a.executeBars(new Map([[0,{open:1000,high:1001,low:999,close:1000,volume:100000}]]),31);
  a.quotes.set(LONG,{price:900,time:now+60000});const qty=a.state.positions[0].quantity,fillCount=a.fillCount;
  a.rebalance(new Map([[LONG,.2]]),now+60000);assert.equal(a.orders.length,0);assert.equal(a.state.positions[0].quantity,qty);
  const r=a.summary();assert.ok(r.netReturnPct<r.returnPct);assert.ok(r.estimatedTerminalCosts>0);assert.equal(a.fillCount,fillCount);
});
test('weekly cadence uses first observed day of a calendar week, including holiday-short weeks',()=>{
  assert.equal(weekKey('2026-05-04'),'2026-05-04');assert.equal(weekKey('2026-05-06'),'2026-05-04');assert.notEqual(weekKey('2026-05-11'),weekKey('2026-05-06'));
});
test('post-hoc timing control keeps the same weekly entry gate and a partial passive control stays partial',()=>{
  const f=fixture(),stocks=[{index:0,symbol:LONG,type:'ETF'}],a=new StudyAccount(stocks,{id:'weekly-control',family:'index',lookback:20,weekly:true});
  a.week=weekKey(f.days[35]);assert.equal(chooseWeights(a,f,stocks,35,0),null);
  a.week='prior-week';assert.equal(chooseWeights(a,f,stocks,35,0).get(LONG),1);
  a.strategy={family:'passive',symbol:LONG,weight:.1};assert.equal(chooseWeights(a,f,stocks,35,0).get(LONG),.1);
});
