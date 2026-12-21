import test from 'node:test';
import assert from 'node:assert/strict';
import {cashLedger, wealthSnapshot, wealthChange, investmentReturns, xirr, reconcileFlows} from '../frontend/wealth-math.js';
import {manualWeights, exposureBreakdown} from '../frontend/etf-exposure.js';
import {createDecision, decisionValues, decisionCheckpoints} from '../frontend/decision-review.js';

const start='2025-01-01', end='2026-01-01';
const setup=()=>({cashAccount:{opened:start,initial:10000,entries:[],settled:[],skip:['existing']},holdings:[],transactions:[]});
const snapshot=(s,date,price)=>wealthSnapshot(s,date,()=>({price,date}));
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-6, a+' != '+b);

test('avoid double counting opening trades, outstanding settlements, deposits and dividends',()=>{
  const s=setup();
  s.transactions.push({id:'existing',date:start,stock:'2330',type:'buy',price:50,shares:1});
  const a=snapshot(s,start);
  assert.equal(a.nav,10000);
  s.holdings=[{name:'2330 台積電',shares:10}];
  s.transactions.push({id:'new',date:end,stock:'2330',type:'buy',shares:10,price:100,fees:1});
  s.cashAccount.entries.push({date:end,amount:1000});
  const b=snapshot(s,end,110);
  assert.equal(b.nav,11099);
  const pending=cashLedger(s,end);
  assert.equal(pending.available,9999);
  assert.equal(pending.bank,11000);
  assert.equal(wealthChange(a,b).gain,99);
  close(investmentReturns([a,b],s.cashAccount.entries).twr,.0099);
  s.cashAccount.settled=['new'];
  assert.equal(cashLedger(s,end).bank,9999);
  assert.equal(snapshot(s,end,110).nav,b.nav);
  s.transactions.push({id:'div',date:end,type:'dividend',receivedAmount:32});
  assert.equal(wealthChange(a,snapshot(s,end,110)).gain,131);
});
test('reconcile backdated cash without changing saved market data',()=>{
  const s=setup(), point=snapshot(s,start);
  s.cashAccount.entries.push({date:start,amount:120});
  const updated=reconcileFlows(point,s.cashAccount);
  assert.equal(updated.nav,10120);
  assert.equal(updated.external,120);
  assert.equal(point.nav,10000);
  assert.equal(reconcileFlows(updated,s.cashAccount).nav,10120);
  s.cashAccount.entries=[];
  assert.equal(reconcileFlows(updated,s.cashAccount).nav,10000);
});
test('return measures exclude net cash flows and suppress ambiguous XIRR',()=>{
  const s=setup();
  s.cashAccount.initial=0;
  s.holdings=[{name:'2330',shares:100}];
  const a=snapshot(s,start,100);
  s.cashAccount.entries.push({date:end,amount:3000});
  const b=snapshot(s,end,110);
  const result=investmentReturns([a,b],s.cashAccount.entries);
  close(result.twr,.1);
  close(result.xirr,.1);
  close(result.net,1000);
  assert.equal(xirr([{day:start,amount:-100},{day:end,amount:230},{day:'2027-01-01',amount:-132}]),null);
});
test('separate FX changes, reject stale prices and unexplained inventory',()=>{
  const s={holdings:[{market:'us',currency:'USD',symbol:'AAPL',shares:10}]};
  const mark=(date,price,rate)=>wealthSnapshot(s,date,()=>({datetime:date,price}),{USD:{rate,date}});
  const a=mark(start,10,30), b=mark(end,11,32);
  const change=wealthChange(a,b);
  assert.equal(change.changes[0].fx,200);
  assert.equal(change.changes[0].market,320);
  assert.equal(change.gain,520);
  assert.equal(wealthSnapshot(s,end,()=>({price:11,date:start}),{USD:{rate:32,date:end}}).nav,null);
  assert.equal(mark(end,11,0).nav,null);
  s.holdings[0].shares++;
  assert.ok(wealthChange(a,mark(end,11,32)).reason);
});
test('ETF overlap retains unknown value and rejects repeated or excessive weights',()=>{
  const sheet=manualWeights('2330,台積電,50%',start);
  const result=exposureBreakdown([{code:'2330',value:1000},{code:'0050',value:2000}],{'0050':sheet});
  assert.equal(result.unknown,1000);
  assert.equal(result.rows[0].amount,2000);
  assert.equal(result.rows[0].overlap,true);
  assert.throws(()=>manualWeights('2330 50\n2330 20',start));
  assert.throws(()=>manualWeights('2330 55\n2454 49',start));
});
test('review compares equal starting cash, including fees, tax and remaining cash',()=>{
  const d=createDecision({symbol:'2330',market:'tw',currentShares:10,price:100,averageCost:105,budget:20000,shareUnit:1,commissionRatePercent:.1,sellTaxRatePercent:.3},{buyPrice:100});
  const v=decisionValues(d,90);
  assert.equal(v.shares,199);
  close(v.difference,-2081.54);
});
test('decision review counts unique trading dates and rejects conflicting closes',()=>{
  const rows=Array.from({length:20},(_,i)=>({date:'2025-01-'+String(i+2).padStart(2,'0'),close:i+1}));
  const pts=decisionCheckpoints(start,[...rows,rows[0]].reverse(),'2025-01-07',end);
  assert.deepEqual(pts.map(r=>r.point.close),[5,20,6]);
  assert.throws(()=>decisionCheckpoints(start,[...rows,{...rows[0],close:11}],null,end));
});
