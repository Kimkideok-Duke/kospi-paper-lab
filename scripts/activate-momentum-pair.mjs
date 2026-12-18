// Local owner only. No scheduler, token access, price requests or order submissions.
import {DatabaseSync,backup} from 'node:sqlite';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {activatePair} from '../server/scalp-ledger.mjs';
import {MODEL} from '../server/momentum-entry.mjs';
const root=join(process.env.LOCALAPPDATA,'MarketLab');
const db=new DatabaseSync(join(root,'campaign.sqlite'),{timeout:5000});
const tables=['campaign','us_campaign'];
function load(){return tables.map(name=>JSON.parse(db.prepare('SELECT state FROM '+name+' WHERE id=1').get().state));}
const core=s=>JSON.stringify([s.cash,s.trades,s.positions,s.costs,s.regimeAllocation,s.paperOrders.filter(o=>o.side==='SELL'||!o.tacticalIntraday)]);
const apply=process.argv.includes('--apply');
const now=Date.now();
const initial=load();
if(initial.some(s=>s.scalpLedger)){
 if(!initial.every(s=>s.scalpLedger?.started===initial[0].scalpLedger?.started&&s.tacticalIntraday.model===MODEL))throw Error('Partial setup');
 console.log('Already enabled, no reset');process.exit(0);
}
if(apply){
 const dir=join(root,'backups','momentum-pair-'+now);await mkdir(dir,{recursive:true});
 await backup(db,join(dir,'campaign.sqlite'));
}
for(let i=0;i<120;i++){
 db.exec('BEGIN IMMEDIATE');
 if(db.prepare('SELECT lock_until FROM campaign WHERE id=1').get().lock_until<=Date.now())break;
 db.exec('ROLLBACK');if(i===119)throw Error('Busy');
 await new Promise(r=>setTimeout(r,200));
}
try{
 const states=load(),before=states.map(core),stamp=Date.now();
 if(states.some(s=>s.scalpLedger))throw Error('Already active');
 for(const [i,s] of states.entries()){
  activatePair(s,stamp);
  if(core(s)!==before[i])throw Error('Ledger changed');
  if(apply)db.prepare('UPDATE '+tables[i]+' SET state=? WHERE id=1').run(JSON.stringify(s));
 }
 if(apply&&!load().every((s,i)=>core(s)===before[i]&&s.scalpLedger.started===stamp))throw Error('Verification failed');
 db.exec(apply?'COMMIT':'ROLLBACK');
 console.log({apply,model:MODEL,principal:10000000,corePreserved:true});
}catch(e){db.exec('ROLLBACK');throw e;}finally{db.close();}
