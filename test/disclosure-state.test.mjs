import test from 'node:test';
import assert from 'node:assert/strict';
import {preserveDisclosureState} from '../web/dashboard-panels.mjs';

function detail(scope,key,open=false){return {open,id:'',dataset:{disclosureKey:key},parentElement:{closest:()=>({id:scope})},querySelector:()=>({textContent:'updated summary'})};}
function fixture(details){const scroll={id:'event-watch',scrollTop:130,scrollLeft:0};return {details,scroll,querySelectorAll(selector){return selector==='details'?this.details:[this.scroll];}};}
test('refresh keeps reactions/news independent, including explicitly closed sections and scroll',()=>{
  const root=fixture([detail('event-watch','reactions',true),detail('event-watch','news',false)]);
  preserveDisclosureState(root,()=>{root.details=[detail('event-watch','news',true),detail('event-watch','reactions')];root.scroll.scrollTop=0;});
  assert.deepEqual(root.details.map(d=>d.open),[false,true]);assert.equal(root.scroll.scrollTop,130);
});
test('holding reorder and changing labels preserve the matching symbol only',()=>{
  const root=fixture([detail('holdings','holding-A',true),detail('holdings','holding-B')]);
  preserveDisclosureState(root,()=>{root.details=[detail('holdings','holding-B'),detail('holdings','holding-C'),detail('holdings','holding-A')];});
  assert.deepEqual(root.details.map(d=>d.open),[false,false,true]);
});
test('same disclosure key in separate lists stays independent and state restores after failed render',()=>{
  const root=fixture([detail('recent','trade-A',true),detail('history','trade-A')]);
  assert.throws(()=>preserveDisclosureState(root,()=>{root.details=[detail('history','trade-A',true),detail('recent','trade-A')];throw Error('render');}));
  assert.deepEqual(root.details.map(d=>d.open),[false,true]);
});
