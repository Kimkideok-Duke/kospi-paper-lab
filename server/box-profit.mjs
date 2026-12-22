// Only the primary KR box ledger supplies this signal. Times denote completed bars.
const minute=60000;
const volume=rows=>rows.reduce((n,r)=>n+r.volume,0);
const vwap=rows=>rows.reduce((n,r)=>n+r.close*r.volume,0)/volume(rows);
function complete(rows,count,bar){
 return rows.length===count&&rows.every((r,i)=>r.time===bar-(count-1-i)*minute&&r.volume>0);
}
export function boxProfitSignal({rows,index,bar,entryBar,price,factor,stage=0}){
 const elapsed=(bar-entryBar)/minute;
 if(!Number.isInteger(elapsed)||elapsed<4||elapsed>=120||![2,-2].includes(factor)||!(price>0)||stage>=2)return;
 const market=index.slice(-30),a=rows.slice(-Math.max(31,elapsed));
 if(!complete(market,30,bar)||!complete(a,Math.max(31,elapsed),bar))return;
 const sign=Math.sign(factor),last=market.at(-1).close;
 if(sign*(last/market.at(-16).close-1)>=.0025&&sign*(last-vwap(market))>0)return;
 const c=a.at(-1);
 if(!stage){
  const high=Math.max(...a.slice(-elapsed,-3).map(r=>r.high));
  if(high<price*1.005||a.slice(-3).some(r=>r.high>high)||c.close<=price*1.0013||
     volume(a.slice(-3))/3>.5*volume(a.slice(-8,-3))/5)return;
  return {bar,step:1};
 }
 if(stage===1&&c.close<c.open&&c.volume>=2*volume(a.slice(-6,-1))/5&&
    c.close<vwap(a.slice(-30))&&a.at(-2).close<vwap(a.slice(-31,-1)))return {bar,step:2};
}
