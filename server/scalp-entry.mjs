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
 return {score,rvol:m.rvol,atrPct:m.atrPct,location,body,firm,active,impulse,movement};
}

export function scalpCheck(direction,profile){
 if(!profile)return '거래량·완료봉 자료 부족';
 if(direction==='DOWN')return profile.movement?null:'인버스 1분 ATR 비율 0.25% 미만';
 if(profile.active)return '최근 5분 거래량 진정 대기';
 return profile.firm?null:'전봉 종가 돌파·봉 상단 마감·과열 해소 대기';
}
