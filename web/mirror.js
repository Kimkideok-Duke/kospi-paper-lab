const el=id=>document.getElementById("mirror-"+id);
const num=n=>n.toLocaleString('ko-KR',{maximumFractionDigits:8});
const money=(n,c='KRW')=>Number.isFinite(n)?(c==='USD'?'$'+num(+n.toFixed(4)):num(+n.toFixed(2))+'원'):'—';
const date=t=>t?new Date(t).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',hour12:false}):'—';
function row(id,values){
  const tr=el(id).insertRow();
  for(const v of values)tr.insertCell().textContent=v;
}
function render({real,market:m={},sim:s,status,allocation:a}){
  if(!real)return;
  el('content').hidden=false;
  el('stamp').textContent='잔고 '+date(real.time)+' · 시세 확인 '+date(m.checked)+' KST · 잔고 15분, 시세 1분 간격';
  el('cash').textContent='현금 매수가능금액　'+money(real.cash.KRW)+'　/　'+money(real.cash.USD,'USD');
  const selected=el('stock').value;
  el('stock').replaceChildren();
  el('rows').replaceChildren();
  const holdings=real.positions.map(p=>{
    const q=m.quotes?.find(a=>a.symbol===p.symbol&&a.currency===p.currency);
    const price=q?.price??p.price,fmt=n=>money(n,p.currency);
    row('rows',[p.name+' · '+p.symbol,num(p.qty),fmt(p.avg),fmt(price),fmt(price*p.qty),fmt((price-p.avg)*p.qty),q?date(q.time):'잔고 조회값']);
    el('stock').add(new Option(p.name,p.symbol));
    return {...p,price};
  });
  if(holdings.some(p=>p.symbol===selected))el('stock').value=selected;
  function preview(){
    const p=holdings[el('stock').selectedIndex],n=Number(el('qty').value),buy=el('side').value==='매수';
    const out=el('preview');
    if(!p||!Number.isSafeInteger(n)||n<=0||!p.price){out.textContent='종목과 수량, 가격을 확인하세요.';return;}
    const change=buy?n:-n,left=p.qty+change,cash=real.cash[p.currency]-change*p.price;
    const avg=buy?(p.avg*p.qty+n*p.price)/left:p.avg;
    out.textContent=left<0||cash<0?'수량 또는 매수가능금액을 초과합니다.':'거래 후 '+num(left)+'주 · 평단 '+money(left?avg:null,p.currency)+' · 잔여 금액 '+money(cash,p.currency);
  }
  for(const id of ['stock','side','qty'])el(id).oninput=preview;
  preview();
  el('toggle').textContent=s.paused?'모의매매 재개':'일시 정지';
  el('toggle').onclick=()=>load(s.paused?'resume':'pause');
  el('status').textContent=(status??'시세 대기')+' · 시작 '+date(s.time)+' · 코스피 '+(m.kospi?num(m.kospi)+' ('+m.prev+')':'확인 대기');
  el('metrics').replaceChildren();
  for(const [label,value] of [['모의 보유',num(s.qty)+'주'],['모의 평단',money(s.avg)],['모의 현금',money(s.cash)],['솔탑투 + 현금',money(s.cash+s.qty*m.price)]]){
    const div=document.createElement('div');
    div.className='pattern-metric';
    for(const [tag,v] of [['span',label],['strong',value]]){
      const node=document.createElement(tag);node.textContent=v;div.append(node);
    }
    el('metrics').append(div);
  }
  el('weights').textContent='솔탑투 비중 '+(a.weight==null?'—':a.weight.toFixed(1)+'%')+' (솔탑투 + 원화 현금) · 시작 '+num(s.initialQty)+'주 중 기본 보유 '+num(a.core)+'주 / 조절 '+num(a.target)+'주';
  el('basis').textContent='시작 평단 '+money(s.initialAvg??s.avg)+' → 현재 평단 '+money(s.avg)+' · 비용 포함 손익분기 '+money(a.breakEven)+' · 총손익 '+money(s.qty*m.price-a.netCost);
  el('tiers').replaceChildren();
  const signal=m.live??m.sector;
  el('signal').textContent=signal?(m.live?'장중 현재가 · 이동평균 기준일 ':'전 거래일 종가 ')+signal.prev+' · '+signal.direction+' · SOL은 반등 및 재매매 기준':'일봉 확인 대기';
  for(const r of signal?.rows??[])row('tiers',[r.name,money(r.close),money(r.ma5),money(r.ma20),r.direction]);
  el('plan').replaceChildren();
  function line(value){
    const p=document.createElement('span');
    p.textContent=value;
    el('plan').append(p,document.createElement('br'));
  }
  line('현재가 '+money(m.price)+' · 10거래일 최저 종가 '+money(signal?.low10));
  for(const [i,leg] of (s.legs??[]).entries()){
    const next={
      ready:i?'매도 가능 가격 '+money(signal?.low10*1.1)+' 이상 반등 시 매도':'두 ETF 동반 약세 시 매도',
      cash:'매수 가능 가격 '+money(leg.sale*.94)+' 이하 재매수',
      first:'매도 가능 가격 '+money(leg.entry*1.04)+' 이상 절반 매도',
      second:'매도 가능 가격 '+money(leg.entry*1.08)+' 이상 잔여 매도'
    };
    const plan=signal?.direction==='강세'?(leg.qty<leg.size?'강세 복귀 매수 대기':'수량 유지'):
      leg.pending?leg.pending.reason+' 잔여 '+num(Math.abs(leg.pending.remaining))+'주':next[leg.phase];
    line(leg.name+' 대응 '+num(leg.qty)+' / '+num(leg.size)+'주 · '+plan);
  }
  el('compare').textContent='시작 물량을 그대로 보유했을 때와의 차이 '+money(s.cash-s.initialCash+(s.qty-s.initialQty)*m.price);
  el('log').replaceChildren();
  for(const t of [...s.log].reverse())row('log',[date(t.time),t.reason,num(t.qty),money(t.px),money(t.fee)]);
  if(!s.log.length)row('log',['아직 모의 체결이 없습니다.']);
}
let pending=false;
async function load(action){
  if(pending)return;
  pending=true;
  el('sync').disabled=el('toggle').disabled=true;
  try{
    const r=await fetch('/api/mirror',action?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action})}:{cache:'no-store'});
    if(r.status===401){location.replace('/login');return;}
    const data=await r.json();
    el('notice').textContent=data.error||(data.busy?'동기화 중…':!r.ok?'다시 시도해 주세요.':!data.real?'잔고 동기화를 눌러 주세요.':'');
    render(data);
  }catch{el('notice').textContent='서버 연결 실패 · 표시된 값은 갱신되지 않았습니다.';}
  finally{pending=false;el('sync').disabled=el('toggle').disabled=false;}
}
el('sync').onclick=()=>load('sync');
export const refreshMirror=()=>load();
setInterval(()=>{if(!document.hidden&&location.pathname==='/mirror')load();},15000);

