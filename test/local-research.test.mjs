import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,readdir,rename,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {scryptSync} from 'node:crypto';
import {createLocalResearch,researchRange} from '../server/local-research.mjs';
import {createMarketTransport} from '../server/market-transport.mjs';
import {createLocalHost} from '../server/local-host.mjs';
import {auditDownloadedCandles} from '../research/audit-candles.mjs';
import '../scripts/build.mjs';
const {readResearchData}=await import('../dist/server/index.js');
const now=()=>Date.parse('2026-11-27T12:00:00+09:00');
const range={start:'2026-05-01',end:'2026-11-26'};
const candle=time=>({timestamp:time,openPrice:'100',highPrice:'110',lowPrice:'90',closePrice:'101',volume:'3',currency:'KRW'});
async function fixture(t,readPage,options={}){const root=await mkdtemp(join(tmpdir(),'marketlab-research-'));const service=createLocalResearch({root,readPage,delay:()=>Promise.resolve(),now,concurrency:1,...options});t.after(async()=>{await service.close();assert.ok(root.startsWith(join(tmpdir(),'marketlab-research-')));await rm(root,{recursive:true,force:true});});return {root,service};}
async function settled(service,id='owner'){for(let i=0;i<200;i++){const state=await service.status(id);if(state.status!=='running')return state;await new Promise(r=>setTimeout(r,5));}throw Error('job did not settle');}

test('research refuses invalid, future and excessive ranges',()=>{
 for(const r of [{start:'2026-99-01',end:'2026-11-26'},{start:'2026-02-30',end:'2026-11-26'},{start:'2026-05-01',end:'2026-11-27'},{start:'2022-01-01',end:'2026-11-26'},{start:'2023-01-01',end:'2026-04-30'}])assert.throws(()=>researchRange(r.start,r.end,now()),e=>e.status===400);
 assert.equal(researchRange(range.start,range.end,now()).from,Date.parse('2026-05-01T00:00:00+09:00'));
 assert.equal(researchRange('2025-01-01','2026-04-30',now()).until,Date.parse('2026-04-30T23:59:59+09:00'));
});
test('a separate earlier range inherits the frozen universe, preserves legacy bytes and resumes its own cursor after restart',async t=>{
 const earlier={start:'2025-01-01',end:'2026-04-30'};let listings=0,earlierCalls=0;
 const {root,service}=await fixture(t,async(env,kind,p)=>{
  if(kind==='stocks'){listings++;return [{symbol:'005930',name:'Samsung',securityType:'STOCK'}];}
  if(p.before===new Date(researchRange(range.start,range.end,now()).until).toISOString())return {candles:[candle('2026-05-04T09:01:00+09:00')],nextBefore:null};
  earlierCalls++;
  if(earlierCalls===1)return {candles:[candle('2026-03-02T09:01:00+09:00')],nextBefore:'2026-03-02T09:01:00+09:00'};
  throw Object.assign(Error('auth'),{status:401});
 });
 await service.start('owner',{},range);await settled(service);
 const legacyManifest=await readFile(join(root,'research','manifest.json')),legacyPage=await readFile(join(root,'research','005930','00000.json.gz'));
 await service.start('owner',{},earlier);const paused=await settled(service);
 assert.equal(paused.pages,1);assert.equal(paused.errorStatus,401);assert.equal(listings,1);
 assert.equal(paused.universe,'inherited-current-KOSPI-not-historical');assert.deepEqual(paused.universeReference,{...range,createdAt:now()});
 assert.equal((await service.status('owner',range)).bars,1);
 await service.close();
 let cursor;
 const restarted=createLocalResearch({root,now,readPage:async(env,kind,p)=>{assert.equal(kind,'candles');cursor=p.before;return {candles:[candle('2025-01-02T09:01:00+09:00')],nextBefore:null};}});
 t.after(()=>restarted.close());
 assert.equal((await restarted.status('owner')).start,earlier.start);
 await restarted.start('owner',{},earlier);const done=await settled(restarted);
 assert.equal(done.pages,2,JSON.stringify(done));assert.equal(done.bars,2);assert.equal(cursor,'2026-03-02T09:01:00+09:00');assert.equal(done.datasets.length,2);
 assert.equal(done.datasets.find(d=>d.start===range.start).status,'finished',JSON.stringify(done.datasets));
 assert.deepEqual(await readFile(join(root,'research','manifest.json')),legacyManifest);
 assert.deepEqual(await readFile(join(root,'research','005930','00000.json.gz')),legacyPage);
 const page=JSON.parse(gunzipSync(await readFile(join(root,'research','ranges','2025-01-01_2026-04-30','005930','00001.json.gz'))));
 assert.equal(page.candles[0].timestamp,'2025-01-02T09:01:00+09:00');
 const other='12345678-1234-1234-1234-123456789012';assert.deepEqual((await restarted.status(other,earlier)).datasets,[]);
 await assert.rejects(()=>restarted.status('owner',{start:'../../owner',end:earlier.end}),e=>e.status===400);
});
test('different ranges still share one running collector per authenticated tenant',async t=>{
 let entered,release;const waiting=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);
 const {root,service}=await fixture(t,async(env,kind)=>{entered();await gate;return kind==='stocks'?[{symbol:'005930'}]:{candles:[],nextBefore:null};});
 await service.start('owner',{},range);await waiting;
 await assert.rejects(()=>service.start('owner',{}, {start:'2025-01-01',end:'2026-04-30'}),e=>e.status===409);
 release();await settled(service);
 assert.equal((await service.status('owner')).datasets.length,1);
 assert.equal((await readdir(join(root,'research'))).includes('ranges'),false);
});
test('temporary Windows checkpoint locks retry atomic replacement without repeating market reads',async t=>{
 let reads=0,locks=0;
 const {service}=await fixture(t,async(env,kind)=>{reads++;return kind==='stocks'?[{symbol:'005930'}]:{candles:[candle('2026-05-04T09:01:00+09:00')],nextBefore:null};},
  {renameFile:async(source,target)=>{if(target.endsWith('manifest.json')&&locks++===0)throw Object.assign(Error('locked'),{code:'EPERM'});return rename(source,target);}});
 await service.start('owner',{},range);const done=await settled(service);
 assert.equal(done.status,'finished');assert.equal(done.pages,1);assert.equal(reads,2);assert.ok(locks>1);
});
test('eight symbol workers overlap reads while every visible cursor has its own committed raw page',async t=>{
 let active=0,peak=0,releaseFirst;const firstWave=new Promise(resolve=>releaseFirst=resolve),counts=new Map(),symbols=['005930','000020','000040','000050','000070','000080','000087','0000D0','0000H0'];
 const {root,service}=await fixture(t,async(env,kind,p)=>{
  if(kind==='stocks')return symbols.map(symbol=>({symbol}));
  const count=counts.get(p.symbol)??0;counts.set(p.symbol,count+1);
  if(count){
   const checkpoint=JSON.parse(await readFile(join(root,'research','manifest.json'),'utf8'));
   assert.equal(checkpoint.currents[p.symbol].pages,1);assert.equal(checkpoint.currents[p.symbol].before,p.before);
   const raw=JSON.parse(gunzipSync(await readFile(join(root,'research',p.symbol,'00000.json.gz'))));assert.equal(raw.nextBefore,p.before);
  }
  active++;peak=Math.max(peak,active);if(active===8)releaseFirst();await firstWave;await new Promise(resolve=>setTimeout(resolve,8));active--;
  return {candles:[candle(count?'2026-05-04T09:01:00+09:00':'2026-10-01T09:01:00+09:00')],nextBefore:count?null:'2026-10-01T09:01:00+09:00'};
 },{concurrency:8});
 await service.start('owner',{},range);const done=await settled(service);
 assert.equal(done.status,'finished',JSON.stringify(done));assert.equal(done.pages,18);assert.equal(done.bars,18);
 assert.deepEqual(done.completed.sort(),[...symbols].sort());assert.deepEqual(done.currents,{});assert.equal(done.current,null);assert.equal(peak,8);
});
test('stopping four workers preserves all cursors and restart resumes each without overwriting committed pages',async t=>{
 const symbols=['005930','000020','000040','000050'];let entered,release,seconds=0;
 const waiting=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);
 const {root,service}=await fixture(t,async(env,kind,p)=>{
  if(kind==='stocks')return symbols.map(symbol=>({symbol}));
  if(p.before==='2026-10-01T09:01:00+09:00'){if(++seconds===4)entered();await gate;}
  return {candles:[candle('2026-10-01T09:01:00+09:00')],nextBefore:'2026-10-01T09:01:00+09:00'};
 },{concurrency:4});
 await service.start('owner',{},range);await waiting;service.stop('owner');release();const paused=await settled(service);
 assert.equal(paused.pages,4);assert.equal(Object.keys(paused.currents).length,4);
 const indexFile=join(root,'index.json');await writeFile(indexFile,JSON.stringify({bars:[]}));
 const audit=await auditDownloadedCandles(join(root,'research'),{indexFile});assert.equal(audit.checkedSymbols,4);assert.ok(audit.results.every(r=>r.pages===1&&r.status==='checked'));
 const originals=await Promise.all(symbols.map(symbol=>readFile(join(root,'research',symbol,'00000.json.gz'))));
 const resumed=[];
 const restarted=createLocalResearch({root,now,readPage:async(env,kind,p)=>{assert.equal(kind,'candles');resumed.push(p);return {candles:[candle('2026-05-04T09:01:00+09:00')],nextBefore:null};}});t.after(()=>restarted.close());
 await restarted.start('owner',{},range);const done=await settled(restarted);
 assert.equal(done.status,'finished');assert.equal(done.pages,8);assert.equal(done.bars,8);assert.equal(resumed.length,4);
 assert.ok(resumed.every(p=>p.before==='2026-10-01T09:01:00+09:00'));assert.deepEqual(done.completed.sort(),[...symbols].sort());
 for(let i=0;i<symbols.length;i++)assert.deepEqual(await readFile(join(root,'research',symbols[i],'00000.json.gz')),originals[i]);
});
test('invalid supplier pages cannot silently finish an uncollected symbol',async t=>{
 for(const response of [undefined,null,{}]){
  const {service}=await fixture(t,async(env,kind)=>kind==='stocks'?[{symbol:'005930'}]:response);
  await service.start('owner',{},range);const paused=await settled(service);
  assert.equal(paused.status,'paused');assert.equal(paused.errorStatus,502);assert.equal(paused.pages,0);assert.equal(paused.completed.length,0);
 }
});
test('one parallel authentication failure stops new work while other returned pages commit safely',async t=>{
 let entered;const waiting=new Promise(resolve=>entered=resolve),requests=[];
 const {service}=await fixture(t,async(env,kind,p)=>{
  if(kind==='stocks')return ['005930','000020','000040','000050','000070'].map(symbol=>({symbol}));
  return new Promise((resolve,reject)=>{requests.push({...p,resolve,reject});if(requests.length===4)entered();});
 },{concurrency:4});
 await service.start('owner',{},range);await waiting;
 requests[0].reject(Object.assign(Error('auth'),{status:401}));await new Promise(resolve=>setImmediate(resolve));
 for(const r of requests.slice(1))r.resolve({candles:[candle('2026-10-01T09:01:00+09:00')],nextBefore:'2026-10-01T09:01:00+09:00'});
 const paused=await settled(service);
 assert.equal(paused.status,'paused');assert.equal(paused.errorStatus,401);assert.equal(requests.length,4);assert.equal(paused.pages,3);
 assert.equal(Object.keys(paused.currents).length,4);assert.equal(paused.currents[requests[0].symbol].pages,0);
});
test('research stores raw pages, checkpoints and isolates tenants without modifying input environment',async t=>{
 const env={private:'unchanged'};let calls=0;
 const {root,service}=await fixture(t,async(scope,kind,p)=>{assert.equal(scope,env);calls++;return kind==='stocks'?{stocks:[{symbol:'005930'}]}:{candles:[candle('2026-05-04T09:01:00+09:00')],nextBefore:null};});
 await service.start('owner',env,range);const done=await settled(service);
 assert.equal(done.status,'finished');assert.equal(done.bars,1);assert.equal(done.universe,'current-KOSPI-not-historical');assert.deepEqual(done.completed,['005930']);assert.deepEqual(env,{private:'unchanged'});
 const raw=JSON.parse(gunzipSync(await readFile(join(root,'research','005930','00000.json.gz'))));assert.equal(raw.candles[0].closePrice,'101');
 const other='12345678-1234-1234-1234-123456789012';assert.equal((await service.status(other)).status,'idle');
 await service.start('owner',env,range);await settled(service);assert.equal(calls,2);
 assert.deepEqual((await readdir(root)).sort(),['research']);await assert.rejects(()=>service.status('../owner'),e=>e.status===400);
});
test('research delegates pacing to the shared chart queue and commits pages before advancing, even at reduced API limits',async t=>{
 for(const limit of [20,1]){
  let time=0;const sent=[],waits=[];
  const times=['2026-10-01T09:01:00+09:00','2026-09-01T09:01:00+09:00','2026-05-04T09:01:00+09:00'];
  const transport=createMarketTransport({now:()=>time,wallNow:()=>time,sleep:async ms=>{time+=ms;},fetchImpl:async url=>{
   const index=sent.length;
   assert.equal(url.pathname,'/api/v1/candles');
   assert.equal(url.searchParams.get('before'),index?times[index-1]:new Date(researchRange(range.start,range.end,now()).until).toISOString());
   if(index){
    const checkpoint=JSON.parse(await readFile(join(root,'research','manifest.json'),'utf8'));
    assert.equal(checkpoint.pages,index);assert.equal(checkpoint.current.before,times[index-1]);
    const raw=JSON.parse(gunzipSync(await readFile(join(root,'research','005930',String(index-1).padStart(5,'0')+'.json.gz'))));
    assert.equal(raw.candles[0].timestamp,times[index-1]);
   }
   sent.push(time);
   return Response.json({candles:[candle(times[index])],nextBefore:times[index+1]?times[index]:null},{headers:{'X-RateLimit-Limit':String(limit),'X-RateLimit-Remaining':String(limit-1),'X-RateLimit-Reset':'1'}});
  }});
  const {root,service}=await fixture(t,async(env,kind,p)=>kind==='stocks'?[{symbol:'005930'}]:transport.request('/api/v1/candles?'+new URLSearchParams(p)),{delay:async ms=>{waits.push(ms);}});
  await service.start('owner',{},range);const done=await settled(service);
  assert.equal(done.status,'finished');assert.equal(done.pages,3);assert.equal(done.bars,3);
  const gap=Math.ceil(1100/limit);assert.deepEqual(sent,[0,gap,gap*2]);assert.deepEqual(waits,[]);
 }
});

test('research rejects concurrent starts and resumes at failed page without double counting',async t=>{
 let failed=false;const requests=[];
 const {service}=await fixture(t,async(env,kind,p)=>{
  if(kind==='stocks')return [{symbol:'005930'}];requests.push(p.before);
  if(requests.length===1)return {candles:[candle('2026-10-01T09:01:00+09:00')],nextBefore:'2026-10-01T09:01:00+09:00'};
  if(!failed){failed=true;throw Object.assign(Error('auth'),{status:401});}
  return {candles:[candle('2026-05-04T09:01:00+09:00')],nextBefore:null};
 });
 const first=service.start('owner',{},range);await assert.rejects(()=>service.start('owner',{},range),e=>e.status===409);await first;
 const paused=await settled(service);assert.equal(paused.status,'paused');assert.equal(paused.pages,1);assert.equal(paused.errorStatus,401);
 await service.start('owner',{},range);const done=await settled(service);assert.equal(done.pages,2);assert.equal(done.bars,2);assert.equal(requests[1],requests[2]);
});
test('research marks missing stocks and repeated cursors without inventing completeness',async t=>{
 const {service}=await fixture(t,async(env,kind,p)=>{if(kind==='stocks')return [{symbol:'005930'},{symbol:'000001'}];if(p.symbol==='005930')throw Object.assign(Error('missing'),{status:404});return {candles:[candle('2026-10-01T09:01:00+09:00')],nextBefore:p.before};});
 await service.start('owner',{},range);const state=await settled(service);assert.equal(state.status,'paused');assert.equal(state.errorStatus,502);assert.equal(state.completed.length,0);assert.deepEqual(state.unavailable,[{symbol:'005930',status:404}]);assert.equal(state.pages,0);
});

test('persistent upstream server failure defers only that symbol, continues others and later resumes its saved cursor',async t=>{
 let recover=false;const requests=[];
 const {root,service}=await fixture(t,async(env,kind,p)=>{
  if(kind==='stocks')return [{symbol:'005930'},{symbol:'000020'}];requests.push({...p});
  if(p.symbol==='005930'&&p.before!== '2026-10-01T09:01:00+09:00')return {candles:[candle('2026-10-01T09:01:00+09:00')],nextBefore:'2026-10-01T09:01:00+09:00'};
  if(p.symbol==='005930'&&!recover)throw Object.assign(Error('upstream'),{status:500});
  return {candles:[candle('2026-05-04T09:01:00+09:00')],nextBefore:null};
 });
 await service.start('owner',{},range);const paused=await settled(service);
 assert.equal(paused.status,'paused');assert.deepEqual(paused.completed,['000020']);assert.equal(paused.pages,2);
 assert.equal(paused.deferred.length,1);assert.equal(paused.deferred[0].attempts,3);assert.equal(paused.deferred[0].progress.pages,1);
 assert.equal(requests.filter(p=>p.symbol==='005930').length,4);assert.equal(paused.unavailable.length,0);
 const savedFile=join(root,'research','005930','00000.json.gz'),original=await readFile(savedFile);
 recover=true;await service.start('owner',{},range);const done=await settled(service);
 assert.equal(done.status,'finished');assert.deepEqual(done.deferred,[]);assert.equal(done.pages,3);assert.equal(done.bars,3);
 assert.deepEqual(done.completed.sort(),['000020','005930']);assert.deepEqual(await readFile(savedFile),original);
 assert.equal(requests.at(-1).before,'2026-10-01T09:01:00+09:00');assert.equal(requests.filter(p=>p.symbol==='000020').length,1);
});

test('transient server errors retry with backoff but authentication and rate limits pause without symbol deferral',async t=>{
 let calls=0;const waits=[];
 const {service}=await fixture(t,async(env,kind)=>{
  if(kind==='stocks')return [{symbol:'005930'}];calls++;
  if(calls<3)throw Object.assign(Error('upstream'),{status:calls===1?502:504});
  return {candles:[candle('2026-05-04T09:01:00+09:00')],nextBefore:null};
 },{delay:async ms=>{waits.push(ms);}});
 await service.start('owner',{},range);const done=await settled(service);assert.equal(done.status,'finished');assert.equal(calls,3);assert.deepEqual(done.deferred,[]);assert.deepEqual(waits,[1000,2000]);
 for(const status of [401,403,429,503]){
  let attempted=0;const f=await fixture(t,async(env,kind)=>{if(kind==='stocks')return [{symbol:'005930'},{symbol:'000020'}];attempted++;throw Object.assign(Error('stop'),{status});});
  await f.service.start('owner',{},range);const paused=await settled(f.service);assert.equal(paused.status,'paused');assert.equal(paused.errorStatus,status);assert.equal(attempted,1);assert.deepEqual(paused.deferred,[]);
 }
});

test('stop during server-error backoff preserves the current page without retrying or deferring it',async t=>{
 let entered,release,calls=0;const waiting=new Promise(resolve=>{entered=resolve;}),gate=new Promise(resolve=>{release=resolve;});
 const {service}=await fixture(t,async(env,kind)=>{if(kind==='stocks')return [{symbol:'005930'}];calls++;throw Object.assign(Error('upstream'),{status:500});},
  {delay:async ms=>{if(ms===1000){entered();await gate;}}});
 await service.start('owner',{},range);await waiting;service.stop('owner');release();const paused=await settled(service);
 assert.equal(paused.status,'paused');assert.equal(calls,1);assert.equal(paused.pages,0);assert.equal(paused.current.pages,0);assert.deepEqual(paused.deferred,[]);
});

test('three consecutive symbols failing upstream open a circuit instead of querying the remaining universe',async t=>{
 const calls=[];const {service}=await fixture(t,async(env,kind,p)=>{
  if(kind==='stocks')return [{symbol:'005930'},{symbol:'000020'},{symbol:'000040'},{symbol:'000050'}];
  calls.push(p.symbol);throw Object.assign(Error('upstream'),{status:500});
 });
 await service.start('owner',{},range);const paused=await settled(service);
 assert.equal(paused.status,'paused');assert.equal(paused.pauseReason,'consecutive-upstream-errors');assert.equal(paused.deferred.length,3);
 assert.equal(calls.length,9);assert.equal(calls.includes('000050'),false);assert.equal(paused.completed.length,0);assert.equal(paused.pages,0);
});
test('research host requires session and same origin; ignores caller-selected tenant',async t=>{
 const root=await mkdtemp(join(tmpdir(),'marketlab-research-'));const password='test-research-password',salt='salt';
 const host=createLocalHost({root,masterKey:'ab'.repeat(32),baseEnv:{},app:{fetch:()=>new Response('unused')},ownerCredentials:{username:'owner',salt,passwordHash:scryptSync(password,salt,32).toString('hex')},researchRead:async()=>[]});
 t.after(async()=>{await host.close();assert.ok(root.startsWith(join(tmpdir(),'marketlab-research-')));await rm(root,{recursive:true,force:true});});
 const origin='http://localhost';const req=(path,options={})=>host.fetch(new Request(origin+path,options));
 assert.equal((await req('/api/research')).status,401);assert.equal((await req('/research')).status,303);
 const login=await req('/api/auth/login',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({username:'owner',password})});assert.equal(login.status,200);const cookie=login.headers.get('set-cookie').split(';')[0];
 assert.equal((await req('/api/research?user=other',{headers:{cookie}})).status,200);
 assert.equal((await req('/api/research?start=2025-01-01&end=2026-04-30',{headers:{cookie}})).status,200);
 assert.equal((await req('/api/research?start=../../owner&end=2026-04-30',{headers:{cookie}})).status,400);
 const post={method:'POST',headers:{cookie,origin:'https://evil.test','content-type':'application/json'},body:JSON.stringify({action:'start',...range})};assert.equal((await req('/api/research',post)).status,403);
 assert.equal((await req('/research',{headers:{cookie}})).status,200);
 assert.equal((await req('/api/research',{...post,headers:{...post.headers,origin},body:'{"action":"orders"}'})).status,400);
});

test('research reuses encrypted running token without token issuance or ledger writes',async t=>{
 const key='ab'.repeat(32),iv=new Uint8Array(12).fill(1),encode=new TextEncoder();
 const raw=Uint8Array.from(key.match(/../g),s=>parseInt(s,16));const aes=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt']);
 async function encrypted(token){const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encode.encode('toss:token')},aes,encode.encode(JSON.stringify(token)));return Buffer.from(iv).toString('base64')+'.'+Buffer.from(data).toString('base64');}
 let token=await encrypted({value:'fake-test-research-token',expires:Date.now()+3600000});let reads=0,calls=0;
 const env={MARKETLAB_KEY:key,DB:{prepare(sql){assert.equal(sql,'SELECT * FROM campaign WHERE id = 1');reads++;return {first:async()=>({secrets:'present',access_token:token})};}}};
 const original=globalThis.fetch;t.after(()=>globalThis.fetch=original);
 globalThis.fetch=async(url,options)=>{calls++;assert.equal(url.pathname,'/api/v1/candles');assert.equal(url.searchParams.get('symbol'),'0000A0');assert.equal(url.searchParams.get('adjusted'),'false');assert.equal(new Headers(options.headers).get('authorization'),'Bearer fake-test-research-token');return Response.json({result:{candles:[],nextBefore:null}});};
 assert.deepEqual(await readResearchData(env,'candles',{symbol:'0000A0',before:'2026-05-04T15:30:00+09:00'}),{candles:[],nextBefore:null});assert.equal(calls,1);
 token=await encrypted({value:'fake-test-research-token',expires:0});await assert.rejects(()=>readResearchData(env,'stocks'),e=>e.status===503);assert.equal(calls,1);assert.equal(reads,2);
});

test('local chart congestion reduces research readers and retries the same committed cursor',async t=>{
 const requests=[],waits=[];let failures=0;
 const {root,service}=await fixture(t,async(env,kind,p)=>{
  if(kind==='stocks')return [{symbol:'005930'}];requests.push(p.before);
  if(requests.length===1)return {candles:[candle('2026-10-01T09:01:00+09:00')],nextBefore:'2026-10-01T09:01:00+09:00'};
  const checkpoint=JSON.parse(await readFile(join(root,'research','manifest.json'),'utf8'));
  assert.equal(checkpoint.pages,1);assert.equal(checkpoint.currents['005930'].pages,1);
  const raw=JSON.parse(gunzipSync(await readFile(join(root,'research','005930','00000.json.gz'))));assert.equal(raw.nextBefore,p.before);
  if(failures++===0)throw Object.assign(Error('local queue'),{status:429,code:'chart-queue-timeout',retryAfter:2});
  return {candles:[candle('2026-05-04T09:01:00+09:00')],nextBefore:null};
 },{concurrency:8,delay:async ms=>waits.push(ms)});
 await service.start('owner',{},range);const done=await settled(service);
 assert.equal(done.status,'finished');assert.equal(done.pages,2);assert.equal(done.readConcurrency,4);assert.equal(done.queueRetries,1);
 assert.equal(requests[1],requests[2]);assert.equal(waits.reduce((a,b)=>a+b,0),2000);assert.deepEqual(done.deferred,[]);
});

test('persistent local congestion pauses after bounded retries without losing the cursor',async t=>{
 let calls=0;const waits=[];
 const {service}=await fixture(t,async(env,kind)=>{
  if(kind==='stocks')return [{symbol:'005930'}];calls++;
  throw Object.assign(Error('local queue'),{status:429,code:'chart-queue-timeout',retryAfter:1});
 },{concurrency:8,delay:async ms=>waits.push(ms)});
 await service.start('owner',{},range);const paused=await settled(service);
 assert.equal(paused.status,'paused');assert.equal(calls,4);assert.equal(paused.errorCode,'chart-queue-timeout');
 assert.equal(paused.pages,0);assert.equal(paused.currents['005930'].pages,0);assert.equal(paused.readConcurrency,1);
 assert.equal(paused.queueRetries,3);assert.equal(waits.reduce((a,b)=>a+b,0),3000);assert.deepEqual(paused.deferred,[]);
});

test('stopping during local congestion wait prevents retry and keeps the checkpoint',async t=>{
 let entered,release,calls=0;const waiting=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
 const {service}=await fixture(t,async(env,kind)=>{
  if(kind==='stocks')return [{symbol:'005930'}];calls++;
  throw Object.assign(Error('local queue'),{status:429,code:'chart-queue-timeout',retryAfter:20});
 },{delay:async()=>{entered();await gate;}});
 await service.start('owner',{},range);await waiting;service.stop('owner');release();const paused=await settled(service);
 assert.equal(paused.status,'paused');assert.equal(calls,1);assert.equal(paused.pages,0);assert.equal(paused.currents['005930'].pages,0);
});

test('eight research workers keep at most four new reads after local congestion',async t=>{
 const symbols=['005930','000020','000040','000050','000070','000080','000087','0000D0'];
 let entered=0,releaseWave,later=0,peakLater=0;const wave=new Promise(r=>releaseWave=r),counts=new Map();
 const {service}=await fixture(t,async(env,kind,p)=>{
  if(kind==='stocks')return symbols.map(symbol=>({symbol}));
  const count=(counts.get(p.symbol)??0)+1;counts.set(p.symbol,count);
  if(count===1){if(++entered===8)releaseWave();await wave;
   if(p.symbol==='005930')throw Object.assign(Error('local queue'),{status:429,code:'chart-queue-timeout',retryAfter:1});
   await new Promise(r=>setImmediate(r));
  }else{later++;peakLater=Math.max(peakLater,later);await new Promise(r=>setImmediate(r));later--;}
  return {candles:[candle(count===1||p.symbol==='005930'&&count===2?'2026-10-01T09:01:00+09:00':'2026-05-04T09:01:00+09:00')],
   nextBefore:count===1||p.symbol==='005930'&&count===2?'2026-10-01T09:01:00+09:00':null};
 },{concurrency:8});
 await service.start('owner',{},range);const done=await settled(service);
 assert.equal(done.status,'finished');assert.equal(done.pages,16);assert.equal(done.completed.length,8);
 assert.equal(done.readConcurrency,4);assert.ok(peakLater<=4);assert.equal(done.queueRetries,1);
});
