const colors=['#7650e8','#2d91c2','#29a58a','#e5a43b','#de6d89','#5774cf','#89a43e','#b568c4','#dd7852','#42a9ad','#9a76d4','#44698b','#69b092','#c2a044','#ca6d5c','#7389af','#a5805f','#b0729b','#6d9dba','#788b52'];
const escape=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=n=>new Intl.NumberFormat('ko-KR',{maximumFractionDigits:0}).format(n)+'원';
export function renderHoldingsDonut(target,positions){
  if(!target)return;
  const rows=positions.filter(p=>Number.isFinite(p.valueKrw)&&p.valueKrw>0).sort((a,b)=>b.valueKrw-a.valueKrw);
  const total=rows.reduce((n,p)=>n+p.valueKrw,0),circumference=2*Math.PI*86;
  let offset=0;
  const arcs=rows.map((p,i)=>{const fraction=p.valueKrw/total,length=fraction*circumference,color=colors[i%colors.length],title=escape((p.name||p.symbol)+' · '+money(p.valueKrw)+' · '+(fraction*100).toFixed(1)+'%');const arc='<circle class="allocation-segment" cx="120" cy="120" r="86" fill="none" stroke="'+color+'" stroke-width="25" stroke-dasharray="'+length+' '+(circumference-length)+'" stroke-dashoffset="'+(-offset)+'" transform="rotate(-90 120 120)"><title>'+title+'</title></circle>';offset+=length;return arc;}).join('');
  const legend=rows.map((p,i)=>'<li><svg class="allocation-swatch" viewBox="0 0 12 12" aria-hidden="true"><rect x="0" y="0" width="12" height="12" rx="4" fill="'+colors[i%colors.length]+'"/></svg><span class="allocation-name">'+escape(p.name||p.symbol)+'<small>'+escape(p.symbol)+'</small></span><span class="allocation-amount">'+money(p.valueKrw)+'<small>'+(p.valueKrw/total*100).toFixed(1)+'%</small></span></li>').join('');
  const summary=rows.length?'보유 '+rows.length+'종목, 평가금액 '+money(total):'보유 종목 없음';
  target.innerHTML='<div class="holdings-allocation"><svg class="allocation-ring" viewBox="0 0 240 240" role="img" aria-label="'+escape(summary)+'"><circle cx="120" cy="120" r="86" fill="none" stroke="#eeedf5" stroke-width="25"/>'+arcs+'<text x="120" y="103" text-anchor="middle" class="allocation-caption">'+(rows.length?'보유 평가금액':'보유 종목')+'</text><text x="120" y="132" text-anchor="middle" class="allocation-total">'+(rows.length?money(total):'보유 없음')+'</text><text x="120" y="155" text-anchor="middle" class="allocation-caption">'+(rows.length?rows.length+'종목 · 현금 제외':'평가금액 비중')+'</text></svg><div class="allocation-detail"><p class="allocation-note">종목별 평가금액 비중 · 현금 제외</p>'+(rows.length?'<ul class="allocation-legend">'+legend+'</ul>':'<p class="allocation-empty">보유 종목이 생기면 비중을 표시합니다.</p>')+'</div></div>';
}
