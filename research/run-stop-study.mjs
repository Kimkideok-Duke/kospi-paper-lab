import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {buildCache} from './candle-cache.mjs';
import {specialSession} from './candle-session.mjs';
import {dailyFeatures,simulatePhase,STRATEGIES} from './benchmark-study.mjs';
import {chooseExperiment} from './iterative-strategies.mjs';
import {StopStudyAccount,stopConfigs,selectStop,subsetCache} from './stop-study.mjs';
import {checkAccount} from './verify-iterative-study.mjs';

const phases={train:{start:'2026-05-01',end:'2026-08-31'},validation:{start:'2026-09-01',end:'2026-10-31'},test:{start:'2026-11-01',end:'2026-11-26'},full:{start:'2026-05-01',end:'2026-11-26'},late:{start:'2026-09-01',end:'2026-11-26'}};
const n=v=>v==null?'—':Number(v).toLocaleString('ko-KR',{maximumFractionDigits:2}),escape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const concise=r=>({id:r.scenario.id,label:r.label,returnPct:r.netReturnPct,mdd:r.maxDrawdownPct,cycles:r.closedCycles,stopExits:r.stopExits??0,winRate:r.winRatePct,fees:r.fees+r.tax,exposure:r.averageExposurePct,finalEquity:r.estimatedNetEquity,stopWidth:r.stopWidth});
export function html(r){
 const compare=(base,stress)=>'<table><tr><th>조건</th><th>기본 비용 수익</th><th>확대 비용 수익</th><th>최대낙폭</th><th>완결 포지션</th><th>손절 청산</th><th>평균 투자 비중</th></tr>'+base.map(a=>`<tr><td>${escape(a.label)}</td><td>${n(a.netReturnPct)}%</td><td>${n(stress.find(b=>b.scenario.id===a.scenario.id)?.netReturnPct)}%</td><td>${n(a.maxDrawdownPct)}%</td><td>${a.closedCycles}</td><td>${a.stopExits??'—'}</td><td>${n(a.averageExposurePct)}%</td></tr>`).join('')+'</table>';
 const full=r.results.full.base,late=r.results.late.base;
 return `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>ETF 반등 모델 손절 비교</title><style>body{font:16px/1.7 system-ui;color:#203149;background:#f4f7fc;max-width:1320px;margin:32px auto;padding:0 20px}h1{font-size:30px}h2{font-size:22px}.box{background:white;border:1px solid #dce4ed;border-radius:14px;margin:20px 0;padding:22px;overflow:auto}.notice{background:#fff3d8;border-left:5px solid #c58212;padding:18px}table{border-collapse:collapse;width:100%;font-size:14px}td,th{padding:9px;border-bottom:1px solid #dfe5ee;white-space:nowrap;text-align:right}td:first-child,th:first-child{text-align:left;white-space:normal;min-width:180px}li{margin:8px 0}code{overflow-wrap:anywhere}</style><h1>같은 ETF 반등 모델에서 손절만 바꾼 실험</h1><p class="notice">${escape(r.status)}<br>23개 조건 · 운영 자동 적용 없음 · 2026년 5~11월 자료를 이미 본 사후 연구 · 2025년 자료 미사용</p><div class="box"><h2>선발 결과</h2><p>5~8월과 9~10월의 기본/확대 비용에서 양의 수익·ETF와 지수 초과·낙폭10% 이내·완결 포지션3개 이상을 모두 요구했습니다. 확대 비용 두 구간의 낮은 수익에서 큰 낙폭의 절반을 빼 점수를 매겼습니다. 고정폭은 최고 점수와0.25%p 이내면 단순성 우선입니다.</p><p><strong>선발: ${escape(r.selection.selected?.strategy.label??'통과 조건 없음')}</strong><br>운영 7%는 유지했습니다. 11월 결과를 보고 선발 조건을 다시 바꾸지 않았습니다.</p></div><div class="box"><h2>11월 추가 확인 · 새 가상 계좌</h2>${compare(r.results.test.base,r.results.test.stress)}<p>이미 앞선 연구에서11월 자료를 관찰했으므로 미관측 검증으로 부르지 않습니다. 이 표는9월부터 이어간 계좌와 시작 보유분이 다릅니다.</p></div><div class="box"><h2>모든 손절 조건 · 5~11월 연속 계좌 사후 진단</h2>${compare(full,r.results.full.stress)}<p>사후 전체 기간 최고 수익: ${escape(r.diagnosticBest.label)} (${n(r.diagnosticBest.returnPct)}%). 이 값은 선발 근거와 구분합니다. 공통7% 결과를 기존 보고서와 일별 원 단위로 재현했습니다.</p></div><div class="box"><h2>9~11월 연속 계좌 민감도</h2>${compare(late,r.results.late.stress)}</div><div class="box"><h2>선발에 사용한 구간별 결과</h2>${['train','validation'].map(p=>`<h3>${p==='train'?'5~8월':'9~10월'} · 각각 새 계좌</h3>${compare(r.results[p].base,r.results[p].stress)}`).join('')}</div><div class="box"><h2>가정과 한계</h2><ul>${r.assumptions.map(s=>`<li>${escape(s)}</li>`).join('')}</ul><p>검산 계좌 ${r.verification.accountsChecked}개 · 코드 ${r.codeHash}<br>원본 manifest ${r.manifestHash}</p></div></html>`;
}
export async function main(args=process.argv.slice(2)){
 const opt=k=>args.find(a=>a.startsWith('--'+k+'='))?.split('=').slice(1).join('='),output=resolve(opt('output')??'outputs/research'),cacheOutput=resolve(opt('cache-output')??output),root=opt('data')??join(process.env.LOCALAPPDATA,'MarketLab','research');
 await mkdir(output,{recursive:true});
 const candidateBytes=await readFile(new URL('candidates/2026-12-03-index-reversal.json',import.meta.url)),base=JSON.parse(candidateBytes).strategy;
 const indexBytes=await readFile(opt('index')??join(output,'kospi-daily.json')),index=JSON.parse(indexBytes),indexHash=createHash('sha256').update(indexBytes).digest('hex');
 const sourceNames=['stop-study.mjs','run-stop-study.mjs','verify-stop-study.mjs','iterative-strategies.mjs','benchmark-study.mjs','candle-backtest.mjs','candle-cache.mjs','candle-session.mjs','verify-iterative-study.mjs'];
 const codeHash=createHash('sha256').update(Buffer.concat([candidateBytes,...await Promise.all(sourceNames.map(name=>readFile(new URL(name,import.meta.url))))])).digest('hex');
 const parent=await specialSession(await buildCache(root,cacheOutput,{workers:4}),root),parentFeatures=await dailyFeatures(parent,cacheOutput);
 const configs=stopConfigs(base),controls=STRATEGIES.filter(s=>['control','passive'].includes(s.family));
 const dir=join(output,'stop-study',codeHash.slice(0,16)+'-'+parent.sourceManifestHash.slice(0,8)+'-'+indexHash.slice(0,8));await mkdir(dir,{recursive:true});
 const plan={createdAt:new Date().toISOString(),codeHash,indexHash,manifestHash:parent.sourceManifestHash,sourceNames,phases,configs,
  selectionRule:'Both costs and both train/validation intervals: return>0, excess versus ETF and price index>0, intraminute MDD<=10%, closed cycles>=3. Rank min(stress returns)-0.5*max(stress MDD). Prefer fixed stop within 0.25pp of best score. Freeze before November confirmation. No-hard-stop is a control only.',
  unchanged:'ETF universe, entry signals, 50% ticket, two slots, five-session maximum, daily loss pause, five-session stop cooldown, fees, signal/fill timing and volumes',
  atr:'Mean true range of five completed prior sessions, frozen at first entry, width 1..20%; five-day window matches existing signal warmup. Not a trailing stop.',
  bias:'All 2026 periods were already observed in previous research. This sensitivity study is retrospective, not an unseen test.',promote:false};
 try{await writeFile(join(dir,'plan-before-results.json'),JSON.stringify(plan,null,2),{flag:'wx'});}catch(e){if(e.code!=='EEXIST')throw e;}
 const frozenPlan=JSON.parse(await readFile(join(dir,'plan-before-results.json')));assert.equal(frozenPlan.codeHash,codeHash);assert.equal(frozenPlan.indexHash,indexHash);assert.deepEqual(frozenPlan.configs,configs);
 const {cache,features}=await subsetCache(parent,parentFeatures,['226490','229200','069500'],output);
 const indexReturn=phase=>{
  const days=cache.days.filter(d=>d>=phase.start&&d<=phase.end),a=index.bars.find(b=>b.date===days[0]),b=index.bars.find(b=>b.date===days.at(-1));
  if(!a||!b)throw Error('Missing phase index');return (b.close/a.open-1)*100;
 };
 class Account extends StopStudyAccount{constructor(...a){super(...a);this.features=features;}}
 let accountsChecked=0;
 async function run(name,phase,strategies,slippageBps){
  const file=join(dir,name+'.json');let results;
  try{const old=JSON.parse(await readFile(file));assert.equal(old.codeHash,codeHash);assert.deepEqual(old.phase,phase);assert.deepEqual(old.ids,strategies.map(s=>s.id));assert.equal(old.slippageBps,slippageBps);results=old.results;}catch(e){if(e.code!=='ENOENT')throw e;}
  if(!results){console.log('STOP_RUN',name,strategies.length);results=await simulatePhase(cache,features,{id:name,...phase},{strategies,slippageBps,accountClass:Account,choose:chooseExperiment,sparseBars:true,quiet:true});await writeFile(file,JSON.stringify({codeHash,phase,ids:strategies.map(s=>s.id),slippageBps,results}));}
  for(const r of results){checkAccount(r);assert.equal(r.status,'approximate');accountsChecked++;}return results;
 }
 const results={};
 for(const key of ['train','validation'])results[key]={base:await run(key+'-base',phases[key],[...configs,...controls],5),stress:await run(key+'-stress',phases[key],[...configs,...controls],10)};
 const indexReturns=Object.fromEntries(Object.entries(phases).map(([key,phase])=>[key,indexReturn(phase)]));
 const selection=selectStop(results.train.base,results.train.stress,results.validation.base,results.validation.stress,indexReturns);
 const selectionFile=join(dir,'selection-before-november.json');
 try{await writeFile(selectionFile,JSON.stringify({selectedAt:new Date().toISOString(),trainedThrough:'2026-10-31',selection,codeHash},null,2),{flag:'wx'});}catch(e){if(e.code!=='EEXIST')throw e;const frozen=JSON.parse(await readFile(selectionFile));assert.equal(frozen.codeHash,codeHash);assert.deepEqual(frozen.selection,selection,'Frozen selection cannot change on resume');}
 const confirmation=[...new Map([selection.selected?.strategy,configs.find(s=>s.id==='stop-fixed-7'),configs.find(s=>s.id==='stop-none'),...controls].filter(Boolean).map(s=>[s.id,s])).values()];
 results.test={base:await run('test-base',phases.test,confirmation,5),stress:await run('test-stress',phases.test,confirmation,10)};
 for(const key of ['full','late'])results[key]={base:await run(key+'-base',phases[key],[...configs,...controls],5),stress:await run(key+'-stress',phases[key],[...configs,...controls],10)};
 // Reindexing to three ETFs must not change the original 7% experiment.
 const prior=JSON.parse(await readFile(opt('prior-report')??join(output,'iterative-study.json')));
 for(const [key,old]of [['full',prior.full[0]],['late',prior.walkforward[0]]]){
  const current=results[key].base.find(r=>r.scenario.id==='stop-fixed-7');assert.equal(current.finalEquity,old.finalEquity,'7% reproduction '+key);assert.equal(current.fillCount,old.fillCount);
  assert.deepEqual(current.daily.map(d=>[d.date,d.cash,d.equity,d.netEquity]),old.daily.map(d=>[d.date,d.cash,d.equity,d.netEquity]),'7% daily reproduction '+key);
 }
 const chosen=selection.selected?.id,confirmationChecks=chosen?['base','stress'].map(cost=>{const r=results.test[cost].find(r=>r.scenario.id===chosen),b=results.test[cost].find(r=>r.scenario.id==='kospi-hold');return {cost,positiveNet:r.netReturnPct>0,beatsEtf:r.netReturnPct>b.netReturnPct,beatsIndex:r.netReturnPct>indexReturns.test,withinDrawdown:r.maxDrawdownPct<=10,enoughClosedSamples:r.closedCycles>=1};}):[];
 const confirmationPassed=!!chosen&&confirmationChecks.every(check=>Object.entries(check).filter(([key])=>key!=='cost').every(([,v])=>v));
 const diagnosticBest=results.full.base.filter(r=>r.strategy.family==='search').map(concise).sort((a,b)=>b.returnPct-a.returnPct)[0];
 const report={...frozenPlan,generatedAt:new Date().toISOString(),runDirectory:dir,subsetDirectory:cache.cache,subsetHash:cache.subsetHash,subsetBars:cache.subsetBars,indexReturns,selection,results,diagnosticBest,confirmationPassed,confirmationChecks,
  status:!chosen?'학습·확인 구간 선발 조건을 모두 통과한 손절 기준 없음':confirmationPassed?'선발 손절 기준의11월 사후 확인 통과 · 운영 적용 없음':confirmationChecks.every(c=>c.beatsEtf&&c.beatsIndex)?'11월 지수 초과 · 절대 수익 조건 미달 · 채택 보류':'선발 손절 기준의11월 확인 미달 · 채택 보류',
  verification:{accountsChecked,legacySevenPctDailyReproduced:true},assumptions:[
   plan.bias,'기존 7%는 사용자 지정값이다. 이번 연구는 고정15개·ATR5 배수7개·가격 손절 없음1개를 사전에 고정해 비교했다. 후반 결과를 보고 추가 미세 탐색하지 않았다.',
   '전체/9~11월 연속 계좌와 기간별 새 계좌를 구분한다. 최대낙폭은 매분 종가 평가이며 갭이나 장중 최저 가격의 손실 상한이 아니다.',
   '기본/확대 충격5/10bp, ETF 충격 바닥5/10원, 양방향 수수료1.5bp, 실제 관측 거래량10% 참여를 유지했다. 미청산분 추정 청산 비용을 평가에 차감한다.',
   '종가 신호 후 다음 관측 분봉 시가부터 체결한다. 당일 고가·저가에 소급 체결하거나 손절 가격 체결을 보장하지 않는다. 보유 보호선은 아래로 내리지 않는다.',
   '가격 손절 없음도 반등·최대5거래일 청산과 일손실 신규매수 중지를 유지한다. 무기한 보유 대조군이 아니다.',
   'ATR5는 진입 당시까지 완료된 일봉만 사용하고 진입 시 폭을 고정한다. 다른 진입 지표·매수 비중·보유 기간을 함께 최적화하지 않았다.',
   '호가·당시 뉴스/공시·과거 전체 상장 자격·기업행동·배당/분배금·현금 이자 한계가 남는다. 수집 중인2025년 데이터는 이번에 사용하지 않았다.',
  ]};
 await writeFile(join(output,'stop-study.json'),JSON.stringify(report));await writeFile(join(output,'stop-study.html'),html(report));
 await writeFile(join(output,'stop-study-verification.json'),JSON.stringify({verifiedAt:new Date().toISOString(),codeHash,...report.verification,subsetHash:cache.subsetHash,promote:false},null,2));
 console.log('STOP_RESULT',JSON.stringify({status:report.status,selected:selection.selected,diagnosticBest,baseline:concise(results.full.base.find(r=>r.scenario.id==='stop-fixed-7')),accountsChecked}));return report;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{console.error(e);process.exitCode=1;});
