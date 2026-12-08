// Phase2: predeclared responses to observed failure mechanisms. Offline only.
import {DailyPortfolio,feature,choose,marketRegime} from './regime-search.mjs';
export const RESPONSES=[
 {id:'response-01',kind:'rotation',review:'monthly',label:'월간 교체 + 매일 추세 위험 점검'},
 {id:'response-02',kind:'rotation',review:'adaptive',label:'고변동 주간 재검토 + 매일 추세 위험 점검'},
 {id:'response-03',kind:'hysteresis',label:'60일 추세 진입·청산 1% 간격'},
 {id:'response-04',kind:'switch',label:'추세 효율·변동성에 따른20/60일선 전환'},
 {id:'response-05',kind:'vol',label:'60일 추세 + 변동성25% 비중 조절'},
 {id:'response-06',kind:'crash',label:'60일 추세 + 급락 후3일 대기'},
 {id:'response-07',kind:'ensemble',label:'느린 추세·빠른 확인·주간 자산 교체 3분산'},
 {id:'response-08',kind:'rotation',review:'adaptive',targetVol:.25,label:'고변동 재검토·일일 위험 점검 + 변동성25% 비중'}
].map(c=>({...c,family:'response',cycle:'daily'}));
const BASE={family:'directional',trend:60,confirm:2,inverse:false},FAST={...BASE,trend:20},ROTATE={family:'dual',momentum:120,trend:60,top:1,cycle:'monthly'};
const monday=d=>{const t=new Date(d+'T00:00:00Z');t.setUTCDate(t.getUTCDate()-(t.getUTCDay()+6)%7);return t.toISOString().slice(0,10);};
export function efficiency(data,s,at,n=20){if(at<=n)return 0;let path=0;for(let i=at-n;i<at;i++){const a=data.assets[s][i],b=data.assets[s][i-1];if(!a||!b)return 0;path+=Math.abs(a.close-b.close);}const a=data.assets[s][at-1],b=data.assets[s][at-n-1];return path?Math.abs(a.close-b.close)/path:0;}
export function responseWeights(data,c,at,account){const state=account.responseState??={events:[]},date=data.dates[at],f=feature(data,'069500',at,20),slow=feature(data,'069500',at,60);let weights={};
 if(c.kind==='rotation'){
  const monthly=!state.rotationDate||date.slice(0,7)!==state.rotationDate.slice(0,7),weekly=!state.rotationDate||monday(date)!==monday(state.rotationDate),accelerate=c.review==='adaptive'&&f?.vol>.35;
  if(monthly||accelerate&&weekly){state.rotation=choose(data,ROTATE,at);state.rotationDate=date;state.events.push({date,type:'leader-review',accelerate});}
  weights={...state.rotation};for(const s of Object.keys(weights)){if(['357870'].includes(s))continue;const a=feature(data,s,at,60),b=feature(data,s,at,20);if(!a||!b||a.close<a.ma&&b.momentum<=0){delete weights[s];state.events.push({date,type:'daily-trend-veto',symbol:s});}}
 }else if(c.kind==='hysteresis'){
  const held=(account.positions['069500']?.quantity??0)>0;
  if(held&&slow?.close>=slow.ma*.99)weights={'069500':1};
  if(!held){let enter=true;for(let lag=0;lag<2;lag++){const a=feature(data,'069500',at-lag,60),b=feature(data,'069500',at-lag,20);enter&&=!!a&&a.close>a.ma*1.01&&b?.momentum>0;}if(enter)weights={'069500':1};}
 }else if(c.kind==='switch'){
  const fast=f?.vol<.35&&efficiency(data,'069500',at,20)>=.35;weights=choose(data,fast?FAST:BASE,at);state.events.push({date,type:'signal-mode',mode:fast?'fast':'slow'});
 }else if(c.kind==='ensemble'){
  if(!state.rotationDate||monday(date)!==monday(state.rotationDate)){state.rotation=choose(data,ROTATE,at);state.rotationDate=date;}
  for(const part of [choose(data,BASE,at),choose(data,{...BASE,confirm:1},at),state.rotation])for(const [s,w]of Object.entries(part))weights[s]=(weights[s]??0)+w/3;
 }else{
  weights=choose(data,BASE,at);
  if(c.kind==='crash'){
   const rows=data.assets['069500'],last=rows[at-1],prior=rows[at-2],three=rows[at-4],shock=last&&prior&&(last.close/prior.close-1<=-.05||three&&last.close/three.close-1<=-.08);
   if(shock){state.pauseUntil=Math.max(state.pauseUntil??-1,at+2);state.events.push({date,type:'completed-price-shock',resumeAfter:state.pauseUntil});}
   if((state.pauseUntil??-1)>=at)weights={};
  }
 }
 if(c.kind==='vol'||c.targetVol){const target=c.targetVol??.25,scale=Math.min(1,target/Math.max(.01,f?.vol??1));weights=Object.fromEntries(Object.entries(weights).map(([s,w])=>[s,w*scale]));}
 if(Object.values(weights).reduce((v,w)=>v+w,0)>1.00000001)throw Error('Response leverage');return weights;
}
export function simulateResponses(data,models=RESPONSES,costs=[5,10]){const accounts=costs.flatMap(bps=>models.map(c=>{const a=new DailyPortfolio(c,bps);a.basis=data.basis;return a;}));for(let at=0;at<data.dates.length;at++){const date=data.dates[at];if(date<data.start||date>data.end)continue;const regime=marketRegime(data,at);for(const a of accounts){if(date!==data.start)a.rebalance(data,at,responseWeights(data,a.config,at,a));a.mark(data,at,regime);}}return accounts.map(a=>({...a.result(),events:a.responseState?.events??[]}));}
