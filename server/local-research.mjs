import { mkdir, readFile, writeFile, rename, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { normalizeCandle } from './chart-candles.mjs';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const fail = (status, message) => Object.assign(Error(message), { status });
export function researchRange(start, end, now = Date.now()) {
  if (![start, end].every(d => /^\d{4}-\d{2}-\d{2}$/.test(d ?? '') && Number.isFinite(Date.parse(d+'T00:00:00Z')) && new Date(d+'T00:00:00Z').toISOString().slice(0,10) === d)) throw fail(400, '날짜를 확인해 주세요.');
  const today = new Date(now + 9*3600000).toISOString().slice(0,10);
  if (start < '2022-11-23' || start > end || end >= today || Date.parse(end)-Date.parse(start) > 731*86400000) throw fail(400, '완료된 과거 날짜로 최대 2년을 선택해 주세요.');
  return { start, end, from: Date.parse(start+'T00:00:00+09:00'), until: Date.parse(end+'T23:59:59+09:00') };
}

// Local-only files are selected by the authenticated server identity, never a request path.
export function createLocalResearch({ root, readPage, delay = pause, now = () => Date.now(), renameFile = rename, concurrency = 8 }) {
  if(!Number.isInteger(concurrency)||concurrency<1||concurrency>8)throw Error('Research concurrency must be between 1 and 8');
  const running = new Map(), starting = new Set();
  async function replace(source,target){
    // Windows can briefly deny replacement while a progress reader closes its handle.
    // Retry the atomic rename only; never remove the last committed checkpoint.
    for(let attempt=0;;attempt++){
      try{return await renameFile(source,target);}catch(e){
        if(!['EPERM','EACCES','EBUSY'].includes(e.code)||attempt>=5)throw e;
        await pause(10*2**attempt);
      }
    }
  }
  function directory(id) {
    if (id !== 'owner' && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) throw fail(400, '계정을 확인해 주세요.');
    return join(root, ...(id === 'owner' ? [] : ['users', id]), 'research');
  }
  const sameRange=(a,b)=>a?.start===b?.start&&a?.end===b?.end;
  const rangeKey=range=>range.start+'_'+range.end;
  async function json(file) { try { return JSON.parse(await readFile(file,'utf8')); } catch (e) { if (e.code==='ENOENT') return null; throw e; } }
  async function saved(dir) { return json(join(dir,'manifest.json')); }
  async function rangeDirectory(id,range,legacy) {
    const base=directory(id);
    return !legacy||sameRange(legacy,range)?base:join(base,'ranges',rangeKey(range));
  }
  async function datasets(id) {
    const base=directory(id),legacy=await saved(base),all=legacy?[legacy]:[];
    let entries=[];try {entries=await readdir(join(base,'ranges'),{withFileTypes:true});}catch(e){if(e.code!=='ENOENT')throw e;}
    for(const entry of entries){
      if(!entry.isDirectory()||!/^\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}$/.test(entry.name))continue;
      const manifest=await saved(join(base,'ranges',entry.name));
      if(manifest&&rangeKey(manifest)===entry.name)all.push(manifest);
    }
    return all.map(m=>({start:m.start,end:m.end,status:running.get(id)&&sameRange(running.get(id).manifest,m)?'running':m.status==='running'?'interrupted':m.status,
      pages:m.pages,bars:m.bars,total:m.total,completedCount:m.completed?.length??0}));
  }
  async function status(id,options) {
    const base=directory(id);
    const range=options?researchRange(options.start,options.end,now()):null;
    const item=running.get(id);
    const ranges=await datasets(id);
    if(item&&(!range||sameRange(item.manifest,range))){
      const manifest=structuredClone(item.manifest);
      // A terminal result is resumable only after its final checkpoint has
      // committed and the running slot has been released.
      return {...manifest,...(manifest.status==='running'?{}:{status:'running',message:'마지막 진행 상태를 저장하고 있습니다.'}),datasets:ranges};
    }
    const legacy=await saved(base),selected=range??await json(join(base,'active-range.json'));
    // Validate saved selections too; neither a caller nor a damaged pointer can supply a path.
    if(selected)researchRange(selected.start,selected.end,now());
    const manifest=selected?await saved(await rangeDirectory(id,selected,legacy)):legacy;
    if(manifest?.status==='running') return {...manifest,status:'interrupted',message:'서버 재시작으로 중단되었습니다. 이어받기를 누르세요.',datasets:ranges};
    return {...(manifest??{status:'idle',message:'기존 연결로 과거 분봉을 수집합니다.'}),datasets:ranges};
  }
  async function start(id, env, options) {
    if(typeof readPage !== 'function') throw fail(503,'이 서버에서는 자료 수집을 사용할 수 없습니다.');
    if(running.has(id)||starting.has(id)) throw fail(409,'이미 수집 중입니다.');
    starting.add(id);
    try { return await begin(id,env,options); } finally {starting.delete(id);}
  }
  async function begin(id, env, options) {
    const range=researchRange(options.start,options.end,now());
    const base=directory(id),legacy=await saved(base);
    const dir=await rangeDirectory(id,range,legacy); await mkdir(dir,{recursive:true});
    const prior=await saved(dir);
    if(prior&&!sameRange(prior,range))throw fail(409,'저장된 수집 범위를 확인해 주세요.');
    const manifest=prior ?? {start:range.start,end:range.end,source:'Toss',universe:'current-KOSPI-not-historical',completed:[],unavailable:[],pages:0,bars:0,createdAt:now()};
    if(!prior&&legacy?.symbols?.length){
      manifest.symbols=structuredClone(legacy.symbols);manifest.stocks=structuredClone(legacy.stocks??[]);
      manifest.universe='inherited-current-KOSPI-not-historical';
      manifest.universeReference={start:legacy.start,end:legacy.end,createdAt:legacy.createdAt};
    }
    const selection=join(base,'active-range.json');
    await writeFile(selection+'.tmp',JSON.stringify({start:range.start,end:range.end}));await replace(selection+'.tmp',selection);
    manifest.deferred??=[];
    manifest.currents??={};
    if(manifest.current)manifest.currents[manifest.current.symbol]??=manifest.current;
    manifest.concurrency=concurrency;
    manifest.readConcurrency=Number.isInteger(manifest.readConcurrency)&&manifest.readConcurrency>=1?Math.min(concurrency,manifest.readConcurrency):concurrency;
    manifest.queueRetries??=0;
    manifest.status='running';delete manifest.errorStatus;delete manifest.errorCode;delete manifest.pauseReason;manifest.message='기존 API 연결을 확인하고 있습니다.';
    const item={manifest,stop:false};running.set(id,item);
    async function persist(){manifest.current=Object.values(manifest.currents)[0]??null;manifest.updatedAt=now();const file=join(dir,'manifest.json');await writeFile(file+'.tmp',JSON.stringify(manifest));await replace(file+'.tmp',file);}
    let writeTail=Promise.resolve();
    // All worker mutations/checkpoints commit in one order. A manifest can never
    // advance another worker's cursor before that worker's raw page is on disk.
    function commit(change=()=>{}){const operation=writeTail.then(async()=>{await change();await persist();});writeTail=operation.catch(()=>{});return operation;}
    item.task=(async()=>{
      try {
        await commit();
        if(!manifest.symbols){
          const listing=await readPage(env,'stocks');
          const stocks=Array.isArray(listing)?listing:listing?.stocks;
          if(!Array.isArray(stocks)||!stocks.length) throw fail(502,'종목 목록을 확인하지 못했습니다.');
          manifest.stocks=stocks.filter(s=>/^[A-Z0-9]{6}$/.test(s.symbol)).map(s=>({symbol:s.symbol,name:s.name,type:s.securityType}));
          manifest.symbols=[...new Set(manifest.stocks.map(s=>s.symbol))];
          manifest.symbols.sort((a,b)=>(a==='005930'?-1:b==='005930'?1:a.localeCompare(b)));
          if(!manifest.symbols.length) throw fail(502,'유효한 코스피 종목이 없습니다.');
        }
        manifest.total=manifest.symbols.length;
        let consecutiveFailures=0,fatal=null;
        const reads=new Set();
        async function readCandles(params){
          for(let retries=0;;){
            // Reduce only research admission after local congestion. Every actual
            // request still uses the shared transport and its learned API pacing.
            while(reads.size>=manifest.readConcurrency&&!item.stop&&!fatal)await Promise.race(reads);
            if(item.stop||fatal)return null;
            let release,error,result;
            const done=new Promise(resolve=>{release=resolve;});reads.add(done);
            try{result=await readPage(env,'candles',params);}catch(e){error=e;}
            finally{reads.delete(done);release();}
            if(!error)return result;
            if(error.status!==429||error.code!=='chart-queue-timeout'||retries>=3)throw error;
            retries++;
            await commit(()=>{
              manifest.readConcurrency=Math.max(1,Math.floor(manifest.readConcurrency/2));manifest.queueRetries++;
              manifest.message='공통 시세 대기열 혼잡으로 수집 동시 조회를 '+manifest.readConcurrency+'개로 줄였습니다. 저장 지점에서 자동 재시도합니다.';
            });
            const seconds=Number(error.retryAfter);
            let wait=Number.isFinite(seconds)&&seconds>0?Math.max(1000,Math.ceil(seconds*1000)):1000;
            // Stop/auth failures interrupt the wait; no cursor changes before success.
            while(wait>0&&!item.stop&&!fatal){const step=Math.min(wait,1000);await delay(step);wait-=step;}
          }
        }
        const pending=manifest.symbols.filter(symbol=>!manifest.completed.includes(symbol)&&!manifest.unavailable.some(s=>s.symbol===symbol));
        // Resume every interrupted cursor first, including the legacy single cursor.
        pending.sort((a,b)=>Number(!!manifest.currents[b])-Number(!!manifest.currents[a]));
        let position=0;
        async function collectSymbol(symbol){
          let progress=manifest.currents[symbol]??
            manifest.deferred.find(entry=>entry.symbol===symbol)?.progress??{symbol,before:new Date(range.until).toISOString(),pages:0,bars:0};
          await commit(()=>{manifest.currents[symbol]=progress;});
          const symbolDir=join(dir,symbol);await mkdir(symbolDir,{recursive:true});
          let finished=false;
          while(!item.stop&&!fatal&&!finished){
            // readPage shares the process-wide chart queue, which applies API
            // limits and response cooldowns. Commit each page before requesting
            // the next; an extra fixed sleep would duplicate that pacing.
            let page,deferred=false;
            for(let attempt=0;attempt<3&&!item.stop&&!fatal;attempt++){
              try { page=await readCandles({symbol,before:progress.before});consecutiveFailures=0;break; }
              catch(e){
                if(e.status===404){await commit(()=>{manifest.unavailable.push({symbol,status:404});});consecutiveFailures=0;finished=true;break;}
                // Only upstream server errors are isolated to a symbol. Authentication,
                // supplier rate limits, network failures and malformed candles still pause the job.
                if(![500,502,504].includes(e.status))throw e;
                if(attempt<2){
                  manifest.message=symbol+' 조회 오류: 잠시 후 재시도 '+(attempt+1)+'/2';
                  await delay(1000*2**attempt);
                }else{
                  await commit(()=>{
                    manifest.deferred=manifest.deferred.filter(entry=>entry.symbol!==symbol);
                    manifest.deferred.push({symbol,status:e.status,attempts:3,progress:structuredClone(progress),failedAt:now()});
                    delete manifest.currents[symbol];
                  });
                  deferred=true;
                }
              }
            }
            if(item.stop||finished||fatal&&!page&&!deferred)break;
            if(deferred){
              if(++consecutiveFailures>=3)throw Object.assign(fail(502,'연속 공급원 조회 오류'),{researchPauseReason:'consecutive-upstream-errors'});
              break;
            }
            if(!Array.isArray(page?.candles))throw fail(502,'분봉 응답을 확인하지 못했습니다.');
            const times=page.candles.map(c=>Date.parse(c.timestamp));
            if(times.some(t=>!Number.isFinite(t)||t>Date.parse(progress.before))||page.candles.some(c=>!normalizeCandle(c,'KRW')))throw fail(502,'분봉 시각·가격·통화를 확인하지 못했습니다.');
            const candles=page.candles.filter((c,i)=>times[i]>=range.from&&times[i]<=range.until);
            const next=page.nextBefore;
            const oldest=times.length?Math.min(...times):Infinity;
            finished=oldest<=range.from||!next;
            if(!finished&&(!times.length||!Number.isFinite(Date.parse(next))||Date.parse(next)>=Date.parse(progress.before)))throw fail(502,'과거 페이지가 진행되지 않아 중단했습니다.');
            // Save raw pages separately; inclusive boundary duplicates must be removed during import.
            await commit(async()=>{
              const file=join(symbolDir,String(progress.pages).padStart(5,'0')+'.json.gz');
              await writeFile(file+'.tmp',gzipSync(JSON.stringify({symbol,before:progress.before,nextBefore:next,checkedAt:now(),candles})));
              await replace(file+'.tmp',file);
              progress.pages++;progress.bars+=candles.length;manifest.pages++;manifest.bars+=candles.length;
              if(next)progress.before=next;
              manifest.message=symbol+' 과거 분봉 수집 중';
            });
          }
          if(finished){
            await commit(()=>{
              manifest.deferred=manifest.deferred.filter(entry=>entry.symbol!==symbol);
              if(!manifest.unavailable.some(s=>s.symbol===symbol))manifest.completed.push(symbol);
              delete manifest.currents[symbol];
            });
          }
        }
        async function worker(){
          while(!item.stop&&!fatal&&position<pending.length){
            const symbol=pending[position++];
            try{await collectSymbol(symbol);}catch(e){fatal??=e;}
          }
        }
        await Promise.all(Array.from({length:Math.min(concurrency,pending.length)},()=>worker()));
        if(fatal)throw fatal;
        manifest.status=item.stop||manifest.deferred.length?'paused':'finished';
        manifest.message=item.stop?'수집을 중단했습니다. 이어받기가 가능합니다.':manifest.deferred.length?
          '다른 종목의 조회를 마쳤습니다. 조회 오류로 보류한 '+manifest.deferred.length+'개 종목은 이어받기로 다시 확인해야 합니다.':
          '현재 코스피 목록의 과거 분봉 조회를 마쳤습니다. 당시 전체 종목·상장폐지 및 누락 검증은 별도입니다.';
      }catch(e){
        manifest.status='paused';manifest.errorStatus=e.status??null;manifest.errorCode=e.code??null;
        if(e.researchPauseReason){manifest.pauseReason=e.researchPauseReason;manifest.message='3개 종목의 조회가 연속 실패해 추가 요청을 중단했습니다. 공급원 상태를 확인한 뒤 이어받아 주세요.';}
        else if(e.code==='chart-queue-timeout')manifest.message='공통 시세 대기열 혼잡이 재시도 후에도 계속돼 중단했습니다. 저장 지점과 감속 설정을 보존했습니다. 잠시 후 이어받아 주세요.';
        else if(e.status===429)manifest.message='토스 API 요청 제한(429)으로 중단했습니다. 제한 대기 후 저장 지점에서 이어받아 주세요.';
        else manifest.message=[401,403,503].includes(e.status)?'기존 API 인증·연결을 확인한 뒤 이어받아 주세요.':'조회 오류로 중단했습니다. 저장한 페이지부터 이어받을 수 있습니다.';
      }
      finally {await commit();running.delete(id);}
    })();
    // Keep rejected filesystem writes from becoming an unhandled process rejection.
    item.task.catch(()=>{running.delete(id);});
    return structuredClone(manifest);
  }
  function stop(id){const item=running.get(id);if(item)item.stop=true;return {status:item?'stopping':'idle'};}
  return {start,status,stop, close(){if(!running.size)return;for(const item of running.values())item.stop=true;return Promise.allSettled([...running.values()].map(i=>i.task));}};
}
