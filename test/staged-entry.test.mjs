import{test}from'node:test';import assert from'node:assert/strict';
import{enableStagedEntry,heldStageCandidates,reviewStageCandidates}from'../server/staged-entry.mjs';import{upgradePaper,executePaper,paperTotal}from'../server/paper-model.mjs';import{initialState}from'../server/engine.mjs';import{initialUsState}from'../server/us-engine.mjs';import{enableAdaptiveIndicators,adaptiveBuyPlan}from'../server/adaptive-strategy.mjs';
const start=Date.parse('2026-12-07T09:00:00+09:00'),now=start+3600000,end=start+8*3600000,MIN=60000;
function fixture(market){const s=upgradePaper(market==='KR'?initialState():initialUsState(),market,now);s.capitalRisk.enabled=false;enableStagedEntry(s,now);const symbol=market==='KR'?'005930':'MSFT',base=market==='KR'?10000:100,rate=market==='KR'?1:1400;
 const candidate={symbol,type:'주식',name:'test',score:100,momentum:1,reason:'test',validPrice:()=>true};
 const context=(time=now,price=base,volume=100000)=>({market,now:time,regularStart:start,regularEnd:end,quotes:new Map([[symbol,{price,time}]]),books:new Map([[symbol,{currency:market==='KR'?'KRW':'USD',timestamp:new Date(time).toISOString(),asks:[{price:price*1.0001,volume}],bids:[{price:price*.9999,volume}]}]]),fx:{rate,from:time-1000,until:time+60000},reasonFor:()=>null,candidates:[]});
 function indicators(time,price=base*1.008){if(!s.adaptiveStrategy)enableAdaptiveIndicators(s,market,time);s.adaptiveStrategy.at=time;s.adaptiveStrategy.start=start;s.adaptiveStrategy.regime='UP';s.adaptiveStrategy.assets[symbol]={at:time,indicators:{status:'ready',asOf:time,barTime:time-MIN,bars:61,close:price,previousClose:base*1.006,rsi14:60,previousRsi14:55,ema9:base*1.005,ema21:base*1.002,emaSlopePct:.1,macd:{histogram:base*.002,previousHistogram:base*.001},bollinger:{upper:base*1.03,lower:base*.99,previousLower:base*.99,percentB:.6,widthPct:4},atr14:base*.005,atrPct:.5,adx14:30,plusDI:30,minusDI:10,stochastic:{k:60,previousK:50,d:55},vwap:base*1.003,rvol:1.2,obvPressure:.5}};}
 function review(time,price=base*1.008){indicators(time,price);const ctx=context(time,price),cs=heldStageCandidates(s,ctx.quotes,{now:time,start,end,market});for(const c of cs)c.indicatorEntry=adaptiveBuyPlan(s,c,time);return reviewStageCandidates(s,cs,{now:time,market,quotes:ctx.quotes,fx:rate});}
 return{s,symbol,base,rate,candidate,context,indicators,review};}
// A genuinely partially filled initial order expires, leaving cash for a later add.
function seed(f){executePaper(f.s,{...f.context(now,f.base,10),candidates:[f.candidate]});f.s.paperOrders[0].expiresAt=now+1000;executePaper(f.s,{...f.context(now+2000,f.base,0),monitor:true});assert.equal(f.s.paperOrders[0].status,'EXPIRED');}
for(const market of ['KR','US'])test(market+' initial entry can exceed30% but never exceeds its fixed available cash including fees and FX',()=>{
 const f=fixture(market),cap=10000000;const fills=executePaper(f.s,{...f.context(),candidates:[f.candidate]});assert.equal(fills.length,1);const o=f.s.paperOrders[0];assert.equal(o.stagedEntry.capKrw,cap);assert.ok(o.stagedEntry.spentKrw<=cap);assert.ok(f.s.positions[0].costKrw>3000000);assert.ok(f.s.positions[0].costKrw<=cap);assert.equal(f.s.positions[0].stagedEntry.stage,1);assert.ok(f.s.cash>=0);assert.ok(fills[0].stagedEntry);
 const p=fixture(market);executePaper(p.s,{...p.context(now,p.base,10),candidates:[p.candidate]});const order=p.s.paperOrders[0];
 for(let i=1;i<6;i++)executePaper(p.s,{...p.context(now+i*5000,p.base,100000),monitor:true});assert.ok(order.stagedEntry.spentKrw<=cap);assert.ok(p.s.positions[0].costKrw<=cap);
});
for(const market of ['KR','US'])test(market+' additions require two distinct profitable trend reviews and ten minutes, then execute a bounded stage without lowering protection',()=>{
 const f=fixture(market);seed(f);const initial=f.s.positions[0].quantity;
 assert.equal(f.review(now+5*MIN).length,0);assert.equal(f.review(now+5*MIN).length,0,'same scan cannot confirm twice');
 const time=now+10*MIN,candidates=f.review(time);assert.equal(candidates.length,1);assert.equal(candidates[0].stagedEntry.stage,2);
 const cap=Math.floor((f.s.cash+Math.floor(f.base*1.008*f.rate*initial))*.3),rows=executePaper(f.s,{...f.context(time,f.base*1.008,10),candidates});const o=f.s.paperOrders.find(o=>o.stagedEntry?.phase==='ADD');
 assert.ok(o);assert.equal(rows[0].side,'BUY');assert.ok(f.s.positions[0].quantity>initial);assert.equal(o.stagedEntry.capKrw,cap);assert.equal(f.s.positions[0].stagedEntry.stage,2);assert.equal(o.status,'PARTIAL_FILLED');
 const stop=f.s.positions[0].adaptive.stopPrice;f.indicators(time+5000);executePaper(f.s,{...f.context(time+5000,f.base*1.008,100000),monitor:true});assert.equal(o.status,'FILLED');assert.ok(f.s.positions[0].adaptive.stopPrice>=stop);assert.ok(o.stagedEntry.spentKrw<=o.stagedEntry.capKrw);assert.ok(f.s.cash>=0);
 assert.equal(f.review(time+6*MIN).length,0,'next stage waits from the last partial fill');
});
test('falling price, weak volume and stale bars never approve averaging down; a sale cancels a pending addition',()=>{
 const f=fixture('US');seed(f);assert.equal(f.review(now+5*MIN,f.base*.99).length,0);assert.equal(f.review(now+10*MIN,f.base*.99).length,0);
 const g=fixture('KR');seed(g);g.review(now+5*MIN);const time=now+10*MIN,c=g.review(time);executePaper(g.s,{...g.context(time,g.base*1.008,10),candidates:c});const o=g.s.paperOrders.find(o=>o.stagedEntry?.phase==='ADD');assert.ok(o);
 g.indicators(time+5000,g.base*1.04);const rows=executePaper(g.s,{...g.context(time+5000,g.base*1.04,100000),monitor:true});assert.ok(rows.some(t=>t.side==='SELL'));assert.ok(rows.every(t=>t.side!=='BUY'));assert.equal(o.status,'CANCELED');
});
test('migration preserves existing positions and fills, cancels only buy remainders, and is idempotent',()=>{
 const f=fixture('KR');executePaper(f.s,{...f.context(),candidates:[f.candidate]});delete f.s.stagedEntryPolicy;delete f.s.positions[0].stagedEntry;
 const buy={id:'legacy-buy',side:'BUY',status:'PARTIAL_FILLED',filledQuantity:3},sell={id:'legacy-sell',side:'SELL',status:'PENDING'};f.s.paperOrders.push(buy,sell);
 const before=structuredClone({cash:f.s.cash,costs:f.s.costs,trades:f.s.trades,quantity:f.s.positions[0].quantity,cost:f.s.positions[0].costKrw});enableStagedEntry(f.s,now+MIN);assert.equal(buy.status,'CANCELED');assert.equal(sell.status,'PENDING');assert.equal(f.s.positions[0].stagedEntry.lastFillPrice,f.s.trades.at(-1).price);assert.deepEqual({cash:f.s.cash,costs:f.s.costs,trades:f.s.trades,quantity:f.s.positions[0].quantity,cost:f.s.positions[0].costKrw},before);assert.equal(enableStagedEntry(f.s,now+2*MIN),false);
});
test('weak volume and stale reviews reject adds; unrestricted first entries still cannot overreserve cash',()=>{
 const f=fixture('KR');seed(f);f.review(now+5*MIN);const time=now+10*MIN,ctx=f.context(time,f.base*1.008);f.indicators(time);
 const inputs=heldStageCandidates(f.s,ctx.quotes,{now:time,start,end,market:'KR'});inputs[0].indicatorEntry=adaptiveBuyPlan(f.s,inputs[0],time);inputs[0].indicatorEntry.indicators.rvol=.1;assert.equal(reviewStageCandidates(f.s,inputs,{now:time,market:'KR',quotes:ctx.quotes}).length,0);
 inputs[0].indicatorEntry.indicators.rvol=1.2;inputs[0].indicatorEntry.indicators.barTime=time-3*MIN;assert.equal(reviewStageCandidates(f.s,inputs,{now:time,market:'KR',quotes:ctx.quotes}).length,0);
 const g=fixture('KR'),many=g.context(),stocks=['005930','000660','035420','005380'];for(const symbol of stocks){many.quotes.set(symbol,{price:g.base,time:now});many.books.set(symbol,structuredClone(many.books.get(g.symbol)));}
 executePaper(g.s,{...many,candidates:stocks.map(symbol=>({...g.candidate,symbol}))});assert.ok(g.s.positions[0].costKrw>3000000);assert.ok(g.s.positions.reduce((sum,p)=>sum+p.costKrw,0)<=1e7);assert.ok(g.s.cash>=0);
});
test('US FX changes during a partial initial order cannot exceed its fixed won stage budget',()=>{
 const f=fixture('US');executePaper(f.s,{...f.context(now,f.base,10),candidates:[f.candidate]});const o=f.s.paperOrders[0];assert.equal(o.status,'PARTIAL_FILLED');
 const time=now+5000,ctx=f.context(time,f.base,100000);ctx.fx.rate=2000;executePaper(f.s,{...ctx,monitor:true});
 assert.equal(o.stagedEntry.capKrw,1e7);assert.ok(o.stagedEntry.spentKrw<=1e7);assert.ok(f.s.positions[0].costKrw<=1e7);assert.ok(f.s.positions[0].costKrw>3e6);assert.ok(f.s.cash>=0);
});

test('allocation migration accepts null unapproved stage entries and preserves rejected status',()=>{const f=fixture('KR');f.s.stagedEntryPolicy.version='staged-entry-30-v1';f.s.regimeAllocation={stageApprovals:{'069500':null,'148070':{version:'staged-entry-30-v1',phase:'ADD',approvedAt:now}}};assert.equal(enableStagedEntry(f.s,now+1),true);assert.equal(f.s.regimeAllocation.stageApprovals['069500'],null);assert.equal(f.s.regimeAllocation.stageApprovals['148070'].approvedAt,now);});

test('old30% migration preserves partial addition budget and its evidence, plus all actual account balances',()=>{const f=fixture('KR');seed(f);f.review(now+5*MIN);const time=now+10*MIN,c=f.review(time);executePaper(f.s,{...f.context(time,f.base*1.008,10),candidates:c});const add=f.s.paperOrders.find(o=>o.stagedEntry?.phase==='ADD');assert.ok(add);f.s.stagedEntryPolicy.version='staged-entry-30-v1';f.s.stagedEntryPolicy.initialPct=30;add.stagedEntry.version='staged-entry-30-v1';const before=structuredClone({cash:f.s.cash,costs:f.s.costs,trades:f.s.trades,spent:add.stagedEntry.spentKrw,cap:add.stagedEntry.capKrw,evidence:add.stagedEntry.evidence,status:add.status});enableStagedEntry(f.s,time+1);assert.equal(f.s.stagedEntryPolicy.initialPct,null);assert.equal(f.s.stagedEntryPolicy.additionPct,30);assert.deepEqual({cash:f.s.cash,costs:f.s.costs,trades:f.s.trades,spent:add.stagedEntry.spentKrw,cap:add.stagedEntry.capKrw,evidence:add.stagedEntry.evidence,status:add.status},before);assert.equal(enableStagedEntry(f.s,time+2),false);});
