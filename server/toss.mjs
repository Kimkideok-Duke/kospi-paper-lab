import {updateLiquidityRankings,liquidUniverse} from './liquidity-policy.mjs';
import {allocationEnabled} from './regime-allocation.mjs';
import {scanAllocation} from './regime-scan.mjs';
import {heldStageCandidates,reviewStageCandidates} from './staged-entry.mjs';
import {collectRotation} from './rotation.mjs';
import {refreshLeverageInfo} from './leverage-intraday.mjs';
import { backfillBenchmarkStart } from './benchmark-history.mjs';
import { observeMarket, observeCandles, observeHeldCandles, prepareAdaptiveCandidates } from './adaptive-strategy.mjs';
import { reversalEnabled, reversalCanEnter, reversalMetrics, reversalDecisionWindow, refreshReversalDaily } from './domestic-reversal.mjs';
import { account, execute, fresh, kst, marketPhase, percentage, quoteMap, rate, weight } from "./engine.mjs";
import { collectOpeningNews, openingExitReason, openingSignal } from "./us-news.mjs";
import { recordAnalytics } from "./paper-analytics.mjs";
import { markPaper } from "./paper-model.mjs";
import { strategyPolicy, activateDailyPolicy } from "./strategy-policy.mjs";
import { recordReviewEvidence } from "./daily-review.mjs";
import { collectClosingCandidates, observeClosingStudy } from './closing-study.mjs';
import { collectDirectionalCandidates, bearishMarketActive } from './bearish-inverse.mjs';
import { filterReversalAssets } from './reversal-assets.mjs';
import { krTradeWindow, nxtEligibleSymbols } from './kr-sessions.mjs';
import { candleEvidence } from "./chart-patterns.mjs";
import { eventSignal, eventExitReason } from "./market-events.mjs";
import { marketTransport, MarketTransportError } from "./market-transport.mjs";

const MARKET = "/api/v1/";
const nearby = (time, now, age) => Number.isFinite(time) && time <= now + 3000 && now - time <= age;
const safeNumber = value => value == null || value === "" || !Number.isFinite(Number(value)) ? null : Number(value);

export class TossError extends Error {
  constructor(status, auth, context = {}) {
    const details = {
      400: "토스증권이 요청을 거절했습니다. API 설정을 확인해 주세요.",
      401: auth ? "Client ID 또는 Client Secret을 확인해 주세요." : "토스증권 액세스 토큰 인증에 실패했습니다.",
      403: "토스증권이 이 서버의 접근을 거절했습니다. API 권한과 허용 IP를 확인해 주세요.",
      429: "토스증권 " + (context.group === "STOCK_ALL" ? "종목 목록 " : "") + "조회 한도로 잠시 대기 중입니다.",
    };
    super(details[status] ?? "토스증권 시세를 가져오지 못했습니다.");
    this.status = status;
    this.group = context.group ?? null; this.endpoint = context.endpoint ?? null; this.retryAfter = context.retryAfter ?? null;
    // Preserve only this local diagnostic, never supplier messages or response bodies.
    this.code = context.code === 'chart-queue-timeout' ? context.code : null;
  }
}

async function tossFetch(path, options) {
  try {
    return await marketTransport.request(path, options);
  } catch (error) {
    if (error instanceof MarketTransportError) throw new TossError(error.status, path === "/oauth2/token", error);
    throw error;
  }
}

export async function issue({ id, secret }) {
  const token = await tossFetch("/oauth2/token", {
    method: "POST",
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: id, client_secret: secret }),
  });
  if (!token.access_token || !(Number(token.expires_in) > 0)) throw new Error("토스증권 토큰 응답을 읽을 수 없습니다.");
  return { value: token.access_token, expires: Date.now() + Number(token.expires_in) * 1000 };
}

export function marketClient(token, options = {}) {
  let requests = 0, rankedCharts = 0;
  const missing = new Set();
  async function get(path, params = {}, optional = false) {
    if (optional && requests - rankedCharts >= 44) {
      missing.add("일부 보조 조회 호출 한도");
      return null;
    }
    requests += 1;
    const endpoint = MARKET + path + "?" + new URLSearchParams(params);
    try {
      const data = await tossFetch(endpoint, { headers: { authorization: "Bearer " + token } });
      if (!Object.hasOwn(data, "result")) throw new Error("토스증권 응답을 읽을 수 없습니다.");
      return data.result;
    } catch (error) {
      if (!optional || [401, 403].includes(error.status)) throw error;
      missing.add(path.replace(/stocks\/[A-Z0-9]+\//, "종목 "));
      return null;
    }
  }
  // Ranked chart reads use the same transport, without consuming the optional
  // metadata and order-book allowance needed for holdings and exits.
  function rankedMinuteChart(symbol) {
    rankedCharts++;
    return get('candles', {symbol, interval:'1m', count:61, adjusted:false});
  }
  return { get, rankedMinuteChart, get requests() { return requests; }, missing };
}

export async function loadPrices(client, symbols) {
  const prices = new Map();
  for (let start = 0; start < symbols.length; start += 600) {
    const group = [];
    for (let offset = start; offset < Math.min(start + 600, symbols.length); offset += 200) {
      group.push(client.get("prices", { symbols: symbols.slice(offset, offset + 200).join(",") }));
    }
    for (const results of await Promise.all(group)) {
      for (const [symbol, quote] of quoteMap(results)) prices.set(symbol, quote);
    }
  }
  return prices;
}

function orderbookSpread(book, now) {
  if (!nearby(Date.parse(book?.timestamp), now, 90_000)) return null;
  const ask = safeNumber(book.asks?.[0]?.price);
  const bid = safeNumber(book.bids?.[0]?.price);
  if (!(bid > 0) || !(ask > bid) || !(Number(book.asks[0].volume) > 0) || !(Number(book.bids[0].volume) > 0)) return null;
  return rate(ask, bid);
}

function minuteStats(series, now, regularStart, price) {
  const candles = (series?.candles ?? []).filter(c => {
    const time = Date.parse(c.timestamp);
    return time >= regularStart && nearby(time, now, 70 * 60_000) && Number(c.closePrice) > 0;
  });
  if (candles.length < 3 || !nearby(Date.parse(candles[0].timestamp), now, 3 * 60_000)) return null;
  const prior = Number(candles[Math.min(candles.length - 1, 14)].closePrice);
  const volume = candles.slice(0, 15).reduce((sum, candle) => sum + (safeNumber(candle.volume) ?? 0), 0);
  return { momentum: rate(price, prior), amount: volume * price };
}

function shortlist(universe, quotes, prior, context, now, start, held, budget) {
  const candidates = [];
  for (const stock of universe) {
    const q = quotes.get(stock.symbol);
    if (held.has(stock.symbol) || !fresh(q, now, start) || q.price > budget || q.price < 1000) continue;
    const sessionChange = rate(q.price, context.ranked.get(stock.symbol)?.price?.basePrice);
    const hourly = rate(q.price, prior?.[stock.symbol]);
    const opening = openingSignal(context.news, stock), live = eventSignal(context.state, stock, now);
    if (live.blocked || (context.event && (!live.relevant || (context.eventSymbols?.length && !context.eventSymbols.includes(stock.symbol))))) continue;
    const news = { ...opening, score: opening.score + live.score, caution: opening.caution || live.caution, relevant: opening.relevant || live.relevant, reason: [opening.reason, live.reason].filter(Boolean).join(" · ") };
    if (hourly !== null && hourly < -0.15) continue;
    if (hourly === null && sessionChange !== null && (sessionChange < 0.25 || sessionChange > 12)) continue;
    if (hourly === null && sessionChange === null && !news.relevant) continue;
    const amount = Number(context.ranked.get(stock.symbol)?.tradingAmount ?? 0);
    const score = 2 * weight(hourly ?? 0, -3, 3) + 0.5 * weight(sessionChange ?? 0, -5, 5)
      + 0.25 * Math.log10(1 + amount / 100_000_000) + news.score;
    candidates.push({ ...stock, q, hourly, sessionChange, score, news });
  }
  return candidates.sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));
}

async function assess(client, stock, slot, phaseStart, context) {
  const symbol = stock.symbol;
  const path = "stocks/" + symbol + "/";
  const [series, book, warnings, limits] = await Promise.all([
    client.get("candles", { symbol, interval: "1m", count: 61 }, true),
    client.get("orderbook", { symbol }, true),
    client.get(path + "warnings", {}, true),
    client.get("price-limits", { symbol }, true),
  ]);
  const now = Date.now();
  const limitTime = Date.parse(limits?.timestamp);
  if (!Array.isArray(warnings) || warnings.length || !Number.isFinite(limitTime) || kst(limitTime).slice(0, 10) !== slot.date) return null;
  const spread = orderbookSpread(book, now);
  const candles = minuteStats(series, now, phaseStart, stock.q.price);
  observeCandles(context.state,stock.symbol,series,{now:Date.now(),start:phaseStart,currency:'KRW'});
  const policy = strategyPolicy(context.state,stock.symbol);
  if(policy.adaptive&&!policy.adaptive.canBuy)return null;
  const minimumMomentum = stock.news.caution ? Math.max(0.45, policy.minimumMomentumPct) : policy.minimumMomentumPct;
  if (spread === null || spread > policy.maximumSpreadPct || !candles || candles.amount < 20_000_000 || candles.momentum <= minimumMomentum) return null;
  if (stock.hourly !== null && stock.hourly < 0.2) return null;
  if (context.indexChange !== null && context.indexChange < -1.5 && (stock.hourly ?? candles.momentum) < 0.65) return null;
  const upper = Number(limits.upperLimitPrice);
  const lower = Number(limits.lowerLimitPrice);
  if (!(upper > stock.q.price) || !(lower < stock.q.price) || !(lower > 0)) return null;
  const [investor, program, trades] = await Promise.all([
    client.get(path + "investor-trading", { count: 1 }, true),
    client.get(path + "program-trades", { count: 1 }, true),
    client.get("trades", { symbol, count: 20 }, true),
  ]);
  const flow = investor?.records?.[0];
  const institutional = flow?.date === slot.date
    ? (safeNumber(flow.foreigner?.netBuyVolume) ?? 0) + (safeNumber(flow.institution?.netBuyVolume) ?? 0) : null;
  const programFlow = program?.records?.[0];
  const programNet = programFlow?.date === slot.date
    ? (safeNumber(programFlow.arbitrage?.netBuyVolume) ?? 0) + (safeNumber(programFlow.nonArbitrage?.netBuyVolume) ?? 0) : null;
  const prints = Array.isArray(trades) ? trades.filter(item => nearby(Date.parse(item.timestamp), Date.now(), 90_000)) : null;
  if (prints && prints.length === 0) return null;
  const reason = [
    stock.hourly !== null ? (slot.manual ? "최근 정기 분석 " : "직전 시간 ") + percentage(stock.hourly) : null,
    "최근 분봉 " + percentage(candles.momentum),
    "호가 간격 " + spread.toFixed(2) + "%",
    institutional ? (institutional > 0 ? "외국인·기관 순매수" : "외국인·기관 순매도") + " " + Math.abs(institutional).toLocaleString("ko-KR") + "주" : null,
    stock.news.reason ? stock.news.reason + " 반영" : null,
  ].filter(Boolean).join(" · ");
  return {
    ...stock, reason, momentum: candles.momentum, patternEvidence: candleEvidence(series, now),
    score: stock.score + weight(candles.momentum, 0, 3) - spread
      + Math.sign(institutional ?? 0) * 0.2 + Math.sign(programNet ?? 0) * 0.1,
    validPrice: price => price > lower && price < upper && Math.abs(rate(price, stock.q.price)) <= 0.8,
  };
}

async function assessReversal(client,state,stock,quotes,slot){
  const q=quotes.get(stock.symbol),m=reversalMetrics(state,stock.symbol,Date.now());
  if(!q||!m||!reversalCanEnter(state,stock.symbol,Date.now()))return null;
  const [book,warnings,limits]=await Promise.all([
    client.get('orderbook',{symbol:stock.symbol},true),
    client.get('stocks/'+stock.symbol+'/warnings',{},true),
    client.get('price-limits',{symbol:stock.symbol},true)]);
  const spread=orderbookSpread(book,Date.now()),lower=Number(limits?.lowerLimitPrice),upper=Number(limits?.upperLimitPrice);
  const stamp=Date.parse(limits?.timestamp);
  if(!Array.isArray(warnings)||warnings.length||!Number.isFinite(stamp)||kst(stamp).slice(0,10)!==slot.date||spread===null||spread>.2||!(lower>0&&upper>lower))return null;
  return {...stock,score:100-m.rsi,reversal:{atr:m.atr,signalDate:m.lastDate,rsi:m.rsi,average:m.average},
    reason:'국내 반등 · 전일 RSI5 '+m.rsi.toFixed(2)+'≤25 · 전일 종가<5일선 · ATR5×1 손절 · 통합일봉',
    validPrice:price=>price>lower&&price<upper&&Math.abs(rate(price,q.price))<=.8};
}

export async function scan(state, slot, client, now) {
  if (state.calendar?.date !== slot.date) {
    state.calendar = { date: slot.date, result: await client.get("market-calendar/KR", { date: slot.date }) };
  }
  const day = state.calendar.result;
  if(allocationEnabled(state))return scanAllocation(state,slot,client,now);
  const phase = marketPhase(day, now, slot);
  if (phase === "closed") {
    const status = day?.today?.date === slot.date && day.today.integrated?.regularMarket ? "outside" : "closed";
    return { status, message: status === "closed" ? "토스증권 장 운영 일정상 휴장일입니다." : "정규장 또는 NXT 지원종목 애프터 접속매매 시간이 아닙니다." };
  }

  if (state.universe?.date !== slot.date) {
    const listed = await client.get("stocks/all", { market: "KOSPI", status: "ACTIVE" });
    const allowed = new Set(["STOCK", "FOREIGN_STOCK", "DEPOSITARY_RECEIPT", "REIT", "INFRASTRUCTURE_FUND", "ETF", "FOREIGN_ETF"]);
    const stocks = Array.isArray(listed) && listed.filter(row => allowed.has(row.securityType)
      && /^[A-Z0-9]{6}$/.test(row.symbol) && row.name)
      .map(row => ({ symbol: row.symbol, name: row.name, type: row.securityType.includes("ETF") ? "ETF" : "주식" }));
    if (!stocks?.length) throw new Error("코스피·ETF 종목 목록을 가져오지 못했습니다.");
    state.universe = { date: slot.date, stocks };
  }
  const universe = state.universe.stocks;
  const symbols = [...new Set([...universe.map(stock => stock.symbol), ...state.positions.map(p => p.symbol),
    ...(state.paperOrders ?? []).filter(o => ["PENDING", "PARTIAL_FILLED"].includes(o.status)).map(o => o.symbol), "069500"])];
  const morningCutoff = Date.parse(slot.date + "T09:00:00+09:00");
  const priorNews = slot.hour === 9 ? state.scans.findLast(item => item.news?.until === morningCutoff
    && item.news.sources?.length >= 2)?.news : null;
  const [quotes, rankings, indicators, indexCandles, currency, flows, news] = await Promise.all([
    loadPrices(client, symbols),
    client.get("rankings", { type: "MARKET_TRADING_AMOUNT", marketCountry: "KR", duration: "realtime", count: 100 }, true),
    client.get("market-indicators/prices", { symbols: "KOSPI,KOSDAQ" }, true),
    client.get("market-indicators/KOSPI/candles", { interval: "1d", count: 3 }, true),
    client.get("exchange-rate", { baseCurrency: "USD", quoteCurrency: "KRW" }, true),
    client.get("market-indicators/KOSPI/investor-trading", { interval: "1d", count: 1 }, true),
    slot.hour === 9 && phase === "trade" ? priorNews ?? collectOpeningNews(day, slot) : null,
  ]);
  if (quotes.size === 0) throw new Error("토스증권에서 유효한 현재가를 받지 못했습니다.");
  const activeWindow=krTradeWindow(day.today,now);
  const nxtSession=['NXT_AFTER','NXT_PRE'].includes(activeWindow?.kind);
  if(nxtSession)slot={...slot,sessionKind:activeWindow.kind};
  const regular = day.today.integrated.regularMarket;
  const regularStart = activeWindow?.start??Date.parse(regular.startTime);
  const regularEnd = activeWindow?.end??Date.parse(regular.singlePriceAuctionStartTime ?? regular.endTime);
  const ranked = new Map(nearby(Date.parse(rankings?.rankedAt), Date.now(), 20 * 60_000)
    ? rankings.rankings.map(item => [item.symbol, item]) : []);
  updateLiquidityRankings(state,rankings,{market:'KR',now:Date.now(),start:regularStart});
  const liquid=liquidUniverse(state,universe,Date.now());
  const index = indicators?.find(item => item.symbol === "KOSPI");
  const benchmark = indexCandles?.candles?.find(item => item.timestamp.slice(0, 10) < slot.date);
  const indexChange = activeWindow?.kind!=="NXT_PRE" && index && benchmark ? rate(Number(index.lastPrice), Number(benchmark.closePrice)) : null;
  if(phase==='trade'&&!slot.manual&&!slot.event){
    observeMarket(state,{market:'KR',date:slot.date,kind:activeWindow?.kind??'REGULAR',start:regularStart,now:Date.now(),quotes});
    if(!state.adaptiveStrategy?.overlay)await observeHeldCandles(state,client,{now:Date.now(),start:regularStart,currency:'KRW'});
  }
  activateDailyPolicy(state, "KR", now);
  const context = { ranked, indexChange, news, state, event: slot.event, eventSymbols: state.eventWatch?.pending?.symbols };
  const flow = flows?.records?.[0];
  const net = flow?.foreigner ? Number(flow.foreigner.buyAmount) - Number(flow.foreigner.sellAmount) : null;
  const prior = state.previous?.date === slot.date && Number.isFinite(state.previous.time)
    && now - state.previous.time >= 0 && now - state.previous.time <= 13 * 60_000 ? state.previous.prices : null;
  const current = Date.now();
  const reversal=reversalEnabled(state);
  if(reversal&&!slot.event&&!slot.manual)await refreshReversalDaily(state,client,slot.date,current);
  let eligible = phase === "trade" ? shortlist(liquid, quotes, prior, context, current, regularStart,
    new Set(state.positions.map(p => p.symbol)), state.cash) : [];
  if(reversal){
    const decision=phase==='trade'&&!nxtSession&&!slot.manual&&!slot.event&&reversalDecisionWindow(state,Date.now());
    eligible=decision?liquid.filter(s=>!state.positions.some(p=>p.symbol===s.symbol)&&reversalCanEnter(state,s.symbol,Date.now()))
      .sort((a,b)=>(state.liquidityPolicy?.enabled?(state.liquiditySnapshot?.entries[a.symbol]?.rank??101)-(state.liquiditySnapshot?.entries[b.symbol]?.rank??101):0)||reversalMetrics(state,a.symbol,Date.now()).rsi-reversalMetrics(state,b.symbol,Date.now()).rsi||a.symbol.localeCompare(b.symbol)):[];
    if(decision){
      eligible=await filterReversalAssets(state,client,eligible,slot.date,Date.now());
      state.domesticReversal.lastDecision={date:slot.date,time:Date.now(),signals:eligible.length,ready:Object.keys(state.domesticReversal.assets).filter(s=>reversalMetrics(state,s,Date.now())).length};
    }
  }
  let allowedSymbols=null;
  if(nxtSession){
    const check=[...new Set([...eligible.slice(0,30).map(s=>s.symbol),...state.positions.map(p=>p.symbol),
      ...(state.paperOrders??[]).filter(o=>['PENDING','PARTIAL_FILLED'].includes(o.status)).map(o=>o.symbol)])];
    allowedSymbols=new Set(await nxtEligibleSymbols(state,client,check,Date.now()));
    eligible=eligible.filter(s=>allowedSymbols.has(s.symbol));
  }
  let candidates = [];
  const directionalCandidates=phase==='trade'&&!nxtSession&&!slot.manual&&!slot.event?await collectDirectionalCandidates(state,client,
    {market:'KR',date:slot.date,now:Date.now(),start:regularStart,end:regularEnd,quotes,universe}):null;
  if(bearishMarketActive(state,Date.now(),'KR'))eligible=[];
  for (const stock of eligible.slice(0, 7)) {
    if (client.requests >= 40) break;
    const candidate = reversal?await assessReversal(client,state,stock,quotes,slot):await assess(client, stock, slot, regularStart, context);
    if (candidate) candidates.push(nxtSession?{...candidate,reason:'NXT 지원종목 '+(activeWindow.kind==='NXT_PRE'?'프리':'애프터')+' · 통합 시세 모의 · '+candidate.reason}:candidate);
    if (candidates.length >= 5) break;
  }
  for(const c of Object.values(directionalCandidates??{}))if(c)candidates.push(c);
  if(!slot.manual&&!slot.event&&phase==='trade'&&!nxtSession)candidates.push(...heldStageCandidates(state,quotes,{now:Date.now(),start:regularStart,end:regularEnd,market:'KR'}));
  candidates=await prepareAdaptiveCandidates(state,client,candidates,{now:Date.now(),start:regularStart,currency:'KRW',read:!slot.manual&&!slot.event});
  if(state.adaptiveStrategy?.overlay&&!slot.manual&&!slot.event&&phase==='trade')await observeHeldCandles(state,client,{now:Date.now(),start:regularStart,currency:'KRW'});
  candidates=reviewStageCandidates(state,candidates,{now:Date.now(),market:'KR',quotes,fx:1});
  await refreshLeverageInfo(state,client,candidates,'KR',Date.now());
  candidates.sort((a, b) => b.score - a.score);
  if(!slot.manual&&!slot.event&&phase==='trade'&&!nxtSession)await collectRotation(state,client,{market:'KR',now:Date.now(),start:regularStart,end:regularEnd,quotes,candidates});
  candidates.sort((a,b)=>b.score-a.score);

  const books = new Map();
  if (phase === "trade") {
    const interested = [...new Set([...state.positions.map(p => p.symbol), ...candidates.map(c => c.symbol),
      ...(state.paperOrders ?? []).filter(o => ["PENDING", "PARTIAL_FILLED"].includes(o.status)).map(o => o.symbol)])];
    if (interested.length) {
      const fillQuotes = await loadPrices(client, interested);
      for (const symbol of interested) quotes.delete(symbol);
      for (const [symbol, quote] of fillQuotes) quotes.set(symbol, quote);
      if (state.paperModel?.enabled) for (const symbol of interested) if(!allowedSymbols||allowedSymbols.has(symbol))books.set(symbol, await client.get("orderbook", { symbol }));
    }
  }

  const finish = Date.now();
  if (state.paperModel?.enabled) markPaper(state, "KR", quotes, null, finish);
  const baselineEquity = account(state).total;
  const trades = execute(state, { now: finish, regularStart, regularEnd, quotes, previous: prior, candidates,
    riskSessionStart:activeWindow?.riskStart,riskRegularStart:activeWindow?.anchorStart,allowedSymbols,sessionKind:nxtSession?activeWindow.kind:null,
    review: phase === "review", manual: slot.manual, event: slot.event, books,
    openingExit: (position, price) => eventExitReason(state, position, price, prior?.[position.symbol], finish, "KR") ?? (news ? openingExitReason(news, position, price, ranked.get(position.symbol)?.price?.basePrice) : null) });
  const freshQuotes = [...quotes.entries()].filter(([, q]) => fresh(q, finish, regularStart));
  if (phase === "trade" && !slot.manual) {
    state.previous = { date: slot.date, hour: slot.hour, time: now,
      prices: Object.fromEntries(freshQuotes.map(([symbol, quote]) => [symbol, quote.price])) };
  }
  const totals = account(state);
  state.history.push({ time: finish, total: totals.total });
  state.latest = {
    at: finish, observed: universe.filter(stock => quotes.has(stock.symbol)).length,
    universe: universe.length, etfs: universe.filter(stock => stock.type === "ETF").length,
    fresh: freshQuotes.length, candidates: candidates.length,
    index: safeNumber(index?.lastPrice), indexChange, indexAt: Date.parse(index?.timestamp) || null, indexObservedAt:finish,indexDate:slot.date,indexName:'KOSPI',
    currency: safeNumber(currency?.midRate), currencyAt: Date.parse(currency?.validFrom) || null,
    foreignNet: Number.isFinite(net) ? net : null, flowDate: flow?.date ?? null, missing: [...client.missing],
  };
  if (state.paperModel?.enabled) recordAnalytics(state, "KR", finish, [
    ...(quotes.has("069500") ? [{ symbol: "069500", name: "KODEX 200", price: quotes.get("069500").price, time: quotes.get("069500").time, fx: 1 }] : []),
    ...(index ? [{ symbol: "KOSPI", name: "코스피", price: Number(index.lastPrice), time: Date.parse(index.timestamp), fx: 1 }] : []),
  ], baselineEquity);
  if(!slot.manual&&!slot.event)await backfillBenchmarkStart(state,'KR',client,Date.now());
  recordReviewEvidence(state, "KR", quotes, {rate:1}, finish, candidates);
  observeClosingStudy(state,quotes,finish);
  if(phase==='trade'&&!nxtSession&&!slot.manual&&!slot.event) {
    try { await collectClosingCandidates(state,client,{date:slot.date,start:regularStart,end:regularEnd,
      nextDay:day.nextBusinessDay,quotes,rankings,universe,now:Date.now()}); }
    catch { /* Optional observation must not fail or change the trading result. */ }
  }
  const message = phase === "review" ? "16시 모의 계좌 평가를 기록했습니다."
    : finish >= regularEnd ? "분석 중 연속매매 시간이 끝나 모의 주문을 건너뛰었습니다."
    : trades.length ? trades.length + "건의 모의 거래를 기록했습니다."
    : freshQuotes.length ? "시세를 분석했습니다. 체결 조건을 충족한 거래가 없었습니다."
    : "최신 체결가가 확인되지 않아 주문을 건너뛰었습니다.";
  return { status: phase === "review" ? "review" : "ok", message, trades, totals, news };
}

