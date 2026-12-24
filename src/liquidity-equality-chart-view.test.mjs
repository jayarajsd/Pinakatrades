import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatLiquidityEqualityTime, liquidityEqualityChartModel, normalizeEqualityChartCandles } from './liquidity-equality-chart.ts';

const minute = 60_000;
const start = Date.parse('2026-12-18T09:15:00+05:30');
const asOf = start + 60 * minute;
const context = { source: 'FYERS', asOf, now: asOf, stale: false };
const bar = (time = start, duration = 15 * minute) => ({ time, endTime: time + duration, open: 100, high: 110, low: 90, close: 105, complete: true });
const zone = { id: 'high', price: 110, zoneLow: 109, zoneHigh: 110, pivotCount: 2, formedAt: start + 45 * minute, updatedAt: asOf,
  pivotTimes: [start, start + 30 * minute] };
const row = { timeframe: '15M', available: true, reason: 'Verified history.', confirmedBarCount: 4,
  lastConfirmedAt: asOf, expectedClosedThrough: asOf, equalHighs: [zone], equalLows: [{ ...zone, id: 'low', price: 90, zoneLow: 90, zoneHigh: 91 }],
  retiredHighCount: 0, retiredLowCount: 0, chartCandles: [bar(), bar(start + 15 * minute), bar(start + 30 * minute), bar(start + 45 * minute)] };

test('own-frame closed candles are valid, sorted, deduplicated, causal, and immutable', () => {
  const input = [bar(start + 15 * minute), bar(), { ...bar(), time: start + 1 }, bar(start + 45 * minute),
    { ...bar(), complete: false }, { ...bar(), complete: undefined }, { ...bar(), time: start / 1000 },
    { ...bar(), endTime: start }, { ...bar(), open: NaN }, { ...bar(), high: 99 }, { ...bar(), low: -1 },
    { ...bar(), low: 106 }, bar(asOf), null];
  const original = structuredClone(input);
  assert.deepEqual(normalizeEqualityChartCandles(input, asOf).map(candle => candle.time), [start, start + 15 * minute, start + 45 * minute]);
  assert.deepEqual(input, original);
  assert.deepEqual(normalizeEqualityChartCandles(undefined, asOf), []);
  assert.deepEqual(normalizeEqualityChartCandles(input, NaN), []);
});

test('both sides default on, exact representative levels retained, optional filter independent of certification', () => {
  const model = liquidityEqualityChartModel(row, context);
  assert.equal(model.evidenceOnly, false);
  assert.equal(model.verifiedZoneCount, 2);
  assert.deepEqual(model.zones.map(item => [item.kind, item.price, item.zoneLow, item.zoneHigh]), [['EQH', 110, 109, 110], ['EQL', 90, 90, 91]]);
  for (const side of ['EQH', 'EQL']) {
    const filtered = liquidityEqualityChartModel(row, context, side);
    assert.deepEqual(filtered.zones.map(item => item.kind), [side]);
    assert.equal(filtered.verifiedZoneCount, 1);
  }
});

test('markers use distinct original pivots, not confirmation closes, gaps, forming or future bars', () => {
  const candidate = { ...zone, pivotTimes: [start, start, start + 30 * minute, start + 32 * minute, asOf, asOf + minute, NaN] };
  const input = { ...row, equalHighs: [candidate, { ...candidate, id: 'overlap' }], equalLows: [],
    chartCandles: [...row.chartCandles, { ...bar(asOf), complete: false }] };
  const model = liquidityEqualityChartModel(input, context);
  assert.deepEqual(model.markers.map(marker => marker.time), [start, start + 30 * minute]);
  assert.deepEqual(model.markers.map(marker => marker.price), [110, 110]);
  assert.equal(model.markers.some(marker => marker.time === zone.formedAt), false);
  assert.equal(liquidityEqualityChartModel({ ...row, equalHighs: [{ ...zone, pivotTimes: undefined }], equalLows: [] }, context).markers.length, 0);
  const tooEarly = { ...zone, updatedAt: start + 31 * minute, formedAt: start + 31 * minute };
  assert.deepEqual(liquidityEqualityChartModel({ ...row, equalHighs: [tooEarly], equalLows: [] }, context).markers.map(marker => marker.time), [start]);
});

test('stale, unavailable, new source close, malformed zones and future snapshot fail closed', () => {
  for (const [input, options] of [[row, { ...context, stale: true }], [{ ...row, available: false }, context],
    [row, { ...context, now: asOf + 15 * minute }], [row, { ...context, asOf: asOf + 1 }],
    [{ ...row, equalHighs: [zone, { ...zone, id: 'future', updatedAt: asOf + 1 }] }, context]]) {
    const model = liquidityEqualityChartModel(input, options);
    assert.equal(model.evidenceOnly, true);
    assert.equal(model.verifiedZoneCount, 0);
    assert.ok(model.zones.length > 0, 'safe observed context remains inspectable');
    assert.ok(model.markers.every(marker => marker.label.includes('observed-unverified')));
  }
  const pending = liquidityEqualityChartModel({ ...row, lastConfirmedAt: asOf - 15 * minute }, context);
  assert.equal(pending.candles.at(-1).endTime, asOf - 15 * minute);
  assert.equal(pending.zones.length, 0, 'unconfirmed zones cannot be inferred from snapshot time');
});

test('replay source uses asOf rather than current wall time and all twelve frames use their own candles', () => {
  for (const timeframe of ['MN', 'W', 'D', '4H', '3H', '2H', '1H', '30M', '15M', '5M', '3M', '1M']) {
    for (const source of ['MANUAL', 'SIMULATED']) {
      const model = liquidityEqualityChartModel({ ...row, timeframe }, { ...context, source, now: asOf + 365 * 86_400_000 });
      assert.equal(model.evidenceOnly, false, `${source} ${timeframe}`);
      assert.deepEqual(model.candles.map(candle => candle.time), row.chartCandles.map(candle => candle.time));
    }
  }
});

test('missing or empty chart context never invents candles, zones, or absence certainty', () => {
  const missing = liquidityEqualityChartModel(undefined, context);
  assert.equal(missing.evidenceOnly, true);
  assert.equal(missing.verifiedZoneCount, 0);
  assert.deepEqual(missing.candles, []);
  assert.deepEqual(missing.zones, []);
  const empty = liquidityEqualityChartModel({ ...row, chartCandles: [], equalHighs: [], equalLows: [] }, context);
  assert.equal(empty.evidenceOnly, false);
  assert.deepEqual(empty.candles, []);
  assert.equal(empty.verifiedZoneCount, 0);
  const duplicate = liquidityEqualityChartModel({ ...row, equalHighs: [zone, zone] }, context);
  assert.equal(duplicate.evidenceOnly, true);
  assert.equal(duplicate.zones.length, 2);
  assert.equal(duplicate.verifiedZoneCount, 0);
});

test('IST formatting distinguishes dates, month and year, and unavailable times', () => {
  assert.equal(formatLiquidityEqualityTime(start), '18 Dec 2026 09:15 IST');
  assert.equal(formatLiquidityEqualityTime(Date.parse('2026-12-31T18:30:00Z'), 'MN', false), 'Jan 2027');
  assert.match(formatLiquidityEqualityTime(start, 'W', false), /18 Dec 2026/);
  assert.equal(formatLiquidityEqualityTime(null), 'Unavailable');
  assert.equal(formatLiquidityEqualityTime(Infinity), 'Unavailable');
});
