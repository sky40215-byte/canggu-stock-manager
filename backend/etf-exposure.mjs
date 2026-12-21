const etfPattern = /^00\d{2,4}[A-Z]?$/;
const stockPattern = /^[1-9]\d{3}[A-Z]?$/;
const publicCSV = 'https://raw.githubusercontent.com/dj8111/taiwan-etf-holdings/main/data/etf_holdings_latest.csv';
const day = 86400000;
const taipeiDay = (daysAgo = 0) => new Date(Date.now() + 8 * 3600000 - daysAgo * day).toISOString().slice(0, 10);
const cache = new Map();
let dailyFile, unavailableUntil = 0;

// Use only one disclosure date per fund. Never fill gaps with older constituents.
export function normalizeEtf(symbol, history, source, today = taipeiDay()) {
  const latest = history.filter(({ date }) => /^\d{4}-\d{2}-\d{2}$/.test(date)
    && date <= today && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date)
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  if (!latest || !Array.isArray(latest.components)) return null;
  const components = [], seen = new Set();
  let total = 0;
  for (const row of latest.components) {
    const code = String(row.symbol ?? '').trim().toUpperCase().replace(/(?:\.TW[O]?| TT)$/, '');
    const weight = Number(row.weight);
    if (!stockPattern.test(code) || !(weight > 0 && weight <= 100)) continue;
    if (seen.has(code)) return null;
    seen.add(code);
    total += weight;
    components.push({ code, name: String(row.name || '').trim().slice(0, 50), weight });
  }
  if (!components.length || total > 100.000001) return null;
  return { symbol, date: latest.date, source, components };
}

// The public export includes quoted company names with commas and escaped quotes.
export function parseEtfCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  const fields = lines.shift().split(',');
  const columns = ['etf_code', 'record_date', 'stock_code', 'stock_name', 'weight'].map((name) => fields.indexOf(name));
  if (columns.some((i) => i < 0)) throw new Error('ETF 權重欄位已變動。');
  const funds = new Map();
  for (const line of lines) {
    const cells = line.includes('"')
      ? Array.from((line + ',').matchAll(/(?:"((?:[^"]|"")*)"|([^,"]*)),/g), ([, quoted, value]) => value ?? quoted.replaceAll('""', '"'))
      : line.split(',');
    if (cells.length !== fields.length) continue;
    const [symbol, date, code, name, weight] = columns.map((i) => cells[i]);
    if (!etfPattern.test(symbol)) continue;
    if (!funds.has(symbol)) funds.set(symbol, new Map());
    const dates = funds.get(symbol);
    if (!dates.has(date)) dates.set(date, { date, components: [] });
    dates.get(date).components.push({ symbol: code, name, weight });
  }
  const latest = new Map();
  for (const [symbol, dates] of funds) {
    const result = normalizeEtf(symbol, [...dates.values()], 'community');
    if (result) latest.set(symbol, result);
  }
  return latest;
}

async function publicHoldings() {
  const response = await fetch(publicCSV, { redirect: 'error', signal: AbortSignal.timeout(12000) });
  if (!response.ok || !response.body) throw new Error('公開權重檔暫時無法取得。');
  const parts = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 12 * 1024 * 1024) throw new Error('公開權重檔格式異常。');
    parts.push(chunk);
  }
  return parseEtfCsv(Buffer.concat(parts).toString('utf8'));
}

async function loadEtf(symbol) {
  const key = process.env.FUGLE_API_KEY?.trim();
  if (key && Date.now() >= unavailableUntil) {
    try {
      const query = new URLSearchParams({ from: taipeiDay(14), to: taipeiDay(), sort: 'desc' });
      const response = await fetch(`https://api.fugle.tw/marketdata/v1.0/stock/ownership/etf-holdings/${symbol}?${query}`, {
        headers: { 'X-API-KEY': key }, redirect: 'error', signal: AbortSignal.timeout(7000)
      });
      if (response.ok) {
        const payload = await response.json();
        const result = payload.symbol === symbol && Array.isArray(payload.data)
          && normalizeEtf(symbol, payload.data, 'fugle');
        if (result) return result;
      } else if ([401, 403, 429].includes(response.status)) {
        unavailableUntil = Date.now() + 15 * 60000;
      }
    } catch { /* Public weights are available even with a restricted plan. */ }
  }
  // Share one all-market download. No personal symbols are sent to the mirror.
  if (!dailyFile || dailyFile.expires <= Date.now()) {
    dailyFile = { expires: Date.now() + 3600000, pending: publicHoldings() };
    dailyFile.pending.catch(() => { dailyFile.expires = Date.now() + 60000; });
  }
  const result = (await dailyFile.pending).get(symbol);
  if (!result) throw Object.assign(new Error('沒有可核對的台股成分明細，可貼上投信權重表。'), { status: 404 });
  return result;
}

export async function etfHoldings(symbol) {
  if (typeof symbol !== 'string' || !etfPattern.test(symbol)) {
    throw Object.assign(new Error('請使用台灣 ETF 代號。'), { status: 400 });
  }
  const entry = cache.get(symbol);
  if (entry && entry.expires > Date.now()) return entry.pending;
  const pending = loadEtf(symbol).catch((error) => {
    if (cache.get(symbol)?.pending === pending) cache.delete(symbol);
    if (error.status === 404) throw error;
    throw Object.assign(new Error('權重來源暫時無法連線，請稍後再試或手動補表。'), { status: 502 });
  });
  cache.set(symbol, { pending, expires: Date.now() + 3600000 });
  if (cache.size > 512) cache.delete(cache.keys().next().value);
  return pending;
}
