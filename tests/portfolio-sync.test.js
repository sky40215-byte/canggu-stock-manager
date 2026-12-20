import assert from 'node:assert/strict';
import test from 'node:test';
import { readPortfolioRow, writePortfolioRow } from '../frontend/portfolio-sync.js';

function database() {
  let row = null;
  let version = 0;
  const client = {
    from(table) {
      assert.equal(table, 'portfolio_data');
      let operation = 'read';
      let payload;
      const filters = new Map();
      const query = {
        select() { return query; },
        update(data) { operation = 'update'; payload = data; return query; },
        insert(data) { operation = 'insert'; payload = data; return query; },
        eq(key, value) { filters.set(key, value); return query; },
        async maybeSingle() {
          if (operation === 'read') return { data: row && row.user_id === filters.get('user_id') ? structuredClone(row) : null, error: null };
          if (row?.user_id !== filters.get('user_id') || row.updated_at !== filters.get('updated_at')) return { data: null, error: null };
          row = { ...row, data: payload.data, updated_at: String(++version) };
          return { data: { updated_at: row.updated_at }, error: null };
        },
        async single() {
          if (row) return { data: null, error: { code: '23505' } };
          row = { ...payload, updated_at: String(++version) };
          return { data: { updated_at: row.updated_at }, error: null };
        }
      };
      return query;
    }
  };
  return { client, current: () => structuredClone(row) };
}

test('two devices keep the first saved transaction when the second writes an older version', async () => {
  const db = database();
  const first = await writePortfolioRow(db.client, 'account-1', { transactions: [] }, '');
  const base = first.version;
  const saved = await writePortfolioRow(db.client, 'account-1', { transactions: [{ id: 'buy' }] }, base);
  const conflict = await writePortfolioRow(db.client, 'account-1', { transactions: [{ id: 'dividend' }] }, base);
  assert.equal(saved.status, 'saved');
  assert.equal(conflict.status, 'conflict');
  assert.equal(conflict.row.updated_at, saved.version);
  assert.equal(db.current().data._syncProtocol, 2);
  assert.deepEqual(db.current().data.transactions, [{ id: 'buy' }]);
});

test('first insertion conflicts safely when another device has already created the account row', async () => {
  const db = database();
  await writePortfolioRow(db.client, 'account-1', { transactions: [{ id: 'first' }] }, '');
  const conflict = await writePortfolioRow(db.client, 'account-1', { transactions: [{ id: 'second' }] }, '');
  assert.equal(conflict.status, 'conflict');
  assert.deepEqual((await readPortfolioRow(db.client, 'account-1')).data.transactions, [{ id: 'first' }]);
});

test('the same dividend confirmed on two devices produces one saved receipt', async () => {
  const db = database();
  const initial = await writePortfolioRow(db.client, 'account-1', { transactions: [] }, '');
  const receipt = { id: 'cash-dividend:2330:2026-07-01', dividendKey: '2330:2026-07-01', type: 'dividend', receivedAmount: 1200 };
  await writePortfolioRow(db.client, 'account-1', { transactions: [receipt] }, initial.version);
  const second = await writePortfolioRow(db.client, 'account-1', { transactions: [receipt] }, initial.version);
  assert.equal(second.status, 'conflict');
  assert.deepEqual(db.current().data.transactions, [receipt]);
});
