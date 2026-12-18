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
