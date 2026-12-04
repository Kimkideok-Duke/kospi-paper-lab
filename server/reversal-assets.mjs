export const REVERSAL_ASSET_VERSION='reversal-equity-assets-v1';
const defensiveSymbols=new Set('0046A0 TLT TLTW TMF TMV TBT TBF UBT UST PST IEF IEI SHY SHV SGOV BIL BILS TBIL USFR TFLO JPST MINT NEAR ICSH FLOT FLRN BOXX CLIP USHY HYG HYGW HYGH JNK SJNK LQD LQDW VCIT VCSH VCLT BND BNDX BNDW AGG IAGG IUSB GOVT VGSH VGIT VGLT EDV ZROZ SPTL SPTI SPTS SCHO SCHR SCHZ SPAB TIP VTIP STIP SCHP MUB VTEB HYD PFF PGX CLOA JAAA JBBB FTSM BSV BLV BIV TOTL BOND IGSB IGIB IGLB EMB VWOB PCY'.split(' '));
const equitySymbols=new Set('SPY QQQ QQQM DIA IWM IVV VOO VTI VT ACWI VXUS VEA VWO EFA EEM IJR IJH MDY RSP SCHB SCHX SCHD VIG VYM DGRO SPLG SPYM XLK XLF XLE XLI XLV XLP XLU XLB XLY XLRE XLC SMH SOXX XBI IBB ARKK ARKG ITB XHB KRE KBE IYR VNQ VNQI REET TQQQ SQQQ QLD QID SH PSQ SDS SPXU UPRO SPXL TNA TZA SOXL SOXS FAS FAZ 069500 102110 229200 232080 122630 233740 114800 252670'.split(' '));
const defensive=/채권|국채|국고채|회사채|특수채|통안채|은행채|지방채|단기채|장기채|단기자금|단기통안|국공채|금리|머니마켓|현금성|크레딧|초단기|단기.{0,3}자금|(?:^|[^A-Z])(?:MMF|KOFR|SOFR|CD)(?:[^A-Z]|$)|\b(?:BONDS?|TREASUR(?:Y|IES)|T[ -]?BILLS?|FIXED[ -]?INCOME|MONEY[ -]?MARKET|CASH|ULTRA[ -]?SHORT|SHORT[ -]?MATURITY|CLO|MUNICIPAL|TIPS|FLOATING[ -]?RATE|CREDIT|MORTGAGE|PREFERRED|LOAN)\b/i;
const equity=/주식|코스피|코스닥|나스닥|S&P|다우존스|반도체|자동차|은행|증권|바이오|헬스케어|로봇|방산|게임|인터넷|소프트웨어|2차전지|이차전지|배터리|삼성그룹|현대차그룹|배당귀족|\b(?:EQUITY|EQUITIES|STOCKS?|S&P|NASDAQ|RUSSELL|DOW|MSCI|FTSE|SEMICONDUCTOR|TECHNOLOGY|DIVIDEND|HEALTHCARE|UTILITIES|ENERGY|FINANCIALS)\b|(?:^|\D)(?:200|150)(?:\D|$)/i;
function classify(stock,info){
  const type=stock?.type??stock?.securityType??info?.securityType;
  if(['주식','STOCK','FOREIGN_STOCK','DEPOSITARY_RECEIPT','REIT','INFRASTRUCTURE_FUND'].includes(type))return {allowed:true,category:'STOCK',reason:'주식 대상'};
  if(type!=='ETF'&&type!=='FOREIGN_ETF')return {allowed:false,category:'UNCLASSIFIED_ASSET',reason:'자산 유형 확인 전 반등 진입 보류'};
  const text=[stock.name,stock.englishName,info?.name,info?.englishName].filter(Boolean).join(' ');
  if(defensiveSymbols.has(stock.symbol)||defensive.test(text))return {allowed:false,category:'DEFENSIVE_ETF',reason:'채권·금리·현금성 또는 채권 혼합 ETF 반등 진입 제외'};
  if(equitySymbols.has(stock.symbol)||equity.test(text))return {allowed:true,category:'EQUITY_ETF',reason:'주식형 ETF 식별'};
  return {allowed:false,category:'UNCLASSIFIED_ETF',reason:'ETF 자산 유형 확인 전 반등 진입 보류'};
}
export function reversalAssetDecision(state,stock){
  const date=state.calendar?.result?.today?.date??state.calendar?.date;
  const saved=state.reversalAssetCache?.[stock.symbol];
  return saved?.version===REVERSAL_ASSET_VERSION&&saved.date===date?saved.decision:classify(stock);
}
export async function filterReversalAssets(state,client,stocks,date,now){
  state.reversalAssetCache??={};
  const unresolved=stocks.filter(s=>reversalAssetDecision(state,s).category==='UNCLASSIFIED_ETF'&&
    !(state.reversalAssetCache[s.symbol]?.date===date&&state.reversalAssetCache[s.symbol]?.version===REVERSAL_ASSET_VERSION)).slice(0,40);
  if(unresolved.length){
    try{
      const rows=await client.get('stocks',{symbols:unresolved.map(s=>s.symbol).join(',')});
      if(Array.isArray(rows))for(const stock of unresolved){const info=rows.find(r=>r.symbol===stock.symbol);
        if(info)state.reversalAssetCache[stock.symbol]={version:REVERSAL_ASSET_VERSION,date,checkedAt:now,decision:classify(stock,info),name:info.name,englishName:info.englishName};}
    }catch{/* Missing classification never becomes entry permission. */}
  }
  const decisions=stocks.map(s=>({symbol:s.symbol,name:s.name,...reversalAssetDecision(state,s)}));
  state.reversalAssetStats={date,checkedAt:now,examined:stocks.length,excluded:decisions.filter(d=>d.category==='DEFENSIVE_ETF').length,
    unclassified:decisions.filter(d=>d.category==='UNCLASSIFIED_ETF').length,examples:decisions.filter(d=>!d.allowed).slice(0,10)};
  return stocks.filter(s=>reversalAssetDecision(state,s).allowed).map(s=>{
    const saved=state.reversalAssetCache[s.symbol],meta=saved?.date===date&&saved.version===REVERSAL_ASSET_VERSION?saved:null;
    return {...s,assetEligibility:{version:REVERSAL_ASSET_VERSION,...reversalAssetDecision(state,s),checkedAt:now,
      name:s.name,englishName:meta?.englishName??s.englishName??null,metadataCheckedAt:meta?.checkedAt??null,method:meta?'TOSS_STOCKS_NAME_RULES':'SYMBOL_NAME_RULES'}};
  });
}
export function applyReversalAssetPolicy(state,market,now,hadModel){
  if(state.reversalAssetPolicy?.version===REVERSAL_ASSET_VERSION)return;
  state.reversalAssetPolicy={version:REVERSAL_ASSET_VERSION,appliedAt:now};
  for(const order of state.paperOrders??[])if(order.side==='BUY'&&!order.inverse&&['PENDING','PARTIAL_FILLED'].includes(order.status)&&!reversalAssetDecision(state,order).allowed){
    order.status='CANCELED';order.note='반등 자산 범위 변경: 채권·금리·현금성/미분류 ETF 매수 잔량 취소';
  }
  if(hadModel){
    state.paperModel.version=state.paperModel.code+':'+(state.versions.length+1)+':'+REVERSAL_ASSET_VERSION;
    state.versions.push({id:state.paperModel.version,time:now,tradeCount:state.trades.length,
      baseline:state.cash+state.positions.reduce((n,p)=>n+(market==='US'?p.valueKrw:p.price*p.quantity),0),
      rules:'사용자 요청: 반등 신규 진입에서 채권·금리·현금성/채권혼합 ETF 제외 · 미분류 ETF 보류 · 기존 보유/매도/과거 기록 보존 · 별도 인버스 전략 유지'});
  }
}
