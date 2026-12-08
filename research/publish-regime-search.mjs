import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
const privateRoot=join(process.env.LOCALAPPDATA,'MarketLab','regime-study-2025'),r=JSON.parse(await readFile(join(privateRoot,'regime-report.json'))),out='docs/research';await mkdir(out,{recursive:true});
const p=v=>(v>0?'+':'')+v.toFixed(2)+'%',range=xs=>p(Math.min(...xs))+' ~ '+p(Math.max(...xs)),candidate=id=>r.candidates.find(c=>c.id===id),control=id=>r.results.filter(x=>x.id===id),main=r.candidates[0],regimeLeaders=r.candidates.filter(c=>c.allRegimesPositive&&c.minExcess>0),goals=[main,...regimeLeaders.filter(c=>c.id!==main.id).slice(0,2)],defense=r.candidates.filter(c=>c.config.family==='risk'&&c.allRegimesPositive).sort((a,b)=>b.minReturn-a.minReturn)[0],intraday=r.candidates.filter(c=>c.config.intraday),dayCount=Object.values(r.results[0].groups).map(g=>g.days).reduce((a,b)=>a+b,0);
function episodes(row){const out=[];let e;for(const d of row.daily){if(!e||e.regime!==d.regime){e={regime:d.regime,start:d.date,end:d.date,days:0,value:1};out.push(e);}e.end=d.date;e.days++;e.value*=1+d.return;}return out.map(({value,...e})=>({...e,returnPct:(value-1)*100}));}
const brief=row=>{const {daily,trades,holdings,lastPrices,...small}=row;return {...small,episodes:episodes(row)};};
const summary={...r,results:r.results.map(brief),goalShortlist:goals.map(c=>c.id),defensiveComparator:defense.id,verification:{accounts:r.results.length,daysPerAccount:dayCount,cashAndShares:'independent fill replay',feeAndTax:'independent recomputation',netLiquidation:'independent terminal reconstruction',monthlyLink:'verified',newTests:9},publicNotes:'Derived research only; raw price responses and private runtime files omitted.'};
await writeFile(join(out,'2026-12-08-regime-search-summary.json'),JSON.stringify(summary,null,2));
const daily=['id,basis,impact_bps,date,net_liquidation_krw,gross_equity_krw,cash_krw,daily_return,causal_regime,realized_fees_tax_krw,estimated_withholding_krw,exposure'];for(const x of r.results)for(const d of x.daily)daily.push([x.id,x.basis,x.bps,d.date,d.net,d.equity,d.cash,d.return,d.regime,d.costs,d.withheld,d.exposure].join(','));await writeFile(join(out,'2026-12-08-regime-search-daily.csv'),daily.join('\n')+'\n');
const lines=['# 2025년 1월~2026년 12월 7일 시장 국면별 전략 탐색','',`작성일:2026-12-08. ${r.start}~${r.end}, **${r.sessions}거래일·57개 고정 후보+3개 기준·240계좌**. 첫날은 현금/가격 기준일이고 첫 매수 가능일은2025-01-03. 원금1,000만원. 실험ID:${r.runId}.`,'',
'## 결론','',
`수익률 1위는 **${main.id}:60일선·20일 수익률을2개 완료 일봉으로 확인하고 지수ETF/현금을 전환하는 전략**이다. 두 가격 기준×두 거래충격 조건에서 비용 차감 전체 수익률은${range(main.paths.map(x=>x.returnPct))}, 같은 조건의 강한 비교ETF보다 최소+${main.minExcess.toFixed(2)}%p 높았다. 그러나 하락 국면 합산은 음수이고 최대 낙폭은${main.worstDrawdown.toFixed(2)}%다. **모든 순간 수익을 낸 전략은 없으며 운영 승격 후보는0개(promote=false)**다.`,'',
'사용자 목표에 맞춰 아래 세 가지를 후속 검증 후보로 추렸다. 이는 전체 결과를 본 뒤 고른 사후 후보이며, 수익 보장이나 운영 계좌 성과가 아니다. 자동 계산한 서로 다른 세 계열 대표 목록(return-family shortlist)과 별개로, 이 표는 지수 초과 및 세 국면 수익 여부를 우선한 최종 검토 목록이다.','',
'|후속 후보|전체 순수익률 범위|최악 종가낙폭|상승 해당일 누적 최저|하락 해당일 누적 최저|횡보 해당일 누적 최저|최저 지수ETF 초과|',
'|---|---:|---:|---:|---:|---:|---:|',
...goals.map(c=>`|${c.id} ${c.config.label}|${range(c.paths.map(x=>x.returnPct))}|${c.worstDrawdown.toFixed(2)}%|${p(Math.min(...c.paths.map(x=>x.groups.UP.returnPct)))}|${p(Math.min(...c.paths.map(x=>x.groups.DOWN.returnPct)))}|${p(Math.min(...c.paths.map(x=>x.groups.SIDEWAYS.returnPct)))}|+${c.minExcess.toFixed(2)}%p|`),'',
`比較 기준:KODEX200 보유 ${range(control('hold-200').map(x=>x.returnPct))}, KOSPI ETF 보유 ${range(control('hold-kospi').map(x=>x.returnPct))}. KOSPI 가격지수 ${p(r.index.fullReturnPct)}(첫 매수 가능일 시가부터, 지수 자체에는 투자 비용 없음). 가장 강한 ETF까지 초과해야 성공으로 평가했다.`.replace('比較','비교'),'',
`안정성 비교용 ${defense.id}(${defense.config.label})는${range(defense.paths.map(x=>x.returnPct))}, 최악 낙폭${defense.worstDrawdown.toFixed(2)}%, 세 국면 합산 모두 양수였으나 지수를 이기지 못했다. 수익이 났다는 이유로 성공 후보에 포함하지 않는다.`,'',
'## 후보가 실제로 하는 일','',
'- regime-35:전일 이전 자료에서 KODEX200 종가>60일 평균,20거래일 수익률>0이 연속2일이면 다음 시가에 진입한다. 확인된 상승 조건이 깨지면 현금으로 전환한다. 인버스·공매도·레버리지는 쓰지 않는다. 약20% 낙폭을 경험했다.',
'- regime-33:같은60일선·20일 수익률 조건을1일 확인한다. 전체 수익은 1위보다 낮지만 세 국면 합산이 네 실험 경로 모두 양수였다. 하락 구간 최저 약+1.33%는 여유가 작고 반전 시점 손실을 지우지 않는다.',
'- regime-21:국내200·코스닥150·미국S&P500·금·10년국채·CD ETF 중120거래일 수익률>0 및60일선 위인 자산을 비교해1위에 주간 교체한다. 적격 자산이 없으면 현금이다. 하락 해당일 합산도 플러스지만 약28% 낙폭이 있어 안정형이라고 부를 수 없다. 금/채권을 기존 반등 운영에 추가한 것이 아니다.','',
'세 후보 모두 익일/장기 보유가 가능한 연구 전략이다. 현재의 전 전략 당일청산·초기/추가30%·거래대금상위30·최대20종목 정책을 그대로 재현하거나 변경하지 않는다. 당일매매가 필수라면 이 수익을 기대 성과로 사용할 수 없다.','',
'## 당일매매 대안','',
`같은 방향 신호를 사용하되 당일 시가 진입/종가 청산한12개 고정 대안을 추가했다. 가장 좋은 보수적 순위 후보는${intraday[0].id}, 네 경로 수익률${range(intraday[0].paths.map(x=>x.returnPct))}; 어느 후보도 네 경로에서 지수 보유를 이기지 못했다. 일봉 종가 청산 대용 시나리오로서 실제 마감5분 전 호가 체결이나5초 감시를 재현한 결과는 아니다.`,'',
'## 기간 분리와 선택 실패 기록','',
'2025년1~9월은 개발 관찰,10~12월은 선택,2026년은 확인 구간으로 나눴다. 다만2026년 자료는 이전 연구에서 일부 이미 봤으므로 진정한 미관측 검증이 아니다. 전체 수익률 1위를 과거에 미리 골랐다고 설명하지 않는다.','',
'|2025년4분기만으로 고정한 순서|후보|4분기 최소 ETF 초과|2026년 확인 수익률 범위|2026년 최소 비교대상 초과|',
'|---:|---|---:|---:|---:|',
...r.frozenQ4.map((x,i)=>{const c=candidate(x.id);return `|${i+1}|${x.id}|${x.score.toFixed(2)}%p|${range(c.paths.map(p=>p.confirmationReturnPct))}|${c.minConfirmationExcess.toFixed(2)}%p|`; }),'',
'4분기만 보고 단 하나를 선택했다면 regime-29가 먼저였다. 이 전략은2026년 지수를 이기지 못했다. 최종 수익률 상위 후보가 선택 목록에 들어 있었다는 사실과, 사전에 그 후보만 골라 초과수익을 얻었다는 주장은 다르다.','',
'## 모든 순간 수익 여부','',
'국면은 미래 고점/저점으로 자르지 않았다. 전일까지의200ETF 종가가60일선 위이고20일 수익률>+2%이면 상승, 반대이며<−2%면 하락, 나머지는 횡보다. native 기준 상승261일/하락86일/횡보123일, public 기준264/86/120일이다. 표의 국면 수익은 해당 날짜의 계좌 일별 수익률을 비연속 복리 연결한 값이다. 한 번의 하락장 전체를 별도 계좌로 거래한 수익률은 아니다.','',
'|후보|24개 월(12월 일부 포함) 중 수익 월 범위|최악 월수익|연속 하락 국면 중 최악 에피소드|일별 손실일 범위|',
'|---|---:|---:|---:|---:|',
...goals.map(c=>{const rows=r.results.filter(x=>x.id===c.id);const es=rows.flatMap(episodes).filter(e=>e.regime==='DOWN');return `|${c.id}|${Math.min(...rows.map(x=>x.positiveMonths))}~${Math.max(...rows.map(x=>x.positiveMonths))}/24|${p(Math.min(...rows.map(x=>x.worstMonth)))}|${p(Math.min(...es.map(e=>e.returnPct)))}|${Math.min(...rows.map(x=>x.daily.filter(d=>d.return<0).length))}~${Math.max(...rows.map(x=>x.daily.filter(d=>d.return<0).length))}|`; }),'',
'따라서 세 국면 합산이 플러스라는 이유로 매월·매일 또는 모든 개별 하락장에서 수익을 낸다고 해석하면 안 된다. 연속 국면별 시작/종료·수익은 요약JSON에 모두 보존했다.','',
'## 사전 고정한 통과 기준','',
'네 가격/비용 경로 모두에서 전체기간 및2026년 KOSPI 가격지수·두 지수ETF를 초과하고, 세 국면 각각20일 이상/합산 수익>0, 종가 기준 최대 낙폭≤10%, 완전 청산 거래≥5회를 요구했다. 전부 통과한 후보는0개다. 낙폭10%는 이번 연구의 엄격한 비교 기준이며 사용자가 확정한 운영 제한이나 보장 손실한도가 아니다. 결과를 보고 기준을 느슨하게 바꾸지 않았다.','',
'## 자료·가격·실행의 한계','',
'2025년1월~2026년11월26일은 이미 완료된 원본 수집에서8개 ETF의 정규장 분봉을 일별 집계했다.2026년11월27일~12월7일7거래일은 공개 일봉으로 보완했다. 전체 종목 최신 분봉 수집은 제한 오류로 미완료 상태이며 이번 연구가 이를 완료했다는 뜻은 아니다. 추가적인 제한 우회/증권 API 호출이나 원장 수정은 하지 않았다.','',
'과거 분봉과 공개 일봉의 가격 기준 차이가 있어 native(보유 자료 우선+최근 공개 일봉)와 public(전 기간 공개 일봉)을 독립 계산했다. native의2024년 워밍업은2025년1월2일 두 가격 비율로 단순 배율만 맞춰1월3일부터 사용했다. 조정/분배금 기준의 원인은 확정하지 못했다. 결과 차이가 큰 만큼 단일 최고 수익률로 소개하지 않는다. 분배금 현금/정확한 총수익률·과표기준가·호가·체결 잔량은 없고, 최근 연결 구간의 가격 기준 위험도 남아 있다. 공개 일봉의 일부1원 OHLC 역전은5원 허용 오차로 기록하고 원가격을 바꾸지 않았으며 체결에는 시가·종가만 사용했다.','',
'체결은 전일 신호→다음 시가, 매수·매도 각각 최소5원 또는5/10bp 불리한 가격, 편도 수수료1.5bp, 직전20일 평균 거래량1% 한도를 적용했다.3%p 이내 비중 오차는 보유 리밸런싱에서 무시하되 신규 진입/전량 청산에는 적용하지 않는다. 미체결 잔량 재시도·정수 주식·현금 부족·세금·최종 청산 예상 비용을 계산했다. 세금 과표기준가가 없어 기타ETF 양의 가격차익 전체에15.4%를 보수적으로 가정했다. 이는 정확한 법정세액 계산이 아니다. 현금 이자는0이고 실현 비용과 가격 충격을 중복 차감하지 않았다. 일봉 종가 낙폭이므로 장중 최대 손실은 더 클 수 있다.','',
'당시 뉴스·공시·주식 커뮤니티·X의 시각 확인된 전 기간 원문이 없어 이번 규칙에 신호로 넣지 않았다. 현재 게시물로 과거 매매 이유를 꾸미지 않았다.8개 현재 선택 ETF의 생존 편향과 사후 매개변수 탐색 위험도 남아 있다.','',
'## 재현·검증·출처','',
`계산 전 모형·비용·통과 기준을 plan-before-results.json으로 저장했다. 개인 경로를 제외한 계획·입력별/소스 SHA256·모든240개 계좌 요약은 [요약JSON](2026-12-08-regime-search-summary.json), ${daily.length-1}개 일별 관측은 [일별CSV](2026-12-08-regime-search-daily.csv)에 있다. 실행은 collect-regime-assets.mjs → run-regime-search.mjs → publish-regime-search.mjs. 원시 시세와 전체 체결 실험은 비공개 연구 폴더에 보존했다.`,
'',
'240개 계좌에서 체결 내역으로 현금·보유수량·가중 원가·수수료·추정세금·최종 청산 평가를 독립 재합산했고 월별 복리 연결도 일치했다. 신규9개 테스트는 미래 자료 배제·1월2일 기준일·보유 기준의 첫 진입·미소 잔량 전량 매도·과세·거래량 부분체결·인버스 자체 신호·낙폭 대기 종료·당일 청산 회계를 검증한다. 전체 테스트 결과는 변경 기록에 별도로 기록한다.','',
'- [공개 차트 원본 형식(KODEX200)](https://fchart.stock.naver.com/sise.nhn?symbol=069500&timeframe=day&count=1500&requestType=0):수집 시각과 응답 해시 보존.',
'- [KODEX200 공식 상품 안내](https://www.samsungfund.com/etf/product/view.do?id=2ETF01):ETF 가격수익·분배금 및 추적 대상의 구분.',
'- [키움 ETF 안내·과세](https://www.kiwoom.com/m/domestic/stock/VEtfMainView):기타ETF의 실제 과세는 가격차익과 과표증분 등의 세부 기준이 있어 여기서는 근사로 구분.',
'- [AQR 시계열 모멘텀 원 논문 자료](https://www.aqr.com/Insights/Datasets/Time-Series-Momentum-Original-Paper-Data):추세/다중 자산 비교의 연구 배경이며 이번 규칙은 해당 논문의 재현이나 보장된 수익이 아니다.','',
'## 고정된57개 후보 전체 결과','',
'아래는 네 경로 중 가장 낮은 수익률 순이며 범위는 네 경로의 최소~최대다. 지수 초과도 각 경로의 실제 비교대상과 비교한 뒤 최저값이다.','',
'|순위|ID/규칙|수익률 범위|최악 낙폭|세 국면 모두 양수|최저 비교대상 초과|',
'|---:|---|---:|---:|---|---:|',
...r.candidates.map((c,i)=>`|${i+1}|${c.id} ${c.config.label}|${range(c.paths.map(x=>x.returnPct))}|${c.worstDrawdown.toFixed(2)}%|${c.allRegimesPositive?'예':'아니오'}|${c.minExcess.toFixed(2)}%p|`),''];
await writeFile(join(out,'2026-12-08-regime-search.md'),lines.join('\n'));console.log(JSON.stringify({report:join(out,'2026-12-08-regime-search.md'),dailyRows:daily.length-1,goalShortlist:goals.map(c=>c.id),defense:defense.id}));
