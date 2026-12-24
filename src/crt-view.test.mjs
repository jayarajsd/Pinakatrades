import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectSignals, frameStates, targetLevels } from './crt-view.ts';

test('current eligible signals precede old replay history and sort by newest trigger', () => {
  const history = Array.from({ length: 30 }, (_, i) => ({ setupId: `old-${i}`, status: 'discarded', triggerTime: i, aPlus: { qualified: true } }));
  const signals = [
    ...history,
    { setupId: 'blocked', status: 'waiting', triggerTime: 900, eligible: false },
    { setupId: 'older', status: 'confirmed', triggerTime: 100, eligible: true },
    { setupId: 'newer', status: 'confirmed', triggerTime: 200, eligible: true },
  ];
  const result = selectSignals({ signals, activeRanges: ['blocked', 'older', 'newer'].map(id => ({ id, status: 'active' })) });
  assert.deepEqual(result.current.map(signal => signal.setupId), ['newer', 'older', 'blocked']);
  assert.equal(result.historical.length, 30);
  assert.equal(result.aPlus.some(grade => grade.qualified === true), false);
  assert.equal(signals[0].setupId, 'old-0', 'does not mutate engine ordering');
});

test('retired, discarded and exited setups cannot supply current A+ headline', () => {
  const result = selectSignals({
    activeRanges: [{ id: 'exited', status: 'active' }, { id: 'discarded', status: 'active' }, { id: 'current', status: 'active' }],
    exits: [{ setupId: 'exited', status: 'exit-required' }],
    signals: ['retired', 'exited', 'discarded', 'current'].map(setupId => ({ setupId, status: setupId === 'discarded' ? 'discarded' : 'confirmed', aPlus: { qualified: setupId !== 'current' } })),
  });
  assert.deepEqual(result.current.map(signal => signal.setupId), ['current']);
  assert.equal(result.aPlus.some(grade => grade.qualified === true), false);
});

test('waiting setups sort by confirmed time when no trigger exists; missing state stays historical', () => {
  const result = selectSignals({ activeRanges: [{ id: 'a', status: 'active', confirmedAt: 100 }, { id: 'b', status: 'active', confirmedAt: 200 }], signals: [{ setupId: 'a', status: 'waiting' }, { setupId: 'b', status: 'waiting' }, { setupId: 'unknown', status: 'confirmed' }] });
  assert.deepEqual(result.current.map(signal => signal.setupId), ['b', 'a']);
  assert.equal(result.historical[0].setupId, 'unknown');
  assert.deepEqual(selectSignals(undefined).current, []);
});

test('provisional developing context stays visible while expired confirmation stays historical', () => {
  const result = selectSignals({ activeRanges: [{ id: 'developing', status: 'active' }, { id: 'expired', status: 'active' }], signals: [{ setupId: 'developing', status: 'provisional', eligible: false }, { setupId: 'expired', status: 'expired', eligible: false }] });
  assert.equal(result.current[0].status, 'provisional');
  assert.equal(result.historical[0].status, 'expired');
});

test('timeframe summary exposes direction, conflict and latest retirement without hiding missing data', () => {
  assert.deepEqual(frameStates(undefined), ['UNAVAILABLE']);
  assert.deepEqual(frameStates({ confirmedBars: [] }), ['NO CONFIRMED CANDLES']);
  assert.deepEqual(frameStates({ confirmedBars: [{}], activeRanges: [] }), ['NONE']);
  assert.deepEqual(frameStates({ confirmedBars: [{}], activeRanges: [{ direction: 'bullish' }, { direction: 'bearish' }] }), ['BULLISH CRT', 'BEARISH CRT']);
  assert.deepEqual(frameStates({ confirmedBars: [{}], retiredRanges: [{ status: 'completed', retirementObservedAt: 200 }, { status: 'invalidated', retirementObservedAt: 100 }] }), ['COMPLETED']);
});

test('target table groups coincident objectives and shows three unique prices with fixed-entry RR', () => {
  const result = targetLevels([{ price: 110, timeframe: '30M', distance: 10 }, { price: 110, timeframe: '1H', distance: 10 }, { price: 120, timeframe: 'D', distance: 20 }, { price: 150, timeframe: 'W', distance: 50 }, { price: 200, timeframe: 'MN', distance: 100 }], 5);
  assert.equal(result.length, 3);
  assert.deepEqual(result[0], { label: 'TP1', price: 110, points: 10, rr: 2, timeframes: ['30M', '1H'], horizon: 'Intraday candidate (heuristic)' });
  assert.equal(result[2].rr, 10);
  assert.equal(result[2].horizon, 'Swing objective (W/MN)');
  assert.equal(targetLevels([{ price: 110, timeframe: '1H', distance: 10 }], null)[0].rr, null);
});
