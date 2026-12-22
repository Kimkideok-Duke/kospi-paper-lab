import {BOX,eligibleBox,OPENING,matchesOpening} from './scalp-direction.mjs';
export const LIQUIDITY_VERSION='liquidity-first-v2-top30';
export const LIQUIDITY_RULES=Object.freeze({KR:{currency:'KRW',minimum5:500000000,minimum15:2000000000},US:{currency:'USD',minimum5:1000000,minimum15:5000000}});
const fixed={KR:{bull:'069500',bear:'114800'},US:{bull:'SPY',bear:'SH'}};
export function enableLiquidityPolicy(s,market,now){
 if(s.liquidityPolicy?.version===LIQUIDITY_VERSION)return false;
 s.liquidityPolicy={version:LIQUIDITY_VERSION,enabled:true,market,appliedAt:now,top:30,rankTtlMs:600000,barTtlMs:360000,...LIQUIDITY_RULES[market]};
 if(s.liquiditySnapshot){const entries=Object.fromEntries(Object.entries(s.liquiditySnapshot.entries??{}).filter(([,v])=>Number.isInteger(v.rank)&&v.rank>=1&&v.rank<=30));s.liquiditySnapshot.entries=entries;s.liquiditySnapshot.symbols=(s.liquiditySnapshot.symbols??[]).filter(symbol=>entries[symbol]);}
 for(const o of s.paperOrders??[])if(o.side==='BUY'&&['PENDING','PARTIAL_FILLED'].includes(o.status)){o.status='CANCELED';o.note='유동성 우선 기준 적용: 미체결 매수 잔량 재평가';}
 s.versions??=[];if(s.paperModel)s.paperModel.version=s.paperModel.code+':'+(s.versions.length+1)+':'+LIQUIDITY_VERSION;
 s.versions.push({id:s.paperModel?.version??LIQUIDITY_VERSION,time:now,tradeCount:s.trades.length,rules:'거래대금 상위30 우선 · 최근5/15분 추정 거래대금·거래 지속성·호가/양방향 잔량 검사 · 기존 보유 강제매도 없음 · 기존 전략/단계매수/비용/위험 유지'});return true;
}
export function updateLiquidityRankings(s,rankings,{market,now,start}){
 if(!s.liquidityPolicy?.enabled)return;
 const at=Date.parse(rankings?.rankedAt),valid=Number.isFinite(at)&&at>=start&&at<=now+3000&&now-at<=s.liquidityPolicy.rankTtlMs&&Array.isArray(rankings?.rankings);
 const entries={},symbols=[];if(valid)for(const r of rankings.rankings){if(symbols.length>=30)break;if(!/^[A-Za-z0-9.-]{1,20}$/.test(r.symbol??'')||(r.currency!=null&&r.currency!==LIQUIDITY_RULES[market].currency)||entries[r.symbol])continue;symbols.push(r.symbol);entries[r.symbol]={rank:symbols.length,tradingAmount:Number(r.tradingAmount)>0?Number(r.tradingAmount):null};}
 s.liquiditySnapshot={market,start,rankedAt:Number.isFinite(at)?at:null,checkedAt:now,status:valid&&symbols.length?'ready':'unavailable',symbols,entries};
}
export function liquidityRankDecision(s,stock,now){
 if(!s.liquidityPolicy?.enabled)return {allowed:true,enabled:false};
 const a=(stock.leveraged||stock.tacticalIntraday?.leveraged)?s.runnerRank:s.liquiditySnapshot,market=s.liquidityPolicy.market,f=fixed[market];
 const opening=s.minuteScalp&&matchesOpening(s.openingETF,market)&&s.openingETF?.symbol===stock.symbol&&stock.tacticalIntraday?.kind===OPENING;
 const box=s.minuteScalp&&s.boxEnabled&&eligibleBox(s,s.openingETF,market)&&s.openingETF.symbol===stock.symbol&&stock.tacticalIntraday?.kind===BOX;
 const special=box||opening||stock.type==='ETF'&&((stock.symbol===f?.bull&&!!stock.directional)||(stock.symbol===f?.bear&&!!stock.inverse));
 const fresh=a?.status==='ready'&&a.rankedAt<=now+3000&&now-a.rankedAt<=s.liquidityPolicy.rankTtlMs;
 const rawRank=fresh?a.entries?.[stock.symbol]?.rank:null;
 const rank=Number.isInteger(rawRank)&&rawRank>=1&&rawRank<=30?rawRank:null;
 return {allowed:!!rank||special,version:LIQUIDITY_VERSION,market,rank:rank??null,rankedAt:fresh?a.rankedAt:null,rankExemption:special?'APPROVED_DIRECTIONAL_ETF':null,reason:rank?'거래대금 상위30':special?'별도 지수/인버스 ETF: 실제 거래대금·호가 검사 필요':fresh?'거래대금 상위30 밖':'최신 거래대금 순위 확인 불가'};
}
export function liquidUniverse(s,universe,now){if(!s.liquidityPolicy?.enabled)return universe;return universe.filter(p=>liquidityRankDecision(s,p,now).allowed).sort((a,b)=>(s.liquiditySnapshot.entries[a.symbol]?.rank??101)-(s.liquiditySnapshot.entries[b.symbol]?.rank??101));}
export function liquidityDecision(s,stock,now,{book=null,quantity=null,price=null,heldQuantity=0,requireBook=false}={}){
 const rank=liquidityRankDecision(s,stock,now);if(rank.enabled===false)return rank;if(!rank.allowed)return rank;
 const policy=s.liquidityPolicy,m=s.runnerMetrics?.[stock.symbol]??s.adaptiveStrategy?.assets?.[stock.symbol]?.indicators;
 const fail=reason=>({...rank,allowed:false,reason});
 if(m?.status!=='ready'||!Number.isFinite(m.asOf)||m.asOf>now+3000||now-m.asOf>policy.barTtlMs||!Number.isFinite(m.barTime)||m.barTime>now||now-m.barTime>420000)return fail('최근 완료 분봉 유동성 자료 부족·만료');
 const fields=[m.turnover5,m.turnover15,m.activeBars5,m.activeBars15,m.largestBarShare15];if(!fields.every(Number.isFinite)||m.turnover5<policy.minimum5||m.turnover15<policy.minimum15)return fail('최근5·15분 절대 거래대금 부족');
 if(m.activeBars5<4||m.activeBars15<12||m.largestBarShare15>.6)return fail('거래 지속성 부족 또는 단일 분봉 편중');
 const result={...rank,allowed:true,reason:'거래대금·거래 지속성 확인',barTime:m.barTime,metricsAt:m.asOf,turnover5:m.turnover5,turnover15:m.turnover15,activeBars5:m.activeBars5,activeBars15:m.activeBars15,largestBarShare15:m.largestBarShare15,currency:policy.currency};
 if(!requireBook)return result;
 const at=Date.parse(book?.timestamp),levels=side=>(book?.[side]??[]).map(l=>({price:Number(l.price),volume:Number(l.volume)})).filter(l=>Number.isFinite(l.price)&&l.price>0&&Number.isFinite(l.volume)&&l.volume>0);
 const asks=levels('asks').sort((a,b)=>a.price-b.price).slice(0,5),bids=levels('bids').sort((a,b)=>b.price-a.price).slice(0,5),ask=asks[0]?.price,bid=bids[0]?.price;
 if(book?.currency!==policy.currency||!Number.isFinite(at)||at>now+3000||now-at>30000||!(ask>=bid&&bid>0)||(ask/bid-1)*100>.2)return fail('최신 양방향 호가 또는0.2% 간격 확인 실패');
 if(!(Number.isFinite(quantity)&&quantity>0&&Number.isFinite(price)&&price>0))return fail('주문 수량·가격 확인 실패');
 const participation=(s.paperModel?.config?.participationPct??10)/100,capacity=(rows,side)=>rows.reduce((n,l)=>n+Math.max(0,Math.floor(Math.floor(l.volume)*participation)-(s.liquidityUsage?.[stock.symbol+':'+side+':'+at+':'+l.price]?.quantity??0)),0),askCapacity=capacity(asks.filter(l=>l.price<=price),'BUY'),bidCapacity=capacity(bids.filter(l=>l.price>=bid*.998),'SELL');
 const amount=quantity*Math.max(price,ask);
 if(quantity>askCapacity||heldQuantity+quantity>bidCapacity)return fail('예정 주문·매수 후 보유 수량 대비 호가 잔량 부족');
 if(amount>m.turnover5*.01||amount>m.turnover15*.003)return fail('예정 주문 대비 최근 거래대금 부족');
 return {...result,bookTime:at,spreadPct:(ask/bid-1)*100,askCapacity,bidCapacity,orderQuantity:quantity,postBuyQuantity:heldQuantity+quantity,reason:'거래대금·지속성·호가·양방향 잔량 확인'};
}
