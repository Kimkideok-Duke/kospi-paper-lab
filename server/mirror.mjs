import { createCipheriv, createDecipheriv, randomBytes, createHmac } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';

const sol = '0167A0';
const day = time => new Date(time + 32400000).toISOString().slice(0,10);
const valid = n => Number.isFinite(n) && n > 0;
function amount(value) {
  if (!/^\d+(\.\d+)?$/.test(value) || Number(value)>Number.MAX_SAFE_INTEGER) throw Error('amount');
  return Number(value);
}
export async function snapshot(read, key) {
  const accounts = (await read('accounts')).filter(a=>a.accountType==='BROKERAGE');
  if (accounts.length!==1) throw Error('account');
  const {accountSeq,accountNo}=accounts[0];
  const id=createHmac('sha256',key).update(String(accountNo)+'/'+accountSeq).digest('hex');
  const {items}=await read('holdings',{accountSeq});
  const positions=items.map(p=>{
    if (!['KRW','USD'].includes(p.currency) || !/^[A-Za-z0-9.-]{1,20}$/.test(p.symbol)) throw Error('position');
    return {symbol:p.symbol,name:p.name,currency:p.currency,qty:amount(p.quantity),avg:amount(p.averagePurchasePrice),price:amount(p.lastPrice)};
  });
  const cash={};
  for (const currency of ['KRW','USD']) {
    const result=await read('cash',{accountSeq,currency});
    if(result.currency!==currency) throw Error('currency');
    cash[currency]=amount(result.cashBuyingPower);
  }
  return {id,positions,cash,time:Date.now()};
}

export function start(real) {
  const p=real.positions.find(p=>p.symbol===sol && p.currency==='KRW');
  return {time:real.time,cash:real.cash.KRW,qty:p?.qty??0,avg:p?.avg??0,initialAvg:p?.avg??0,bought:p?.qty??0,sold:0,
    initialCash:real.cash.KRW,initialQty:p?.qty??0,anchor:p?.price,log:[],paused:false};
}
export function allocation(sim,price){
  const value=sim.qty*price,target=Math.round(sim.initialQty*.3);
  const netCost=(sim.initialAvg??sim.avg)*sim.initialQty+sim.initialCash-sim.cash;
  return {target,core:sim.initialQty-target,netCost,
    breakEven:sim.qty>0?Math.ceil(netCost/sim.qty/.99985/5)*5:null,
    weight:valid(value+sim.cash)?100*value/(value+sim.cash):null};
}

export function sectorSignal(pages,prev){
  const names=['KODEX 반도체','TIGER 반도체TOP10','SOL AI반도체TOP2플러스'];
  if(!prev||pages.length!==3)return null;
  let dates;
  const rows=[];
  let low10;
  for(const page of pages){
    const bars=(page?.candles??[]).filter(c=>Number.isFinite(Date.parse(c.timestamp))&&day(Date.parse(c.timestamp))<=prev)
      .sort((a,b)=>Date.parse(b.timestamp)-Date.parse(a.timestamp)).slice(0,20);
    const keys=bars.map(c=>day(Date.parse(c.timestamp)));
    if(keys[0]!==prev||new Set(keys).size!==20||bars.some(c=>c.currency!=='KRW'||!valid(+c.closePrice)))return null;
    if(dates&&dates!==keys.join())return null;
    dates=keys.join();
    const mean=n=>bars.slice(0,n).reduce((sum,c)=>sum+Number(c.closePrice),0)/n;
    const close=+bars[0].closePrice,ma5=mean(5),ma20=mean(20);
    const direction=Math.min(close,ma5)>ma20?'강세':Math.max(close,ma5)<ma20?'약세':'혼조';
    if(rows.length===2)low10=Math.min(...bars.slice(0,10).map(c=>+c.closePrice));
    rows.push({name:names[rows.length],close,ma5,ma20,direction});
  }
  return {prev,low10,rows,direction:rows[0].direction===rows[1].direction?rows[0].direction:'혼조',close:rows[2].close};
}

// Compare live prices with completed moving averages; never feed provisional
// prices back into the cached daily reference.
export function intradaySignal(daily,quotes,open,now){
 if(!daily||daily.rows?.length!==3||!(daily.prev<day(now))||day(open)!==day(now))return null;
 const rows=[];
 for(const [i,symbol] of ['091160','396500',sol].entries()){
  const q=quotes.find(x=>x.symbol===symbol&&x.currency==='KRW');
  const r=daily.rows[i];
  if(!valid(q?.price)||!(q.time>=open&&q.time<=now+3000&&now-q.time<=90000)||!valid(r.ma5)||!valid(r.ma20))return null;
  const direction=Math.min(q.price,r.ma5)>r.ma20?'강세':Math.max(q.price,r.ma5)<r.ma20?'약세':'혼조';
  rows.push({...r,close:q.price,time:q.time,direction});
 }
 return {...daily,intraday:true,rows,close:rows[2].close,direction:rows[0].direction===rows[1].direction?rows[0].direction:'혼조'};
}

function initLegs(s){
  if(s.legs)return;
  if(s.qty!==s.initialQty||s.pending||s.log.length)return;
  const {target}=allocation(s,0);
  s.legs=[Math.ceil(target/2),Math.floor(target/2)].map((size,i)=>({
    name:i?'반등':'약세',size,qty:size,phase:'ready'
  }));
  s.version='sector-split-v2';
  delete s.phase;
}

export function decision(s,signal,ask){
  if(!signal||!s.legs)return null;
  if(signal.direction==='강세')return {goal:s.initialQty,reason:'강세 복귀 매수',next:'ready'};
  const plans=s.legs.map((leg,i)=>{
    const {qty,size,phase,entry,sale,name}=leg;
    if(!size)return null;
    function plan(delta,next,reason,priority){
      return {leg:i,goal:s.qty+delta,next,reason:name+' · '+reason,priority};
    }
    if(leg.pending)return {...leg.pending,goal:s.qty+leg.pending.remaining,priority:-1};
    if(phase==='cash'&&signal.close<=sale*.94)return plan(size-qty,'first','6% 하락 재매수',0);
    if(phase==='first'&&signal.close>=entry*1.04)
      return plan(-Math.ceil(qty/2),qty===1?'cash':'second','+4% 1차 매도',1);
    if(phase==='second'&&signal.close>=entry*1.08)return plan(-qty,'cash','+8% 2차 매도',1);
    if(phase!=='ready')return null;
    if(i===0&&signal.direction==='약세')return plan(-qty,'cash','동반 약세 매도',2);
    if(i===1&&valid(signal.low10)&&signal.close*10>=signal.low10*11)
      return plan(-qty,'cash','10일 저점 대비 10% 반등 매도',3);
    return null;
  });
  const sorted=plans.filter(Boolean).sort((a,b)=>a.priority-b.priority);
  const active=sorted.find(p=>p.started===signal.prev);
  if(active)return active;
  if(valid(ask)&&s.cash<Math.ceil(ask*1.00015))
    return sorted.find(p=>p.goal<s.qty)??sorted[0]??null;
  return sorted[0]??null;
}

function resetForStrength(s){
  for(const leg of s.legs){
    if(leg.pending?.remaining<0)leg.sale=leg.pending.gross/leg.pending.filled;
    leg.pending=null;
    leg.phase=leg.qty===leg.size?'ready':'cash';
  }
}

export function step(s,m,now){
  const {open,end,book,time,price,sector,prev}=m,date=day(now);
  initLegs(s);
  if(!s.legs||s.qty!==allocation(s,price).core+s.legs.reduce((n,l)=>n+l.qty,0))return '기존 모의 체결 확인 필요';
  if(s.paused)return '일시 정지';
  if(!s.initialQty||!valid(s.avg))return '시작 잔고 확인 필요';
  if(date>=day(s.time+90*86400000))return '90일 종료 · 전략 재검토';
  if(m.requireLive&&now>=open&&now<end&&!sector?.intraday)return '반도체 ETF 3종 최신 시세·기준 일봉 대기';
  if(!sector||sector.prev!==prev||!(prev<date))return '전 거래일 일봉 확인 대기';
  if(!(now>=open&&now<end&&day(open)===date))return sector.direction+' · 정규장 대기';
  if(s.done===date)return '오늘 단계 완료 · 다음 거래일 대기';
  if(!sector.intraday&&sector.direction==='강세')resetForStrength(s);
  const plan=decision(s,sector,+book?.asks?.[0]?.price);
  if(!plan)return sector.direction+' · 조건 대기';
  if(plan.goal===s.qty)return '시작 수량 보유 중';
  const fresh=t=>t>=open&&t<=now+3000&&now-t<=90000;
  const stamp=Date.parse(book?.timestamp);
  if(!fresh(time)||!valid(price)||!fresh(stamp)||stamp<=(s.lastBook??0)||book.currency!=='KRW')return '최신 시세·호가 대기';
  const bid=+book.bids?.[0]?.price,ask=+book.asks?.[0]?.price;
  if(!valid(bid)||!valid(ask)||ask<=bid)return '호가 확인 대기';
  const buy=plan.goal>s.qty,px=buy?ask:bid;
  if(sector.intraday){
    if(sector.direction==='강세')resetForStrength(s);
    else{
      const leg=s.legs[plan.leg];
      const threshold=leg.phase==='cash'?leg.sale*.94:leg.phase==='first'?leg.entry*1.04:
        leg.phase==='second'?leg.entry*1.08:plan.leg===1?sector.low10*1.1:null;
      if(threshold!=null&&(!valid(threshold)||(buy?Math.max(price,ask)>threshold:Math.min(price,bid)<threshold)))
        return '목표 가격에 맞는 현재가·호가 대기';
      if(plan.leg===0&&leg.phase==='ready'&&sector.direction!=='약세')return '동반 약세 재확인 대기';
    }
  }
  const volume=Math.floor(+(buy?book.asks:book.bids)[0].volume);
  if(!valid(volume))return '호가 잔량 대기';
  const qty=Math.min(volume,Math.abs(plan.goal-s.qty),buy?Math.floor(s.cash/(px*1.00015)):s.qty);
  if(!qty)return '모의 현금 부족 · 시작 수량 복귀 대기';
  const fee=Math.ceil(qty*px*.00015);
  const realized=buy?null:(px-s.avg)*qty-fee;
  if(buy){
    s.avg=(s.avg*s.qty+px*qty)/(s.qty+qty);
    s.bought+=qty;
  }else s.sold+=qty;
  s.cash+=(buy?-1:1)*qty*px-fee;
  s.qty+=buy?qty:-qty;
  s.lastBook=stamp;
  const gross=(plan.gross??0)+px*qty,filled=(plan.filled??0)+qty;
  s.log.push({time:now,reason:plan.reason,qty,px,fee,side:buy?'BUY':'SELL',realized,signalDate:prev});
  if(plan.next==='ready'){
    let left=qty;
    for(const leg of s.legs){
      const restored=Math.min(left,leg.size-leg.qty);
      leg.qty+=restored;
      left-=restored;
      if(leg.qty===leg.size)leg.phase='ready';
    }
    if(s.qty===plan.goal)s.done=date;
  }else{
    const leg=s.legs[plan.leg];
    leg.qty+=buy?qty:-qty;
    if(s.qty===plan.goal){
      if(buy)leg.entry=gross/filled;else leg.sale=gross/filled;
      leg.phase=plan.next;leg.pending=null;s.done=date;
    }else leg.pending={...plan,gross,filled,started:prev,remaining:plan.goal-s.qty};
  }
  return plan.reason+' 모의 체결';
}

export function createMirror(root,master,read){
  const file=join(root,'mirror.enc');
  const key=createHmac('sha256',Buffer.from(master,'hex')).update('owner-mirror-v1').digest();
  function load(){
    let data;
    try{data=readFileSync(file);}catch(e){if(e.code==='ENOENT')return {};throw e;}
    const cipher=createDecipheriv('aes-256-gcm',key,data.subarray(0,12));
    cipher.setAuthTag(data.subarray(12,28));
    return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)),cipher.final()]).toString());
  }
  function save(state){
    const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
    const body=Buffer.concat([cipher.update(JSON.stringify(state)),cipher.final()]);
    writeFileSync(file+'.tmp',Buffer.concat([iv,cipher.getAuthTag(),body]),{mode:0o600});
    renameSync(file+'.tmp',file);
  }
  let busy=false,error='';
  function view(){
    const {real,sim,market,status}=load();
    return {real:real&&{positions:real.positions,cash:real.cash,time:real.time},sim,market,status,error,busy,
      allocation:sim&&allocation(sim,market?.price)};
  }
  async function update(action='tick'){
    if(busy)return false;
    busy=true;
    try{
      const state=load();
      if(state.sim && state.sim.initialAvg==null && !state.sim.log.length)state.sim.initialAvg=state.sim.avg;
      if(['pause','resume'].includes(action)){
        if(!state.sim)return false;
        state.sim.paused=action==='pause';
        state.status=state.sim.paused?'일시 정지':'다음 시세 대기';
        save(state);return true;
      }
      if(!state.real || action==='sync' || Date.now()-state.real.time>=900000){
        const real=await snapshot(read,key);
        if(state.real && state.real.id!==real.id)throw Error('account');
        state.real=real;
        state.sim??=start(real);
        save(state);
      }
      const symbols=[...new Set([sol,'091160','396500',...state.real.positions.map(p=>p.symbol)])];
      const quotes=[];
      for(let i=0;i<symbols.length;i+=200){
        for(const q of await read('prices',{symbols:symbols.slice(i,i+200)})){
          const time=Date.parse(q.timestamp);
          if(valid(+q.lastPrice)&&time<=Date.now()+3000)quotes.push({symbol:q.symbol,currency:q.currency,price:+q.lastPrice,time});
        }
      }
      const cal=await read('calendar'),r=cal.today?.integrated?.regularMarket;
      const open=Date.parse(r?.startTime),end=Date.parse(r?.singlePriceAuctionStartTime??r?.endTime);
      const prev=cal.previousBusinessDay?.date;
      const index=(await read('kospi')).candles.find(c=>Number.isFinite(Date.parse(c.timestamp))&&day(Date.parse(c.timestamp))===prev);
      const q=quotes.find(q=>q.symbol===sol&&q.currency==='KRW');
      let sector=null;
      if(prev && prev<day(Date.now()) && (!cal.today?.date||cal.today.date===day(Date.now()))){
        sector=state.market?.sector?.prev===prev&&valid(state.market.sector.low10)?state.market.sector:
          sectorSignal(await Promise.all(['091160','396500',sol].map(symbol=>read('daily',{symbol}))),prev);
      }
      state.market={quotes,sector,price:q?.price,time:q?.time,kospi:valid(+index?.closePrice)?+index.closePrice:null,prev,checked:Date.now()};
      const book=Date.now()>=open&&Date.now()<end&&!state.sim.paused?await read('book',{symbol:sol}):null;
      const at=Date.now(),regular=at>=open&&at<end;
      const current=regular?intradaySignal(sector,quotes,open,at):null;
      state.market.live=current;
      state.status=step(state.sim,{...state.market,sector:regular?current:sector,requireLive:true,open,end,book},at);
      save(state);error='';return true;
    }catch(e){
      error=e.message==='account'?'연결된 종합매매 계좌가 하나인지, 기존 계좌와 같은지 확인하세요.':
        '잔고 또는 시세 조회 실패 · 마지막 저장값 표시 · 토스 연결과 권한을 확인하세요.'+(e.status?' ('+e.status+')':'');
      return false;
    }finally{busy=false;}
  }
  return {view,update};
}

