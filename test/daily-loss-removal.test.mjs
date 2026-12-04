import{test}from'node:test';
import assert from'node:assert/strict';
import{upgradePaper,DAILY_LOSS_POLICY}from'../server/paper-model.mjs';
import{initialState}from'../server/engine.mjs';
import{initialUsState}from'../server/us-engine.mjs';
for(const market of ['KR','US'])test(market+' removes a previously latched daily pause exactly once without changing holdings, orders, strategy or history',()=>{
  const now=Date.parse('2026-12-04T10:00:00+09:00'),s=upgradePaper(market==='KR'?initialState():initialUsState(),market,now);
  delete s.dailyLossPolicy;s.capitalRisk.dailyPausePct=1;s.riskSession={start:now-3600000,baseline:10500000,paused:true,lossPct:4};
  s.paperOrders=[{id:'pending',side:'BUY',status:'PENDING'},{id:'sell',side:'SELL',status:'PENDING'}];s.trades=[{id:'old'}];
  s.positions=[{symbol:'KEEP',quantity:2,price:10000,valueKrw:20000}];s.domesticReversal={enabled:true,lastDecision:{date:'2026-12-04'}};
  const keep=()=>structuredClone({cash:s.cash,positions:s.positions,trades:s.trades,orders:s.paperOrders,reversal:s.domesticReversal});
  const before=keep(),versions=s.versions.length;upgradePaper(s,market,now+1);
  assert.equal(s.capitalRisk.dailyPausePct,null);assert.equal(s.capitalRisk.dailyLossStopEnabled,false);assert.equal(s.riskSession.paused,false);
  assert.equal(s.riskSession.baseline,10500000);assert.equal(s.riskSession.lossPct,4);assert.deepEqual(keep(),before);
  assert.equal(s.dailyLossPolicy.version,DAILY_LOSS_POLICY);assert.equal(s.dailyLossPolicy.previous.paused,true);
  assert.equal(s.versions.length,versions+1);upgradePaper(s,market,now+2);assert.equal(s.versions.length,versions+1);
});
