export const MODEL='momentum-runner-v1';
export function momentumEntry(m,rows,now){
 if(m?.status!=='ready'||rows.length<15||!(m.atr14>0&&m.close>=m.vwap&&m.emaSlopePct>0))return null;
 const tail=rows.slice(-15);
 if(!tail.every((b,i)=>b.time===m.barTime-(14-i)*60000&&b.close>0)||m.barTime>now||now-m.barTime>120000)return null;
 const momentum=100*(m.close/tail[0].close-1),recent=100*(m.close/tail[9].close-1);
 if(!(recent>=.2&&momentum>.15&&momentum<4))return null;
 const riskPct=Math.max(.004,Math.min(.02,1.5*m.atr14/m.close));
 return {kind:momentum>=1?'MOMENTUM_FAST':'MOMENTUM_DIP',time:now,barTime:m.barTime,reference:m.close,
  riskPct,stop:m.close*(1-riskPct),target:m.close*(1+2*riskPct),metrics:m,momentum,recent,model:MODEL};
}

export const RUNNER='momentum-open-v2';
export const longEtfs={
 KR:'122630 123320 152500 233740 488080 494310 0193T0 0195S0 0193W0 0194T0 0195R0 0192L0 0192M0 0080Y0 0100K0 0104G0'.split(' '),
 US:'TQQQ QLD SSO UPRO SPXL TNA SOXL FAS LABU TECL'.split(' ')
};
export function longEquityETF(row,market){
 const factor=Number(row?.leverageFactor);
 return longEtfs[market]?.includes(row?.symbol)&&row.status==='ACTIVE'&&row.currency===(market==='US'?'USD':'KRW')&&
  String(row.securityType).includes('ETF')&&factor>1&&factor<=(market==='US'?3:2)&&!!row.name;
}
// Only metrics available from 15 consecutive regular-session bars. Never report
// a full MACD/ADX snapshot before the standard indicator warm-up.
export function openingMetrics(rows,now){
 const a=rows.slice(-15),b=a.at(-1);
 if(a.length!==15||!(now>=b.time&&now-b.time<=120000)||!a.every((x,i)=>x.time===b.time-(14-i)*60000&&
    [x.open,x.close,x.low,x.high,x.volume].every(Number.isFinite)&&x.low>0&&x.low<=Math.min(x.open,x.close)&&x.high>=Math.max(x.open,x.close)&&x.volume>=0))return null;
 const sum=(xs,fn)=>xs.reduce((v,x)=>v+fn(x),0),p=a[13],v=x=>x.volume,amount=x=>x.volume*x.close;
 const last=a.slice(-5),total=sum(a,v),prior=total-sum(last,v);
 if(!prior||!b.volume)return null;
 const atr14=a.slice(1).reduce((n,x,i)=>n+Math.max(x.high-x.low,Math.abs(x.high-a[i].close),Math.abs(x.low-a[i].close)),0)/14;
 const ema=a.slice(1,-1).reduce((e,x)=>e*.8+x.close*.2,a[0].close);
 return {status:'ready',openingOnly:true,barTime:b.time,asOf:now,close:b.close,previousHigh:p.high,previousClose:p.close,barOpen:b.open,barHigh:b.high,
  emaSlopePct:20*(b.close/ema-1),atr14,atrPct:100*atr14/b.close,vwap:sum(a,x=>v(x)*(x.high+x.low+x.close)/3)/total,
  rvol:2*sum(last,v)/prior,turnover5:sum(last,amount),turnover15:sum(a,amount),activeBars5:last.filter(v).length,activeBars15:a.filter(v).length,
  largestBarShare15:Math.max(...a.map(amount))/sum(a,amount)};
}
export function runnerSignal(m,rows,index,now,{early=false,leveraged=false,standard=false}={}){
 if(!m)return null;
 const g=momentumEntry(m,rows,now),b=rows.at(-1),idx=index.slice(-6);
 if(!g||!b.volume||!(m.rvol>0)||idx.length!==6||!idx.every((x,i)=>x.close>0&&x.time===b.time-(5-i)*60000))return null;
 const excess=g.recent-100*(idx[5].close/idx[0].close-1);
 const surge=excess>=.3&&b.close>b.open&&b.close>m.previousHigh&&m.rvol>=1.2;
 if(!standard&&!(excess>=.3&&b.close>=m.previousClose&&b.close>b.open))return null;
 const fast=surge&&g.momentum>=1;
 return {...g,kind:fast?'MOMENTUM_FAST':'MOMENTUM_DIP',runner:RUNNER,early,leveraged,excess,
  independent:!standard,entryLow:Math.min(...rows.slice(-5).map(x=>x.low))};
}
export function canWait(t,m,now,price){
 return t.runner===RUNNER&&m?.status==='ready'&&m.barTime>t.barTime&&m.barTime<=now&&now-m.barTime<=120000&&
  m.rvol>=1&&m.emaSlopePct>0&&price>=m.vwap&&price>t.entryLow&&m.close>=m.previousClose;
}
