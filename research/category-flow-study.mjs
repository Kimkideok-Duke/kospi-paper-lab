// Current, bounded public membership snapshot: never point-in-time classification.
export const CATEGORY_MODELS=Object.freeze([
 {id:'sector-early',label:'업종 거래량 선점',kind:'flow',groupKind:'sector'},
 {id:'sector-confirmed',label:'업종 선점·가격 회복 확인',kind:'flow',groupKind:'sector',confirmed:true},
 {id:'theme-early',label:'테마 거래량 선점',kind:'flow',groupKind:'theme'},
 {id:'theme-confirmed',label:'테마 선점·가격 회복 확인',kind:'flow',groupKind:'theme',confirmed:true}
]);
export const CATEGORY_RULES=Object.freeze({historyDays:20,minimumMembers:3,groupShare:.01,shareLift:1.5,groupRelativeAmount:1.5,positiveBreadth:.5,leaderReturn:3,maximumReturn:2,minimumReturn:0,lagBehindLeaderPp:1,relativeVolume:2});
export class CategoryTape{
 constructor(stocks,snapshot){this.stocks=stocks;this.size=stocks.length*79;this.amount=new Float64Array(this.size);this.volume=new Float64Array(this.size);this.queue=[];const indexes=new Map(stocks.map(s=>[s.symbol,s.index]));this.groups=snapshot.categories.map((g,id)=>({...g,id,indexes:[...new Set(g.symbols.map(s=>indexes.get(s)).filter(i=>i!==undefined&&stocks[i].type==='STOCK'))]})).filter(g=>g.indexes.length>=3);}
 begin(){this.currentAmount=new Float64Array(this.size);this.currentVolume=new Float64Array(this.size);}
 sample(bucket,amounts,volumes){for(const [i,a]of amounts){this.currentAmount[i*79+bucket]=a;this.currentVolume[i*79+bucket]=volumes.get(i)??0;}}
 finish(){for(let i=0;i<this.size;i++){this.amount[i]+=this.currentAmount[i];this.volume[i]+=this.currentVolume[i];}this.queue.push([this.currentAmount,this.currentVolume]);if(this.queue.length>20){const [a,v]=this.queue.shift();for(let i=0;i<this.size;i++){this.amount[i]-=a[i];this.volume[i]-=v[i];}}}
 candidates(bucket,{amounts,volumes,quotes,signals,daily,start}){
  if(this.queue.length<20)return [];
  let market=0,expectedMarket=0;const valid=new Set();
  for(const [i,a]of amounts){const q=quotes.get(i),s=signals[i],expected=this.amount[i*79+bucket]/20;if(this.stocks[i].type!=='STOCK'||!s?.ma20||!q||q.time<start||!(expected>0))continue;valid.add(i);market+=a;expectedMarket+=expected;}
  if(!(market>0&&expectedMarket>0))return [];
  const byStock=new Map();
  for(const g of this.groups){const members=g.indexes.filter(i=>valid.has(i));if(members.length<3)continue;let a=0,e=0,positive=0,leader=-Infinity;
   for(const i of members){a+=amounts.get(i)??0;e+=this.amount[i*79+bucket]/20;const ret=(quotes.get(i).price/signals[i].close-1)*100;positive+=ret>0?1:0;leader=Math.max(leader,ret);}
   const share=a/market,lift=share/(e/expectedMarket),relative=a/e,breadth=positive/members.length;
   if(share<.01||lift<1.5||relative<1.5||breadth<.5||leader<3)continue;
   for(const i of members){const q=quotes.get(i),ret=(q.price/signals[i].close-1)*100,expectedVolume=this.volume[i*79+bucket]/20,rvol=expectedVolume>0?(volumes.get(i)??0)/expectedVolume:0,open=daily.get(i)?.open;if(ret<0||ret>2||leader-ret<1||rvol<2||!(q.price>=open))continue;
    const candidate={i,groupKind:g.kind,groupName:g.name,share,lift,relative,breadth,leaderReturn:leader,returnPct:ret,rvol,score:lift*Math.min(rvol,10)/(1+ret)};const key=g.kind+':'+i;if(!byStock.has(key)||byStock.get(key).score<candidate.score)byStock.set(key,candidate);
   }
  }return [...byStock.values()].sort((a,b)=>b.score-a.score||a.i-b.i);
 }
 coverage(){return {snapshotOnly:true,historicalMembershipVerified:false,groups:this.groups.length,sectors:this.groups.filter(g=>g.kind==='sector').length,themes:this.groups.filter(g=>g.kind==='theme').length,stocks:new Set(this.groups.flatMap(g=>g.indexes)).size,maximumVisibleList:100};}
}
