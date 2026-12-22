// Rank only daily closes from a common session for each symbol.
const average = values => values.reduce((sum, value) => sum + value, 0) / values.length;

export function compareCandidates(a,b) {
  return b.score-a.score || b.priority-a.priority || a.zoneDistance-b.zoneDistance ||
    b.horizonReturn-a.horizonReturn || b.turnover-a.turnover || String(a.code).localeCompare(String(b.code));
}

export function screenData(quote, rows, horizon) {
  if (!Array.isArray(rows) || !rows.length) return {reason:'short'};
  // Ignore a newer, possibly unfinished, candle when the exchange still shows yesterday.
  const candles = rows.filter(row=>row.date<=quote.date);
  if (candles.at(-1)?.date!==quote.date || Math.abs(candles.at(-1).close - quote.price) > 0.005)
    return {reason:'mismatch'};
  if (candles.length<Math.max(22,horizon+1)) return {reason:'short'};
  if (candles.some((row,i)=>!(row.close>0) || !Number.isFinite(row.close) ||
      (i && row.date<=candles[i-1].date)) || candles.slice(-21).some(row=>
      !(row.low>0 && row.low<=row.close && row.high>=row.close && Number.isFinite(Number(row.high)))))
    return {reason:'invalid'};
  return {item:analyzeScreenCandles(quote,candles,horizon)};
}

// Share in-flight requests across different price ceilings and lookback periods.
export function historyReader(load, clock=Date.now) {
  const cache=new Map();
  return async quote=>{
    const key=quote.code+'/'+quote.date+'/'+quote.price, hit=cache.get(key);
    if(hit && hit.until>clock())return hit.promise;
    const value={until:Infinity,promise:load(String(quote.code),150)};
    cache.set(key,value);
    if(cache.size>2300)cache.delete(cache.keys().next().value);
    try {
      const data=await value.promise;
      const current=data.candles?.findLast(row=>row.date===quote.date);
      value.until=clock()+(current && Math.abs(current.close-quote.price)<=0.005 ? 600000 : 30000);
      return data;
    } catch(error) {
      if(cache.get(key)===value)cache.delete(key);
      throw error;
    }
  };
}

function analyzeScreenCandles(quote, candles, horizon) {
  const last = candles.at(-1), previous = candles.at(-2), baseline = candles.at(-horizon - 1), window = candles.slice(-horizon - 1, -1), recent20 = candles.slice(-21, -1);
  const support = Math.min(...window.map((row) => Number(row.low)).filter(Number.isFinite)), resistance = Math.max(...window.map((row) => Number(row.high)).filter(Number.isFinite));
  const trueRanges = candles.slice(-15).map((row, index, rows) => { const prev = candles[candles.length - rows.length + index - 1]; const h = Number(row.high), l = Number(row.low), pc = Number(prev?.close); return Number.isFinite(h) && Number.isFinite(l) ? Number.isFinite(pc) ? Math.max(h-l, Math.abs(h-pc), Math.abs(l-pc)) : h-l : null; }).filter(Number.isFinite);
  const atr = trueRanges.length ? average(trueRanges) : last.close * 0.04;
  const hasVolume = recent20.every(row=>row.volume!=null && row.volume!=='' && Number.isFinite(+row.volume) && row.volume>=0);
  const averageVolume = hasVolume ? average(recent20.map(row=>Number(row.volume))) : 0;
  const volumeRatio = averageVolume>0 && last.volume>0 ? last.volume/averageVolume : null;
  const volumeOK = volumeRatio>=1.2;
  const horizonReturn = Number(((last.close / baseline.close - 1) * 100).toFixed(9));
  const bullish = last.sma20 != null && last.sma60 != null && last.close > last.sma20 && last.sma20 > last.sma60;
  const improving = last.macdHistogram != null && previous?.macdHistogram != null && last.macdHistogram > previous.macdHistogram;
  const rsi = last.rsi14 ?? null;
  const scoreBreakdown = [
    { label: '區間漲幅大於 0%', points: horizonReturn > 0 ? 1 : 0, missing: !(baseline?.close > 0) },
    { label: '區間漲幅大於 2%', points: horizonReturn > 2 ? 1 : 0, missing: !(baseline?.close > 0) },
    { label: '收盤價高於 20 日均線，且 20 日均線高於 60 日均線', points: bullish ? 2 : 0, missing: last.sma20 == null || last.sma60 == null },
    { label: 'RSI 介於 40 至 65', points: rsi >= 40 && rsi <= 65 ? 1 : 0, missing: rsi == null },
    { label: 'MACD 柱狀值較前一日上升', points: improving ? 1 : 0, missing: last.macdHistogram == null || previous?.macdHistogram == null },
    { label: '成交量達近 20 日均量 1.2 倍', points: volumeOK ? 1 : 0, missing: !(averageVolume > 0) || !(last.volume > 0) },
    { label: 'RSI 達 75 以上', points: rsi >= 75 ? -2 : 0, missing: rsi == null }
  ];
  const score = scoreBreakdown.reduce((sum, row) => sum + row.points, 0);
  const breakout = last.close > resistance && bullish && rsi >= 50 && rsi <= 68 && improving && volumeOK;
  const entryLow = breakout ? resistance : support, entryHigh = breakout ? resistance + atr * 0.25 : support + atr * 0.5, stop = Math.max(0, (breakout ? resistance : support) - atr * 0.5);
  const entry = (entryLow + entryHigh) / 2, risk = Math.max(entry - stop, atr * 0.25), target1 = entry + risk, target2 = entry + risk * 2;
  const pullback = !breakout && bullish && last.close >= entryLow && last.close <= entryHigh && rsi >= 35 && rsi <= 60 && improving;
  const overextended = last.close > entryHigh;
  const belowZone = last.close < entryLow;
  const nearBuyZone = !belowZone && !overextended && Math.abs(last.close - entry) <= atr && bullish && rsi >= 38 && rsi <= 68 && improving;
  const priority = pullback ? 4 : breakout && !overextended ? 3 : nearBuyZone ? 2 : belowZone || overextended || rsi >= 75 ? 0 : 1;
  const priorityLabel = belowZone ? '跌破觀察區' : pullback ? '回測區內・條件改善' : breakout && !overextended ? '突破量價確認' : nearBuyZone ? '接近觀察區・趨勢偏多' : overextended ? '高於觀察區・避免追價' : '一般觀察';
  const status = belowZone ? '原支撐需重新確認'
    : pullback ? '收盤回到支撐區，MACD 柱狀值回升'
    : breakout ? (overextended ? '量價突破，但收盤超出原試算範圍' : '收盤突破前期高點，量能達標')
    : overextended ? '以收盤價進場的風險與下方試算不同'
    : '收盤在觀察區內，可逐項核對尚未符合的條件';
  const zoneDistance = Math.abs(last.close - entry) / Math.max(atr, 0.01);
  return { code: quote.code, name: quote.name, market: quote.market, price: quote.price, date: last.date, turnover: quote.turnover, horizonReturn, score, scoreBreakdown, volumeRatio, sma20:last.sma20, sma60:last.sma60, priority, priorityLabel, zoneDistance, rsi, entryLow, entryHigh, stop, target1, target2, support, resistance, status, volumeOK, smaTrend: bullish, improving, breakout, pullback };
}
