// The final row must be the same completed minute as the indicator snapshot.
export function scalpEntry(m,rows){
 const last=rows.at(-1),prev=rows.at(-2);
 if(!prev||!last||last.time!==m.barTime||m.status!=='ready'||!(m.atr14>0&&m.rvol>0&&last.volume>0))return null;
 const range=last.high-last.low,body=(last.close-last.open)/m.atr14;
 const location=range>0?(last.close-last.low)/range:0;
 const rising=last.close>prev.close&&body>0;
 const firm=rising&&location>=.65&&body<=1.5;
 const active=m.rvol>=1;
 const impulse=firm&&active;
 const movement=m.atrPct>=.25;
 const score=Number(firm)*2+Number(rising)+Math.min(m.rvol,2)+Math.min(m.atrPct/.25,2)+location;
 const advances=rows.length>=4?rows.slice(-3).filter((b,i)=>b.close>rows.at(i-4).close).length:null;
 return {advances,score,rvol:m.rvol,atrPct:m.atrPct,location,body,firm,active,impulse,movement};
}

// A completed position can have multiple sell fills. Count the whole round trip.
export function losingScalpToday(trades,symbol,start){
 let realized=0,quantity=0;
 for(let i=trades.length-1;i>=0;i--){
  const t=trades[i];
  if(t.time<start)break;
  if(t.symbol!==symbol)continue;
  if(t.side==='SELL'){
   if(!Number.isFinite(t.quantity))return t.realized<0;
   realized+=t.realized;quantity+=t.quantity;
  }else if(t.side==='BUY'){
   quantity-=t.quantity;
   if(quantity<=0)return realized<0;
  }
 }
 return realized<0;
}
export const scalpCostAllowed=(market,cost)=>Number.isFinite(cost)&&cost<=(market==='KR' ? .005 : .0075)+1e-10;
export function scalpCheck(direction,profile){
 if(!profile)return '거래량·완료봉 자료 부족';
 if(direction==='DOWN')return profile.movement?null:'인버스 1분 ATR 비율 0.25% 미만';
 if(profile.active)return '최근 5분 거래량 진정 대기';
 return profile.firm?null:'전봉 종가 돌파·봉 상단 마감·과열 해소 대기';
}

export const BREAKOUT='RELATIVE_HIGH';

// Only for the isolated scalp ledger. ATR is in percent, cost is a fraction.
export function scalpStockWait(market,signal,cost){
 const {atrPct,rvol}=signal.scalp??{};
 if(!scalpCostAllowed(market,cost))return '예상 왕복비용 상한 초과';
 if(!Number.isFinite(atrPct)||!Number.isFinite(rvol)||rvol<=0)return '완료봉 변동폭·거래량 확인 대기';
 if(market==='US')return atrPct>=.25?null:'미국 일반주 1분 ATR 0.25% 미만';
 if(2*atrPct+1e-10<100*cost)return '국내 일반주 1분 ATR 두 배가 왕복비용 미만';
 return signal.kind!==BREAKOUT&&rvol>1.2?'국내 일반주 상대거래량 1.2배 초과 · 추격 대기':null;
}

// Limit the planned loss, not the realized loss: gaps and thin books can slip.
export function scalpStockSize({equity,exposure,unit,fee,execution}){
 const loss=execution.riskPct+execution.estimatedCostPct;
 if(![equity,exposure,unit,fee,loss].every(Number.isFinite)||equity<=0||exposure<0||unit<=0||fee<0||loss<=0)return null;
 const lossBudget=Math.floor(equity*.001);
 const budget=Math.floor(Math.min(equity*.10,equity*.25-exposure,lossBudget/loss));
 if(budget<=0)return null;
 const quantity=Math.floor(budget/(unit*(1+fee)));
 return quantity>0?{quantity,budget,equity,exposure,lossBudget}:null;
}

export function relativeBreakout(m,rows,indexRows,now,lookback=30){
 if(m?.status!=='ready'||!Number.isFinite(m.rvol)||m.rvol<1.5||!(m.atr14>0))return null;
 const last=rows.at(-1),prior=rows.slice(-lookback-1,-1),benchmark=indexRows.slice(-6);
 if(prior.length!==lookback||benchmark.length!==6||last.time!==m.barTime||
    now<last.time||now-last.time>120000||last.close!==m.close||last.volume<=0)return null;
 if(!prior.every((b,i)=>b.time===last.time-(lookback-i)*60000)||
    !benchmark.every((b,i)=>b.time===last.time-(5-i)*60000&&b.close>0))return null;
 const priorHigh=Math.max(...prior.map(b=>b.high));
 const change=100*(last.close/prior.at(-5).close-1);
 const indexChange=100*(benchmark[5].close/benchmark[0].close-1);
 const excess=change-indexChange;
 if(!(last.close>priorHigh&&last.close>last.open&&change>0&&excess>=.5))return null;
 if((last.close-last.low)<.65*(last.high-last.low))return null;
 const riskPct=Math.min(.02,Math.max(.004,1.5*m.atr14/m.close));
 return {kind:BREAKOUT,time:now,barTime:last.time,reference:last.close,riskPct,
  stop:last.close*(1-riskPct),target:last.close*(1+2*riskPct),metrics:m,
  breakout:{priorHigh,lookback,change,indexChange,excess,rvol:m.rvol}};
}

export function confirmedBreakout(m,rows,indexRows,now,delay=2){
 if(![1,2].includes(delay)||rows.length<31+delay||indexRows.length<6+delay||m?.status!=='ready'||!(m.rvol>=1.5&&m.atr14>0))return null;
 const last=rows.at(-1),base=rows.at(-1-delay);
 if(last.time!==m.barTime||now<last.time||now-last.time>120000||last.time-base.time!==delay*60000||last.close!==m.close)return null;
 const tail=rows.slice(-delay);
 if(!tail.every((b,i)=>b.volume>0&&b.time===base.time+(i+1)*60000&&b.close>=base.close))return null;
 if(!indexRows.slice(-delay).every((b,i)=>b.time===tail[i].time&&b.close>0))return null;
 const old=rows.slice(0,-delay);
 const volume=bars=>bars.reduce((n,b)=>n+b.volume,0);
 const before=volume(old.slice(-15,-5));
 if(!before)return null;
 const trigger=relativeBreakout({...m,barTime:base.time,close:base.close,rvol:2*volume(old.slice(-5))/before},old,indexRows.slice(0,-delay),base.time);
 if(!trigger)return null;
 const change=100*(last.close/rows.at(-6).close-1);
 const indexChange=100*(indexRows.at(-1).close/indexRows.at(-6).close-1);
 if(!(change>0&&change-indexChange>=.5))return null;
 const riskPct=Math.min(.02,Math.max(.004,1.5*m.atr14/m.close));
 return {...trigger,time:now,barTime:last.time,reference:m.close,riskPct,stop:m.close*(1-riskPct),target:m.close*(1+2*riskPct),metrics:m,
  breakout:{...trigger.breakout,triggerTime:base.time,triggerClose:base.close,delay,confirmedExcess:change-indexChange,confirmedRvol:m.rvol}};
}
