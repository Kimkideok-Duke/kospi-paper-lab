import {conversionBps,walletCosts,settleWallet} from './scalp-wallet.mjs';
import {tradeQuoteFresh} from './quote-valuation.mjs';
import {liquidityDecision} from './liquidity-policy.mjs';
import {allocationEnabled,planAllocationOrders,allocationFillCapacity,allocationWithholding,ALLOCATION_VERSION,allocationRegular} from './regime-allocation.mjs';
import {scalpStockWait} from './scalp-entry.mjs';
import {allowsCarry,isTactical,planTacticalOrders,tacticalOrderAllowed,tacticalCash,recordTacticalEntryPrice,tacticalExecutionPlan} from './tactical-intraday.mjs';
import {stageBuyAllowed,recordStageFill,STAGED_ENTRY_VERSION} from './staged-entry.mjs';
import {rotationExitReason,rotationBuyAllowed} from './rotation.mjs';
import {LEVERAGE_POLICY,leverageDecision,leverageBuyAllowed,leverageExitReason,intradayExitReason,INTRADAY_POLICY} from './leverage-intraday.mjs';
import { adaptivePlan, adaptiveBuyPlan, manageAdaptivePosition } from './adaptive-strategy.mjs';
import { applyReversalAssetPolicy, reversalAssetDecision } from './reversal-assets.mjs';
import { inverseCanEnter, bearishMarketActive, attachInversePosition, manageInversePosition, INVERSE_VERSION, BULLISH_VERSION, bullishCanEnter, attachBullishPosition, manageBullishPosition } from './bearish-inverse.mjs';
import { reversalEnabled, reversalCanEnter, reversalMetrics, manageReversalPosition, attachReversalPosition } from './domestic-reversal.mjs';
import { activateDailyPolicy } from "./strategy-policy.mjs";
export const STOP_LOSS_PCT = 7;
export const MODEL_VERSION = "paper-v12-nxt-after";
export const MAX_POSITIONS = 20;
export const DAILY_LOSS_POLICY = 'daily-loss-stop-removed-v1';
export const TAKE_PROFIT_INTEGRITY='take-profit-limit-integrity-v1';
export const defaults = market => ({ commissionBps: market === "US" ? 10 : 1.5, taxBps: market === "US" ? 0 : 20,
  fxSpreadBps: market === "US" ? 10 : 0, participationPct: 10, limitBps: 20, ttlSeconds: 300 });
export const activeOrder = order => ["PENDING", "PARTIAL_FILLED"].includes(order.status);
export function paperTotal(state, market) {
  const value = state.positions.reduce((sum, p) => sum + (market === "US" ? p.valueKrw : Math.floor(p.price * p.quantity)), 0);
  return state.cash + value;
}
export function upgradePaper(state, market, now) {
  const hadModel = Boolean(state.paperModel);
  state.paperOrders ??= []; state.alerts ??= []; state.versions ??= []; state.daily ??= [];
  state.costs ??= { commission: 0, transactionTax: 0, fxSpread: 0, slippage: 0 };
  state.liquidityUsage ??= {};
  state.operations ??= {};
  if (!state.paperModel || state.paperModel.code !== MODEL_VERSION) {
    const config = state.paperModel?.config ?? defaults(market);
    for (const order of state.paperOrders.filter(o => activeOrder(o) && o.side === "BUY")) { order.status = "CANCELED"; order.note = "전략 버전 변경: 다음 분석에서 새 규칙으로 평가"; }
    state.capitalRisk = { enabled:true, sizingLimits:false, maxPositions:MAX_POSITIONS, dailyPausePct:null, dailyLossStopEnabled:false };
    state.paperModel = { enabled: true, code: MODEL_VERSION, version: MODEL_VERSION + ":" + (state.versions.length + 1), config, appliedAt: now };
    state.versions.push({ id: state.paperModel.version, time: now, baseline: paperTotal(state, market),
      tradeCount: state.trades.length, config: { ...config }, rules: "5분 분석 · 5초 보유 감시 · 호가 잔량 10% · 최대20종목 · 매수 금액 상한 해제(수수료·예약금 제외 가용 현금) · 일손실 매수중지 없음 · 국내 NXT 지원종목 애프터마켓(통합 시세 모의) · 장중 뉴스 2분/공시 1분 · 급등 추격 제한 · 손절 후 30분 대기 · 보호 매도 잔량 재평가 · −7%/+5%" });
  }
  if(state.dailyLossPolicy?.version!==DAILY_LOSS_POLICY){
    const previous={dailyPausePct:state.capitalRisk?.dailyPausePct??null,paused:state.riskSession?.paused??false};
    state.capitalRisk={...state.capitalRisk,dailyPausePct:null,dailyLossStopEnabled:false};
    if(state.riskSession)state.riskSession.paused=false;
    state.dailyLossPolicy={version:DAILY_LOSS_POLICY,removedAt:now,previous};
    if(hadModel){
      state.paperModel.version=state.paperModel.code+':'+(state.versions.length+1)+':'+DAILY_LOSS_POLICY;
      state.versions.push({id:state.paperModel.version,time:now,baseline:paperTotal(state,market),tradeCount:state.trades.length,
        config:{...state.paperModel.config},rules:'사용자 요청: 당일 평가손실 기반 신규매수 중단 제거 · 기존 중단 해제 · 종목별 매도/신호/시세/호가/현금 기준 유지'});
    }
  }
  activateDailyPolicy(state, market, now);
  applyReversalAssetPolicy(state,market,now,hadModel);
  if(!state.inversePolicy){
    state.inversePolicy={version:INVERSE_VERSION,appliedAt:now};
    if(hadModel){
      state.paperModel.version=state.paperModel.code+':'+(state.versions.length+1)+':'+INVERSE_VERSION;
      state.versions.push({id:state.paperModel.version,time:now,baseline:paperTotal(state,market),tradeCount:state.trades.length,
        rules:'사용자 요청: 하락장 1배 인버스 ETF 모의매수 · 시장 하락 2회 확인 · ATR5 손절/회복·마감 전 청산 · 정규장/기존 현금·호가·20종목 제한 유지'});
    }
  }
  if(!state.leveragePolicy){
    state.leveragePolicy={version:LEVERAGE_POLICY,appliedAt:now};
    if(hadModel){state.paperModel.version=state.paperModel.code+':'+(state.versions.length+1)+':'+LEVERAGE_POLICY;
      state.versions.push({id:state.paperModel.version,time:now,baseline:paperTotal(state,market),tradeCount:state.trades.length,rules:'사용자 요청: 레버리지·레버리지 인버스 ETF 전 전략 당일매매 · 정규장 종료5분 전 청산/매수차단 · 기존 보유 포함 · 과거 원장 보존'});}
  }
  if(!state.bullishPolicy){
    state.bullishPolicy={version:BULLISH_VERSION,appliedAt:now};
    if(hadModel){state.paperModel.version=state.paperModel.code+':'+(state.versions.length+1)+':'+BULLISH_VERSION;
      state.versions.push({id:state.paperModel.version,time:now,baseline:paperTotal(state,market),tradeCount:state.trades.length,rules:'사용자 요청: 일반 1배 지수추종 상승 방향성 모의전략 · 상승 2회 확인 · ATR5 손절/추세 이탈·마감 전 청산 · 기존 보유 목적 보존'});}
  }
  if(!state.reversalEntryPolicy){
    state.reversalEntryPolicy={version:'continuous-regular-v1',appliedAt:now};
    if(hadModel){
      state.paperModel.version=state.paperModel.code+':'+(state.versions.length+1)+':continuous-regular-v1';
      state.versions.push({id:state.paperModel.version,time:now,baseline:paperTotal(state,market),tradeCount:state.trades.length,
        rules:'사용자 요청: 반등 신규 진입 하루1회 제한 제거 · 정규장 정기5분 분석마다 재평가 · 기존 보유/대기 주문/비용/매도 기준 유지'});
    }
  }
  if(state.takeProfitIntegrity?.version!==TAKE_PROFIT_INTEGRITY){
    const repaired=[];
    for(const o of state.paperOrders.filter(o=>activeOrder(o)&&o.side==='SELL'&&o.executionStyle==='RESTING_TAKE_PROFIT')){
      if(Number.isFinite(o.initialLimitPrice)&&o.initialLimitPrice>o.limitPrice){
        repaired.push({orderId:o.id,previousLimitPrice:o.limitPrice,restoredLimitPrice:o.initialLimitPrice,filledQuantity:o.filledQuantity});
        o.repairPreviousLimitPrice=o.limitPrice;o.limitPrice=o.initialLimitPrice;o.limitRepairedAt=now;o.note='익절 지정가 오류 수정: 잔량 목표가 복구';
      }
    }
    state.takeProfitIntegrity={version:TAKE_PROFIT_INTEGRITY,appliedAt:now,repaired};
    if(hadModel){state.paperModel.version=state.paperModel.code+':'+(state.versions.length+1)+':'+TAKE_PROFIT_INTEGRITY;
      state.versions.push({id:state.paperModel.version,time:now,tradeCount:state.trades.length,baseline:paperTotal(state,market),rules:'오류 수정: 익절 지정가는 보호 매도 재호가/100% 잔량 사용에서 제외 · 잘못 낮아진 활성 익절 잔량 목표가만 복구 · 과거 체결/원장 보존'});}
  }
  if(market==='KR')state.nxtPolicy??={enabled:true,appliedAt:now,source:'KRX_NXT_CONSOLIDATED',eligibilityTtlMs:60000};
  if(market==='US')state.usAfterPolicy??={enabled:true,appliedAt:now,eligibilityTtlMs:60000,calendarSource:'TOSS_US_AFTER'};
  state.preMarketPolicy??={enabled:true,appliedAt:now};
  if (state.monitorPolicy?.intervalMs !== 5000) {
    state.monitorPolicy = { intervalMs: 5000, appliedAt: now };
    if (hadModel) state.versions.push({ id: 'monitor-5s:' + (state.versions.length + 1), time: now, baseline: paperTotal(state, market),
      tradeCount: state.trades.length, config: { ...state.paperModel.config }, rules: '보유·기존 미체결 주문 감시 5초 · 신규 분석 10분 유지 · 오류 시 10~60초 대기 · 기존 주문·체결·설정 보존' });
  }
  return state;
}
export function setPaperConfig(state, market, now, changes) {
  const ranges = { commissionBps: [0, 100], taxBps: [0, 100], fxSpreadBps: [0, 200], participationPct: [1, 100], limitBps: [1, 100], ttlSeconds: [60, 900] };
  if (!changes || Object.keys(changes).length !== Object.keys(ranges).length) throw new Error("모의 체결 설정을 모두 입력해 주세요.");
  for (const [key, value] of Object.entries(changes)) if (!ranges[key] || typeof value !== "number" || !Number.isFinite(value)
    || value < ranges[key][0] || value > ranges[key][1]) throw new Error("모의 체결 설정 범위를 확인해 주세요.");
  upgradePaper(state, market, now);
  for (const order of state.paperOrders.filter(activeOrder)) { order.status = "CANCELED"; order.note = "체결 설정 변경"; }
  state.paperModel.config = { ...changes };
  state.paperModel.version = MODEL_VERSION + ":" + (state.versions.length + 1);
  state.versions.push({ id: state.paperModel.version, time: now, baseline: paperTotal(state, market), tradeCount: state.trades.length,
    config: { ...changes }, rules: "체결 비용·잔량 설정 변경, 이후 주문부터 적용" });
}
export function alertPaper(state, key, message, now, severity = "warning") {
  state.alerts ??= [];
  if (state.alerts.some(item => item.key === key && now - item.time < 3600_000)) return;
  state.alerts.push({ id: key + ":" + now, key, message, time: now, severity });
  state.alerts = state.alerts.slice(-100);
}
function money(native, quantity, fx, up = false) {
  const scaled = n => BigInt(Number(n).toFixed(8).replace(".", ""));
  const value = scaled(native) * BigInt(quantity) * scaled(fx), divisor = 10_000_000_000_000_000n;
  const result = Number((value + (up ? divisor - 1n : 0n)) / divisor);
  if (!Number.isSafeInteger(result) || result < 0) throw new Error("모의 체결 금액을 확인해야 합니다.");
  return result;
}
export function markPaper(state, market, quotes, fx, now) {
  for (const p of state.positions) {
    const q = quotes.get(p.symbol);
    if (tradeQuoteFresh(q,now) && q.time >= (p.quoteTime??0)) { if (market === "US") p.priceUsd = q.price; else p.price = q.price; p.quoteTime = q.time; }
    if (market === "US" && fx) { p.price = p.priceUsd * fx.rate; p.fxRate = fx.rate; p.valueKrw = money(p.priceUsd, p.quantity, fx.rate); }
  }
}
function amounts(price, quantity, side, type, market, fx, config) {
  const gross = money(price, quantity, fx, side === "BUY");
  const commission = Math.ceil(gross * config.commissionBps / 10000);
  const transactionTax = side === "SELL" && market !== "US" && type !== "ETF" ? Math.floor(gross * config.taxBps / 10000) : 0;
  const fxSpread = market === "US" ? Math.ceil(gross * config.fxSpreadBps / 10000) : 0;
  return { gross, commission, transactionTax, fxSpread, settlement: side === "BUY" ? gross + commission + fxSpread : gross - commission - transactionTax - fxSpread };
}
// Independent three-share paper probes. Never reserve cash or consume book liquidity.
function observeExecution(row, book, now, currency) {
  const stamp = Date.parse(book?.timestamp);
  const age = now - row.time;
  if (age < 0 || age > 600000 || book?.currency !== currency || !Number.isFinite(stamp)
      || stamp < row.time - 30000 || now - stamp > 30000 || stamp > now + 3000
      || stamp <= (row.lastBook ?? -Infinity)) return;
  const asks = (book.asks ?? []).filter(l => Number(l.price)>0 && Number(l.volume)>0)
    .sort((a,b)=>Number(a.price)-Number(b.price)).slice(0,5);
  const bid = Math.max(...(book.bids ?? []).filter(l=>Number(l.volume)>0).map(l=>Number(l.price)));
  if (!(bid > 0 && asks.length && Number(asks[0].price) >= bid)) return;
  row.lastBook = stamp;
  row.bookCount = (row.bookCount ?? 0) + 1;
  for (const [style, probe] of Object.entries(row.probes)) {
    const due = style === 'split' ? Math.min(3,1+Math.floor(age/180000)) : 3;
    const limit = row.price * (1 + (style === 'resting' ? -1 : 1) * row.limitBps/10000);
    for (const level of asks) {
      if (Number(level.price) > limit) break;
      const quantity = Math.min(due-probe.quantity,Math.floor(Number(level.volume)*row.participationPct/100));
      probe.quantity += quantity;
      probe.amount += quantity * Number(level.price);
    }
  }
}

export function executePaper(state, { market, now, regularStart, regularEnd, quotes, books = new Map(), candidates = [], previous,
  review = false, manual = false, monitor = false, minuteEntry = null, event = false, fx = null, reasonFor, openingExit,
  riskSessionStart=regularStart,riskRegularStart=null,allowedSymbols=null,sessionKind=null }) {
  const config = state.paperModel.config;
  const reversal=reversalEnabled(state,market);
  const allocation=allocationEnabled(state,market);
  const adaptiveState=state.adaptiveStrategy;
  if(adaptiveState?.enabled&&adaptiveState.start!==regularStart){adaptiveState.start=regularStart;adaptiveState.session=null;adaptiveState.samples=[];adaptiveState.assets={};adaptiveState.regime="WARMUP";adaptiveState.at=now;}
  if (market === "KR") fx ??= { rate: 1, from: now, until: now + 60000 };
  if (!fx || !Number.isFinite(fx.rate) || !(fx.rate > 0) || !Number.isFinite(fx.from) || !Number.isFinite(fx.until)
    || fx.until <= now || fx.from > now + 3000 || fx.until <= fx.from) throw new Error("체결에 유효한 환율이 필요합니다.");
  if (market === "US") state.fx = fx;
  markPaper(state, market, quotes, fx, now);
  const fresh = q => tradeQuoteFresh(q,now,regularStart);
  for (const order of state.paperOrders.filter(activeOrder)) if (now >= order.expiresAt || now >= regularEnd) {
    order.status = "EXPIRED"; order.note = order.filledQuantity ? "잔량 유효시간 종료" : "미체결 유효시간 종료";
  }
  if (review || now < regularStart || now >= regularEnd) return [];
  const allocationSession=allocation&&(()=>{const r=allocationRegular(state);return now>=Date.parse(r?.startTime)&&now<Date.parse(r?.singlePriceAuctionStartTime??r?.endTime)&&(!sessionKind||sessionKind==='REGULAR');})();
  if(allocation&&!allocationSession&&!state.positions.some(isTactical)&&!state.paperOrders.some(o=>activeOrder(o)&&isTactical(o)&&o.side==='SELL'))return [];
  const risk = state.capitalRisk;
  const equity = paperTotal(state, market);
  const tradable=symbol=>!allowedSymbols||allowedSymbols.has(symbol);
  const valuationsFresh = state.positions.every(p => !tradable(p.symbol)||fresh(quotes.get(p.symbol)));
  if(risk?.enabled&&state.riskSession?.start===riskRegularStart&&riskSessionStart<riskRegularStart)state.riskSession.start=riskSessionStart;
  if (risk?.enabled && valuationsFresh && state.riskSession?.start !== riskSessionStart) {
    state.riskSession = { start:riskSessionStart, baseline:equity, initializedAt:now, paused:false };
  }
  const session = state.riskSession;
  if (risk?.enabled && valuationsFresh && session?.start === riskSessionStart && session.baseline > 0) {
    session.lossPct = Math.max(0,(1-equity/session.baseline)*100);
  }
  if(session)session.paused=false;
  const riskPause = risk?.enabled && !(equity > 0);
  const source = event ? "event" : monitor ? "monitor" : manual ? "manual" : "batch", trades = [], sold = new Set();
  const pending = (symbol, side) => state.paperOrders.some(o => activeOrder(o) && o.symbol === symbol && o.side === side);
  function newOrder(stock, side, quantity, quote, reason, plan = {}) {
    if(state.adaptiveStrategy?.enabled){const plan=adaptiveBuyPlan(state,stock,now);reason+=' · 종목별 '+plan.mode+' / 시장 '+plan.marketRegime+(plan.volatility!==undefined?' / 5분 변동폭 '+plan.volatility?.toFixed(2)+'%':'');}
    if(side==='BUY'&&stock.liquidity?.version)reason+=' · 유동성 확인 '+(stock.liquidity.rank?'거래대금 '+stock.liquidity.rank+'위':'지수·인버스 전용')+' / 최근5·15분 '+Math.round(stock.liquidity.turnover5).toLocaleString('ko-KR')+' / '+Math.round(stock.liquidity.turnover15).toLocaleString('ko-KR')+' '+stock.liquidity.currency;
    state.nextPaperOrder = (state.nextPaperOrder ?? 0) + 1;
    state.paperOrders.push({ id: "sim:" + market + ":" + state.nextPaperOrder, symbol: stock.symbol, name: stock.name, type: stock.type,
      side, quantity, filledQuantity: 0, status: "PENDING", reference: quote.price,
      limitPrice: plan.limitPrice ?? quote.price * (1 + (side === "BUY" ? 1 : -1) * config.limitBps / 10000),
      executionStyle: plan.style ?? "MARKETABLE_LIMIT",
      createdAt: now, expiresAt: Math.min(now + (plan.ttlSeconds ?? config.ttlSeconds) * 1000, regularEnd), reason, source: reason.startsWith("장중 ") ? "event" : source,
      strategyVersion: state.paperModel.version, config: { ...config }, note: "최신 호가와 잔량 확인 중" });
    if(sessionKind)state.paperOrders.at(-1).sessionKind=sessionKind;
    if(stock.liquidity?.version)state.paperOrders.at(-1).liquidity=structuredClone(stock.liquidity);
    if(stock.stagedEntry)state.paperOrders.at(-1).stagedEntry=structuredClone(stock.stagedEntry);
    if(stock.isAddition)state.paperOrders.at(-1).isAddition=true;
    if(stock.rotation)state.paperOrders.at(-1).rotation=structuredClone(stock.rotation);
    else if(side==='SELL'&&state.rotation?.intent?.from===stock.symbol)state.paperOrders.at(-1).rotation=structuredClone(state.rotation.intent);
    if(stock.intraday)state.paperOrders.at(-1).intraday=structuredClone(stock.intraday);
    if(stock.intradayLeverage)state.paperOrders.at(-1).intradayLeverage=structuredClone(stock.intradayLeverage);
    else if(leverageDecision(state,stock,market,now).leveraged)state.paperOrders.at(-1).intradayLeverage={version:LEVERAGE_POLICY,adoptedAt:now,decision:leverageDecision(state,stock,market,now)};
    if(stock.directional)state.paperOrders.at(-1).directional=structuredClone(stock.directional);
    if(stock.inverse)state.paperOrders.at(-1).inverse=structuredClone(stock.inverse);
    if(stock.assetEligibility)state.paperOrders.at(-1).assetEligibility=structuredClone(stock.assetEligibility);
    if(reversal&&!stock.directional&&!stock.inverse)state.paperOrders.at(-1).reversal=structuredClone(stock.reversal??{atr:reversalMetrics(state,stock.symbol,now)?.atr});
    if(state.adaptiveStrategy?.enabled)state.paperOrders.at(-1).adaptive=structuredClone(stock.adaptive?{version:stock.adaptive.version,appliedAt:stock.adaptive.appliedAt,originalEntry:stock.adaptive.originalEntry,stopPrice:stock.adaptive.stopPrice,targetPrice:stock.adaptive.targetPrice,trailingStop:stock.adaptive.trailingStop??null,plan:stock.adaptive.plan??null}:adaptivePlan(state,stock.symbol,now));
  }
  // Measure both entry paths with already received quotes; never request new prices.
  const observations = state.entryObservations ??= [];
  for (const row of observations) {
    const age = now - row.time;
    const quote = quotes.get(row.symbol);
    if (row.session === regularStart && row.afterPrice == null && age >= 600000 && age <= 720000
        && fresh(quote) && Number.isFinite(quote.price) && quote.price > 0 && quote.time >= row.time + 600000) {
      row.afterPrice = quote.price;
      row.afterTime = quote.time;
    }
  }
  if(allocationSession)planAllocationOrders(state,{now,quotes,books,monitor,fx});
  const check=state.tacticalIntraday?.lastEntryCheck;
  const minuteBuy=monitor&&allocationSession&&allowsCarry(state)&&check?.ready&&!check.consumed&&
    minuteEntry===check.bar&&minuteEntry===Math.floor(now/60000)*60000&&now>=check.time&&!manual&&!event&&!review;
  if(minuteBuy)check.consumed=true;
  if(allocation)planTacticalOrders(state,{now,quotes,books,netSale:(p,price)=>walletCosts(state,amounts(price,p.quantity,'SELL',p.type,market,fx.rate,config),'SELL').settlement,monitor:(monitor&&!minuteBuy)||manual||event,sessionKind});
  if(!allocation){
  for (const o of state.paperOrders.filter(o => activeOrder(o) && o.side === "BUY")) {
    if(!leverageBuyAllowed(state,o,market,now)){o.status='CANCELED';o.note='레버리지 당일매매 시간 또는 ETF 배율 확인 필요';continue;}
    if((state.manualSaleBlocks?.[o.symbol]?.until??0)>now){o.status='CANCELED';o.note='사용자 매도 후 당일 재매수 보류';continue;}
    if(reversal&&!o.inverse&&!o.directional&&!reversalAssetDecision(state,o).allowed){o.status='CANCELED';o.note='반등 자산 범위: 채권·금리·현금성/미분류 ETF 매수 제외';continue;}
    const q = quotes.get(o.symbol);
    const liquidity=liquidityDecision(state,o,now);if(!liquidity.allowed){o.status='CANCELED';o.note='유동성 재검사: '+liquidity.reason;continue;}
    const adaptive=adaptiveBuyPlan(state,o,now);
    if(state.stagedEntryPolicy&&(!Number.isFinite(o.stagedEntry?.capKrw)||!Number.isFinite(o.stagedEntry?.spentKrw))){o.status='CANCELED';o.note='단계별 매수 예산 확인 불가';continue;}
    if(!stageBuyAllowed(state,o,state.positions.find(p=>p.symbol===o.symbol),q,{now,market,fx:fx.rate,plan:adaptive})){o.status="CANCELED";o.note="추가매수 단계 수익/추세 재확인 실패";continue;}
    if ((o.directional?!bullishCanEnter(state,o.symbol,now,market):o.inverse?!inverseCanEnter(state,o.symbol,now,market):bearishMarketActive(state,now,market)||(reversal&&(!reversalCanEnter(state,o.symbol,now)||sessionKind&&sessionKind!=='REGULAR'))) || (adaptive&&!adaptive.canBuy) || riskPause || (state.eventWatch?.blocks?.[o.symbol]?.until ?? 0) > now ||
      (o.executionStyle === "RESTING_ENTRY" && fresh(q) && (q.price < o.reference * .985 || q.price > o.reference * 1.01))) {
      o.status = "CANCELED"; o.note = "악재 또는 주문 기준가 이탈로 매수 잔량 취소";
    }
  }
  for (const p of [...state.positions]) {
    if(!tradable(p.symbol))continue;
    const q = quotes.get(p.symbol);
    if (!fresh(q)) continue;
    const managed=p.directional?manageBullishPosition(state,p,q,now,market):p.inverse?manageInversePosition(state,p,q,now,market):reversal?manageReversalPosition(state,p,q,now):manageAdaptivePosition(state,p,q,{market,now});
    const overlay=state.adaptiveStrategy?.enabled&&state.adaptiveStrategy.overlay&&(p.directional||p.inverse||reversal)?manageAdaptivePosition(state,p,q,{market,now}):null;
    const forcedExit=intradayExitReason(state,p,market,now)??leverageExitReason(state,p,market,now);
    const dynamicReason=typeof managed==='string'?managed:typeof overlay==='string'?overlay:null;
    const standardReason = p.directional||p.inverse||reversal?dynamicReason:openingExit?.(p, q.price) ?? dynamicReason ?? (managed&&p.adaptive?.mode!=='WARMUP'?null:reasonFor({ ...p, entry: market === "US" ? p.entryUsd : p.entryPrice ?? p.entry }, q,
      previous?.[p.symbol], manual));
    const reason = forcedExit ?? standardReason ?? rotationExitReason(state,p,now);
    const sells = state.paperOrders.filter(o => activeOrder(o) && o.symbol === p.symbol && o.side === "SELL");
    if(reversal&&reason?.includes('손절'))for(const o of sells.filter(o=>o.source!=='manual'&&o.executionStyle!=='RESTING_TAKE_PROFIT'&&!o.reason?.includes('손절'))){
      o.previousReason=o.reason;o.reason=reason;o.reversal=structuredClone(p.reversal??null);
    }
    if (sells.some(o => o.executionStyle !== "RESTING_TAKE_PROFIT")) continue;
    if (reason && (!reason.includes("익절") || reason.includes("추적"))) {
      for (const o of sells) { o.status = "CANCELED"; o.note = "보호 매도 우선: " + reason; }
    } else if (sells.length) {
      const target = state.adaptiveStrategy?.enabled&&state.adaptiveStrategy.overlay?p.adaptive?.targetPrice:p.adaptive?.targetPrice??(market === "US" ? p.entryUsd : p.entryPrice ?? p.entry) * 1.05;
      if (sells.every(o => (!p.adaptive||o.adaptive?.version===p.adaptive.version) && o.quantity - o.filledQuantity === p.quantity && Math.abs(o.limitPrice - target) < 1e-7)) continue;
      for (const o of sells) { o.status = "CANCELED"; o.note = "보유 수량·평균 매수가 변경으로 목표가 재설정"; }
    }
    if (reason) {
      for (const order of state.paperOrders.filter(o => activeOrder(o) && o.symbol === p.symbol && o.side === "BUY")) { order.status = "CANCELED"; order.note = "매도 신호 발생"; }
      newOrder(p, "SELL", p.quantity, q, reason);
    } else if((!reversal||state.adaptiveStrategy?.enabled&&state.adaptiveStrategy.overlay)&&!p.inverse&&!p.directional) {
      const target = state.adaptiveStrategy?.enabled&&state.adaptiveStrategy.overlay?p.adaptive?.targetPrice:p.adaptive?.targetPrice??(market === "US" ? p.entryUsd : p.entryPrice ?? p.entry) * 1.05;
      if (Number.isFinite(target) && target > 0) newOrder(p, "SELL", p.quantity, q, p.adaptive?"종목별 동적 목표가 사전 익절 주문":"매수가 대비 +5% 목표가 사전 지정 주문", {
        style: "RESTING_TAKE_PROFIT", limitPrice: target, ttlSeconds: (regularEnd - now) / 1000 });
    }
  }
  if (!monitor) for (const c of candidates) {
    if(!rotationBuyAllowed(state,c,now))continue;
    if(!leverageBuyAllowed(state,c,market,now))continue;
    if((state.manualSaleBlocks?.[c.symbol]?.until??0)>now)continue;
    if(reversal&&!c.inverse&&!c.directional&&!reversalAssetDecision(state,c).allowed)continue;
    if(c.directional?!bullishCanEnter(state,c.symbol,now,market):c.inverse?!inverseCanEnter(state,c.symbol,now,market):bearishMarketActive(state,now,market)||(reversal&&(!reversalCanEnter(state,c.symbol,now)||(sessionKind&&sessionKind!=='REGULAR'))))continue;
    if(!tradable(c.symbol))continue;
    const signal = quotes.get(c.symbol);
    if (!fresh(signal)) continue;
    const observation = {symbol:c.symbol, session:regularStart, time:now, price:signal.price, score:c.score ?? null,
      momentum:c.momentum ?? null, decision:'기타 진입 조건 미충족', version:state.paperModel.version};
    Object.assign(observation, {limitBps:config.limitBps, participationPct:config.participationPct,
      probes:Object.fromEntries(['immediate','resting','split'].map(style=>[style,{quantity:0,amount:0}]))});
    observations.push(observation);
    const stopped = state.trades.findLast(t => t.symbol === c.symbol && t.side === 'SELL' && t.reason?.includes('손절'));
    if (!reversal && stopped && now - stopped.time < 30 * 60000) {
      observation.decision = '손절 후 30분 대기';
      continue;
    }
    const liquiditySignal=liquidityDecision(state,c,now);if(!liquiditySignal.allowed){observation.decision=liquiditySignal.reason;continue;}
    const adaptive=adaptiveBuyPlan(state,c,now);
    if(adaptive&&!adaptive.canBuy){observation.decision='종목별 동적 기준: '+adaptive.note;continue;}
    if (riskPause) {
      observation.decision = '계좌 평가 자료 확인 대기';
      continue;
    }
    if (risk?.enabled && c.news?.caution) {
      observation.decision = '뉴스 주의 종목 보류';
      continue;
    }
    if (c.momentum >= (risk?.enabled ? 2 : 3)) {
      observation.decision = risk?.enabled ? '최근 분봉 2% 이상 급등' : '최근 분봉 3% 이상 급등';
      continue;
    }
    const occupied = new Set([...state.positions.map(p => p.symbol), ...state.paperOrders.filter(o => activeOrder(o) && o.side === "BUY").map(o => o.symbol)]);
    const held=state.positions.find(p=>p.symbol===c.symbol);
    if(!stageBuyAllowed(state,c,held,signal,{now,market,fx:fx.rate,plan:adaptive}))continue;
    if ((!held&&occupied.size >= MAX_POSITIONS) || (occupied.has(c.symbol)&&!c.isAddition) || pending(c.symbol,"BUY") || sold.has(c.symbol) || state.paperOrders.some(o=>activeOrder(o)&&o.symbol===c.symbol&&o.side==='SELL'&&(!c.isAddition||o.executionStyle!=='RESTING_TAKE_PROFIT')) || (state.eventWatch?.blocks?.[c.symbol]?.until ?? 0) > now) continue;
    const q = quotes.get(c.symbol);
    if (!fresh(q) || !c.validPrice(q.price)) continue;
    const reserved = state.paperOrders.filter(o => activeOrder(o) && o.side === "BUY").reduce((sum, o) => sum + amounts(o.limitPrice, o.quantity - o.filledQuantity, "BUY", o.type, market, fx.rate, o.config).settlement, 0);
    let budget = Math.max(0, state.cash - reserved);
    const stageCap=state.stagedEntryPolicy?(c.isAddition||c.stagedEntry?.phase==='ADD'?Math.floor(paperTotal(state,market)*.3):budget):null;
    if(stageCap!==null)budget=Math.min(budget,stageCap);
    if (risk?.enabled) {
      const book = books.get(c.symbol);
      const stamp = Date.parse(book?.timestamp);
      const ask = Math.min(...(book?.asks ?? []).filter(l=>Number(l.volume)>0).map(l=>Number(l.price)).filter(p=>p>0));
      const bid = Math.max(...(book?.bids ?? []).filter(l=>Number(l.volume)>0).map(l=>Number(l.price)).filter(p=>p>0));
      if (book?.currency !== (market==='US'?'USD':'KRW') || stamp < now-30000 || stamp > now+3000 ||
          !Number.isFinite(stamp) || !(Number.isFinite(ask)&&Number.isFinite(bid)&&bid>0&&ask>=bid) ||
          (ask/bid-1)*100 > 0.2) {
        observation.decision = '최신 호가 또는 0.2% 호가 간격 조건 미충족';
        continue;
      }
    }
    const immediate = Boolean(c.isAddition||c.inverse||c.directional) || reversal || !risk?.enabled && (event || (Number.isFinite(c.momentum) && c.momentum >= 1 && !c.news?.caution));
    const limit = q.price * (1 + (immediate ? 1 : -1) * config.limitBps / 10000);
    if (!(limit > 0) || (!immediate && !c.validPrice(limit))) continue;
    let quantity = Math.floor(budget / (limit * fx.rate * (1 + (config.commissionBps + config.fxSpreadBps) / 10000)));
    while (quantity > 0 && amounts(limit, quantity, "BUY", c.type, market, fx.rate, config).settlement > budget) quantity--;
    if (quantity < 1) continue;
    const liquidity=liquidityDecision(state,c,now,{book:books.get(c.symbol),quantity,price:limit,heldQuantity:held?.quantity??0,requireBook:true});if(!liquidity.allowed){observation.decision=liquidity.reason;continue;}c.liquidity=liquidity;
    if(c.isAddition)for(const o of state.paperOrders.filter(o=>activeOrder(o)&&o.symbol===c.symbol&&o.side==='SELL'&&o.executionStyle==='RESTING_TAKE_PROFIT')){o.status='CANCELED';o.note='추가매수 단계 승인: 보유 수량·평균 매수가 변경 후 목표가 재설정';}
    observation.decision = immediate ? "즉시 지정가" : "눌림 지정가";
    newOrder(c, "BUY", quantity, q, c.reason + (c.directional?' · 상승 방향성 신호 시장성 지정가':c.inverse?' · 인버스 신호 시장성 지정가':reversal?" · 반등 신호 시장성 지정가":immediate ? " · 강한 상승세/뉴스 반응 즉시 체결 우선" : " · 눌림 가격 사전 지정 주문"), {
      style: immediate ? "MARKETABLE_LIMIT" : "RESTING_ENTRY", limitPrice: limit, ttlSeconds: immediate ? config.ttlSeconds : 900 });
    if(state.stagedEntryPolicy)state.paperOrders.at(-1).stagedEntry={...(c.stagedEntry??{version:STAGED_ENTRY_VERSION,phase:'INITIAL',stage:1,approvedAt:now}),capKrw:stageCap,spentKrw:0};
    observation.orderId = state.paperOrders.at(-1).id;
  }
  if (observations.length > 3000) observations.splice(0, observations.length - 3000);
  for (let i = observations.length - 1; i >= 0; i--) {
    const row = observations[i];
    if (now - row.time > 600000) break;
    if (row.probes && row.session === regularStart) observeExecution(row, books.get(row.symbol), now, market === 'US' ? 'USD' : 'KRW');
  }
  }
  const orders = state.paperOrders.filter(activeOrder).sort((a, b) => (a.side === "SELL" ? 0 : 1) - (b.side === "SELL" ? 0 : 1));
  for (const order of orders) {
    if(!activeOrder(order))continue;
    if(order.side==='SELL'&&!order.tacticalIntraday){const held=state.positions.find(p=>p.symbol===order.symbol);if(isTactical(held))order.tacticalIntraday=structuredClone(held.tacticalIntraday);}
    if(allocation&&!allocationSession&&!isTactical(order))continue;
    if(isTactical(order)&&order.side==='BUY'&&!tacticalOrderAllowed(state,order,quotes.get(order.symbol),now)){order.status='CANCELED';order.note='단타 체결 전 신호 재확인 실패';continue;}
    if(!tradable(order.symbol)){order.note='NXT 지원·거래 가능 상태 미확인으로 체결 보류';continue;}
    const q = quotes.get(order.symbol), book = books.get(order.symbol), time = Date.parse(book?.timestamp);
    if (!fresh(q) || book?.currency !== (market === "US" ? "USD" : "KRW") || !Number.isFinite(time) || time < regularStart || time > now + 3000 || now - time > 30_000) {
      order.note = "최신 체결가·호가가 없어 대기";
      alertPaper(state, "stale-book:" + order.symbol, order.name + "의 최신 호가가 없어 모의 체결을 보류했습니다.", now); continue;
    }
    const levels = (order.side === "BUY" ? book.asks : book.bids)?.filter(l => Number(l.price) > 0 && Number(l.volume) > 0)
      .map(l => ({ price: Number(l.price), volume: Math.floor(Number(l.volume)) })).sort((a, b) => order.side === "BUY" ? a.price - b.price : b.price - a.price).slice(0, 5) ?? [];
    const bestAsk = Math.min(...(book.asks ?? []).map(l => Number(l.price)).filter(p => p > 0));
    const bestBid = Math.max(...(book.bids ?? []).map(l => Number(l.price)).filter(p => p > 0));
    if (!(Number.isFinite(bestAsk) && Number.isFinite(bestBid) && bestAsk >= bestBid && bestBid > 0)) { order.note = "비정상 호가로 대기"; continue; }
    if(order.side==='BUY'&&isTactical(order)&&order.executionStyle==='RESTING_ENTRY'&&bestAsk>order.limitPrice){
      const check=liquidityDecision(state,order,now);
      if(!check.allowed)order.status='CANCELED';
      order.note=check.allowed?'눌림 지정가 매도호가 대기':check.reason;
      continue;
    }
    if(order.side==='BUY'&&isTactical(order)&&(order.type==='주식'||order.tacticalIntraday.leveraged)&&bestAsk<=order.limitPrice){
      const check=tacticalExecutionPlan({type:order.type,leveraged:order.tacticalIntraday.leveraged,stop:order.tacticalIntraday.initialStop},order.config,market,order.limitPrice,bestBid,state.wallet?conversionBps(state,(order.quantity-order.filledQuantity)*order.limitPrice*fx.rate*(1+order.config.commissionBps/10000)):null);
      if(order.tacticalIntraday.qualityVersion===2&&check.allowed){
        const plan=order.tacticalIntraday;
        const wait=scalpStockWait(market,plan,check.estimatedCostPct);
        const amount=order.quantity*order.limitPrice*fx.rate;
        const fee=(order.config.commissionBps+Math.max(order.config.fxSpreadBps,state.wallet?.bps??0))/10000;
        if(wait||!(amount*(1+fee)<=plan.sizing?.budget&&amount*(check.riskPct+check.estimatedCostPct)<=plan.sizing.lossBudget)){
          order.status='CANCELED';order.note=wait??'체결 직전 단타 손절 위험 예산 초과';continue;
        }
      }
      if(!check.allowed){
        order.status='CANCELED';
        order.note='체결 직전 '+check.reason;
        continue;
      }
    }
    const protective = order.side === 'SELL' && order.executionStyle !== 'RESTING_TAKE_PROFIT' && (allocation||order.source==='manual'||order.intraday||order.intradayLeverage||order.directional||order.inverse||/손절|보호 매도|추세 약화/.test(order.reason ?? '')||reversal);
    if (protective && levels.length &&
        time >= order.createdAt && time > (order.lastProtectionBook ?? -Infinity) &&
        now - order.createdAt >= 5000 && levels[0].price < order.limitPrice) {
      order.initialLimitPrice ??= order.limitPrice;
      order.limitPrice = levels[0].price * (1 - order.config.limitBps / 10000);
      order.lastProtectionBook = time;
      order.reprices = (order.reprices ?? 0) + 1;
    }
    if(order.side==='BUY'&&(!allocation||isTactical(order))){const liquidity=liquidityDecision(state,order,now,{book,quantity:order.quantity-order.filledQuantity,price:order.limitPrice,heldQuantity:state.positions.find(p=>p.symbol===order.symbol)?.quantity??0,requireBook:true});if(!liquidity.allowed){order.status='CANCELED';order.note='체결 전 유동성 검사: '+liquidity.reason;continue;}if(liquidity.version)order.liquidity=liquidity;}
    if(allocation&&order.side==='BUY'&&(bestAsk/bestBid-1)>.002){order.note='자산배분 체결 전 호가 간격0.2% 확인 대기';continue;}
    for (const level of levels) {
      if (order.filledQuantity >= order.quantity) break;
      if (order.side === "BUY" ? level.price > order.limitPrice : level.price < order.limitPrice) continue;
      const key = order.symbol + ":" + order.side + ":" + time + ":" + level.price;
      const used = state.liquidityUsage[key]?.quantity ?? 0;
      let quantity = Math.min(order.quantity - order.filledQuantity, Math.max(0, Math.floor(level.volume * (protective ? 100 : order.config.participationPct) / 100) - used));
      let position = state.positions.find(p => p.symbol === order.symbol);
      if(allocation&&!isTactical(order))quantity=Math.min(quantity,allocationFillCapacity(state,order,position,q,level.price,now,fx));
      if(order.side==='BUY'&&order.stagedEntry?.phase==='ADD'&&!stageBuyAllowed(state,order,position,q,{now,market,fx:fx.rate,plan:adaptiveBuyPlan(state,order,now)})){order.status='CANCELED';order.note='추가매수 체결 전 수익/보유 조건 이탈';break;}
      if (order.side === "SELL") quantity = Math.min(quantity, position?.quantity ?? 0);
      if (order.side === "BUY" && sold.has(order.symbol)) continue;
      const priceFill=n=>walletCosts(state,amounts(level.price,n,order.side,order.type,market,fx.rate,order.config),order.side);
      let costs = priceFill(quantity);
      const otherReserved = order.side === "BUY" ? state.paperOrders.filter(o => o !== order && activeOrder(o) && o.side === "BUY").reduce((sum, o) => sum + amounts(o.limitPrice, o.quantity - o.filledQuantity, "BUY", o.type, market, fx.rate, o.config).settlement, 0) : 0;
      let available = Math.max(0, state.cash - otherReserved);
      if(isTactical(order)&&order.side==='BUY')available=Math.min(available,tacticalCash({...state,paperOrders:state.paperOrders.filter(o=>o!==order)},quotes,now));
      if(order.stagedEntry)available=Math.min(available,Math.max(0,order.stagedEntry.capKrw-(order.stagedEntry.spentKrw??0)));
      if (order.side === 'BUY' && !position && state.positions.length >= MAX_POSITIONS) continue;
      while (quantity > 0 && order.side === "BUY" && costs.settlement > available) costs = priceFill(--quantity);
      if (quantity < 1) continue;
      const estimatedWithholding=allocation?allocationWithholding(order,position,level.price,quantity):0;
      costs.settlement-=estimatedWithholding;
      const wallet=settleWallet(state,costs);
      let realized = 0, priceEffectKrw = 0, fxEffectKrw = 0;
      if (order.side === "BUY") {
        if (!position) {
          position = { symbol: order.symbol, name: order.name, type: order.type, quantity: 0, costKrw: 0, nativeCost: 0, entryGrossKrw: 0,
            entryTime: now, ...(market === "US" ? { marketCountry: "US" } : {}) };
          state.positions.push(position);
        }
        position.costKrw ??= position.entry * position.quantity;
        position.nativeCost ??= (position.entryUsd ?? position.entryPrice ?? position.entry) * position.quantity;
        position.entryGrossKrw ??= position.costKrw;
        position.quantity += quantity; position.costKrw += costs.settlement;
        recordStageFill(state,position,order,costs.settlement,level.price,now);
        position.nativeCost += level.price * quantity; position.entryGrossKrw += costs.gross;
        position.entry = position.costKrw / position.quantity;
        position.entryPrice = position.nativeCost / position.quantity;
        if (market === "US") { position.entryUsd = position.entryPrice; position.entryFx = position.entryGrossKrw / position.nativeCost; }
        if(!allowsCarry(state)&&state.intradayPolicy?.enabled)position.intraday??={version:INTRADAY_POLICY,adoptedAt:now};
        if(isTactical(order)){position.tacticalIntraday??=structuredClone(order.tacticalIntraday);recordTacticalEntryPrice(position,order);if(!allowsCarry(state))position.intraday??={version:INTRADAY_POLICY,adoptedAt:now};}
        else if(allocation){position.regimeAllocation={version:order.regimeAllocation.version,market,adoptedAt:position.regimeAllocation?.adoptedAt??now,model:'response-08'};delete position.intraday;state.regimeAllocation.usage.buys[order.symbol]=(state.regimeAllocation.usage.buys[order.symbol]??0)+quantity;}
        if(leverageDecision(state,order,market,now).leveraged)position.intradayLeverage??=structuredClone(order.intradayLeverage??{version:LEVERAGE_POLICY,adoptedAt:now,decision:leverageDecision(state,order,market,now)});
        if(order.directional)attachBullishPosition(position,order.directional,market);
        else if(order.inverse&&!isTactical(order))attachInversePosition(position,order.inverse,market);
        else if(reversal)attachReversalPosition(state,position,now,order.reversal?.atr);
        state.cash -= costs.settlement;
      } else {
        for(const o of state.paperOrders.filter(o=>activeOrder(o)&&o.symbol===order.symbol&&o.side==='BUY'&&o.stagedEntry?.phase==='ADD')){o.status='CANCELED';o.note='매도 체결로 추가매수 잔량 취소';}
        const before = position.quantity, ratio = quantity / before;
        const basis = quantity === before ? (position.costKrw ?? position.entry * before) : Math.round((position.costKrw ?? position.entry * before) * ratio);
        const native = (position.nativeCost ?? (position.entryUsd ?? position.entryPrice ?? position.entry) * before) * ratio;
        const entryFx = position.entryFx ?? (market === "US" ? position.costKrw / ((position.entryUsd ?? 1) * before) : 1);
        realized = costs.settlement - basis;
        priceEffectKrw = Math.round((level.price * quantity - native) * entryFx);
        fxEffectKrw = market === "US" ? Math.round(level.price * quantity * (fx.rate - entryFx)) : 0;
        state.cash += costs.settlement;
        if (market === "US") state.realized = (state.realized ?? 0) + realized;
        position.quantity -= quantity; position.costKrw = (position.costKrw ?? position.entry * before) - basis;
        position.nativeCost = (position.nativeCost ?? native / ratio) - native;
        position.entryGrossKrw = Math.max(0, (position.entryGrossKrw ?? basis) * (1 - ratio));
        if (!position.quantity) state.positions = state.positions.filter(p => p !== position);
        sold.add(order.symbol);
      }
      if (position.quantity) {
        position.quoteTime = q.time;
        if (market === "US") { position.priceUsd = q.price; position.price = q.price * fx.rate; position.fxRate = fx.rate; position.valueKrw = money(q.price, position.quantity, fx.rate); }
        else position.price = q.price;
      }
      const slippage = Math.round((level.price - order.reference) * quantity * fx.rate * (order.side === "BUY" ? 1 : -1));
      state.costs.commission += costs.commission; state.costs.transactionTax += costs.transactionTax;
      state.costs.fxSpread += costs.fxSpread; state.costs.slippage += slippage;
      if(estimatedWithholding)state.costs.estimatedWithholding=(state.costs.estimatedWithholding??0)+estimatedWithholding;
      order.filledQuantity += quantity;
      state.liquidityUsage[key] = { quantity: used + quantity, time };
      const total = paperTotal(state, market);
      const trade = { id: String(state.trades.length + 1), market, time: now, quoteTime: q.time, orderId: order.id,
        strategyVersion: order.strategyVersion, source: ['event','manual'].includes(order.source)?order.source:source, symbol: order.symbol, name: order.name, type: order.type, side: order.side,
        ...(wallet?{wallet}:{}),quantity, price: level.price * fx.rate, amount: costs.gross, cashAmount: costs.settlement, costs: { commission: costs.commission, transactionTax: costs.transactionTax, fxSpread: costs.fxSpread, slippage,...(estimatedWithholding?{estimatedWithholding}: {}) },
        ...((order.regimeAllocation??position.regimeAllocation)?{regimeAllocation:structuredClone(order.regimeAllocation??position.regimeAllocation)}:{}),
        ...((order.tacticalIntraday??position.tacticalIntraday)?{tacticalIntraday:structuredClone(order.tacticalIntraday??position.tacticalIntraday)}:{}),
        executionStyle: order.executionStyle ?? "MARKETABLE_LIMIT", limitPrice: order.limitPrice,
        ...(sessionKind?{sessionKind,priceSource:sessionKind.startsWith('NXT_')?'KRX_NXT_CONSOLIDATED':'TOSS_US_MARKET_DATA'}:{}),
        stagedEntry:order.stagedEntry?structuredClone(order.stagedEntry):null, liquidity:order.liquidity??null, rotation:order.rotation??null, intraday:structuredClone(position.intraday??order.intraday??null), intradayLeverage:structuredClone(position.intradayLeverage??order.intradayLeverage??null), assetEligibility:order.assetEligibility??null, inverse:order.inverse??null, directional:structuredClone(position.directional??order.directional??null), adaptive:order.adaptive??null, reversal:reversal?structuredClone(position.reversal??order.reversal??null):null, reason: order.reason, realized, total, totalPnl: total - 10_000_000, priceEffectKrw, fxEffectKrw,
        costEffectKrw: order.side === "SELL" ? realized - priceEffectKrw - fxEffectKrw : 0,
        ...(market === "US" ? { currency: "USD", priceUsd: level.price, amountUsd: level.price * quantity, fxRate: fx.rate, fxTime: fx.from } : {}) };
      state.trades.push(trade); trades.push(trade);
    }
    order.status = order.filledQuantity >= order.quantity ? "FILLED" : order.filledQuantity ? "PARTIAL_FILLED" : "PENDING";
    order.note = order.status === "FILLED" ? "모의 전량 체결" : "허용 가격·호가 잔량 내에서만 체결, 나머지 대기";
    order.updatedAt = now;
  }
  for (const [key, value] of Object.entries(state.liquidityUsage)) if (now - value.time > 600_000) delete state.liquidityUsage[key];
  return trades;
}
