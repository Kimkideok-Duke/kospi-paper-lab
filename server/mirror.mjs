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
  const value=sim.qty*price;
  const target=Math.round(sim.initialQty*.161);
  const reserve=sim.reserve??0;
  const netCost=(sim.initialAvg??sim.avg)*sim.initialQty+sim.initialCash-sim.cash;
  const tiers=[.95,.90,.85].map((f,i)=>{
    const lot=sim.lots?.[i]??{qty:0,sold:0,cost:0};
    const limit=Math.round(target*(i+1)/3)-Math.round(target*i/3);
    const first=Math.floor(lot.qty/2);
    const gain=lot.sold<first?8:15;
    return {i,limit,...lot,buy:sim.reference?Math.floor(sim.reference*f/5)*5:null,
      sell:lot.qty?Math.ceil(lot.cost/lot.qty*(100+gain)/500)*5:null,gain,
      due:(gain===8?first:lot.qty)-lot.sold};
  });
  return {target,core:sim.initialQty-target,reserve,tiers,netCost,
    breakEven:sim.qty>0?Math.ceil(netCost/sim.qty/.99985/5)*5:null,
    weight:valid(value+sim.cash)?100*value/(value+sim.cash):null,
    outstanding:sim.trimmed??0,reference:sim.reference??null};
}

export function step(sim,market,now) {
  const {price,time,open,end,book,kospi}=market;
  if(sim.paused)return '일시 정지';
  if(!sim.initialQty || !valid(sim.avg))return '시작 잔고에 솔탑투 보유분 또는 평단이 없습니다.';
  const date=day(now),month=date.slice(0,7);
  if(date>=day(sim.time+90*86400000))return '90일 종료 · 전략 재검토';
  if(!(now>=open && now<end && day(open)===date))return '정규장 대기';
  const fresh=t=>t>=open && t<=now && now-t<=90000;
  if(!fresh(time)||!valid(price))return '최신 시세 대기';
  if(price>=sim.avg*1.05)sim.exit=true;
  if(month!==sim.month){
    sim.month=month;
    sim.base=300000;
    sim.dip=(sim.dip??0)+200000;
  }
  const stamp=Date.parse(book?.timestamp);
  if(!fresh(stamp)||stamp<= (sim.lastBook??0)||book.currency!=='KRW')return '최신 호가 대기';
  const bid=Number(book.bids?.[0]?.price),ask=Number(book.asks?.[0]?.price);
  if(!valid(bid)||!valid(ask)||ask<=bid)return '호가 확인 대기';
  const plan=allocation(sim,price);
  const trim=!sim.exit && !sim.reference && plan.outstanding<plan.target;
  const restore=!sim.exit && plan.tiers.find(t=>t.due>0 && bid>=t.sell);
  const selling=sim.exit||trim||restore;
  const px=selling?bid:ask;
  const volume=Math.floor(Number((selling?book.bids:book.asks)[0].volume));
  if(!valid(volume))return '호가 잔량 대기';
  let qty,reason;
  if(trim||restore){
    qty=Math.min(volume,Math.floor(sim.qty-plan.core),trim?plan.target-plan.outstanding:restore.due);
    if(qty<1)return '비중 조절 가능 수량 부족';
    reason=trim?'초기 비중 축소 매도':(restore.i+1)+'차 매수분 +'+restore.gain+'% 매도';
    sim.reserve=plan.reserve+qty*bid-Math.ceil(qty*bid*.00015);
    sim.trimmed=plan.outstanding+qty;
    if(trim){
      sim.trimGross=(sim.trimGross??0)+qty*bid;
      if(sim.trimmed===plan.target)sim.reference=sim.trimGross/plan.target;
    }else{
      const lot=sim.lots[restore.i];
      lot.sold+=qty;
      if(lot.sold===lot.qty)sim.lots[restore.i]=null;
    }
  }else if(selling){
    if(Math.min(price,bid)<sim.avg*1.05)return '매수 중단 · 평단 대비 +5% 회복 대기';
    const rate=kospi>=8000?85:kospi>=7500?70:kospi>=7250?60:kospi>=7000?45:kospi>=6500?25:10;
    // Recycled shares are counted once. Outstanding reductions count toward the exit.
    qty=Math.min(volume,Math.floor(sim.qty),Math.round((sim.bought-(sim.recycled??0))*rate/100)-sim.sold+(sim.recycled??0));
    if(qty<=0)return '누적 '+rate+'% 목표 충족 · 다음 구간 대기';
    reason='누적 '+rate+'% 매도';
  }else{
    const tier=plan.tiers.find(t=>t.buy && ask<=t.buy && ask<sim.avg && !t.sold && t.qty<t.limit);
    if(tier){
      qty=Math.min(volume,tier.limit-tier.qty,Math.floor(plan.reserve/(ask*1.00015)));
      if(qty<1)return '조절 예산 부족';
      sim.reserve-=qty*ask+Math.ceil(qty*ask*.00015);
      sim.lots??=[];
      sim.lots[tier.i]={qty:tier.qty+qty,sold:0,cost:tier.cost+ask*qty};
      sim.recycled=(sim.recycled??0)+qty;
      sim.trimmed-=qty;
      reason=(tier.i+1)+'차 트레이딩 바이';
    }else{
      const bucket=sim.base>=ask+Math.ceil(ask*.00015)?'base':'dip';
      const available=sim.cash-plan.reserve;
      if(ask>=sim.avg)return '평단 아래 매수 대기';
      if(available<ask+Math.ceil(ask*.00015))return '비중 조절 가격 대기';
      if(bucket==='dip' && !(ask<=sim.anchor*.95))return '기준가 대비 5% 조정 대기';
      qty=Math.min(volume,Math.floor(Math.min(available,sim[bucket])/(ask*1.00015)));
      if(qty<1)return '모의 현금 또는 월 예산 부족';
      reason=bucket==='base'?'월 기본 매수':'조정 매수';
      sim[bucket]-=qty*ask+Math.ceil(qty*ask*.00015);
      if(bucket==='base' && sim.base<ask+Math.ceil(ask*.00015))sim.base=0;
      sim.anchor=ask;
    }
    sim.avg=(sim.avg*sim.qty+ask*qty)/(sim.qty+qty);
    sim.bought+=qty;
  }
  const fee=Math.ceil(px*qty*.00015);
  sim.cash+=(selling?1:-1)*qty*px-fee;
  sim.qty+=selling?-qty:qty;
  if(selling)sim.sold+=qty;
  sim.lastBook=stamp;
  sim.log.push({time:now,reason,qty,px,fee,side:selling?'SELL':'BUY',realized:selling?(px-sim.avg)*qty-fee:null});
  return reason+' 모의 체결';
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
      const symbols=[...new Set([sol,...state.real.positions.map(p=>p.symbol)])];
      const quotes=[];
      for(let i=0;i<symbols.length;i+=200){
        for(const q of await read('prices',{symbols:symbols.slice(i,i+200)})){
          const time=Date.parse(q.timestamp);
          if(valid(+q.lastPrice)&&time<=Date.now())quotes.push({symbol:q.symbol,currency:q.currency,price:+q.lastPrice,time});
        }
      }
      const cal=await read('calendar'),r=cal.today?.integrated?.regularMarket;
      const open=Date.parse(r?.startTime),end=Date.parse(r?.singlePriceAuctionStartTime??r?.endTime);
      const prev=cal.previousBusinessDay?.date;
      const index=(await read('kospi')).candles.find(c=>Number.isFinite(Date.parse(c.timestamp))&&day(Date.parse(c.timestamp))===prev);
      const q=quotes.find(q=>q.symbol===sol&&q.currency==='KRW');
      state.market={quotes,price:q?.price,time:q?.time,kospi:valid(+index?.closePrice)?+index.closePrice:null,prev,checked:Date.now()};
      const book=Date.now()>=open&&Date.now()<end&&!state.sim.paused?await read('book',{symbol:sol}):null;
      state.status=step(state.sim,{...state.market,open,end,book},Date.now());
      save(state);error='';return true;
    }catch(e){
      error=e.message==='account'?'연결된 종합매매 계좌가 하나인지, 기존 계좌와 같은지 확인하세요.':
        '잔고 또는 시세 조회 실패 · 마지막 저장값 표시 · 토스 연결과 권한을 확인하세요.'+(e.status?' ('+e.status+')':'');
      return false;
    }finally{busy=false;}
  }
  return {view,update};
}

