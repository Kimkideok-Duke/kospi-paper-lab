import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {buildCache} from './candle-cache.mjs';
import {specialSession} from './candle-session.mjs';
import {dailyFeatures,simulatePhase,enrich,selectCandidate,STRATEGIES,PHASES} from './benchmark-study.mjs';

const text=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const n=x=>x==null?'—':x.toLocaleString('ko-KR',{maximumFractionDigits:2});
function table(rows){return '<table><tr><th>방식</th><th>비용 후 수익률</th><th>ETF 대비 초과</th><th>지수 대비 초과</th><th>최대낙폭</th><th>평균 투자비중</th><th>회전액/원금</th></tr>'+rows.map(r=>`<tr><td>${text(r.label)}</td><td>${n(r.netReturnPct)}%</td><td>${n(r.excessEtfPp)}%p</td><td>${n(r.excessIndexPp)}%p</td><td>${n(r.maxDrawdownPct)}%</td><td>${n(r.averageExposurePct)}%</td><td>${n(r.turnoverMultiple)}배</td></tr>`).join('')+'</table>';}
export function renderReport(report){
  const full=report.full??[],colors=['#185ac4','#b2531a','#168270','#9d4cbb'],values=full.flatMap(r=>[1e7,...r.daily.map(d=>d.equity)]),min=values.length?Math.min(...values)*.97:0,max=values.length?Math.max(...values)*1.03:1;
  const chart=full.length?`<svg viewBox="0 0 1100 400" aria-label="계좌 평가액">${full.map((r,i)=>`<polyline fill="none" stroke="${colors[i]}" stroke-width="2" points="${[{equity:1e7},...r.daily].map((d,j)=>`${40+j/r.daily.length*1020},${20+(max-d.equity)/(max-min)*330}`).join(' ')}"/>`).join('')}<text x="40" y="385">${full[0].daily[0].date}</text><text x="950" y="385">${full[0].daily.at(-1).date}</text></svg><p>${full.map((r,i)=>`<span style="color:${colors[i]};margin-right:20px">● ${text(r.label)}</span>`).join('')}</p>`:'';
  return `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>MarketLab 지수 초과수익 연구</title><style>body{font:16px/1.7 system-ui;max-width:1250px;margin:35px auto;padding:0 20px;color:#182a44;background:#f7f9fd}h1{font-size:30px}h2{font-size:22px;margin-top:35px}.box{background:white;padding:24px;margin:20px 0;border:1px solid #dae2ef;border-radius:14px;overflow:auto}table{width:100%;border-collapse:collapse;font-size:14px}td,th{padding:9px;text-align:right;border-bottom:1px solid #dfe7f3;white-space:nowrap}td:first-child,th:first-child{text-align:left}.notice{background:#fff4df;padding:20px;border-left:5px solid #ce7e16}svg{width:100%}li{margin-bottom:10px}</style><h1>지수투자를 이기는 거래 방식을 찾는 실험</h1><p class="notice">${text(report.status)} · 자동 적용 없음 · 비용 후 초과수익 우선<br>현재 종목 목록·분봉에 의존한 사후 연구입니다. 기존 연구에서 전체 기간을 이미 관찰했으므로 11월도 진정한 미관측 검증이 아닙니다.</p><p>선택 후보: <b>${text(report.selected?.label??'선발 기준 충족 없음')}</b>. 현금 대조군은 전략 선발에서 제외합니다. 코스피 ETF(226490)와 KOSPI 가격지수를 모두 넘어야 선발할 수 있습니다.</p>${report.full?`<div class="box"><h2>선택한 규칙의 전체 기간 재적용 (선택에 사용하지 않음)</h2>${chart}${table(full)}</div>`:''}<div class="box"><h2>5~8월 탐색</h2>${table(report.train)}</div><div class="box"><h2>9~10월 후보 선택</h2>${table(report.validation)}</div><div class="box"><h2>11월 고정 후보 확인</h2>${table(report.test)}</div><div class="box"><h2>사후 원인 진단 대조군 (후보 선택 제외)</h2>${table(report.diagnostics??[])}</div><div class="box"><h2>비용 스트레스: 선택 후보를 바꾸지 않고 확인</h2>${report.stress.map(p=>`<h3>${p.phase.id}</h3>${table(p.results)}`).join('')}</div><div class="box"><h2>해석 범위</h2><ol>${report.assumptions.map(a=>`<li>${text(a)}</li>`).join('')}</ol><p>원본 manifest ${report.manifestHash}<br>계산 코드 ${report.codeHash}</p></div></html>`;
}
export async function main(args=process.argv.slice(2)){
  const opt=k=>args.find(a=>a.startsWith('--'+k+'='))?.split('=').slice(1).join('='),output=resolve(opt('output')??'outputs/research'),root=opt('data')??join(process.env.LOCALAPPDATA,'MarketLab','research');
  await mkdir(output,{recursive:true});
  const cache=await specialSession(await buildCache(root,output,{workers:4}),root);
  const indexBytes=await readFile(opt('index')??join(output,'kospi-daily.json')),index=JSON.parse(indexBytes);
  const source=['benchmark-study.mjs','run-benchmark-study.mjs','candle-backtest.mjs','candle-cache.mjs','candle-session.mjs'];
  const bytes=await Promise.all(source.map(f=>readFile(new URL(f,import.meta.url))));
  const codeHash=createHash('sha256').update(Buffer.concat(bytes)).digest('hex');
  const plan={version:1,createdAt:new Date().toISOString(),strategies:STRATEGIES,phases:PHASES,selection:'Exclude controls. Require positive net excess versus both KOSPI ETF and KOSPI price index in train and validation; maximize smaller validation excess, then lower MDD, then lower turnover. No test outcomes used.',codeHash,manifestHash:cache.sourceManifestHash,indexHash:createHash('sha256').update(indexBytes).digest('hex')};
  await writeFile(join(output,'benchmark-plan.json'),JSON.stringify(plan,null,2));
  const features=await dailyFeatures(cache,output);
  async function phaseRun(phase,strategies=STRATEGIES,slippageBps=5){
    const dates=cache.days.filter(d=>d>=phase.start&&d<=phase.end),first=index.bars.find(b=>b.date===dates[0]),last=index.bars.find(b=>b.date===dates.at(-1));
    if(!first||!last)throw Error('Missing KOSPI comparison dates');
    const result=enrich(await simulatePhase(cache,features,phase,{strategies,slippageBps}),change(last.close,first.open));
    await writeFile(join(output,`benchmark-${phase.id}-${slippageBps}bp.json`),JSON.stringify({phase,codeHash,indexReturnPct:change(last.close,first.open),results:result},null,2));return result;
  }
  const train=await phaseRun(PHASES[0]),validation=await phaseRun(PHASES[1]),selected=selectCandidate(train,validation);
  const selection={decidedAt:new Date().toISOString(),selected:selected?.strategy??null,codeHash,rule:plan.selection,testSeen:false};
  // Persist this decision before evaluating the held-back November path.
  await writeFile(join(output,'benchmark-selection-before-test.json'),JSON.stringify(selection,null,2));
  console.log('FROZEN_SELECTION',JSON.stringify(selection));
  const controls=STRATEGIES.filter(s=>['control','passive'].includes(s.family)),chosen=[...(selected?[selected.strategy]:[]),...controls];
  const test=await phaseRun(PHASES[2],chosen),full=selected?await phaseRun({id:'full-diagnostic',start:cache.start,end:cache.end},chosen):null,stress=[];
  if(selected)for(const phase of PHASES)stress.push({phase,results:await phaseRun({...phase,id:phase.id+'-stress'},chosen,10)});
  const candidateTest=test.find(r=>r.scenario.id===selected?.scenario.id);
  const diagnostics=selected?await phaseRun({id:'posthoc-diagnostics',start:cache.start,end:cache.end},[
    {id:'weekly-timing-index',family:'index',lookback:20,weekly:true,label:'주간 추세·지수 ETF (사후 대조)'},
    {id:'index-10pct',family:'passive',symbol:'226490',weight:.1,label:'지수 ETF10%·현금90% (사후 대조)'},...controls]):[];
  const report={...plan,generatedAt:new Date().toISOString(),promote:false,selected:selection.selected,train,validation,test,full,stress,diagnostics,
    status:!selected?'선발 기준 충족 전략 없음':candidateTest.excessEtfPp>0&&candidateTest.excessIndexPp>0?(candidateTest.fillCount===0?'11월 현금 회피 효과 확인·종목 선택은 미검증':'후속 관측 후보 (완전 검증 아님)'):'11월 초과수익 기준 미달',
    assumptions:[
      '현재 생존 목록·KRX/NXT 통합 비수정 분봉. 당시 뉴스·호가·공시 원문·기업행동·분배금·배당을 복원하지 못했다. 세전 모의 비용이며 실제 과거 세제를 보증하지 않는다.',
      '일봉 특징은 수집 분봉의 정규장 창으로 만들었다. 모든 이동평균·수익률·유동성은 전일까지의 데이터만 사용한다. 최소21일 및50일 관측 전에는 해당 신호를 만들지 않는다. 200일 전략은 자료 부족으로 시험하지 않았다.',
      '당일 개장31분 뒤 완료 시세로 수량을 결정하고 다음 관측 분봉 시가부터 최대60분간 시장가 분할 체결을 가정한다. 11/19는 한 시간 순연. 실제 호가 잔량은 없어 체결 가능성은 근사다.',
      '모든 주문의 관측 분봉 거래량 참여 상한10%. 기본 시장가 충격은5bp와 ETF5원/주식1원 중 큰 값, 스트레스는10bp와 ETF10원/주식1원 중 큰 값이다. 원 단위 바닥은 보수적 비용 가정이며 당시 스프레드·호가 규칙의 재현이 아니다.',
      '원금1000만원, 현금 이자0, 차입·2배 레버리지 없음. ETF 인버스는114800의 실제 수집 가격을 사용하고 코스피 누적수익의 단순 음수로 만들지 않는다. 코스피200 선물 인버스이므로 KOSPI 전체의 정확한 역추적 상품은 아니다.',
      '주식은 직전20일 거래대금 중앙값50억원 이상 상위100개에서 선정한다. 20일 양의 수익률·20일선 위 조건을 만족하는 최대5개, 신규 종목당20%(절반 투자형10%) 목표다. 보유 중인 종목은 추가 매수하지 않는다. 주간 교체는 그 주 첫 관측 거래일에만 한다.',
      '기존 보유는−7% 완료 분봉 종가 신호 후 다음 관측 시가로 손절하고5거래일 재진입을 제한한다. 수익 목표에 조기 청산하지 않는다. 일손실1% 신규 매수 중지, 미관측·오래된 시세는 진입 보류. 수동 손절 가격 보장 없음.',
      '매 단계는 새 현금 계좌로 시작하지만 지표에 필요한 과거 관측 이력은 이어서 사용한다. 5~8월과9~10월에서 모두 두 비교 기준을 이긴 전략만 선발하고9~10월 초과수익이 가장 큰 후보를 고른다. 11월 결과로 후보를 바꾸지 않는다. 모든 시도 수와 실패 후보를 보존한다.',
      '11월도 기존 연구에서 이미 관찰한 기간이므로 엄밀한 미관측 결과가 아니다. 전체 기간 재적용 역시 사후 진단이며 미래에 이길 전략을 확정하는 근거가 아니다. 현금 비중 효과와 종목 선택의 알파를 동일시하지 않는다.',
      '첫 결과를 확인한 뒤 주간 추세 지수 ETF 및 지수10%/현금90% 대조군을 원인 진단에 추가했다. 이 두 조건은 후보 선발에 쓰지 않았고 사후 추가임을 구분한다. 총 사전 후보9개·사전 대조3개·사후 대조2개다.',
      '비교 수익률은 기간 말 보유분의 예상 청산 충격·세금·수수료까지 뺀 평가값이다. 이는 실제 체결을 추가한 거래 기록이 아니다. 최대낙폭·그래프는1분 종가 평가액이며 미래 청산 추정비용을 과거에 소급 차감하지 않는다.',
      '코스피 ETF226490은 같은 매수·비용 가정의 실제 투자 대안이다. KOSPI 가격지수는 단계 첫날 시가→마지막 종가 참고치이므로 ETF 오전 체결 시각과 정확히 같지 않으며 배당을 포함하지 않는다. 두 기준을 바꾸어 유리한 것만 고르지 않는다.',
      '평균 투자비중은 현금 제외 평가자산의 시각 평균이고 알파가 아니다. 상승일 참여율은 ETF가 오른 날의 전략 일수익률 합/ETF 일수익률 합으로 산출한 참고치다. 짧고 하락 편향된 표본으로 상승장 경쟁력을 확정할 수 없다.',
    ]};
  await writeFile(join(output,'benchmark-study.json'),JSON.stringify(report,null,2));await writeFile(join(output,'benchmark-study.html'),renderReport(report));
  console.log('STUDY_RESULT',JSON.stringify({status:report.status,selected:report.selected,test:test.map(r=>({id:r.scenario.id,net:r.netReturnPct,etf:r.excessEtfPp,index:r.excessIndexPp,mdd:r.maxDrawdownPct})),full:full?.map(r=>({id:r.scenario.id,net:r.netReturnPct,etf:r.excessEtfPp,index:r.excessIndexPp}))}));return report;
}
const change=(a,b)=>(a/b-1)*100;
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{console.error(e);process.exitCode=1;});
