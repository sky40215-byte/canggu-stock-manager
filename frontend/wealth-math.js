// Pure functions shared by the browser and the scheduled snapshot worker.
export const taipeiDay = (time = Date.now()) => new Date(time + 28800000).toISOString().slice(0, 10);
const finite = Number.isFinite;
const valid = (n) => finite(n) && n > 0;
const symbol = (value) => String(value || '').toUpperCase().match(/\b\d{4,6}[A-Z]?\b/)?.[0];
export const twCode = (item) => symbol(item.symbol) || symbol(item.name) || '';
export const stockKey = (item) => (item.market || 'tw') === 'tw' ? 'tw:' + (twCode(item) || item.name)
  : [item.market, item.symbol || item.name, item.micCode || item.exchange || ''].join(':').toUpperCase();

export function cashLedger(state, day) {
  const acct = state.cashAccount;
  if (!acct?.opened || day < acct.opened) return null;
  const skipped = new Set(acct.skip || []);
  const settled = new Set(acct.settled || []);
  const paid = [], trades = [];
  let external = 0, dividends = 0, bank = Number(acct.initial), incoming = 0, outgoing = 0;
  for (const entry of acct.entries || []) {
    if (entry.date < acct.opened || entry.date > day) continue;
    external += entry.amount;
    paid.push(entry);
  }
  bank += external;
  for (const row of state.transactions || []) {
    if (row.recordOnly || !row.date || row.date < acct.opened || row.date > day || skipped.has(row.id)) continue;
    const amount = Number(row.shares) * Number(row.price), fees = Number(row.fees || 0) + Number(row.tax || 0);
    if (row.type === 'dividend') {
      const net = finite(row.receivedAmount) ? row.receivedAmount : amount - fees;
      bank += net;
      dividends += net;
    } else if (['buy','sell'].includes(row.type)) {
      const value = (row.type === 'buy' ? -amount : amount) - fees;
      if (settled.has(row.id)) bank += value;
      else if (value < 0) outgoing -= value;
      else incoming += value;
      trades.push({ ...row, value, settled: settled.has(row.id) });
    }
  }
  return { opened: acct.opened, paid, bank, incoming, outgoing, available: bank - outgoing,
    equity: bank + incoming - outgoing, dividends, external, trades };
}

export function wealthSnapshot(state, day, quoteFor, rates = {}) {
  const ledger = cashLedger(state, day);
  const lines = new Map();
  const issues = [];
  let invested = 0;
  for (const item of state.holdings || []) {
    const key = stockKey(item);
    const shares = Number(item.shares);
    if (!shares) continue;
    const quote = quoteFor(item);
    const currency = (item.market || 'tw') === 'tw' ? 'TWD' : item.currency === 'GBp' ? 'GBX' : item.currency;
    const rate = currency === 'TWD' ? 1 : rates[currency]?.rate;
    const qCurrency = quote?.currency === 'GBp' ? 'GBX' : quote?.currency;
    const price = Number(quote?.price);
    const date = (quote?.date || quote?.datetime || '').slice(0, 10);
    const fxDay = rates[currency]?.date || '';
    if (!valid(price) || !valid(shares) || !valid(rate) || (qCurrency && currency !== qCurrency)
        || !date || date > day || !(Date.parse(day)-Date.parse(date) <= 7*86400000)
        || (currency !== 'TWD' && (!fxDay || fxDay > day || !(Date.parse(day)-Date.parse(fxDay) <= 7*86400000)))) {
      issues.push(item.name || key); continue;
    }
    const prev = lines.get(key);
    if (prev && (prev.price !== price || prev.rate !== rate || prev.currency !== currency)) { issues.push(item.name || key); continue; }
    const value = shares * price * rate;
    invested += value;
    lines.set(key, { key, name: item.name || key, currency, shares: (prev?.shares || 0) + shares,
      price, date, rate, fxDay, value: (prev?.value || 0) + value });
  }
  const sums = new Map();
  for (const trade of ledger?.trades || []) {
    const key = 'tw:' + (symbol(trade.stock) || trade.stock);
    const entry = sums.get(key) || { key, shares: 0, value: 0 };
    entry.shares += Number(trade.shares) * (trade.type === 'buy' ? 1 : -1);
    entry.value += trade.value;
    sums.set(key, entry);
  }
  const nav = invested + (ledger?.equity || 0);
  return { day, invested, lines: [...lines.values()], issues, nav: issues.length || !finite(nav) ? null : nav,
    account: ledger?.opened || '', cash: ledger?.equity || 0, external: ledger?.external || 0,
    dividends: ledger?.dividends || 0, trades: [...sums.values()] };
}

// Apply corrections to deposits/withdrawals without repricing past positions.
export function reconcileFlows(point, account) {
  if (!account || point.account !== account.opened || !finite(point.nav)) return point;
  const external = account.entries.reduce((sum,e) => e.date >= account.opened && e.date <= point.day ? sum + e.amount : sum, 0);
  const delta = external - point.external;
  return delta ? {...point, external, cash: point.cash + delta, nav: point.nav + delta} : point;
}

export function wealthChange(before, now) {
  if (!before || !now || before.day >= now.day) return { reason: '累積兩天紀錄後顯示變化' };
  if (!finite(before.nav) || !finite(now.nav)) return { reason: '行情或匯率不完整' };
  if (before.account !== now.account) return { reason: '現金帳戶已啟用，從新基準開始' };
  const indexed = (items) => new Map(items.map(r => [r.key, r]));
  const old = indexed(before.lines), current = indexed(now.lines);
  const past = indexed(before.trades), trades = indexed(now.trades);
  const changes = [];
  for (const key of new Set([...old.keys(), ...current.keys(), ...trades.keys(), ...past.keys()])) {
    const from = old.get(key), to = current.get(key);
    const traded = (trades.get(key)?.shares || 0) - (past.get(key)?.shares || 0);
    if (Math.abs((to?.shares || 0) - (from?.shares || 0) - traded) > 1e-6 || (from && to && from.currency !== to.currency))
      return { reason: '股數或幣別有變動，請核對成交及庫存' };
    const tradeNet = (trades.get(key)?.value || 0) - (past.get(key)?.value || 0);
    const total = (to?.value || 0) - (from?.value || 0) + tradeNet;
    const fx = from && to ? from.shares * from.price * (to.rate - from.rate) : 0;
    if (from || to || total) changes.push({ name: to?.name || from?.name || key, total, fx, market: total - fx });
  }
  const dividends = now.dividends - before.dividends;
  const flow = now.external - before.external;
  const gain = now.nav - before.nav - flow;
  if (Math.abs(changes.reduce((sum, row) => sum+row.total, dividends) - gain) > .01) return { reason: '餘額異動需要核對' };
  return { gain, flow, dividends, changes: changes.sort((a,b) => Math.abs(b.total)-Math.abs(a.total)) };
}

// Isolate roots on the log-rate axis. Ambiguous, singular and unbounded results stay unavailable.
export function xirr(flows) {
  const grouped = new Map();
  for (const {day, amount} of flows) {
    if (!finite(amount) || !finite(Date.parse(day))) return null;
    grouped.set(day, (grouped.get(day) || 0) + amount);
  }
  const dates = [...grouped.keys()].filter(d => grouped.get(d)).sort();
  if (dates.length < 2 || !dates.some(d => grouped.get(d) < 0) || !dates.some(d => grouped.get(d) > 0)) return null;
  const start = Date.parse(dates[0]);
  const entries = dates.map(d => [(Date.parse(d) - start) / 31536000000, grouped.get(d)]);
  const value = (r) => entries.reduce((n, [years, cash]) => n + cash * Math.exp(-r * years), 0);
  const roots = [];
  let a = -16, va = value(a);
  for (let k = 1; k <= 640; k++) {
    const b = -16 + k/20, vb = value(b);
    if (vb === 0) roots.push(b);
    else if (va * vb < 0) {
      let left = a, right = b;
      for (let i = 0; i < 60; i++) {
        const mid = (left + right) / 2;
        if (value(mid) * va > 0) left = mid;
        else right = mid;
      }
      roots.push((left + right) / 2);
    }
    a = b; va = vb;
  }
  return roots.length === 1 ? Math.expm1(roots[0]) : null;
}

export function investmentReturns(points, entries) {
  const first = points[0], end = points.at(-1);
  if (!first?.account || points.length < 2) return { reason: '需有現金帳戶與兩個以上完整日期' };
  let factor = 1;
  const flows = [{day:first.day, amount:-first.nav}];
  for (let i = 1; i < points.length; i++) {
    const a = points[i-1], b = points[i], delta = wealthChange(a,b);
    if (delta.reason) return delta;
    const payments = entries.filter(e => a.day < e.date && e.date <= b.day);
    if (payments.some(e=>e.date !== b.day) || Math.abs(payments.reduce((n,e)=>n+e.amount,0)-delta.flow) > .01)
      return {reason: '出入金日期缺少可比紀錄，請核對流水'};
    if (!(a.nav > 0) || b.nav < 0 || b.nav - delta.flow < 0) return { reason:'淨資產不足以計算報酬率' };
    factor *= (b.nav - delta.flow) / a.nav;
    flows.push({day:b.day, amount:-delta.flow});
  }
  flows.push({day:end.day, amount:end.nav});
  return { twr:factor - 1, xirr:xirr(flows), net:end.nav - first.nav - end.external + first.external };
}
