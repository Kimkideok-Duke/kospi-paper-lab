import{activeOrder,defaults}from'./paper-model.mjs';
import{krTradeWindow}from'./kr-sessions.mjs';
import{usTradeWindow}from'./us-sessions.mjs';
import{marketDate}from'./strategy-policy.mjs';
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
function result(state,request){const o=state.paperOrders.find(o=>o.id===request.orderId);return{...request,status:o?.status??'UNKNOWN',filledQuantity:o?.filledQuantity??0,
 message:o?.status==='FILLED'?'모의 전량 매도가 체결됐습니다.':'모의 전량 매도 요청을 접수했습니다. 최신 호가에서 체결 여부를 확인합니다.'};}
export function enqueuePaperSale(state,market,symbol,requestId,now){
 if(!['KR','US'].includes(market)||typeof symbol!=='string'||!(market==='KR'?/^[A-Z0-9]{6}$/:/^[A-Za-z0-9.-]{1,20}$/).test(symbol)||typeof requestId!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId))fail(400,'매도할 종목과 요청을 확인해 주세요.');
 requestId=requestId.toLowerCase();
 state.manualSales??=[];const old=state.manualSales.find(r=>r.requestId===requestId);
 if(old){if(old.symbol!==symbol)fail(409,'이미 다른 종목에 사용된 요청입니다.');return result(state,old);}
 const position=state.positions.find(p=>p.symbol===symbol&&p.quantity>0);if(!position)fail(409,'현재 보유 중인 종목이 아닙니다.');
 const existing=state.paperOrders.find(o=>o.symbol===symbol&&o.side==='SELL'&&o.source==='manual'&&activeOrder(o));
 if(existing){const request={requestId,orderId:existing.id,market,symbol,name:position.name,quantity:existing.quantity,requestedAt:now};state.manualSales.push(request);return result(state,request);}
 const day=state.calendar?.result?.today;if(day?.date!==marketDate(now,market))fail(409,'오늘 장 운영 일정을 확인한 뒤 다시 시도해 주세요.');
 const session=market==='KR'?krTradeWindow(day,now):usTradeWindow(day,now);
 if(!session)fail(409,'현재 모의매매를 지원하는 장 운영 시간이 아닙니다.');
 if(session.kind!=='REGULAR'){
  const cache=market==='KR'?state.nxtEligibility:state.usAfterEligibility,allowed=cache?.[symbol];
  if(!allowed?.eligible||now-allowed.checkedAt>=60000||allowed.checkedAt>now)fail(409,'프리·애프터마켓 종목 자격 확인 후 다시 시도해 주세요.');
 }
 const price=market==='US'?position.priceUsd:position.price;
 if(!Number.isFinite(price)||!(price>0)||!Number.isFinite(position.quoteTime)||position.quoteTime<session.start||position.quoteTime>now+3000||now-position.quoteTime>90000)fail(409,'최신 시세를 확인한 뒤 다시 시도해 주세요.');
 const config={...(state.paperModel?.config??defaults(market))};
 for(const o of state.paperOrders.filter(o=>o.symbol===symbol&&activeOrder(o))){o.status='CANCELED';o.note='사용자 전량 매도 요청으로 기존 잔량 취소';}
 state.nextPaperOrder=(state.nextPaperOrder??0)+1;const id='sim:'+market+':'+state.nextPaperOrder;
 state.paperOrders.push({id,symbol,name:position.name,type:position.type,side:'SELL',quantity:position.quantity,filledQuantity:0,status:'PENDING',
   reference:price,limitPrice:price*(1-config.limitBps/10000),executionStyle:'MARKETABLE_LIMIT',createdAt:now,expiresAt:session.end,
   reason:'사용자 요청: 보유 종목 전량 모의매도',source:'manual',requestId,sessionKind:session.kind,strategyVersion:state.paperModel.version,config,
   note:'최신 시세·관측 호가 잔량 내에서만 체결'});
 state.manualSaleBlocks??={};const after=market==='KR'?day.integrated?.afterMarket:day.afterMarket;
 const end=Date.parse(after?.endTime);state.manualSaleBlocks[symbol]={until:Number.isFinite(end)?Math.max(end,session.end):session.end,requestedAt:now,reason:'사용자 매도 후 당일 재매수 보류'};
 const request={requestId,orderId:id,market,symbol,name:position.name,quantity:position.quantity,requestedAt:now};state.manualSales.push(request);return result(state,request);
}
