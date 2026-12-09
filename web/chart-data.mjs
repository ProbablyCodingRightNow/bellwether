export function validPrice(value) {
  return Number.isFinite(value) && value > 0;
}

export function seriesByTime(bars) {
  const byTime = new Map();
  for (const bar of bars) {
    if (Number.isFinite(bar.time) && validPrice(bar.close)) byTime.set(bar.time, bar);
  }
  return byTime;
}

export const intradayInterval = { '5m': 300_000, '15m': 900_000 };

export function aggregateStart(time, interval) {
  return Math.floor(time / intradayInterval[interval]) * intradayInterval[interval];
}

export function mergeChartTail(history, tail, completeBefore) {
  const merged = seriesByTime(history);
  for (const bar of seriesByTime(tail).values()) {
    merged.set(bar.time, bar.time < completeBefore ? { ...bar, complete: true } : bar);
  }
  return [...merged.values()];
}

export function mergeIntradayBars(history, seconds, interval, now, completeBefore, secondsFrom = -Infinity) {
  const merged = seriesByTime(history);
  const latest = aggregateStart(now, interval);
  const building = new Map();
  // Corrections replace the previous report for that second, including its volume.
  for (const bar of [...seriesByTime(seconds).values()].sort((a, b) => a.time - b.time)) {
    const time = aggregateStart(bar.time, interval);
    const published = merged.get(time);
    if (time > latest || (published && (published.complete || time < completeBefore || time < secondsFrom))) continue;
    const candle = building.get(time);
    if (!candle) {
      building.set(time, { ...bar, time, forming: time === latest });
      continue;
    }
    candle.high = Math.max(candle.high, bar.high);
    candle.low = Math.min(candle.low, bar.low);
    candle.close = bar.close;
    if (candle.volume != null && bar.volume != null) candle.volume += bar.volume;
    else candle.volume = null;
  }
  for (const [time, bar] of building) merged.set(time, bar);
  return [...merged.values()].sort((a, b) => a.time - b.time);
}

export function priceReturns(series) {
  const maps = series.map(seriesByTime);
  const times = [...new Set(maps.flatMap(map => [...map.keys()]))].sort((a, b) => a - b);
  const baseTime = times.find(time => maps.every(map => map.has(time)));
  if (baseTime == null) return { baseTime: null, times: [], values: [] };

  const alignedTimes = times.filter(time => time >= baseTime);
  const values = maps.map(map => {
    const base = map.get(baseTime).close;
    return alignedTimes.map(time => {
      const close = map.get(time)?.close;
      return close == null ? null : (close - base) / base;
    });
  });
  return { baseTime, times: alignedTimes, values };
}

export function indicators(closes, averagePeriod = 20, rsiPeriod = 14) {
  const sma = Array(closes.length).fill(null);
  const ema = Array(closes.length).fill(null);
  const rsi = Array(closes.length).fill(null);
  const alpha = 2 / (averagePeriod + 1);
  let windowSum = 0;
  let count = 0;
  let gain = 0;
  let loss = 0;
  for (let index = 0; index < closes.length; index++) {
    const close = closes[index];
    if (!validPrice(close)) {
      windowSum = count = gain = loss = 0;
      continue;
    }
    count++;
    windowSum += close;
    if (count > averagePeriod) windowSum -= closes[index - averagePeriod];
    if (count >= averagePeriod) {
      sma[index] = windowSum / averagePeriod;
      ema[index] = count === averagePeriod ? sma[index] : ema[index - 1] + alpha * (close - ema[index - 1]);
    }
    if (count === 1) continue;
    const change = close - closes[index - 1];
    const up = Math.max(0, change);
    const down = Math.max(0, -change);
    if (count <= rsiPeriod + 1) {
      gain += up / rsiPeriod;
      loss += down / rsiPeriod;
    } else {
      gain += (up - gain) / rsiPeriod;
      loss += (down - loss) / rsiPeriod;
    }
    if (count > rsiPeriod) rsi[index] = gain + loss ? 100 * gain / (gain + loss) : 50;
  }
  return { sma, ema, rsi };
}

export function visibleRange(total, count, start) {
  const size = Math.min(total, count);
  const first = Math.max(0, Math.min(Math.round(start), total - size));
  return { start: first, end: first + size };
}
