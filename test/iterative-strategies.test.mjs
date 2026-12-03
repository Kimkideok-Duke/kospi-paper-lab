import test from 'node:test';
import assert from 'node:assert/strict';
import {initialConfigs,neighbors,makeConfig,signalMetrics,regime,ExperimentAccount,chooseExperiment,windowResult} from '../research/iterative-strategies.mjs';
import {LONG} from '../research/benchmark-study.mjs';
import {elect} from '../research/run-iterative-study.mjs';

const f=()=>({days:Array.from({length:90},(_,i)=>new Date(Date.UTC(2026,4,i+1)).toISOString().slice(0,10)),rows:Array.from({length:90},(_,i)=>({0:{close:1000+i*10,amount:1e10},1:{close:100+i,amount:1e10}}))});
test('short signals need only their actual past window and confirmation never reads the decision day',()=>{
  const features=f();assert.equal(signalMetrics(features,0,5,5,5),null);assert.ok(signalMetrics(features,0,6,5,5));
  const cfg=makeConfig({kind:'index',marketDays:5,marketMomentum:5,confirm:3});assert.equal(regime(features,0,8,cfg),'UP');
  const result=regime(features,0,40,cfg);for(let i=40;i<90;i++)features.rows[i][0].close=1;
  assert.equal(regime(features,0,40,cfg),result);
});
test('candidate generation is deterministic and neighboring trials change effective configurations',()=>{
  const a=initialConfigs(),b=initialConfigs();assert.deepEqual(a,b);assert.equal(new Set(a.map(c=>c.id)).size,a.length);assert.ok(a.length>40&&a.length<60);
  const c=makeConfig({kind:'index',marketDays:10,marketMomentum:5});assert.equal(makeConfig({...c,cycle:'monthly',n:20}).id,c.id);
  assert.ok(neighbors([c],2).some(n=>n.stop===5));assert.ok(a.every(c=>c.n<=20&&c.gross<=1&&c.stop<=7));
});
test('strategy election rejects a schedule trained on its own trading date',()=>{
  const stocks=[{index:0,symbol:LONG,type:'ETF'}],a=new ExperimentAccount(stocks,{id:'walker',family:'search',schedule:[{start:'2026-09-01',trainedThrough:'2026-09-01',strategy:makeConfig({})}]});
  assert.throws(()=>a.beforeSession(0,'2026-09-01'),/Future information/);
});
test('tax proxy is charged only on taxable ETF profits and remains consistent with cycle/account P&L',()=>{
  const stocks=[{index:0,symbol:'411060',type:'ETF',name:'gold'}],a=new ExperimentAccount(stocks,makeConfig({kind:'rotation'}));a.beginDay('2026-05-04');a.dayIndex=0;
  const buy=a.order('BUY',stocks[0],a.start,{quantity:10,style:'MARKET',limit:1000});a.fill(buy,{price:1000,quantity:10},a.start+60000);
  const sell=a.order('SELL',a.state.positions[0],a.start+60000,{quantity:10,style:'MARKET',reason:'test'});a.fill(sell,{price:1100,quantity:10},a.start+120000);
  assert.equal(a.modeledWithholding,154);assert.equal(a.state.cash-a.initial,a.realized);assert.equal(a.cycles[0].pnl,a.realized);
});
test('protection line cannot loosen on a later parameter change and retained positions are not increased',()=>{
  const stocks=[{index:0,symbol:LONG,type:'ETF'}],a=new ExperimentAccount(stocks,makeConfig({kind:'index',stop:5}));a.beginDay('2026-05-04');a.dayIndex=0;
  const buy=a.order('BUY',stocks[0],a.start,{quantity:10,style:'MARKET',limit:1000});a.fill(buy,{price:1000,quantity:10},a.start+60000);
  a.quotes.set(LONG,{price:1000,time:a.start+60000});a.protect(a.start+60000);assert.equal(a.state.positions[0].searchStop,950);
  a.strategy=makeConfig({kind:'index',stop:7});a.protect(a.start+60000);assert.equal(a.state.positions[0].searchStop,950);
});
test('period scores use only the specified dates',()=>{
  const r={initial:100,daily:[{date:'2026-08-31',netEquity:110,fills:2,exposurePct:50},{date:'2026-09-01',netEquity:121,fills:4,exposurePct:60},{date:'2026-10-01',netEquity:1,fills:6,exposurePct:100}]};
  const x=windowResult(r,'2026-09-01','2026-09-30');assert.ok(Math.abs(x.returnPct-10)<1e-8);assert.equal(x.fillCount,2);assert.equal(x.days,1);
});
test('reversal exits its maximum holding period without immediately re-adding the same holding',()=>{
  const features=f();for(let d=20;d<30;d++)features.rows[d][0].close=1500-(d-20)*20;
  const stocks=[{index:0,symbol:LONG,type:'ETF'}],cfg=makeConfig({kind:'reversal',n:1,rsiDays:2,entryRsi:25,maxHold:3}),a=new ExperimentAccount(stocks,cfg);
  a.beginDay('2026-05-31');a.dayIndex=30;const now=a.start+31*60000;a.quotes.set(LONG,{price:1300,time:now});
  assert.equal(chooseExperiment(a,features,stocks,30,now).get(LONG),1);
  a.state.positions=[{symbol:LONG,index:0,quantity:1,entryPrice:1400,openedDay:27}];
  assert.equal(chooseExperiment(a,features,stocks,30,now).has(LONG),false);
});
test('concentration guard uses only winning cycles already closed before the election cutoff',()=>{
  const closed=Date.parse('2026-08-20T12:00:00+09:00'),future=Date.parse('2026-10-20T12:00:00+09:00');
  const row=(id,ret,profits,family='search')=>({scenario:{id},strategy:{id,family},wrapper:{},status:'approximate',initial:1e7,daily:[{date:'2026-08-31',netEquity:1e7*(1+ret/100),fills:10,exposurePct:50}],cycles:profits.map(pnl=>({closed,pnl}))});
  const a=row('fragile',10,[1100000,-100000,-100000]),b=row('spread',6,[100000,100000,100000]),base=row('kospi-hold',0,[],'passive');
  b.cycles.push({closed:future,pnl:999999999});
  assert.equal(elect([a,b,base],0,'2026-08-31',{concentrationGuard:true}).winner.id,'spread');
  assert.equal(elect([a,b,base],0,'2026-08-31').winner.id,'fragile');
  b.daily[0].observedMdd=12;assert.equal(elect([a,b,base],0,'2026-08-31',{concentrationGuard:true,maxDrawdown:10}).winner,null);
  b.daily[0].observedMdd=1;b.daily[0].largestKnownWinner=1000000;
  assert.equal(elect([a,b,base],0,'2026-08-31',{concentrationGuard:true}).winner,null);
});
test('guarded reversal honors the market trend and reduced gross exposure',()=>{
  const features=f(),stocks=[{index:0,symbol:LONG,type:'ETF'}],cfg=makeConfig({kind:'reversal',rsiDays:5,entryRsi:25,marketDays:20,filterPriceOnly:true,band:0,gross:.5,n:1}),a=new ExperimentAccount(stocks,cfg);
  for(let d=20;d<30;d++)features.rows[d][0].close=1600-(d-20)*20;
  a.beginDay('2026-05-31');const now=a.start+31*60000;a.quotes.set(LONG,{price:1400,time:now});
  assert.equal(chooseExperiment(a,features,stocks,30,now).get(LONG),.5);
  const down=f();for(let d=10;d<30;d++)down.rows[d][0].close=1000-(d-10)*20;
  assert.equal(chooseExperiment(a,down,stocks,30,now).size,0);
});
test('switching to cash preserves the previous position protection before the scheduled rebalance',()=>{
  const stocks=[{index:0,symbol:LONG,type:'ETF'}],a=new ExperimentAccount(stocks,{id:'schedule',family:'search',schedule:[]});a.beginDay('2026-05-04');a.dayIndex=0;
  const buy=a.order('BUY',stocks[0],a.start,{quantity:1,style:'MARKET',limit:1000});a.fill(buy,{price:1000,quantity:1},a.start+60000);
  a.state.positions[0].searchStop=950;a.strategy={id:'cash',family:'control'};a.quotes.set(LONG,{price:940,time:a.start+120000});a.orders=[];
  a.protect(a.start+120000);assert.equal(a.orders[0].side,'SELL');assert.equal(a.state.positions[0].searchStop,950);
});
