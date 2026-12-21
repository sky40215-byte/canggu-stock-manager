import test from 'node:test';
import assert from 'node:assert/strict';
import { brokerCheckUpdates, brokerDateIssue, reconcileBrokerHolding } from '../frontend/broker-reconcile.js';

const date = '2026-11-20';
const baseline = { date: '2026-11-06', shares: 100, cost: 25, name: '範例公司' };
const row = { action: 'update', code: '009816', name: '範例公司', shares: 130, cost: 27, existing: [{ shares: 150, cost: 26 }] };
const purchase = { id: 'buy-1', date: '2026-11-10', code: '009816', type: 'buy', shares: 50, price: 31 };

test('replays from the last confirmed balance without double-counting purchases already reflected in holdings', () => {
  const result = reconcileBrokerHolding(row, baseline, [
    { ...purchase, code: '2330' }, { ...purchase, date: '2026-11-05' },
    { ...purchase, type: 'dividend' }, { ...purchase, market: 'jp' }, purchase
  ], date);
  assert.equal(result.expected, 150);
  assert.equal(result.difference, -20);
  assert.equal(result.status, 'different');
  assert.match(result.message, /券商少 20 股/);
  const sold = { date: '2026-11-11', stock: '009816 範例公司', type: 'sell', shares: 20 };
  assert.equal(reconcileBrokerHolding(row, baseline, [sold, purchase], date).status, 'matched');
});

test('first inventory and ambiguous timelines do not infer balances or count duplicate trades', () => {
  assert.equal(reconcileBrokerHolding(row, null, [purchase], date).status, 'first');
  for (const trades of [
    [{ ...purchase, date: baseline.date }], [{ ...purchase, date }],
    [purchase, { ...purchase, id: 'another' }], [{ ...purchase, date: '2026-11-31' }],
    [{ ...purchase, recordOnly: true }], [{ ...purchase, code: '', stock: '範例公司' }],
    [{ ...purchase, shares: 101, type: 'sell' }], [{ ...purchase, shares: -10 }]
  ]) {
    const check = reconcileBrokerHolding(row, baseline, trades, date);
    assert.equal(check.status, 'review');
    assert.equal(check.difference, null);
  }
  assert.equal(reconcileBrokerHolding(row, baseline, [], baseline.date).status, 'review');
});

test('requires a real inventory date and prevents snapshots older than a newer check or trade', () => {
  assert.equal(brokerDateIssue(date, date), '');
  for (const value of ['', '2026-02-29', '2026-11-22']) assert.ok(brokerDateIssue(value, date));
  assert.equal(reconcileBrokerHolding(row, baseline, [], '2026-11-05').status, 'blocked');
  assert.equal(reconcileBrokerHolding(row, null, [purchase], '2026-11-09').status, 'blocked');
});

test('saves only reviewed inventory fields, retaining skipped and omitted balances and leading zeros', () => {
  const original = { '2330': baseline, '1101': baseline };
  const updates = brokerCheckUpdates([row, { ...row, code: '2330', action: 'skip' }, { ...row, action: 'merge' }], date);
  assert.deepEqual({ ...original, ...updates }, { ...original, '009816': { date, name: row.name, shares: 130, cost: 27 } });
  assert.throws(() => brokerCheckUpdates([row, row], date));
  assert.throws(() => brokerCheckUpdates([{ ...row, cost: NaN }], date));
});
