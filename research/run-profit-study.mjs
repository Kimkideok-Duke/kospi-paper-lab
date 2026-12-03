import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {simulatePhase,STRATEGIES} from './benchmark-study.mjs';
import {ProfitStudyAccount,profitConfigs,chooseProfit,selectProfit} from './profit-study.mjs';
import {checkAccount} from './verify-iterative-study.mjs';

const phases={train:{start:'2026-05-01',end:'2026-08-31'},validation:{start:'2026-09-01',end:'2026-10-31'},test:{start:'2026-11-01',end:'2026-11-26'},full:{start:'2026-05-01',end:'2026-11-26'},late:{start:'2026-09-01',end:'2026-11-26'}};
const n=x=>x==null?'—':Number(x).toLocaleString('ko-KR',{maximumFractionDigits:2}),esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function html(r){
 const table=(base,stress)=>'<table><tr><th>익절·청산 방식</th><th>기본 비용 순수익</th><th>확대 비용 순수익</th><th>최대낙폭</th><th>완결 포지션</th><th>가격 익절 청산</th><th>투자 비중</th></tr>'+base.map(a=>`<tr><td>${esc(a.label)}</td><td>${n(a.netReturnPct)}%</td><td>${n(stress.find(b=>b.scenario.id===a.scenario.id)?.netReturnPct)}%</td><td>${n(a.maxDrawdownPct)}%</td><td>${a.closedCycles}</td><td>${a.profitExits??'—'}</td><td>${n(a.averageExposurePct)}%</td></tr>`).join('')+'</table>';
 const focus=[...new Set([r.selection.selected?.id,'profit-legacy','kospi-hold','cash'].filter(Boolean))];
 const focused=phase=>table(r.results[phase].base.filter(a=>focus.includes(a.scenario.id)),r.results[phase].stress);
 return `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>ATR 손절 고정 · 익절 비교</title><style>body{font:16px/1.7 system-ui;max-width:1320px;margin:32px auto;padding:0 20px;background:#f5f7fc;color:#203149}.box{background:white;padding:22px;border:1px solid #dce4ef;border-radius:14px;margin:20px 0;overflow:auto}.notice{padding:20px;background:#fff3d8;border-left:5px solid #c58212}h1{font-size:28px}h2{font-size:21px}table{border-collapse:collapse;width:100%;font-size:14px}td,th{padding:9px;border-bottom:1px solid #dfe5ed;text-align:right;white-space:nowrap}td:first-child,th:first-child{text-align:left;white-space:normal;min-width:210px}li{margin:10px 0}code{overflow-wrap:anywhere}</style><h1>ATR5×1 손절을 고정하고 익절만 바꾼 실험</h1><p class="notice">${esc(r.status)}<br>49개 조건 · 손절 재선택 없음 · 운영 자동 적용 없음 · 이미 본2026년 자료의 사후 연구</p><div class="box"><h2>기간 분리로 선발한 익절 기준</h2><p><strong>${esc(r.selection.selected?.strategy.label??'통과 조건 없음')}</strong></p><p>손절은 앞서 선발한 ATR5×1로 고정했습니다.5~8월과9~10월의 두 비용에서 양의 수익·ETF와 지수 초과·낙폭10% 이내·완결 포지션3개 이상을 요구하고, 확대 비용의 낮은 수익에서 큰 낙폭의 절반을 빼 비교했습니다. 최고 점수와0.25%p 이내인 단순 고정 목표를 우선합니다.11월 확인 전 선택을 저장했습니다.</p></div><div class="box"><h2>11월 추가 확인 · 새 가상 계좌</h2>${focused('test')}<p>앞선 연구에서11월을 이미 보았으므로 미관측 검증이라고 부르지 않습니다.</p></div><div class="box"><h2>선발 후보와 기존 청산 · 9~11월 연속 계좌</h2>${focused('late')}</div><div class="box"><h2>선발 후보와 기존 청산 · 전체 기간</h2>${focused('full')}<p>사후 전체 최고: ${esc(r.diagnosticBest.label)} (${n(r.diagnosticBest.netReturnPct)}%). 선발 근거와 구분합니다.</p></div><div class="box"><h2>전체49조건 · 전체 기간 민감도</h2>${table(r.results.full.base,r.results.full.stress)}</div><div class="box"><h2>전체49조건 · 9~11월 민감도</h2>${table(r.results.late.base,r.results.late.stress)}</div><div class="box"><h2>선발 점수 상위10개</h2><table><tr><th>조건</th><th>통과</th><th>확대 비용 최악 구간 수익</th><th>확대 비용 큰 낙폭</th><th>점수</th></tr>${r.selection.ranked.slice(0,10).map(a=>`<tr><td>${esc(a.strategy.label)}</td><td>${a.eligible?'통과':esc(a.reasons.join(', '))}</td><td>${n(a.worstReturn)}%</td><td>${n(a.worstDrawdown)}%</td><td>${n(a.score)}</td></tr>`).join('')}</table></div><div class="box"><h2>가정과 한계</h2><ul>${r.assumptions.map(a=>`<li>${esc(a)}</li>`).join('')}</ul><p>검산 ${r.verification.accountsChecked}계좌 · 코드 <code>${r.codeHash}</code></p></div></html>`;
}
export async function main(args=process.argv.slice(2)){
 const opt=k=>args.find(a=>a.startsWith('--'+k+'='))?.split('=').slice(1).join('='),output=resolve(opt('output')??'outputs/research');await mkdir(output,{recursive:true});
 const priorBytes=await readFile(opt('stop-report')??join(output,'stop-study.json')),prior=JSON.parse(priorBytes),priorReportHash=createHash('sha256').update(priorBytes).digest('hex');
 assert.equal(prior.selection.selected?.id,'stop-atr5-1','This study must use the previously selected ATR5 x 1 stop');
 const candidateBytes=await readFile(new URL('candidates/2026-12-03-index-reversal.json',import.meta.url));
 assert.equal(createHash('sha256').update(Buffer.concat([candidateBytes,...await Promise.all(prior.sourceNames.map(f=>readFile(new URL(f,import.meta.url))))])).digest('hex'),prior.codeHash,'Previous stop research source changed');
 const root=opt('data')??join(process.env.LOCALAPPDATA,'MarketLab','research');assert.equal(createHash('sha256').update(await readFile(join(root,'manifest.json'))).digest('hex'),prior.manifestHash);
 const cache=JSON.parse(await readFile(join(prior.subsetDirectory,'cache.json'))),features=JSON.parse(await readFile(join(prior.subsetDirectory,'features.json')));
 const indexBytes=await readFile(opt('index')??join(output,'kospi-daily.json')),index=JSON.parse(indexBytes),indexHash=createHash('sha256').update(indexBytes).digest('hex');assert.equal(indexHash,prior.indexHash);
 const sourceNames=['profit-study.mjs','run-profit-study.mjs','verify-profit-study.mjs','stop-study.mjs','iterative-strategies.mjs','benchmark-study.mjs','candle-backtest.mjs','candle-cache.mjs','candle-session.mjs','verify-iterative-study.mjs'];
 const stop=prior.selection.selected.strategy,codeHash=createHash('sha256').update(Buffer.concat([Buffer.from(JSON.stringify(stop)),...await Promise.all(sourceNames.map(f=>readFile(new URL(f,import.meta.url))))])).digest('hex');
 const configs=profitConfigs(stop),controls=STRATEGIES.filter(s=>['control','passive'].includes(s.family));assert.equal(configs.length,49);
 const dir=join(output,'profit-study',codeHash.slice(0,16)+'-'+prior.manifestHash.slice(0,8)+'-'+priorReportHash.slice(0,8));await mkdir(dir,{recursive:true});
 const plan={createdAt:new Date().toISOString(),codeHash,sourceNames,priorReportHash,indexHash,manifestHash:prior.manifestHash,stop,configs,phases,promote:false,
  rule:'Fixed ATR5x1 stop only. Train May-Aug and validate Sep-Oct at both costs, positive net return, excess versus both ETF and price index, intraminute MDD<=10%, >=3 closed cycles. Score=min(stress returns)-0.5*max(stress MDD). Prefer pure fixed target within 0.25pp of top. Freeze before November.',
  unchanged:'Same two ETFs, RSI5<=25 entry below SMA5, new ticket 50%, two slots, five-session maximum, daily buy pause, five-session stop cooldown, volume and costs.',
  note:'Retrospective research: all 2026 periods were previously seen; 2025 data is not used.'};
 try{await writeFile(join(dir,'plan-before-results.json'),JSON.stringify(plan,null,2),{flag:'wx'});}catch(e){if(e.code!=='EEXIST')throw e;}
 const frozenPlan=JSON.parse(await readFile(join(dir,'plan-before-results.json')));assert.equal(frozenPlan.codeHash,codeHash);assert.deepEqual(frozenPlan.configs,configs);assert.equal(frozenPlan.priorReportHash,priorReportHash);
 class Account extends ProfitStudyAccount{constructor(...args){super(...args);this.features=features;}}
 let checked=0;
 async function run(name,phase,strategies,slippageBps){
  const file=join(dir,name+'.json');let rows;
  try{const old=JSON.parse(await readFile(file));assert.equal(old.codeHash,codeHash);assert.deepEqual(old.ids,strategies.map(s=>s.id));assert.deepEqual(old.phase,phase);assert.equal(old.slippageBps,slippageBps);rows=old.results;}catch(e){if(e.code!=='ENOENT')throw e;}
  if(!rows){console.log('PROFIT_RUN',name,strategies.length);rows=await simulatePhase(cache,features,{id:name,...phase},{strategies,slippageBps,accountClass:Account,choose:chooseProfit,sparseBars:true,quiet:true});await writeFile(file,JSON.stringify({codeHash,ids:strategies.map(s=>s.id),phase,slippageBps,results:rows}));}
  for(const r of rows){checkAccount(r);assert.equal(r.status,'approximate');checked++;}return rows;
 }
 const results={};for(const phase of ['train','validation'])results[phase]={base:await run(phase+'-base',phases[phase],[...configs,...controls],5),stress:await run(phase+'-stress',phases[phase],[...configs,...controls],10)};
 const indexReturns=Object.fromEntries(Object.entries(phases).map(([key,phase])=>{const days=cache.days.filter(d=>d>=phase.start&&d<=phase.end),first=index.bars.find(b=>b.date===days[0]),last=index.bars.find(b=>b.date===days.at(-1));if(!first||!last)throw Error('Missing index phase');return [key,(last.close/first.open-1)*100];}));
 const selection=selectProfit(results.train.base,results.train.stress,results.validation.base,results.validation.stress,indexReturns),selectionFile=join(dir,'selection-before-november.json');
 try{await writeFile(selectionFile,JSON.stringify({selectedAt:new Date().toISOString(),trainedThrough:'2026-10-31',codeHash,selection},null,2),{flag:'wx'});}catch(e){if(e.code!=='EEXIST')throw e;assert.deepEqual(JSON.parse(await readFile(selectionFile)).selection,selection);}
 const confirmation=[...new Map([selection.selected?.strategy,configs.find(s=>s.id==='profit-legacy'),...controls].filter(Boolean).map(s=>[s.id,s])).values()];
 results.test={base:await run('test-base',phases.test,confirmation,5),stress:await run('test-stress',phases.test,confirmation,10)};
 for(const phase of ['full','late'])results[phase]={base:await run(phase+'-base',phases[phase],[...configs,...controls],5),stress:await run(phase+'-stress',phases[phase],[...configs,...controls],10)};
 for(const phase of ['full','late','test'])for(const cost of ['base','stress']){
  const baseline=results[phase][cost].find(r=>r.scenario.id==='profit-legacy'),old=prior.results[phase][cost].find(r=>r.scenario.id==='stop-atr5-1');
  assert.deepEqual(baseline.daily.map(d=>[d.date,d.cash,d.equity,d.netEquity]),old.daily.map(d=>[d.date,d.cash,d.equity,d.netEquity]),'ATR stop/legacy exit reproduction '+phase+'/'+cost);assert.equal(baseline.fillCount,old.fillCount);
 }
 const selected=selection.selected?.id,confirmationChecks=selected?['base','stress'].map(cost=>{const r=results.test[cost].find(a=>a.scenario.id===selected),b=results.test[cost].find(a=>a.scenario.id==='kospi-hold');return {cost,positiveNet:r.netReturnPct>0,beatsEtf:r.netReturnPct>b.netReturnPct,beatsIndex:r.netReturnPct>indexReturns.test,withinDrawdown:r.maxDrawdownPct<=10,enoughSamples:r.closedCycles>=1};}):[];
 const passed=!!selected&&confirmationChecks.every(c=>Object.entries(c).filter(([k])=>k!=='cost').every(([,v])=>v));
 const scoreTies=selection.selected?selection.ranked.filter(c=>c.eligible&&Math.abs(c.score-selection.selected.score)<1e-9).map(c=>c.id):[];
 const selectedEquivalentToLegacy=!!selected&&Object.values(results).every(costs=>Object.values(costs).every(rows=>{const a=rows.find(x=>x.scenario.id===selected),b=rows.find(x=>x.scenario.id==='profit-legacy');return JSON.stringify(a.daily.map(d=>[d.date,d.cash,d.equity,d.netEquity]))===JSON.stringify(b.daily.map(d=>[d.date,d.cash,d.equity,d.netEquity]));}));
 const diagnosticBest=results.full.base.filter(r=>r.strategy.family==='search').sort((a,b)=>b.netReturnPct-a.netReturnPct)[0];
 const report={...frozenPlan,generatedAt:new Date().toISOString(),runDirectory:dir,subsetDirectory:cache.cache,subsetHash:cache.subsetHash,indexReturns,selection,results,confirmationChecks,confirmationPassed:passed,scoreTies,selectedEquivalentToLegacy,
  diagnosticBest:{id:diagnosticBest.scenario.id,label:diagnosticBest.label,netReturnPct:diagnosticBest.netReturnPct,maxDrawdownPct:diagnosticBest.maxDrawdownPct},
  status:!selected?'선발 조건을 통과한 익절 후보 없음':selectedEquivalentToLegacy?'기존 청산과 동일 성과 · 11월 지수 초과/절대 손실 · 운영 변경 없음':passed?'11월 사후 확인 통과 · 미래 성과 확정 아님 · 운영 적용 없음':confirmationChecks.every(c=>c.beatsEtf&&c.beatsIndex)?'11월 지수 초과 · 절대 수익 조건 미달 · 채택 보류':'11월 추가 확인 미달 · 채택 보류',
  verification:{accountsChecked:checked,legacyExitDailyReproduced:true},assumptions:[
   '손절은 앞서 선택한 단순 ATR5×1로 고정했다. 기존7% 손절 조합은 이번 후보에서 제외했다. 매수 신호·비중·최대5거래일 보유·중지/재진입 규칙은 같다.',
   '49개 청산 조건과 선발 점수는 계산 전에 기록했다.5~8월/9~10월로 선택을 고정한 뒤11월을 계산했지만, 이미 본2026년 자료의 사후 연구다.2025년 자료는 사용하지 않았다.',
   '사전 점수가 같은 조건이 여러 개다. 선택된5일선 청산은 이번 자료에서 기존 RSI70/5일선 청산과 모든 구간·두 비용의 일별 계좌가 같았다. 새로운 개선이나 유일한 최적값으로 해석하지 않는다.',
   '가격 익절은 완료1분 종가에서 신호를 내고 다음 관측 봉 시가에 불리한 충격을 적용해 체결한다. 목표가나 관측하지 않은 장중 고가에서 체결했다고 가정하지 않는다.',
   '추적 고점도 관측한 완료1분 종가만 쓴다. 추적선은 낮추지 않는다. 손절 우선·잔량 제약을 유지하며 익절 신호의 잔량은 정기 재평가로 취소하지 않는다.',
   '고정 목표 단독·ATR 목표·추적 익절은 기존 RSI/평균선 청산을 대체한다. 고정 목표+지표 조건은 둘 중 먼저 발생한 조건을 쓰며, 모두5거래일 시간 청산은 유지한다.',
   'ATR 목표폭은 첫 진입 때 단순 ATR5로 계산해1~25% 범위로 고정한다. 추적 활성화2/4/6% 및 고점 대비1/2/3% 되돌림을 비교했다.',
   '기본/확대 충격5/10bp·ETF 충격 바닥5/10원·양방향 수수료1.5bp·관측 거래량10% 참여·미청산 추정 청산 비용을 반영한다. 현금 이자와 분배금은 제외한다.',
   '최대낙폭은 매분 종가 평가다. 과거 호가·뉴스/공시·자격·기업행동 자료 한계가 남으며, 갭으로 손절/익절 체결 수익이 기준을 벗어날 수 있다.',
  ]};
 await writeFile(join(output,'profit-study.json'),JSON.stringify(report));await writeFile(join(output,'profit-study.html'),html(report));
 console.log('PROFIT_RESULT',JSON.stringify({status:report.status,selected:selection.selected,diagnosticBest:report.diagnosticBest,checked}));return report;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{console.error(e);process.exitCode=1;});
