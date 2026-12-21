import { compareTopup } from './portfolio-math.js?v=20261128e';
import { formatScenarioMoney } from './scenario-compare.js?v=20261126k';
import { dividendSymbol } from './cash-dividends.js?v=20261128d';

const zones = {
  tw: 'Asia/Taipei', us: 'America/New_York', ca: 'America/Toronto', jp: 'Asia/Tokyo',
  hk: 'Asia/Hong_Kong', sg: 'Asia/Singapore', kr: 'Asia/Seoul', in: 'Asia/Kolkata',
  gb: 'Europe/London', fr: 'Europe/Paris', de: 'Europe/Berlin', au: 'Australia/Sydney'
};
const isDate = (value) => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const moveDay = (day, offset) => new Date(Date.parse(day) + offset * 86400000).toISOString().slice(0, 10);
const marketDate = (market) => new Intl.DateTimeFormat('sv-SE', { timeZone: zones[market] }).format(new Date());
const positive = (n) => Number.isFinite(n) && n > 0;
const validDecision = (d) => d?.version === 1 && isDate(d.start) && Object.hasOwn(zones, d.market)
  && (d.market === 'tw' ? /^\d{4,6}[A-Z]?$/.test(d.symbol) && d.currency === 'TWD'
    : /^[A-Z0-9._-]{1,30}$/.test(d.symbol) && /^[A-Z]{3}$/.test(d.currency) && Boolean(d.exchange || d.micCode))
  && [d.currentShares, d.averageCost, d.price, d.buyPrice, d.budget].every(positive)
  && Number.isSafeInteger(d.currentShares) && [1, 1000].includes(d.shareUnit)
  && Number.isFinite(d.commissionRatePercent) && d.commissionRatePercent >= 0 && d.commissionRatePercent <= 1
  && Number.isFinite(d.sellTaxRatePercent) && d.sellTaxRatePercent >= 0 && d.sellTaxRatePercent <= 5;

// Freeze the parameters used for the trial. Later position edits must never affect this replay.
export function createDecision(item, scenario) {
  const market = item.market || 'tw';
  if (!Object.hasOwn(zones, market)) return null;
  const decision = {
    version: 1, market, start: marketDate(market), currency: item.currency || 'TWD',
    symbol: market === 'tw' ? dividendSymbol(item.symbol) || dividendSymbol(item.name) : String(item.symbol || '').trim().toUpperCase(),
    exchange: item.exchange || '', micCode: item.micCode || '',
    currentShares: item.currentShares, averageCost: item.averageCost, price: item.price,
    budget: item.budget, shareUnit: item.shareUnit, buyPrice: scenario.buyPrice,
    commissionRatePercent: item.commissionRatePercent, sellTaxRatePercent: item.sellTaxRatePercent
  };
  return validDecision(decision) ? decision : null;
}

export function decisionValues(decision, close) {
  if (!validDecision(decision) || !positive(close)) throw new Error('請核對試算條件與收盤價。');
  const { baseline, added } = compareTopup(decision, decision.buyPrice, close);
  // The two strategies start with the same cash balance. No double counting of the buy fee.
  const net = (plan) => plan.marketValue - plan.saleCommission - plan.saleTax + plan.remaining;
  const keep = net(baseline), buy = net(added);
  return { keep, buy, difference: buy - keep, shares: added.shares, remaining: added.remaining };
}

export function decisionCheckpoints(start, candles, reviewDate, cutoff) {
  const sessions = new Map();
  for (const { date, close } of candles) {
    if (!isDate(date) || date <= start || date > cutoff) continue;
    const price = Number(close);
    if (!positive(price) || (sessions.has(date) && sessions.get(date) !== price)) {
      throw new Error('歷史收盤價有缺漏或衝突，請稍後更新。');
    }
    sessions.set(date, price);
  }
  const sorted = [...sessions.keys()].sort().map((date) => ({ date, close: sessions.get(date) }));
  const checkpoints = [5, 20].map((n) => ({ label: '第 ' + n + ' 個交易日', point: sorted[n - 1] }));
  if (isDate(reviewDate) && reviewDate > start) {
    checkpoints.push({ label: '自訂 ' + reviewDate, point: sorted.find((p) => p.date >= reviewDate) });
  }
  const last = sorted.at(-1);
  if (last && sorted.length < 20 && !checkpoints.some(({ point }) => point === last)) {
    checkpoints.unshift({ label: '最近收盤', point: last });
  }
  return checkpoints;
}

async function readPrices(d, from, to, getJson) {
  const taiwan = d.market === 'tw';
  const params = new URLSearchParams({ from, to, adjusted: 'false' });
  if (taiwan) params.set('symbols', d.symbol);
  else for (const key of ['market', 'symbol', 'exchange', 'micCode']) params.set(key, d[key]);
  const data = await getJson((taiwan ? '/api/fugle/performance?' : '/api/markets/history?') + params);
  const series = taiwan ? data.series?.find((item) => item.code === d.symbol) : data;
  if (series?.error) throw new Error(series.error);
  if (data.adjusted !== false || !Array.isArray(series?.candles)) throw new Error('尚未取得未還原收盤價。');
  if (!taiwan && (data.currency === 'GBp' ? 'GBX' : data.currency) !== d.currency) {
    throw new Error('歷史行情與試算幣別不同，暫停比較。');
  }
  return series.candles;
}

export async function fetchDecisionCheckpoints(d, reviewDate, cutoff, getJson) {
  const { start } = d;
  if (start >= cutoff) return decisionCheckpoints(start, [], reviewDate, cutoff);
  // An API series covers at most 364 calendar days. Query distant custom reviews separately.
  const limit = moveDay(start, 364);
  const end = cutoff < limit ? cutoff : limit;
  const candles = await readPrices(d, start, end, getJson);
  const checkpoints = decisionCheckpoints(start, candles, reviewDate, end);
  if (isDate(reviewDate) && reviewDate > start && reviewDate <= cutoff && cutoff > end && !checkpoints.at(-1).point) {
    const since = reviewDate > end ? moveDay(reviewDate, -1) : end;
    const to = moveDay(since, 364) < cutoff ? moveDay(since, 364) : cutoff;
    const later = await readPrices(d, since, to, getJson);
    checkpoints.at(-1).point = decisionCheckpoints(since, later, reviewDate > since ? reviewDate : moveDay(since, 1), to).at(-1).point;
  }
  return checkpoints;
}

const verdicts = ['待驗證', '符合原先假設', '部分符合', '不符合原先假設', '證據不足'];
const escape = (text) => String(text ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function mountDecisionReview(container, { getJournal, getJson, onChange }) {
  let selectedId, previousKey, currentRow;
  const memo = new Map();
  const render = () => {
    const entries = getJournal().filter((row) => validDecision(row.decision));
    const row = entries.find((entry) => entry.id === selectedId) || entries[0];
    const heading = '<h3>加碼決策回顧</h3>';
    if (!row) {
      currentRow = null;
      container.innerHTML = heading + '<p class="personal-muted">在「加碼試算」比較兩種方案後，按「寫入投資日誌」並儲存。下個交易日起就能以收盤價追蹤當時的選擇。</p>';
      return;
    }
    const d = row.decision, saved = d.review;
    // Wait for finished local-market sessions. For overseas markets use the previous calendar day.
    const today = marketDate(d.market);
    const afterClose = d.market === 'tw' && new Date(Date.now() + 8 * 3600000).getUTCHours() >= 15;
    const cutoff = afterClose ? today : moveDay(today, -1);
    const key = JSON.stringify([cutoff, entries.map(({ id, title, reviewDate }) => [id, title, reviewDate])]);
    if (previousKey === key && currentRow === row) return;
    previousKey = key;
    currentRow = row;
    selectedId = row.id;
    const money = (n) => formatScenarioMoney(n, d.currency);
    const { shares, remaining } = decisionValues(d, d.price);
    const source = d.market === 'tw' ? 'Fugle' : 'Twelve Data';
    const custom = row.reviewDate;
    const pending = decisionCheckpoints(d.start, [], custom, cutoff);
    let results = pending;
    container.innerHTML = heading + `
      <div class="ledger-filters">
        <label style="min-width:0;flex:1 1 240px">已存試算（${entries.length}）
          <select data-pick>${entries.map(({ decision, title, id }, i) =>
            `<option value="${i}" ${id === selectedId ? 'selected' : ''}>${decision.start} · ${escape(decision.symbol)} · ${escape(title)}</option>`).join('')}</select>
        </label>
        <button class="secondary-button" type="button" data-refresh>更新收盤價</button>
      </div>
      <p><strong>${escape(d.symbol)} · ${d.start}</strong>　原持有 ${d.currentShares.toLocaleString('zh-TW')} 股，預算 ${money(d.budget)}。</p>
      <p>${shares ? `假設每股 ${money(d.buyPrice)} 加碼 ${shares.toLocaleString('zh-TW')} 股，扣除買入費用後剩 ${money(remaining)}。` : '預算不足以購入一個交易單位，兩方案相同。'}</p>
      <div class="personal-scroll scenario-comparison-table" tabindex="0" aria-label="各回顧日資產試算">
        <table class="personal-table"><thead><tr><th>觀察點</th><th>收盤日</th><th>收盤價</th><th>保留現金</th><th>加碼</th><th>加碼多／少</th></tr></thead><tbody></tbody></table>
      </div>
      <p class="personal-muted" role="status" data-status></p>
      ${custom && (!isDate(custom) || custom <= d.start) ? '<p>自訂回顧日需晚於記錄日，本次僅追蹤第 5、20 個交易日。</p>' : ''}
      <details class="method-note"><summary>計算方式與資料範圍</summary>
        <p>兩方案資產＝原持股及新增股數按收盤價賣出的淨額＋未動用現金。買賣手續費率 ${d.commissionRatePercent}%，賣出稅率 ${d.sellTaxRatePercent}%。均以原幣估算，不含股利、現金利息、匯率變化及拆併股調整。</p>
        <p>${source} 未還原日收盤價。以記錄日次日起的有效行情計日，資料缺漏可能使日期順延。自訂日期若休市，採其後第一筆可用收盤。海外行情取當地前一日以前。僅傳送代號、交易所與期間查價。</p>
      </details>
      <details class="method-note"><summary>當初的理由與風險</summary>
        <p style="white-space:pre-line;overflow-wrap:anywhere">${escape(row.thesis)}</p>
        ${row.risk ? `<p style="white-space:pre-line;overflow-wrap:anywhere">失效條件　${escape(row.risk)}</p>` : ''}
      </details>
      <form class="ledger-filters">
        <label>假設驗證<select data-verdict>${verdicts.map((value) => `<option ${value === saved?.verdict ? 'selected' : ''}>${value}</option>`).join('')}</select></label>
        <label style="min-width:0;flex:1 1 220px">回顧筆記<input type="text" maxlength="600" placeholder="哪項事實支持或推翻當時的看法？" data-note></label>
        <button type="submit" class="primary-button">儲存回顧</button>
      </form>
      <p class="personal-muted" data-saved role="status"></p>`;
    const find = (selector) => container.querySelector(selector);
    const status = find('[data-status]'), refresh = find('[data-refresh]'), feedback = find('[data-saved]');
    find('[data-note]').value = saved?.note || '';
    if (isDate(saved?.date)) feedback.textContent = '上次回顧 ' + saved.date;
    find('[data-pick]').addEventListener('change', (event) => {
      selectedId = entries[Number(event.target.value)].id;
      render();
    });
    const show = (points, info) => {
      if (!container.contains(status)) return;
      results = points;
      find('tbody').innerHTML = points.map(({ label, point }) => {
        const start = `<tr><th scope="row">${escape(label)}</th>`;
        if (!point) return start + '<td colspan="5">尚無對應收盤價</td></tr>';
        const { keep, buy, difference } = decisionValues(d, point.close);
        const delta = difference > 0 ? '多 ' + money(difference) : difference < 0 ? '少 ' + money(-difference) : '相同';
        return start + `<td>${point.date}</td><td>${money(point.close)}</td><td>${money(keep)}</td><td>${money(buy)}</td>
          <td class="${difference > 0 ? 'positive' : difference < 0 ? 'negative' : ''}"><strong>${delta}</strong></td></tr>`;
      }).join('');
      status.textContent = info;
    };
    const update = async (force) => {
      if (cutoff <= d.start) return show(pending, '從記錄日後的第一個交易日開始追蹤。');
      const cacheKey = JSON.stringify([d.market, d.symbol, d.exchange, d.micCode, d.currency, d.start, custom, cutoff]);
      refresh.disabled = true;
      status.textContent = '正在讀取歷史收盤價…';
      try {
        if (force || !memo.has(cacheKey)) memo.set(cacheKey, fetchDecisionCheckpoints(d, custom, cutoff, getJson));
        const points = await memo.get(cacheKey);
        show(points, `${source} · 查詢至 ${cutoff}。未滿觀察期或缺少行情時，保留空白。`);
      } catch (error) {
        memo.delete(cacheKey);
        show(results, (results.some((p) => p.point) ? '保留上次結果。' : '') + (error.message || '暫時無法查價，請稍後再試。'));
      } finally {
        refresh.disabled = false;
      }
    };
    refresh.addEventListener('click', () => update(true));
    find('form').addEventListener('submit', (event) => {
      event.preventDefault();
      if (!getJournal().includes(row)) {
        feedback.textContent = '日誌已更新，請重新選取後再儲存。';
        return;
      }
      d.review = { date: marketDate(d.market), verdict: find('[data-verdict]').value, note: find('[data-note]').value.trim(),
        prices: results.filter(({ point }) => point).map(({ label, point }) => ({ label, ...point })) };
      onChange();
      feedback.textContent = '已寫入投資日誌 · ' + d.review.date;
    });
    const savedPrices = Array.isArray(saved?.prices) ? saved.prices : [];
    show(pending.map(({ label }) => ({ label, point: savedPrices.find((p) =>
      p?.label === label && isDate(p.date) && p.date > d.start && p.date <= cutoff && positive(p.close)) })), '');
    void update(false);
  };
  return { render };
}
