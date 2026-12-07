import{test}from'node:test';import assert from'node:assert/strict';
import{initialState}from'../server/engine.mjs';import{initialUsState}from'../server/us-engine.mjs';import{upgradePaper,executePaper}from'../server/paper-model.mjs';
const now=Date.parse('2026-12-07T10:00:00+09:00'),start=now-3600000,end=now+3600000;
function fixture(market){const s=upgradePaper(market==='KR'?initialState():initialUsState(),market,now);s.capitalRisk.enabled=false;
 s.positions=[{symbol:'TEST',name:'test',type:'주식',quantity:10,entry:100,entryPrice:100,entryUsd:100,costKrw:1000,nativeCost:1000,price:100,priceUsd:100,valueKrw:1000,quoteTime:now}];
 s.paperOrders=[{id:'target',symbol:'TEST',name:'test',type:'주식',side:'SELL',quantity:10,filledQuantity:0,status:'PENDING',limitPrice:105,reference:100,createdAt:now,expiresAt:end,executionStyle:'RESTING_TAKE_PROFIT',source:'manual',intraday:{version:'policy'},intradayLeverage:{version:'policy'},directional:{version:'policy'},inverse:{version:'policy'},reason:'종목별 목표가 사전 익절 주문',config:{...s.paperModel.config}}];return s;}
const ctx=(market,time,bid)=>({market,now:time,regularStart:start,regularEnd:end,monitor:true,reasonFor:()=>null,
 fx:{rate:1,from:time-1000,until:time+60000},quotes:new Map([['TEST',{price:100,time}]]),books:new Map([['TEST',{currency:market==='KR'?'KRW':'USD',timestamp:new Date(time).toISOString(),asks:[{price:bid+.01,volume:100}],bids:[{price:bid,volume:10}]}]])});
for(const market of ['KR','US'])test(market+' profit target never reprices downward despite strategy/manual tags; partial fills require bids at target and use normal participation',()=>{
 const s=fixture(market),o=s.paperOrders[0],cash=s.cash;assert.deepEqual(executePaper(s,ctx(market,now+5000,99)),[]);assert.equal(o.limitPrice,105);assert.equal(o.reprices,undefined);assert.equal(s.cash,cash);
 const fills=executePaper(s,ctx(market,now+10000,105));assert.equal(fills[0].quantity,1);assert.equal(o.status,'PARTIAL_FILLED');assert.equal(o.limitPrice,105);
 assert.deepEqual(executePaper(s,ctx(market,now+15000,99)),[]);assert.equal(o.filledQuantity,1);assert.equal(o.limitPrice,105);
});
test('migration repairs only active target remainder once, retaining historical fills, quantities, cost and marketable protective orders',()=>{
 const s=fixture('KR');delete s.takeProfitIntegrity;const o=s.paperOrders[0];o.limitPrice=98;o.initialLimitPrice=105;o.status='PARTIAL_FILLED';o.filledQuantity=3;
 const completed={...structuredClone(o),id:'finished',status:'FILLED',filledQuantity:10},protective={...structuredClone(o),id:'stop',executionStyle:'MARKETABLE_LIMIT',source:'manual'};s.paperOrders.push(completed,protective);s.trades=[{id:'past',side:'SELL',price:98,quantity:3,realized:-10}];
 const before=structuredClone({cash:s.cash,positions:s.positions,trades:s.trades,costs:s.costs,completed,protective});upgradePaper(s,'KR',now+5000);
 assert.equal(o.limitPrice,105);assert.equal(o.filledQuantity,3);assert.equal(o.repairPreviousLimitPrice,98);assert.equal(s.takeProfitIntegrity.repaired.length,1);
 assert.deepEqual({cash:s.cash,positions:s.positions,trades:s.trades,costs:s.costs,completed,protective},before);
 const versions=s.versions.length;upgradePaper(s,'KR',now+10000);assert.equal(s.versions.length,versions);assert.equal(s.takeProfitIntegrity.repaired.length,1);
});
