import test from 'node:test';
import assert from 'node:assert/strict';
import {PolicyAccount,daySignal,simulatePolicyStudy,executionPrice} from '../research/current-policy-study.mjs';
const stocks=[{symbol:'069500',index:0,type:'ETF',name:'KODEX200'},{symbol:'114800',index:1,type:'ETF',name:'인버스'}];
test('daily entry metrics use six previous completed sessions and reject gaps',()=>{
 const rows=[110,108,106,104,102,100].map(close=>({open:close,close,high:close+1,low:close-1}));
 assert.equal(daySignal(rows.slice(1)),null);const m=daySignal(rows);assert.equal(m.rsi,0);assert.equal(m.ma5,104);assert.equal(m.atr,3);assert.equal(m.ma20,null);assert.equal(m.discontinuous,false);
 assert.equal(daySignal([...rows.slice(0,5),{open:1,close:1,high:1,low:1}]).discontinuous,true);
});
test('orders cannot use their signal bar or consume more than a tranche budget with fees',()=>{
 const a=new PolicyAccount(stocks,{id:'test',kind:'reversal'},5);a.beginDay(0,'2025-01-02');a.place(0,'BUY',100000,10000,10,{budget:3000000,signal:{atr:20}});
 const bars=new Map([[0,{open:10000,close:10010,high:20000,low:100,volume:1000000}]]);a.execute(bars,10);assert.equal(a.fills.length,0);a.execute(bars,11);
 assert.ok(a.cash>=7000000);assert.ok(a.positions.get(0).cost<=3000000);assert.ok(Math.abs(a.positions.get(0).reversal.stopPrice-9904.95)<1e-8);assert.ok(a.orders[0].remaining>0);
 const spent=1e7-a.cash;a.execute(bars,12);assert.equal(1e7-a.cash,spent);assert.equal(a.fills.length,1);
});
test('a take-profit limit cannot fill below target and protective exit replaces it',()=>{
 const a=new PolicyAccount(stocks,{id:'test',kind:'reversal'},5);a.beginDay(0,'2025-01-02');a.place(0,'BUY',10,10000,0,{budget:120000,signal:{atr:20}});const bars=new Map([[0,{open:10000,volume:100000}]]);a.execute(bars,1);
 a.place(0,'SELL',10,10000,2,{minPrice:11000,reason:'target'});a.execute(new Map([[0,{open:10900,volume:100000}]]),3);assert.equal(a.positions.get(0).quantity,10);
 const now=Date.parse('2025-01-02T12:00:00+09:00');a.protect(new Map([[0,{price:9000,minute:180,time:now}]]),180,{adaptiveStrategy:{enabled:true,assets:{},regime:'WARMUP'}},now);
 assert.equal(a.orders[0].reason,'stop');assert.equal(a.orders[0].minPrice,null);a.execute(new Map([[0,{open:8900,volume:100000}]]),181);assert.equal(a.positions.size,0);assert.equal(a.cooldown.get(0),5);assert.ok(a.closed[0].realized<0);
});
test('short first-day session exits before the real continuous-market close',()=>{
 const a=new PolicyAccount(stocks,{id:'test',kind:'reversal'},5);a.beginDay(0,'2025-01-02');a.continuousEnd=320;a.liquidationMinute=315;
 a.place(0,'BUY',1,10000,2,{budget:20000,signal:{atr:10}});a.execute(new Map([[0,{open:10000,volume:10000}]]),3);
 const now=Date.parse('2025-01-02T15:15:00+09:00');a.protect(new Map([[0,{price:10000,minute:315,time:now}]]),315,{},now);assert.equal(a.orders[0].reason,'intraday');a.execute(new Map([[0,{open:10000,volume:10000}]]),320);assert.equal(a.positions.size,1);a.execute(new Map([[0,{open:10000,volume:10000}]]),316);assert.equal(a.positions.size,0);
});
test('a profitable trailing exit is not classified as a five-session stop cooldown',()=>{
 const a=new PolicyAccount(stocks,{id:'test',kind:'reversal'},5);a.beginDay(0,'2025-01-02');a.place(0,'BUY',10,10000,0,{budget:110000,signal:{atr:200}});a.execute(new Map([[0,{open:10000,volume:10000}]]),1);const p=a.positions.get(0);p.adaptive={stopPrice:9000,high:12000,trailingStop:11000,observations:[]};const now=Date.parse('2025-01-02T12:00:00+09:00');a.protect(new Map([[0,{price:10900,time:now,minute:120}]]),120,{adaptiveStrategy:{assets:{}}},now);assert.equal(a.orders[0].reason,'exit');a.execute(new Map([[0,{open:10900,volume:10000}]]),121);assert.equal(a.cooldown.size,0);assert.ok(a.closed[0].realized>0);
});
test('ETF passive control starts on first available day and future bars cannot change prior fills',async()=>{
 async function run(last){const date='2025-01-02',a=[];for(let m=1;m<=330;m++)a.push(0,m,m<30?10000:last,m<30?10000:last,m<30?10000:last,m<30?10000:last,1000000);return simulatePolicyStudy({stocks,days:[date]},{load:async()=>new Map([[0,Float64Array.from(a)]]),session:()=>({start:Date.parse(date+'T10:00:00+09:00'),minutes:330}),models:[{id:'index-hold',kind:'passive'}],costs:[5]});}
 const x=(await run(10000))[0],y=(await run(20000))[0];assert.equal(x.fills[0].minute,4);assert.deepEqual(x.fills[0],y.fills[0]);assert.ok(y.returnPct>x.returnPct);assert.equal(executionPrice(10000,'BUY',5,'ETF'),10005);
});
