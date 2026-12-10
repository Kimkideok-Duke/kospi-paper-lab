// Fixed exploratory research scenarios. No operating account or API dependency.
export const ETF_POOL=['069500','229200','360750','411060','148070','357870'];
const taxable=new Set(['411060','148070','360750','357870']),avg=a=>a.reduce((n,x)=>n+x,0)/a.length;
export const EXTENSIONS=[{id:'etf-base',label:'기존 6ETF 대응형·단계 진입',kind:'etf'},{id:'mixed-top3',label:'6ETF+일반주식 상위3 자산배분',kind:'mixed'},{id:'hybrid-70-30',label:'ETF70%+일반주식30% 당일매매',kind:'hybrid'},{id:'stocks-day',label:'일반주식 최대3종목 당일매매',kind:'day'}];
export function extensionFeature(data,symbol,at){
 const key=symbol+':'+at;data.featureCache??=new Map();if(data.featureCache.has(key))return data.featureCache.get(key);
 const a=data.assets[symbol],rows=a?.slice(at-121,at);let result=null;
 if(at>=121&&rows?.length===121&&rows.every(b=>b&&b.close>0&&Number.isFinite(b.close)&&b.volume>=0)){
  const last=rows.at(-1),tail=rows.slice(-20),r=tail.slice(1).map((b,i)=>b.close/tail[i].close-1),mu=avg(r),amounts=tail.map(b=>b.amount??b.close*b.volume).sort((a,b)=>a-b);
  const discontinuity=(data.stockCodes.has(symbol)||data.quarantineCodes?.has(symbol))&&rows.some((b,i)=>i&&Math.abs(b.close/rows[i-1].close-1)>.35);
  if(!discontinuity)result={close:last.close,ma60:avg(rows.slice(-60).map(b=>b.close)),momentum120:last.close/rows[0].close-1,momentum20:last.close/rows.at(-21).close-1,vol20:Math.sqrt(avg(r.map(x=>(x-mu)**2))*252),volume20:avg(tail.map(b=>b.volume)),amount20:amounts[10],lastVolume:last.volume};
 }
 data.featureCache.set(key,result);return result;
}
const monday=date=>{const d=new Date(date+'T00:00:00Z');d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);return d.toISOString().slice(0,10);};
export function extensionWeights(data,config,at,state){
 const f=s=>extensionFeature(data,s,at),market=f('069500');if(!market)return {};
 const scale=Math.min(1,.25/Math.max(.01,market.vol20));
 const eligibleStocks=[...data.stockCodes].map(symbol=>({symbol,m:f(symbol)})).filter(x=>x.m&&x.m.close>=1000&&x.m.amount20>=1e9).sort((a,b)=>b.m.amount20-a.m.amount20||a.symbol.localeCompare(b.symbol)).slice(0,30);
 const date=data.dates[at],due=!state.reviewDate||date.slice(0,7)!==state.reviewDate.slice(0,7)||market.vol20>.35&&monday(date)!==monday(state.reviewDate);
 if(due){const liquidThemes=new Set([...(data.themeCodes??[])].map(symbol=>({symbol,m:f(symbol)})).filter(x=>x.m&&x.m.amount20>=1e9&&x.m.close>=1000).sort((a,b)=>b.m.amount20-a.m.amount20||a.symbol.localeCompare(b.symbol)).slice(0,30).map(x=>x.symbol));const basePool=(config.pool??ETF_POOL).filter(s=>!data.themeCodes?.has(s)||liquidThemes.has(s));const pool=config.kind==='mixed'?[...basePool,...eligibleStocks.map(x=>x.symbol)]:basePool;
  let ranked=pool.map(symbol=>({symbol,m:f(symbol)})).filter(x=>x.m?.momentum120>0&&x.m.close>x.m.ma60).sort((a,b)=>b.m.momentum120-a.m.momentum120||a.symbol.localeCompare(b.symbol));
  if(config.distinctThemes){const seen=new Set();ranked=ranked.filter(x=>{const group=data.themeGroups?.[x.symbol];if(!group)return true;if(seen.has(group))return false;seen.add(group);return true;});}
  const leaders=ranked.slice(0,config.topN??(config.kind==='mixed'?3:1));
  state.leaders=leaders.map(x=>x.symbol);state.reviewDate=date;
 }
 const live=(state.leaders??[]).filter(s=>{const m=f(s);return m&&(s==='357870'||!(m.close<m.ma60&&m.momentum20<=0));});
 const stocks=market.close>market.ma60&&market.momentum20>0?eligibleStocks.filter(x=>x.m.momentum20>0&&x.m.close>x.m.ma60).sort((a,b)=>b.m.momentum20-a.m.momentum20||a.symbol.localeCompare(b.symbol)).slice(0,3).map(x=>x.symbol):[];
 const weights={};if(config.kind!=='day')for(const s of live)weights[s]=(config.kind==='hybrid'?.7:1)*scale/Math.max(1,state.leaders.length);
 if(['hybrid','day'].includes(config.kind))for(const s of stocks)weights[s]=(config.kind==='hybrid'?.3:.9)*scale/stocks.length;
 return weights;
}
export function extensionCosts(symbol,side,price,quantity,entry,stockCodes){
 const gross=side==='BUY'?Math.ceil(price*quantity):Math.floor(price*quantity),fee=Math.ceil(gross*.00015);
 const tax=side!=='SELL'?0:stockCodes.has(symbol)?Math.floor(gross*.002):taxable.has(symbol)?Math.floor(Math.max(0,price-entry)*quantity*.154):0;
 return {gross,fee,tax,cash:side==='BUY'?gross+fee:gross-fee-tax};
}
export class ExtensionAccount{
 constructor(config,bps,data){this.config=config;this.bps=bps;this.data=data;this.cash=1e7;this.positions={};this.trades=[];this.daily=[];this.costs=0;this.peak=1e7;this.mdd=0;this.state={};this.lastPrices={};this.stageDenials=0;this.missingMarks=0;this.residualDays=0;}
 price(p,side){return p+(side==='BUY'?1:-1)*Math.max(5,p*this.bps/10000);}
 value(prices,net=false){let total=this.cash;for(const [s,p]of Object.entries(this.positions)){const mark=prices[s]??this.lastPrices[s]??p.entry;total+=net?extensionCosts(s,'SELL',this.price(mark,'SELL'),p.quantity,p.entry,this.data.stockCodes).cash:p.quantity*mark;}return total;}
 trade(symbol,side,quantity,bar,at,budget=Infinity){
  const m=extensionFeature(this.data,symbol,at),p=this.positions[symbol];if(!m||!bar||!(bar.open>0&&bar.volume>0))return 0;
  this.usage??={};const useKey=symbol+':'+side;
  quantity=Math.min(quantity,Math.max(0,Math.floor(m.volume20*.01)-(this.usage[useKey]??0)),side==='SELL'?p?.quantity??0:Infinity);const price=this.price(bar.open,side);
  if(side==='BUY'){const available=Math.min(this.cash,budget);quantity=Math.min(quantity,Math.floor(available/(price*1.00015)));while(quantity>0&&extensionCosts(symbol,side,price,quantity,0,this.data.stockCodes).cash>available)quantity--;}
  if(!(quantity>0))return 0;const c=extensionCosts(symbol,side,price,quantity,p?.entry??0,this.data.stockCodes);
  if(side==='BUY'){const old=p?.quantity??0;this.positions[symbol]={quantity:old+quantity,entry:((p?.entry??0)*old+price*quantity)/(old+quantity),lastBuy:price,lastAt:at,stages:(p?.stages??0)+1};this.cash-=c.cash;}
  else{p.quantity-=quantity;this.cash+=c.cash;if(!p.quantity)delete this.positions[symbol];}
  this.usage[useKey]=(this.usage[useKey]??0)+quantity;this.costs+=c.fee+c.tax;this.trades.push({date:this.data.dates[at],symbol,side,quantity,price,...c,accountCash:this.cash});if(this.cash<0)throw Error('Negative cash');return quantity;
 }
 step(at){this.usage={};const data=this.data,date=data.dates[at],bars=Object.fromEntries(Object.keys(data.assets).flatMap(s=>data.assets[s][at]?[[s,data.assets[s][at]]]:[])),opens=Object.fromEntries(Object.entries(bars).map(([s,b])=>[s,b.open])),weights=extensionWeights(data,this.config,at,this.state),equity=this.value(opens),initial=equity;
  for(const [s,p]of Object.entries(this.positions)){const w=weights[s]??0,price=opens[s];if(!price){this.missingMarks++;continue;}if(!w||p.quantity*price/equity-w>=.03)this.trade(s,'SELL',Math.max(0,p.quantity-Math.floor(equity*w/price)),bars[s],at);}
  for(const [s,w]of Object.entries(weights).sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]))){const b=bars[s],p=this.positions[s];if(!b||w<=0)continue;const cap=equity*.3,needed=Math.max(0,equity*w-(p?.quantity??0)*b.open),budget=Math.min(cap,this.cash,needed);
   if(p){const prev=data.assets[s][at-1],prev2=data.assets[s][at-2],m=extensionFeature(data,s,at);if(at-p.lastAt<2||!prev||!prev2||!(prev.close>p.entry&&prev2.close>p.entry&&prev.close>p.lastBuy&&b.open>p.lastBuy&&m.lastVolume>=m.volume20)){this.stageDenials++;continue;}}
   this.trade(s,'BUY',Math.floor(budget/this.price(b.open,'BUY')),b,at,budget);
  }
  // Close-auction proxy for the explicitly intraday stock sleeve only.
  if(['hybrid','day'].includes(this.config.kind))for(const [s,p]of Object.entries(this.positions))if(data.stockCodes.has(s)){const b=bars[s];if(b)this.trade(s,'SELL',p.quantity,{...b,open:b.close},at);}
  if(['hybrid','day'].includes(this.config.kind)&&Object.keys(this.positions).some(s=>data.stockCodes.has(s)))this.residualDays++;
  const closes=Object.fromEntries(Object.entries(bars).map(([s,b])=>[s,b.close]));Object.assign(this.lastPrices,closes);const net=this.value(closes,true),prior=this.daily.at(-1)?.net??1e7;this.peak=Math.max(this.peak,net);this.mdd=Math.max(this.mdd,(1-net/this.peak)*100);this.daily.push({date,net,return:net/prior-1,cash:this.cash,invested:(this.value(closes)-this.cash)/this.value(closes),startEquity:initial});
 }
 result(){return {id:this.config.id,label:this.config.label,bps:this.bps,basis:this.data.basis,start:this.daily[0]?.date,end:this.daily.at(-1)?.date,returnPct:(this.daily.at(-1).net/1e7-1)*100,mdd:this.mdd,costs:this.costs,trades:this.trades.length,stockTrades:this.trades.filter(t=>this.data.stockCodes.has(t.symbol)).length,avgClosingInvestedPct:avg(this.daily.map(d=>d.invested))*100,stageDenials:this.stageDenials,missingMarks:this.missingMarks,residualDays:this.residualDays,daily:this.daily,ledger:this.trades,holdings:this.positions,terminal:{cash:this.cash,marks:Object.fromEntries(Object.keys(this.positions).map(s=>[s,this.lastPrices[s]]))}};}
}
export function simulateExtensions(data,configs=EXTENSIONS,costs=[5,10]){const accounts=costs.flatMap(b=>configs.map(c=>new ExtensionAccount(c,b,data)));let anchored=false;for(let i=0;i<data.dates.length;i++){const d=data.dates[i];if(d<data.start||d>data.end)continue;if(!anchored){for(const a of accounts)a.daily.push({date:d,net:1e7,return:0,cash:1e7,invested:0});anchored=true;continue;}for(const a of accounts)a.step(i);}return accounts.map(a=>a.result());}
