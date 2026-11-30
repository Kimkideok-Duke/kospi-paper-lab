export const ANALYSIS_MINUTES=5,ANALYSIS_INTERVAL_MS=ANALYSIS_MINUTES*60000;
export function ensureAnalysisHealth(state,now=Date.now()){
  if(state.analysisHealth?.intervalMs!==ANALYSIS_INTERVAL_MS)state.analysisHealth={intervalMs:ANALYSIS_INTERVAL_MS,appliedAt:now,samples:[],missed:[]};
  return state.analysisHealth;
}
export function beginAnalysis(state,transport,now=Date.now()){
  ensureAnalysisHealth(state,now);
  return {time:now,api:transport.status(),cpu:typeof process!=='undefined'&&process.cpuUsage?process.cpuUsage():null};
}
export function finishAnalysis(state,begin,transport,slot,status,now=Date.now()){
  const h=ensureAnalysisHealth(state,now),api=transport.status(),delta=k=>Math.max(0,(api[k]??0)-(begin.api[k]??0));
  const cpu=begin.cpu&&typeof process!=='undefined'&&process.cpuUsage?process.cpuUsage(begin.cpu):null;
  const durationMs=Math.max(0,now-begin.time);
  const sample={id:slot?.id??'calendar',time:now,durationMs,status,kind:!slot?'calendar':slot.review?'closing':slot.event?'event':slot.manual?'manual':'scheduled',
    requests:delta('sent'),rateLimited:delta('rateLimited'),retries:delta('retries'),cpuMs:cpu?Math.round((cpu.user+cpu.system)/1000):null,
    rssMb:typeof process!=='undefined'&&process.memoryUsage?Math.round(process.memoryUsage().rss/1048576):null};
  h.samples.push(sample);h.samples=h.samples.slice(-240);
}
export function analysisHealthView(state,now=Date.now()){
  const h=state.analysisHealth,all=(h?.samples??[]).filter(s=>s.kind==='scheduled'&&['ok','error'].includes(s.status)&&now-s.time<24*3600000),rows=all.slice(-12);
  const values=rows.map(s=>s.durationMs).sort((a,b)=>a-b),p95Ms=values.length?values[Math.ceil(values.length*.95)-1]:null;
  const rateLimited=rows.reduce((n,s)=>n+s.rateLimited,0),errors=rows.filter(s=>s.status==='error').length,missed=(h?.missed??[]).filter(t=>t>=(rows[0]?.time??now)).length;
  const complete=rows.length>=12&&rows.at(-1).time-rows[0].time>=55*60000;
  const safe=complete&&!errors&&!rateLimited&&!missed&&p95Ms<=15000&&Math.max(...values)<=30000;
  return {intervalMinutes:ANALYSIS_MINUTES,appliedAt:h?.appliedAt??null,samples:rows.length,p95Ms,rateLimited,errors,missed,
    latest:all.at(-1)??null,status:!complete?'collecting':safe?'reviewable':'hold',
    recommendation:!complete?'5분 정규 분석 최소 12회·55분 관측 후 3분 전환 검토':safe?'처리 시간·API 지표상 3분 검토 가능. 보유 감시 지연과 서버 여유를 확인한 뒤 별도 결정':'오류·API 제한·누락·처리 지연을 확인하고 5분 유지',autoSwitch:false};
}
