import { isTaiwanImportCode, parseTradeDate } from './holding-image-import.js?v=20261126h';

const validDate = (date) => typeof date === 'string' && Boolean(date) && parseTradeDate(date) === date;
const validShares = (value) => Number.isSafeInteger(Number(value)) && Number(value) > 0;
const nameKey = (value) => String(value || '').normalize('NFKC').replace(/^\d{4,6}\s*/, '')
  .replace(/[\s*＊]/g, '').replace(/臺/g, '台').toUpperCase();
const quantity = (value) => value.toLocaleString('zh-TW');

export function brokerDateIssue(date, today) {
  if (!validDate(date)) return '請選擇截圖上的庫存日期';
  if (date > today) return '庫存日期不可晚於今天';
  return '';
}

// The account's current holdings may already include trades. Only replay
// changes against an independently confirmed broker balance.
export function reconcileBrokerHolding(row, baseline, transactions, date) {
  const unsure = (message) => ({ status: 'review', message, difference: null });
  const blocked = (message) => ({ status: 'blocked', message, difference: null });
  if (!validDate(date) || !isTaiwanImportCode(row.code) || !validShares(row.shares)) {
    return unsure('請核對庫存日期、代號與股數');
  }
  if (baseline && (!validDate(baseline.date) || !validShares(baseline.shares))) {
    return unsure('上次核對資料不完整，這次確認後將重新建立基準');
  }
  if (baseline && date < baseline.date) return blocked(`上次核對日期為 ${baseline.date}，請改用較新的庫存截圖`);

  const names = new Set([baseline?.name, row.name, row.existing?.[0]?.name].map(nameKey).filter(Boolean));
  const seen = new Set(), daily = new Map();
  let bought = 0, sold = 0, warning = '';
  for (const tx of transactions) {
    if (!['buy', 'sell'].includes(tx.type) || (tx.market && tx.market !== 'tw')) continue;
    const code = tx.code || String(tx.stock || '').match(/\b\d{4,6}[A-Z]?\b/i)?.[0];
    if (code ? code !== row.code : !names.has(nameKey(tx.stock))) continue;
    if (!validDate(tx.date)) {
      warning = '有成交日期不明的紀錄，無法確認是否已計入';
      continue;
    }
    if (tx.date > date) return blocked(`帳本已有 ${tx.date} 的成交，請改用成交後的庫存截圖`);
    if (!baseline || tx.date < baseline.date) continue;
    if (tx.date === baseline.date || tx.date === date) {
      warning = '核對當日有成交，無法確定截圖是否已包含該筆交易';
      continue;
    }
    if (!code || tx.recordOnly || !validShares(tx.shares)) {
      warning = '有僅登錄、缺代號或股數不明的成交，請先核對交易明細';
      continue;
    }
    const signature = JSON.stringify([tx.date, tx.type, Number(tx.shares), Number(tx.price), Number(tx.fees), Number(tx.tax)]);
    if (seen.has(signature) || (tx.id && seen.has(tx.id))) warning = '有疑似重複的成交，請核對交易明細';
    seen.add(signature);
    if (tx.id) seen.add(tx.id);
    const shares = Number(tx.shares);
    if (tx.type === 'buy') bought += shares;
    else sold += shares;
    daily.set(tx.date, (daily.get(tx.date) || 0) + (tx.type === 'buy' ? shares : -shares));
  }
  if (!baseline) return { status: 'first', message: '首次對帳，確認後以本次庫存為基準', difference: null };
  if (date === baseline.date) return unsure('與上次核對為同一天，請核對兩張截圖的時間順序');
  if (warning) return unsure(warning);
  let expected = Number(baseline.shares);
  for (const day of [...daily.keys()].sort()) {
    expected += daily.get(day);
    if (expected < 0 || !Number.isSafeInteger(expected)) return unsure('成交推算的庫存異常，請確認是否漏登或重複');
  }
  const difference = Number(row.shares) - expected;
  const label = difference ? `券商${difference > 0 ? '多' : '少'} ${quantity(Math.abs(difference))} 股` : '股數相符';
  const message = `${label}。上次 ${baseline.date} 核對 ${quantity(Number(baseline.shares))} 股，之後買進 ${quantity(bought)} 股、賣出 ${quantity(sold)} 股，推算 ${quantity(expected)} 股，本次 ${quantity(Number(row.shares))} 股`;
  return { status: difference ? 'different' : 'matched', message, expected, difference, bought, sold };
}

// Returning only accepted rows keeps positions omitted by a cropped image intact.
export function brokerCheckUpdates(rows, date) {
  const checks = {};
  for (const { action, code, name, shares, cost } of rows) {
    if (!['add', 'update'].includes(action)) continue;
    if (!validDate(date) || !isTaiwanImportCode(code) || !validShares(shares) ||
        !Number.isFinite(cost) || cost < 0 || Object.hasOwn(checks, code)) {
      throw new Error('請檢查庫存日期、股數、成本及重複代號');
    }
    checks[code] = { date, shares: Number(shares), cost, name };
  }
  return checks;
}
