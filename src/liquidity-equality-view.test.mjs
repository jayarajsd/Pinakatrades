import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLiquidityEqualityRows } from './liquidity-equality-view.ts';

const asOf = Date.parse('2026-12-18T10:15:00+05:30');
const context = { source: 'FYERS', asOf, now: asOf, stale: false };
const zone = { id: 'high', price: 25000, zoneLow: 24990, zoneHigh: 25000, pivotCount: 3,
  formedAt: asOf - 3_600_000, updatedAt: asOf - 900_000 };
const frame = { timeframe: '15M', available: true, reason: 'Closed source history verified.', confirmedBarCount: 250,
  lastConfirmedAt: asOf, expectedClosedThrough: asOf, equalHighs: [zone], equalLows: [], retiredHighCount: 4, retiredLowCount: 2 };

test('missing rows always show all twelve timeframes as unknown, never absent', () => {
  const rows = buildLiquidityEqualityRows([], context);
  assert.deepEqual(rows.map(row => row.timeframe), ['MN', 'W', 'D', '4H', '3H', '2H', '1H', '30M', '15M', '5M', '3M', '1M']);
  assert.deepEqual(rows.slice(0, 3).map(row => row.label), ['Monthly', 'Weekly', 'Daily']);
  for (const row of rows) {
    assert.equal(row.state, 'unverified');
    assert.equal(row.highLabel, 'Unknown / not verified');
    assert.equal(row.lowLabel, 'Unknown / not verified');
    assert.match(row.reason, /not supplied/i);
  }
});

test('verified closed history shows both sides, resting zones and separate retired counts without needing a live quote', () => {
  const input = [frame, { ...frame, timeframe: 'D', expectedClosedThrough: 0, equalHighs: [], equalLows: [{ ...zone, id: 'low' }] }];
  const original = structuredClone(input);
  const rows = buildLiquidityEqualityRows(input, context);
  const daily = rows.find(row => row.timeframe === 'D');
  const fifteen = rows.find(row => row.timeframe === '15M');
  assert.equal(fifteen.state, 'verified');
  assert.equal(fifteen.highLabel, '1 resting zone');
  assert.equal(fifteen.lowLabel, 'None detected in supplied history');
  assert.deepEqual(fifteen.equalHighs, [zone]);
  assert.equal(fifteen.retiredHighCount, 4);
  assert.equal(fifteen.retiredLowCount, 2);
  assert.equal(fifteen.confirmedBarCount, 250);
  assert.equal(fifteen.lastConfirmedAt, asOf);
  assert.equal(daily.highLabel, 'None detected in supplied history');
  assert.equal(daily.lowLabel, '1 resting zone');
  assert.deepEqual(input, original);
});

test('stale and unavailable frames retain observed context but cannot certify either side absent', () => {
  for (const [row, options, message] of [
    [frame, { ...context, stale: true }, /stale/i],
    [{ ...frame, available: false, reason: 'One-minute source unavailable.' }, context, /One-minute source unavailable/],
    [{ ...frame, lastConfirmedAt: null }, context, /confirmed/i],
    [{ ...frame, lastConfirmedAt: asOf - 900_000 }, context, /close/i],
  ]) {
    const result = buildLiquidityEqualityRows([row], options).find(item => item.timeframe === '15M');
    assert.equal(result.state, 'unverified');
    assert.equal(result.lowLabel, 'Unknown / not verified');
    assert.equal(result.equalHighs.length, row.lastConfirmedAt == null ? 0 : 1);
    assert.match(result.highLabel, row.lastConfirmedAt == null ? /Unknown/ : /observed.*unverified/);
    assert.match(result.reason, message);
  }
});

test('a newly due FYERS close becomes unverified at its exact boundary, before the next poll', () => {
  for (const [timeframe, snapshot, nextClose] of [
    ['1M', '2026-12-18T10:15:00+05:30', '2026-12-18T10:16:00+05:30'],
    ['3M', '2026-12-18T10:15:00+05:30', '2026-12-18T10:18:00+05:30'],
    ['5M', '2026-12-18T10:15:00+05:30', '2026-12-18T10:20:00+05:30'],
    ['15M', '2026-12-18T10:15:00+05:30', '2026-12-18T10:30:00+05:30'],
    ['1H', '2026-12-18T10:15:00+05:30', '2026-12-18T11:15:00+05:30'],
    ['D', '2026-12-18T15:29:00+05:30', '2026-12-18T15:30:00+05:30'],
    ['W', '2026-12-18T15:29:00+05:30', '2026-12-18T15:30:00+05:30'],
    ['MN', '2026-12-31T15:29:00+05:30', '2026-12-31T15:30:00+05:30'],
  ]) {
    const observedAt = Date.parse(snapshot);
    const boundary = Date.parse(nextClose);
    const row = { ...frame, timeframe, lastConfirmedAt: observedAt, expectedClosedThrough: 0 };
    const before = buildLiquidityEqualityRows([row], { ...context, asOf: observedAt, now: boundary - 1 }).find(item => item.timeframe === timeframe);
    const after = buildLiquidityEqualityRows([row], { ...context, asOf: observedAt, now: boundary }).find(item => item.timeframe === timeframe);
    assert.equal(before.state, 'verified', `${timeframe} before boundary`);
    assert.equal(after.state, 'unverified', `${timeframe} at boundary`);
    assert.match(after.reason, /new.*close/i);
    assert.equal(after.lowLabel, 'Unknown / not verified');
  }
});

test('offline replay uses its asOf, never the wall clock, and cannot invent unavailable small frames', () => {
  for (const source of ['SIMULATED', 'MANUAL']) {
    const options = { ...context, source, now: asOf + 7 * 86_400_000 };
    const rows = buildLiquidityEqualityRows([frame], options);
    assert.equal(rows.find(row => row.timeframe === '15M').state, 'verified');
    for (const timeframe of ['5M', '3M', '1M']) {
      const row = rows.find(row => row.timeframe === timeframe);
      assert.equal(row.state, 'unverified');
      assert.equal(row.highLabel, 'Unknown / not verified');
    }
  }
});

test('future or malformed zones are excluded without turning their omission into an absence claim', () => {
  const invalid = [
    { ...zone, formedAt: asOf + 1, updatedAt: asOf + 1 },
    { ...zone, updatedAt: asOf + 1 },
    { ...zone, formedAt: zone.updatedAt + 1 },
    { ...zone, price: NaN }, { ...zone, price: Infinity }, { ...zone, zoneLow: -1 },
    { ...zone, zoneLow: 25001 }, { ...zone, price: 25001 },
    { ...zone, pivotCount: 1 }, { ...zone, pivotCount: 2.5 }, { ...zone, id: '' }, null,
  ];
  for (const item of invalid) {
    const row = buildLiquidityEqualityRows([{ ...frame, equalHighs: [zone, item] }], context).find(row => row.timeframe === '15M');
    assert.equal(row.state, 'unverified');
    assert.deepEqual(row.equalHighs, [zone]);
    assert.equal(row.lowLabel, 'Unknown / not verified');
    assert.match(row.reason, /zone.*unconfirmed|zone.*malformed/i);
  }
  const pending = buildLiquidityEqualityRows([{ ...frame, lastConfirmedAt: asOf - 900_000,
    equalHighs: [{ ...zone, updatedAt: asOf }] }], context).find(row => row.timeframe === '15M');
  assert.deepEqual(pending.equalHighs, [], 'a snapshot timestamp alone does not confirm a zone beyond the last close');
  assert.equal(pending.highLabel, 'Unknown / not verified');
});

test('malformed metadata, future snapshots, missing arrays and duplicate frames fail closed', () => {
  const badRows = [
    { ...frame, confirmedBarCount: 0 }, { ...frame, confirmedBarCount: NaN },
    { ...frame, lastConfirmedAt: Infinity }, { ...frame, lastConfirmedAt: asOf + 1 },
    { ...frame, expectedClosedThrough: NaN }, { ...frame, expectedClosedThrough: asOf + 1 },
    { ...frame, equalHighs: null }, { ...frame, equalLows: undefined },
    { ...frame, retiredHighCount: -1 }, { ...frame, retiredLowCount: 0.5 },
  ];
  for (const row of badRows) {
    const result = buildLiquidityEqualityRows([row], context).find(row => row.timeframe === '15M');
    assert.equal(result.state, 'unverified');
    assert.equal(result.lowLabel, 'Unknown / not verified');
  }
  for (const options of [{ ...context, asOf: null }, { ...context, asOf: NaN }, { ...context, now: NaN },
    { ...context, now: asOf - 1 }]) {
    assert.equal(buildLiquidityEqualityRows([frame], options).find(row => row.timeframe === '15M').state, 'unverified');
  }
  assert.equal(buildLiquidityEqualityRows([frame, frame], context).find(row => row.timeframe === '15M').state, 'unverified');
  assert.equal(buildLiquidityEqualityRows([null], context).length, 12);
  assert.equal(buildLiquidityEqualityRows(null, context).length, 12);
});
