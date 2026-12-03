import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { buildCache } from './candle-cache.mjs';
import { runParallel } from './candle-replay-worker.mjs';
import { specialSession } from './candle-session.mjs';

export const ASSUMPTIONS = [
  '분봉 전용 근사 실험이며 당시 운영 전략 전체의 검증이나 최적화 완료가 아니다. 승격 금지(promote=false).',
  '현재 수집 목록 중 운영 코드가 허용하는 주식·ETF 등만 사용한다. ETN 제외. 과거 상장폐지·시장 자격·경고·가격제한·기업행동 이력이 없어 생존 편향이 남는다.',
  '토스 KRX+NXT 통합 비수정 KRW 분봉. 09:00~15:19 분봉에서만 주문 체결, 15:30 분봉까지 평가. 11/19 수능일은 거래소 공지를 근거로 한 시간 순연(10:00~16:19 체결·16:30까지 평가). 프리·애프터 거래·개별 종목 단일가 일정은 재현하지 않는다.',
  '분봉은 시작 시각+1분 뒤 사용한다. 신규 분석 09:03 이후 5분 단위. 보유 감시는 완료 1분마다 하므로 운영의 5초 감시와 다르다.',
  '거래량0인 공급원 분봉도 지표 창에는 보존하지만 시세의 마지막 체결 시각을 갱신하지 않는다. 신선한 시세가 없으면 매수·보유 신호 판단을 보류한다. 분봉 체결 시각의 상한은 해당 봉 종료 시각이므로 실제 초 단위 시각과 최대1분 차이가 있다.',
  '시장·개별 동적 기술 함수는 운영 모듈을 사용한다. 시장 표본 최대1500, 후보 상위7 평가·상위5 진입 검토, 보유 분봉 갱신 회차당 최대2. 뉴스·공시·기관수급·프로그램·실시간 호가·지수 급락 필터는 자료 부족으로 사용하지 않는다. 누락을 정상/악재 없음으로 판정하지 않는다.',
  '후보 점수의 일간 기준은 직전 관측일 마지막 수집 창 가격, 거래대금 순서는 완료 분봉 close×volume 누적 추정이다. 운영 거래대금 순위와 다를 수 있다. 첫날 직전 종가 없음. 기본 최소 분봉 상승 .20%, 급등 2% 이상 진입 제외.',
  '시장가 보호 매도는 신호 뒤 다음 관측 분봉 시가에 불리한 5bp(스트레스10bp). 사전 매수는 기준가−.20%, 15분 유효. 익절 지정가는 사전 설정한 가격. 고저가가 슬리피지 여유까지 엄격히 통과한 뒤에만 지정가 체결을 가정한다.',
  '관측된 분봉 거래량의 10%까지만 체결. 호가 잔량·실제 대기 순서는 알 수 없다. 지정가 체결 가능성은 가정이며 실제 체결 증거가 아니다. 한 분봉 안의 가격 순서·5초 손절은 복원하지 않는다. 거래 없는 분봉·시간 경과에 가짜 봉을 채우지 않는다.',
  '원금1000만원, 차입 없음, 가용 현금 전액(수수료·대기 매수 예약 제외), 최대20개 보유/매수대기, 추가 매수 없음(기존 주문 부분 체결만 허용), 손절 후30분 대기. 전일 마지막 평가액 기준 일손실1% 신규 매수 중지. 밤사이 갭 포함. 운영은 당일 신선한 시세 확인 시 기준을 정하므로 차이가 있다.',
  '운영 모의 비용 모델: 양방향 수수료1.5bp 올림, 주식 매도세20bp 버림, ETF 매도세0. 이는 실험 가정이며 실제 세율·수수료 재현을 보증하지 않는다. KRW 정산, 분할 체결마다 비용 반영.',
  '동적 손절 최초−7% 이하 완화 금지·이후 단조 강화, 변동성·거래량·방향별 목표·추적·시간 청산. 고정 대조군−7%/+5% 및 직전 분석 대비−1.5% 추세 약화 매도. 기술 후보/체결 가정 공통, 동적 진입 허용 조건 차이는 포함한다.',
  '전일 마지막 가격 대비 첫 관측 시가의 절대변동35% 초과는 관측 순간부터 거래 보류한다. 기업행동을 임의 보정하지 않는다. 보유분에 이런 변화가 있으면 평가 모호 상태로 표시하고 신규 진입을 중단한다.',
  '기간 말 강제 매도 없음. 마지막 관측 가격 평가이며 미실현손익과 오래된 평가를 따로 기록한다. MDD는 분봉 종가 평가 기준. 승률/손익비는 수수료·매도세 포함 완결 포지션 단위. 부분 매도는 별도 승패로 세지 않는다.',
  '세 시나리오는 실행 전 고정했다. 같은 과거 구간을 본 사후 실험이며 월별 구분은 관찰용이고 독립 검증 구간이 아니다. 과거 수익은 미래 성과를 증명하지 않으며 자동 전략 변경/실제 주문/모의 원장 쓰기는 없다.',
];
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const number=n=>n==null?'—':n.toLocaleString('ko-KR',{maximumFractionDigits:2});
function htmlReport(report) {
  const series=report.results.map(r=>({id:r.scenario.id,points:[{date:'시작',equity:r.initial},...r.daily]}));
  const colors=['#1764d5','#b45a19','#9a47ad','#707986'];
  if(report.benchmark)series.push({id:'KOSPI 가격지수 (비용·배당 미반영)',points:[{date:'시작',equity:1e7},...report.benchmark.daily.map(d=>({date:d.date,equity:d.normalized}))]});
  const dates=['시작',...report.source.days],values=series.flatMap(s=>s.points.map(p=>p.equity));
  const lo=Math.min(...values)*.98,hi=Math.max(...values)*1.02,x=date=>60+dates.indexOf(date)/Math.max(1,dates.length-1)*1040,y=value=>30+(hi-value)/(hi-lo)*340;
  const paths=series.map((s,i)=>`<polyline fill="none" stroke="${colors[i]}" stroke-width="2" points="${s.points.map(p=>`${x(p.date)},${y(p.equity)}`).join(' ')}"/>`).join('');
  const rows=report.results.map(r=>`<tr><td>${esc(r.scenario.id)}</td><td>${number(r.finalEquity)}원</td><td>${number(r.returnPct)}%</td><td>${number(r.maxDrawdownPct)}%</td><td>${r.closedCycles}</td><td>${number(r.winRatePct)}%</td><td>${number(r.fees+r.tax)}원</td><td>${r.openPositions.length}</td></tr>`).join('');
  const months=report.results.flatMap(r=>r.months.map(m=>`<tr><td>${r.scenario.id}</td><td>${m.month}</td><td>${m.days}</td><td>${number(m.returnPct)}%</td><td>${number(m.pnl)}원</td></tr>`)).join('');
  return `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>MarketLab 분봉 근사 백테스트</title><style>body{font:16px/1.65 system-ui,sans-serif;max-width:1180px;margin:32px auto;padding:0 22px;color:#192940;background:#f6f8fc}h1{font-size:29px}h2{font-size:22px;margin-top:40px}.box{background:white;border:1px solid #d6deeb;padding:22px;border-radius:14px;margin:18px 0}.notice{border-left:5px solid #d7841c;background:#fff8ed;padding:18px}table{border-collapse:collapse;width:100%;font-size:14px}th,td{padding:10px;text-align:right;border-bottom:1px solid #dfe6ef}th:first-child,td:first-child{text-align:left}svg{width:100%;height:auto}summary{cursor:pointer}li{margin-bottom:12px}small{color:#5c6c85}.scroll{overflow:auto}</style><h1>수집 분봉으로 실행한 기술 규칙 실험</h1><p>${report.source.start}~${report.source.end} · ${report.source.days.length}관측일 · ${number(report.source.quality.regularBars)}봉 · ${report.source.stocks}종목</p><p class="notice"><b>분봉 기반 근사 결과 · 실제 운영 전략 전체 검증 아님 · 자동 적용 없음</b><br>당시 호가·뉴스·공시·과거 전체 종목 목록이 부족합니다. 시나리오 간 차이는 이 실험의 가정 아래에서만 해석해야 합니다.</p><div class="box"><h2>계좌 평가액</h2><svg viewBox="0 0 1140 420" role="img" aria-label="전 기간 계좌 평가액">${[0,1,2,3,4].map(i=>{const v=lo+(hi-lo)*i/4;return `<line x1="60" y1="${y(v)}" x2="1100" y2="${y(v)}" stroke="#e4e9f2"/><text x="0" y="${y(v)}" font-size="10">${Math.round(v/10000)}만원</text>`;}).join('')}${paths}${dates.filter((d,i)=>i===1||i===dates.length-1||(i>1&&d.slice(5,7)!==dates[i-1].slice(5,7))).map(d=>`<text x="${x(d)}" y="400" font-size="12" text-anchor="middle">${d}</text>`).join('')}</svg><p>${series.map((s,i)=>`<span style="color:${colors[i]};margin-right:20px">● ${esc(s.id)}</span>`).join('')}</p></div><div class="box scroll"><h2>비용 반영 결과</h2><table><thead><tr><th>시나리오</th><th>최종 평가액</th><th>누적 수익률</th><th>최대낙폭</th><th>완결 거래</th><th>승률</th><th>수수료+세금</th><th>미청산 종목</th></tr></thead><tbody>${rows}</tbody></table><p><small>슬리피지는 체결 가격에 포함. MDD는 1분 종가 평가. 미청산분의 향후 매도 비용은 차감하지 않았습니다.</small></p>${report.benchmark?`<p>KOSPI 가격지수: 첫 관측일 시가→마지막 관측일 종가 ${number(report.benchmark.returnPct)}% (배당·비용 제외). 지수와 전략의 위험·배분은 다릅니다.</p>`:''}</div><div class="box scroll"><h2>월별 계좌 변화</h2><table><thead><tr><th>시나리오</th><th>월</th><th>관측일</th><th>월 수익률</th><th>손익</th></tr></thead><tbody>${months}</tbody></table></div><div class="box"><h2>자료 점검</h2><pre>${esc(JSON.stringify(report.source.quality,null,2))}</pre><p>거래 없는 분봉/정지/미상장/수집 누락을 구분할 이력이 없으므로 missingMinutes는 오류 건수가 아닙니다.</p>${report.results.map(r=>`<p>${r.scenario.id}: 매수중지 ${r.pausedDays}일, 시세 신선도 미충족 ${r.freshnessBlockedScans}회, 가격 불연속 보류 ${r.quarantinedCount}종목, 보유 평가 모호 ${r.priceDiscontinuities.filter(b=>b.held).length}건, 마지막 평가 오래됨 ${r.daily.at(-1)?.staleSymbols.length??0}종목. 상태: ${r.status}</p>`).join('')}</div><div class="box"><h2>재현 범위와 가정</h2><ol>${ASSUMPTIONS.map(a=>`<li>${esc(a)}</li>`).join('')}</ol><small>생성 ${esc(report.generatedAt)} · 원본 manifest SHA256 ${report.source.manifestHash} · 코드 ${esc(report.codeHash)}</small></div></html>`;
}
async function benchmark(indexFile,days) {
  if(!indexFile)return null;
  const bytes=await readFile(indexFile),raw=JSON.parse(bytes),byDay=new Map(raw.bars.map(b=>[b.date,b]));
  if(days.some(d=>!byDay.has(d)))return {status:'missing-dates',returnPct:null,daily:[]};
  const first=byDay.get(days[0]),last=byDay.get(days.at(-1));
  if(!(first.open>0&&last.close>0))throw Error('Invalid benchmark');
  return {status:'price-only',url:raw.url,retrievedAt:raw.retrievedAt,hash:createHash('sha256').update(bytes).digest('hex'),from:days[0],until:days.at(-1),base:first.open,end:last.close,returnPct:(last.close/first.open-1)*100,daily:days.map(date=>({date,close:byDay.get(date).close,normalized:1e7*byDay.get(date).close/first.open}))};
}
export async function main(args=process.argv.slice(2)) {
  const option=name=>args.find(a=>a.startsWith('--'+name+'='))?.split('=').slice(1).join('=');
  const root=option('data')??join(process.env.LOCALAPPDATA,'MarketLab','research'),output=resolve(option('output')??'outputs/research/candles');
  await mkdir(output,{recursive:true});
  const cache=await specialSession(await buildCache(root,output,{workers:4}),root);
  console.log('CACHE_READY',JSON.stringify({quality:cache.quality,days:cache.days.length}));
  const hashes=[];for(const f of ['./candle-cache.mjs','./candle-session.mjs','./candle-backtest.mjs','./candle-replay-worker.mjs','./run-candles.mjs','../server/adaptive-strategy.mjs'])hashes.push(await readFile(new URL(f,import.meta.url)));
  const results=await runParallel(cache);
  const report={status:'approximate',promote:false,generatedAt:new Date().toISOString(),codeHash:createHash('sha256').update(Buffer.concat(hashes)).digest('hex'),source:{start:cache.start,end:cache.end,days:cache.days,stocks:cache.stocks.length,excludedTypes:cache.excludedTypes,manifestHash:cache.sourceManifestHash,parts:cache.parts.map(p=>({slot:p.slot,sourceHash:p.sourceHash})),specialSession:cache.specialSession,quality:cache.quality},assumptions:ASSUMPTIONS,benchmark:await benchmark(option('index'),cache.days),results};
  await writeFile(join(output,'candle-backtest.json'),JSON.stringify(report,null,2));
  await writeFile(join(output,'candle-backtest.html'),htmlReport(report));
  await writeFile(join(output,'daily.csv'),'scenario,date,equity,cash,pnl,returnPct,positions,paused,staleSymbols\n'+results.flatMap(r=>r.daily.map(d=>[r.scenario.id,d.date,d.equity,d.cash,d.pnl,d.returnPct,d.positions,d.paused,d.staleSymbols.join('|')].join(','))).join('\n')+'\n');
  console.log('RESULT',JSON.stringify(results.map(({scenario,returnPct,maxDrawdownPct,finalEquity,closedCycles,winRatePct,status})=>({scenario,returnPct,maxDrawdownPct,finalEquity,closedCycles,winRatePct,status}))));
  console.log('REPORT',join(output,'candle-backtest.html'));return report;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{console.error(e);process.exitCode=1;});
