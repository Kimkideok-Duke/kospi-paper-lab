import test from 'node:test';
import assert from 'node:assert/strict';
import {profitConfigs,ProfitStudyAccount,chooseProfit,selectProfit,PROFIT_PREFIX} from '../research/profit-study.mjs';

const stocks=[{symbol:'226490',index:0,type:'ETF',name:'index'},{symbol:'229200',index:1,type:'ETF',name:'index2'}];
const base={family:'search',kind:'reversal',rsiDays:5,entryRsi:25,n:2,gross:1,maxHold:5,marketDays:0};
const features=()=>({days:Array.from({length:12},(_,i)=>'2026-06-'+String(i+1).padStart(2,'0')),rows:Array.from({length:12},(_,d)=>({0:{close:1100-d*10,high:1110-d*10,low:1090-d*10,amount:1e10},1:{close:1100-d*10,high:1110-d*10,low:1090-d*10,amount:1e10}}))});
function holding(key){const a=new ProfitStudyAccount(stocks,profitConfigs(base).find(s=>s.profit.key===key));a.features=features();a.beginDay('2026-06-07');a.dayIndex=6;const order=a.order('BUY',stocks[0],a.start,{quantity:10,style:'MARKET',limit:1000});a.fill(order,{price:1000,quantity:10},a.start+60000);return a;}
test('profit study has 49 unique exits and fixes all stop and entry parameters to the prior ATR1 model',()=>{
 const rows=profitConfigs(base);assert.equal(rows.length,49);assert.equal(new Set(rows.map(s=>s.id)).size,49);
 for(const c of rows){assert.equal(c.stopMode,'atr');assert.equal(c.atrMultiple,1);assert.equal(c.n,2);assert.equal(c.entryRsi,25);assert.equal(c.rsiDays,5);assert.equal(c.maxHold,5);}
});
test('fixed profit uses the completed quote and fills at the next bar open, not its target',()=>{
 const a=holding('fixed-5'),now=a.start+120000;a.quotes.set('226490',{price:1050,time:now});a.protect(now);
 assert.equal(a.state.positions.length,1);assert.ok(a.orders[0].reason.startsWith(PROFIT_PREFIX));
 a.executeBars(new Map([[0,{open:1030,high:9999,low:1020,close:1040,volume:1000}]]),2);
 assert.equal(a.state.positions.length,0);assert.ok(a.cycles[0].sellProceeds<1050*10);assert.equal(a.summary().profitExits,1);
});
test('intraminute highs cannot trigger a price target when the observed close is below target',()=>{
 const a=holding('fixed-5'),now=a.start+120000;a.markBars(new Map([[0,{open:1010,high:2000,low:1000,close:1040,volume:1000}]]),1);a.protect(now);
 assert.equal(a.orders.filter(o=>o.side==='SELL').length,0);
});
test('trailing requires activation, uses only observed highs and never lowers an armed line',()=>{
 const a=holding('trail-4-2'),now=a.start+120000;
 for(const price of [1039,1040,1050,1045]){a.quotes.set('226490',{price,time:now});a.protect(now);}
 assert.equal(a.state.positions[0].profitHigh,1050);assert.equal(a.state.positions[0].profitTrail,1029);assert.equal(a.orders.filter(o=>o.side==='SELL').length,0);
 a.quotes.set('226490',{price:1028,time:now});a.protect(now);assert.ok(a.orders[0].reason.startsWith(PROFIT_PREFIX));
});
test('ATR target is frozen from completed days while new current-day and later bars cannot change it',()=>{
 const a=holding('atr-1'),now=a.start+120000;a.quotes.set('226490',{price:1000,time:now});a.protect(now);
 assert.equal(a.state.positions[0].profitWidth,2);a.features.rows[6][0].high=1e9;a.features.rows[5][0].high=5000;a.dayIndex=7;a.protect(now);assert.equal(a.state.positions[0].profitWidth,2);
});
test('hard stop has priority over an armed trailing exit and retains the stop reentry block',()=>{
 const a=holding('trail-4-1'),now=a.start+120000;a.quotes.set('226490',{price:1050,time:now});a.protect(now);a.quotes.set('226490',{price:900,time:now});a.protect(now);
 assert.equal(a.orders[0].reason,'연구 단조 보호선 도달');a.executeBars(new Map([[0,{open:900,high:910,low:890,close:900,volume:1000}]]),2);assert.equal(a.blockedUntil.get('226490'),11);
});
test('partial profit exits survive scheduled rebalance and cannot immediately repurchase the same holding',()=>{
 const a=holding('fixed-5'),now=a.start+31*60000;a.quotes.set('226490',{price:1050,time:now});a.protect(now);
 const weights=chooseProfit(a,a.features,stocks,6,now);assert.equal(weights.has('226490'),false);a.rebalance(weights,now);
 assert.ok(a.orders.find(o=>o.symbol==='226490').reason.startsWith(PROFIT_PREFIX));
 a.executeBars(new Map([[0,{open:1050,high:1060,low:1040,close:1050,volume:10}]]),31);assert.equal(a.state.positions[0].quantity,9);
 a.quotes.set('226490',{price:1010,time:now+60000});a.orders=[];a.protect(now+60000);assert.ok(a.orders[0].reason.startsWith(PROFIT_PREFIX));assert.equal(a.orders[0].remaining,9);
});
test('price-only target retains a below-target holding after the indicator would have exited; time cap remains',()=>{
 const a=holding('fixed-15'),legacy=holding('legacy'),f=features();for(let d=0;d<6;d++)f.rows[d][0].close=1000+d*10;
 const now=a.start+31*60000;for(const x of [a,legacy])x.quotes.set('226490',{price:1060,time:now});
 assert.equal(chooseProfit(a,f,stocks,6,now).has('226490'),true);assert.equal(chooseProfit(legacy,f,stocks,6,now).has('226490'),false);
 a.state.positions[0].openedDay=1;assert.equal(chooseProfit(a,f,stocks,6,now).has('226490'),false);
});
test('profit election uses past costs and prefers a simple fixed target only inside its declared score tolerance',()=>{
 const row=(id,mode,ret)=>({scenario:{id},strategy:{id,family:'search',stopMode:'atr',profit:{mode}},status:'approximate',netReturnPct:ret,maxDrawdownPct:4,closedCycles:4});
 const rows=[row('fixed','fixed',6),row('trail','trail',6.1),{...row('kospi-hold','passive',-20),strategy:{family:'passive'}}];
 const phases=Array.from({length:4},()=>structuredClone(rows)),index={train:-10,validation:-10};assert.equal(selectProfit(...phases,index).selected.id,'fixed');
 for(const p of phases)p[1].netReturnPct=6.5;assert.equal(selectProfit(...phases,index).selected.id,'trail');
});
