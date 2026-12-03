import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {buildCache} from './candle-cache.mjs';
import {specialSession} from './candle-session.mjs';
import {dailyFeatures,simulatePhase,STRATEGIES} from './benchmark-study.mjs';
import {ExperimentAccount,chooseExperiment,initialConfigs,neighbors,rankExperiments,windowResult,ASSETS,reversalConfigs,guardedReversals} from './iterative-strategies.mjs';

const controls=STRATEGIES.filter(s=>['control','passive'].includes(s.family));
const reference=STRATEGIES.find(s=>s.id==='momentum-weekly-regime');
const pct=(a,b)=>(a/b-1)*100,n=x=>x==null?'—':Number(x).toLocaleString('ko-KR',{maximumFractionDigits:2});
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const train={id:'train',start:'2026-05-01',end:'2026-08-31'};
const eligible=ranked=>ranked.filter(r=>r.returnPct>0&&r.excessEtf>0&&r.excessIndex>0&&r.fillCount>=2);
export function elect(results,indexReturn,cutoff,{concentrationGuard=false,maxDrawdown=Infinity}={}){
  let ranked=rankExperiments(results,indexReturn,{until:cutoff});
  if(concentrationGuard)ranked=ranked.map(r=>{const source=results.find(s=>s.scenario.id===r.id),cycles=source.cycles.filter(c=>new Date(c.closed+9*3600000).toISOString().slice(0,10)<=cutoff),last=source.daily.filter(d=>d.date<=cutoff).at(-1),largest=last?.largestKnownWinner??Math.max(0,...cycles.map(c=>c.pnl));return {...r,closedSamples:cycles.length,observedMdd:last?.observedMdd??r.maxDrawdownPct,largestWinner:largest,robustScore:r.returnPct-largest/source.initial*100};})
    .filter(r=>r.closedSamples>=3&&r.robustScore>0&&r.observedMdd<=maxDrawdown).sort((a,b)=>b.robustScore-a.robustScore||a.maxDrawdownPct-b.maxDrawdownPct);
  return {winner:eligible(ranked)[0]??null,ranked};
}
function summarize(rows){const b=rows.find(r=>r.scenario.id==='kospi-hold');return rows.map(r=>({id:r.scenario.id,label:r.label,returnPct:r.netReturnPct,excessEtf:r.netReturnPct-b.netReturnPct,mdd:r.maxDrawdownPct,exposure:r.averageExposurePct,fills:r.fillCount,cycles:r.closedCycles,cost:r.fees+r.tax,netEquity:r.estimatedNetEquity}));}
export function html(report){
  const table=rows=>'<table><tr><th>방식</th><th>비용·추정 세후 수익률</th><th>ETF 대비</th><th>최대낙폭</th><th>평균 투자비중</th><th>완결 포지션</th></tr>'+rows.map(r=>`<tr><td>${esc(r.label)}</td><td>${n(r.returnPct)}%</td><td>${n(r.excessEtf)}%p</td><td>${n(r.mdd)}%</td><td>${n(r.exposure)}%</td><td>${r.cycles}</td></tr>`).join('')+'</table>';
  const rows=report.walkforward,colors=['#145ec4','#8a44a0','#bf6019','#158079','#7b8594','#d0445a'];
  const values=rows.flatMap(r=>[1e7,...r.daily.map(d=>d.netEquity)]),lo=Math.min(...values)*.98,hi=Math.max(...values)*1.02;
  const svg=`<svg viewBox="0 0 1150 420" aria-label="순청산가치 계좌 비교">${[0,1,2,3,4].map(i=>{const v=lo+(hi-lo)*i/4,y=30+(hi-v)/(hi-lo)*320;return `<line x1="65" x2="1110" y1="${y}" y2="${y}" stroke="#e4e9f3"/><text x="0" y="${y}" font-size="11">${n(v/10000)}만원</text>`;}).join('')}${rows.map((r,i)=>`<polyline stroke="${colors[i%colors.length]}" fill="none" stroke-width="2" points="${[{netEquity:1e7},...r.daily].map((d,j)=>`${65+j/r.daily.length*1045},${30+(hi-d.netEquity)/(hi-lo)*320}`).join(' ')}"/>`).join('')}<text x="65" y="395">${rows[0].daily[0].date}</text><text x="980" y="395">${rows[0].daily.at(-1).date}</text></svg>`;
  return `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>MarketLab 반복 전략 실험</title><style>body{font:16px/1.7 system-ui;max-width:1250px;margin:32px auto;padding:0 20px;color:#1b2e48;background:#f6f8fc}h1{font-size:29px}h2{font-size:22px}.box{background:white;padding:24px;border:1px solid #dce4ef;border-radius:14px;margin:20px 0;overflow:auto}.notice{background:#fff5df;padding:20px;border-left:5px solid #c98920}table{border-collapse:collapse;width:100%;font-size:14px}td,th{padding:9px;border-bottom:1px solid #e0e6f0;text-align:right;white-space:nowrap}td:first-child,th:first-child{text-align:left;white-space:normal;min-width:220px}svg{width:100%}li{margin:10px 0}code{overflow-wrap:anywhere}</style><h1>실패한 조건을 수정하며 반복한 지수 초과수익 실험</h1><p class="notice">${esc(report.status)} · 후보 ${report.trialCount}개 · ${report.maxRounds}차 탐색 · 자동 적용 없음<br>전체 자료를 이미 관찰한 사후 연구입니다. 반복 실험으로 선택 편향이 커질 수 있으며 완전한 미관측 검증은 아닙니다.</p><div class="box"><h2>9~11월: 매월 과거 결과만으로 선택한 연속 계좌</h2>${svg}<p>${rows.map((r,i)=>`<span style="color:${colors[i%colors.length]};margin-right:18px">● ${esc(r.label)}</span>`).join('')}</p>${table(summarize(rows))}<p>KOSPI 가격지수 참고 ${n(report.walkIndexReturn)}%. 거래일 첫 시가 기준이므로 ETF 오전 체결 시각과 다릅니다.</p></div><div class="box"><h2>당시까지의 정보로 정한 월별 전략</h2><table><tr><th>시작 월</th><th>학습 마감</th><th>선택 조건</th><th>스트레스 비용 과거 수익</th></tr>${report.schedule.map(s=>`<tr><td>${s.start}</td><td>${s.trainedThrough}</td><td>${esc(s.strategy.label)}</td><td>${n(s.trainingReturn)}%</td></tr>`).join('')}</table></div><div class="box"><h2>탐색·수정 이력 (5~8월만 사용)</h2>${report.rounds.map(r=>`<h3>${r.round}차 · 신규 ${r.configs.length}개</h3><p>${r.leaders.slice(0,3).map(x=>`${esc(x.strategy.label)}: ${n(x.returnPct)}% / ETF 대비 ${n(x.excessEtf)}%p`).join('<br>')}</p>`).join('')}</div><div class="box"><h2>추정 비용 확대 연속 계좌</h2>${table(summarize(report.walkStress))}</div><div class="box"><h2>마지막 선택 조건의 전체 기간 재적용 (사후 진단)</h2>${table(summarize(report.full))}</div><div class="box"><h2>해석 범위</h2><ul>${report.assumptions.map(s=>`<li>${esc(s)}</li>`).join('')}</ul><p>계산 코드 <code>${report.codeHash}</code><br>원본 manifest <code>${report.manifestHash}</code></p></div></html>`;
}
export async function main(args=process.argv.slice(2)){
  const opt=k=>args.find(a=>a.startsWith('--'+k+'='))?.split('=').slice(1).join('='),output=resolve(opt('output')??'outputs/research'),root=opt('data')??join(process.env.LOCALAPPDATA,'MarketLab','research');
  const cache=await specialSession(await buildCache(root,output,{workers:4}),root),features=await dailyFeatures(cache,output);
  const indexBytes=await readFile(opt('index')??join(output,'kospi-daily.json')),index=JSON.parse(indexBytes);
  const sourceNames=['iterative-strategies.mjs','run-iterative-study.mjs','benchmark-study.mjs','candle-backtest.mjs','candle-cache.mjs','candle-session.mjs'];
  const codeHash=createHash('sha256').update(Buffer.concat(await Promise.all(sourceNames.map(n=>readFile(new URL(n,import.meta.url)))))).digest('hex');
  const dir=join(output,'iterative',codeHash.slice(0,16)+'-'+cache.sourceManifestHash.slice(0,8));await mkdir(dir,{recursive:true});
  const indexReturn=(from,until)=>{const days=cache.days.filter(d=>d>=from&&d<=until),first=index.bars.find(b=>b.date===days[0]),last=index.bars.find(b=>b.date===days.at(-1));if(!first||!last)throw Error('Missing benchmark');return pct(last.close,first.open);};
  const plan={createdAt:new Date().toISOString(),codeHash,manifestHash:cache.sourceManifestHash,maxRounds:5,maxCandidates:100,
    rule:'Three train-only rounds followed by a post-hoc fourth reversal round after reviewing the first generation. Freeze this expanded pool before replaying the monthly elections. Main election requires three closed positions, positive past profit and both benchmark excesses, and maximizes return minus the largest already-closed winning trade contribution. Plain return election is retained as a control. Earlier late-period results were already observed and informed the research design.',
    assets:ASSETS,sourceFiles:sourceNames,initialConfigs:initialConfigs()};
  await writeFile(join(dir,'plan-before-training.json'),JSON.stringify(plan,null,2));
  async function run(name,phase,strategies,slippageBps=5){
    const path=join(dir,name+'.json');try{return JSON.parse(await readFile(path)).results;}catch(e){if(e.code!=='ENOENT')throw e;}
    console.log('RUN',name,strategies.length,phase.start,phase.end);
    const results=await simulatePhase(cache,features,phase,{strategies,slippageBps,accountClass:ExperimentAccount,choose:chooseExperiment,sparseBars:true,quiet:true});
    await writeFile(path,JSON.stringify({codeHash,phase,strategies,slippageBps,results}));return results;
  }
  const pool=new Map(),rounds=[];let candidates=initialConfigs();
  for(let round=1;round<=5;round++){
    const fresh=candidates.filter(c=>!pool.has(c.id)).slice(0,100-pool.size);for(const c of fresh)pool.set(c.id,c);
    await writeFile(join(dir,`round-${round}-before-results.json`),JSON.stringify({round,createdAt:new Date().toISOString(),configs:fresh},null,2));
    const normal=await run('round-'+round+'-base',train,[...fresh,reference,...controls]);
    const stress=await run('round-'+round+'-stress',train,[...fresh,reference,...controls],10);
    const normalIds=new Set(eligible(rankExperiments(normal,indexReturn(train.start,train.end))).map(r=>r.id));
    const ranked=rankExperiments(stress,indexReturn(train.start,train.end)),leaders=ranked.filter(r=>r.strategy.family==='search'&&normalIds.has(r.id));
    const seeds=(leaders.length?leaders:ranked.filter(r=>r.strategy.family==='search')).slice(0,round===1?4:3);
    rounds.push({round,configs:fresh,leaders:ranked.slice(0,10),qualified:eligible(ranked).length});
    await writeFile(join(dir,'training-rounds.json'),JSON.stringify(rounds,null,2));
    console.log('ROUND_DONE',round,'new',fresh.length,'qualified',eligible(ranked).length,'top',JSON.stringify(ranked.slice(0,2).map(r=>({id:r.id,return:r.returnPct,excess:r.excessEtf}))));
    candidates=round===3?reversalConfigs():round===4?guardedReversals():neighbors(seeds.map(s=>s.strategy),round+1);
  }
  const frozen={frozenAt:new Date().toISOString(),configs:[...pool.values()],codeHash,validationViewedByPipeline:false};
  await writeFile(join(dir,'pool-before-validation.json'),JSON.stringify(frozen,null,2));
  const throughOctober={id:'selection-history',start:cache.start,end:'2026-10-31'},all=[...pool.values(),reference,...controls];
  const history=await run('history-base',throughOctober,all),historyStress=await run('history-stress',throughOctober,all,10),schedule=[],plainSchedule=[];
  for(const [start,cutoff]of [['2026-09-01','2026-08-31'],['2026-10-01','2026-09-30'],['2026-11-01','2026-10-31']]){
    const normalIds=new Set(eligible(rankExperiments(history,indexReturn(cache.start,cutoff),{until:cutoff})).map(r=>r.id));
    const decision=elect(historyStress,indexReturn(cache.start,cutoff),cutoff,{concentrationGuard:true,maxDrawdown:10}),choice=eligible(decision.ranked).find(r=>normalIds.has(r.id));
    schedule.push({start,trainedThrough:cutoff,strategy:choice?.strategy??controls.find(c=>c.family==='control'),trainingReturn:choice?.returnPct??0,trainingExcessEtf:choice?.excessEtf??null});
    const raw=elect(historyStress,indexReturn(cache.start,cutoff),cutoff).ranked.find(r=>normalIds.has(r.id)&&eligible([r]).length);
    plainSchedule.push({start,trainedThrough:cutoff,strategy:raw?.strategy??controls.find(c=>c.family==='control'),trainingReturn:raw?.returnPct??0});
  }
  await writeFile(join(dir,'schedule-before-walkforward.json'),JSON.stringify({savedAt:new Date().toISOString(),schedule,codeHash},null,2));
  const walker={id:'walk-forward',family:'search',label:'수익 집중도 통제·월별 선택',schedule},plain={id:'plain-election',family:'search',label:'누적수익만으로 월별 선택',schedule:plainSchedule},walkPhase={id:'walk-forward',start:'2026-09-01',end:cache.end};
  const walkforward=await run('walk-forward-base',walkPhase,[walker,plain,reference,...controls]);
  const walkStress=await run('walk-forward-stress',walkPhase,[walker,plain,reference,...controls],10);
  const last=schedule.at(-1).strategy,full=await run('full-diagnostic',{id:'full-diagnostic',start:cache.start,end:cache.end},[last,reference,...controls].filter((c,i,a)=>a.findIndex(x=>x.id===c.id)===i));
  const w=walkforward[0],b=walkforward.find(r=>r.scenario.id==='kospi-hold'),wi=indexReturn(walkPhase.start,walkPhase.end);
  const report={...plan,generatedAt:new Date().toISOString(),promote:false,trialCount:pool.size,rounds,schedule,walkforward,walkStress,full,walkIndexReturn:wi,runDirectory:dir,
    status:w.netReturnPct>b.netReturnPct&&w.netReturnPct>wi?'사후 순차 검증에서 지수 초과 (미래 성과 확정 아님)':'사후 순차 검증 지수 초과 기준 미달',
    monthly:walkforward.map(r=>({id:r.scenario.id,label:r.label,months:['09','10','11'].map(month=>({month,...windowResult(r,'2026-'+month+'-01','2026-'+month+'-31')}))})),
    assumptions:[
      '이전에 전체 시세와11월 결과를 관찰했다. 새 절차에서 과거 시점의 데이터만 사용해도 전략 계열 선택의 사후 편향은 남는다. 진정한 미관측 검증이라고 부르지 않는다.',
      '1차 비교→훈련 상위 후보의 설정 수정→재수정3차까지 모두5~8월로 진행했다. 신규 후보 수·실패·선택 파일을 보존한다. 전체 반복 연구에서 후반 자료를 보지 않았다는 뜻은 아니다.',
      '앞선59개 실험의 순차 선택이 기존 후보보다 못해4차로 단기 과매도 반등16개와 수익 집중 페널티 선택을 추가했다. 이 설계는 앞선 후반 결과를 본 이후의 수정이다. 재실행 내부는 시점별 과거 데이터만 쓰지만 추가적인 연구 선택 편향이 있다.',
      '4차 반등 조건의 전체 재적용은 높았지만 후반 연속 계좌는 손실이어서5차로20/50일 추세 위 반등·50% 비중 조건8개를 추가했다. 주 선택에는 당시까지1분 평가 최대낙폭10% 이하 조건도 추가했다. 이는 미래 손실이나 낙폭을10%로 보장하지 않는다.',
      '9월은8월말,10월은9월말,11월은10월말까지의 연속 가상 계좌 성과로 선택한다. 수익이 양수이고 비용 기본/스트레스에서 코스피 ETF와KOSPI 가격지수 모두를 앞서는 후보만 선택하며 없으면 현금이다.',
      '선택한 전략을 실제 하나의 가상 계좌에서 매월 바꾼다. 계좌 원금을 월초에 리셋하지 않는다. 기존 보유는 다음 주문·분봉·참여 한도에 따라 처리하며 일손실 상태는 당일 유지한다.',
      '주식 외에 사전 고정한 코스피·코스닥150·금현물·국고채10년·달러 선물 ETF의 상대 강세 교체도 시험했다. 일부 조건에는1배 인버스를 허용했다. 이는 종목 선정 알파와 별개의 자산 배분 방식이다.2배 레버리지는 없다.',
      '신호 기간5~50일, 주간/월간 교체,5~20개 주식, 진입/탈락 순위 완충, 모멘텀/변동성 조정/상승 지속성, 시장 확인일 수·코어 비중을 시험했다. 관측 길이보다 긴200일 지표는 만들지 않았다.',
      '주식 매도세20bp·수수료 양방향1.5bp 및 시장가5bp/10bp와 원 단위 충격 바닥을 적용했다. 금·채권·달러·인버스ETF는 과표기준가가 없어 양의 경제적 매매차익 전체의15.4%를 차감하는 보수적 세금 대용치를 추가했다. 실제 개인 세금 계산이나 과거 세제 재현이 아니다.',
      '기간 말 청산 비용과 미실현 과세 대용치를 순평가액에 반영하지만 가상의 실제 체결을 추가하지 않는다. 그래프는 이 추정 순평가액, MDD 표는1분 종가 평가액 기준이다.',
      '원금1000만원·차입 없음·최대20종목·신규 물타기 없음·일손실1% 신규 매수 중지·손절선 하향 금지·실제 관측 분봉 거래량10% 참여를 유지한다. 개장31분 뒤 판단하고 다음 관측 분봉 시가부터 체결한다.11/19 한 시간 순연을 적용한다.',
      '현재 생존 종목 편향·원시 비수정 가격·기업행동·배당·분배금·현금 이자·당시 뉴스/공시/호가/자격의 부족이 남는다. 가격 불연속은 관측 당시 보류한다. 비용 후 수익은 해당 가정 아래의 근사치다.',
      '채택 목표는 비용 후 지수 초과수익이다. 절대 수익이나 종전보다 낮은 손실만으로 성공으로 판정하지 않는다. 운영 모의 전략·타이머·실제 주문 경로·계좌 DB를 변경하지 않았다.',
    ]};
  await writeFile(join(output,'iterative-study.json'),JSON.stringify(report,null,2));await writeFile(join(output,'iterative-study.html'),html(report));
  console.log('ITERATIVE_RESULT',JSON.stringify({status:report.status,trials:pool.size,schedule:schedule.map(s=>({month:s.start,id:s.strategy.id,label:s.strategy.label})),walk:summarize(walkforward),stress:summarize(walkStress),full:summarize(full)}));return report;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{console.error(e);process.exitCode=1;});
