const fundCode = /^00\d{2,4}[A-Z]?$/;
const shareCode = /^[1-9]\d{3}[A-Z]?$/;
const today = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
const amount = (n) => Math.round(n).toLocaleString('zh-TW');
const percent = (n) => n.toFixed(2) + '%';
const escape = (s) => String(s ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

function validateWeights(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 2000) throw new Error('請提供 1 至 2,000 筆台股權重。');
  const seen = new Set();
  let sum = 0;
  for (const row of rows) {
    if (!shareCode.test(row?.code) || !Number.isFinite(row.weight) || row.weight <= 0 || row.weight > 100) {
      throw new Error('請檢查個股代號及權重，比例應大於 0% 且不超過 100%。');
    }
    if (seen.has(row.code)) throw new Error('同一份明細含重複代號 ' + row.code + '，請先核對。');
    seen.add(row.code);
    sum += row.weight;
  }
  if (sum > 100.000001) throw new Error('權重合計超過 100%，請核對資料。');
  return sum;
}

export function manualWeights(text, date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))
    || new Date(date).toISOString().slice(0, 10) !== date || date > today()) throw new Error('請選擇正確的權重資料日。');
  const lines = text.trim().split(/\r?\n/).filter((line) => line.trim());
  if (/代[號碼]|symbol|code/i.test(lines[0])) lines.shift();
  const components = lines.map((line, index) => {
    const cells = line.trim().split(/[,，\t]| +/).filter(Boolean);
    if (![2, 3].includes(cells.length) || !/^(?:\d+\.?\d*|\.\d+)[%％]?$/.test(cells.at(-1))) {
      throw new Error(`第 ${index + 1} 筆請依序填入代號、名稱（選填）、百分比。`);
    }
    return { code: cells[0].toUpperCase(), name: cells.length === 3 ? cells[1].slice(0, 50) : '', weight: Number(cells.at(-1).replace(/[%％]/, '')) };
  });
  validateWeights(components);
  return { date, components, source: 'manual' };
}

// The denominator always includes the full known fund value, even with missing weights.
export function exposureBreakdown(positions, sheets) {
  const funds = new Map(), shares = new Map();
  let total = 0, unpriced = 0, unknown = 0;
  function equity(code, name) {
    if (!shares.has(code)) shares.set(code, { code, name, direct: 0, indirect: 0, sources: [] });
    return shares.get(code);
  }
  for (const { code, name, value } of positions) {
    if (!Number.isFinite(value) || value <= 0) { unpriced++; continue; }
    total += value;
    if (fundCode.test(code)) {
      const fund = funds.get(code) || { code, name, value: 0, coverage: 0 };
      fund.value += value;
      funds.set(code, fund);
    } else if (shareCode.test(code)) {
      equity(code, name).direct += value;
    } else unknown += value;
  }
  for (const fund of funds.values()) {
    const sheet = sheets[fund.code];
    if (!sheet) { unknown += fund.value; continue; }
    try { fund.coverage = validateWeights(sheet.components); }
    catch { unknown += fund.value; continue; }
    fund.sheet = sheet;
    unknown += fund.value * Math.max(0, 1 - fund.coverage / 100);
    for (const component of sheet.components) {
      const row = equity(component.code, component.name);
      const value = fund.value * component.weight / 100;
      row.indirect += value;
      row.sources.push({ fund: fund.code, weight: component.weight, value });
    }
  }
  const rows = [...shares.values()].map((row) => ({
    ...row, amount: row.direct + row.indirect, ratio: (row.direct + row.indirect) / total * 100,
    overlap: row.sources.length + Number(row.direct > 0) >= 2
  })).sort((a, b) => b.amount - a.amount);
  return { funds: [...funds.values()], total, unpriced, unknown, rows };
}

export function mountEtfExposure(container, { getPositions, getJson, getManual, setManual }) {
  let local = {}, busy = false;
  const lookup = {}, errors = {};
  const manual = () => getManual?.() || local;
  const save = (value) => { if (setManual) setManual(value); else local = value; };
  const el = (selector) => container.querySelector(selector);
  container.innerHTML = `
    <div class="section-heading"><div><h3>ETF 持股穿透</h3>
      <p class="personal-muted">合併直接持有與透過 ETF 持有的台股，找出重複投資的公司。</p></div>
      <button type="button" class="secondary-button" data-load>查詢 ETF 權重</button></div>
    <p role="status" class="personal-muted" data-summary></p>
    <div data-funds></div>
    <details data-editor><summary>手動補上台股權重</summary>
      <form>
        <div class="personal-grid"><label>ETF 代號<select required data-select></select></label>
          <label>權重資料日<input type="date" required max="${today()}" data-date></label></div>
        <label>貼上投信公布的個股代號、名稱（選填）及百分比
          <textarea required rows="4" maxlength="100000" placeholder="2330,台積電,50.5%&#10;2317,鴻海,3.2%" data-weights></textarea></label>
        <p class="personal-muted">每行一檔，可用逗號、空格或 Tab 分隔。填 5 代表 5%。手動表會優先套用，${setManual ? '保存在目前帳本。' : '只保留在本次頁面。'}</p>
        <button type="submit" class="primary-button">套用權重</button>
        <button type="button" class="secondary-button" data-clear>改用查詢資料</button>
        <p role="status" data-notice></p>
      </form>
    </details>
    <label data-filter><input type="checkbox"> 只看重疊持股</label>
    <div data-table class="personal-scroll"></div>
    <p class="personal-muted" data-note>按有市值的台股部位估算，基金市值只計一次。未揭露部分、海外成分、現金與衍生品不分攤。權重可能來自不同日期，請核對投信公告。查詢只傳送 ETF 代號。</p>`;

  const select = el('[data-select]'), date = el('[data-date]'), input = el('[data-weights]'), notice = el('[data-notice]');
  const load = el('[data-load]'), filter = el('[data-filter] input');
  function edit() {
    const current = manual()[select.value];
    date.value = current?.date || '';
    input.value = Array.isArray(current?.components) ? current.components.map((row) => [row.code, row.name, row.weight].filter(Boolean).join(',')).join('\n') : '';
    el('[data-clear]').disabled = !current;
    notice.textContent = '';
  }
  function render() {
    const view = exposureBreakdown(getPositions(), { ...lookup, ...manual() });
    const { total, unknown, unpriced, funds, rows } = view;
    const overlaps = rows.filter((row) => row.overlap);
    const priced = funds.filter((fund) => fund.sheet);
    const skipped = unpriced ? `另有 ${unpriced} 筆缺少市值，未列入分母。` : '';
    for (const selector of ['[data-load]', '[data-editor]', '[data-note]']) el(selector).hidden = !funds.length;
    el('[data-filter]').hidden = !priced.length;
    load.disabled = busy;
    load.textContent = busy ? '查詢中…' : Object.keys(lookup).length ? '更新 ETF 權重' : '查詢 ETF 權重';
    el('[data-summary]').textContent = !funds.length ? '尚無可估值的台灣 ETF。' + skipped
      : `已解析 ${priced.length} / ${funds.length} 檔 ETF。` + (priced.length ? `已知重疊 ${overlaps.length} 檔個股。可辨識台股占比 ${percent((total - unknown) / total * 100)}，尚未拆分 NT$ ${amount(unknown)}。` : '') + skipped;
    const codes = funds.map(({ code }) => code);
    if (codes.join(',') !== [...select.options].map((o) => o.value).join(',')) {
      const prior = select.value;
      select.replaceChildren(...codes.map((code) => new Option(code, code)));
      if (codes.includes(prior)) select.value = prior;
      if (select.value !== prior) edit();
    }
    el('[data-funds]').innerHTML = funds.map(({ code, value, coverage, sheet }) => {
      const source = sheet?.source === 'fugle'
        ? '<a href="https://developer.fugle.tw/docs/data/http-api/ownership/etf-holdings/" target="_blank" rel="noopener noreferrer">Fugle</a>'
        : sheet?.source === 'community' ? '<a href="https://github.com/dj8111/taiwan-etf-holdings" target="_blank" rel="noopener noreferrer">公開彙整（非官方）</a>' : '手動補表';
      const stale = Date.parse(today()) - Date.parse(sheet?.date) > 7 * 86400000 ? ' · 已超過 7 天' : '';
      const info = sheet ? `${source} · ${escape(sheet.date)}${stale} · 台股權重 ${percent(coverage)}` : errors[code] ? '查無可用權重，請補表或重試' : '待查詢';
      return `<p><strong>${code}</strong> · NT$ ${amount(value)} · ${info}</p>`;
    }).join('');
    const visible = filter.checked ? overlaps : rows;
    el('[data-table]').innerHTML = !priced.length ? '' : !visible.length ? '<p>已取得的成分中沒有重疊持股。</p>'
      : `<table class="personal-table"><thead><tr><th>個股</th><th>合計占比</th><th>直接持有（元）</th><th>ETF 持有（元）</th><th>來源與基金內權重</th></tr></thead>
        <tbody>${visible.map((row) => `<tr><td>${escape(row.code)} ${escape(row.name)}${row.overlap ? ' · 重疊' : ''}</td>
          <td><strong>${percent(row.ratio)}</strong></td><td>${amount(row.direct)}</td><td>${amount(row.indirect)}</td>
          <td>${row.sources.map((s) => `${s.fund}（${percent(s.weight)}）`).join('<br>') || '—'}</td></tr>`).join('')}</tbody></table>`;
  }
  select.addEventListener('change', edit);
  filter.addEventListener('change', render);
  el('form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (!select.value) return;
    try {
      const sheet = manualWeights(input.value, date.value);
      save({ ...manual(), [select.value]: sheet });
      render(); edit();
      notice.textContent = `已套用 ${select.value} 的 ${sheet.components.length} 筆台股權重。`;
    } catch (error) { notice.textContent = error.message; }
  });
  el('[data-clear]').addEventListener('click', () => {
    if (!confirm('移除此 ETF 的手動權重表並改用查詢資料？')) return;
    const next = { ...manual() };
    delete next[select.value];
    save(next); render(); edit();
    notice.textContent = '已移除手動權重表。可按「查詢 ETF 權重」重新取得資料。';
  });
  load.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    render();
    try {
      const { funds } = exposureBreakdown(getPositions(), {});
      for (const { code } of funds) {
        try {
          const sheet = await getJson('/api/market/etf?symbol=' + code);
          if (sheet.symbol !== code) throw new Error('代號不符');
          validateWeights(sheet.components);
          lookup[code] = sheet;
          delete errors[code];
        } catch { errors[code] = true; delete lookup[code]; }
        render();
      }
    } finally { busy = false; render(); }
  });
  render();
  return { render };
}
