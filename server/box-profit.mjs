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

// KODEX 200 session VWAP proxy, weighted by each completed minute's volume.
export function inverseProfitSignal({rows,index,start,bar,entryBar,price,stage=0,filledBar}){
 const elapsed=(bar-entryBar)/minute,count=(bar-start)/minute;
 if(!Number.isInteger(elapsed)||elapsed<2||elapsed>=120||entryBar<start||count<10||
    !(price>0)||!complete(index,count,bar))return;
 const held=rows.slice(-elapsed);
 if(!complete(held,elapsed,bar)||held.at(-1).close<=price*1.0013)return;
 const above=n=>{const a=index.slice(0,index.length-n);return a.at(-1).close>vwap(a);};
 if(!above(0)||!above(1))return;
 if(stage===0){
  if(above(2)||Math.max(...held.map(r=>r.high))<price*1.005)return;
  const surge=[index.length-2,index.length-1].some(i=>index[i].close>index[i].open&&
   index[i].volume>=1.5*volume(index.slice(i-5,i))/5);
  if(surge)return {bar,step:1};
 }
 if(stage===1&&filledBar>entryBar&&bar>=filledBar+5*minute){
  const low=a=>Math.min(...a.map(r=>r.low)),last=index.at(-1).close;
  if(low(index.slice(-5))>low(index.slice(-10,-5))&&
     last>Math.max(...index.slice(-6,-1).map(r=>r.high))&&last>=index.at(-6).close*1.0015)
   return {bar,step:2};
 }
}
