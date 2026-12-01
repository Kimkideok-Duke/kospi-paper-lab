import {test} from 'node:test';import assert from 'node:assert/strict';
import {krPreSession,krTradeWindow} from '../server/kr-sessions.mjs';
import {usTradeSessions,usTradeWindow} from '../server/us-sessions.mjs';
import {initialState,execute,slotFor} from '../server/engine.mjs';
import {initialUsState,usLocalTime,usSlots,usSlotFor,executeUs,usDate} from '../server/us-engine.mjs';
import {upgradePaper} from '../server/paper-model.mjs';
import {rememberSession,recordReviewEvidence} from '../server/daily-review.mjs';
import {activateDailyPolicy} from '../server/strategy-policy.mjs';
import {scanUs} from '../server/us-paper.mjs';
import {DatabaseSync} from 'node:sqlite';import {readFileSync} from 'node:fs';
import '../scripts/build.mjs';
const {default:app,runMonitor}=await import('../dist/server/index.js');
const date='2026-12-02',kr=t=>Date.parse(date+'T'+t+':00+09:00'),us=t=>usLocalTime(date,t),iso=t=>new Date(t).toISOString();
const kd={date,integrated:{preMarket:{startTime:iso(kr('08:00')),singlePriceAuctionStartTime:iso(kr('08:50')),endTime:iso(kr('09:00'))},regularMarket:{startTime:iso(kr('09:00')),singlePriceAuctionStartTime:iso(kr('15:20')),endTime:iso(kr('15:30'))},afterMarket:{startTime:iso(kr('15:30')),singlePriceAuctionEndTime:iso(kr('15:40')),endTime:iso(kr('20:00'))}}};
const ud={date,dayMarket:{startTime:iso(us('00:00')),endTime:iso(us('03:00'))},preMarket:{startTime:iso(us('04:00')),endTime:iso(us('09:30'))},regularMarket:{startTime:iso(us('09:30')),endTime:iso(us('16:00'))},afterMarket:{startTime:iso(us('16:00')),endTime:iso(us('19:50'))}};
test('KR pre continuous session excludes opening auction and unsupported calendar details; scheduler begins at eight',()=>{
  assert.equal(krTradeWindow(kd,kr('08:00')).kind,'NXT_PRE');assert.equal(krTradeWindow(kd,kr('08:49')).end,kr('08:50'));
  for(const t of ['07:59','08:50','08:59'])assert.equal(krTradeWindow(kd,kr(t)),null);
  assert.equal(krPreSession({...kd,integrated:{...kd.integrated,preMarket:{...kd.integrated.preMarket,singlePriceAuctionStartTime:null}}}),null);
  assert.equal(krTradeWindow(kd,kr('09:05')).riskStart,kr('08:00'));assert.equal(krTradeWindow(kd,kr('16:00')).riskStart,kr('08:00'));assert.equal(slotFor(kr('08:00')).hour,8);
});
test('US pre uses explicit local-day calendar and starts five-minute analysis without enabling day market',()=>{
  assert.equal(usTradeWindow(ud,us('04:00')).kind,'US_PRE');assert.equal(usTradeWindow(ud,us('09:29')).kind,'US_PRE');assert.equal(usTradeWindow(ud,us('02:00')),null);
  const slots=usSlots(ud);assert.equal(slots[0].time,us('04:00'));assert.equal(slots[1].time,us('04:05'));assert.equal(slots.filter(s=>s.opening)[0].time,us('09:33'));
  assert.equal(usSlotFor({today:ud},us('09:35')).sessionKind,'REGULAR');assert.equal(usSlotFor({today:ud},us('16:05')).riskSessionStart,us('04:00'));
  assert.equal(usTradeSessions({...ud,preMarket:{startTime:iso(us('04:00')),endTime:iso(us('10:00'))}})[0].kind,'REGULAR');
  assert.equal(usSlotFor({today:ud},us('03:59'),'manual'),null);
});
function ctx(market,now,price){const window=market==='KR'?krTradeWindow(kd,now):usTradeWindow(ud,now),symbol=market==='KR'?'005930':'AAPL',fx={rate:market==='KR'?1:1400,from:now-1000,until:now+60000};return {now,regularStart:window.start,regularEnd:window.end,riskSessionStart:window.riskStart,riskRegularStart:window.anchorStart,sessionKind:window.kind==='REGULAR'?null:window.kind,
  slot:{date,regularStart:window.start,regularEnd:window.end,riskSessionStart:window.riskStart,riskRegularStart:window.anchorStart,sessionKind:window.kind},allowedSymbols:new Set([symbol]),fx,quotes:new Map([[symbol,{time:now,price}]]),books:new Map([[symbol,{currency:market==='KR'?'KRW':'USD',timestamp:iso(now),asks:[{price:String(price),volume:'10000'}],bids:[{price:String(price-(market==='KR'?5:.05)),volume:'10000'}]}]])};}
for(const market of ['KR','US'])test(market+' pre keeps a migrated regular baseline and paused flag through pre, regular and after; fresh pre fills are tagged',()=>{
  const at=market==='KR'?kr:us,pre=at(market==='KR'?'08:10':'04:10'),regular=at(market==='KR'?'09:00':'09:30'),symbol=market==='KR'?'005930':'AAPL',price=market==='KR'?10000:100;
  const s=upgradePaper(market==='KR'?initialState():initialUsState(),market,pre),run=market==='KR'?execute:executeUs;s.cash=1000000;s.riskSession={start:regular,baseline:1000000,paused:true};
  const candidate={symbol,name:'test',type:'주식',momentum:.6,validPrice:()=>true,reason:'signal'};
  for(const now of [pre,at('10:00'),at('16:10')]){run(s,{...ctx(market,now,price),candidates:[candidate]});assert.equal(s.riskSession.baseline,1000000);assert.equal(s.riskSession.paused,true);assert.equal(s.paperOrders.filter(o=>o.side==='BUY').length,0);}
  assert.equal(s.riskSession.start,at(market==='KR'?'08:00':'04:00'));
  const buying=upgradePaper(market==='KR'?initialState():initialUsState(),market,pre);buying.cash=1000000;run(buying,{...ctx(market,pre,price),candidates:[candidate]});const fills=run(buying,{...ctx(market,pre+5000,price*.9975),monitor:true});assert.ok(fills.length);assert.equal(fills[0].sessionKind,market==='KR'?'NXT_PRE':'US_PRE');assert.equal(fills[0].priceSource,market==='KR'?'KRX_NXT_CONSOLIDATED':'TOSS_US_MARKET_DATA');assert.ok(buying.cash>=0);
  const stale=upgradePaper(market==='KR'?initialState():initialUsState(),market,pre),old=ctx(market,pre,price);old.quotes.get(symbol).time=pre-86400000;run(stale,{...old,candidates:[candidate]});assert.equal(stale.paperOrders.length,0);
});
for(const market of ['KR','US'])test(market+' pre is connected to server holding protection with shared auth, cached eligibility and no live orders',async t=>{
  const now=market==='KR'?kr('08:10'):us('04:10');t.mock.method(Date,'now',()=>now);const db=new DatabaseSync(':memory:');for(const name of ['0000_campaign.sql','0001_us_campaign.sql'])db.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));t.after(()=>db.close());
  const env={MARKETLAB_KEY:'01'.repeat(32),MARKETLAB_BATCH:true,collectEvents:async()=>({checkedAt:now,sources:[],items:[]}),DB:{prepare(sql){const s=db.prepare(sql),bind=(...p)=>({first:async()=>s.get(...p)??null,run:async()=>({meta:{changes:s.run(...p).changes}})});return{...bind(),bind};}}};
  let tokens=0;const reads=[];
  t.mock.method(globalThis,'fetch',async(input,options={})=>{const url=new URL(input);assert.equal(url.hostname,'openapi.tossinvest.com');assert.ok(!/\/orders(?:\/|$)/.test(url.pathname));if(url.pathname==='/oauth2/token'){tokens++;return Response.json({access_token:'fake-pre-token-'+market,expires_in:3600});}assert.ok(!options.method||options.method==='GET');const route=url.pathname.replace('/api/v1/','');reads.push(route);let result;const timestamp=iso(now),numeric=s=>/^\d/.test(s);
    if(route==='prices')result=url.searchParams.get('symbols').split(',').map(symbol=>({symbol,currency:numeric(symbol)?'KRW':'USD',lastPrice:numeric(symbol)?'9200':'92',timestamp}));
    else if(route==='orderbook'){const isKr=numeric(url.searchParams.get('symbol'));result={currency:isKr?'KRW':'USD',timestamp,asks:[{price:isKr?'9200':'92',volume:'1000'}],bids:[{price:isKr?'9195':'91.95',volume:'1000'}]};}
    else if(route==='stocks')result=url.searchParams.get('symbols').split(',').map(symbol=>({symbol,status:'ACTIVE',currency:numeric(symbol)?'KRW':'USD',market:numeric(symbol)?'KOSPI':'NASDAQ',koreanMarketDetail:numeric(symbol)?{nxtSupported:true,nxtTradingSuspended:false,liquidationTrading:false}:null}));
    else if(route==='exchange-rate')result={baseCurrency:'USD',quoteCurrency:'KRW',midRate:'1400',validFrom:iso(now-1000),validUntil:iso(now+60000)};
    else if(route==='market-calendar/KR')result={today:kd};
    else if(route==='market-calendar/US'){const d=url.searchParams.get('date'),stamp=t=>iso(usLocalTime(d,t));result={today:{date:d,preMarket:{startTime:stamp('04:00'),endTime:stamp('09:30')},regularMarket:{startTime:stamp('09:30'),endTime:stamp('16:00')},afterMarket:{startTime:stamp('16:00'),endTime:stamp('19:50')}}};}
    else if(route==='market-indicators/prices')result=[{symbol:'KOSPI',lastPrice:'2500',timestamp}];else throw Error('Unexpected pre read '+route);return Response.json({result});
  });
  const connected=await app.fetch(new Request('https://example.test/api/connect',{method:'POST',headers:{origin:'https://example.test','content-type':'application/json','oai-authenticated-user-id':'test-owner'},body:JSON.stringify({id:'fake-pre-client',secret:'fake-pre-secret'})}),env);assert.equal(connected.status,200);
  const state=upgradePaper(market==='KR'?initialState():initialUsState(),market,now),symbol=market==='KR'?'005930':'AAPL',cost=market==='KR'?10000:140000,anchor=market==='KR'?kr('09:00'):us('09:30');state.cash=10000000-cost;state.positions=[{symbol,name:'test',type:'주식',quantity:1,entry:cost,entryPrice:market==='KR'?10000:100,entryUsd:100,price:cost,priceUsd:100,costKrw:cost,nativeCost:market==='KR'?10000:100,valueKrw:cost,quoteTime:now-100000}];state.riskSession={start:anchor,baseline:10000000,paused:false};
  const table=market==='KR'?'campaign':'us_campaign';if(market==='KR')db.prepare('UPDATE campaign SET state=? WHERE id=1').run(JSON.stringify(state));else db.prepare('INSERT INTO us_campaign(id,state) VALUES(1,?)').run(JSON.stringify(state));
  const result=await runMonitor(env,now),saved=JSON.parse(db.prepare('SELECT state FROM '+table+' WHERE id=1').get().state);assert.ok(result.every(r=>r.status!=='error'));assert.equal(saved.positions.length,0);assert.equal(saved.trades[0].side,'SELL');assert.equal(saved.trades[0].sessionKind,market==='KR'?'NXT_PRE':'US_PRE');assert.equal(saved.riskSession.baseline,10000000);assert.equal(saved.riskSession.start,market==='KR'?kr('08:00'):us('04:00'));assert.equal(saved.reviews?.[date],undefined);assert.equal(tokens,1);assert.ok(reads.includes('stocks'));
});
test('pre observations enter review evidence while regular-only chart bounds remain unchanged; daily policy can activate before pre trading',()=>{
  for(const market of ['KR','US']){const at=market==='KR'?kr:us,pre=at(market==='KR'?'08:10':'04:10'),regular=at(market==='KR'?'09:00':'09:30'),symbol=market==='KR'?'005930':'AAPL',s=upgradePaper(market==='KR'?initialState():initialUsState(),market,pre);
    s.calendar={date,result:{today:market==='KR'?kd:ud}};s.positions=[{symbol,quantity:1,price:10000,valueKrw:140000}];rememberSession(s,market);assert.equal(s.reviewSessions[date].start,regular);assert.equal(s.reviewSessions[date].tradingStart,at(market==='KR'?'08:00':'04:00'));
    recordReviewEvidence(s,market,new Map([[symbol,{time:pre,price:100}]]),{rate:1400},pre);assert.equal(s.reviewEvidence[date].points[0].time,pre);
    s.dailyPolicy={current:{minimumMomentumPct:.15,maximumSpreadPct:.65},pending:{sourceDate:'2026-12-01',after:{minimumMomentumPct:.2,maximumSpreadPct:.65},before:{minimumMomentumPct:.15,maximumSpreadPct:.65},reasons:['test']}};assert.equal(activateDailyPolicy(s,market,pre),true);
  }
});
test('US pre candidate analysis builds only internal limit orders from fresh pre-session signals and verified listings',async t=>{
  const now=us('04:10');t.mock.method(Date,'now',()=>now);const s=upgradePaper(initialUsState(),'US',now),paths=[];
  const client={missing:new Set(),async get(path,args={}){paths.push(path);assert.ok(!/orders|accounts|holdings/.test(path));
    if(path==='stocks/all')return args.market==='NASDAQ'?[{symbol:'AAPL',name:'Apple',securityType:'STOCK',isCommonShare:true}]:[];
    if(path==='stocks')return args.symbols.split(',').map(symbol=>({symbol,currency:'USD',status:'ACTIVE',market:'NASDAQ'}));
    if(path==='rankings')return{rankedAt:iso(now),rankings:[{symbol:'AAPL',currency:'USD',price:{basePrice:'99'},tradingAmount:'100000000'}]};
    if(path==='prices')return args.symbols.split(',').map(symbol=>({symbol,currency:'USD',lastPrice:'100',timestamp:iso(now)}));
    if(path==='exchange-rate')return{baseCurrency:'USD',quoteCurrency:'KRW',midRate:'1400',validFrom:iso(now-1000),validUntil:iso(now+60000)};
    if(path==='candles')return{candles:Array.from({length:11},(_,i)=>({timestamp:iso(now-i*60000),currency:'USD',openPrice:'99',highPrice:'100',lowPrice:'98',closePrice:String(100-i*.15),volume:'20000'}))};
    if(path==='orderbook')return{currency:'USD',timestamp:iso(now),asks:[{price:'100',volume:'10000'}],bids:[{price:'99.95',volume:'10000'}]};
    if(path.endsWith('/warnings'))return[];throw Error('Unexpected pre analysis '+path);
  }};
  const result=await scanUs(s,usSlotFor({today:ud},now),client,{today:ud});assert.equal(result.status,'ok');assert.equal(s.latest.sessionKind,'US_PRE');assert.ok(s.paperOrders.some(o=>o.side==='BUY'&&o.sessionKind==='US_PRE'));assert.ok(paths.includes('stocks'));assert.equal(s.trades.length,0);
});
