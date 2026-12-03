// Offline take-profit study. Entry rules and the selected ATR5 x 1 stop are fixed.
import {StopStudyAccount,priorAtr,selectStop} from './stop-study.mjs';
import {signalMetrics} from './iterative-strategies.mjs';
import {chooseWeights} from './benchmark-study.mjs';

export const PROFIT_PREFIX='연구 익절: ';
export function profitConfigs(base){
 const exits=[];
 for(const target of [1,2,3,4,5,6,8,10,12,15])for(const indicators of [false,true])exits.push({key:'fixed-'+target+(indicators?'-signal':''),mode:'fixed',target,indicators,label:'고정 +'+target+'%'+(indicators?' 또는 기존 지표 청산':'')});
 for(const multiple of [.5,.75,1,1.5,2,2.5,3,4])exits.push({key:'atr-'+multiple,mode:'atr',multiple,label:'ATR5 × '+multiple+' 목표'});
 for(const activation of [2,4,6])for(const trail of [1,2,3])exits.push({key:'trail-'+activation+'-'+trail,mode:'trail',activation,trail,label:'+'+activation+'% 이후 고점 −'+trail+'% 추적'});
 for(const rsi of [50,60,70,80,90])for(const average of [false,true])exits.push({key:rsi===70&&average?'legacy':'rsi-'+rsi+(average?'-ma':''),mode:'signal',rsi,average,label:rsi===70&&average?'기존 RSI70/5일선 청산':'RSI'+rsi+(average?' 또는 5일선 회복':'')});
 exits.push({key:'average',mode:'signal',average:true,label:'5일선 회복 청산'});
 exits.push({key:'time',mode:'time',label:'가격 익절 없음 · 최대5거래일 청산'});
 return exits.map(profit=>({...base,id:'profit-'+profit.key,label:profit.label,stopMode:'atr',atrMultiple:1,profit}));
}
export class ProfitStudyAccount extends StopStudyAccount{
 order(side,p,now,options={}){
  const held=this.state.positions.find(x=>x.symbol===p.symbol);
  if(side==='SELL'&&options.reason==='정기 추세·순위 재평가'&&held?.profitExitReason)options={...options,reason:held.profitExitReason};
  return super.order(side,p,now,options);
 }
 protect(now){
  super.protect(now); // Price protection always wins if both exits are signaled.
  const cfg=this.strategy.profit;if(!cfg)return;
  for(const p of this.state.positions){
   const q=this.quotes.get(p.symbol);if(!q||now-q.time>90000||this.quarantine.has(p.symbol)||this.orders.some(o=>o.side==='SELL'&&o.symbol===p.symbol))continue;
   let reason=p.profitExitReason;
   if(!reason&&['fixed','atr'].includes(cfg.mode)){
    if(p.profitWidth===undefined){
     const atr=cfg.mode==='atr'?priorAtr(this.features,p.index,this.dayIndex):null;
     if(cfg.mode==='atr'&&atr===null)throw Error('Missing past ATR for profit target');
     p.profitWidth=cfg.mode==='fixed'?cfg.target:Math.max(1,Math.min(25,atr*cfg.multiple/p.entryPrice*100));
    }
    p.profitTarget=p.entryPrice*((100+p.profitWidth)/100);
    if(q.price>=p.profitTarget)reason=PROFIT_PREFIX+cfg.label;
   }
   if(!reason&&cfg.mode==='trail'){
    // Only actually observed completed-minute closes update the watermark.
    p.profitHigh=Math.max(p.profitHigh??p.entryPrice,q.price);
    if((p.profitHigh/p.entryPrice-1)*100>=cfg.activation)p.profitTrail=Math.max(p.profitTrail??0,p.profitHigh*((100-cfg.trail)/100));
    if(p.profitTrail&&q.price<=p.profitTrail)reason=PROFIT_PREFIX+cfg.label;
   }
   if(reason){
    p.profitExitReason=reason;
    this.orders=this.orders.filter(o=>o.symbol!==p.symbol);
    this.order('SELL',p,now,{style:'MARKET',reason});
   }
  }
 }
 summary(){const r=super.summary();return {...r,profitExits:this.cycles.filter(c=>c.reason?.startsWith(PROFIT_PREFIX)).length};}
}
export function chooseProfit(a,features,stocks,day,now){
 const cfg=a.strategy;if(cfg.family!=='search')return chooseWeights(a,features,stocks,day,now);
 const held=new Set(a.state.positions.map(p=>p.symbol)),weights=new Map(),profit=cfg.profit;
 const info=['226490','229200'].map(symbol=>stocks.find(s=>s.symbol===symbol)).filter(Boolean)
  .filter(s=>{const q=a.quotes.get(s.symbol);return q&&now-q.time<=90000&&!a.quarantine.has(s.symbol)&&(a.blockedUntil.get(s.symbol)??0)<=day;})
  .map(stock=>({stock,m:signalMetrics(features,stock.index,day,cfg.rsiDays,5)})).filter(r=>r.m);
 for(const p of a.state.positions){
  const r=info.find(r=>r.stock.symbol===p.symbol);if(!r||day-(p.openedDay??day)>=cfg.maxHold||p.profitExitReason)continue;
  const usesSignal=profit.mode==='signal'||profit.indicators;
  const exitRsi=profit.indicators?70:profit.rsi,exitAverage=profit.indicators||profit.average;
  if(usesSignal&&((exitRsi!==undefined&&r.m['rsi'+cfg.rsiDays]>=exitRsi)||(exitAverage&&r.m.close>=r.m.ma)))continue;
  weights.set(p.symbol,cfg.gross/cfg.n);
 }
 const entries=info.filter(r=>!held.has(r.stock.symbol)&&r.m.close<r.m.ma&&r.m['rsi'+cfg.rsiDays]<=cfg.entryRsi)
  .sort((a,b)=>a.m['rsi'+cfg.rsiDays]-b.m['rsi'+cfg.rsiDays]||a.stock.symbol.localeCompare(b.stock.symbol));
 for(const r of entries)if(weights.size<cfg.n)weights.set(r.stock.symbol,cfg.gross/cfg.n);
 return weights;
}
export function selectProfit(train,trainStress,validation,validationStress,indexReturns){
 const decision=selectStop(train,trainStress,validation,validationStress,indexReturns),qualified=decision.ranked.filter(r=>r.eligible),best=qualified[0];
 const simple=best?qualified.find(r=>r.strategy.profit.mode==='fixed'&&!r.strategy.profit.indicators&&r.score>=best.score-.25):null;
 return {...decision,selected:simple??best??null};
}
