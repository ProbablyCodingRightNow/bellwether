import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indicators, mergeChartTail, mergeIntradayBars, priceReturns, visibleRange } from '../web/chart-data.mjs';

const bars = rows => rows.map(([time, close]) => ({ time, close }));

test('sparse tail responses preserve existing candles and only finalize returned bars', () => {
  const history = bars([[300_000, 4], [600_000, 5], [900_000, 6]]);
  assert.deepEqual(mergeChartTail(history, [], 900_000), history);
  const tail = bars([[300_000, 4.2], [1_200_000, 6.2]]);
  const merged = mergeChartTail(history, tail, 900_000);
  assert.deepEqual(merged, [{ ...tail[0], complete: true }, history[1], history[2], tail[1]]);
  const updates = [300_000, 600_000].map(time => ({ time, open: 7, high: 7, low: 7, close: 7, volume: 1 }));
  assert.deepEqual(mergeIntradayBars(merged, updates, '5m', 1_203_000, 0).map(bar => bar.close), [4.2, 7, 6, 6.2]);
});

test('second bars build a forming candle, roll at both interval boundaries, and preserve published history', () => {
  const base = 900_000;
  const second = (offset, open, high, low, close, volume) => ({ time: base + offset, open, high, low, close, volume });
  const first = second(1_000, 10, 12, 10, 11, 20);
  const later = second(3_000, 11, 16, 9, 14, 75);
  const next = second(300_000, 15, 15, 15, 15, 30);
  const history = [second(0, 8, 11, 7, 11, 500)];
  assert.deepEqual(mergeIntradayBars(history, [later, first], '5m', base + 4000, base), [
    { time: base, open: 10, high: 16, low: 9, close: 14, volume: 95, forming: true },
  ]);
  assert.deepEqual(mergeIntradayBars(history, [later], '5m', base + 4000, base, later.time), history);
  const revised = { ...later, close: 13, volume: 50 };
  assert.equal(mergeIntradayBars([], [first, later, revised], '5m', base + 4000, base)[0].volume, 70);
  assert.deepEqual(mergeIntradayBars(history, [first, later, next], '5m', base + 301_000, base).map(bar => [bar.time, bar.close, bar.forming]), [
    [base, 14, false], [base + 300_000, 15, true],
  ]);
  assert.deepEqual(mergeIntradayBars(history, [first, later, next], '5m', base + 380_000, base + 300_000)[0], history[0]);
  const nextQuarter = second(900_000, 17, 17, 17, 17, 2);
  const quarterBars = mergeIntradayBars([], [first, later, next, nextQuarter], '15m', base + 901_000, base + 900_000);
  assert.deepEqual(quarterBars.map(bar => [bar.time, bar.open, bar.close, bar.volume, bar.forming]), [
    [base, 10, 15, 125, false], [base + 900_000, 17, 17, 2, true],
  ]);
});

test('price return starts at the first timestamp with a valid close for all series', () => {
  const result = priceReturns([
    bars([[100, 12], [200, 0], [300, 100], [400, 111], [500, 120]]),
    bars([[200, 10], [300, 50], [500, 55]]),
  ]);
  assert.equal(result.baseTime, 300);
  assert.deepEqual(result.times, [300, 400, 500]);
  assert.deepEqual(result.values, [[0, 0.11, 0.2], [0, null, 0.1]]);
});

test('price return requires a common usable baseline', () => {
  assert.deepEqual(priceReturns([bars([[100, 3]]), bars([[200, 4]])]), {
    baseTime: null, times: [], values: [],
  });
});

test('SMA and EMA use an initial simple average and EMA then applies smoothing', () => {
  const { sma, ema } = indicators([2, 4, 9, 3, null, 8, 8, 8], 3);
  assert.deepEqual(sma, [null, null, 5, 16 / 3, null, null, null, 8]);
  assert.deepEqual(ema, [null, null, 5, 4, null, null, null, 8]);
});

test('Wilder RSI seeds from mean gains and losses and handles flat prices', () => {
  const { rsi } = indicators([10, 12, 15, 13, 14], 3, 2);
  assert.deepEqual(rsi, [null, null, 100, 55.55555555555556, 69.23076923076923]);
  assert.deepEqual(indicators([10, 10, 10, 10], 3, 2).rsi, [null, null, 50, 50]);
});

test('chart navigation clamps the viewport without moving the requested size', () => {
  assert.deepEqual(visibleRange(100, 20, -4), { start: 0, end: 20 });
  assert.deepEqual(visibleRange(100, 20, 94), { start: 80, end: 100 });
  assert.deepEqual(visibleRange(3, 20, 94), { start: 0, end: 3 });
  assert.deepEqual(visibleRange(0, 20, 94), { start: 0, end: 0 });
});
