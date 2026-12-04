import assert from 'node:assert/strict';
import {test} from 'node:test';
import {krTradeWindow,nxtEligibleSymbols} from '../server/kr-sessions.mjs';
import {initialState,slotFor,marketPhase,execute} from '../server/engine.mjs';
import {upgradePaper} from '../server/paper-model.mjs';
import {syncDailyReviews,rememberSession} from '../server/daily-review.mjs';
import {closingTargets} from '../server/closing-audit.mjs';
const date='2026-12-02',at=t=>Date.parse(date+'T'+t+':00+09:00');
const day={date,integrated:{regularMarket:{startTime:new Date(at('09:00')).toISOString(),singlePriceAuctionStartTime:new Date(at('15:20')).toISOString(),endTime:new Date(at('15:30')).toISOString()},
  afterMarket:{startTime:new Date(at('15:30')).toISOString(),singlePriceAuctionEndTime:new Date(at('15:40')).toISOString(),endTime:new Date(at('20:00')).toISOString()}}};
test('NXT calendar starts after auction, excludes break, holiday and unavailable NXT; scheduler covers after hours',()=>{
  assert.equal(krTradeWindow(day,at('15:19')).kind,'REGULAR');
  for(const time of ['08:59','15:20','15:30','15:39','20:00'])assert.equal(krTradeWindow(day,at(time)),null);
  assert.equal(krTradeWindow(day,at('15:40')).kind,'NXT_AFTER');
  assert.equal(krTradeWindow(day,at('19:59')).end,at('20:00'));
  assert.equal(krTradeWindow({date,integrated:null},at('16:00')),null);
  assert.equal(krTradeWindow({date,integrated:{...day.integrated,afterMarket:{...day.integrated.afterMarket,singlePriceAuctionEndTime:null}}},at('16:00')),null);
  assert.equal(slotFor(at('19:55')).review,false);assert.equal(slotFor(at('20:00')).review,true);assert.equal(slotFor(at('20:05')),null);
  assert.equal(marketPhase({today:day},at('16:00'),slotFor(at('16:00'))),'trade');
});
test('NXT eligibility is explicit, bounded, cached briefly and fails closed on missing/suspended details',async()=>{
  const s=initialState();let calls=0;
  const client={async get(path,args){calls++;assert.equal(path,'stocks');assert.ok(args.symbols.split(',').length<=200);
    return args.symbols.split(',').filter(symbol=>symbol!=='MISSING').map(symbol=>({symbol,status:'ACTIVE',koreanMarketDetail:
      {nxtSupported:symbol!=='KRX_ONLY',nxtTradingSuspended:symbol==='HALTED',liquidationTrading:symbol==='LIQUIDATING'}}));}};
  const symbols=['OK','KRX_ONLY','HALTED','LIQUIDATING','MISSING'];
  assert.deepEqual(await nxtEligibleSymbols(s,client,symbols,at('16:00')),['OK']);
  await nxtEligibleSymbols(s,client,symbols,at('16:00')+5000);assert.equal(calls,1);
  await nxtEligibleSymbols(s,client,symbols,at('16:01'));assert.equal(calls,2);
  await assert.rejects(nxtEligibleSymbols(s,{get:async()=>null},['NEW'],at('16:01')));
});
const quote=(price,time)=>({price,time});
function ctx(now,price=10000){return {now,regularStart:at('15:40'),regularEnd:at('20:00'),riskSessionStart:at('09:00'),sessionKind:'NXT_AFTER',
  allowedSymbols:new Set(['OK']),quotes:new Map([['OK',quote(price,now)]]),books:new Map([['OK',{currency:'KRW',timestamp:new Date(now).toISOString(),asks:[{price:String(price),volume:'10000'}],bids:[{price:String(price-5),volume:'10000'}]}]]),candidates:[]};}
test('after buys and sells require eligible symbols, keep the regular-day risk baseline, and tag consolidated paper fills',()=>{
  const s=upgradePaper(initialState(),'KR',at('09:00'));s.cash=1000000;s.riskSession={start:at('09:00'),baseline:1000000,paused:false};
  const now=at('16:10');const c={symbol:'OK',name:'eligible',type:'주식',momentum:.6,validPrice:()=>true,reason:'signal'};
  execute(s,{...ctx(now),candidates:[{...c,symbol:'NO'},c]});
  assert.equal(s.paperOrders.filter(o=>o.side==='BUY').length,1);
  const fills=execute(s,{...ctx(now+5000,9975),monitor:true});
  assert.equal(fills[0].sessionKind,'NXT_AFTER');assert.equal(fills[0].priceSource,'KRX_NXT_CONSOLIDATED');
  assert.equal(s.riskSession.start,at('09:00'));assert.equal(s.riskSession.baseline,1000000);assert.ok(s.cash>=0);
  s.positions.push({symbol:'NO',name:'inactive',quantity:1,price:10000,entry:11000,entryPrice:11000,quoteTime:at('15:19')});
  const next=ctx(now+10000,9000);next.quotes.set('NO',quote(9000,now+10000));
  execute(s,{...next,monitor:true});
  assert.ok(s.positions.some(p=>p.symbol==='NO'&&p.quantity===1));
  assert.ok(!s.paperOrders.some(o=>o.symbol==='NO'));
});
test('old loss pause is cleared across after-market transition while stale quotes remain blocked',()=>{
  const s=upgradePaper(initialState(),'KR',at('09:00'));s.riskSession={start:at('09:00'),baseline:10000000,paused:true};
  const c={symbol:'OK',name:'eligible',type:'주식',momentum:.6,validPrice:()=>true,reason:'signal'};
  execute(s,{...ctx(at('16:00')),candidates:[c]});assert.equal(s.riskSession.paused,false);assert.equal(s.paperOrders.length,1);
  s.paperOrders=[];s.riskSession.paused=false;const old=ctx(at('16:00'));old.quotes.set('OK',quote(10000,at('15:19')));
  execute(s,{...old,candidates:[c]});assert.equal(s.paperOrders.length,0);
});
test('daily reports wait for after close and closing valuation includes after-market cash flows without changing regular chart bounds',()=>{
  const s=upgradePaper(initialState(),'KR',at('09:00'));s.calendar={date,result:{today:day}};
  s.trades=[{id:'1',symbol:'OK',name:'eligible',side:'BUY',time:at('18:00'),quantity:1,amount:10000,cashAmount:10002,price:10000}];
  s.positions=[{symbol:'OK',quantity:1,price:10000}];s.daily=[{date,open:10000000,close:9999998,time:at('18:00')}];
  rememberSession(s,'KR');assert.equal(s.reviewSessions[date].end,at('15:30'));assert.equal(s.reviewSessions[date].tradingEnd,at('20:00'));
  syncDailyReviews(s,'KR',at('18:00'));assert.equal(s.reviews[date],undefined);
  const result=closingTargets(s,'KR',date,s.reviewSessions[date],at('20:01'));assert.equal(result.cash,9989998);assert.equal(result.targets[0].quantity,1);
  syncDailyReviews(s,'KR',at('20:01'));assert.ok(s.reviews[date]);assert.equal(s.reviews[date].decisions.length,1);
});
