import test from 'node:test';
import assert from 'node:assert/strict';
import {compareCandidates,historyReader,screenData} from '../backend/screening.mjs';
import {priceZone,resultList,sizeCandidate} from '../frontend/candidates.js';

function fixture(price=103) {
  const rows=Array.from({length:65},(_,i)=>({
    date:new Date(Date.UTC(2026,0,i+1)).toISOString().slice(0,10),
    close:100,high:101,low:99,volume:100,macdHistogram:0
  }));
  const last=rows.at(-1);
  Object.assign(last,{close:price,high:price+1,low:price-1,volume:120,
    sma20:101,sma60:100,macdHistogram:1,rsi14:52});
  const quote={code:'2001',name:'範例',price,date:last.date,turnover:42000000,market:'上市'};
  return {rows,quote,last};
}

test('rank matching closes, ignore an unfinished newer session and check price',()=>{
  const {rows,quote}=fixture();
  rows.push({...rows.at(-1),date:'2026-08-01',close:3});
  const {item}=screenData(quote,rows,5);
  assert.equal(item.date,quote.date);
  assert.equal(item.score,7);
  assert.equal(item.volumeRatio,1.2);
  assert.equal(screenData({...quote,price:104},rows,5).reason,'mismatch');
  assert.equal(screenData(quote,rows.slice(0,-2),5).reason,'mismatch');
  assert.equal(screenData(quote,rows.slice(-9),5).reason,'short');
  rows.at(-5).low=null;
  assert.equal(screenData(quote,rows,5).reason,'invalid');
});

test('exact 2 percent does not earn the above-2 bonus; missing volume gets no points',()=>{
  const {rows,quote}=fixture(102);
  assert.equal(screenData(quote,rows,20).item.score,6);
  rows.at(-5).volume=null;
  const {item}=screenData(quote,rows,20);
  assert.equal(item.score,5);
  assert.equal(item.volumeRatio,null);
  assert.ok(item.scoreBreakdown[5].missing);
  assert.equal(item.breakout,false);
});

test('below support is not a bullish proximity match and excessive RSI costs two points',()=>{
  const {quote,rows,last}=fixture(98);
  last.sma20=97;last.sma60=94;
  const {item}=screenData(quote,rows,5);
  assert.equal(item.priority,0);
  assert.equal(priceZone(item),'below');
  last.rsi14=75;
  assert.equal(screenData(quote,rows,5).item.score,item.score-3);
});

test('sorting and filters keep the source immutable and preserve the server tie break',()=>{
  const {quote,rows}=fixture();
  const a=screenData(quote,rows,5).item;
  const b={...a,code:'2002',priority:a.priority+1,market:'上櫃'};
  const c={...a,code:'2010',price:80,score:2};
  const ordered=[c,a,b].sort(compareCandidates);
  assert.deepEqual(ordered,[b,a,c]);
  assert.deepEqual(resultList(ordered,{score:6,market:'上市',query:'範例'}),[a]);
  assert.deepEqual(resultList(ordered,{filter:'watch'},code=>code==='2002'),[b]);
  assert.equal(resultList(ordered,{sort:'price'})[0],c);
  assert.deepEqual(resultList(ordered,{}),[b,a,c]);
});

test('budget and risk caps use cents and respect whole lots, even with one or both caps off',()=>{
  const stock={entryLow:10.1,entryHigh:10.1,stop:9.9};
  const size=(budget,maxLoss,unit=1)=>sizeCandidate(stock,{budget,maxLoss,unit},n=>n);
  assert.equal(size(101,Infinity).shares,10);
  assert.equal(size(100000,200,1000).shares,1000);
  assert.equal(size(100000,199,1000).shares,0);
  assert.equal(size(Infinity,2).loss,2);
  assert.equal(size(Infinity,Infinity).shares,undefined);
  assert.equal(sizeCandidate({...stock,stop:10.1},{budget:100,maxLoss:100,unit:1},n=>n).shares,undefined);
});

test('concurrent scans share daily data, refresh by session and do not cache API failures',async()=>{
  let calls=0,time=0;
  const {quote,rows}=fixture();
  const read=historyReader(async()=>{calls++;if(calls===1)throw Error('temporary');return {candles:rows}},()=>time);
  await assert.rejects(read(quote));
  await Promise.all([read(quote),read(quote)]);
  await read(quote);
  assert.equal(calls,2);
  await read({...quote,date:'2026-08-20'});
  assert.equal(calls,3);
  time+=601000;
  await read(quote);
  assert.equal(calls,4);
});
