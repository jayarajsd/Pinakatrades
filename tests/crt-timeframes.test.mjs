import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeMarkets } from '../shared/crt-engine.mjs';

const at = (date, clock = '15:30') => Date.parse(`${date}T${clock}:00+05:30`);
const bar = (date, values, clock = '00:00') => ({ time: at(date, clock) / 1000, open: values[0], high: values[1], low: values[2], close: values[3] });
const session = (date, values) => Array.from({ length: 25 }, (_, index) => ({ ...bar(date, values, '09:15'), time: at(date, '09:15') / 1000 + index * 900 }));
const frame = (input, asOf, timeframe) => analyzeMarkets({ TEST: input }, asOf).markets.TEST.timeframes.find(item => item.timeframe === timeframe);
const invert = values => [300 - values[0], 300 - values[2], 300 - values[1], 300 - values[3]];

for (const timeframe of ['D', '4H', '3H', '2H', '1H', '30M', '15M']) {
  for (const direction of ['bullish', 'bearish']) {
    test(`${timeframe} ${direction}: formation, carryover, boundary close, own-TF invalidation and target touch`, () => {
      const values = list => direction === 'bullish' ? list : invert(list);
      const base = [...session('2026-12-14', values([100, 110, 90, 100])), ...session('2026-12-15', values([100, 108, 85, 95]))];
      const minutes = { D: 375, '4H': 240, '3H': 180, '2H': 120, '1H': 60, '30M': 30, '15M': 15 }[timeframe];
      const firstClose = at('2026-12-15', '09:15') + minutes * 60000;
      assert.equal(frame({ intraday: base }, firstClose - 60000, timeframe).activeRanges.some(range => range.direction === direction), false, 'must not confirm from an unfinished aggregate');
      assert.ok(frame({ intraday: base }, firstClose, timeframe).activeRanges.some(range => range.direction === direction), 'confirms at its exact own bar close');
      const original = frame({ intraday: base }, at('2026-12-15'), timeframe).activeRanges.find(range => range.direction === direction);
      assert.ok(original, 'full eligible formation bar must confirm the range');
      assert.equal(original.target, direction === 'bullish' ? 110 : 190);
      assert.equal(original.boundary, direction === 'bullish' ? 90 : 210);
      const retraced = [...base, ...session('2026-12-16', values([95, 109, 80, 90]))];
      assert.ok(frame({ intraday: retraced }, at('2026-12-16'), timeframe).activeRanges.some(range => range.id === original.id), 'a wick and exact boundary close do not invalidate');
      const invalidated = frame({ intraday: [...retraced, ...session('2026-12-17', values([90, 109, 79, 89]))] }, at('2026-12-17'), timeframe).retiredRanges.find(range => range.id === original.id);
      assert.equal(invalidated.status, 'invalidated');
      assert.equal(invalidated.retirementReason, 'own-timeframe-close-through-boundary');
      const completed = frame({ intraday: [...base, ...session('2026-12-16', values([95, 110, 90, 100]))] }, at('2026-12-16'), timeframe).retiredRanges.find(range => range.id === original.id);
      assert.equal(completed.status, 'completed');
      assert.equal(completed.retirementReason, 'target-touched');
      assert.equal(completed.retirementObservedAt, at('2026-12-16', '09:30'), 'a target touch needs no higher-timeframe close');
    });
  }
}

function month(year, number, values) {
  const result = [];
  for (let day = 1; day <= 31; day++) {
    const date = new Date(Date.UTC(year, number - 1, day));
    if (date.getUTCMonth() !== number - 1) break;
    if ([0, 6].includes(date.getUTCDay())) continue;
    result.push(bar(date.toISOString().slice(0, 10), values));
  }
  return result;
}

for (const direction of ['bullish', 'bearish']) {
  test(`MN ${direction}: confirms at last regular session close, then persists and retires correctly`, () => {
    const values = list => direction === 'bullish' ? list : invert(list);
    const base = [...month(2026, 9, values([100, 110, 90, 100])), ...month(2026, 10, values([100, 108, 85, 95]))];
    assert.equal(frame({ daily: base }, at('2026-10-30', '15:29'), 'MN').activeRanges.length, 0);
    const latest = frame({ daily: base }, at('2026-10-30'), 'MN');
    const original = latest.activeRanges.find(range => range.direction === direction);
    assert.ok(original, 'completed October must not wait for November midnight');
    assert.equal(original.confirmedAt, at('2026-10-30'));
    const carried = frame({ daily: base }, at('2026-11-02', '09:00'), 'MN');
    assert.ok(carried.activeRanges.some(range => range.id === original.id));
    const completed = frame({ daily: [...base, bar('2026-11-02', values([95, 110, 90, 100]))] }, at('2026-11-02'), 'MN');
    assert.equal(completed.retiredRanges.find(range => range.id === original.id).status, 'completed');
    const boundaryClose = frame({ daily: [...base, ...month(2026, 11, values([95, 109, 80, 90]))] }, at('2026-11-30'), 'MN');
    assert.ok(boundaryClose.activeRanges.some(range => range.id === original.id));
    const crossing = [...base, ...month(2026, 11, values([95, 109, 80, 89]))];
    assert.ok(frame({ daily: crossing }, at('2026-11-27'), 'MN').activeRanges.some(range => range.id === original.id), 'daily closes cannot invalidate an unfinished monthly candle');
    const invalidated = frame({ daily: crossing }, at('2026-11-30'), 'MN');
    assert.equal(invalidated.retiredRanges.find(range => range.id === original.id).status, 'invalidated');
  });
}

test('monthly and weekly candles cannot be confirmed before an observed later special-session close', () => {
  const daily = [...month(2026, 10, [100, 110, 90, 100]), bar('2026-10-31', [100, 115, 85, 105])];
  const result = frame({ daily }, at('2026-10-31'), 'MN');
  assert.equal(result.confirmedBars.at(-1).endTime, at('2026-10-31'));
  assert.equal(frame({ daily }, at('2026-10-31'), 'W').confirmedBars.at(-1).endTime, at('2026-10-31'));
});

for (const direction of ['bullish', 'bearish']) {
  test(`W ${direction}: boundary closes preserve ranges, own weekly close invalidates, touches complete`, () => {
    const values = list => direction === 'bullish' ? list : invert(list);
    const week = (monday, prices) => Array.from({ length: 5 }, (_, offset) => {
      const date = new Date(Date.parse(`${monday}T00:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
      return bar(date, prices);
    });
    const base = [...week('2026-11-23', values([100, 110, 90, 100])), ...week('2026-11-30', values([100, 108, 85, 95]))];
    const original = frame({ daily: base }, at('2026-12-04'), 'W').activeRanges.find(range => range.direction === direction);
    assert.ok(original);
    const retraced = [...base, ...week('2026-12-07', values([95, 109, 80, 90]))];
    assert.ok(frame({ daily: retraced }, at('2026-12-11'), 'W').activeRanges.some(range => range.id === original.id));
    const invalidating = [...retraced, ...week('2026-12-14', values([90, 109, 79, 89]))];
    assert.ok(frame({ daily: invalidating }, at('2026-12-17'), 'W').activeRanges.some(range => range.id === original.id), 'Thursday daily closes do not invalidate a weekly CRT');
    assert.equal(frame({ daily: invalidating }, at('2026-12-18'), 'W').retiredRanges.find(range => range.id === original.id).status, 'invalidated');
    const completed = frame({ daily: [...base, bar('2026-12-07', values([95, 110, 90, 100]))] }, at('2026-12-07'), 'W');
    assert.equal(completed.retiredRanges.find(range => range.id === original.id).status, 'completed');
  });
}
