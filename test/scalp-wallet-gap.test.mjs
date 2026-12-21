import {test} from 'node:test';
import assert from 'node:assert/strict';
import {walletFor,walletCosts,settleWallet,conversionBps,refreshScalpRate} from '../server/scalp-wallet.mjs';
import {scalpView,syncPeer} from '../server/scalp-ledger.mjs';
import {gapFill,gapChoice,monitorGap,gapView} from '../server/gap-trial.mjs';
const day='2026-12-21',start=Date.parse(day+'T09:00:00+09:00'),min=60000,end=start+380*min;
const fx={rate:1300,from:start,until:end};
const ledger=()=>({started:start,delta:0,positions:[],paperOrders:[],trades:[],tacticalIntraday:{decisions:[]},usdBps:10});
test('USD sale, reuse, shortfall conversion, revaluation and domestic conversion conserve combined funds',()=>{
 const kr=ledger(),us=ledger();
 function fill(m,buy,amount,rate=1300){
  const l=m==='US'?us:kr,p=l===kr?us:kr;
  syncPeer({scalpLedger:l},{scalpLedger:p});
  const wallet=walletFor(l,m,{...fx,rate},start),krw=1e7+l.delta+p.delta,s={wallet,cash:krw+wallet.marked};
  const costs=walletCosts(s,{settlement:amount,fxSpread:0},buy?'BUY':'SELL');
  const next=settleWallet(s,costs);
  s.cash+=costs.settlement*(buy?-1:1);
  l.usdFlow=wallet.usd-l.peerUsd;l.delta+=s.cash-wallet.marked-krw;
  assert.equal(scalpView(kr,us).cash,s.cash);
  return [next.convertedKrw,costs.fxSpread];
 }
 assert.deepEqual(fill('US',true,130000),[130000,130]);
 assert.deepEqual(fill('US',false,130000),[0,0]);
 assert.equal(us.usdFlow,100);
 assert.deepEqual(fill('US',true,140000,1400),[0,0]);
 assert.deepEqual(fill('US',false,65000),[0,0]);
 assert.deepEqual(fill('US',true,75000),[10000,10]);
 assert.deepEqual(fill('US',false,130000),[0,0]);
 kr.usdFx=fx;
 assert.deepEqual(fill('KR',true,100000),[0,0]);
 const local=scalpView(kr,us).krw;
 assert.deepEqual(fill('KR',true,local+9990),[10000,10]);
 assert.equal(scalpView(kr,us).krw,0);
 assert.equal(scalpView(kr,us).usdKrw,120000);
 assert.deepEqual(fill('US',true,120000),[0,0]);
 assert.equal(scalpView(kr,us).cash,0);
});
test('stale rate means KRW only, valid rate enables conversion, non-wallet costs unchanged',async t=>{
 t.mock.timers.enable({apis:['Date'],now:start});
 const l={peerUsd:100,usdFx:{...fx,until:start}};
 assert.equal(walletFor(l,'KR',null,start).marked,0);
 await refreshScalpRate(l,{get:async()=>({baseCurrency:'USD',quoteCurrency:'KRW',midRate:1300,validFrom:new Date(start).toISOString(),validUntil:new Date(end).toISOString()})},start);
 assert.equal(walletFor(l,'KR',null,start).marked,130000);
 const c={fxSpread:15,settlement:4000};
 assert.equal(walletCosts({},c,'SELL'),c);
 assert.equal(conversionBps({wallet:{market:'US',bps:10,marked:500}},1000),5);
});
test('gap threshold and opposite direction are both required',()=>{
 assert.equal(gapChoice(10000,10050,10000).symbol,'069500');
 assert.equal(gapChoice(10000,9950,10000).symbol,'114800');
 assert.equal(gapChoice(10000,9951,10000).symbol,null);
 assert.equal(gapChoice(10000,9900,9850).symbol,null);
});
for(const mode of ['long','inverse','noSignal','stale','missing','late','retry','profit','loss'])test('separate gap paper trial '+mode,async t=>{
 const at=start+60*min+10000;
 t.mock.timers.enable({apis:['Date'],now:at});
 const s={scalpLedger:ledger(),calendar:{result:{today:{date:day},previousBusinessDay:{date:'2026-12-18'}}},
  regimeAllocation:{assets:{'069500':[{date:'2026-12-18',close:10000}]}},paperModel:{enabled:true,config:{commissionBps:1.5}}};
 const open=mode==='inverse'?9800:mode==='noSignal'?10000:10200;
 const full=['profit','loss'].includes(mode);
 if(full){
  const realized=mode==='profit'?500000:-500000;
  s.scalpLedger.gapTrial={history:[{pnl:realized,ret:realized/10000}],realized};
 }
 let price=10000,bad=mode==='stale';
 const client={async get(path,{symbol,symbols}){
  if(path==='candles')return {candles:Array.from({length:mode==='missing'?59:60},(_,i)=>({timestamp:new Date(start+(i+1)*min).toISOString(),currency:'KRW',volume:100000,openPrice:i?10000:open,closePrice:10000,highPrice:10200,lowPrice:9800}))};
  if(path==='stocks')return [{symbol:symbols,status:'ACTIVE',currency:'KRW',securityType:'ETF',leverageFactor:symbols==='069500'?1:-1}];
  if(path.endsWith('warnings'))return [];
  if(path==='price-limits')return {timestamp:new Date(at).toISOString(),lowerLimitPrice:5000,upperLimitPrice:15000};
  if(path==='orderbook')return {currency:'KRW',timestamp:new Date(Date.now()-(bad?60000:0)).toISOString(),
   asks:[{price:price+5,volume:full?500:10}],bids:[{price:price-5,volume:full?500:10}]};
  throw Error(path);
 }};
 const tick=async time=>{
  t.mock.timers.setTime(time);
  await monitorGap(s,client,{date:day,start,end,now:time,load:async(_,symbols)=>new Map(symbols.map(x=>[x,{price,time}]))});
 };
 await tick(mode==='late'?at+min:at);
 const g=s.scalpLedger.gapTrial;
 if(full){
  assert.equal(g.position.quantity,mode==='profit'?99:49);
  assert.ok(g.position.paid<=g.position.budget);
  await tick(at+10000);
  assert.equal(g.position.quantity,mode==='profit'?99:49);
  return;
 }
 if(!['long','inverse','retry'].includes(mode)){assert.ok(!g.position);return;}
 assert.equal(g.position.symbol,mode==='inverse'?'114800':'069500');
 assert.equal(g.position.quantity,10);
 await tick(at+10000);
 assert.equal(g.position.quantity,20);assert.equal(g.position.paid,200132);
 price=10100;bad=mode==='retry';await tick(start+370*min);
 if(bad){assert.ok(g.position);bad=false;await tick(start+371*min);}
 const partial=gapView(g);
 assert.equal(partial.remaining,10);assert.equal(partial.count,0);
 assert.equal(partial.unrealized,1786);
 await tick(start+372*min);
 const view=gapView(g);
 assert.equal(view.count,1);assert.equal(view.wins,1);assert.equal(view.realized,1736);assert.equal(view.history[0].quantity,20);assert.equal(view.excess,0);
 assert.equal(s.scalpLedger.delta,0);assert.equal(s.scalpLedger.trades.length,0);
});

test('gap fills use as many whole shares as fees and depth allow at either ETF price',()=>{
 for(const price of [80000,1300,10000]){
  const book={timestamp:new Date(start).toISOString(),currency:'KRW',asks:[{price,volume:2000}],bids:[{price:price-1,volume:2000}]};
  const params={buy:true,bps:1.5,budget:1000000};
  const fill=gapFill(book,start,start,params);
  assert.equal(fill.quantity,price===80000?12:price===1300?769:99);
  assert.ok(fill.settlement<=params.budget);
  assert.ok(Math.ceil(price*(fill.quantity+1)*1.00015)>params.budget);
  assert.equal(gapFill(book,start,start,{...params,after:start}),undefined);
 }
});
test('gap fills walk sorted levels and stop at the price guard',()=>{
 const book={timestamp:new Date(start).toISOString(),currency:'KRW',
  asks:[{price:10040,volume:300},{price:10005,volume:6},{price:10000,volume:2}],
  bids:[{price:9990,volume:30},{price:9995,volume:2}]};
 const buy=gapFill(book,start,start,{buy:true,bps:1.5,budget:1000000,entry:{lower:5000,upper:15000,reference:10000}});
 assert.equal(buy.quantity,8);assert.equal(buy.gross,80030);
 const sell=gapFill(book,start,start,{buy:false,bps:1.5,remaining:8});
 assert.equal(sell.quantity,8);assert.equal(sell.gross,79930);
});
