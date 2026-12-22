import test from 'node:test';
import assert from 'node:assert/strict';
import {scalpStockWait,scalpStockSize,BREAKOUT} from '../server/scalp-entry.mjs';

test('scalp market gates use completed ATR percent, relative volume and maximum cost',()=>{
 const signal={scalp:{atrPct:.24,rvol:1.2}};
 assert.equal(scalpStockWait('KR',signal,.0048),null);
 assert.match(scalpStockWait('KR',signal,.0049),/왕복비용/);
 assert.match(scalpStockWait('US',signal,.004),/ATR/);
 signal.scalp={atrPct:.25,rvol:2};
 assert.match(scalpStockWait('KR',signal,.005),/추격/);
 assert.equal(scalpStockWait('KR',{...signal,kind:BREAKOUT},.005),null);
 assert.equal(scalpStockWait('US',signal,.0075),null);
 assert.ok(scalpStockWait('US',signal,.0076));
 assert.ok(scalpStockWait('KR',{},.004));
});
test('scalp portfolio caps include fees, reservations, whole shares and planned loss',()=>{
 const size=(exposure,riskPct,unit=10000)=>scalpStockSize({equity:1e7,exposure,unit,fee:.001,execution:{riskPct,estimatedCostPct:.004}});
 assert.equal(size(0,.004).quantity,99);
 assert.equal(size(0,.016).quantity,49);
 assert.equal(size(2300000,.004).quantity,19);
 assert.equal(size(2500000,.004),null);
 assert.equal(size(0,.004,1e6),null);
 assert.equal(size(NaN,.004),null);
});
