const form=document.querySelector('#research-form'),output=document.querySelector('#progress'),datasets=document.querySelector('#datasets');
form.elements.end.value=new Date(Date.now()+9*3600000-86400000).toISOString().slice(0,10);
let initialized=false,view='',version=0;
async function request(method='GET',action){
 const query=method==='GET'&&view&&view!=='new'?'?'+new URLSearchParams({start:view.split('_')[0],end:view.split('_')[1]}):'';
 const response=await fetch('/api/research'+query,{method,headers:method==='POST'?{'content-type':'application/json'}:{},...(method==='POST'?{body:JSON.stringify({action,start:form.elements.start.value,end:form.elements.end.value})}:{})});
 if(response.status===401){location.href='/login?next=/research';return;}
 const result=await response.json();if(!response.ok)throw Error(result.error??'조회하지 못했습니다.');return result;
}
async function refresh(){
 const current=version;
 try{
  const m=await request();if(!m||current!==version)return;
  if(!initialized&&m.start){form.elements.start.value=m.start;form.elements.end.value=m.end;}initialized=true;
  const options=[{value:'',label:'최근 시작한 수집'},{value:'new',label:'새 기간 입력'},...(m.datasets??[]).map(d=>({value:d.start+'_'+d.end,label:d.start+' ~ '+d.end+' · '+d.status+' · '+d.completedCount+'/'+(d.total??'?')+'종목'}))];
  datasets.replaceChildren(...options.map(o=>{const option=document.createElement('option');option.value=o.value;option.textContent=o.label;return option;}));datasets.value=view;
  output.textContent=[m.start?'조회 중인 자료: '+m.start+' ~ '+m.end:'수집 기록 없음',m.message,'상태: '+m.status,
    ...(m.errorStatus?['오류 상태: '+m.errorStatus+(m.errorCode==='chart-queue-timeout'?' · 내부 요청 대기 혼잡':'')]:[]),
    '수집 동시 조회: '+(m.readConcurrency??m.concurrency??1)+'개 · 내부 대기 재시도: '+(m.queueRetries??0)+'회',
    '완료 종목: '+(m.completed?.length??0)+' / '+(m.total??'?'),'조회 불가: '+(m.unavailable?.length??0),'조회 오류 보류: '+(m.deferred?.length??0)+' (미완료, 이어받기 대상)','저장 페이지: '+(m.pages??0),'저장 봉: '+(m.bars??0)+' (경계 중복 포함, 전체성 검증 전)'].join('\n');
 }catch(e){if(current===version)output.textContent=e.message;}
}
form.addEventListener('input',()=>{initialized=true;view='new';datasets.value=view;version++;});
datasets.addEventListener('change',()=>{
 view=datasets.value;version++;
 if(view&&view!=='new'){[form.elements.start.value,form.elements.end.value]=view.split('_');initialized=true;}
 else if(!view)initialized=false;
 refresh();
});
form.addEventListener('submit',async e=>{e.preventDefault();try{const result=await request('POST','start');if(!result)return;view=result.start+'_'+result.end;version++;initialized=true;await refresh();}catch(e){output.textContent=e.message;}});
document.querySelector('#pause').addEventListener('click',async()=>{try{await request('POST','stop');await refresh();}catch(e){output.textContent=e.message;}});
refresh();setInterval(refresh,5000);
