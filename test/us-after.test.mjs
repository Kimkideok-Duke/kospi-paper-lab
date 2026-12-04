import {test} from 'node:test';import assert from 'node:assert/strict';
import {usTradeSessions,usTradeWindow,usAfterEligibleSymbols} from '../server/us-sessions.mjs';
import {initialUsState,usSlots,usSlotFor,usLocalTime,executeUs} from '../server/us-engine.mjs';
import {upgradePaper} from '../server/paper-model.mjs';
import {rememberSession,syncDailyReviews} from '../server/daily-review.mjs';
import {collectClosingAudits,closingReview} from '../server/closing-audit.mjs';
import {DatabaseSync} from 'node:sqlite';import {readFileSync} from 'node:fs';
import '../scripts/build.mjs';
const {default:app,runMonitor}=await import('../dist/server/index.js');
const date='2026-12-01',at=t=>usLocalTime(date,t),iso=t=>new Date(at(t)).toISOString();
const day={date,regularMarket:{startTime:iso('09:30'),endTime:iso('16:00')},afterMarket:{startTime:iso('16:00'),endTime:iso('19:50')}};
test('US after sessions follow explicit calendar times, include five-minute slots and only final closing review; pre/day/unknown sessions stay off',()=>{
  assert.equal(usTradeWindow(day,at('16:00')).kind,'US_AFTER');assert.equal(usTradeWindow(day,at('19:49')).end,at('19:50'));
  for(const t of ['08:00','09:29','19:50','20:00'])assert.equal(usTradeWindow(day,at(t)),null);
  assert.equal(usTradeSessions({...day,afterMarket:null}).length,1);assert.deepEqual(usTradeSessions({...day,regularMarket:null}),[]);
  assert.equal(usTradeSessions({...day,afterMarket:{startTime:iso('15:00'),endTime:iso('19:50')}}).length,1);
  const slots=usSlots(day);assert.equal(slots.filter(s=>s.review).length,1);assert.equal(slots.at(-1).time,at('19:50'));
  assert.equal(usSlotFor({today:day},at('16:00')).sessionKind,'US_AFTER');assert.equal(usSlotFor({today:day},at('16:05')).time,at('16:05'));
  assert.equal(usSlotFor({today:day},at('16:10'),'manual').riskSessionStart,at('09:30'));assert.equal(usSlotFor({today:day},at('19:51'),'manual'),null);
  const early={date:'2026-11-27',regularMarket:{startTime:'2026-11-27T09:30:00-05:00',endTime:'2026-11-27T13:00:00-05:00'},afterMarket:{startTime:'2026-11-27T13:00:00-05:00',endTime:'2026-11-27T17:00:00-05:00'}};
  assert.equal(usSlots(early).at(-1).time,Date.parse(early.afterMarket.endTime));
  const summer={date:'2026-12-01',regularMarket:{startTime:iso('09:30'),endTime:iso('16:00')},afterMarket:{startTime:iso('16:15'),endTime:iso('19:00')}};
  assert.equal(usTradeWindow(summer,at('16:10')),null);assert.equal(usTradeWindow(summer,at('16:15')).kind,'US_AFTER');
});
test('US after eligibility verifies USD ACTIVE supported listings, is cached, bounded and fails closed',async()=>{
  const state=initialUsState();let calls=0;const client={async get(path,{symbols}){calls++;assert.equal(path,'stocks');assert.ok(symbols.split(',').length<=200);return symbols.split(',').filter(s=>s!=='MISSING').map(symbol=>({symbol,currency:symbol==='KR'?'KRW':'USD',status:symbol==='HALT'?'INACTIVE':'ACTIVE',market:'NASDAQ'}));}};
  assert.deepEqual(await usAfterEligibleSymbols(state,client,['AAPL','KR','HALT','MISSING'],at('16:10')),['AAPL']);
  await usAfterEligibleSymbols(state,client,['AAPL'],at('16:10')+5000);assert.equal(calls,1);
  await usAfterEligibleSymbols(state,client,['AAPL'],at('16:11'));assert.equal(calls,2);
  await assert.rejects(usAfterEligibleSymbols(state,{get:async()=>null},['NEW'],at('16:11')));
});
function context(now,price=100){return{now,slot:{date,regularStart:at('16:00'),regularEnd:at('19:50'),riskSessionStart:at('09:30'),sessionKind:'US_AFTER'},
  allowedSymbols:new Set(['AAPL']),fx:{rate:1400,from:now-1000,until:now+60000},quotes:new Map([['AAPL',{time:now,price}]]),
  books:new Map([['AAPL',{currency:'USD',timestamp:new Date(now).toISOString(),asks:[{price:String(price),volume:'10000'}],bids:[{price:String(price-.05),volume:'10000'}]}]])};}
const candidate={symbol:'AAPL',name:'Apple',type:'주식',momentum:.6,validPrice:()=>true,reason:'signal'};
test('US after paper buys/sells use fresh USD books/FX and preserve the regular loss baseline; unsupported/stale/paused requests cannot buy',()=>{
  const now=at('16:10'),s=upgradePaper(initialUsState(),'US',at('09:30'));s.cash=1000000;s.riskSession={start:at('09:30'),baseline:1000000,paused:false};
  executeUs(s,{...context(now),candidates:[candidate,{...candidate,symbol:'NO'}]});assert.equal(s.paperOrders.filter(o=>o.side==='BUY').length,1);
  const fills=executeUs(s,{...context(now+5000,99.75),monitor:true});assert.ok(fills.length);assert.equal(fills[0].sessionKind,'US_AFTER');assert.equal(fills[0].fxRate,1400);assert.ok(s.cash>=0);assert.equal(s.riskSession.start,at('09:30'));assert.equal(s.riskSession.baseline,1000000);
  const sell=executeUs(s,{...context(now+10000,90),monitor:true});assert.equal(sell[0].side,'SELL');assert.equal(sell[0].sessionKind,'US_AFTER');
  const paused=upgradePaper(initialUsState(),'US',at('09:30'));paused.riskSession={start:at('09:30'),baseline:10000000,paused:true};executeUs(paused,{...context(now),candidates:[candidate]});assert.equal(paused.paperOrders.length,1);assert.equal(paused.riskSession.paused,false);
  const stale=upgradePaper(initialUsState(),'US',at('09:30')),ctx=context(now);ctx.quotes.get('AAPL').time=at('15:59');executeUs(stale,{...ctx,candidates:[candidate]});assert.equal(stale.paperOrders.length,0);
  assert.deepEqual(executeUs(stale,{...context(now),allowedSymbols:undefined,candidates:[candidate]}),[]);
});
test('daily review waits until US after close, includes its ledger, and official regular daily candles cannot overwrite after-hour equity',async()=>{
  const s=upgradePaper(initialUsState(),'US',at('09:30'));s.calendar={date,result:{today:day}};s.trades=[{id:'1',symbol:'AAPL',name:'Apple',time:at('17:00'),side:'BUY',quantity:1,amount:140000,cashAmount:140280,price:140000,priceUsd:100,fxRate:1400,reason:'after'}];
  s.positions=[{symbol:'AAPL',quantity:1,priceUsd:100,valueKrw:140000}];s.daily=[{date,open:10000000,close:9999720,time:at('19:49')}];
  const trades=structuredClone(s.trades);rememberSession(s,'US');assert.equal(s.reviewSessions[date].end,at('16:00'));assert.equal(s.reviewSessions[date].tradingEnd,at('19:50'));
  syncDailyReviews(s,'US',at('18:00'));assert.equal(s.reviews[date],undefined);syncDailyReviews(s,'US',at('19:51'));assert.equal(s.reviews[date].summary.fillCount,1);assert.equal(s.reviews[date].sessionEnd,at('19:50'));
  await collectClosingAudits(s,'US',{get:async()=>({candles:[{timestamp:date+'T00:00:00-05:00',currency:'USD',closePrice:'999'}]})},at('19:51'));
  assert.equal(s.reviewCloseAudits[date].valuationStatus,'after-hours-reference');const report=closingReview(s,s.reviews[date]);assert.equal(report.summary.endingEquity,9999720);assert.ok(report.quality.some(q=>q.includes('애프터')));assert.deepEqual(s.trades,trades);
});
test('live server monitor wiring protects US after holdings with shared authentication and no real order calls',async t=>{
  const now=at('16:10');t.mock.method(Date,'now',()=>now);
  const db=new DatabaseSync(':memory:');db.exec(readFileSync(new URL('../drizzle/0000_campaign.sql',import.meta.url),'utf8'));db.exec(readFileSync(new URL('../drizzle/0001_us_campaign.sql',import.meta.url),'utf8'));t.after(()=>db.close());
  const env={MARKETLAB_KEY:'01'.repeat(32),MARKETLAB_BATCH:true,collectEvents:async()=>({checkedAt:now,sources:[],items:[]}),DB:{prepare(sql){const s=db.prepare(sql),bind=(...p)=>({first:async()=>s.get(...p)??null,run:async()=>({meta:{changes:s.run(...p).changes}})});return{...bind(),bind};}}};
  let tokenCalls=0;const calls=[];
  t.mock.method(globalThis,'fetch',async(input,options={})=>{const url=new URL(input);assert.equal(url.hostname,'openapi.tossinvest.com');calls.push(url.pathname);assert.ok(!/\/orders(?:\/|$)/.test(url.pathname));
    if(url.pathname==='/oauth2/token'){tokenCalls++;return Response.json({access_token:'fake-after-token',expires_in:3600});}assert.ok(!options.method||options.method==='GET');
    const path=url.pathname.replace('/api/v1/',''),timestamp=new Date(now).toISOString();let result;
    if(path==='prices')result=url.searchParams.get('symbols').split(',').map(symbol=>({symbol,currency:/^\d/.test(symbol)?'KRW':'USD',lastPrice:/^\d/.test(symbol)?'10000':'92',timestamp}));
    else if(path==='stocks')result=url.searchParams.get('symbols').split(',').map(symbol=>({symbol,status:'ACTIVE',currency:'USD',market:'NASDAQ'}));
    else if(path==='orderbook')result={currency:'USD',timestamp,asks:[{price:'92',volume:'1000'}],bids:[{price:'91.95',volume:'1000'}]};
    else if(path==='exchange-rate')result={baseCurrency:'USD',quoteCurrency:'KRW',midRate:'1400',validFrom:new Date(now-1000).toISOString(),validUntil:new Date(now+60000).toISOString()};
    else if(path==='market-calendar/KR'){const d=url.searchParams.get('date');result={today:{date:d,integrated:{regularMarket:{startTime:d+'T09:00:00+09:00',endTime:d+'T15:30:00+09:00'}}}};}
    else if(path==='market-calendar/US')result={today:day};
    else throw Error('Unexpected after monitor read '+path);return Response.json({result});
  });
  const response=await app.fetch(new Request('https://example.test/api/connect',{method:'POST',headers:{origin:'https://example.test','content-type':'application/json','oai-authenticated-user-id':'test-owner'},body:JSON.stringify({id:'fake-after-client',secret:'fake-after-secret'})}),env);assert.equal(response.status,200);
  const state=upgradePaper(initialUsState(),'US',at('09:30'));state.calendar={date,result:{today:day}};state.cash=9860000;state.positions=[{symbol:'AAPL',name:'Apple',type:'주식',quantity:1,entry:140000,entryUsd:100,entryPrice:100,priceUsd:100,price:140000,costKrw:140000,nativeCost:100,valueKrw:140000,quoteTime:at('15:59')}];state.riskSession={start:at('09:30'),baseline:10000000,paused:false};
  db.prepare('INSERT INTO us_campaign(id,state) VALUES(1,?)').run(JSON.stringify(state));
  const result=await runMonitor(env,now),saved=JSON.parse(db.prepare('SELECT state FROM us_campaign WHERE id=1').get().state);assert.ok(result.some(r=>r.status==='ok'));assert.equal(saved.positions.length,0);assert.equal(saved.trades[0].side,'SELL');assert.equal(saved.trades[0].sessionKind,'US_AFTER');assert.equal(saved.riskSession.start,at('09:30'));assert.equal(saved.reviewSessions[date].tradingEnd,at('19:50'));assert.equal(saved.reviews?.[date],undefined);assert.equal(tokenCalls,1);assert.ok(calls.includes('/api/v1/stocks'));
});
