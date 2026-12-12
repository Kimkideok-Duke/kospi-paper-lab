import {allocationEnabled} from './regime-allocation.mjs';
import {scanAllocation} from './regime-scan.mjs';
import {updateLiquidityRankings,liquidUniverse} from './liquidity-policy.mjs';
import {heldStageCandidates,reviewStageCandidates} from './staged-entry.mjs';
import {collectRotation} from './rotation.mjs';
import {refreshLeverageInfo} from './leverage-intraday.mjs';
import { backfillBenchmarkStart } from './benchmark-history.mjs';
import { observeMarket, observeCandles, observeHeldCandles, prepareAdaptiveCandidates } from './adaptive-strategy.mjs';
import { fresh, rate, percentage, weight } from "./engine.mjs";
import { executeUs, usAccount, usdQuoteMap, validFx } from "./us-engine.mjs";
import { collectOpeningNews, openingSignal, openingExitReason } from "./us-news.mjs";
import { recordAnalytics } from "./paper-analytics.mjs";
import { strategyPolicy, activateDailyPolicy } from "./strategy-policy.mjs";
import { recordReviewEvidence } from "./daily-review.mjs";
import { candleEvidence } from "./chart-patterns.mjs";
import { eventSignal, eventExitReason } from "./market-events.mjs";
import { markPaper } from "./paper-model.mjs";
import {usTradeWindow,usExtendedEligibleSymbols} from './us-sessions.mjs';
import {reversalEnabled,reversalCanEnter,reversalMetrics,reversalDecisionWindow,refreshReversalDaily} from './domestic-reversal.mjs';
import {collectDirectionalCandidates,bearishMarketActive} from './bearish-inverse.mjs';
import {filterReversalAssets} from './reversal-assets.mjs';

const recent = (time, now, age = 90_000) => Number.isFinite(time) && time <= now + 3000 && now - time <= age;
export async function loadUsPrices(client, symbols) {
  const quotes = new Map();
  for (let i = 0; i < symbols.length; i += 200) {
    const rows = await client.get("prices", { symbols: symbols.slice(i, i + 200).join(",") });
    for (const [symbol, quote] of usdQuoteMap(rows)) quotes.set(symbol, quote);
  }
  return quotes;
}
async function assess(client, stock, slot, context) {
  const [series, book, warnings] = await Promise.all([
    client.get("candles", { symbol: stock.symbol, interval: "1m", count: 61 }, true),
    client.get("orderbook", { symbol: stock.symbol }, true),
    client.get("stocks/" + stock.symbol + "/warnings", {}, true),
  ]);
  const now = Date.now();
  if (!Array.isArray(warnings) || warnings.length || book?.currency !== "USD" || !recent(Date.parse(book.timestamp), now)) return null;
  const asks = book.asks?.filter(item => Number(item.price) > 0 && Number(item.volume) > 0).map(item => Number(item.price)) ?? [];
  const bids = book.bids?.filter(item => Number(item.price) > 0 && Number(item.volume) > 0).map(item => Number(item.price)) ?? [];
  const ask = Math.min(...asks), bid = Math.max(...bids);
  observeCandles(context.state,stock.symbol,series,{now,start:slot.regularStart,currency:'USD'});
  const spread = rate(ask, bid), policy = strategyPolicy(context.state,stock.symbol);
  if(policy.adaptive&&!policy.adaptive.canBuy)return null;
  if (!Number.isFinite(spread) || spread < 0 || spread > policy.maximumSpreadPct || !(bid > 0 && ask >= bid)) return null;
  const candles = (series?.candles ?? []).filter(c => c.currency === "USD" && Date.parse(c.timestamp) >= slot.regularStart
    && recent(Date.parse(c.timestamp), now, 70 * 60_000) && Number(c.closePrice) > 0).sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  if (candles.length < 3 || !recent(Date.parse(candles[0].timestamp), now, 3 * 60_000)) return null;
  const momentum = rate(stock.q.price, Number(candles[Math.min(candles.length - 1, 14)].closePrice));
  const amount = candles.slice(0, 15).reduce((sum, c) => sum + Math.max(0, Number(c.volume) || 0) * Number(c.closePrice), 0);
  if (!Number.isFinite(momentum) || momentum <= (stock.news.caution ? Math.max(0.45, policy.minimumMomentumPct) : policy.minimumMomentumPct) || amount < 20_000_000 / context.fx.rate) return null;
  if (stock.hourly !== null && stock.hourly < 0.2) return null;
  if (context.indexChange !== null && context.indexChange < -1.5 && (stock.hourly ?? momentum) < 0.65) return null;
  return { ...stock, momentum, patternEvidence: candleEvidence(series, now),
    score: stock.score + weight(momentum, 0, 3) - spread,
    reason: [stock.hourly !== null ? "직전 분석 " + percentage(stock.hourly) : null, "최근 분봉 " + percentage(momentum),
      "호가 간격 " + spread.toFixed(2) + "%", stock.news.reason, "거래 시점 환율로 원화 정산"].filter(Boolean).join(" · "),
    validPrice: price => Math.abs(rate(price, stock.q.price)) <= 0.8 };
}
async function assessReversal(client,state,stock,slot){
  const m=reversalMetrics(state,stock.symbol,Date.now());if(!m)return null;
  const [book,warnings]=await Promise.all([client.get('orderbook',{symbol:stock.symbol},true),client.get('stocks/'+stock.symbol+'/warnings',{},true)]);
  const stamp=Date.parse(book?.timestamp),ask=Math.min(...(book?.asks??[]).filter(r=>Number(r.volume)>0).map(r=>Number(r.price))),bid=Math.max(...(book?.bids??[]).filter(r=>Number(r.volume)>0).map(r=>Number(r.price)));
  if(!Array.isArray(warnings)||warnings.length||book?.currency!=='USD'||!recent(stamp,Date.now(),30000)||stamp<slot.regularStart||!(ask>=bid&&bid>0)||!Number.isFinite(ask)||(ask/bid-1)*100>.2)return null;
  return {...stock,score:100-m.rsi,reversal:{atr:m.atr,signalDate:m.lastDate,rsi:m.rsi,average:m.average},
    reason:'미국 반등 · 전일 RSI5 '+m.rsi.toFixed(2)+'≤25 · 전일 종가<5일선 · USD ATR5×1 손절 · 정규장 일봉',
    validPrice:price=>price>0&&Math.abs(rate(price,stock.q.price))<=.8};
}
export async function scanUs(state, slot, client, calendar) {
  if(allocationEnabled(state,'US'))return scanAllocation(state,slot,client,Date.now());
  const extended=['US_AFTER','US_PRE'].includes(slot.sessionKind);
  if(extended&&!slot.review&&usTradeWindow(calendar?.today,Date.now())?.kind!==slot.sessionKind)return {status:'outside',message:'확인된 미국 프리·애프터마켓 시간이 아닙니다.',trades:[]};
  if (Date.now() < slot.regularStart || (!slot.review && Date.now() >= slot.regularEnd)) {
    return { status: "outside", message: "미국 정규장 연속매매 시간이 아닙니다.", trades: [] };
  }
  if (state.universe?.date !== slot.date) {
    const listings = [];
    for (const market of ["NASDAQ", "NYSE", "AMEX"]) listings.push(...await client.get("stocks/all", { market, status: "ACTIVE" }));
    const allowed = new Set(["STOCK", "FOREIGN_STOCK", "DEPOSITARY_RECEIPT", "REIT", "ETF", "FOREIGN_ETF"]);
    const rows = listings.filter(row => /^[A-Za-z0-9.-]{1,20}$/.test(row.symbol) && row.name && allowed.has(row.securityType)
      && (row.securityType.includes("ETF") || row.isCommonShare !== false));
    const stocks = [...new Map(rows.map(row => [row.symbol, { symbol: row.symbol, name: row.name, marketCountry: "US",
      type: row.securityType.includes("ETF") ? "ETF" : "주식" }])).values()];
    if (!stocks.length) throw new Error("미국 주식·ETF 종목 목록을 가져오지 못했습니다.");
    state.universe = { date: slot.date, stocks };
  }
  const rankings = await client.get("rankings", { type: "MARKET_TRADING_AMOUNT", marketCountry: "US", duration: "realtime", count: 100 }, true);
  const freshRankings = recent(Date.parse(rankings?.rankedAt), Date.now(), 20 * 60_000);
  const ranked = new Map(freshRankings ? (rankings.rankings ?? []).filter(row => row.currency === "USD").map(row => [row.symbol, row]) : []);
  const universe = state.universe.stocks;
  updateLiquidityRankings(state,rankings,{market:'US',now:Date.now(),start:slot.regularStart});
  const liquid = state.liquidityPolicy?.enabled?liquidUniverse(state,universe,Date.now()):universe.filter(stock => ranked.has(stock.symbol));
  const symbols = [...new Set([...liquid.map(stock => stock.symbol), ...state.positions.map(p => p.symbol),
    ...(state.paperOrders ?? []).filter(o => ["PENDING", "PARTIAL_FILLED"].includes(o.status)).map(o => o.symbol), "SPY", "QQQ", "SH"])];
  const [quotes, currency, news] = await Promise.all([
    loadUsPrices(client, symbols),
    client.get("exchange-rate", { baseCurrency: "USD", quoteCurrency: "KRW" }),
    slot.opening && !slot.review && !extended ? state.scans.findLast(log => log.news?.until === slot.regularStart)?.news
      ?? collectOpeningNews(calendar, slot, { until: slot.regularStart, previousClose: Date.parse(calendar.previousBusinessDay?.regularMarket?.endTime) }) : null,
  ]);
  const fx = validFx(currency, Date.now());
  const allowedSymbols=extended&&!slot.review?new Set(await usExtendedEligibleSymbols(state,client,symbols,Date.now())):null;
  const spy = quotes.get("SPY"), spyBase = Number(ranked.get("SPY")?.price?.basePrice);
  const indexChange = fresh(spy, Date.now(), slot.regularStart) && spyBase > 0 ? rate(spy.price, spyBase) : null;
  const previous = state.previous?.date === slot.date && (state.previous.index === slot.index - 1 || (slot.manual && state.previous.index === slot.index)) ? state.previous.prices : null;
  if(!slot.review&&!slot.manual&&!slot.event){
    observeMarket(state,{market:'US',date:slot.date,kind:slot.sessionKind??'REGULAR',start:slot.regularStart,now:Date.now(),quotes});
    if(!state.adaptiveStrategy?.overlay)await observeHeldCandles(state,client,{now:Date.now(),start:slot.regularStart,currency:'USD'});
  }
  activateDailyPolicy(state, "US", Date.now());
  const context = { fx, indexChange, state };
  let candidates = [];
  const budget = state.cash+(state.rotationPolicy?.enabled?Math.max(0,...state.positions.map(p=>p.valueKrw??0)):0);
  let shortlisted = liquid.flatMap(stock => {
    if(allowedSymbols&&!allowedSymbols.has(stock.symbol))return [];
    const q = quotes.get(stock.symbol);
    if (state.positions.some(p => p.symbol === stock.symbol) || !fresh(q, Date.now(), slot.regularStart)
      || q.price * fx.rate > budget || q.price * fx.rate < 1000) return [];
    const hourly = rate(q.price, previous?.[stock.symbol]);
    const change = rate(q.price, Number(ranked.get(stock.symbol)?.price?.basePrice));
    const opening = openingSignal(news, stock), live = eventSignal(state, stock, Date.now());
    if (live.blocked || (slot.event && (!live.relevant || (state.eventWatch?.pending?.symbols?.length && !state.eventWatch.pending.symbols.includes(stock.symbol))))) return [];
    const signal = { ...opening, score: opening.score + live.score, caution: opening.caution || live.caution, relevant: opening.relevant || live.relevant, reason: [opening.reason, live.reason].filter(Boolean).join(" · ") };
    if (hourly !== null && hourly < -0.15) return [];
    if (hourly === null && (change === null ? !signal.relevant : change < 0.25 || change > 12)) return [];
    return [{ ...stock, q, hourly, news: signal, score: 2 * weight(hourly ?? 0, -3, 3)
      + 0.5 * weight(change ?? 0, -5, 5) + 0.25 * Math.log10(1 + Number(ranked.get(stock.symbol)?.tradingAmount ?? 0) * fx.rate / 1e8) + signal.score }];
  }).sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));
  const reversal=reversalEnabled(state,'US');
  if(reversal){
    const a=state.usReversal;a.candidateSymbols=liquid.map(s=>s.symbol);a.candidateRankedAt=freshRankings?rankings.rankedAt:null;
    if(!slot.event&&!slot.manual)await refreshReversalDaily(state,client,slot.date,Date.now());
    const decision=!slot.review&&!extended&&!slot.manual&&!slot.event&&reversalDecisionWindow(state,Date.now());
    shortlisted=decision?liquid.flatMap(stock=>{
      const q=quotes.get(stock.symbol);
      return !state.positions.some(p=>p.symbol===stock.symbol)&&fresh(q,Date.now(),slot.regularStart)&&q.price*fx.rate<=budget&&reversalCanEnter(state,stock.symbol,Date.now())?[{...stock,q}]:[];
    }).sort((a,b)=>(state.liquidityPolicy?.enabled?(state.liquiditySnapshot?.entries[a.symbol]?.rank??101)-(state.liquiditySnapshot?.entries[b.symbol]?.rank??101):0)||reversalMetrics(state,a.symbol,Date.now()).rsi-reversalMetrics(state,b.symbol,Date.now()).rsi||a.symbol.localeCompare(b.symbol)):[];
    if(decision){
      shortlisted=await filterReversalAssets(state,client,shortlisted,slot.date,Date.now());
      a.lastDecision={date:slot.date,time:Date.now(),signals:shortlisted.length,rankedAt:a.candidateRankedAt};
    }
  }
  const directionalCandidates=!slot.review&&!extended&&!slot.manual&&!slot.event?await collectDirectionalCandidates(state,client,
    {market:'US',date:slot.date,now:Date.now(),start:slot.regularStart,end:slot.regularEnd,quotes,universe}):null;
  if(bearishMarketActive(state,Date.now(),'US'))shortlisted=[];
  if (!slot.review) for (const stock of shortlisted.slice(0, 7)) {
    if(client.requests>=40)break;
    const candidate = reversal?await assessReversal(client,state,stock,slot):await assess(client, stock, slot, context);
    if (candidate) candidates.push(candidate);
    if (candidates.length >= 5) break;
  }
  for(const c of Object.values(directionalCandidates??{}))if(c)candidates.push(c);
  if(!slot.manual&&!slot.event&&!slot.review&&!extended)candidates.push(...heldStageCandidates(state,quotes,{now:Date.now(),start:slot.regularStart,end:slot.regularEnd,market:'US'}));
  candidates=await prepareAdaptiveCandidates(state,client,candidates,{now:Date.now(),start:slot.regularStart,currency:'USD',read:!slot.manual&&!slot.event});
  if(state.adaptiveStrategy?.overlay&&!slot.manual&&!slot.event&&!slot.review)await observeHeldCandles(state,client,{now:Date.now(),start:slot.regularStart,currency:'USD'});
  candidates=reviewStageCandidates(state,candidates,{now:Date.now(),market:'US',quotes,fx:fx.rate});
  await refreshLeverageInfo(state,client,candidates,'US',Date.now());
  candidates.sort((a, b) => b.score - a.score);
  if(!slot.manual&&!slot.event&&!slot.review&&!extended)await collectRotation(state,client,{market:'US',now:Date.now(),start:slot.regularStart,end:slot.regularEnd,quotes,candidates});
  candidates.sort((a,b)=>b.score-a.score);
  const interested = [...new Set([...state.positions.map(p => p.symbol), ...candidates.map(c => c.symbol),
    ...(state.paperOrders ?? []).filter(o => ["PENDING", "PARTIAL_FILLED"].includes(o.status)).map(o => o.symbol)])];
  const books = new Map();
  let fillFx = fx;
  if (interested.length) {
    const [latestQuotes, latestFx] = await Promise.all([loadUsPrices(client, interested), client.get("exchange-rate", { baseCurrency: "USD", quoteCurrency: "KRW" })]);
    for (const symbol of interested) quotes.delete(symbol);
    for (const [symbol, q] of latestQuotes) quotes.set(symbol, q);
    fillFx = validFx(latestFx, Date.now());
    if (state.paperModel?.enabled && !slot.review) for (const symbol of interested) if(!allowedSymbols||allowedSymbols.has(symbol))books.set(symbol, await client.get("orderbook", { symbol }));
  }
  const finish = Date.now();
  if (state.paperModel?.enabled) markPaper(state, "US", quotes, fillFx, finish);
  const baselineEquity = usAccount(state).total;
  const trades = executeUs(state, { now: finish, slot, quotes, fx: fillFx, candidates, previous, books, event: slot.event,allowedSymbols,
    openingExit: (position, price) => eventExitReason(state, position, price, previous?.[position.symbol], finish, "US") ?? (news ? openingExitReason(news, position, price, Number(ranked.get(position.symbol)?.price?.basePrice)) : null) });
  if (!slot.manual && !slot.review && finish < slot.regularEnd) state.previous = { date: slot.date, index: slot.index,
    prices: Object.fromEntries([...quotes].filter(([, q]) => fresh(q, finish, slot.regularStart)).map(([symbol, q]) => [symbol, q.price])) };
  const totals = usAccount(state);
  state.history.push({ time: finish, total: totals.total, fxRate: fillFx.rate });
  state.latest = { at: finish, observed: liquid.filter(stock => quotes.has(stock.symbol)).length, universe: universe.length,
    etfs: universe.filter(stock => stock.type === "ETF").length, fresh: [...quotes.values()].filter(q => fresh(q, finish, slot.regularStart)).length,
    candidates: candidates.length, index: spy?.price ?? null, indexAt:spy?.time??null,indexObservedAt:finish,indexDate:slot.date,indexName:'SPY(S&P500 ETF)',indexChange, currency: fillFx.rate, currencyAt: fillFx.from, missing: [...client.missing],
    selection: "NASDAQ·NYSE·AMEX의 거래대금 상위 100종목 중 주식·ETF",sessionKind:slot.sessionKind??'REGULAR' };
  if (state.paperModel?.enabled) recordAnalytics(state, "US", finish, ["SPY", "QQQ"].flatMap(symbol => quotes.has(symbol)
    ? [{ symbol, name: symbol === "SPY" ? "SPY · S&P 500" : "QQQ · NASDAQ 100", price: quotes.get(symbol).price, time: quotes.get(symbol).time, fx: fillFx.rate }] : []), baselineEquity);
  if(!slot.manual&&!slot.event)await backfillBenchmarkStart(state,'US',client,Date.now());
  recordReviewEvidence(state, "US", quotes, fillFx, finish, candidates);
  return { status: slot.review ? "review" : "ok", trades, totals, news,
    message: slot.review ? "미국장 마감 모의 계좌 평가를 기록했습니다."
      : finish >= slot.regularEnd ? "분석 중 미국장이 종료되어 모의 체결을 건너뛰었습니다."
      : trades.length ? trades.length + "건의 미국장 모의 거래를 기록했습니다."
      : !ranked.size ? "최신 미국장 거래대금 순위가 없어 신규 매수를 건너뛰었습니다."
      : "미국장 시세를 분석했습니다. 체결 조건을 충족한 거래가 없었습니다." };
}
