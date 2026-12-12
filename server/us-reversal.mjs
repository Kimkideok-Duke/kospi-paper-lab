export const US_REVERSAL_VERSION='us-reversal-atr5-ma5-v1';
export function enableUsReversal(state,market,now){
  if(state.regimeAllocation?.enabled&&state.regimeAllocation.market==='US')return false;
  if(market!=='US'||state.usReversal?.version===US_REVERSAL_VERSION)return false;
  state.usReversal={enabled:true,market:'US',version:US_REVERSAL_VERSION,appliedAt:now,source:'TOSS_US_REGULAR_DAILY',assets:{},attempts:{},candidateSymbols:[]};
  if(state.adaptiveStrategy)state.adaptiveStrategy.enabled=false;
  if(state.capitalRisk){state.capitalRisk.maxPositions=20;state.capitalRisk.sizingLimits=false;}
  const previousTaxBps=state.paperModel.config.taxBps;
  state.paperModel.config={...state.paperModel.config,taxBps:0};
  for(const o of state.paperOrders??[])if(['PENDING','PARTIAL_FILLED'].includes(o.status)){
    if(o.side==='BUY'||o.executionStyle==='RESTING_TAKE_PROFIT'){o.status='CANCELED';o.note='미국 반등 전략 적용 후 재평가';}
    else {o.previousTaxBps=o.config?.taxBps??previousTaxBps;o.config={...o.config,taxBps:0};}
  }
  for(const p of state.positions){
    const entry=p.entryUsd??p.entryPrice;
    p.reversal={version:US_REVERSAL_VERSION,market:'US',adoptedAt:now,temporaryStop:p.adaptive?.stopPrice??entry*.93};delete p.adaptive;
  }
  state.versions??=[];state.paperModel.version=state.paperModel.code+':'+(state.versions.length+1)+':'+US_REVERSAL_VERSION;
  state.versions.push({id:state.paperModel.version,time:now,tradeCount:state.trades.length,baseline:state.cash+state.positions.reduce((n,p)=>n+p.valueKrw,0),
    previousTaxBps,config:{...state.paperModel.config},rules:'미국계좌 반등 전략 · 전일 RSI5≤25/종가<SMA5 · 달러 ATR5×1 고정 · 5일선/5미국거래일 청산 · 최대20종목/자유 비중 · 원장 보존 · 이후 모의 매도세0%(제비용·양도세 별도)'});
  return true;
}
