export const INDICATOR_VERSION='adaptive-v2-indicators';
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
export function indicatorPlan(state,symbol,now,{purpose='reversal',type='주식',holding=false}={}){
 const a=state.adaptiveStrategy,record=a?.assets?.[symbol],m=record?.indicators;
 const fresh=m?.status==='ready'&&m.asOf<=now+3000&&now-m.asOf<=(holding?900000:360000)&&m.barTime<=Math.floor(now/60000)*60000&&now-m.barTime<=(holding?960000:420000);
 const marketFresh=Number.isFinite(a?.at)&&a.at<=now+3000&&now-a.at<=720000&&['UP','DOWN','RANGE'].includes(a.regime);
 const ready=Boolean(fresh&&marketFresh),bad=[];
 const strongDown=ready&&m.adx14>=25&&m.minusDI>m.plusDI&&m.ema9<m.ema21&&m.macd.histogram<0&&m.macd.histogram<=m.macd.previousHistogram;
 const trend=ready&&m.emaSlopePct>0&&(m.ema9>=m.ema21||m.macd.histogram>m.macd.previousHistogram);
 const momentum=ready&&((m.rsi14>=25&&m.rsi14>m.previousRsi14)||(m.stochastic.k>20&&m.stochastic.k>m.stochastic.previousK&&m.stochastic.k>m.stochastic.d));
 const location=ready&&m.vwap>0&&(m.close>=m.vwap||m.previousClose<m.bollinger.previousLower&&m.close>=m.bollinger.lower);
 const mode=!ready?'WARMUP':strongDown?'DOWN':m.rvol!==null&&m.rvol<.6?'THIN':m.adx14>=25&&m.plusDI>m.minusDI&&m.ema9>m.ema21?'UP':trend&&momentum?'RECOVERY':m.atrPct>1.5?'VOLATILE':'RANGE';
 if(!ready)bad.push(!fresh?'종목 보조지표 자료 부족·만료':'시장 방향 확인 중');
 else {
  if(strongDown)bad.push('ADX·DI·EMA·MACD 하락 지속');
  if(m.rvol===null||m.rvol<.8||m.obvPressure===null||m.obvPressure<-.2)bad.push('거래량·OBV 확인 미충족');
  if(m.rsi14>75||m.bollinger.percentB>1.15)bad.push('RSI·볼린저 과열');
  if(purpose==='reversal'){if(!trend||!(momentum||location))bad.push('반등 추세와 모멘텀·가격 회복 확인 미충족');}
  else if(!(trend&&m.ema9>m.ema21&&m.rsi14>=40&&location&&m.adx14>=18&&m.plusDI>=m.minusDI))bad.push('방향성 ETF 자체 추세·강도 확인 미충족');
 }
 const config=state.paperModel?.config??{},costPct=((config.commissionBps??0)*2+(a?.market==='US'||state.usReversal?(config.fxSpreadBps??0)*2:type==='ETF'?0:config.taxBps??0))/100;
 const targetPct=ready?clamp(Math.max(m.atrPct*(mode==='UP'?4:2.5),costPct*2.5),2,10):null;
 const stopPct=ready?clamp(m.atrPct*2,1.5,7):7;
 return {version:INDICATOR_VERSION,at:now,marketRegime:marketFresh?a.regime:'WARMUP',mode,purpose,ready,canBuy:ready&&bad.length===0,note:bad.join(' · ')||'보조지표 복합 확인',reasons:bad,
  stopPct,targetPct,trailPct:ready?clamp(m.atrPct*2.5,.8,4):null,trailActivationPct:targetPct===null?null:clamp(targetPct/2,1,4),costPct,minimumMomentumPct:0,maximumSpreadPct:.2,volatility:m?.atrPct??null,indicators:fresh?m:null};
}
export function indicatorPurpose(stock){return stock.inverse?'inverse':stock.directional?'directional':'reversal';}
export function manageIndicatorPosition(state,p,q,{market,now}){
 const plan=indicatorPlan(state,p.symbol,now,{purpose:indicatorPurpose(p),type:p.type,holding:true}),entry=market==='US'?p.entryUsd:p.entryPrice??p.entry;if(!(entry>0&&q.price>0))return null;
 const inherited=Math.max(entry*.93,p.reversal?.stopPrice??p.reversal?.temporaryStop??0,p.inverse?.stopPrice??0,p.directional?.stopPrice??0);
 const r=p.adaptive??={version:INDICATOR_VERSION,appliedAt:now,originalEntry:entry,initialStopPrice:inherited,stopPrice:inherited,high:0,targetPrice:null,observations:[]};
 r.stopPrice=Math.max(r.stopPrice,inherited,entry*(1-plan.stopPct/100));r.high=Math.max(r.high,q.price);r.mode=plan.mode;r.marketRegime=plan.marketRegime;r.lastEvaluatedAt=now;r.plan=plan;
 if(plan.ready){r.targetPrice=entry*(1+plan.targetPct/100);if((r.high/entry-1)*100>=plan.trailActivationPct)r.trailingStop=Math.max(r.trailingStop??0,r.high*(1-plan.trailPct/100));}
 const audit=r.observations.at(-1);if(!audit||audit.barTime!==plan.indicators?.barTime||audit.mode!==plan.mode){r.observations.push({time:now,barTime:plan.indicators?.barTime??null,mode:plan.mode,stopPrice:r.stopPrice,targetPrice:r.targetPrice});r.observations=r.observations.slice(-40);}
 if(q.price<=r.stopPrice)return r.exitReason='종목별 보조지표 동적 손절 (보호선 하향 금지)';
 if(r.trailingStop&&q.price<=r.trailingStop)return r.exitReason='종목별 ATR 추적 익절 보호선 도달';
 if(r.exitReason)return r.exitReason;
 if(r.targetPrice&&q.price>=r.targetPrice)return '종목별 ATR·비용 반영 목표가 익절';
 if(!plan.ready){r.weakCount=0;r.weakBar=null;}
 if(plan.ready){const m=plan.indicators,negative=plan.mode==='DOWN'&&q.price<m.ema21&&m.macd.histogram<0;if(negative){if(r.weakBar!==m.barTime){r.weakCount=(r.weakCount??0)+1;r.weakBar=m.barTime;}if(r.weakCount>=2)return r.exitReason='종목별 EMA·MACD·ADX 추세 약화 2회 확인 보호 매도';}else{r.weakCount=0;r.weakBar=null;}}
 return {hold:true,target:r.targetPrice};
}
