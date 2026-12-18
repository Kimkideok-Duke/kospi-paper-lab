// A stored mark can size a reservation, never execute an order or fund a buy.
export function tradeQuoteFresh(q,now,start=-Infinity){
 return Number.isFinite(q?.price)&&q.price>0&&Number.isFinite(q.time)&&q.time>=start&&q.time<=now+3000&&now-q.time<=90000;
}
export function lastValueKrw(p){
 // Both ledgers store p.price and p.entry in KRW. Do not apply US FX twice.
 for(const value of [p.price*p.quantity,p.valueKrw,p.costKrw,p.entry*p.quantity]){
  if(Number.isFinite(value)&&value>0)return value;
 }
 return 0;
}
