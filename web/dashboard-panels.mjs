const labels={UP:'상승장',DOWN:'하락장',RANGE:'보합장'};
// A refresh replaces list markup; keep the user's disclosure and reading position.
export function preserveDisclosureState(root, update){
  const identify=()=>{
    const counts=new Map();
    return [...root.querySelectorAll('details')].map(node=>{
      const scope=node.parentElement?.closest('[id]')?.id??'';
      const label=node.dataset.disclosureKey??node.dataset.slot??node.querySelector('summary')?.textContent.trim()??'';
      const base=JSON.stringify([scope,node.id||label]),count=counts.get(base)??0;
      counts.set(base,count+1);return {node,key:base+':'+count};
    });
  };
  const states=new Map(identify().map(({node,key})=>[key,node.open]));
  const scrolls=[...root.querySelectorAll('[id]')].filter(node=>node.scrollTop||node.scrollLeft).map(node=>({id:node.id,top:node.scrollTop,left:node.scrollLeft}));
  try{return update();}finally{
    for(const {node,key} of identify())if(states.has(key))node.open=states.get(key);
    for(const saved of scrolls){const node=[...root.querySelectorAll('[id]')].find(node=>node.id===saved.id);if(node){node.scrollTop=saved.top;node.scrollLeft=saved.left;}}
  }
}
export function marketStateSummary(state,market){
  const now=Number.isFinite(state.now)?state.now:Date.now(),closed=(market==='US'?state.usSession:state.krSession)?.kind==='CLOSED',latest=state.latest??{};
  const dateAt=time=>new Intl.DateTimeFormat('sv-SE',{timeZone:market==='US'?'America/New_York':'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(time);
  const source=Number.isFinite(latest.indexAt)?latest.indexAt:null,at=source??latest.indexObservedAt??latest.at,age=closed?7*86400000:720000;
  const valid=time=>Number.isFinite(time)&&time<=now+3000&&now-time<=age;
  const observed=latest.indexObservedAt??latest.at,date=latest.indexDate??(valid(at)?dateAt(at):null),change=latest.indexChange;
  if(typeof change!=='number'||!Number.isFinite(change)||!(latest.index>0)||!valid(at)||!valid(observed)||!closed&&date!==dateAt(now))return{code:'WAITING',label:'분석 대기',at:null,closed,note:'대표지수 전일 대비 자료 부족·만료 · 단기 추세로 대체하지 않음'};
  const code=change>.3?'UP':change<-.3?'DOWN':'RANGE',benchmark=latest.indexName??(market==='US'?'SPY(S&P500 ETF)':'KOSPI');
  return{code,label:labels[code],at,closed,changePct:change,note:(closed?'장외 · '+date+' 마지막 관측 · ':'')+benchmark+' 전일 대비 '+(change>0?'+':'')+change.toFixed(2)+'% · ±0.30% 보합 구간 · '+(source===null?'수신시각 기준':'시세시각 기준')};
}
export function intradayStateSummary(state){
 const now=Number.isFinite(state.now)?state.now:Date.now(),a=state.tacticalIntraday,m=a?.market;
 if(a?.enabled){if(!m||!Number.isFinite(m.time)||m.time>now+3000||now-m.time>360000)return'단타 진입: 최근 시장 추세 분석 대기';
  const side=m.dayReturnPct<=-.2?'인버스':m.dayReturnPct>=.2?'주식':'방향',day=Number.isFinite(m.dayReturnPct)?(m.benchmark==='SPY'?'SPY':'KODEX200')+' 전일 대비 '+(m.dayReturnPct>0?'+':'')+m.dayReturnPct.toFixed(2)+'% · ':'';
  return'단타 진입: '+day+(m.confirmed?(m.direction==='DOWN'?'인버스':'주식')+' 시장 조건 확인 · 종목 신호 별도 확인':side+' 대기 · '+(m.reason??a.status));
 }
 const aLegacy=state.adaptiveStrategy;if(aLegacy?.directionBasis==='BENCHMARK_15MIN'&&Number.isFinite(aLegacy.at)&&now-aLegacy.at<=720000&&aLegacy.at<=now+3000&&Number.isFinite(aLegacy.direction))return'장중 단기 추세: '+aLegacy.benchmark+' 최근 약15분 '+(aLegacy.direction>0?'+':'')+aLegacy.direction.toFixed(2)+'% · 오늘 시장 상태와 별도';
 return'장중 단기 추세: 대표 벤치마크 자료 확인 중';
}
export function bindExpandablePanels(root=document){
  for(const button of root.querySelectorAll('[data-panel-toggle]'))button.addEventListener('click',()=>{
    const panel=button.closest('.compact-panel'),expanded=button.getAttribute('aria-expanded')!=='true';
    panel.classList.toggle('is-expanded',expanded);button.setAttribute('aria-expanded',String(expanded));button.textContent=expanded?'접기':'펼치기';
  });
}
