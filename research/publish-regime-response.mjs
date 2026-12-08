import{readFile,writeFile}from'node:fs/promises';import{join}from'node:path';import{prepare,sliceResult}from'./regime-search.mjs';
const root=join(process.env.LOCALAPPDATA,'MarketLab','regime-study-2025'),r=JSON.parse(await readFile(join(root,'response-report.json'))),first=JSON.parse(await readFile(join(root,'regime-report.json'))),inputs=JSON.parse(await readFile(join(root,'inputs.json'))),p=v=>(v>0?'+':'')+v.toFixed(2)+'%',range=xs=>p(Math.min(...xs))+' ~ '+p(Math.max(...xs)),base=id=>first.results.filter(x=>x.id===id),native=id=>first.results.find(x=>x.id===id&&x.basis==='native'&&x.bps===5),rows=id=>r.results.filter(x=>x.id===id);
function stats(from,until){const d=prepare(inputs,'native'),a=d.assets['069500'],values=[];for(let at=1;at<a.length;at++){if(d.dates[at]<from||d.dates[at]>until||!a[at]||!a[at-1])continue;values.push({date:d.dates[at],return:a[at].close/a[at-1].close-1,gap:a[at].open/a[at-1].close-1});}const mean=values.reduce((v,x)=>v+x.return,0)/values.length;return {days:values.length,annualVolPct:Math.sqrt(values.reduce((v,x)=>v+(x.return-mean)**2,0)/values.length*252)*100,bigMove3Pct:values.filter(x=>Math.abs(x.return)>=.03).length,bigGap2Pct:values.filter(x=>Math.abs(x.gap)>=.02).length};}
const marketStats={q4:stats('2025-10-01','2025-12-31'),y2026:stats('2026-01-01',r.end)},yearRank=first.models.filter(c=>!['hold','cash'].includes(c.family)).map(c=>({id:c.id,minimum2025:Math.min(...base(c.id).map(x=>sliceResult(x,'2025-01-02','2025-12-31').returnPct)),minimum2026:Math.min(...base(c.id).map(x=>x.windows['confirmation-seen'].returnPct))})).sort((a,b)=>b.minimum2025-a.minimum2025);
function closedNew2026(row){const open={},out=[];for(const t of row.trades){if(t.side==='BUY')open[t.symbol]=t;else if(t.fullyClosed){const b=open[t.symbol];if(b?.date>='2026-01-01')out.push({symbol:t.symbol,entry:b.date,exit:t.date,netPnl:t.gross-t.fee-t.tax-b.gross-b.fee,priceReturnPct:(t.price/b.price-1)*100});delete open[t.symbol];}}return out;}
const series=['regime-22','regime-29','regime-35','hold-200'].map(id=>({id,config:native(id).config,monthly:native(id).monthly,year2025:sliceResult(native(id),'2025-01-02','2025-12-31'),year2026:native(id).windows['confirmation-seen'],closedNew2026:closedNew2026(native(id))})),monthlyDifference=native('regime-35').monthly.filter(x=>x.month.startsWith('2026')).map(x=>({month:x.month,slowPct:x.returnPct,fastPct:native('regime-29').monthly.find(y=>y.month===x.month).returnPct,monthlyRotationPct:native('regime-22').monthly.find(y=>y.month===x.month).returnPct,adaptivePct:rows('response-02').find(x=>x.basis==='native'&&x.bps===5).monthly.find(y=>y.month===x.month).returnPct}));
const sources=[{published:'2026-03-05 (time unverified)',url:'https://bbn.kiwoom.com/rfSI1284.pdf',role:'Contemporaneous market context: Middle East event, AI concerns and prior rapid rally; not used for trading decisions.'},{published:'2026-03-05 (time unverified)',url:'https://file.hanaw.com/download/research/FileServer/WEB/strategy/strategy/2026/03/04/AAW_20260305.pdf',role:'Contemporaneous asset allocation context and credit/liquidity risk; not used for trading decisions.'},{published:'2026-10-19T07:43:52+09:00',url:'https://www3.edaily.co.kr/News/Read?mediaCodeNo=257&newsId=02033606645614560',role:'Report discussing July and October semiconductor concentration/AI credit risks; cannot be treated as July information.'}];
const summary={...r,results:r.results.map(({daily,trades,holdings,lastPrices,events,...x})=>({...x,eventCounts:events.reduce((o,e)=>(o[e.type]=(o[e.type]??0)+1,o),{}),losingMonths:x.monthly.filter(m=>m.returnPct<0).length})),marketStats,yearRank,attribution:series,monthlyDifference,sources,status:'posthoc-response-research',promote:false};await writeFile('docs/research/2026-12-08-regime-response-summary.json',JSON.stringify(summary,null,2));
const daily=['id,basis,impact_bps,date,net_liquidation_krw,cash_krw,daily_return,causal_regime'];for(const x of r.results)for(const d of x.daily)daily.push([x.id,x.basis,x.bps,d.date,d.net,d.cash,d.return,d.regime].join(','));await writeFile('docs/research/2026-12-08-regime-response-daily.csv',daily.join('\n')+'\n');
const lines=['# 2025년 선택 전략의 2026년 순위 역전:시장 원인과 대응 실험','',`2026-12-08. 1차 고정57개 후보 결과를 분석한 뒤 **대응8모델×두 가격×두 비용=32개 새 실험**을 계획하고 계산했다.2025-01-02~${r.end} 470거래일, 첫날 현금 기준. 새로운 미관측 검증이 아니며 기존 운영 전략을 바꾸지 않는다. 1차240개와 합쳐272개 고유 계좌 시나리오다. 대응 실험ID:${r.runId}.`,'',
'## 무엇의1위였는지 정정','',
'앞서 설명한 regime-29의1위는2025년 **4분기만으로 선택한 순위**다.2025년 전체 후보1위는 regime-22(120일 모멘텀·60일 추세·월간1위 자산 교체)였다. 네 경로 최저2025수익으로도 이 순위가 같았다. 비교용 지수ETF는 전략 후보와 분리했으므로 후보1위가 곧 지수를 이겼다는 뜻도 아니다.','',
'|대상|2025년 전체 수익률 범위|2026년 수익률 범위|2026년 최악 종가낙폭|',
'|---|---:|---:|---:|',
...['regime-22','regime-29','regime-35','hold-200'].map(id=>`|${id} ${native(id).config.label}|${range(base(id).map(x=>sliceResult(x,'2025-01-02','2025-12-31').returnPct))}|${range(base(id).map(x=>x.windows['confirmation-seen'].returnPct))}|${Math.max(...base(id).map(x=>x.windows['confirmation-seen'].maxDrawdownPct)).toFixed(2)}%|`),'',
'regime-22는2025년에도200ETF보유보다 낮았다.2026년에는 한층 뒤처졌다. 이 전략을 최종 운영 승자로 고를 근거는 없으며, 두 기간에 다른 방식으로 실패한 메커니즘을 고치는 것이 이번 실험이다.4분기 선택1위regime-29와2위regime-31의 보수적 초과수익 점수 차이도 약0.0095%p에 불과했다. 짧은 기간의 근소한 우위를 안정적인 우월성으로 받아들이면 안 된다.','',
'## 시장이 어떻게 달라졌나','',
'|보유 분봉 집계 우선 가격·동일 산식|2025년4분기|2026년1월~12월7일|',
'|---|---:|---:|',
`|관측 거래일|${marketStats.q4.days}|${marketStats.y2026.days}|`,
`|일간 종가 수익률의 연환산 변동성|${marketStats.q4.annualVolPct.toFixed(2)}%|${marketStats.y2026.annualVolPct.toFixed(2)}%|`,
`|절대 일간 변동≥3%|${marketStats.q4.bigMove3Pct}일|${marketStats.y2026.bigMove3Pct}일|`,
`|절대 전일종가→시가 변화≥2%|${marketStats.q4.bigGap2Pct}일|${marketStats.y2026.bigGap2Pct}일|`,
'|전일 기준 하락 국면으로 분류된 일수|0일|71일|','',
'2025년4분기에는 이번 국면 정의에서 하락 표본이0일이다. 강한 상승 중 조정을 잘 통과한 전략을 선택했지만, 급락·갭·반복 반등 대응력을 그 선택 구간으로 검증하지 못했다. 변동성·큰 변동 빈도가 크게 증가한2026년에 같은 매매 주기를 유지한 것이 핵심 취약점이다. 인과관계는 동일 시장에서의 모형 반사실 비교이며 특정 뉴스의 단독 효과를 통계적으로 식별한 결과는 아니다.','',
'당시 시장 문맥도 가격 패턴과 맞물린다.3월5일 키움 보고서는 중동 지정학 위험, AI 관련 우려, 급격한 선행 상승을 함께 지적했다. 이는 단순한 완만한 조정과 구분되는 충격이었다. [키움 당일 보고서](https://bbn.kiwoom.com/rfSI1284.pdf). 하나의3월 자산배분 자료도 유동성·신용 위험을 다뤘다. [하나 자료](https://file.hanaw.com/download/research/FileServer/WEB/strategy/strategy/2026/03/04/AAW_20260305.pdf).','',
'10월19일 보도에 실린 증권사 분석은7월 반도체 쏠림·급등 피로와10월 AI 투자/신용 우려를 구분했다. 업종 집중 상승 후 같은 지수의 위험이 달라질 수 있다는 문맥이다.10월 기사는7월 당시 신호로 소급 사용하지 않았다. [이데일리·유진증권 분석](https://www3.edaily.co.kr/News/Read?mediaCodeNo=257&newsId=02033606645614560).','',
'## 거래 내역으로 확인한 실패 경로','',
'**월간 교체(regime-22):위험 점검까지 달력에 묶였다.** 실제 native/5bp 연구 체결에서4월1일200ETF를 팔고CD ETF로 옮겼다가5월4일 다시200ETF를 샀다.4월200ETF는+32.43%인데 이 전략은+6.08%에 그쳤다. 반대로7월 급락 때는8월3일까지200ETF 매도가 늦어져7월−21.44%,10월에도 재진입 후−16.54%였다.120일 과거 상승률과 월간 교체는 상승장 지속에는 유리했지만 반전 시점에는 늦었다.','',
'**20일선(regime-29):반복 반등을 새 상승으로 받아들였다.**2026년 진입하고 청산까지 끝난12건 중9건이 비용 후 손실이었다(native/5bp).6월9일 매도→10일 재매수→11일 매도,15일 재매수→24일 매도,25일 재매수→30일 매도를 반복했다.6월 계좌는−19.43%였고, 같은 달60일선2일 확인 전략은+2.79%였다. 주범을 수수료 하나로 돌릴 수 없다. 큰 가격 변동을 오가며 보유 시점을 놓친 영향이 컸다.','',
'**단순히 느린 것이 항상 좋은 것도 아니다.**3월 급락은60일선 전략에도 손실을 냈고,10월에는 빠른20일선이−0.94%로 느린60일선−4.73%보다 방어가 나았다. 따라서 매년 승자를 갈아끼우거나 선 하나를 더 길게 만드는 방식만으로 모든 국면을 해결했다고 설명할 수 없다.','',
'|2026년·native/5bp|월간 교체|20일선1일확인|60일선2일확인|대응02|',
'|---|---:|---:|---:|---:|',
...monthlyDifference.map(x=>`|${x.month}|${p(x.monthlyRotationPct)}|${p(x.fastPct)}|${p(x.slowPct)}|${p(x.adaptivePct)}|`),'',
'월 수익은 앞 달 말 계좌 평가 대비이며 월말을 넘은 보유의 손익도 포함한다. 일부 날짜의 사후 기사로 모든 거래 이유를 설명하거나 같은 달 수익률 차이를 한 요인의 순수 인과 효과로 단정하지 않는다.','',
'## 대응 규칙과 실제 재시험','',
'대응01은 기존 월간 리더 선정을 유지하되 매일 해당 자산의60일선·20일 수익률을 점검한다. 대응02는 여기에 전일 기준20일 연환산 변동성>35%이면 새 주에 리더를 재검토한다. CD를 제외한 선택 자산이60일선 아래이고20일 수익률≤0이면 다음 시가에 매도한다. 정상 시장에서는 월간 교체, 흔들림이 큰 시장에서는 주간 재검토·일일 위험 점검이다. 연도/특정 사건 날짜를 규칙에 넣지 않았다.','',
'대응08은 대응02의 목표 비중에 min(1,25%/전일20일 연환산 변동성)을 곱한다. 변동성이 커질수록 현금을 남긴다. 최초 급락 전 뉴스 예측이나 장중 손절을 재현하는 규칙이 아니므로 갭 손실과 급반등 기회비용은 남는다. 나머지5개는 확인 간격, 신호 속도 전환, 고정 분산, 급락 대기, 비중 축소를 분리해 시험했다. 계획은 결과 계산 전에 저장했고 결과를 보고 수치를 다시 맞추지 않았다.','',
'|대응 모델|전체 수익률 범위|2026년 수익률 범위|전체 최악 종가낙폭|세 국면 합산 모두 양수|모든 경로 지수 초과|',
'|---|---:|---:|---:|---|---|',
...r.rank.map(x=>`|${x.id} ${x.label}|${range(x.paths.map(p=>p.returnPct))}|${range(x.paths.map(p=>p.y2026))}|${x.worstMdd.toFixed(2)}%|${x.allRegimesPositive?'예':'아니오'}|${x.minExcess>0&&x.minConfirmationExcess>0?'예':'아니오'}|`),'',
'## 후속 후보와 남은 문제','',
'- **수익·국면 대응 우선:대응02.** 월간 원형보다 수익과 낙폭이 네 경로 모두 개선됐다.4월 성과는+6.08%→+29.73%,7월은−21.44%→−15.16%,10월은−16.54%→−4.70%(native/5bp). 그러나3월은 약−19.84%여서 급락을 해결한 모델은 아니다. 네 경로 최소 수익률은1차 최고보다 조금 높았으나 각 경로에서60일선 최고 모델을 모두 이기지는 못했다.',
'- **낙폭을 더 줄인 비교 후보:대응08.** 최대 낙폭을 약14.02%로 줄이고 네 경로에서 전체/2026 지수를 초과했다. 대신 대응02보다 수익이 낮다. 종가 낙폭10% 기준은 통과하지 못했다.',
'- **가장 낮은 낙폭 후보:대응05.** 약10.31% 낙폭과 지수 초과를 보였지만 하락 해당일 합산은 음수다. 결과를 본 뒤 비중 목표를 소폭 낮춰 기준을 억지로 통과시키지 않았다.',
'- 대응04는 이 표본에서60일선 원형과 같은 계좌 경로였다. 신호 속도 전환이라는 이름만으로 추가 효용을 인정하지 않는다. 급락3일 대기는 반등도 놓칠 수 있어 원래 최고 전략보다 수익이 낮았다.','',
'대응02는24개 월 중7개 월에 손실이었다(native/5bp). 세 국면 합산이 양수여도 모든 하락 에피소드·월·일의 수익은 아니다. 이번 반전 분석을 보고 설계했으므로2026년 성과는 재학습한 과거 성과다. 신규 미관측 기간의 그림자 계좌와 변동성 급변/갭·재진입 기록이 쌓이기 전에는 운영 자동 교체나 수익 보장을 할 수 없다. 현행 모의 계좌·정책·실주문 경로는 그대로 유지했다.','',
'## 재현·검증','',
'가격 기준/최근7일 공개 일봉·분배금 누락·추정 과세·시가 충격/종가 청산 평가·거래량 한도 가정은 [1차 보고서](2026-12-08-regime-search.md)와 같다. 특히 단타 정책의 재현이 아니라 익일 보유가 가능한 자산 배분 실험이다. 뉴스는 원인 해석용 출처이며 자동 매매 신호로 투입하지 않았다. 당시 시각이 검증된 전체 뉴스 아카이브를 확보했다는 주장도 하지 않는다.','',
`[요약·시장 통계·월별 기여·원인별 거래JSON](2026-12-08-regime-response-summary.json), [32개 새 계좌의 일별${daily.length-1}행CSV](2026-12-08-regime-response-daily.csv). 소스/계획 해시와 비공개 전체 실험 원본을 보존했다. 실행:run-regime-response.mjs → publish-regime-response.mjs.32계좌 모두 체결별 현금·수량·가중원가·수수료/추정세금·최종 청산 평가를 독립 재합산했다.`,
'',
'새5개 테스트는특정 시점 이후 미래 자료를 바꿔도 이전 시점 결과가 같음, 월간 리더의 월중 위험 점검, 확인 간격의 보유/신규 차이, 급락 대기 종료, 추세 효율의 미래 배제를 검증한다. 전체 테스트 결과는 변경 기록에 보존한다.',''];
await writeFile('docs/research/2026-12-08-regime-response.md',lines.join('\n'));console.log(JSON.stringify({marketStats,yearLeader:yearRank[0],candidates:r.rank.map(({paths,...x})=>x),dailyRows:daily.length-1}));
