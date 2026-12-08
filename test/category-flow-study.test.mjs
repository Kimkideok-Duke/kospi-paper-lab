import test from 'node:test';import assert from 'node:assert/strict';
import {CategoryTape} from '../research/category-flow-study.mjs';
const stocks=Array.from({length:6},(_,index)=>({index,symbol:String(index).padStart(6,'0'),type:'STOCK'}));
function tape(){return new CategoryTape(stocks,{categories:[{kind:'sector',name:'test',symbols:stocks.slice(0,3).map(s=>s.symbol)},{kind:'theme',name:'test-theme',symbols:stocks.slice(0,3).map(s=>s.symbol)}]});}
const base=new Map(stocks.map(s=>[s.index,100]));
function inputs(){return {amounts:new Map([[0,400],[1,500],[2,500],[3,50],[4,50],[5,50]]),volumes:new Map(stocks.map(s=>[s.index,s.index<3?300:50])),quotes:new Map(stocks.map(s=>[s.index,{price:[101,105,104,100,100,100][s.index],time:1000}])),signals:stocks.map(()=>({close:100,ma20:100})),daily:new Map(stocks.map(s=>[s.index,{open:100}])),start:1000};}
test('category flow requires twenty prior completed sessions and isolates current samples',()=>{
 const t=tape();for(let day=0;day<19;day++){t.begin();t.sample(10,base,base);t.finish();}assert.deepEqual(t.candidates(10,inputs()),[]);t.begin();t.sample(10,base,base);t.finish();
 t.begin();t.sample(10,inputs().amounts,inputs().volumes);const found=t.candidates(10,inputs());assert.equal(found.length,2);assert.equal(found[0].i,0);assert.equal(found[0].rvol,3);assert.ok(found[0].lift>1.8);assert.equal(t.queue.length,20);assert.equal(t.coverage().historicalMembershipVerified,false);
});
test('a stock already up strongly is not a laggard and weak category flow is rejected',()=>{
 const t=tape();for(let day=0;day<20;day++){t.begin();t.sample(10,base,base);t.finish();}let data=inputs();data.quotes.get(0).price=103;assert.deepEqual(t.candidates(10,data),[]);data=inputs();data.amounts=base;assert.deepEqual(t.candidates(10,data),[]);data=inputs();data.volumes.set(0,199);assert.deepEqual(t.candidates(10,data),[]);
});
test('rolling baseline drops expired days and does not duplicate membership',()=>{
 const t=tape();for(let day=0;day<21;day++){t.begin();const values=new Map(base);if(day===0)values.set(0,10000);t.sample(10,values,values);t.finish();}assert.equal(t.amount[10],2000);assert.equal(t.queue.length,20);assert.equal(t.groups[0].indexes.length,3);
});
