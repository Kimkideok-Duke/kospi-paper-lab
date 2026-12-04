import{test}from'node:test';import assert from'node:assert/strict';
import{reversalAssetDecision,filterReversalAssets,applyReversalAssetPolicy,REVERSAL_ASSET_VERSION}from'../server/reversal-assets.mjs';
import{upgradePaper,executePaper}from'../server/paper-model.mjs';import{initialState}from'../server/engine.mjs';
const date='2026-12-04',start=Date.parse(date+'T09:00:00+09:00'),now=start+120*60000;
test('bond, rate, cash and mixed bond ETFs are excluded before RSI; the same words never exclude company shares',()=>{
 const s={};for(const [symbol,name]of[['0046A0','TIGER 미국초단기(3개월이하)국채'],['B','KODEX CD금리액티브'],['C','TIGER 머니마켓액티브'],['D','KODEX 200미국채혼합'],['SGOV','SGOV'],['TLT','TLT'],['E','iShares Corporate Bond ETF']])assert.equal(reversalAssetDecision(s,{symbol,name,type:'ETF'}).category,'DEFENSIVE_ETF');
 assert.equal(reversalAssetDecision(s,{symbol:'COMPANY',name:'채권 관련 회사',type:'주식'}).allowed,true);
 for(const [symbol,name]of[['069500','KODEX 200'],['SPY','SPY'],['EQ','TIGER 반도체'],['SH','SH'],['114800','KODEX 인버스']])assert.equal(reversalAssetDecision(s,{symbol,name,type:'ETF'}).allowed,true);
 assert.equal(reversalAssetDecision(s,{symbol:'UNKNOWN',name:'XYZ',type:'ETF'}).category,'UNCLASSIFIED_ETF');
 assert.equal(reversalAssetDecision(s,{symbol:'MISSING_TYPE'}).allowed,false);
});
test('formal English metadata detects bond/cash funds behind short names; unknowns stay withheld and classification is date-scoped',async()=>{
 const s={calendar:{date,result:{today:{date}}}};let calls=0;
 const rows=[{symbol:'XYZ',name:'XYZ',type:'ETF'},{symbol:'STOCK',name:'company',type:'주식'},{symbol:'ZZZ',name:'ZZZ',type:'ETF'}];
 const client={async get(path,p){calls++;assert.equal(path,'stocks');return [{symbol:'XYZ',name:'XYZ',englishName:'Example Treasury Bond Fund'},{symbol:'ZZZ',name:'ZZZ',englishName:'Example Global Equity ETF'}];}};
 const allowed=await filterReversalAssets(s,client,rows,date,now);assert.deepEqual(allowed.map(s=>s.symbol),['STOCK','ZZZ']);assert.equal(allowed[1].assetEligibility.version,REVERSAL_ASSET_VERSION);
 assert.equal(s.reversalAssetStats.excluded,1);await filterReversalAssets(s,client,rows,date,now+1);assert.equal(calls,1);
 s.calendar.result.today.date='2026-12-07';assert.equal(reversalAssetDecision(s,rows[2]).allowed,false);
 assert.deepEqual(await filterReversalAssets(s,{get:async()=>{throw Error('offline');}},rows,'2026-12-07',now+2).then(x=>x.map(r=>r.symbol)),['STOCK']);
});
test('classification adds at most one forty-symbol batch and never treats missing metadata as permission',async()=>{
 const s={calendar:{date}},rows=Array.from({length:60},(_,i)=>({symbol:'U'+i,name:'U'+i,type:'ETF'}));let calls=0;
 const allowed=await filterReversalAssets(s,{get:async(path,p)=>{calls++;assert.equal(p.symbols.split(',').length,40);return [];}},rows,date,now);
 assert.equal(calls,1);assert.equal(allowed.length,0);assert.equal(s.reversalAssetStats.unclassified,60);
});
test('migration cancels only ineligible buy remnants while preserving holdings, cash, old fills and all sells',()=>{
 const s=upgradePaper(initialState(),'KR',now);delete s.reversalAssetPolicy;s.calendar={date};
 s.positions=[{symbol:'0046A0',name:'bond',quantity:2,price:100,entry:100}];s.trades=[{id:'old',symbol:'0046A0',quantity:2}];
 s.paperOrders=[{symbol:'0046A0',name:'bond',type:'ETF',side:'BUY',status:'PARTIAL_FILLED',quantity:10,filledQuantity:2},{symbol:'0046A0',side:'SELL',status:'PENDING'},{symbol:'SPY',name:'SPY',type:'ETF',side:'BUY',status:'PENDING'},{symbol:'SH',name:'SH',type:'ETF',side:'BUY',status:'PENDING',inverse:{version:'test'}}];
 const before=structuredClone({cash:s.cash,positions:s.positions,trades:s.trades}),v=s.versions.length;applyReversalAssetPolicy(s,'KR',now,true);
 assert.equal(s.paperOrders[0].status,'CANCELED');assert.equal(s.paperOrders[0].filledQuantity,2);assert.deepEqual(s.paperOrders.slice(1).map(o=>o.status),['PENDING','PENDING','PENDING']);
 assert.deepEqual({cash:s.cash,positions:s.positions,trades:s.trades},before);assert.equal(s.versions.length,v+1);applyReversalAssetPolicy(s,'KR',now+1,true);assert.equal(s.versions.length,v+1);
});
test('execution guard rejects direct bond candidates and unfilled buys without forcing held bonds out; their protective sells remain executable',()=>{
 const s=upgradePaper(initialState(),'KR',now);s.domesticReversal={enabled:true,assets:{}};s.calendar={date,result:{today:{date,integrated:{regularMarket:{startTime:new Date(start).toISOString(),endTime:new Date(start+380*60000).toISOString()}}}}};
 s.positions=[{symbol:'0046A0',name:'bond',type:'ETF',quantity:2,price:100,entry:100,entryPrice:100,costKrw:200,nativeCost:200,quoteTime:now,reversal:{stopPct:5,stopPrice:95,atr:5}}];s.cash=9999800;
 s.paperOrders=[{symbol:'0046A0',name:'bond',type:'ETF',side:'BUY',status:'PENDING',quantity:1,filledQuantity:0,createdAt:now,expiresAt:now+60000}];
 const context={market:'KR',now,regularStart:start,regularEnd:start+380*60000,quotes:new Map([['0046A0',{price:100,time:now}]]),books:new Map(),reasonFor:()=>null,candidates:[{symbol:'0046A0',name:'bond',type:'ETF',momentum:0,validPrice:()=>true,reason:'RSI 0'}]};
 executePaper(s,context);assert.equal(s.positions[0].quantity,2);assert.equal(s.trades.length,0);assert.equal(s.paperOrders[0].status,'CANCELED');
 const later=now+5000;executePaper(s,{...context,now:later,monitor:true,candidates:[],quotes:new Map([['0046A0',{price:94,time:later}]]),books:new Map([['0046A0',{currency:'KRW',timestamp:new Date(later).toISOString(),asks:[{price:'94.1',volume:'1000'}],bids:[{price:'94',volume:'1000'}]}]])});
 assert.equal(s.positions.length,0);assert.equal(s.trades[0].side,'SELL');assert.match(s.trades[0].reason,/손절/);
});
