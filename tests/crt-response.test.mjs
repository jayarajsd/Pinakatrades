import test from 'node:test';
import assert from 'node:assert/strict';
import { crtDashboardResponse } from '../server/crt-response.mjs';

test('compact response preserves every active range and current candidate while bounding replay history', () => {
  const retired = Array.from({ length: 180 }, (_, i) => ({ id: `r${i}`, status: 'completed', retiredAt: i, confirmedAt: i }));
  const active = [{ id: 'old-active', status: 'active', confirmedAt: -10 }];
  const historical = retired.map(range => ({ setupId: range.id, status: 'expired', triggerTime: range.confirmedAt, entryReference: 100, targets: [{ price: 120 }], rr: 2 }));
  const current = { setupId: 'old-active', status: 'waiting', eligible: false };
  const bars = Array.from({ length: 1500 }, (_, i) => ({ time: 1797000000000 + i * 900000, endTime: 1797000000000 + (i + 1) * 900000,
    open: 100, high: 110, low: 90, close: 105, coverage: { privateDetailsNotNeededByChart: true } }));
  const source = { schemaVersion: 1, markets: { TEST: {
    activeRanges: active, retiredRanges: retired, signals: [current, ...historical],
    timeframes: [{ timeframe: '15M', activeRanges: active, retiredRanges: retired, confirmedBars: bars }],
    orderBlocks: [current, ...historical].map(signal => ({ setupId: signal.setupId })),
    exits: historical.map(signal => ({ setupId: signal.setupId })),
    completeAndCreate: retired.map(range => ({ createdRangeId: range.id, createdAt: range.confirmedAt })),
  } } };
  const before = structuredClone(source);
  const result = crtDashboardResponse(source).markets.TEST;
  assert.deepEqual(source, before, 'projection must not mutate engine state');
  assert.deepEqual(result.activeRanges, active);
  assert.ok(result.signals.some(signal => signal.setupId === 'old-active'));
  assert.ok(result.signals.some(signal => signal.setupId === 'r179'));
  assert.ok(!result.signals.some(signal => signal.setupId === 'r0'));
  assert.equal(result.signals.length, 51);
  assert.equal(result.timeframes[0].confirmedBarCount, 1500);
  assert.equal(result.timeframes[0].confirmedBars.length, 2);
  assert.equal(result.timeframes[0].chartCandles.length, 120);
  assert.equal(Object.hasOwn(result.timeframes[0].chartCandles[0], 'coverage'), false);
  assert.equal(result.replaySummary.totalSignals, 181);
  assert.equal(result.replaySummary.omittedSignals, 130);
  assert.deepEqual(result.signals.find(signal => signal.setupId === 'r179'), historical.at(-1), 'entry/target/RR unchanged');
});

test('chart window includes old active reference and formation bars without removing the intervening candle history', () => {
  const bars = Array.from({ length: 200 }, (_, i) => ({ time: 1797000000000 + i * 900000, endTime: 1797000000000 + (i + 1) * 900000,
    open: 100, high: 110, low: 90, close: 105 }));
  const range = { id: 'old-active', referenceTime: bars[10].time, formationTime: bars[11].time };
  const source = { markets: { TEST: { activeRanges: [range], retiredRanges: [], signals: [], orderBlocks: [], exits: [], completeAndCreate: [],
    timeframes: [{ timeframe: '15M', confirmedBars: bars, activeRanges: [range], retiredRanges: [] }] } } };
  const frame = crtDashboardResponse(source).markets.TEST.timeframes[0];
  assert.equal(frame.chartCandles[0].time, bars[8].time);
  assert.equal(frame.chartCandles.length, 192);
  assert.equal(frame.chartCoverage.total, 200);
  assert.equal(frame.chartCoverage.extendedForActiveRange, true);
  assert.deepEqual(frame.chartCoverage.missingReferences, []);
  assert.equal(frame.confirmedBarCount, 200);
  assert.equal(source.markets.TEST.timeframes[0].confirmedBars.length, 200);
});
