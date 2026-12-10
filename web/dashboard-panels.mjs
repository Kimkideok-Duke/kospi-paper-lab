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
  const now=Number.isFinite(state.now)?state.now:Date.now(),phase=(market==='US'?state.usSession:state.krSession)?.kind;
  const closed=phase==='CLOSED',a=state.adaptiveStrategy,bull=state.bullishIndex,bear=state.bearishInverse;
  const valid=(time,age)=>Number.isFinite(time)&&time<=now+3000&&now-time<=age;
  const candidates=[];
  if(labels[a?.regime]&&valid(a.at,720000))candidates.push({code:a.regime,at:a.at});
  const bullish=bull?.status==='BULLISH'&&valid(bull.checkedAt,360000),bearish=bear?.status==='BEARISH'&&valid(bear.checkedAt,360000);
  if(bullish&&bearish)return {code:'WAITING',label:'판단 대기',at:null,closed,note:'상승·하락 신호 확인 중'};
  if(bullish)candidates.push({code:'UP',at:bull.checkedAt});if(bearish)candidates.push({code:'DOWN',at:bear.checkedAt});
  let result=candidates[0];
  if(!result&&closed){
    const historical=[...(a?.transitions??[]).filter(r=>labels[r.regime]).map(r=>({code:r.regime,at:r.time})),...(bull?.status==='BULLISH'?[{code:'UP',at:bull.checkedAt}]:[]),...(bear?.status==='BEARISH'?[{code:'DOWN',at:bear.checkedAt}]:[])].filter(r=>valid(r.at,7*86400000)).sort((x,y)=>y.at-x.at);
    result=historical[0];
  }
  return result?{...result,label:labels[result.code],closed,note:closed?'장외 · 마지막 판정':'최근 시장 분석 기준'}:{code:'WAITING',label:'분석 대기',at:null,closed,note:closed?'장외 · 확인된 판정 없음':'시장 자료 확인 중'};
}
export function bindExpandablePanels(root=document){
  for(const button of root.querySelectorAll('[data-panel-toggle]'))button.addEventListener('click',()=>{
    const panel=button.closest('.compact-panel'),expanded=button.getAttribute('aria-expanded')!=='true';
    panel.classList.toggle('is-expanded',expanded);button.setAttribute('aria-expanded',String(expanded));button.textContent=expanded?'접기':'펼치기';
  });
}
