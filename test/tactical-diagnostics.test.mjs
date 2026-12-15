import {test} from 'node:test';
import assert from 'node:assert/strict';
import {prepareTacticalScan,US_TACTICAL_VERSION,TACTICAL_ENTRY_POLICY} from '../server/tactical-intraday.mjs';

const date='2026-12-15',start=Date.parse(date+'T09:30:00-05:00'),now=start+60*60000,MIN=60000;
function series(shift=0){
 const candles=Array.from({length:60},(_,i)=>{const p=100+.025*i+.2*Math.sin(i*.9);return{timestamp:new Date(start+(i+1)*MIN+shift).toISOString(),currency:'USD',openPrice:p-.01,highPrice:p+.02,lowPrice:p-.02,closePrice:p,volume:i>54?2e6:1e6};});
 return {candles};
}
function fixture(mode){
 let shift=0;const calls=[];
 const state={cash:1e7,positions:[],trades:[],paperOrders:[],versions:[],regimeAllocation:{enabled:true,market:'US',assets:{SPY:[{close:105}]}},tacticalIntraday:{enabled:true,version:US_TACTICAL_VERSION,entryPolicy:TACTICAL_ENTRY_POLICY,date,signals:{},opening:{},usedSignals:{},market:null,decisions:[]},adaptiveStrategy:{enabled:true,version:'adaptive-v2-indicators',start,assets:{},volumeHistory:[]}};
 const client={async get(path,args){
  calls.push([path,args]);
  if(path==='candles'){
   const result=series(shift);
   if(args.symbol==='SPY')for(const b of result.candles){const hi=b.highPrice,lo=b.lowPrice;b.openPrice=205-b.openPrice;b.closePrice=205-b.closePrice;b.highPrice=205-lo;b.lowPrice=205-hi;}
   else if(mode==='gap')result.candles.splice(-3,1);
   else if(mode==='stale')for(const b of result.candles)b.timestamp=new Date(Date.parse(b.timestamp)-5*MIN).toISOString();
   else if(mode==='invalid')result.candles.at(-1).closePrice=0;
   return result;
  }
  if(path==='rankings')return {rankedAt:new Date(now+shift).toISOString(),rankings:[{symbol:'SH',currency:'USD'}]};
  if(path==='stocks')return [{symbol:'SH',name:'Short S&P500',status:'ACTIVE',currency:'USD',securityType:'ETF',leverageFactor:'-1'}];
  if(path==='prices')return [{symbol:'SH',currency:'USD',lastPrice:101,timestamp:new Date(now+shift).toISOString()}];
  if(path.endsWith('/warnings'))return [];
  throw Error('Unexpected endpoint '+path);
 }};
 return {state,client,calls,quotes:new Map(),setShift:v=>shift=v};
}
for(const mode of ['ready','gap','stale','invalid'])test('US inverse scan retains '+mode+' bar diagnostics without extra requests or account changes',async t=>{
 t.mock.timers.enable({apis:['Date'],now});
 const f=fixture(mode),account=structuredClone({cash:f.state.cash,positions:f.state.positions,trades:f.state.trades,paperOrders:f.state.paperOrders,versions:f.state.versions});
 await prepareTacticalScan(f.state,{date},f.client,{now,start,end:start+390*MIN,quotes:f.quotes});
 f.setShift(5*MIN);t.mock.timers.setTime(now+5*MIN);
 await prepareTacticalScan(f.state,{date},f.client,{now:now+5*MIN,start,end:start+390*MIN,quotes:f.quotes});
 const d=f.state.tacticalIntraday.decisions.at(-1);
 assert.equal(d.symbol,'SH');assert.equal(d.phase,'signal');
 assert.deepEqual({cash:f.state.cash,positions:f.state.positions,trades:f.state.trades,paperOrders:f.state.paperOrders,versions:f.state.versions},account);
 assert.equal(f.calls.filter(([p])=>p==='candles').length,4);
 assert.ok(f.calls.every(([p])=>['candles','rankings','stocks','prices','stocks/SH/warnings'].includes(p)));
 if(mode==='ready'){assert.equal(d.indicatorStatus,'ready');assert.equal(d.indicatorReason,null);assert.equal(d.completedBars,60);assert.equal(d.receivedBars,60);assert.equal(d.latestCompletedBar,now+5*MIN);}
 else if(mode==='invalid'){assert.equal(d.indicatorStatus,'invalid');assert.equal(d.indicatorReason,'OHLCV 검증 실패');assert.equal(d.completedBars,null);assert.equal(d.receivedBars,0);assert.equal(d.latestCompletedBar,null);}
 else {assert.equal(d.indicatorStatus,'insufficient');assert.match(d.indicatorReason,/연속 완료/);assert.equal(d.completedBars,mode==='gap'?2:60);assert.equal(d.receivedBars,mode==='gap'?59:60);assert.equal(d.latestCompletedBar,mode==='gap'?now+5*MIN:now);}
 if(mode!=='ready')assert.equal(f.state.tacticalIntraday.signals.SH,undefined);
});
