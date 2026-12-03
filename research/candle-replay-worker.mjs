import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import {runCandleBacktest,SCENARIOS} from './candle-backtest.mjs';

export async function runParallel(cache,{scenarios=SCENARIOS,keepTrace=false}={}) {
  const workers=[];
  try {
    return await Promise.all(scenarios.map(scenario=>new Promise((resolve,reject)=>{
      const worker=new Worker(new URL(import.meta.url),{execArgv:[],workerData:{kind:'candle-replay',cache,scenario,keepTrace}});workers.push(worker);let received=false;
      worker.on('message',m=>{if(m.result){received=true;resolve(m.result);}});
      worker.on('error',reject);worker.on('exit',code=>{if(code!==0||!received)reject(new Error('Candle replay worker exited without a result: '+code));});
    })));
  }finally {await Promise.all(workers.map(w=>w.terminate()));}
}
if(!isMainThread&&workerData?.kind==='candle-replay')runCandleBacktest(workerData.cache,{scenarios:[workerData.scenario],keepTrace:workerData.keepTrace}).then(([result])=>parentPort.postMessage({result})).catch(e=>{throw e;});
