// Only the local owner's existing paired simulation. No broker requests.
import {DatabaseSync,backup} from 'node:sqlite';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {BOX} from '../server/scalp-direction.mjs';
import {MODEL} from '../server/momentum-entry.mjs';
const root=join(process.env.LOCALAPPDATA,'MarketLab'),apply=process.argv.includes('--apply');
const db=new DatabaseSync(join(root,'campaign.sqlite'),{timeout:5000});
const tables=['campaign','us_campaign'];
const load=()=>tables.map(name=>JSON.parse(db.prepare('SELECT state FROM '+name+' WHERE id=1').get().state));
const core=s=>{
 const l=s.scalpLedger;
 return JSON.stringify([s.cash,s.positions,s.trades,s.paperOrders,l.started,l.positions,l.delta,l.usdFlow,l.costs,l.trades,l.gapTrial,l.paperOrders.filter(o=>o.side==='SELL')]);
};
if(apply){
 const path=join(root,'backups','scalp-box-'+Date.now());
 await mkdir(path,{recursive:true});await backup(db,join(path,'campaign.sqlite'));
}
for(let i=0;i<300;i++){
 db.exec('BEGIN IMMEDIATE');
 if(db.prepare('SELECT lock_until FROM campaign WHERE id=1').get().lock_until<=Date.now())break;
 db.exec('ROLLBACK');if(i===299)throw Error('Busy');
 await new Promise(r=>setTimeout(r,200));
}
try{
 const states=load(),now=Date.now();
 if(!states.every(s=>s.scalpLedger?.started&&s.scalpLedger.started===states[0].scalpLedger.started&&s.tacticalIntraday.model===MODEL))throw Error('Existing paired owner simulation required');
 const before=states.map(core);
 for(const [i,s] of states.entries()){
  const l=s.scalpLedger;
  if(l.strategy===BOX)continue;
  l.strategy=BOX;l.strategyAt=now;l.tacticalIntraday.signals={};
  l.paperOrders=l.paperOrders.filter(o=>o.side!=='BUY');
  if(apply)db.prepare('UPDATE '+tables[i]+' SET state=? WHERE id=1').run(JSON.stringify(s));
 }
 if(!(apply?load():states).every((s,i)=>core(s)===before[i]&&s.scalpLedger.strategy===BOX))throw Error('Verification failed');
 db.exec(apply?'COMMIT':'ROLLBACK');
 console.log({apply,model:BOX,corePreserved:true});
}catch(e){db.exec('ROLLBACK');throw e;}finally{db.close();}
