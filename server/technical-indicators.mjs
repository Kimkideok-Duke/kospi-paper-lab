// Completed minute bars only. No API, clock reads, account mutations or external libraries.
const mean=xs=>xs.reduce((s,x)=>s+x,0)/xs.length;
export function ema(xs,n){const out=Array(xs.length).fill(null);if(xs.length<n)return out;out[n-1]=mean(xs.slice(0,n));const k=2/(n+1);for(let i=n;i<xs.length;i++)out[i]=xs[i]*k+out[i-1]*(1-k);return out;}
function wilder(xs,n){const out=Array(xs.length).fill(null);if(xs.length<n)return out;out[n-1]=mean(xs.slice(0,n));for(let i=n;i<xs.length;i++)out[i]=(out[i-1]*(n-1)+xs[i])/n;return out;}
function rsi(xs,n=14){if(xs.length<=n)return null;const changes=xs.slice(1).map((v,i)=>v-xs[i]),up=wilder(changes.map(v=>Math.max(0,v)),n).at(-1),down=wilder(changes.map(v=>Math.max(0,-v)),n).at(-1);return down===0?(up===0?50:100):100-100/(1+up/down);}
function stochastic(rows){const ks=rows.map((r,i)=>{if(i<13)return null;const tail=rows.slice(i-13,i+1),lo=Math.min(...tail.map(x=>x.low)),hi=Math.max(...tail.map(x=>x.high));return hi===lo?50:(r.close-lo)/(hi-lo)*100;});return {k:ks.at(-1),previousK:ks.at(-2),d:mean(ks.slice(-3))};}
export function technicalIndicators(series,{now,start,currency}){
 if(!Array.isArray(series?.candles))return {status:'invalid',reason:'분봉 목록 검증 실패'};
 const end=Math.floor(now/60000)*60000,byTime=new Map();
 for(const c of series?.candles??[]){const time=Date.parse(c.timestamp);if(!Number.isFinite(time)||time<=start||time>end||c.currency!==currency)continue;
  const b={time,open:Number(c.openPrice),high:Number(c.highPrice),low:Number(c.lowPrice),close:Number(c.closePrice),volume:Number(c.volume)};
  if(c.volume==null||c.volume===''||![b.open,b.high,b.low,b.close].every(v=>Number.isFinite(v)&&v>0)||!Number.isFinite(b.volume)||b.volume<0||b.low>Math.min(b.open,b.close)||b.high<Math.max(b.open,b.close)||b.high<b.low)return {status:'invalid',reason:'OHLCV 검증 실패'};
  const old=byTime.get(time);if(old&&JSON.stringify(old)!==JSON.stringify(b))return {status:'invalid',reason:'동일 시각 분봉 충돌'};byTime.set(time,b);
 }
 const all=[...byTime.values()].sort((a,b)=>a.time-b.time);let from=all.length-1;while(from>0&&all[from].time-all[from-1].time===60000)from--;
 const rows=all.slice(Math.max(0,from)).slice(-61);if(rows.length<35||now-(rows.at(-1)?.time??0)>180000)return {status:'insufficient',reason:'연속 완료 1분봉 35개 또는 최신 봉 부족',bars:rows.length};
 const xs=rows.map(r=>r.close),last=rows.at(-1),fast=ema(xs,9),slow=ema(xs,21),e12=ema(xs,12),e26=ema(xs,26),macd=xs.map((_,i)=>e26[i]===null?null:e12[i]-e26[i]).filter(v=>v!==null),signal=ema(macd,9),histogram=macd.at(-1)-signal.at(-1),previousHistogram=macd.at(-2)-signal.at(-2);
 const trs=rows.slice(1).map((r,i)=>Math.max(r.high-r.low,Math.abs(r.high-rows[i].close),Math.abs(r.low-rows[i].close))),atr=wilder(trs,14).at(-1);
 const plus=rows.slice(1).map((r,i)=>{const up=r.high-rows[i].high,down=rows[i].low-r.low;return up>down&&up>0?up:0;}),minus=rows.slice(1).map((r,i)=>{const up=r.high-rows[i].high,down=rows[i].low-r.low;return down>up&&down>0?down:0;});
 const trSmooth=wilder(trs,14),pSmooth=wilder(plus,14),mSmooth=wilder(minus,14),dx=[];let plusDI=0,minusDI=0;
 for(let i=13;i<trs.length;i++){plusDI=trSmooth[i]?pSmooth[i]/trSmooth[i]*100:0;minusDI=trSmooth[i]?mSmooth[i]/trSmooth[i]*100:0;dx.push(plusDI+minusDI?Math.abs(plusDI-minusDI)/(plusDI+minusDI)*100:0);}
 const adx=wilder(dx,14).at(-1),tail=xs.slice(-20),middle=mean(tail),std=Math.sqrt(mean(tail.map(v=>(v-middle)**2))),upper=middle+2*std,lower=middle-2*std;
 const previousTail=xs.slice(-21,-1),previousMiddle=mean(previousTail),previousLower=previousMiddle-2*Math.sqrt(mean(previousTail.map(v=>(v-previousMiddle)**2)));
 const volume=rows.reduce((s,r)=>s+r.volume,0),vwap=volume?rows.reduce((s,r)=>s+(r.high+r.low+r.close)/3*r.volume,0)/volume:null;
 const recent=rows.slice(-5).reduce((s,r)=>s+r.volume,0),prior=rows.slice(-15,-5).reduce((s,r)=>s+r.volume,0)/2,rvol=prior>0?recent/prior:null;
 const recent5=rows.slice(-5),recent15=rows.slice(-15),turnover5=recent5.reduce((n,r)=>n+r.close*r.volume,0),turnover15=recent15.reduce((n,r)=>n+r.close*r.volume,0),activeBars5=recent5.filter(r=>r.volume>0).length,activeBars15=recent15.filter(r=>r.volume>0).length,largestBarShare15=turnover15>0?Math.max(...recent15.map(r=>r.close*r.volume))/turnover15:1;
 const flow=rows.slice(-10).reduce((s,r,i)=>s+Math.sign(r.close-rows[rows.length-11+i].close)*r.volume,0),flowVolume=rows.slice(-10).reduce((s,r)=>s+r.volume,0);
 return {status:'ready',asOf:now,barTime:last.time,firstTime:rows[0].time,bars:rows.length,timeframe:'1m',turnover5,turnover15,activeBars5,activeBars15,largestBarShare15,turnoverBasis:'SUM_MINUTE_CLOSE_TIMES_VOLUME',barOpen:last.open,barHigh:last.high,previousHigh:rows.at(-2).high,close:last.close,previousClose:xs.at(-2),rsi14:rsi(xs),previousRsi14:rsi(xs.slice(0,-1)),ema9:fast.at(-1),ema21:slow.at(-1),emaSlopePct:(fast.at(-1)/fast.at(-2)-1)*100,
  macd:{value:macd.at(-1),signal:signal.at(-1),histogram,previousHistogram},bollinger:{middle,upper,lower,previousLower,percentB:upper>lower?(last.close-lower)/(upper-lower):.5,widthPct:(upper-lower)/middle*100},atr14:atr,atrPct:atr/last.close*100,adx14:adx,plusDI,minusDI,stochastic:stochastic(rows),vwap,vwapBasis:'ROLLING_COMPLETED_MINUTE_BARS',rvol,rvolBasis:'LAST_5_VS_PRIOR_10_MINUTES',obvDelta10:flow,obvPressure:flowVolume?flow/flowVolume:null};
}
