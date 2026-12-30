import { marketStateSummary, intradayStateSummary, bindExpandablePanels, preserveDisclosureState } from './dashboard-panels.mjs?v=20261215-trend-entry';
import { renderHoldingsDonut } from './holdings-donut.mjs';
import {tradingTimeline} from './trading-time.mjs?v=20261130-market-hours';
import { groupTradeFills } from '/trade-groups.mjs';
import { initPatterns } from './patterns.js?v=20261126-patterns1';
import { initTradeChart } from './trade-chart.js?v=20261126-tv3';
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const paths = {
  brand: '<path d="M5.5 18V12m6.5 6V6m6.5 12V9"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.4"/><rect x="14" y="3" width="7" height="7" rx="1.4"/><rect x="3" y="14" width="7" height="7" rx="1.4"/><rect x="14" y="14" width="7" height="7" rx="1.4"/>',
  list: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8m-8 4h5"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M9 3h6l.4 2.5 2.3 1.3 2.3-.9 3 5.2-2 1.7v2.4l2 1.8-3 5.1-2.3-.9-2.3 1.3L15 25H9l-.4-2.5-2.3-1.3-2.3.9-3-5.1 2-1.8v-2.4l-2-1.7 3-5.2 2.3.9 2.3-1.3Z" transform="translate(2 0) scale(.84)"/>',
  globe: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
  eye: '<path d="M2.5 12s3.3-6 9.5-6 9.5 6 9.5 6-3.3 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.5"/>',
  link: '<path d="M10 13.7a4 4 0 0 0 5.7 0l4-4a4 4 0 0 0-5.7-5.7l-1.8 1.8m1.9 4.5a4 4 0 0 0-5.7 0l-4 4a4 4 0 0 0 5.7 5.7l1.8-1.8"/>',
  wallet: '<path d="M20 8V6a2 2 0 0 0-2-2H6A2 2 0 0 0 4 6v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2M4 8h15a2 2 0 0 1 2 2v6h-5a4 4 0 0 1 0-8m.8 4h.15"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4m8-4v4m-8 7h3m2 0h3m-8 3h3"/>',
  coins: '<ellipse cx="10" cy="7" rx="6" ry="3"/><path d="M4 7v4c0 1.7 2.7 3 6 3 1.2 0 2.2-.2 3-.45M4 11v4c0 1.7 2.7 3 6 3h1m5-11v3"/><circle cx="17.5" cy="16" r="3.5"/>',
  chart: '<path d="M4 19V5m0 14h16M7 15l4-4 3 2 5-6m-4 0h4v4"/>',
  play: '<path d="M8 5l11 7-11 7z"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5m-18 4 9 5 9-5"/>',
  timer: '<circle cx="12" cy="13" r="8"/><path d="M12 13V9m0-7h0m-2 0h4m4 4 1.5-1.5"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 1 1 8 0v3m-4 4v3"/>',
};
function icon(name) {
  return '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">' + (paths[name] ?? "") + '</svg>';
}
function refreshIcon(element) {
  element.querySelector(":scope > svg")?.remove();
  element.insertAdjacentHTML("afterbegin", icon(element.dataset.icon));
}
$$("[data-icon]").forEach(refreshIcon);
const n = new Intl.NumberFormat("ko-KR");
const fixed = new Intl.NumberFormat("ko-KR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dateFmt = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
const axisFmt = new Intl.DateTimeFormat("en", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric" });
const sign = value => value > 0 ? "+" : value < 0 ? "−" : "";
const money = value => n.format(value) + "원";
const dollars = value => "$" + fixed.format(value);
const signed = value => sign(value) + money(Math.abs(value));
const pct = value => sign(value) + fixed.format(Math.abs(value)) + "%";
const tone = value => value > 0 ? "gain" : value < 0 ? "loss" : "";
function stamp(value) {
  if (!value) return "—";
  const parts = Object.fromEntries(dateFmt.formatToParts(value).map(part => [part.type, part.value]));
  return parts.month + "." + parts.day + " " + parts.hour.padStart(2, "0") + ":" + parts.minute.padStart(2, "0");
}
const safe = value => String(value ?? "").replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
const defaultState = {
  initial: 10000000, limit: 20, start: "2026-11-25", end: null, connected: false, finished: false, batchEnabled: false,
  totals: { total: 10000000, cash: 10000000, realized: 0, pnl: 0 }, history: [], positions: [], trades: [], scans: [],
};
const demoAt = Date.parse("2026-12-10T15:00:00+09:00");
const demoPositions = [
  { name: "삼성전자", type: "주식", symbol: "005930", quantity: 23, entry: 72200, price: 74800, quoteTime: demoAt },
  { name: "KODEX 200", type: "ETF", symbol: "069500", quantity: 42, entry: 34400, price: 35950, quoteTime: demoAt },
  { name: "현대차", type: "주식", symbol: "005380", quantity: 7, entry: 225000, price: 235200, quoteTime: demoAt },
];
const sampleHistory = [10000000, 10081000, 10044500, 10170000, 10125300, 10205000, 10233700, 10203300, 10382000, 10391000,
  10335000, 10445000, 10390800, 10450300, 10428000, 10594300, 10667400];
const demo = {
  ...defaultState, latest: { at: demoAt, observed: 1814, universe: 1824, etfs: 873, index: 3291.42, indexChange: 0.84 },
  connected: true, batchEnabled: true, now: demoAt, next: demoAt + 3600000,
  history: sampleHistory.map((total, i) => ({ total, time: demoAt - (sampleHistory.length - 1 - i) * 86400000 })),
  positions: demoPositions, totals: { total: 10667400, cash: 5790700, realized: 471100, pnl: 667400 },
  trades: [
    { id: "1", time: demoAt - 8 * 86400000, name: "삼성전자", type: "주식", symbol: "005930", side: "BUY", quantity: 23, price: 72200, amount: 1660600, reason: "최근 분봉 +0.82% · 호가 간격 0.14%", realized: 0, total: 10382000, totalPnl: 382000 },
    { id: "2", time: demoAt - 3 * 86400000, name: "KODEX 200", type: "ETF", symbol: "069500", side: "BUY", quantity: 42, price: 34400, amount: 1444800, reason: "직전 시간 +0.48% · 최근 분봉 +0.30%", realized: 0, total: 10445000, totalPnl: 445000 },
    { id: "3", time: demoAt - 2 * 86400000, name: "현대차", type: "주식", symbol: "005380", side: "BUY", quantity: 7, price: 225000, amount: 1575000, reason: "최근 분봉 +0.65% · 외국인·기관 순매수", realized: 0, total: 10428000, totalPnl: 428000 },
    { id: "4", time: demoAt, name: "SK하이닉스", type: "주식", symbol: "000660", side: "SELL", quantity: 5, price: 238500, amount: 1192500, reason: "매수가 대비 +5.53% 상승으로 익절 기준 도달", realized: 62500, total: 10667400, totalPnl: 667400 },
  ],
  scans: [{ time: demoAt, status: "ok", message: "1건의 모의 거래를 기록했습니다.", tradeCount: 1 }],
};
let data = defaultState;
let selectedMarket = location.pathname.startsWith("/us") ? "US" : "KR";
const isUs = () => selectedMarket === "US";
fetch('/api/auth/me').then(r=>r.ok?r.json():null).then(user=>{
  if(user?.role==='owner') document.querySelector('#mirror-link')?.removeAttribute('hidden');
}).catch(()=>{});
const isDashboard = () => ["/", "/us"].includes(page);
const dashboardPath = () => isUs() ? "/us" : "/";
const tradesPath = () => isUs() ? "/us/trades" : "/trades";
const reviewsPath = () => isUs() ? "/us/reviews" : "/reviews";
let reviewMonth = null, reviewDate = null, reviewMarket = null, loadingReview = null;
const reviewCache = new Map();
let preview = false;
let loaded = false;
let failure = "";
let tickQuotes = {};
let page = "/";
let filter = "ALL";
let range = "all";
let refreshTask = null;
let announced = null;
let manualRunning = false;
let manualRequestId = null;
const sellingPositions=new Set(),saleRequestIds=new Map();
let health = null, modelFormVersion = null, lastAlertId = null;

async function request(path, payload) {
  if (isUs() && ["/api/state", "/api/quotes", "/api/manual-run", "/api/model"].includes(path)) path = path.replace("/api/", "/api/us/");
  const response = await fetch(path, payload === undefined ? undefined : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
  });
  if (response.status === 401) { location.replace("/login"); throw new Error("로그인이 만료됐습니다."); }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "서버에 연결할 수 없습니다.");
  return result;
}

function setText(selector, value) {
  $(selector).textContent = value;
}

function showNotice(message, error = false) {
  const banner = $("#notice");
  banner.hidden = !message;
  banner.textContent = message || "";
  banner.classList.toggle("error", error);
}

function current() {
  if (preview) return demo;
  if (!Object.keys(tickQuotes).length) return data;
  const positions = data.positions.map(position => {
    const quote = tickQuotes[position.symbol];
    return quote && quote.time >= position.quoteTime ? { ...position, price: quote.price, quoteTime: quote.time,
      ...(isUs() ? { priceUsd: quote.priceUsd, fxRate: quote.fxRate, valueKrw: Math.floor(quote.priceUsd * quote.fxRate * position.quantity + 1e-7) } : {}) } : position;
  });
  const marketValue = positions.reduce((sum, p) => sum + (isUs() ? p.valueKrw : p.price * p.quantity), 0);
  const total = data.totals.cash + marketValue;
  return { ...data, positions, totals: { ...data.totals, total, pnl: total - data.initial } };
}

function table(headers, rows) {
  return '<div class="table-scroll" tabindex="0"><table><thead><tr>' + headers.map(name => '<th scope="col">' + name + '</th>').join("") +
    "</tr></thead><tbody>" + rows.join("") + "</tbody></table></div>";
}

function emptyImage(image, title, description) {
  return '<div class="empty"><span class="metric-icon purple">' + icon(image) + "</span><strong>" + title + "</strong><span>" + description + "</span></div>";
}

function tradeList(trades, emptyText, grouped = true) {
  if (grouped) trades = groupTradeFills(trades);
  if (!trades.length) return emptyImage("list", emptyText, "기록된 거래의 금액과 손익이 여기에 표시됩니다.");
  return table(["체결 시각", "종목", "구분", "거래 금액", "매매 이유", "거래 실현손익", "총 평가자산"], trades.map(t => {
    const buy = t.side === "BUY";
    return '<tr class="trade-chart-row" data-trade-chart="' + safe(t.id) + '"><td>' + stamp(t.time) + (t.sessionKind === "NXT_AFTER" ? '<div class="small">NXT 지원종목 애프터 · 통합 시세 모의</div>' : '') + (t.source === "manual" ? '<div class="small">수동 실행</div>' : t.source === "event" ? '<div class="small">뉴스·공시 반응</div>' : t.source === "monitor" ? '<div class="small">보유 감시 체결</div>' : '') +
      '</td><td class="symbol"><button type="button" class="trade-chart-link" data-trade-chart="' + safe(t.id) + '" aria-label="' + safe(t.name) + ' ' + (buy ? '매수' : '매도') + ' 차트 보기">' + safe(t.name) + ' <span aria-hidden="true">차트</span></button><span class="small">' +
      safe(t.symbol) + " · " + safe(t.type) + '</span></td><td><span class="side ' + (buy ? "buy" : "sell") + '">' +
      (buy ? "매수" : "매도") + '</span></td><td><strong>' + money(t.amount) + '</strong><div class="small">' +
      n.format(t.quantity) + (t.fills ? "주 · 평균 " : "주 × ") + (t.market === "US" ? dollars(t.priceUsd) + " · 환율 " + fixed.format(t.fxRate) + "원" : money(t.price)) +
      (t.costs ? '<div class="small">현금 정산 ' + money(t.cashAmount) + ' · 비용 ' + money(t.costs.commission + t.costs.transactionTax + t.costs.fxSpread+(t.costs.estimatedWithholding??0)) + '</div>' : '') + '</div></td><td class="reason">' + safe(t.reason) +
      '<div class="small">' + safe(t.strategyVersion ?? '이전 모의 방식') + '</div></td><td class="' +
      tone(t.realized) + '">' + signed(t.realized) + '</td><td class="total"><strong>' + money(t.total) +
      '</strong><span class="small ' + tone(t.totalPnl) + '">누적 ' + signed(t.totalPnl) + "</span></td></tr>" + (t.fills ?
      '<tr><td colspan="7"><details data-disclosure-key="trade-' + safe(t.id) + '"><summary>부분 체결 ' + t.fills.length + '건 · 최초 ' + stamp(t.firstFillTime) +
      ' · 상세 보기</summary>' + tradeList(t.fills, "", false) + '</details></td></tr>' : "");
  }));
}

function indicatorPositionText(p){
  const r=p.adaptive;if(r?.version!=='adaptive-v2-indicators')return '';
  const m=r.plan?.indicators,price=v=>Number.isFinite(v)?(isUs()?dollars(v):money(v)):'—',f=v=>Number.isFinite(v)?v.toFixed(2):'—';
  const values=m?'RSI14 '+f(m.rsi14)+' · EMA9/21 '+price(m.ema9)+' / '+price(m.ema21)+' · MACD '+f(m.macd.histogram)+' · ADX14 '+f(m.adx14)+' · ATR14 '+price(m.atr14)+' · 볼린저 %B '+f(m.bollinger.percentB)+' · 스토캐스틱 K/D '+f(m.stochastic.k)+' / '+f(m.stochastic.d)+' · 최근 분봉 VWAP '+price(m.vwap)+' · 거래량배수 '+f(m.rvol)+' · OBV압력 '+f(m.obvPressure):'완료 분봉과 시장 자료 확인 중';
  return '<details class="indicator-detail" data-disclosure-key="holding-'+safe(p.symbol)+'"><summary>보조지표 · '+(m?'동적 보완 중':'자료 확인 중')+'</summary><span class="small">'+safe(values)+'<br>동적 보호 '+price(r.stopPrice)+(r.targetPrice?' · 목표 '+(r.targetPrice?price(r.targetPrice):'확인 중'):'')+(r.trailingStop?' · 추적 보호 '+price(r.trailingStop):'')+'</span></details>';
}
function adaptivePositionText(p){
  if(p.directional){const price=isUs()?dollars:money;return '<span class="small">상승장 1배 지수추종 · ATR 손절 '+price(p.directional.stopPrice)+' · 추세 이탈/정규장 마감 전 청산</span>';}
  if(p.inverse){const price=isUs()?dollars:money;return '<span class="small">하락장 1배 인버스 · ATR 손절 '+price(p.inverse.stopPrice)+' · 시장 회복/정규장 마감 전 청산</span>';}
  if(p.reversal){const r=p.reversal,price=isUs()?dollars:money;return '<span class="small">'+(isUs()?'미국':'국내')+' 반등 · '+(r.stopPrice?'ATR 손절 '+price(r.stopPrice)+' ('+r.stopPct.toFixed(2)+'%)':'ATR 확인 중 · 임시 보호 '+price(r.temporaryStop))+' · 전일 5일선 회복/5거래일 청산</span>';}
  const r=p.adaptive;if(!r)return '';
  const names={UP:'상승 추세',DOWN:'하락 추세',RANGE:'횡보',RECOVERY:'반등 확인',VOLATILE:'변동성 확대',THIN:'거래량 부족',WARMUP:'자료 확인 중'};
  const price=v=>isUs()?dollars(v):money(v);
  return '<span class="small">'+safe(names[r.mode]??'자료 확인 중')+' · 손절 '+price(r.stopPrice)+' · 목표 '+price(r.targetPrice)+(r.trailingStop?' · 추적 보호 '+price(r.trailingStop):'')+'</span>';
}

function positionsList(positions) {
  if (!positions.length) return emptyImage("layers", "보유 종목이 없습니다", "모의 매수가 체결되면 이곳에서 확인할 수 있습니다.");
  return table(["종목", "수량", "매수가", "최근 체결가", "평가금액", "평가손익", "직접 매도"], positions.map(p => {
    const pnl = isUs() ? p.valueKrw - p.costKrw : (p.price - p.entry) * p.quantity;
    const waiting=data.analytics?.pendingOrders?.some(o=>o.symbol===p.symbol&&o.side==='SELL'&&o.source==='manual'),busy=sellingPositions.has(selectedMarket+':'+p.symbol);
    const sellButton='<button type="button" class="button secondary" data-sell-symbol="'+safe(p.symbol)+'" title="모의 전량 매도 · 당일 재매수 보류" '+(preview||!loaded||failure||manualRunning||waiting||busy?'disabled':'')+'>'+(busy?'요청 중':waiting?'매도 대기':'전량 매도')+'</button>';
    return '<tr><td class="symbol"><strong>' + safe(p.name) + '</strong><span class="small">' + safe(p.symbol) + " · " +
      safe(p.type) + "</span>" + (p.tacticalIntraday?'<span class="small">'+(p.tacticalIntraday.model?'모멘텀 · ':'현금 병행 단타 · ')+safe(p.tacticalIntraday.kind)+' · '+(p.tacticalIntraday.leveraged?'레버리지 ETF':p.tacticalIntraday.early?'장 초반 주식':p.tacticalIntraday.kind==='RELATIVE_HIGH'?'시장 독립 신고가 돌파':p.tacticalIntraday.direction==='DOWN'?'하락장 1배 인버스':'상승장 주식')+'</span>':'') + adaptivePositionText(p) + (p.stagedEntry&&!p.tacticalIntraday?'<span class="small">'+(p.stagedEntry.adopted?'기존 보유 추적':'단계 '+p.stagedEntry.stage)+' · 확인 후 단계별 추가매수</span>':'') + indicatorPositionText(p) + (!data.analytics?.intradayPolicy?.allowsCarry&&p.intraday?'<span class="small">당일매매 · 정규장 마감 전 청산</span>':'') + (!data.analytics?.intradayPolicy?.allowsCarry&&p.intradayLeverage?'<span class="small">레버리지 · 정규장 마감 전 당일 청산</span>':'') + "</td><td>" + n.format(p.quantity) + "주</td><td>" + (isUs() ? dollars(p.entryUsd) : money(p.entry)) +
      "</td><td>" + (isUs() ? dollars(p.priceUsd) : money(p.price)) + '<div class="small">' + stamp(p.quoteTime) + "</div></td><td>" + money(isUs() ? p.valueKrw : p.quantity * p.price) +
      '</td><td class="' + tone(pnl) + '">' + signed(pnl) + " (" + pct(100 * pnl / (p.entry * p.quantity)) + ")</td><td>"+sellButton+"</td></tr>";
  }));
}

function openingNewsBrief(news) {
  if (!news) return '<p class="news-summary">' + (isUs() ? "미국장 개장 회차가 완료되면 개장 전 뉴스와 판단을 표시합니다." : "09시 회차가 완료되면 확인한 미국 뉴스와 판단을 표시합니다.") + '</p>';
  const outlook = { cautious: "시장 부담", positive: "시장 우호", neutral: "중립" }[news.stance];
  const items = news.items.filter(item => item.link.startsWith("https://")).map(item => '<li><a href="' + safe(item.link) +
    '" target="_blank" rel="noopener noreferrer">' + safe(item.title) + '</a><small>' + safe(item.source) + ' · ' +
    stamp(item.time) + (item.themes.length ? ' · ' + safe(item.themes.join(' · ')) : '') + '</small></li>');
  return '<p class="news-summary"><span class="plain-badge">' + safe(outlook) + '</span> ' + safe(news.message) + '</p>' +
    '<p class="news-meta">' + stamp(news.from) + '–' + stamp(news.until) + ' · 관련 뉴스 ' + n.format(news.count) +
    '건 · 피드 ' + n.format(news.available) + '/' + n.format(news.feedCount) + (news.fallbackWindow ? ' · 24시간 기준' : '') + '</p>' +
    (items.length ? '<ul class="news-items">' + items.join('') + '</ul>' : '');
}

let scalpAccount=null,mirrorTask=null;
async function showMirror(){
 const panel=$('#mirror-panel');
 try{
  mirrorTask??=(async()=>{
   panel.textContent='실계좌 시뮬레이션 불러오는 중…';
   const response=await fetch('/mirror-panel',{cache:'no-store'});
   if(response.status===401){location.replace('/login');return;}
   if(!response.ok)throw Error('소유자 계정에서만 조회할 수 있습니다.');
   const template=document.createElement('template');
   template.innerHTML=await response.text();
   const style=document.createElement('link');
   style.rel='stylesheet';style.href='/mirror.css';
   panel.replaceChildren(style,template.content);
   return import('/mirror.js');
  })();
  const mod=await mirrorTask;
  if(page==='/mirror')await mod?.refreshMirror();
 }catch(e){mirrorTask=null;panel.textContent='실계좌 화면을 열지 못했습니다. '+e.message;}
}
function gapResults(g,panel){
 if(!g)return '';
 const rate=x=>Number.isFinite(x)?pct(x):'—';
 const cash=x=>Number.isFinite(x)?signed(x):'—';
 const p=g.position;
 const rows=g.history.map(t=>'<tr><td>'+safe(t.date)+'</td><td>'+rate(t.gap)+'</td><td>'+rate(t.move)+'</td>'+
  '<td>'+(t.symbol==='069500'?'코스피200':t.symbol==='114800'?'인버스':'—')+'</td>'+
  '<td>'+(t.price?(t.quantity??1)+'주':'—')+'</td><td>'+(t.paid?money(t.paid):'—')+'</td>'+
  '<td>'+(t.price?stamp(t.time)+' · '+money(t.price):'—')+'</td><td>'+(t.sold?stamp(t.soldAt)+' · '+money(t.sold):safe(t.reason))+'</td>'+
  '<td class="'+tone(t.pnl??0)+'">'+cash(t.pnl)+'</td><td>'+rate(t.ret)+'</td><td>'+rate(t.benchmark)+'</td><td>'+
  rate(Number.isFinite(t.benchmark)?t.ret-t.benchmark:null).replace('%','%p')+'</td></tr>');
 return panel('코스피 갭 전략 · 별도 모의매매',
  '<p><strong>'+safe(g.status)+'</strong> · 가상 원금 '+money(g.seed)+' · 단타 통합 잔고와 별도 집계</p>'+
  '<div class="metrics">'+[['평가자산',money(g.total)],['누적 실현손익',cash(g.realized)],['청산 / 승률',g.count+'건 · '+(g.count?fixed.format(100*g.wins/g.count)+'%':'—')],
   ['거래당 평균',rate(g.average)],['지수 대비 평균 ('+g.paired+'건)',rate(g.excess).replace('%','%p')],['최대 낙폭',g.count?cash(g.dd):'—']].map(([l,v])=>'<div class="metric card"><div><span>'+l+'</span><strong>'+v+'</strong></div></div>').join('')+'</div>'+
  (p?'<p>'+safe(p.symbol)+' '+(g.remaining??1)+'주 보유 · 총 매입 '+money(p.paid)+' · 평균단가 '+money(p.price)+' · 현재 '+money(p.mark)+' ('+stamp(p.markAt)+') · 평가손익 '+cash(g.unrealized)+' · 청산 예정 '+stamp(p.exitAt)+'</p>':'')+
  '<p class="rules">코스피200 ETF 시가가 전일 종가 대비 ±0.5% 이상이고 첫 60분 동안 반대로 0.25% 이상 움직이면, 최초 갭 방향의 정방향 또는 인버스 ETF를 매수합니다. 수수료 포함 100만 원과 별도 잔고 중 적은 금액으로 호가 잔량 내에서 최대 수량을 매수합니다. 정규장 기준 10시 진입, 15시 10분 청산을 시도합니다. 호가와 수수료를 반영해 같은 시각의 코스피200 ETF와 비교합니다. 낙폭은 청산 후 누적 손익 기준입니다.</p>'+
  (rows.length?'<div style="max-height:320px;overflow:auto">'+table(['거래일','시가 갭','첫 60분','ETF','매수 수량','총 매입액','진입 / 평균단가','청산 / 미진입 사유','손익','수익률','지수 ETF','초과'],rows)+'</div>':'<p>첫 판단을 기다리고 있습니다.</p>'));
}
function inverseResults(r,panel){
 if(!r)return '';
 const title='하락장 1배 인버스 · 기존 강한 하락 조건 비교';
 const rules='<p class="rules">10시 31분~13시 13분에 KODEX 200이 시가 대비 1% 이상, 최근 15분간 0.25% 이상 하락하고 거래량 가중평균가 아래일 때 KODEX 인버스(114800)의 5분 상승률 0.3% 이상과 거래량·양봉을 확인합니다. 하루 첫 신호에 최대 100만 원, 0.7% 손절 또는 120분 후 청산을 시도합니다.</p>';
 const note='<p class="rules">기본 신호가 먼저면 완화 조건의 인버스를 포함해 기본 체결을 공유합니다. 인버스 신호가 먼저거나 동시이면 비교 전략은 인버스만 시도하며 미체결 시 현금을 유지합니다. 재진입 실험과 별도로 집계합니다.</p>';
 const status='<p><strong>'+safe(r.status)+'</strong>'+(r.checked?' · '+stamp(r.checked):'')+'</p>';
 if(!r.base){
  const empty={count:0,wins:0,pnl:0,drawdown:0};
  r={...r,base:empty,combined:empty,inverse:empty,history:[]};
 }
 const rate=x=>Number.isFinite(x)?pct(x):'—';
 const amount=x=>'<td class="'+tone(x)+'">'+signed(x)+'</td>';
 const rows=[['기본 하루 1회',r.base],['강한 하락 신호 우선',r.combined],['인버스 체결만',r.inverse]].map(([name,x])=>
  '<tr><td>'+name+'</td><td>'+x.count+'건</td><td>'+rate(x.count?100*x.wins/x.count:null)+'</td>'+amount(x.pnl)+
  '<td>'+rate(x.count?x.capitalRet:null)+'</td><td>'+rate(x.ret)+'</td>'+amount(x.drawdown)+'</tr>');
 const delta=r.combined.pnl-r.base.pnl,p=r.holding;
 const trade=x=>x?safe(x.symbol)+' · '+signed(x.pnl)+' ('+rate(x.ret)+')':'미체결';
 const history=r.history.map(h=>'<tr><td>'+safe(h.date)+'</td><td>'+trade(h.regular)+'</td><td>'+trade(h.selected)+'</td>'+
  amount(h.delta)+'<td>'+(h.attempt?(h.selected?(h.selected.stop?'손절':'시간 청산'):safe(h.attempt.reason)):'기본과 동일')+'</td></tr>');
 return panel(title,status+'<p>'+(r.since?stamp(r.since)+'부터 · ':'')+'원금 '+money(r.principal)+' 기준 · <strong>기본 대비 '+
  (r.base.count||r.combined.count?signed(delta)+' · '+rate(100*delta/r.principal).replace('%','%p'):'—')+'</strong></p>'+
  table(['전략','청산','승률','실현손익','원금 수익률','매입액 대비','최대 낙폭'],rows)+
  (p?'<p>별도 모의 보유 · 114800 · '+p.quantity+'주 · 손절 기준 '+money(Math.round(p.stop))+' · 청산 예정 '+stamp(p.exitAt)+'</p>':'')+
  '<p class="rules">비용 차감 후 실현손익 기준입니다. 보유 중인 날짜는 양쪽 모두 집계에서 제외하며 장중 수치는 잠정치입니다.</p>'+rules+note+
  (history.length?'<div style="max-height:320px;overflow:auto">'+table(['거래일','기본','인버스 대응','손익 차이','비교 결과'],history)+'</div>':'<p>비교할 청산 내역이 없습니다.</p>'));
}
function reentryResults(r,panel){
 if(!r)return '';
 const rate=x=>Number.isFinite(x)?pct(x):'—';
 const amount=x=>'<td class="'+tone(x)+'">'+signed(x)+'</td>';
 const rows=[['하루 1회',r.base],['첫 거래 + 재진입',r.combined],['재진입만',r.extra]].map(([name,x])=>
  '<tr><td>'+name+'</td><td>'+x.count+'건</td><td>'+rate(x.count?100*x.wins/x.count:null)+'</td>'+amount(x.pnl)+
  '<td>'+rate(x.count?x.capitalRet:null)+'</td><td>'+rate(x.ret)+'</td>'+amount(x.drawdown)+'</tr>');
 const p=r.holding;
 const history=r.history.map(t=>'<tr><td>'+stamp(t.entered)+'</td><td>'+stamp(t.closed)+'</td><td>'+safe(t.symbol)+'</td><td>'+
  t.quantity+'주</td><td>'+money(t.paid)+'</td><td>'+money(t.received)+'</td><td>'+(t.stop?'손절':'시간 청산')+'</td>'+amount(t.pnl)+'<td>'+rate(t.ret)+'</td></tr>');
 return panel('박스권 돌파 · 재진입 비교',
  '<p>'+stamp(r.since)+'부터 · '+safe(r.status??'첫 거래 대기')+(r.checked?' · '+stamp(r.checked):'')+'</p>'+
  '<p><strong>재진입으로 달라진 손익 '+(r.extra.count?signed(r.extra.pnl)+' · '+pct(r.extra.capitalRet).replace('%','%p'):'—')+'</strong></p>'+
  table(['전략','청산','승률','실현손익','원금 수익률','매입액 대비','최대 낙폭'],rows)+
  (p?'<p>별도 모의 보유 · '+safe(p.symbol)+' '+p.quantity+'주 · 손절 기준 '+money(Math.round(p.stop))+' · 청산 예정 '+stamp(p.exitAt)+'</p>':'')+
  '<p class="rules">같은 첫 거래에 별도 모의 재진입 손익을 더해 비교합니다. 원금 '+money(r.principal)+' 기준이며, 비용을 반영한 청산 완료 거래만 집계합니다. 매입액 대비 수익률은 누적 순손익을 총매입액으로 나눈 값입니다. 재진입은 기존 계좌 잔액에 영향을 주지 않습니다.</p>'+
  '<p class="rules">순이익 또는 손절 후 새 20분 박스가 형성되면 최대 100만 원으로 다시 시도합니다. 같은 방향은 직전 돌파봉 고점·거래량을 모두 넘어야 합니다. 반대 방향은 해당 ETF의 돌파를 확인합니다. 손절 0.7% · 최대 120분 보유.</p>'+
  (history.length?'<div style="max-height:320px;overflow:auto">'+table(['재진입','청산','ETF','수량','매입액','매도대금','사유','손익','수익률'],history)+'</div>':'<p>청산된 재진입 거래가 없습니다.</p>'));
}
function renderScalp(){
 const s=scalpAccount,root=$('#scalp');
 if(!s?.enabled){root.textContent=s?'통합 계좌가 활성화되지 않았습니다.':'통합 모의 원장을 확인하고 있습니다.';return;}
 const panel=(title,html)=>'<article class="card data-card"><div class="card-heading"><h2>'+title+'</h2></div>'+html+'</article>';
 const asset=x=>'<td><strong>'+safe(x.name)+'</strong><div class="small">'+(x.market==='US'?'미국':'국내')+' · '+safe(x.symbol)+'</div></td>';
 const pnl=x=>'<td class="'+tone(x)+'">'+signed(Math.round(x))+'</td>';
 const stats=[['총 평가자산',money(s.total)],['원금 대비 손익',signed(s.total-s.principal)+' · '+pct(100*(s.total/s.principal-1))],['통합 현금',money(s.cash)],['순실현손익',signed(s.realized)]];
 root.innerHTML='<div class="metrics">'+stats.map(([label,v])=>'<article class="metric card"><div><span>'+label+'</span><strong>'+safe(v)+'</strong></div></article>').join('')+'</div>'+
 panel('원화·달러 예수금','<p>원화 <strong>'+money(s.krw??s.cash)+'</strong> · 달러 <strong>'+dollars(s.usd??0)+'</strong> ('+money(s.usdKrw??0)+') · 적용 후 누적 환전비 '+money(s.conversionFees??0)+'</p>'+
  '<p class="rules">미국 매도대금은 달러로 유지합니다. 매수 시 부족분만 환전하며 환율이 만료되면 달러를 국내 매수에 사용하지 않습니다. '+(s.usdFx?'평가 환율 '+fixed.format(s.usdFx.rate)+'원 · '+stamp(s.usdFx.checked):'')+'</p>')+
 inverseResults(s.inverseStudy,panel)+
 reentryResults(s.reentry,panel)+
 gapResults(s.gap,panel)+
 (s.box?panel('코스피200 · 박스 돌파와 하락장 인버스',
 '<p>'+stamp(s.box.appliedAt)+' 전환 · 기존 원금 및 거래 이력 포함</p>'+
 '<p class="rules">10시 31분~13시 13분에 매분 확인하고 첫 신호에 하루 한 번 최대 100만 원으로 모의매수를 시도합니다. 동시 신호는 1배 인버스를 우선합니다. 기본 레버리지는 돌파봉 포함 최근 5분 저점이 직전 5분보다 높으면 바로 진입을 검토합니다. 그 외에는 다음 1분봉 종가가 돌파봉 종가를 넘을 때만 진입을 검토합니다.</p><p class="rules">KODEX 200이 시가 대비 0.5% 이상, 최근 15분간 0.15% 이상 하락해 거래량 가중평균가 아래에 있으면 KODEX 인버스(114800)의 5분 상승률 0.2% 이상, 거래량 유지·증가와 강한 양봉을 확인합니다. 기본 1배 인버스는 직전 15개 완료 분봉의 고저 차가 매수·매도 각 한 호가씩 불리하게 계산한 왕복 비용의 2.5배 이상일 때만 진입합니다.</p><p class="rules">1배 인버스가 매수가보다 0.5% 이상 오른 뒤 지수가 당일 거래량 가중 평균 종가를 2분 연속 회복하고 양봉 거래량이 직전 5분 평균의 1.5배 이상이면 25% 익절을 시도합니다. 첫 체결 후 5분 이상 지나 지수 저점이 높아지고 5분 고점을 돌파하며 5분간 0.15% 이상 오르면 잔량의 절반을 익절합니다. 두 단계 모두 비용 차감 후 수익일 때만 시도합니다.</p>'+
 '<p class="rules">KODEX 레버리지(122630)와 200선물인버스2X(252670)는 직전 20분 고저 폭 1.2% 미만 · 거래량 증가 · 박스 상단 돌파 후 양봉 상단 40% 마감. 매수가 대비 0.7% 하락 또는 체결 120분 후 청산을 시도합니다. 실제 체결 시점과 손실은 달라질 수 있습니다.</p>'+
 '<p>'+ (s.box.time?stamp(s.box.time)+' · '+safe(s.box.symbol??'')+' '+safe(s.box.reason)+' · 박스 확인 '+s.box.checked+'/2'+(s.box.inverseReason?' · '+safe(s.box.inverseReason):''):'첫 관측 대기')+'</p>'):
 panel('초단타 · 국내와 미국 통합 운용','<p>'+stamp(s.started)+' 시작 · 원금 '+money(s.principal)+' · 정규장 모의매매 · 미국 체결 시 환율과 비용을 원화로 반영합니다.</p><p class="rules">5분 정기 분석 사이에 기본 모델과 함께 매분 거래대금 상위 30위 내 일반주식 시세를 함께 조회합니다. 직전 관측 대비 상승률 순으로 매분 최대 30종목의 분봉을 나눠 검사합니다. 보유·주문 중에는 분봉만 갱신합니다. 일반주식은 손실 청산 후 같은 거래일 재진입을 보류합니다. 1분 추세는 최근 3분 중 2회 이상 종가 상승을 확인합니다. 국내 일반주는 1분 ATR 비율의 두 배가 예상 왕복비용 이상이고 상대거래량이 1.2배 이하여야 합니다(확인된 신고가 돌파는 거래량 상한 제외). 미국 일반주는 1분 ATR 0.25% 이상을 확인합니다. 일반주 신규 매수는 통합 평가액 기준 종목당 10%, 합계 25% 이내입니다. 손절폭과 예상 비용을 합친 계획 손실은 건당 0.1% 이내로 잡으며 실제 손실은 더 클 수 있습니다. 보합장 1분 추세는 상대거래량 1 이상과 5분 지수 초과 상승을 확인합니다. 예상 왕복비용은 국내 0.5%, 미국 0.75% 이내로 제한합니다. 순수익 0.5%부터 보호하고 거래량과 상승세가 강하면 1%까지 보유합니다. 각 시장 마감 전에 청산을 시도합니다.</p><p class="rules">방향성 ETF 실험 · 정규장 개장 30분 후 각 지수 ETF가 시가 대비 1% 이상 오르면 정방향, 1% 이상 내리면 인버스를 검토합니다. 코스닥150은 최대 100만 원, 코스피200(069500/114800)과 미국 S&P 500(SPY/SH)은 각각 1주만 모의매매합니다. 각 주문은 환전·수수료 포함 100만 원 이내입니다. 코스피200과 S&P 500은 과거 검증에서 수익성이 확인되지 않은 1주 시험 전략입니다. 최근 14분 평균 변동폭의 3배(0.8~2%) 손절 또는 개장 150분 후 청산을 시도합니다. 일반 초단타 익절 기준은 적용하지 않습니다.</p>'+
 s.markets.map((m,i)=>'<p><strong>'+(i?'미국':'국내')+'</strong> · '+safe(m.status)+(m.checkedAt?' · '+stamp(m.checkedAt):'')+'</p>'+(m.openings??[]).map(o=>'<p class="small">'+stamp(o.time)+' · '+safe(o.reason)+'</p>').join('')+(m.batch?'<p class="small">'+stamp(m.batch.time)+' · 최신 시세 '+m.batch.fresh+'/'+m.batch.total+'종목 · 분봉 검사 '+m.batch.checked+'종목 (신규 요청 '+(m.batch.requested??0)+' · 재사용 '+m.batch.reused+')</p>':'')+(m.decision?'<p class="small">'+safe(m.decision.symbol)+' · '+safe(m.decision.reason)+'</p>':'')).join('')))+
 panel('보유 종목 · '+s.positions.length,(s.positions.length?table(['종목','수량','평가액','평가손익'],s.positions.map(p=>'<tr>'+asset(p)+'<td>'+p.quantity+'주</td><td>'+money(p.value)+'</td>'+pnl(p.value-p.costKrw)+'</tr>')):'<p>보유 종목이 없습니다.</p>')+
 s.orders.map(o=>'<p>'+safe(o.name)+' · '+(o.side==='BUY'?'매수':'매도')+' 대기 '+(o.quantity-o.filledQuantity)+'주</p>').join(''))+
 panel('통합 체결 내역 · '+s.trades.length+'건',s.trades.length?table(['한국 시간','종목','구분','수량','체결가','원화 환산','환전액 / 비용','실현손익','판단 근거'],s.trades.map(t=>'<tr><td>'+stamp(t.time)+'</td>'+asset(t)+'<td>'+(t.side==='BUY'?'매수':'매도')+'</td><td>'+t.quantity+'주</td><td>'+(t.market==='US'?dollars(t.priceUsd):money(t.price))+'</td><td>'+money(t.cashAmount)+'</td><td>'+(t.wallet?.direction?(t.wallet.direction==='KRW_USD'?'원→달러 ':'달러→원 ')+money(t.wallet.convertedKrw)+' / '+money(t.costs.fxSpread):'—')+'</td>'+pnl(t.realized)+'<td>'+safe(t.reason)+'</td></tr>')):'<p>첫 모의 체결을 기다리고 있습니다.</p>');
}
function renderClosingStudy(study) {
  const summary=study?.summary??{days:0,candidates:0,observed:0,meanPct:null};
  $('#closing-study-summary').innerHTML=[['관측 일수',summary.days+'일'],['선정 후보 / 개장 +5분 관측',summary.candidates+' / '+summary.observed+'건'],['개장 +5분 비용 반영 평균',summary.meanPct===null?'표본 대기':pct(summary.meanPct)]].map(([label,value])=>'<article class="metric card"><div><span>'+safe(label)+'</span><strong>'+safe(value)+'</strong></div></article>').join('');
  const outcome=o=>!o?'다음 관측 대기':o.status==='missed'?'<span class="small">자료 없음</span>':'<strong class="'+tone(o.costAdjustedPct)+'">'+pct(o.costAdjustedPct)+'</strong><div class="small">'+money(o.price)+' · '+stamp(o.time)+'<br>비용 전 '+pct(o.grossPct)+'</div>';
  $('#closing-study-days').innerHTML=study?.days?.length?study.days.map(day=>'<article class="card data-card"><div class="card-heading"><div><h2>'+safe(day.date)+'</h2><p>'+stamp(day.capturedAt)+' 선정 · 다음 거래일 '+safe(day.nextDate)+' · '+day.checked+'개 검사 · '+(day.status==='complete'?'조회 완료':day.status==='partial'?'일부 자료 부족':'조회 불가')+'</p></div><span class="plain-badge">'+day.candidates.length+'개 후보</span></div>'+(day.candidates.length?table(['종목 / 기준가','선정 근거','다음 개장 +5분','+30분','마감 전'],day.candidates.map(c=>'<tr><td><strong>'+safe(c.name)+'</strong><div class="small">'+safe(c.symbol)+' · '+money(c.referencePrice)+'<br>'+stamp(c.referenceAt)+'</div></td><td>30분 '+pct(c.signal.momentumPct)+'<div class="small">고점 거리 '+fixed.format(c.signal.distanceToHighPct)+'% · 거래대금 '+fixed.format(c.signal.amountRatio)+'배<br>최근15분 약 '+money(Math.round(c.signal.last15Amount))+'</div></td><td>'+outcome(c.outcomes.early)+'</td><td>'+outcome(c.outcomes.halfHour)+'</td><td>'+outcome(c.outcomes.late)+'</td></tr>')):'<p>조건을 충족한 후보가 없습니다.'+(day.errors?' 일부 조회가 누락되어 후보 없음과 구분해 기록합니다.':'')+'</p>')+'</article>').join(''):emptyImage('eye','첫 관측을 기다리고 있습니다','앞으로 마감 전 선정한 후보부터 쌓입니다. 과거에 샀다고 소급 기록하지 않습니다.');
}

function render() {
  return preserveDisclosureState(document, renderContent);
}
function renderContent() {
  const s = current();
  const us = isUs();
  $$("[data-market]").forEach(link => {
    if (link.dataset.market === (page === "/mirror" ? "MIRROR" : page === "/scalp" ? "SCALP" : selectedMarket)) link.setAttribute("aria-current", "page"); else link.removeAttribute("aria-current");
  });
  setText("#market-scope", page==='/mirror'?'토스증권 · 조회 전용':page==='/scalp'?'국내·미국 통합 모의계좌':us ? "미국 주식 · ETF · 별도 1,000만 원" : "코스피 · 코스닥 · ETF");
  setText("#benchmark-label", us ? "SPY (S&P 500 ETF)" : "코스피 지수");
  setText("#news-title", us ? "미국장 개장 전 뉴스" : "09시 미국 뉴스");
  setText("#news-window", us ? "직전 미국 거래일 장 마감부터 당일 정규장 개장까지" : "직전 국내 거래일 장 마감 이후부터 오전 9시까지");
  setText("#market-footer", us ? "토스증권 Open API · 미국 주식·ETF 모의투자 · 실주문 없음" : "토스증권 Open API · 코스피 · 코스닥 · ETF · 모의투자");
  setText("#conditions-period", us ? "종료일 없이 계속 운영 · 미국 현지 거래일" : "종료일 없이 계속 운영 · 한국 시간");
  setText("#conditions-universe", us ? "미국 거래대금 상위 100 중 주식·ETF" : "토스증권 코스피·코스닥·ETF");
  setText("#conditions-schedule", us ? "프리·정규·애프터 · 5분 분석 / 5초 감시" : "정규장·NXT 지원종목 프리/애프터 · 5분 분석 / 5초 감시");
  $("#us-session").hidden = !us;
  $("#kr-session").hidden = us || page === "/scalp" || page === "/mirror";
  if(!us){const a=s.krSession?.afterMarket,p=s.krSession?.preMarket;setText("#kr-session", "국내 모의매매 · "+(s.krSession?.kind==="NXT_AFTER"?"애프터마켓 운영 중 · ":s.krSession?.kind==="NXT_PRE"?"프리마켓 운영 중 · ":"")+(p?.singlePriceAuctionStartTime?"NXT 프리 "+stamp(Date.parse(p.startTime))+"–"+stamp(Date.parse(p.singlePriceAuctionStartTime))+" · ":"NXT 프리 일정 확인 대기 · ")+(a?.singlePriceAuctionEndTime?"NXT 지원종목 애프터 "+stamp(Date.parse(a.singlePriceAuctionEndTime))+"–"+stamp(Date.parse(a.endTime)):"NXT 애프터 일정 확인 대기")+" · 통합 시세 기반 · 시간외 단일가 아님");}
  if (us) {
    const regular = s.session?.regularMarket;
    const hours = regular ? "정규장 " + stamp(Date.parse(regular.startTime)) + "–" + stamp(Date.parse(regular.endTime)) + " (한국 시간)"
      : s.session ? "미국 현지 " + s.session.date + " 휴장" : "미국장 운영 일정 확인 중";
    const after=s.session?.afterMarket,pre=s.session?.preMarket;
    const preHours=pre?" · 프리 "+stamp(Date.parse(pre.startTime))+"–"+stamp(Date.parse(pre.endTime))+" (한국 시간)":" · 프리 일정 없음";
    const afterHours=after?" · 애프터 "+stamp(Date.parse(after.startTime))+"–"+stamp(Date.parse(after.endTime))+" (한국 시간)":" · 애프터 일정 없음";
    setText("#us-session", "독립 모의계좌 · " + hours+preHours+afterHours+(s.usSession?.kind==="US_AFTER"?" · 애프터 운영 중":s.usSession?.kind==="US_PRE"?" · 프리 운영 중":"") + " · " + (s.fx ? "USD/KRW " + fixed.format(s.fx.rate) + "원 · " + stamp(s.fx.from) + " 기준" : "거래 시점 환율로 원화 정산") + (s.tacticalIntraday?.allowsCarry?" · 정규장 모멘텀 신규 매수 1분 / 정기 분석 5분":" · 개장 +3분 / 이후 5분 간격"));
  }
  $(".nav a[data-icon='grid']").setAttribute("href", dashboardPath());
  $(".nav a[data-icon='list']").setAttribute("href", tradesPath());
  $(".nav a[data-icon='calendar']").setAttribute("href", reviewsPath());
  $(".nav a[data-icon='chart']").setAttribute("href", isUs() ? "/us/patterns" : "/patterns");
  $$(".nav a").forEach(link => {
    if (link.getAttribute("href") === page) link.setAttribute("aria-current", "page"); else link.removeAttribute("aria-current");
  });
  setText(".hero-meta div span", "운영 방식");
  setText(".hero-meta div strong", "종료일 없이 계속 운영");
  $("#manual-trades").setAttribute("href", tradesPath());
  $(".recent a[data-page]").setAttribute("href", tradesPath());
  const connected = $("#connection");
  connected.classList.toggle("connected", data.connected && !preview);
  connected.innerHTML = "<i></i> " + (preview ? "샘플 데이터" : failure ? "연결 상태 확인 불가" : !loaded ? "연결 확인 중"
    : data.connected ? "토스증권 연결됨" : "토스증권 미연결");
  $("#disconnect").hidden = !data.connected;
  $("#ip-local").hidden = !loaded || Boolean(failure) || !data.canCheckIp;
  $("#ip-hosted").hidden = !loaded || Boolean(failure) || data.canCheckIp === true;
  $("#ip-pending").hidden = loaded && !failure;
  setText("#ip-pending", failure ? "서버 연결을 확인해 주세요." : "송신 IP 조회 가능 여부를 확인 중입니다.");
  $("#connect-link").lastChild.textContent = data.connected ? "API 설정" : "API 연결";
  const manual = $("#manual-run");
  manual.hidden = !isDashboard();
  manual.disabled = manualRunning || preview || !loaded || Boolean(failure) || !data.connected || data.finished;
  manual.title = !data.connected ? "토스증권 API를 먼저 연결해 주세요."
    : preview ? "실제 계좌 화면에서 사용하세요." : "지원되는 세션에서 모의 거래를 한 번 실행합니다.";
  manual.lastChild.textContent = manualRunning ? "분석 중" : "거래 실행";
  $("#manual-result").hidden = preview || !$("#manual-message").textContent;
  $("#demo-toggle").disabled = manualRunning;
  $("#demo-toggle").hidden = us;
  $("#demo-toggle").lastChild.textContent = preview ? "실제 계좌 보기" : "예시 보기";
  $("#demo-toggle").setAttribute("aria-pressed", String(preview));
  if (preview) showNotice("화면 예시용 샘플입니다. 모의 계좌의 거래와 잔액에는 영향이 없습니다.");
  else if (failure) showNotice(failure, true);
  else if (s.lastError) showNotice(s.lastError.message, true);
  else showNotice("");

  const { initial, totals, latest } = s;
  $("#equity").innerHTML = n.format(totals.total) + "<span>원</span>";
  $("#equity-pct").className = "hero-return " + tone(totals.pnl);
  setText("#equity-pct", pct(100 * totals.pnl / initial));
  setText("#equity-pnl", "시작 원금 대비 " + signed(totals.pnl));
  setText("#cash", money(totals.cash));
  $("#realized").className = tone(totals.realized);
  setText("#realized", signed(totals.realized));
  $("#count").innerHTML = s.positions.length + ' <small>/ ' + s.limit + "종목</small>";
  setText("#active-count", s.positions.length + " / " + s.limit);
  $$(".segments i").forEach((segment, index) => segment.classList.toggle("full", index < s.positions.length));
  const lastRun = s.scans.at(-1);
  setText("#batch-status", !loaded && !preview ? "확인 중" : s.batchEnabled ? "사이트 서버 배치" : "이 서버에서 미실행");
  setText("#last-run", lastRun ? stamp(lastRun.time) + (lastRun.source === "manual" ? " · 수동" : "") : "—");
  setText("#next-run", s.finished ? "기간 종료" : !s.batchEnabled ? "—" : s.connected ? (s.next ? stamp(s.next) : "예정 없음") : "연결 후 시작");
  setText("#coverage", latest ? n.format(latest.observed) + " / " + n.format(latest.universe) + "종목" : "—");
  setText("#kospi", latest?.index != null ? fixed.format(latest.index) + (latest.indexChange != null ? " (" + pct(latest.indexChange) + ")" : "") : "—");
  $("#kospi").className = tone(latest?.indexChange ?? 0);
  const missing = latest?.missing?.length && lastRun?.status === "ok";
  setText("#activity-text", s.finished ? "모의투자 기간이 종료되었습니다." : !s.batchEnabled ? "이 주소에서는 자동 배치가 실행되지 않습니다." : !s.connected ? "토스증권 API를 연결하면 자동 분석을 시작합니다."
    : lastRun ? lastRun.message + (missing ? " 일부 보조 데이터는 조회되지 않았습니다." : "") : us ? "API 연결을 공유합니다. 미국 정규장 개장 3분 뒤부터 분석합니다." : "API가 연결되었습니다. 다음 정시부터 분석합니다.");
  const quoteTime = Math.max(0, ...s.positions.map(p => p.quoteTime));
  setText("#holdings-note", quoteTime ? "최근 체결가 기준 · " + stamp(quoteTime) : "최근 체결가 기준 평가손익");
  renderHoldingsDonut($("#holdings-allocation"),s.positions.map(p=>({...p,valueKrw:isUs()?p.valueKrw:p.price*p.quantity})));
  $("#holdings-list").innerHTML = positionsList(s.positions);
  $("#opening-news").innerHTML = openingNewsBrief(s.openingNews);
  renderEvents(s.eventWatch);

  const reverse = [...s.trades].reverse();
  $("#recent-list").innerHTML = tradeList(groupTradeFills(reverse).slice(0, 5), "아직 체결된 거래가 없습니다", false);
  const filtered = reverse.filter(trade => filter === "ALL" || filter === trade.side);
  setText("#trade-count", (filter === "ALL" ? "전체" : filter === "BUY" ? "매수" : "매도") + " " + n.format(filtered.length) + "건");
  $("#trade-list").innerHTML = tradeList(filtered, "선택한 조건에 맞는 거래가 없습니다");
  const openBriefs = new Set($$("#scan-list details[open]").map(details => details.dataset.slot));
  $("#scan-list").innerHTML = s.scans.length ? [...s.scans].reverse().map(log =>
    '<div class="scan-row"><time datetime="' + new Date(log.time).toISOString() + '">' + stamp(log.time) +
    "</time><div>" + (log.source === "manual" ? '<span class="plain-badge scan-mode">수동</span>' : log.source === "event" ? '<span class="plain-badge scan-mode">뉴스·공시</span>' : log.source === "monitor" ? '<span class="plain-badge scan-mode">감시</span>' : '') + safe(log.message) +
    (log.news ? '<details class="scan-news" data-slot="' + safe(log.id) + '"' +
      (openBriefs.has(log.id) ? ' open' : '') + '><summary>' + (us ? '개장 전 미국 뉴스' : '09시 미국 뉴스') + '</summary>'
      + openingNewsBrief(log.news) + '</details>' : '') + "</div></div>").join("") :
    emptyImage("timer", "분석 기록이 없습니다", "API를 연결한 뒤 시간별 결과를 확인할 수 있습니다.");
  renderAnalytics(s);
  renderReviewCalendar(s);
  $('.market-tabs a[href="/scalp"]').hidden=page!=='/scalp'&&!data.tacticalIntraday?.model&&$('#mirror-link').hidden;
  if(page==='/scalp')renderScalp();
  renderClosingStudy(data.closingStudy);
  patternPanel.update(page, selectedMarket, data.trades);
  draw();
}

function selectPage(url, push = false) {
  const nextMarket = url === "/settings" ? selectedMarket : url.startsWith("/us") ? "US" : "KR";
  if (manualRunning && nextMarket !== selectedMarket) return;
  if (nextMarket !== selectedMarket) {
    selectedMarket = nextMarket; data = structuredClone(defaultState); tickQuotes = {}; loaded = false; failure = "";
    preview = false; announced = null; manualRequestId = null; modelFormVersion = null; lastAlertId = null; setText("#manual-message", "");
    Promise.resolve(refreshTask).finally(() => refresh());
  }
  page = ["/mirror", "/scalp", "/closing-study", "/trades", "/settings", "/us", "/us/trades", "/reviews", "/us/reviews", "/patterns", "/us/patterns"].includes(url) ? url : "/";
  if (push && location.pathname !== page) history.pushState({}, "", page);
  const views = { "/mirror":"mirror-panel", "/scalp":"scalp", "/closing-study":"closing-study", "/": "dashboard", "/us": "dashboard", "/trades": "trades", "/us/trades": "trades", "/settings": "settings", "/reviews": "reviews", "/us/reviews": "reviews", "/patterns": "patterns", "/us/patterns": "patterns" };
  for (const name of new Set(Object.values(views))) $("#" + name).hidden = name !== views[page];
  $$(".nav a").forEach(link => {
    if (link.getAttribute("href") === page) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  const titles = {
    "/mirror":["실계좌 시뮬레이션","실제 잔고를 바탕으로 모의매매합니다. 증권사에 주문을 보내지 않습니다."],
    "/scalp":["단타","독립 모의계좌의 단타 전략과 누적 체결 내역을 확인합니다."],
    "/closing-study":["종가 베팅 관측","국내장 후보를 실제 매매와 분리해 저장하고 다음 거래일 가격을 비교합니다."],
    "/patterns": ["차트패턴 분석", "국내장 거래에 패턴 조건을 적용한 가상 결과를 비교하세요."],
    "/us/patterns": ["미국장 차트패턴 분석", "미국장 거래의 수량·비용·환율을 유지한 가상 비교입니다."],
    "/": ["모의투자 대시보드", "토스증권 시세로 진행하는 한 달간의 자동 모의투자입니다."],
    "/trades": ["거래내역", "체결 금액과 판단 근거, 거래 직후의 손익을 확인하세요."],
    "/reviews": ["매매 복기", "장 마감 복기와 다음 거래일 전략 변경 근거를 확인하세요."],
    "/us/reviews": ["미국장 매매 복기", "미국 현지 거래일 기준의 일별 손익과 복기입니다."],
    "/settings": ["설정", "개인 API 키를 연결하고 모의투자 조건을 확인하세요."],
    "/us": ["미국장 모의투자", "미국 프리·정규·애프터 일정에 맞춰 자동 분석하고, 거래 시점 환율로 원화 손익을 기록합니다."],
    "/us/trades": ["미국장 거래내역", "달러 체결가·적용 환율·원화 정산액과 매매 근거를 확인하세요."],
  };
  setText("#title", titles[page][0]);
  setText("#subtitle", titles[page][1]);
  document.title=titles[page][0]+' | 마켓랩';
  document.body.classList.toggle('special-market',page==='/mirror'||page==='/scalp');
  if(page==='/mirror')void showMirror();
  $("#dashboard-actions").hidden = page === "/mirror" || page === "/scalp" || page === "/closing-study" || page === "/settings" || page.endsWith("/reviews") || page.endsWith("/patterns");
  if (page === "/settings") {
    preview = false;
    $("#api-form").reset();
    $("#form-result").hidden = true;
  }
  if(page==="/scalp"&&loaded)Promise.resolve(refreshTask).finally(()=>refresh());
  if (push) window.scrollTo(0, 0);
  render();
}

function notifyBrowser(title, message, id) {
  try {
    if (!("Notification" in window) || Notification.permission !== "granted" || localStorage.getItem("marketlab-notifications") !== "on"
      || localStorage.getItem("marketlab-last-notification") === id) return;
    new Notification(title, { body: message, tag: "marketlab" });
    localStorage.setItem("marketlab-last-notification", id);
  } catch {}
}

function renderAnalytics(s) {
  const a = s.analytics ?? {}, model = a.model;
  const cells = [["최대 낙폭", a.maxDrawdownPct == null ? "—" : fixed.format(a.maxDrawdownPct) + "%"],
    ["승률 · 매도 체결 기준", a.winRate == null ? "—" : fixed.format(a.winRate) + "%"],
    ["평균 이익 / 평균 손실", (a.averageWin == null ? "—" : money(a.averageWin)) + " / " + (a.averageLoss == null ? "—" : money(a.averageLoss))],
    ["이익 합계 / 손실 합계", a.profitFactor == null ? "손실 표본 없음" : fixed.format(a.profitFactor)],
    ["최대 연속 손실", (a.maxLossStreak ?? 0) + "회"], ["전체 / 매도 체결 수", (a.tradeCount ?? 0) + " / " + (a.sellFillCount ?? 0) + "건"],
    ["명시 비용 차감 전 참고손익", signed(a.pnlBeforeExplicitCosts ?? 0)],
    ["추정 양도세 차감 후 자산", money(a.afterEstimatedTax ?? s.totals.total)]];
  $("#risk-stats").innerHTML = cells.map(([label, value]) => '<div class="stat-cell"><span>' + safe(label) + '</span><strong>' + safe(value) + '</strong></div>').join("");
  setText("#strategy-version", model?.version ?? "새 모델 초기화 대기");
  const c = a.costs ?? {};
  setText("#cost-summary", "누적 차감 비용 " + money(a.explicitCosts ?? 0) + " · 수수료 " + money(c.commission ?? 0) + " · 거래세 " + money(c.transactionTax ?? 0)
    + " · 환전 스프레드 " + money(c.fxSpread ?? 0) + ((c.estimatedWithholding??0)?" · ETF 추정 원천징수 "+money(c.estimatedWithholding):"") + " / 호가 체결 가격차 " + signed(c.slippage ?? 0) + " (이미 체결가에 반영, 중복 차감 없음)"
    + (isUs() ? " · 연간 추정 양도세 " + money(a.estimatedCapitalTax ?? 0) + " (현금 미차감)" : ""));
  $("#fx-attribution").hidden = !isUs();
  const fx = a.attribution ?? {};
  setText("#fx-attribution", "주가 기여 " + signed(fx.pricePnl ?? 0) + " + 환율 기여 " + signed(fx.fxPnl ?? 0) + " + 비용·반올림 " + signed(fx.costPnl ?? 0)
    + " = 분석 대상 손익 " + signed(fx.total ?? 0) + " · 이전 방식 실현손익 " + signed(fx.legacyRealized ?? 0));
  const mood=marketStateSummary(s,selectedMarket);
  setText('#market-intraday-note',intradayStateSummary(s));
  setText('#market-state-label',mood.label);$('#market-state-label').dataset.state=mood.code;
  setText('#market-state-note',mood.note+(mood.at?' · '+stamp(mood.at):''));
  setText('#performance-summary','일별 '+(a.daily??[]).length+'일 · 전략 변경 '+(a.versions??[]).length+'건');
  setText('#version-count','('+(a.versions??[]).length+'건)');
  const benchmarks = a.benchmarks ?? [];
  $("#benchmark-table").innerHTML = benchmarks.length ? table(["비교 대상", "측정 시작", "전략 원화 수익률", "시장 원화 가격수익률", "차이"], benchmarks.map(b => '<tr><td>' + safe(b.name) + '</td><td>' + stamp(b.since) + '</td><td>' + pct(b.strategyPct) + '</td><td>' + pct(b.returnPct) + '</td><td>' + pct(b.strategyPct - b.returnPct) + 'p</td></tr>')) : emptyImage("chart", "비교 데이터 수집 대기", "첫 거래일의 실제 비교 시세를 확인한 뒤 전체 기간을 표시합니다.");
  $("#daily-table").innerHTML = (a.daily ?? []).length ? table(["거래일", "시작 관측 자산", "마지막 관측 자산", "전일 관측 대비 손익", "수익률"], [...a.daily].reverse().slice(0, 35).map(row => '<tr><td>' + safe(row.date) + '</td><td>' + money(row.open) + '</td><td>' + money(row.close) + '</td><td>' + signed(row.pnl) + '</td><td>' + pct(row.returnPct) + '</td></tr>')) : '<p class="rules">일별 성과는 새 모델 적용 이후 관측치부터 기록합니다.</p>';
  $("#version-table").innerHTML = (a.versions ?? []).length ? table(["전략 버전", "적용 시각", "기간 평가수익률", "체결 수", "실현손익"], [...a.versions].reverse().map(v => '<tr><td>' + safe(v.id) + '</td><td>' + stamp(v.time) + '</td><td>' + (v.periodReturn == null ? "—" : pct(v.periodReturn)) + '</td><td>' + v.fillCount + '</td><td>' + signed(v.realized) + '</td></tr>')) + '<p class="rules">' + safe(a.notes) + '</p>' : "";
  const states = { PENDING: "미체결", PARTIAL_FILLED: "부분 체결", FILLED: "체결 완료", EXPIRED: "만료", CANCELED: "취소" };
  $("#paper-orders").innerHTML = (a.orders ?? []).length ? table(["주문 시각", "종목", "매매 · 방식", "지정가 · 만료", "상태", "체결 / 주문 수량", "사유"], a.orders.map(o => '<tr><td>' + stamp(o.createdAt) + '</td><td>' + safe(o.name) + '</td><td>' + (o.side === "BUY" ? "매수" : "매도") + '<div class="small">' + safe({RESTING_ENTRY:'눌림 지정가 대기',RESTING_TAKE_PROFIT:'목표가 사전 매도',MARKETABLE_LIMIT:'즉시 체결 우선'}[o.executionStyle] ?? '즉시 체결 우선') + '</div></td><td>' + (isUs() ? dollars(o.limitPrice) : money(o.limitPrice)) + '<div class="small">' + stamp(o.expiresAt) + '</div></td><td>' + safe(states[o.status] ?? o.status) + '</td><td>' + o.filledQuantity + ' / ' + o.quantity + '</td><td class="reason">' + safe(o.note) + '</td></tr>')) : emptyImage("list", "모의 주문이 없습니다", "매매 신호가 발생하면 체결 여부와 잔량을 기록합니다.");
  const alerts = a.alerts ?? [];
  setText('#alerts-summary','최근 '+Math.min(alerts.length,50)+'건 · 스크롤로 확인');
  $("#alerts-list").innerHTML = alerts.length ? alerts.slice(0, 50).map(item => '<div class="alert-row ' + (item.severity === "error" ? "error" : "") + '"><time>' + stamp(item.time) + '</time>' + safe(item.message) + '</div>').join("") : '<p class="rules">기록된 운영 알림이 없습니다. 브라우저 알림은 이 사이트가 열려 있는 동안 동작합니다.</p>';
  if (alerts[0]) {
    if (lastAlertId !== null && lastAlertId !== alerts[0].id) notifyBrowser("마켓랩 운영 알림", alerts[0].message, alerts[0].id);
    lastAlertId = alerts[0].id;
  } else lastAlertId = "none";
  const staleHeartbeat = health?.batchEnabled && health.lastMonitorTick && Date.now() - health.lastMonitorTick > 120000;
  setText("#server-health", failure ? "서버 연결 실패" : health ? staleHeartbeat ? "서버 감시 지연" : "서버 응답 정상 · " + stamp(health.now) : "서버 상태 확인 중");
  const ops = a.operations ?? {};
  setText("#monitor-health", (s.tacticalIntraday?.allowsCarry?"신규·추가매수 판단 1분 · 정기 분석 5분 · 보유 감시 5초 · ":"분석 5분 · 보유 감시 5초 · ") + ({ closed: "거래 세션 외 대기", monitoring: "감시 중", waiting: "API 연결 대기", error: "감시 오류", stale: ops.staleSymbols?.length ? "시세 지연 · "+ops.staleSymbols.join(", ")+"만 체결 보류" : "시세 지연", finished: "기간 종료" }[ops.status] ?? "초기화 대기") + (ops.lastMonitor ? " · " + stamp(ops.lastMonitor) : ""));
  $("#server-health").className = failure || staleHeartbeat ? "loss" : "";
  const ah=s.analysisHealth; if(ah)setText("#analysis-health", "분석 운영 점검 · "+ah.samples+"/12회 · P95 "+(ah.p95Ms==null?"대기":(ah.p95Ms/1000).toFixed(1)+"초")+" · API 제한 "+ah.rateLimited+"회 · 오류 "+ah.errors+"회 · "+ah.recommendation);
  $("#monitor-health").className = ["error", "stale"].includes(ops.status) ? "loss" : "";
  setText('#staged-entry-summary',a.stagedEntryPolicy?'초기 매수: 비중 상한 없이 전략 목표·가용 현금 내 진입 · '+(s.tacticalIntraday?.allowsCarry?'연속 1분봉 2회':'5분 추적 2회')+' 확인 및 직전 체결 후 10분 경과 시 조건부 추가매수 · 추가도 회당 30% 이내 · 손실 중 물타기 제외':'단계별 진입 설정 확인 중');
  const tactical=s.tacticalIntraday, tacticalText=$('#tactical-entry-summary');tacticalText.hidden=!tactical;if(tactical)tacticalText.textContent=tactical.model?'모멘텀 모델 · 개장 15분부터 매분 주식·ETF 신규 매수 판단 · 강세 즉시 진입 / 눌림 지정가 · 순수익 0.5% 보호 · 강세 시 1% 이상 추적 · '+tactical.status+' · 배분 후 가용 현금 '+money(tactical.availableCash??0):(isUs()?'초단타 · 거래량·봉 조건 비교 관측':'초단타 · 주식 눌림·인버스 / 시장 무관 거래량 급증·상대강도·30분 신고가 돌파')+' · 일반주식 목표폭은 예상 왕복비용 2배 이상 · 매수 후 5분 내 +0.1% 미달 시 청산 · 순수익 0.5%부터 보호 · 거래량·상승세 강할 때만 1%까지 보유 · '+tactical.status+' · 배분 목표/예약금 제외 여유 현금 '+money(tactical.availableCash??0)+' · 단타 '+tactical.tradeCount+'건 / 실현 '+signed(tactical.realized)+' / 평가 '+signed(tactical.openPnl)+' · 단타 보유는 마감 전 청산';
  const decisionText=$('#tactical-decision-summary'), recentDecisions=tactical?.decisions??[];decisionText.hidden=!recentDecisions.length;if(recentDecisions.length)decisionText.textContent='최근 단타 판단: '+recentDecisions.slice(-3).map(d=>d.symbol+' · '+d.reason+' ('+stamp(d.time)+')').join(' / ');
  if(tactical?.allowsCarry)setText('#conditions-schedule','정규장 신규·추가매수 검토 1분 · 정기 분석 5분 · 보유 감시 5초');
  if(tactical?.entryQuality){
    if(tactical.entryQuality.policy==='allocation-only')tacticalText.textContent='기본계좌 · '+tactical.entryQuality.label+' · 기존 보유 손절·청산은 계속 감시합니다. · '+tactical.status;
    else tacticalText.textContent+=' · 진입 보완: '+tactical.entryQuality.label;
  }
  if(tactical?.barScan){
    const b=tactical.barScan,minute=tactical.minuteScan;
    if(minute)tacticalText.textContent+=' · '+stamp(minute.time)+' 분봉 갱신 '+minute.checked+'/'+minute.total+'종목';
    tacticalText.textContent+=' · 최근 기본 모델 분봉 검사 '+stamp(b.time)+' · 일반주식 완료봉 '+b.ready+'/'+b.stocks+'종목 · 전략 ETF 대상 '+b.etfs+'종목 · 보유 우선 '+b.held+'종목'+(b.timedOut?' · 조회 시간 초과로 일부 생략':'')+(b.issue?' · '+b.issue+(b.failed?' · 신규 매수 보류':' · 미조회 종목 제외'):'');
  }
  const goal=a.dailyGoal;setText('#intraday-objective',goal?(tactical?.allowsCarry?'익일 보유 가능 · ':'전 전략 당일매매 · ')+'일일 목표 +'+goal.targetPct+'% · 현재 '+pct(goal.returnPct??0)+' · 목표 손익 '+money(goal.targetAmount??0)+' · 달성 후에도 조건 충족 시 거래 지속':'일일 목표 확인 중');
  const profile = model?.config ?? { commissionBps: isUs() ? 10 : 1.5, taxBps: isUs() ? 0 : 20, fxSpreadBps: isUs() ? 10 : 0, participationPct: 10, limitBps: 20, ttlSeconds: 300 };
  const feeFormat = value => new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 4 }).format(value / 100);
  setText("#conditions-costs", "수수료 " + feeFormat(profile.commissionBps) + "% · 주식 매도세 " + feeFormat(profile.taxBps) + "%");
  setText("#conditions-rules", (isUs() ? "미국 프리·정규·애프터마켓에서 모의 운영하며, 매 거래 시점 환율로 원화 정산합니다. " : "국내 정규장과 NXT 지원 종목 프리·애프터마켓에서 모의 운영합니다. 애프터는 KRX+NXT 통합 시세·호가 기준이며 NXT 단독 체결을 재현하지 않습니다. ")
    + "첫 신규 분석은 개장 3분 뒤, 이후 개장 기준 5분 간격, 보유 종목은 5초 간격으로 감시합니다. 최신 호가 잔량의 " + profile.participationPct + "% 이내에서 모의 체결하며, 즉시 체결 우선 주문은 " + profile.ttlSeconds + "초 뒤 만료됩니다. 일반 진입은 기준가보다 " + feeFormat(profile.limitBps) + "% 낮은 지정가로 최대 15분 대기하고, 강한 상승세(최근 분봉 +1% 이상)·뉴스 반응에는 즉시 체결을 우선합니다. 종목별 변동성·거래량·추세에 따라 진입 문턱과 목표가·추적 익절을 조정합니다. 자료 확인 중에는 신규 매수를 보류하고 기존 보유분은 −7% 보호 기준을 유지하며, 확인된 종목별 손절선은 아래로 내리지 않습니다. 최대 20종목·종목별 초기 진입은 비중 상한 없이 전략 목표·가용 현금 내에서 진행하며, 수익·추세 확인 후 단계별로 회당 30% 이내 추가매수합니다. 손실 중 물타기는 하지 않습니다. 감시 간격·가격 급변·잔량 부족으로 손절 가격의 체결은 보장하지 않습니다.");
  const version = selectedMarket + ":" + (model?.version ?? "default");
  setText('#conditions-limit',(s.limit??20)+'종목');
  if(s.usReversal||s.domesticReversal){const r=s.usReversal??s.domesticReversal;setText('#conditions-rules',
    (isUs()?'미국계좌 반등 전략 · 거래대금 상위100 주식·ETF 대상 · 미국 거래일과 달러 지표/거래 시점 환율로 원화 정산. ':'국내계좌 전체 반등 전략 · 기존 코스피 주식·ETF 대상. ')+'전일 RSI5≤25와 종가<5일선에서 진입하며 정규장 동안 정기 5분 분석마다 신규 진입을 다시 판단합니다. ATR5×1 손절(진입 시 1~20% 고정), 기존 보호 매도와 정규장 마감 전 당일 청산을 적용합니다. 최대 20종목·초기 진입은 비중 상한 없이 전략 목표·가용 현금 내에서 진행하고, 수익·추세·거래량 추적 확인 후 회당 30% 이내 추가매수합니다. 수수료와 대기 주문 예약금을 제외한 실제 현금만 사용합니다. 손절 후 5거래일 대기·물타기 없음·일손실에 의한 매수 중단 없음·5초 보유 감시를 유지합니다. 신규 매수는 정규장, 손절은 자격 확인된 시간외 세션에도 적용합니다. 완료 일봉 자료 확인 '+r.ready+'/'+r.total+'종목. '+r.note+'. 손절가 체결은 보장되지 않습니다.');}
  $('#conditions-rules').textContent+=' 기본 반등 신규 매수는 주식과 식별된 주식형 ETF만 허용하며 채권·금리·현금성/채권혼합 ETF는 제외합니다. 자산 유형 미분류 ETF는 확인 전 진입을 보류하고 기존 보유분 매도는 유지합니다.';
  $('#conditions-rules').textContent+=' 하락장에는 '+(isUs()?'SH':'KODEX 인버스')+' 1배 인버스 ETF를 별도로 검토합니다. 시장 전일 대비 −0.75%·30분 −0.3%·30분 거래량가중평균 아래를 5분 간격 2회 확인하고 ETF 자체 상승·호가·유동성도 확인합니다. ATR5×1(1~20%) 손절, 시장 회복 2회 확인 또는 정규장 마감 5분 전 청산입니다. 모의 검증용 조건이며 수익성 입증 전입니다.';
  if(s.regimeAllocation){const a=s.regimeAllocation;setText('#conditions-universe','국내 ETF 6개 자산배분 + 코스피·코스닥 통합 거래대금 상위 30 보통주 / 인버스 단타');setText('#conditions-schedule','완료 일봉 · 월간/고변동 주간 재검토 · 1분 신규·추가매수 검토 / 5초 체결 감시');setText('#conditions-rules','대응형 자산배분 · 변동성 비중 조절(response-08 운영 변형). 국내200·코스닥150·미국S&P500·금·국고채10년·CD ETF 중120일 상승률이 양수이고60일선 위인 리더를 선정합니다. 20일 연환산 변동성35% 초과 시 새 주에 리더를 재검토하고, 매일 선택 자산의60일선/20일 수익률로 위험을 점검합니다. 목표 비중은 min(100%,25%/변동성)이며 초기 진입의30% 상한은 없습니다. 추가만 회당30%,10분·새 완료봉2회·수익 확인을 유지합니다. 새 전략 ETF는 익일 보유하며 당일 강제청산·기존 반등/인버스 진입을 적용하지 않습니다. 실제 호가·0.2% 간격·하루 과거 평균 거래량1%·현금/잔량을 확인합니다. 첫 신규 매수는 전환 다음 거래일부터입니다. 기타ETF 양의 가격차익에15.4% 추정 원천징수를 반영하며 정확한 과표 세액은 아닙니다. 백테스트와 진입 속도·통합 일봉·체결 방식이 달라 연구 수익을 운영 수익으로 보장하지 않습니다. 현재 '+a.status+' · 목표 비중 '+Object.entries(a.weights??{}).map(([symbol,w])=>symbol+' '+(w*100).toFixed(2)+'%').join(', '));}
  if(s.regimeAllocation&&isUs()){const r=s.regimeAllocation;setText('#conditions-universe','미국 6개 일반ETF 자산배분 + 여유 현금 주식/SH 단타');setText('#conditions-rules','미국 대응형 자산배분 · '+r.assets.map(x=>x.symbol).join('·')+' 중120일 양의 모멘텀/60일선 위 리더를 월간 선정하며 고변동 시 주간 재검토, 일일 위험 점검과 SPY 변동성25% 목표 비중을 적용합니다. 배분 ETF는 익일 보유합니다. 초기30% 상한 없음·추가 회당30%/10분·완료봉2회/수익 확인을 유지합니다. 배분 부족분과 주문 예약금을 먼저 확보한 현금으로 상승장 주식 상위30, 하락장1배 인버스SH의 추세 지속/ORB15/VWAP 회복 신호를 검토합니다. ADX는 참고값이며 절대 거래대금과 양방향 호가는 유지합니다. '+(tactical?.allowsCarry?'기본 모델은 익일 보유 가능하며':'단타는 마감5분 전 청산하며')+' 프리·애프터 신규 진입은 없습니다. 미국 거래일·조기폐장과 달러 시세/거래시점 환율·수수료/환전비용을 사용하고 매도세는0%입니다. 현재 '+r.status+' · 목표 '+Object.entries(r.weights??{}).map(([symbol,w])=>symbol+' '+(w*100).toFixed(2)+'%').join(', '));}
  if (modelFormVersion !== version && !$("#model-form").contains(document.activeElement)) {
    for (const [key, value] of Object.entries(profile)) $("#model-form").elements.namedItem(key).value = ["commissionBps", "taxBps", "fxSpreadBps", "limitBps"].includes(key) ? value / 100 : value;
    modelFormVersion = version;
  }
  drawBenchmark(benchmarks,s.tradingDays,s.tradingSessions);
}

function drawBenchmark(benchmarks,days,sessions) {
  const canvas = $("#benchmark-chart"), width = canvas.clientWidth, height = canvas.clientHeight;
  if (!width || !height) return;
  const pixel = devicePixelRatio || 1; canvas.width = width * pixel; canvas.height = height * pixel;
  const ctx = canvas.getContext("2d"); ctx.scale(pixel, pixel); ctx.clearRect(0, 0, width, height);
  const raw = benchmarks.flatMap(b => b.points ?? []);
  const timeline=tradingTimeline(raw.map(p=>p.time),days,isUs()?"US":"KR",sessions);
  const all = raw.filter(p=>timeline.accept(p.time));
  if (!all.length) { ctx.fillStyle = "#62657b"; ctx.font = "14px system-ui"; ctx.fillText("정규장 시세 수집 후 비교 그래프를 표시합니다.", 12, 36); return; }
  const minTime = Math.min(...all.map(p => p.time)), maxTime = Math.max(minTime + 60000, ...all.map(p => p.time));
  const values = all.flatMap(p => [p.benchmarkPct, p.strategyPct]);
  const min = Math.min(-0.1, ...values), max = Math.max(0.1, ...values), pad = Math.max((max - min) * .2, .1);
  const X = t => 52 + (width - 67) * (timeline.encode(t)-timeline.from)/(timeline.until-timeline.from);
  const Y = p => 22 + (height - 75) * (max + pad - p) / (max - min + 2 * pad);
  ctx.font = "12px system-ui";
  for (const value of [min, 0, max]) { const y = Y(value); ctx.strokeStyle = "#e9e9f2"; ctx.beginPath(); ctx.moveTo(48, y); ctx.lineTo(width - 10, y); ctx.stroke(); ctx.fillStyle = "#62657b"; ctx.fillText(value.toFixed(1) + "%", 3, y + 4); }
  ctx.fillStyle='#62657b';ctx.textAlign='center';
  const dateAxis=new Intl.DateTimeFormat('ko-KR',{timeZone:isUs()?'America/New_York':'Asia/Seoul',month:'2-digit',day:'2-digit'});
  for(let i=0,ticks=width<460?3:5;i<ticks;i++){const fraction=i/(ticks-1),t=timeline.decode(timeline.from+fraction*(timeline.until-timeline.from));ctx.fillText(dateAxis.format(t),52+fraction*(width-67),height-25);}
  ctx.textAlign='left';
  const lines = [{ name: "전략", points: benchmarks[0].points, key: "strategyPct", color: "#6545e2" }, ...benchmarks.map((b, i) => ({ name: b.name, points: b.points, key: "benchmarkPct", color: ["#168679", "#c68020"][i % 2] }))];
  lines.forEach((line, i) => { ctx.strokeStyle = line.color; ctx.lineWidth = 2; ctx.beginPath(); line.points.filter(p=>timeline.accept(p.time)).forEach((p, j) => j ? ctx.lineTo(X(p.time), Y(p[line.key])) : ctx.moveTo(X(p.time), Y(p[line.key]))); ctx.stroke(); ctx.fillStyle = line.color; ctx.fillText(line.name, 55 + i * 140, height - 5); });
  canvas.setAttribute("aria-label", lines.map(line => line.name + " " + pct(line.points.at(-1)?.[line.key] ?? 0)).join(", "));
}

let hover = null;
function draw() {
  const canvas = $("#chart");
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return;
  const pixel = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * pixel);
  canvas.height = Math.round(height * pixel);
  const ctx = canvas.getContext("2d");
  ctx.scale(pixel, pixel);
  const data = current();
  const start = Date.parse(data.start + (isUs() ? "T09:30:00-05:00" : "T09:00:00+09:00"));
  const schedule=tradingTimeline(data.history.map(p=>p.time),data.tradingDays,isUs()?"US":"KR",data.tradingSessions);
  const history=data.history.filter(p=>schedule.accept(p.time));
  const last = history.at(-1);
  const end = last?.time ?? Math.max(start, data.now ?? Date.now());
  const from = range === "7" ? Math.max(start, end - 6 * 86400000) : start;
  const before = history.filter(item => item.time < from).at(-1);
  let points = [{ time: from, total: before?.total ?? data.initial }, ...history.filter(item => item.time >= from)];
  if (!last) points.push({ time: end, total: data.initial });
  const timeline=tradingTimeline(points.map(p=>p.time),data.tradingDays,isUs()?"US":"KR",data.tradingSessions);
  points=points.filter(p=>timeline.accept(p.time));if(!points.length)return;
  const min = Math.min(data.initial, ...points.map(p => p.total));
  const max = Math.max(data.initial, ...points.map(p => p.total));
  const pad = Math.max((max - min) * 0.25, 100000);
  const low = Math.max(0, Math.floor((min - pad) / 100000) * 100000);
  const high = Math.ceil((max + pad) / 100000) * 100000;
  const left = width < 460 ? 45 : 61;
  const right = width - 11;
  const top = 13;
  const bottom = height - 25;
  const X = time => left + (right - left) * (timeline.encode(time)-timeline.from)/(timeline.until-timeline.from);
  const Y = amount => bottom - (bottom - top) * (amount - low) / (high - low);
  ctx.font = '12px system-ui, sans-serif';
  ctx.fillStyle = "#69657e";
  ctx.textAlign = "right";
  for (let step = 0; step <= 4; step++) {
    const y = top + step * (bottom - top) / 4;
    ctx.strokeStyle = "#eeecf4";
    ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(right, y); ctx.stroke();
    ctx.fillText(n.format(Math.round((high - step * (high - low) / 4) / 10000)) + "만", left - 7, y + 4);
  }
  ctx.textAlign = "center";
  const ticks = width < 390 ? 3 : 5;
  for (let step = 0; step < ticks; step++) {
    const fraction = step / (ticks - 1);
    ctx.fillText(axisFmt.format(timeline.decode(timeline.from+fraction*(timeline.until-timeline.from))), left + fraction * (right - left - 7), height - 5);
  }
  const baseline = Y(data.initial);
  ctx.strokeStyle = "#b5a9d2";
  ctx.setLineDash([4, 4]);
  ctx.beginPath(); ctx.moveTo(left, baseline); ctx.lineTo(right, baseline); ctx.stroke(); ctx.setLineDash([]);
  const gradient = ctx.createLinearGradient(0, top, 0, bottom);
  gradient.addColorStop(0, "#a07bf859"); gradient.addColorStop(1, "#b898f606");
  ctx.beginPath(); ctx.moveTo(X(points[0].time), bottom);
  points.forEach(p => ctx.lineTo(X(p.time), Y(p.total)));
  ctx.lineTo(X(points.at(-1).time), bottom); ctx.closePath(); ctx.fillStyle = gradient; ctx.fill();
  ctx.beginPath();
  points.forEach((p, index) => index ? ctx.lineTo(X(p.time), Y(p.total)) : ctx.moveTo(X(p.time), Y(p.total)));
  ctx.strokeStyle = "#7650e8"; ctx.lineWidth = 2.5; ctx.lineJoin = "round"; ctx.stroke();
  let selected = points.at(-1);
  if (hover !== null) selected = points.reduce((closest, value) => Math.abs(X(value.time) - hover) < Math.abs(X(closest.time) - hover) ? value : closest);
  const x = X(selected.time);
  const y = Y(selected.total);
  ctx.beginPath(); ctx.arc(x, y, 4, 0, 2 * Math.PI); ctx.fillStyle = "#7650e8"; ctx.fill();
  ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 1.3; ctx.stroke();
  setText("#chart-note", hover !== null && last ? stamp(selected.time) + " · " + money(selected.total)
    : last ? "최근 기록 " + stamp(last.time) + " · 휴장·장외 시간 제외" : "시작 원금 기준");
  canvas.setAttribute("aria-label", "평가자산 추이. " + (last ? "최신 기록 " + money(last.total) : "시작 원금 " + money(data.initial)));
}

function refresh() {
  refreshTask ??= refreshData().finally(() => { refreshTask = null; });
  return refreshTask;
}

async function refreshData() {
  const marketAtStart = selectedMarket;
  try {
    const next = await request("/api/state");
    if(page==="/scalp")scalpAccount=await request("/api/scalp");
    if (marketAtStart !== selectedMarket) return;
    const last = next.trades.at(-1)?.id ?? "0";
    if (announced !== null && last !== announced && !preview) {
      const trade = next.trades.at(-1);
      if (trade) {
        const previous = Number(announced);
        $("#live-announcement").textContent = next.trades.filter(item => Number(item.id) > previous)
          .map(item => item.name + " " + (item.side === "BUY" ? "매수" : "매도") + " " + money(item.amount) + ", " +
            item.reason + ", 실현손익 " + signed(item.realized) + ", 총 평가자산 " + money(item.total)).join(" / ");
      }
    }
    announced = last;
    data = next;
    health = await request("/api/health").catch(() => null);
    failure = "";
    if (data.connected && data.positions.length && !preview && isDashboard() && !document.hidden) {
      try { const quotes = (await request("/api/quotes")).quotes; if (marketAtStart === selectedMarket) tickQuotes = quotes; } catch { if (marketAtStart === selectedMarket) tickQuotes = {}; }
    } else tickQuotes = {};
  } catch (error) {
    if (marketAtStart === selectedMarket) failure = error.message;
    notifyBrowser("서버 연결 실패", "마켓랩 서버에 연결하지 못했습니다. PC 전원과 인터넷을 확인해 주세요.", "offline:" + Math.floor(Date.now() / 300000));
  } finally {
    if (marketAtStart === selectedMarket) loaded = true;
    render();
  }
}

function showManualResult(message, error = false, traded = false) {
  setText("#manual-message", message);
  $("#manual-result").classList.toggle("error", error);
  $("#manual-trades").hidden = !traded;
  $("#manual-result").hidden = preview;
}

function showResult(message, error = false) {
  const result = $("#form-result");
  result.textContent = message;
  result.hidden = false;
  result.classList.toggle("error", error);
}

document.addEventListener("click", event => {
  const link = event.target.closest("a[data-page]");
  if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  selectPage(link.getAttribute("href"), true);
});
window.addEventListener("popstate", () => selectPage(location.pathname));
document.addEventListener('click',async event=>{
  const button=event.target.closest('button[data-sell-symbol]');if(!button||button.disabled)return;
  const symbol=button.dataset.sellSymbol,market=selectedMarket,key=market+':'+symbol;if(sellingPositions.has(key))return;
  sellingPositions.add(key);saleRequestIds.set(key,saleRequestIds.get(key)??crypto.randomUUID());render();
  try{const r=await request(market==='US'?'/api/us/sell':'/api/sell',{symbol,requestId:saleRequestIds.get(key)});saleRequestIds.delete(key);
    if(selectedMarket===market)showManualResult(r.name+' '+n.format(r.quantity)+'주 · '+r.message+' 당일 재매수는 보류합니다.');
    if(refreshTask)await refreshTask;await refresh();
  }catch(e){if(selectedMarket===market)showManualResult(e.message,true);}
  finally{sellingPositions.delete(key);render();}
});
$("#demo-toggle").addEventListener("click", () => { preview = !preview; render(); });
$("#manual-run").addEventListener("click", async () => {
  if (manualRunning || preview || !data.connected || data.finished) return;
  manualRunning = true;
  showManualResult("최신 시세를 모아 모의 거래 조건을 확인 중입니다.");
  render();
  try {
    manualRequestId ??= crypto.randomUUID();
    const result = await request("/api/manual-run", { requestId: manualRequestId });
    showManualResult(result.message, result.status === "error", result.trades.length > 0);
    manualRequestId = null;
    if (refreshTask) await refreshTask;
    await refresh();
  } catch (error) {
    showManualResult(error.message, true);
  } finally {
    manualRunning = false;
    render();
  }
});
$$("[data-filter]").forEach(button => button.addEventListener("click", () => {
  filter = button.dataset.filter;
  $$("[data-filter]").forEach(item => item.setAttribute("aria-pressed", String(item === button)));
  render();
}));
$$("[data-range]").forEach(button => button.addEventListener("click", () => {
  range = button.dataset.range;
  $$("[data-range]").forEach(item => item.setAttribute("aria-pressed", String(item === button)));
  draw();
}));
$("#chart").addEventListener("pointermove", event => { hover = event.offsetX; draw(); });
$("#chart").addEventListener("pointerleave", () => { hover = null; draw(); });
new ResizeObserver(draw).observe($(".plot"));
$("#reveal").addEventListener("click", () => {
  const show = $("#client-secret").type === "password";
  $("#client-secret").type = show ? "text" : "password";
  $("#reveal").setAttribute("aria-pressed", String(show));
  $("#reveal").setAttribute("aria-label", show ? "시크릿 숨기기" : "시크릿 표시");
});
const ipAddress = $("#connection-ip");
const checkIp = $("#check-ip");
const copyIp = $("#copy-ip");
const ipResult = $("#ip-result");

checkIp.addEventListener("click", async () => {
  checkIp.disabled = true;
  ipAddress.value = "";
  ipAddress.hidden = true;
  copyIp.hidden = true;
  ipResult.hidden = false;
  ipResult.textContent = "서버의 공인 IPv4를 확인 중입니다.";
  try {
    const { ip } = await request("/api/connection-ip");
    ipAddress.value = ip;
    ipAddress.hidden = false;
    copyIp.hidden = false;
    ipResult.textContent = "공인 IPv4를 확인했습니다.";
  } catch (error) {
    ipResult.textContent = error.message;
  } finally {
    checkIp.disabled = false;
  }
});

copyIp.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(ipAddress.value);
    ipResult.textContent = "IP 주소를 복사했습니다.";
  } catch {
    ipAddress.select();
    ipResult.textContent = "선택된 IP 주소를 복사해 주세요.";
  }
});

$("#api-form").addEventListener("submit", async event => {
  event.preventDefault();
  const id = $("#client-id").value.trim();
  const secret = $("#client-secret").value.trim();
  if (!id || !secret) return showResult("Client ID와 Client Secret을 입력해 주세요.", true);
  $("#save").disabled = true;
  $("#disconnect").disabled = true;
  showResult("토스증권 시세 조회 연결을 확인 중입니다.");
  try {
    await request("/api/connect", { id, secret });
    event.target.reset();
    $("#client-secret").type = "password";
    $("#reveal").setAttribute("aria-pressed", "false");
    $("#reveal").setAttribute("aria-label", "시크릿 표시");
    showResult(data.batchEnabled ? "토스증권 API를 연결했습니다. 다음 정시부터 분석합니다." : "토스증권 API를 연결했습니다. 이 주소에서는 정시 배치가 실행되지 않습니다.");
    await refresh();
  } catch (error) {
    showResult(error.message, true);
  } finally {
    $("#save").disabled = false;
    $("#disconnect").disabled = false;
  }
});
$("#disconnect").addEventListener("click", async () => {
  if (!window.confirm("토스증권 API 연결을 해제할까요? 보유 종목과 거래내역은 계속 볼 수 있습니다.")) return;
  $("#disconnect").disabled = true;
  $("#save").disabled = true;
  try {
    await request("/api/disconnect", {});
    showResult("토스증권 API 연결을 해제했습니다.");
    await refresh();
  } catch (error) {
    showResult(error.message, true);
  } finally {
    $("#disconnect").disabled = false;
    $("#save").disabled = false;
  }
});
$("#enable-notifications").addEventListener("click", async () => {
  if (!("Notification" in window)) { $("#enable-notifications").textContent = "이 브라우저는 알림을 지원하지 않습니다"; return; }
  const permission = await Notification.requestPermission();
  try { localStorage.setItem("marketlab-notifications", permission === "granted" ? "on" : "off"); } catch {}
  $("#enable-notifications").textContent = permission === "granted" ? "브라우저 알림 켜짐 · 사이트 열림 중" : "알림 권한이 허용되지 않았습니다";
});
$("#model-form").addEventListener("submit", async event => {
  event.preventDefault();
  const button = event.target.querySelector("button"); button.disabled = true;
  try {
    const config = Object.fromEntries([...new FormData(event.target)].map(([key, value]) => [key,
      Number(value) * (["commissionBps", "taxBps", "fxSpreadBps", "limitBps"].includes(key) ? 100 : 1)]));
    await request("/api/model", config); modelFormVersion = null;
    setText("#model-result", "새 전략 버전으로 저장했습니다. 이후 모의 주문부터 적용됩니다."); await refresh();
  } catch (error) { setText("#model-result", error.message); }
  finally { button.disabled = false; }
});
const patternPanel = initPatterns(request);
initTradeChart({ request, market: () => selectedMarket, preview: () => preview, state: current });
selectPage(location.pathname);
refresh();
setInterval(() => { if (!document.hidden) refresh(); }, 25000);
let quoteRefreshRunning = false;
setInterval(async () => {
  if (quoteRefreshRunning || refreshTask || document.hidden || preview || !isDashboard() || !loaded || !data.connected || !data.positions.length) return;
  quoteRefreshRunning = true;
  const selectedAtStart = selectedMarket;
  try {
    const result = await request('/api/quotes');
    if (selectedAtStart === selectedMarket && !preview) { tickQuotes = result.quotes; render(); }
  } catch { /* The normal state refresh reports connection failures. */ }
  finally { quoteRefreshRunning = false; }
}, 5000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });

function renderReviewCalendar(s) {
  const calendar=s.reviewCalendar;
  if(!calendar){$("#review-calendar").textContent="복기 자료를 불러오는 중입니다.";return;}
  if(reviewMarket!==selectedMarket){reviewMarket=selectedMarket;reviewMonth=calendar.today.slice(0,7);reviewDate=[...calendar.days].reverse().find(d=>d.status==="final")?.date??calendar.today;loadingReview=null;}
  const [year,month]=reviewMonth.split('-').map(Number),count=new Date(Date.UTC(year,month,0)).getUTCDate(),offset=new Date(Date.UTC(year,month-1,1)).getUTCDay();
  setText("#review-month-title",year+"년 "+month+"월");
  const policy=calendar.policy;
  setText("#review-policy","현재 진입 상승세 "+policy.minimumMomentumPct.toFixed(2)+"% 이상 · 최대 호가 간격 "+policy.maximumSpreadPct.toFixed(2)+"% · "+(calendar.pending?calendar.pending.sourceDate+" 복기 보완을 다음 실제 거래일에 적용 예정":"마감 후 매일 보완 여부 검토 · 근거 부족 시 유지"));
  const byDate=new Map(calendar.days.map(d=>[d.date,d]));
  let html=['일','월','화','수','목','금','토'].map(d=>'<div class="calendar-weekday">'+d+'</div>').join('')+'<div class="calendar-gap"></div>'.repeat(offset);
  for(let day=1;day<=count;day++){
    const date=reviewMonth+'-'+String(day).padStart(2,'0'),row=byDate.get(date),available=!!row;
    html+='<button type="button" class="calendar-day '+(reviewDate===date?'selected ':'')+(row?.status==='final'?'final':'')+'" data-review-date="'+date+'" '+(!available?'disabled ':'')+'aria-pressed="'+(reviewDate===date)+'" aria-label="'+date+(row?' 평가손익 '+(row.equityPnl==null?'미확인':signed(row.equityPnl)):' 기록 없음')+'"><span>'+day+'</span>'+(row?'<strong class="'+tone(row.equityPnl??0)+'">'+(row.equityPnl==null?'—':signed(row.equityPnl))+'</strong><small>'+({final:'복기 완료',pending:'마감 후 작성',unavailable:'자료 확인 대기'}[row.status])+(row.changed?' · 보완 예약':'')+'</small>':'<small>기록 없음</small>')+'</button>';
  }
  $("#review-calendar").innerHTML=html;
  const row=byDate.get(reviewDate),key=selectedMarket+':'+reviewDate;
  if(!row||row.status!=='final'){$("#review-detail").innerHTML='<h2>'+safe(reviewDate??'날짜 선택')+'</h2><p class="news-summary">'+(row?.status==='pending'?'장이 끝나고 마감 평가가 저장되면 복기를 자동 작성합니다. 진행 중인 손익은 확정 결과가 아닙니다.':'이 날짜의 완성된 복기 자료가 없습니다.')+'</p>';return;}
  const cacheKey=key+':'+(row.closingRevision??'legacy');
  if(reviewCache.has(cacheKey)){renderReviewReport(reviewCache.get(cacheKey),calendar);return;}
  $("#review-detail").innerHTML='<h2>'+safe(reviewDate)+'</h2><p>복기 내용을 불러오는 중입니다.</p>';
  if(loadingReview===cacheKey||!page.endsWith('/reviews'))return;
  loadingReview=cacheKey;
  request((isUs()?'/api/us/reviews':'/api/reviews')+'?date='+encodeURIComponent(reviewDate)).then(result=>{
    reviewCache.set(cacheKey,result.report);if(key===selectedMarket+':'+reviewDate)renderReviewReport(result.report,data.reviewCalendar);
  }).catch(error=>{if(key===selectedMarket+':'+reviewDate)$("#review-detail").innerHTML='<p class="loss">'+safe(error.message)+'</p>';}).finally(()=>{if(loadingReview===cacheKey)loadingReview=null;});
}
function renderClosingAudit(report) {
  const audit=report.closingAudit;
  if(!audit)return '<h3>종가 별도 확인</h3><p class="news-meta">별도 조회 작업을 준비하고 있습니다.</p>';
  const targets=audit.targets??[],confirmed=targets.filter(t=>audit.records[t.symbol]?.status==='confirmed').length;
  const basis=report.market==='KR'?'KRX·NXT 통합 일봉 종가 · 시간외장 포함':'미국 정규장 공식 일봉 종가';
  const state={waiting:'마감 확정 대기',checking:'확인 중',partial:'미확인 종목 재조회 중',complete:'전체 종가 확인 완료'}[audit.status]??'확인 대기';
  const rows=targets.map(t=>{const r=audit.records[t.symbol];return '<tr><td>'+safe(t.name??t.symbol)+'<span class="small"> '+safe(t.symbol)+'</span></td><td>'+({confirmed:'확인 완료',retry:'재조회 대기'}[r?.status]??'조회 대기')+'</td><td>'+(r?.price?(report.market==='US'?dollars(r.price):money(r.price)):'—')+'</td><td>'+(r?.checkedAt?stamp(r.checkedAt):'—')+'</td><td>'+safe(r?.reason??'')+'</td></tr>';});
  const value=audit.valuationStatus==='complete'?'<p>확인 종가 기준 평가금액 <strong>'+money(audit.equity)+'</strong></p>':'';
  const fx=report.market==='US'&&audit.fx?'<p class="news-meta">환율은 정규장 마감 이전 마지막 저장값 '+fixed.format(audit.fx.rate)+'원 ('+stamp(audit.fx.time)+')을 고정했습니다.</p>':'';
  return '<section class="closing-audit"><div class="card-heading"><div><h3>전체 종목 종가 확인</h3><p>'+basis+'</p></div><span class="plain-badge">'+state+' · '+confirmed+'/'+targets.length+'종목</span></div><p class="news-meta">해당 거래일의 보유·거래 종목 전체 · 확인 시작 '+(audit.eligibleAt?stamp(audit.eligibleAt):'장 일정 확인 후')+' · API 한도를 지키며 미확인 종목을 재조회합니다.</p>'+value+fx+'<details><summary>종목별 종가와 확인 상태</summary>'+table(['종목','상태','확인 종가','조회 시각','확인 사항'],rows)+'</details></section>';
}
function renderDayChartReview(stock,report) {
  const day=stock.dayChart;if(!day)return '';
  const status={confirmed:'당일 분봉 조회 완료',partial:'부분 자료 · 재조회 예정',retry:'조회 실패 · 재시도 예정',waiting:'마감 후 수집 대기'}[day.status]??'확인 대기';
  const formatPrice=p=>report.market==='US'?dollars(p):money(p);
  const point=p=>p&&Number.isFinite(p.price)?formatPrice(p.price)+'<div class="small '+tone(p.changePct)+'">'+pct(p.changePct)+' · '+stamp(p.time)+'</div>'+(p.differenceKrw==null?'':'<div class="small">가격차 참고 '+signed(p.differenceKrw)+'</div>'):'—';
  const notes=[...new Set(day.analyses.map(a=>a.suggestion).filter(Boolean))];
  const rows=day.analyses.map(a=>'<tr><td>'+stamp(a.time)+'<div class="small">'+(a.side==='SELL'?'매도':'매수')+' '+n.format(a.quantity)+'주 · '+formatPrice(a.price)+'</div></td>'
    +a.checkpoints.map(p=>'<td>'+point(p.available?p:null)+'</td>').join('')+'<td>고가 '+point(a.high)+'<br>저가 '+point(a.low)+'</td><td>'+point(a.last)+'</td><td class="reason">'+safe(a.judgement)+'</td></tr>');
  return '<section class="day-chart-review"><h5>마감 후 하루 차트로 판단 재검토</h5><p><span class="plain-badge">'+status+'</span> · '+day.coverage.bars+'개 봉'+(day.checkedAt?' · 조회 '+stamp(day.checkedAt):'')+'</p>'
    +(day.coverage.bars?'<p class="news-meta">'+safe(day.source)+' · 3분 초과 자료 공백 '+day.coverage.gaps+'곳 · 장 종료와 마지막 봉 간격 '+fixed.format(day.coverage.closingGapMinutes??0)+'분. 매매가 포함된 1분봉의 고가·저가는 제외합니다.</p>':'<p class="news-meta">당시 관측값이 없어도 장 마감 후 당일 거래 종목의 1분봉을 별도로 확인합니다. 과거 거래일도 순차 보완하며 실패한 종목은 재조회합니다.</p>')
    +(notes.length?'<ul>'+notes.map(t=>'<li>'+safe(t)+'</li>').join('')+'</ul>':'')+'<details><summary>체결별 5·15·30분 대안과 매매 이후 경로</summary>'+table(['체결','5분 뒤','15분 뒤','30분 뒤','이후 확인 고가·저가','마지막 확인 분봉','판단 검토'],rows)+'</details><p class="news-meta">'+safe(day.note)+'</p></section>';
}
function renderReviewReport(report,calendar) {
  return preserveDisclosureState(document, () => renderReviewReportContent(report,calendar));
}
function renderReviewReportContent(report,calendar) {
  if(!report){$("#review-detail").innerHTML='<p>보고서가 아직 작성되지 않았습니다.</p>';return;}
  const reviewTable=(heads,rows)=>table(heads,rows.map(row=>"<tr>"+row.map(value=>"<td>"+safe(value)+"</td>").join("")+"</tr>"));
  const s=report.summary,adaptive=report.adaptive,applied=calendar.applied?.find(r=>r.reviewDate===report.date);
  const status=applied?'적용 완료':calendar.pending?.sourceDate===report.date?'다음 거래일 적용 예약':adaptive.changed?'당시 보완안 기록':'기존 전략 유지';
  const equityLabel=report.closingAudit?.valuationStatus==='complete'?(report.market==='KR'?'통합종가 평가손익':'정규장 종가 평가손익'):'평가손익';
  const stats=[[equityLabel,s.equityPnl==null?'확인 불가':signed(s.equityPnl)],['실현손익',signed(s.realized)],['명시 비용',money(s.explicitCosts)],['체결 수',s.fillCount+'건 (매수 '+s.buyCount+' / 매도 '+s.sellCount+')']];
  const stocks=(report.stocks??[]).map(t=>'<article class="stock-review"><div class="card-heading"><div><h4>'+safe(t.name)+' <span class="news-meta">'+safe(t.symbol)+'</span></h4><p>'+t.fillCount+'건 체결 · 매수 '+n.format(t.buyQuantity)+'주 / 매도 '+n.format(t.sellQuantity)+'주</p></div><button type="button" class="trade-chart-link" data-trade-chart="'+safe(t.chartTradeId)+'" data-chart-date="'+safe(report.date)+'">하루 매매 차트 보기</button></div><h5>왜 매매했나</h5><p>'+safe(t.motivation)+'</p>'+(t.sellReasons.length?'<p>매도 판단: '+t.sellReasons.slice(0,3).map(r=>safe(r.text)+' ('+r.fills+'건 · '+n.format(r.quantity)+'주)').join(' / ')+(t.sellReasons.length>3?' 외 '+(t.sellReasons.length-3)+'개 판단':'')+'</p>':'')+'<h5>어떤 결과였나</h5><p>'+safe(t.outcome)+'</p><p>실현손익 <strong class="'+tone(t.realized)+'">'+signed(t.realized)+'</strong> · 기록된 명시 비용 '+money(t.explicitCosts)+(t.missingCostFills?' · 비용 상세 미저장 '+t.missingCostFills+'건':'')+'</p><h5>어떻게 했으면 더 나았나</h5><ul>'+t.improvements.map(v=>'<li>'+safe(v)+'</li>').join('')+'</ul>'+renderDayChartReview(t,report)+'</article>').join('');
  $("#review-detail").innerHTML='<div class="card-heading"><div><h2>'+safe(report.date)+' 매매 복기</h2><p>'+(report.market==='US'?'미국 현지 거래일':'한국 거래일')+' · 작성 '+stamp(report.createdAt)+'</p></div><span class="plain-badge">'+status+'</span></div><div class="stat-grid">'+stats.map(([k,v])=>'<div class="stat-cell"><span>'+k+'</span><strong>'+safe(v)+'</strong></div>').join('')+'</div><p class="news-summary">'+safe(report.overview)+'</p>'+renderClosingAudit(report)+'<section class="closing-audit"><div class="card-heading"><div><h3>당일 차트 사후 보완</h3><p>'+(report.dayChartReview?report.dayChartReview.confirmed+' / '+report.dayChartReview.total+'종목 분봉 확인':'마감 후 당일 거래 종목의 분봉을 확인합니다.')+'</p></div><button type="button" class="button secondary" data-review-chart-refresh="'+safe(report.date)+'">당일 차트 확인</button></div><p id="review-chart-status" class="news-meta">과거 거래일도 확인할 수 있습니다. 한 번에 최대 2종목씩 조회하며 전체가 확인되지 않으면 다시 누르거나 장외 자동 보완을 기다려 주세요. 매매 실행·기존 전략 변경은 없습니다.</p></section><h3>종목별 종합 복기</h3>'+(stocks||'<p>당일 체결이 없습니다.</p>')+'<h3>종합 복기와 대안</h3>'+reviewTable(['매도 사유','체결 수','실현손익'],Object.entries(report.exitReasons).map(([reason,row])=>[reason,String(row.count),signed(row.realized)]))+'<ul>'+report.lessons.map(v=>'<li>'+safe(v)+'</li>').join('')+'</ul><p>'+safe(report.alternatives)+'</p><p>분석 성공 기록 '+report.analysis.success+'회 · 실패 '+report.analysis.failed+'회</p><h3>다음 거래일 전략 보완 · '+status+'</h3>'+reviewTable(['항목','검토 전','보완안'],[['진입 상승세',adaptive.before.minimumMomentumPct.toFixed(2)+'%',adaptive.after.minimumMomentumPct.toFixed(2)+'%'],['최대 호가 간격',adaptive.before.maximumSpreadPct.toFixed(2)+'%',adaptive.after.maximumSpreadPct.toFixed(2)+'%']])+'<ul>'+adaptive.reasons.map(v=>'<li>'+safe(v)+'</li>').join('')+'</ul><p class="news-meta">완결 매매 '+adaptive.sample.completedTrips+'회 · '+adaptive.sample.distinctDays+'개 거래일 표본. '+safe(adaptive.limits)+'</p>'+(report.quality.length?'<h3>자료의 한계</h3><ul>'+report.quality.map(v=>'<li>'+safe(v)+'</li>').join('')+'</ul>':'')+'<p class="news-meta">'+safe(report.method)+'</p>';
}
document.addEventListener('click',event=>{
  const dateButton=event.target.closest('[data-review-date]'),monthButton=event.target.closest('[data-month-shift]');
  if(dateButton&&!dateButton.disabled){reviewDate=dateButton.dataset.reviewDate;renderReviewCalendar(data);}
  if(monthButton){const [y,m]=reviewMonth.split('-').map(Number),date=new Date(Date.UTC(y,m-1+Number(monthButton.dataset.monthShift),1));reviewMonth=date.toISOString().slice(0,7);reviewDate=data.reviewCalendar?.days.filter(d=>d.date.startsWith(reviewMonth)).at(-1)?.date??reviewMonth+'-01';renderReviewCalendar(data);}
});
function renderEvents(watch) {
  const status = {ok:"정상",closed:"장외 15분 확인",degraded:"일부 수집 장애",unavailable:"수집 확인 불가",waiting:"첫 감시 대기"};
  setText("#event-health", status[watch?.status] ?? "첫 감시 대기");
  const sources = (watch?.sources ?? []).map(source => '<span class="event-source ' + (source.status === "ok" ? "" : "loss") + '">' + safe(source.name) + ' · ' + safe({ok:"정상",blocked:"접근 차단",error:"조회 실패",stale:"확인 지연"}[source.status] ?? "대기") + (source.successAt ? ' · 최근 성공 ' + stamp(source.successAt) : '') + (source.status !== "ok" && source.nextAttempt ? ' · 재확인 ' + stamp(source.nextAttempt) : '') + '</span>').join('');
  const links = (watch?.items ?? []).filter(item => item.link.startsWith("https://")).slice(0,8).map(item => '<li><a href="' + safe(item.link) + '" target="_blank" rel="noopener noreferrer">' + safe(item.title) + '</a><span class="small">' + safe(item.source) + ' · 게시 ' + stamp(item.time) + '</span></li>').join('');
  const reactions = (watch?.reactions ?? []).slice(-5).reverse().map(item => '<div class="alert-row"><time>' + stamp(item.time) + '</time>' + safe(item.action) + ' · ' + safe(item.title) + '</div>').join('');
  $("#event-watch").innerHTML = '<p class="news-meta">' + (watch?.lastChecked ? '최근 확인 ' + stamp(watch.lastChecked) : '정규장 중 API 연결 후 감시를 시작합니다.') + ' · 정보원 게시 지연과 수집 장애에 따라 반영이 늦을 수 있습니다.</p>' + '<div class="event-sources">' + sources + '</div>' + (reactions ? '<details data-disclosure-key="event-reactions"><summary>최근 대응 기록</summary>' + reactions + '</details>' : '') + (links ? '<details data-disclosure-key="event-news"><summary>최근 수집 뉴스·공시</summary><ul class="news-items">' + links + '</ul></details>' : '<p class="news-meta">수집 범위에 표시할 새 항목이 없습니다. 공시가 없는 것과 수집 장애는 위 상태에서 구분합니다.</p>');
}


document.addEventListener('click',async event=>{
  const button=event.target.closest('[data-review-chart-refresh]');if(!button||button.disabled)return;
  const market=selectedMarket,date=button.dataset.reviewChartRefresh;button.disabled=true;
  setText('#review-chart-status','당일 분봉을 확인하고 있습니다.');
  try{const r=await request(market==='US'?'/api/us/reviews/charts':'/api/reviews/charts',{date});reviewCache.clear();await refreshData();
    if(selectedMarket===market&&reviewDate===date)showNotice(r.status==='complete'?'당일 거래 종목 전체의 분봉을 확인했습니다.':r.confirmed+' / '+r.total+'종목 확인 · 나머지는 한도와 재시도 시각을 지키며 보완합니다.');
  }catch(error){if(selectedMarket===market)showNotice(error.message,true);}finally{button.disabled=false;}
});

bindExpandablePanels();
