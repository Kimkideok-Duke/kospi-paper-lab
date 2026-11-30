const DAY=86400000;
const formatters=new Map();
export function marketDateAt(time,market){
  if(!formatters.has(market))formatters.set(market,new Intl.DateTimeFormat('en-CA',{timeZone:market==='US'?'America/New_York':'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}));
  const p=Object.fromEntries(formatters.get(market).formatToParts(time).map(p=>[p.type,p.value]));return `${p.year}-${p.month}-${p.day}`;
}
function midnight(date,market){
  const target=Date.parse(date+'T00:00:00Z');let value=target;
  const fmt=new Intl.DateTimeFormat('en-CA',{timeZone:market==='US'?'America/New_York':'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  for(let i=0;i<3;i++){const p=Object.fromEntries(fmt.formatToParts(value).map(p=>[p.type,p.value]));value+=target-Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`);}return value;
}
// Calendar days are removed from the coordinate domain, not just hidden from the line.
export function tradingTimeline(times,dates,market){
  const days=[...new Set(dates??[])].filter(d=>/^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  // Legacy/demo states lack calendar evidence: show existing data without inventing a holiday calendar.
  if(!days.length){const valid=times.filter(Number.isFinite),from=Math.min(...valid),until=Math.max(from+60000,...valid);return {accept:Number.isFinite,encode:t=>t,decode:t=>t,from,until};}
  const starts=days.map(d=>midnight(d,market)),index=new Map(days.map((d,i)=>[d,i]));
  const accept=t=>Number.isFinite(t)&&index.has(marketDateAt(t,market));
  const encode=t=>{const i=index.get(marketDateAt(t,market));return i===undefined?NaN:i*DAY+(t-starts[i]);};
  const decode=v=>{const i=Math.max(0,Math.min(days.length-1,Math.floor(v/DAY)));return starts[i]+Math.max(0,Math.min(DAY-1,v-i*DAY));};
  const valid=times.filter(accept).map(encode),from=valid.length?Math.min(...valid):0,until=valid.length?Math.max(from+60000,...valid):60000;
  return {accept,encode,decode,from,until};
}
