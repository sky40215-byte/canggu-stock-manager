import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {pscReview,applyPsc} from '../frontend/psc-review.js';
import {cashLedger} from '../frontend/wealth-math.js';

const now=Date.parse('2025-01-02T05:31:00Z');
const sample=()=>({schema:'duangu.psc.1',environment:'Live',date:'20250102',captured:'2025-01-02T05:30:00Z',
  positions:[{code:'2330',name:'範例台股',shares:'100',cost:'9500',session:'0',credit:false}],
  trades:[{code:'2330',name:'範例台股',date:'20250102',time:'095200',session:'1',side:'1',kind:'0',price:'95',qty:'100',amount:'9500',fees:'10',tax:'0',fill:'123'}]});
const book=()=>({holdings:[{name:'2330 海外',symbol:'2330',market:'jp',shares:4},{name:'0050',shares:10}],
  transactions:[],cashAccount:{opened:'2025-01-01',initial:30000,entries:[],settled:[],skip:[]}});
const quote=()=>({price:98});
const selection=[{id:'p0',cost:'95'},{id:'t0'}];

test('preview is inert and only reviewed fields are imported',()=>{
  const file=sample(), data=book(), before=structuredClone(data);
  file.token='private';file.positions[0].account='private';file.trades[0].uid='private';
  assert.equal(pscReview(file,data,now).lock,'');
  const next=applyPsc(file,data,[selection[0]],quote,now);
  assert.deepEqual(data,before);
  assert.equal(next.holdings.length,3);
  assert.equal(next.holdings[2].cost,95);
  assert.equal(next.holdings[0].shares,4);
  assert.equal(next.transactions.length,0);
  assert.equal(JSON.stringify(next).includes('private'),false);
});
test('same-day matches do not alter cash or duplicate the inventory',()=>{
  const data=book(), file=sample();
  data.holdings.push({id:'keep',name:'2330',shares:3,cost:80,targetWeight:20});
  const changes=applyPsc(file,data,selection,quote,now);
  const next={...data,...changes};
  assert.equal(next.holdings[2].shares,100);
  assert.equal(next.holdings[2].targetWeight,20);
  assert.equal(next.holdings[2].id,'keep');
  assert.equal(next.transactions[0].recordOnly,true);
  assert.equal(cashLedger(next,'2025-01-02').bank,30000);
  assert.equal(cashLedger(next,'2025-01-02').outgoing,0);
  assert.ok(pscReview(file,next,now).trades[0].reason);
  assert.throws(()=>applyPsc(file,next,[selection[1]],quote,now));
});
test('block test environment, stale, future, duplicate choices, and unsupported versions',()=>{
  for(const patch of [{environment:'Test'},{captured:'2025-01-02T02:00:00Z'},{captured:'2025-01-02T05:32:00Z'},{date:'20250101'},{schema:'0'}]){
    assert.throws(()=>applyPsc({...sample(),...patch},book(),selection,quote,now));
  }
  assert.throws(()=>applyPsc(sample(),book(),[selection[0],selection[0]],quote,now));
  assert.throws(()=>applyPsc(sample(),book(),[{id:'p0',cost:''}],quote,now));
});
test('do not overwrite ambiguous or margin inventory, or guess stock quantity',()=>{
  const file=sample();
  file.positions.push({...file.positions[0]});
  assert.ok(pscReview(file,book(),now).positions.every(p=>p.reason));
  file.positions.pop();file.positions[0].credit=true;
  assert.ok(pscReview(file,book(),now).positions[0].reason);
  const t=file.trades[0];
  t.session='0'; t.qty='1'; t.amount='95000';
  assert.equal(pscReview(file,book(),now).trades[0].shares,1000);
  t.amount='80000';
  assert.ok(pscReview(file,book(),now).trades[0].reason);
  t.amount='95';
  assert.ok(pscReview(file,book(),now).trades[0].reason);
});
test('reject both copies of a repeated execution, including changed price',()=>{
  const file=sample();
  file.trades.push({...file.trades[0],price:'96',amount:'9600'});
  assert.ok(pscReview(file,book(),now).trades.every(t=>t.reason));
  assert.throws(()=>applyPsc(file,book(),selection,quote,now));
});
test('Windows bridge exposes only account reads, never order calls',()=>{
  const script=readFileSync('scripts/psc-readonly.ps1','utf8');
  assert.deepEqual([...script.matchAll(/\$api\.(\w+)\(/gi)].map(m=>m[1]).sort(),
    ['Fini2','GetAccountList','Init2','SetEchoType','SetEchoType','Stock_QueryMatch','Stock_QueryPosition']);
});
test('real PowerShell parser produces a read-only synthetic preview with no account identifiers',{skip:process.platform!=='win32'},()=>{
  const out=execFileSync('powershell.exe',['-NoProfile','-File','scripts/psc-readonly.ps1','-Mode','Demo'],{encoding:'utf8',windowsHide:true});
  assert.ok(!out.includes('PRIVATE'));
  const preview=pscReview(JSON.parse(out),book());
  assert.ok(preview.lock);
  assert.equal(preview.positions[0].stock,'2330 範例&測試');
  assert.equal(preview.trades[0].shares,100);
});
