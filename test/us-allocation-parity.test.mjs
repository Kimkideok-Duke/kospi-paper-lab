import{test}from'node:test';import assert from'node:assert/strict';import{initialUsState,usLocalTime,executeUs}from'../server/us-engine.mjs';import{initialState}from'../server/engine.mjs';import{upgradePaper}from'../server/paper-model.mjs';import{enableStagedEntry}from'../server/staged-entry.mjs';import{enableRegimeAllocation,allocationSignal,allocationDaily,ALLOCATION_ASSETS,US_ALLOCATION_ASSETS,US_ALLOCATION_VERSION}from'../server/regime-allocation.mjs';import{enableTactical,US_TACTICAL_VERSION,tacticalCash,prepareTacticalScan}from'../server/tactical-intraday.mjs';import{enableLiquidityPolicy}from'../server/liquidity-policy.mjs';import{enableUsReversal}from'../server/us-reversal.mjs';import{scanUs}from'../server/us-paper.mjs';import{technicalIndicators}from'../server/technical-indicators.mjs';
const date='2026-12-11',start=usLocalTime(date,'09:30'),now=usLocalTime(date,'10:30'),end=usLocalTime(date,'16:00'),MIN=60000;
function fixture(){const s=upgradePaper(initialUsState(),'US',now);enableStagedEntry(s,now);enableLiquidityPolicy(s,'US',now);s.usReversal={enabled:true,version:'legacy'};enableRegimeAllocation(s,now-86400000,'US');s.calendar={date,result:{today:{date,regularMarket:{startTime:new Date(start).toISOString(),endTime:new Date(end).toISOString()}},previousBusinessDay:{date:'2026-12-10'}}};const a=s.regimeAllocation;a.signal={ready:true,metrics:{SPY:{volume20:1e8}}};a.signalDate=date;a.weights={SPY:.55};a.metadata={SPY:{date,factor:1}};a.eligibility={SPY:{date,allowed:true,time:now,lower:1e-9,upper:Number.MAX_VALUE}};return s;}
function context(symbol='AAPL',time=now,price=100.25,rate=1400,monitor=false){return{now:time,slot:{date,regularStart:start,regularEnd:end,sessionKind:'REGULAR'},fx:{rate,from:time-1000,until:time+60000},quotes:new Map([['SPY',{price:100.25,time}],[symbol,{price,time}]]),books:new Map(['SPY',symbol].map(s=>[s,{currency:'USD',timestamp:new Date(time).toISOString(),asks:[{price:s==='SPY'?100.26:price+.01,volume:1e6}],bids:[{price:s==='SPY'?100.24:price-.01,volume:1e6}]}])),monitor,candidates:[]};}
function tactical(direction='UP'){const s=fixture(),symbol=direction==='DOWN'?'SH':'AAPL';s.regimeAllocation.weights={SPY:.2};executeUs(s,context(symbol));s.regimeAllocation.weights={SPY:.4};enableTactical(s,now);Object.assign(s.tacticalIntraday,{date,market:{time:now,start,direction,confirmed:true,good:true}});s.tacticalIntraday.signals[symbol]={symbol,type:direction==='DOWN'?'ETF':'주식',name:symbol,start,direction,time:now,barTime:now-MIN,reference:100.25,scalp:{rvol:1,atrPct:.35},kind:'ORB15',riskPct:.01,stop:99,target:102.5,eligibilityAt:now,lower:1e-9,upper:Number.MAX_VALUE,...(direction==='DOWN'?{factor:-1,metadataAt:now,inverse:{version:US_TACTICAL_VERSION}}:{})};s.adaptiveStrategy={enabled:true,start,assets:{[symbol]:{indicators:{status:'ready',asOf:now,barTime:now-MIN,turnover5:1e9,turnover15:3e9,activeBars5:5,activeBars15:15,largestBarShare15:.1,close:100.25,vwap:99}}}};s.liquiditySnapshot={status:'ready',rankedAt:now,entries:direction==='UP'?{AAPL:{rank:1}}:{}};return{s,symbol};}
test('US migration keeps cash/holdings/fills, disables old reversal and is idempotent',()=>{const s=upgradePaper(initialUsState(),'US',now);s.positions=[{symbol:'AAPL',quantity:2,entryUsd:100,costKrw:280000,price:140000,valueKrw:280000}];s.trades=[{id:'historical'}];s.usReversal={enabled:true};const before=structuredClone({cash:s.cash,positions:s.positions,trades:s.trades});assert.equal(enableRegimeAllocation(s,now,'US'),true);assert.equal(s.regimeAllocation.version,US_ALLOCATION_VERSION);assert.equal(s.usReversal.enabled,false);assert.equal(enableUsReversal(s,'US',now),false);assert.deepEqual({cash:s.cash,positions:s.positions,trades:s.trades},before);assert.equal(enableRegimeAllocation(s,now+1,'US'),false);});
test('US allocation sizes USD shares to won target with fees/FX, not a30% first-entry cap',()=>{const s=fixture(),trades=executeUs(s,context());assert.ok(trades.length);assert.ok(1e7-s.cash>3e6&&1e7-s.cash<=5.5e6);assert.equal(s.positions[0].regimeAllocation.version,US_ALLOCATION_VERSION);assert.equal(s.positions[0].intraday,undefined);assert.ok(s.positions[0].entryUsd<101);assert.ok(s.positions[0].entry>100000);assert.equal(trades[0].priceUsd,100.26);assert.equal(trades[0].costs.transactionTax,0);});
test('USD partial initial order keeps its original won budget after a large FX change',()=>{const s=fixture(),ctx=context();ctx.books.get('SPY').asks[0].volume=10;executeUs(s,ctx);const o=s.paperOrders.find(o=>o.side==='BUY'),initial=s.positions[0].quantity,cap=o.stagedEntry.capKrw;assert.equal(o.status,'PARTIAL_FILLED');executeUs(s,{...context('AAPL',now+5000,100.25,2000,true)});assert.ok(s.positions[0].quantity>initial);assert.ok(o.stagedEntry.spentKrw<=cap);assert.ok(s.cash>=0);assert.ok(s.positions[0].entryUsd<101);});
test('USD allocation additions retain30% and require fresh profitable stage approval',()=>{const s=fixture();s.regimeAllocation.weights={SPY:.2};executeUs(s,context());const p=s.positions[0],initial=p.quantity;s.regimeAllocation.weights={SPY:.9};const time=now+10*MIN,price=101.25,ctx=context('AAPL',time);ctx.quotes.set('SPY',{price,time});ctx.books.set('SPY',{currency:'USD',timestamp:new Date(time).toISOString(),asks:[{price:101.26,volume:1e6}],bids:[{price:101.24,volume:1e6}]});s.fx=ctx.fx;
 executeUs(s,ctx);assert.equal(p.quantity,initial,'no approval cannot add');
 s.adaptiveStrategy={enabled:true,version:'adaptive-v2-indicators',market:'US',start,at:time,regime:'UP',assets:{SPY:{indicators:{status:'ready',asOf:time,barTime:time-MIN,close:price,previousClose:101,rsi14:60,previousRsi14:55,ema9:101,ema21:100.5,emaSlopePct:.1,macd:{histogram:.2,previousHistogram:.1},bollinger:{previousLower:98,lower:98,percentB:.6},atrPct:.5,atr14:.5,adx14:30,plusDI:30,minusDI:10,stochastic:{k:60,previousK:50,d:55},vwap:100.8,rvol:1.2,obvPressure:.5}}}};
 const r=p.stagedEntry;s.regimeAllocation.stageApprovals.SPY={version:r.version,phase:'ADD',stage:r.stage+1,approvedAt:time,baseFillAt:r.lastFillAt,basePrice:r.lastFillPrice};const equity=s.cash+s.positions.reduce((n,p)=>n+p.valueKrw,0);executeUs(s,ctx);const add=s.paperOrders.find(o=>o.stagedEntry?.phase==='ADD');assert.ok(add);assert.ok(add.stagedEntry.capKrw<=Math.floor(equity*.3));assert.ok(add.stagedEntry.spentKrw<=add.stagedEntry.capKrw);assert.ok(p.quantity>initial);});
for(const direction of ['UP','DOWN'])test('US '+direction+' tactical uses residual won cash and USD book without adopting allocation',()=>{const{s,symbol}=tactical(direction),ctx=context(symbol),cash=tacticalCash(s,ctx.quotes,now),trades=executeUs(s,ctx),buy=trades.find(t=>t.symbol===symbol&&t.side==='BUY');assert.ok(buy);assert.ok(buy.cashAmount>3e6&&buy.cashAmount<=cash);assert.equal(buy.costs.transactionTax,0);assert.equal(buy.tacticalIntraday.version,US_TACTICAL_VERSION);assert.equal(buy.regimeAllocation,undefined);const p=s.positions.find(p=>p.symbol===symbol);assert.equal(p.regimeAllocation,undefined);assert.ok(p.intraday);assert.equal(p.marketCountry,'US');assert.ok(s.cash>=0);assert.ok(s.positions.some(p=>p.symbol==='SPY'));});
test('US close and extended residual exit keep ETF overnight and cannot create after-hours buys',()=>{const{s,symbol}=tactical('DOWN');executeUs(s,context(symbol));const qty=s.positions.find(p=>p.symbol==='SPY').quantity,ctx=context(symbol,end-4*MIN,100.25,1400,true),trades=executeUs(s,ctx);assert.ok(trades.some(t=>t.symbol===symbol&&t.side==='SELL'));assert.equal(s.positions.find(p=>p.symbol==='SPY').quantity,qty);assert.ok(!s.positions.some(p=>p.symbol===symbol));const f=tactical();executeUs(f.s,context(f.symbol));const after=context(f.symbol,end+10*MIN,100.25,1400,true);after.slot={...after.slot,sessionKind:'US_AFTER',regularEnd:end+60*MIN};after.allowedSymbols=new Set([f.symbol]);assert.ok(executeUs(f.s,after).every(t=>t.side==='SELL'));});
test('US date, activation date, early close and invalid FX gates are enforced',()=>{const s=fixture();s.regimeAllocation.activationDate=date;assert.equal(executeUs(s,context()).length,0);const f=fixture(),ctx=context();ctx.fx.until=now-1;assert.throws(()=>executeUs(f,ctx),/환율/);assert.equal(f.cash,1e7);const half=fixture(),close=usLocalTime(date,'13:00');half.calendar.result.today.regularMarket.endTime=new Date(close).toISOString();assert.equal(executeUs(half,context('AAPL',close-4*MIN)).length,0);});
test('shared allocation rules produce equivalent leader weights for KR and USD equivalents',()=>{const kr=upgradePaper(initialState(),'KR',now),us=fixture();enableRegimeAllocation(kr,now-86400000);const dates=Array.from({length:130},(_,i)=>new Date(Date.UTC(2026,6,1+i)).toISOString().slice(0,10)),prior=dates.at(-1),day='2026-12-11';for(const[s,pool,mult]of[[kr,ALLOCATION_ASSETS,100],[us,US_ALLOCATION_ASSETS,1]]){s.calendar={result:{previousBusinessDay:{date:prior}}};s.regimeAllocation.assets=Object.fromEntries(pool.map((a,j)=>[a.symbol,dates.map((date,i)=>({date,close:mult*(100+i*(j+1)*.05),volume:1e6}))]));}const k=allocationSignal(kr,day),u=allocationSignal(us,day);assert.equal(ALLOCATION_ASSETS.findIndex(x=>x.symbol===Object.keys(k.weights)[0]),US_ALLOCATION_ASSETS.findIndex(x=>x.symbol===Object.keys(u.weights)[0]));assert.ok(Math.abs(Object.values(k.weights)[0]-Object.values(u.weights)[0])<1e-9);const series={candles:dates.map(d=>({timestamp:d+'T05:00:00Z',currency:'USD',closePrice:'100',volume:'1000000'}))};assert.ok(allocationDaily(series,day,prior,'USD'));assert.equal(allocationDaily(series,day,prior),null);});
test('US allocation scan uses US calendar, USD symbols and FX, and never requests KR endpoints',async t=>{t.mock.timers.enable({apis:['Date'],now});const s=fixture(),days=Array.from({length:130},(_,i)=>new Date(Date.UTC(2026,6,1+i)).toISOString().slice(0,10)),prior=days.at(-1);s.calendar.result.previousBusinessDay.date=prior;const calls=[],client={async get(path,args){calls.push([path,args]);if(path==='candles')return{candles:days.map((d,i)=>({timestamp:d+'T05:00:00Z',currency:'USD',closePrice:String(90+i*.1),volume:'1000000'}))};if(path==='stocks')return args.symbols.split(',').map(symbol=>({symbol,currency:'USD',status:'ACTIVE',securityType:'ETF',leverageFactor:'1'}));if(path==='prices')return args.symbols.split(',').map(symbol=>({symbol,currency:'USD',lastPrice:'105.25',timestamp:new Date(now).toISOString()}));if(path==='exchange-rate')return{baseCurrency:'USD',quoteCurrency:'KRW',midRate:'1400',validFrom:new Date(now-1000).toISOString(),validUntil:new Date(now+60000).toISOString()};if(path.endsWith('/warnings'))return[];if(path==='orderbook')return{currency:'USD',timestamp:new Date(now).toISOString(),asks:[{price:105.26,volume:1e6}],bids:[{price:105.24,volume:1e6}]};throw Error('Unexpected '+path);}};const result=await scanUs(s,{date,regularStart:start,regularEnd:end,sessionKind:'REGULAR'},client,s.calendar.result);assert.equal(result.status,'ok');assert.ok(s.regimeAllocation.signal.ready);assert.ok(calls.some(([p])=>p==='exchange-rate'));assert.ok(calls.every(([p,a])=>!p.includes('KOSPI')&&!p.includes('price-limits')&&!a?.symbols?.includes('069500')));assert.equal(s.latest.indexName,'SPY(S&P500 ETF)');});
function minuteSeries(shift){const candles=Array.from({length:60},(_,i)=>{const p=100+.025*i+.2*Math.sin(i*.9);return{timestamp:new Date(start+(i+1)*MIN+shift).toISOString(),currency:'USD',openPrice:p-.01,highPrice:p+.02,lowPrice:p-.02,closePrice:p,volume:i>54?2e6:1e6};}),prev=candles.at(-2),last=candles.at(-1);last.closePrice=prev.closePrice+.05;last.highPrice=prev.closePrice+.07;last.lowPrice=Math.min(last.openPrice,last.closePrice)-.02;prev.lowPrice=technicalIndicators({candles},{start,now:now+shift,currency:'USD'}).vwap;return{candles};}
for(const direction of ['UP','DOWN'])test('US '+direction+' scan confirms SPY and collects decimal USD stock/SH signals using only US endpoints',async t=>{t.mock.timers.enable({apis:['Date'],now});const s=fixture(),symbol=direction==='UP'?'AAPL':'SH';enableTactical(s,now);s.regimeAllocation.assets={SPY:[{close:direction==='UP'?100:105}]};s.adaptiveStrategy={enabled:true,version:'adaptive-v2-indicators',start,assets:{},volumeHistory:[]};let shift=0;const calls=[],client={async get(path,args){calls.push([path,args]);if(path==='candles'){const series=minuteSeries(shift);if(direction==='DOWN'&&args.symbol==='SPY')for(const b of series.candles){const hi=b.highPrice,lo=b.lowPrice;b.openPrice=205-b.openPrice;b.closePrice=205-b.closePrice;b.highPrice=205-lo;b.lowPrice=205-hi;}return series;}if(path==='stocks/all')return[{symbol:'AAPL',name:'Apple',securityType:'STOCK'}];if(path==='rankings')return{rankedAt:new Date(Date.now()).toISOString(),rankings:[{symbol,currency:'USD'}]};if(path==='stocks')return[{symbol:'SH',name:'Short S&P500',securityType:'ETF',currency:'USD',status:'ACTIVE',leverageFactor:'-1'}];if(path==='prices')return[{symbol,currency:'USD',lastPrice:minuteSeries(shift).candles.at(-1).closePrice,timestamp:new Date(Date.now()).toISOString()}];if(path.endsWith('/warnings'))return[];throw Error('Unexpected '+path);}};const quotes=context(symbol).quotes;await prepareTacticalScan(s,{date},client,{now:Date.now(),start,end,quotes});assert.equal(s.tacticalIntraday.market.confirmed,false);shift=5*MIN;t.mock.timers.setTime(now+shift);await prepareTacticalScan(s,{date},client,{now:Date.now(),start,end,quotes});assert.equal(s.tacticalIntraday.market.confirmed,true);assert.equal(s.tacticalIntraday.market.benchmark,'SPY');assert.equal(s.tacticalIntraday.signals[symbol]?.kind,'VWAP_PULLBACK');assert.ok(quotes.get(symbol).price<200);assert.ok(calls.every(([p,a])=>p!=='price-limits'&&a?.market!=='KOSPI'&&a?.marketCountry!=='KR'));if(direction==='DOWN')assert.equal(s.tacticalIntraday.signals.SH.factor,-1);});

for(const direction of ['UP','DOWN'])test('US '+direction+' scalp includes both FX costs and current KRW exchange rate',()=>{
 const {s,symbol}=tactical(direction);
 const buy=executeUs(s,context(symbol)).find(x=>x.symbol===symbol&&x.side==='BUY');
 const run=(time,rate)=>executeUs(s,context(symbol,time,101.5,rate,true)).find(x=>x.symbol===symbol&&x.side==='SELL');
 assert.equal(run(now+5000,1390),undefined);
 const sale=run(now+10000,1405);
 assert.match(sale.reason,/순수익 1%/);
 assert.ok(sale.realized>=buy.cashAmount*.01);
 assert.equal(sale.cashAmount,sale.tacticalIntraday.netGoal.net);
});

test('US insufficient volume evidence takes half percent using current FX',()=>{
 const {s,symbol}=tactical();
 const buy=executeUs(s,context(symbol)).find(t=>t.symbol===symbol&&t.side==='BUY');
 const sale=executeUs(s,context(symbol,now+5000,101.5,1400,true)).find(t=>t.symbol===symbol&&t.side==='SELL');
 assert.match(sale.reason,/0.5%/);
 assert.ok(sale.realized>=buy.cashAmount*.005&&sale.realized<buy.cashAmount*.01);
});

test('US stock checks native five-minute performance despite FX changes',()=>{
 const {s,symbol}=tactical();
 executeUs(s,context(symbol));
 executeUs(s,context(symbol,now+MIN,100.3,1401,true));
 const sale=executeUs(s,context(symbol,now+5*MIN,100.3,1401,true)).find(x=>x.symbol===symbol&&x.side==='SELL');
 assert.match(sale.reason,/5분간/);
});

import {activatePair,syncPeer,executeScalp,splitSignals} from '../server/scalp-ledger.mjs';
for(const dir of ['UP','DOWN'])test('combined scalp US '+dir+' uses FX, no SPY target and only unspent KR cash',()=>{
 const {s,symbol}=tactical(dir),a=s.tacticalIntraday,old=structuredClone(a),ctx=context(symbol);
 activatePair(s,now);Object.assign(a,{market:old.market,signals:old.signals});
 splitSignals(s,now);
 const peer={started:now,delta:-5500000,positions:[],paperOrders:[{side:'BUY',status:'PENDING',expiresAt:now+5000}]};
 const run=c=>executeScalp(s,{...c,...c.slot,market:'US'});
 syncPeer(s,{scalpLedger:peer},now);run(ctx);
 const l=s.scalpLedger;
 assert.equal(l.trades.length,0);peer.paperOrders=[];syncPeer(s,{scalpLedger:peer},now);
 run(ctx);assert.equal(l.trades.length,1);assert.equal(l.trades[0].symbol,symbol);
 assert.equal(l.trades[0].fxRate,1400);if(dir==='UP')assert.ok(-l.delta<=450000&&-l.delta>=140000);
 else assert.ok(-l.delta<=4500000&&-l.delta>4e6);
 const copy=structuredClone(s);
 const close=context(symbol,end-4*MIN,100,1400,true);
 executeScalp(copy,{...close,...close.slot,market:'US'});
 assert.match(copy.scalpLedger.trades.at(-1).reason,/마감/);
 run(context(symbol,now+5000,103,1400,true));
 assert.equal(l.positions.length,0);
 assert.equal(l.delta,-l.trades[0].cashAmount);
 assert.equal(l.trades.at(-1).costs.fxSpread,0);
 assert.equal(Math.round(l.usdFlow*1400),l.trades.at(-1).cashAmount);
 assert.equal(l.delta+Math.round(l.usdFlow*1400),l.trades.at(-1).realized);
});

test('US opening: verified SOXL uses only main USD book with KRW cash and may carry overnight',async t=>{
 const at=start+20*MIN;
 t.mock.timers.enable({apis:['Date'],now:at});
 const s=fixture();enableTactical(s,at);activatePair(s,at);
 s.adaptiveStrategy={enabled:true,version:'adaptive-v2-indicators',start,assets:{},volumeHistory:[]};
 const ctx=context('SOXL',at,101.9);
 const client={async get(path,args){
  if(path==='candles')return{candles:Array.from({length:20},(_,i)=>{
   const c=args.symbol==='SOXL'?100+i*.1:100;
   return {timestamp:new Date(start+(i+1)*MIN).toISOString(),currency:'USD',openPrice:c-.05,highPrice:c+.04,lowPrice:c-.8,closePrice:c,volume:i>=15?160000:100000};
  })};
  if(path==='stocks/all')return[{symbol:'AAPL',name:'Apple',securityType:'STOCK'}];
  if(path==='rankings')return{rankedAt:new Date(at).toISOString(),rankings:[{symbol:'SOXL',currency:'USD'}]};
  if(path==='stocks')return[{symbol:'SOXL',name:'SOXL',currency:'USD',securityType:'ETF',leverageFactor:3,status:'ACTIVE'}];
  if(path==='prices')return[{symbol:'SOXL',timestamp:new Date(at).toISOString(),lastPrice:101.9,currency:'USD'}];
  if(path.endsWith('/warnings'))return[];
  throw Error(path);
 }};
 {
  const copy=structuredClone(s),bar=at+60000,time=bar+6000;
  const input=context('SOXL',time,101.9,1400,true);
  const code='SOXL';
  const options={date,now:time,start,end,quotes:input.quotes};
  const minuteClient={async get(path,args){
   const result=await client.get(path,args);
   if(path==='candles')for(const c of result.candles)c.timestamp=new Date(Date.parse(c.timestamp)+60000).toISOString();
   if(path==='prices')for(const q of result)q.timestamp=new Date(time).toISOString();
   if(path==='rankings')result.rankedAt=new Date(time).toISOString();
   if(path==='price-limits')result.timestamp=new Date(time).toISOString();
   return result;
  }};
  const before=structuredClone(copy.scalpLedger);
  assert.equal(await prepareMainMinute(copy,minuteClient,{...options,now:at+6000}),null);
  t.mock.timers.setTime(time);
  const minuteEntry=await prepareMainMinute(copy,minuteClient,options);
  assert.equal(minuteEntry,bar,copy.tacticalIntraday.status);
  assert.equal(await prepareMainMinute(copy,minuteClient,options),null);
  const run=(state,entry)=>executeUs(state,{...input,minuteEntry:entry});
  assert.ok(!run(structuredClone(copy),null).some(x=>x.symbol===code));
  assert.ok(run(copy,minuteEntry).some(x=>x.symbol===code&&x.side==='BUY'),JSON.stringify(copy.tacticalIntraday.decisions.at(-1)));
  assert.equal(copy.tacticalIntraday.lastEntryCheck.consumed,true);
  assert.equal(run(copy,minuteEntry).length,0);
  assert.deepEqual(copy.scalpLedger.trades,before.trades);
  assert.deepEqual(copy.scalpLedger.tacticalIntraday.signals,before.tacticalIntraday.signals);
  t.mock.timers.setTime(at);
 }
 await prepareTacticalScan(s,{date},client,{now:at,start,end,quotes:ctx.quotes});
 splitSignals(s,at);
 assert.ok(!s.scalpLedger.tacticalIntraday.signals.SOXL);
 assert.equal(s.tacticalIntraday.signals.SOXL?.factor,3,s.tacticalIntraday.status);
 const fills=executeUs(s,ctx),buy=fills.find(t=>t.symbol==='SOXL');
 assert.ok(Math.abs(buy?.priceUsd-101.91)<1e-8,JSON.stringify(s.tacticalIntraday.decisions.at(-1)));
 assert.ok(buy.costs.fxSpread>0);assert.ok(buy.tacticalIntraday.leveraged);
 const p=s.positions.find(x=>x.symbol==='SOXL');
 p.tacticalIntraday.momentum5={deadline:at+5*MIN,high:102.4,failed:false};
 assert.equal(executeUs(s,context('SOXL',end-4*MIN,102,1400,true)).length,0);
 p.entryTime-=86400000;
 assert.equal(executeUs(s,context('SOXL',end-3*MIN,102,1400,true)).length,0);
 assert.ok(executeUs(s,context('SOXL',end-2*MIN,95,1400,true)).some(t=>t.symbol==='SOXL'&&t.reason.includes('손절')));
});

test('US delayed allocation uses the stored won mark once and permits fresh stock execution',()=>{
 const {s,symbol}=tactical(),ctx=context(symbol),budget=tacticalCash(s,ctx.quotes,now);
 ctx.quotes.delete('SPY');
 assert.equal(tacticalCash(s,ctx.quotes,now),budget);
 const fills=executeUs(s,ctx);
 assert.ok(fills.some(x=>x.symbol===symbol&&x.side==='BUY'&&x.cashAmount<=budget));
 assert.ok(!fills.some(x=>x.symbol==='SPY'));
});

import {minuteScalp,prepareMainMinute} from '../server/scalp-ledger.mjs';
for(const mode of ['flat','expired FX','loss'])test('minute scalp '+mode,async t=>{
 const {s,symbol}=tactical();activatePair(s,now);const l=s.scalpLedger;
 splitSignals(s,now);
 const at=now+20000;
 t.mock.timers.enable({apis:['Date'],now:at});
 const ctx=context(symbol,at,100);
 l.tacticalIntraday.market={start,confirmed:false,direction:null,time:at};
 s.liquiditySnapshot.start=start;
 s.universe={date,stocks:[{symbol,name:'test',type:'주식'}]};
 s.adaptiveStrategy.readBudget={bucket:Math.floor(at/300000),used:7};
 if(mode==='loss')l.trades.push({symbol,side:'SELL',realized:-1,time:at-180000});
 const before=structuredClone([s.positions,s.trades,s.cash,s.tacticalIntraday]);
 let reads=0;
 const client={async get(path){
  if(path==='candles'){
   reads++;
   return {candles:Array.from({length:60},(_,i)=>{
    const c=10000-(59-i)*4-(i%2?0:12);
    return {currency:'USD',timestamp:new Date(start+(i+1)*60000).toISOString(),openPrice:(c-10)/100,highPrice:(c+5)/100,lowPrice:(c-30)/100,closePrice:c/100,volume:200000};
   })};
  }
  if(path.endsWith('warnings'))return [];
  if(path==='orderbook')return ctx.books.get(symbol);
  throw Error(path);
 }};
 const run=()=>minuteScalp(s,client,{date,market:'US',start,end,now:at,fx:mode==='expired FX'?{...ctx.fx,until:at}:ctx.fx,load:async()=>ctx.quotes,peer:async()=>({scalpLedger:{started:now,delta:0,positions:[],paperOrders:[]}})});
 await run();await run();
 assert.equal(reads,mode==='loss'?0:1);
 assert.equal(l.trades.some(x=>x.side==='BUY'&&x.fxRate===1400),mode==='flat',JSON.stringify(l.tacticalIntraday.decisions.at(-1)));
 assert.deepEqual([s.positions,s.trades,s.cash,s.tacticalIntraday],before);
});

test('paired US scans all ranked stocks after legacy budget exhaustion and shares bars without main orders',async t=>{
 t.mock.timers.enable({apis:['Date'],now});
 const s=fixture();
 enableTactical(s,now);
 activatePair(s,now);
 s.adaptiveStrategy={enabled:true,version:'adaptive-v2-indicators',start,assets:{},volumeHistory:[],readBudget:{bucket:Math.floor(now/300000),used:12,startedAt:now}};
 const currency='USD',benchmark='SPY',price=100;
 s.regimeAllocation.assets={[benchmark]:[{close:price}]};
 const symbols=Array.from({length:31},(_,i)=>'A'+String(i));
 const calls=[],quotes=new Map();
 const client={async get(path,args){
  if(path==='stocks/all')return symbols.map(symbol=>({symbol,name:symbol,securityType:'STOCK'}));
  if(path==='rankings')return {rankedAt:new Date(now).toISOString(),rankings:symbols.map(symbol=>({symbol,currency}))};
  if(path==='prices')return symbols.map(symbol=>({symbol,currency,lastPrice:price,timestamp:new Date(now).toISOString()}));
  throw Error(path);
 },async rankedMinuteChart(symbol){
  calls.push(symbol);
  return {candles:Array.from({length:60},(_,i)=>({timestamp:new Date(start+(i+1)*60000).toISOString(),currency,
   openPrice:price,highPrice:price+1,lowPrice:price-1,closePrice:price+i%2*price*.0005,volume:1e6}))};
 }};
 await prepareTacticalScan(s,{date},client,{now,start,end,quotes});
 const a=s.tacticalIntraday;
 assert.equal(a.barScan.ready,30,JSON.stringify(a.barScan)+a.status);
 assert.equal(calls.length,31);
 assert.deepEqual(new Set(calls),new Set([benchmark,...symbols.slice(0,30)]));
 assert.equal(Object.keys(s.scalpLedger.tacticalIntraday.batchBars).length,30);
 assert.deepEqual(a.signals,{});
 splitSignals(s,now);
 const time=now+65000;
 t.mock.timers.setTime(time);
 const load=async()=>new Map(symbols.map(x=>[x,{price,time}]));
 const read={async get(path,{symbol}){
  assert.equal(path,'candles');
  const data=await client.rankedMinuteChart(symbol);
  for(const c of data.candles)c.timestamp=new Date(Date.parse(c.timestamp)+60000).toISOString();
  return data;
 }};
 await minuteScalp(s,read,{date,start,end,market:'US',now:time,load,observeOnly:true});
 assert.equal(s.adaptiveStrategy.assets[symbols[0]].indicators.barTime,now+60000);
 assert.equal(s.scalpLedger.trades.length,0);
 assert.deepEqual(a.signals,{});
 const close=end-30*60000;
 t.mock.timers.setTime(close);
 const closingClient={...client,async get(path,args){
  const result=await client.get(path,args);
  if(path==='rankings')result.rankedAt=new Date(close).toISOString();
  return result;
 },async rankedMinuteChart(symbol){
  const data=await client.rankedMinuteChart(symbol);
  for(const c of data.candles)c.timestamp=new Date(Date.parse(c.timestamp)+close-now).toISOString();
  return data;
 }};
 await prepareTacticalScan(s,{date},closingClient,{now:close,start,end,quotes});
 splitSignals(s,close);
 assert.equal(a.barScan.time,close);
 assert.equal(a.barScan.ready,30);
 assert.match(a.status,/신규 진입 종료/);
 assert.deepEqual(a.signals,{});
 assert.deepEqual(s.scalpLedger.tacticalIntraday.signals,{});
});

import {reviewAllocationMinute} from '../server/regime-scan.mjs';
test('US allocation addition needs consecutive minutes and 10 minutes from last fill',async t=>{
 const {s}=tactical();
 activatePair(s,now);
 const symbol='SPY',base=100,price=base*1.02;
 const p=s.positions.find(x=>x.symbol===symbol),a=s.regimeAllocation;
 const initial=p.quantity;
 t.mock.timers.enable({apis:['Date'],now});
 async function check(n,missing=false){
  const bar=now+n*60000,time=bar+6000;
  t.mock.timers.setTime(time);
  const ctx=context('SPY',time,price,1400,true);
  ctx.fx??={rate:1,from:time-1000,until:time+60000};
  ctx.quotes.set(symbol,{price,time:missing?time-95000:time});
  const book=ctx.books.get(symbol);
  book.asks[0].price=price*1.0005;book.bids[0].price=price*.9995;
  const m={status:'ready',asOf:time,barTime:bar,close:price,previousClose:base*1.01,rsi14:60,previousRsi14:55,
    ema9:base*1.01,ema21:base*1.005,emaSlopePct:.1,macd:{histogram:.2,previousHistogram:.1},
    bollinger:{previousLower:base*.98,lower:base*.98,percentB:.6},atrPct:.5,atr14:base*.005,adx14:30,plusDI:30,minusDI:10,
    stochastic:{k:60,previousK:50,d:55},vwap:base*1.008,rvol:1.2,obvPressure:.5};
  Object.assign(s.adaptiveStrategy,{version:'adaptive-v2-indicators',regime:'UP',at:time,assets:{[symbol]:{at:time,indicators:m}}});
  const client={get(){throw Error('duplicate chart read')}};
  const count=s.stagedEntryReviews?.length??0;
  for(const monitor of [true,false])await reviewAllocationMinute(s,client,{...ctx,monitor});
  assert.equal(s.stagedEntryReviews.length,count+1);
  return ctx;
 }
 await check(8);await check(9);
 assert.equal(a.stageApprovals[symbol],null);
 await check(10,true);await check(11);
 assert.equal(a.stageApprovals[symbol],null);
 await check(13);
 assert.equal(a.stageApprovals[symbol],null);
 const ctx=await check(14);
 assert.equal(a.stageApprovals[symbol]?.phase,'ADD',JSON.stringify(s.stagedEntryReviews.at(-1)));
 const fills=executeUs(s,ctx);
 assert.ok(fills.some(x=>x.symbol===symbol&&x.side==='BUY'));
 assert.ok(p.quantity>initial);
 assert.equal(p.stagedEntry.lastFillAt,ctx.now);
 await check(15);await check(16);
 assert.equal(a.stageApprovals[symbol],null);
});
