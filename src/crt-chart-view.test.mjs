import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeChartRanges, candleForEvent, crtChartModel, crtFollowViewport, eligibleChartSignal, formatChartTime, normalizeChartCandles } from './crt-chart.ts';
import { selectSignals } from './crt-view.ts';

const at = Date.parse('2026-12-18T03:45:00Z'); // 09:15 IST
const minute = 60_000;
const bar = (time = at, endTime = time + 60 * minute) => ({ time, endTime, open: 100, high: 110, low: 90, close: 105, complete: true });
const range = (direction = 'bullish', id = 'a') => ({ id, status: 'active', direction, referenceTime: at, formationTime: at + 60 * minute, confirmedAt: at + 120 * minute, referenceHigh: 110, referenceLow: 90, sweepExtreme: direction === 'bullish' ? 85 : 115, target: 999 });
const signal = (direction = 'bullish', setupId = 'a') => ({ setupId, direction, eligible: true, status: 'confirmed', triggerTime: at + 135 * minute, entryReference: 100, stop: direction === 'bullish' ? 85 : 115, targets: [{ price: direction === 'bullish' ? 110 : 90, distance: 10, timeframe: 'W' }], risk: 15, expiresAt: at + 375 * minute });
const frame = { chartCandles: [bar(), bar(at + 60 * minute), bar(at + 120 * minute)], activeRanges: [range()] };
const now = at + 140 * minute;

test('candles reject unsafe OHLC, non-ms timestamps and incomplete bars; sort and deduplicate seconds', () => {
  const input = [bar(at + 60 * minute), bar(), { ...bar(), time: at + 1 }, { ...bar(at + 120 * minute), high: 95 }, { ...bar(at + 180 * minute), open: NaN }, { ...bar(at + 240 * minute), low: -1 }, { ...bar(at + 300 * minute), complete: false }, { ...bar(), time: at / 1000 }, { ...bar(), time: Infinity }, { ...bar(), endTime: at - 1 }, null];
  const result = normalizeChartCandles(input);
  assert.deepEqual(result.map(item => item.time), [at, at + 60 * minute]);
  assert.equal(input[0].time, at + 60 * minute, 'input order stays untouched');
  assert.equal(normalizeChartCandles(undefined).length, 0);
});

test('15M and 1H close events map to the closed candle, never the next open or a gap', () => {
  const bars = [bar(), bar(at + 60 * minute)];
  assert.equal(candleForEvent(bars, at + 60 * minute, '1H').time, at);
  assert.equal(candleForEvent(bars, at + 75 * minute, '1H').time, at + 60 * minute);
  assert.equal(candleForEvent(bars, at + 60 * minute, '1H', true).time, at + 60 * minute);
  assert.equal(candleForEvent([bar()], at + 120 * minute, '1H'), undefined);
  assert.equal(candleForEvent([bar(at, at + 15 * minute)], at + 15 * minute, '15M').time, at);
});

test('calendar month/week/daily event mapping and labels preserve IST dates', () => {
  const monthStart = Date.parse('2026-11-30T18:30:00Z');
  const monthEnd = Date.parse('2026-12-31T10:00:00Z');
  const weeklyStart = Date.parse('2026-12-13T18:30:00Z');
  assert.equal(candleForEvent([bar(monthStart, monthEnd)], monthEnd, 'MN').time, monthStart);
  assert.equal(candleForEvent([bar(weeklyStart, at + 375 * minute)], at + 375 * minute, 'W').time, weeklyStart);
  assert.equal(candleForEvent([{ ...bar(monthStart), endTime: undefined }], monthEnd, 'MN').time, monthStart);
  assert.equal(formatChartTime(monthStart, 'MN'), 'Dec 2026');
  assert.match(formatChartTime(weeklyStart, 'W'), /^W 14 Dec 2026$/);
  assert.match(formatChartTime(at, '15M', true), /18 Dec 2026 09:15 IST/);
  assert.equal(formatChartTime(NaN, 'MN'), 'Unavailable');
});

test('selected bull/bear CRT plots exact prior high/low objective and formation sweep', () => {
  for (const direction of ['bullish', 'bearish']) {
    const selected = { ...range(direction), formationTime: undefined };
    const result = crtChartModel({ ...frame, activeRanges: [selected] }, [], [], '', '1H', false, now);
    assert.equal(result.levels.find(level => level.kind === 'objective').price, direction === 'bullish' ? 110 : 90);
    assert.equal(result.levels.filter(level => level.kind === 'reference').length, 2);
    const marker = result.markers.find(item => item.label.includes('CRT sweep'));
    assert.equal(marker.time, at + 60 * minute);
    assert.equal(marker.price, direction === 'bullish' ? 85 : 115);
    assert.equal(marker.position, direction === 'bullish' ? 'atPriceBottom' : 'atPriceTop');
    assert.equal(result.levels.some(level => level.kind === 'entry'), false, 'active CRT alone never means entry');
  }
});

test('multiple opposing ranges require an explicit selection and never stack trade plans', () => {
  const opposing = { ...frame, activeRanges: [range(), range('bearish', 'b')] };
  const signals = [signal(), signal('bearish', 'b')];
  assert.equal(crtChartModel(opposing, signals, [], '', 'W', false, now).levels.length, 0);
  const selected = crtChartModel(opposing, signals, [], 'b', 'W', false, now);
  assert.equal(selected.signal.setupId, 'b');
  assert.equal(selected.levels.filter(level => level.kind === 'entry').length, 1);
  assert.match(selected.levels.find(level => level.kind === 'entry').label, /SHORT 15M/);
  assert.equal(crtChartModel(opposing, signals, [], 'missing', 'W', false, now).levels.length, 0);
});

test('only eligible confirmed unexpired matching signals draw immutable entry/stop/TP', () => {
  const current = signal();
  const exits = [{ setupId: 'a', status: 'monitor' }];
  const result = crtChartModel(frame, [{ ...current, currentPrice: 108 }], exits, '', '1H', false, now);
  assert.equal(result.levels.find(level => level.kind === 'entry').price, 100);
  assert.equal(result.levels.find(level => level.kind === 'stop').price, 85);
  assert.equal(result.levels.find(level => level.kind === 'tp').price, 110);
  assert.equal(result.markers.find(marker => marker.label === 'LONG 15M').time, at + 120 * minute);
  for (const patch of [{ eligible: false }, { status: 'waiting' }, { status: 'provisional' }, { status: 'discarded' }, { status: 'expired' }, { discardedAt: now }, { expiresAt: now }, { freshUntil: now }, { requiresFreshConfirmation: true }, { expired: true }, { direction: 'bearish' }, { triggerTime: now + minute }, { entryReference: Infinity }, { stop: 101 }, { targets: [] }, { targets: [{ price: 90, distance: 10, timeframe: 'W' }] }, { risk: 0 }]) {
    assert.equal(eligibleChartSignal(range(), [{ ...current, ...patch }], exits, false, now), undefined, JSON.stringify(patch));
  }
  assert.equal(eligibleChartSignal(range(), [current], exits, true, now), undefined);
  assert.equal(eligibleChartSignal({ ...range(), confirmed: false }, [current], exits, false, now), undefined);
  assert.equal(eligibleChartSignal({ ...range(), confirmedAt: null }, [current], exits, false, now), undefined);
  assert.equal(eligibleChartSignal(range(), [current], [{ setupId: 'a', status: 'exit-required' }], false, now), undefined);
});

test('root selectSignals current group works without resurrecting historical or exited entries', () => {
  const market = { activeRanges: [range(), range('bearish', 'b')], signals: [{ ...signal(), status: 'expired' }, signal('bearish', 'b')], exits: [{ setupId: 'b', status: 'exit-required' }] };
  const groups = selectSignals(market);
  assert.deepEqual(groups.current, []);
  assert.equal(crtChartModel(frame, groups.current, market.exits, '', '1H', false, now).signal, undefined);
});

test('developing bars stay separate, do not duplicate complete candles or form confirmed sweep markers', () => {
  const result = crtChartModel({ ...frame, developing: { ...bar(at + 180 * minute), complete: false } }, [], [], '', '1H', false, now);
  assert.equal(result.candles.length, 3);
  assert.equal(result.developing.time, at + 180 * minute);
  assert.equal(result.bars.length, 4);
  assert.equal(crtChartModel({ ...frame, developing: bar(at) }, [], [], '', '1H', false, now).developing, undefined);
  assert.equal(crtChartModel(undefined, [], [], '', 'MN', false, now).bars.length, 0);
  assert.deepEqual(activeChartRanges({ activeRanges: [range(), range(), { ...range('bearish', 'b'), status: 'completed' }] }).map(item => item.id), ['a']);
});

test('observed objective exit uses supplied threshold/time, suppresses entry and never claims fill', () => {
  const exit = { setupId: 'a', status: 'exit-required', policy: 'objective-based', objectiveBasedExit: { triggered: true, threshold: 109, observedAt: at + 135 * minute } };
  const result = crtChartModel(frame, [signal()], [exit], '', '1H', false, now);
  assert.equal(result.signal, undefined);
  assert.equal(result.levels.some(level => level.kind === 'entry'), false);
  assert.deepEqual(result.markers.find(marker => marker.label === 'Objective exit observed'), { time: at + 120 * minute, price: 109, label: 'Objective exit observed', position: 'atPriceMiddle', shape: 'circle', tone: 'neutral' });
});

test('all nine timeframe empty states remain empty without synthesizing prices or entries', () => {
  for (const timeframe of ['MN', 'W', 'D', '4H', '3H', '2H', '1H', '30M', '15M']) {
    const result = crtChartModel({ timeframe, chartCandles: [], confirmedBars: [bar()], activeRanges: [] }, [signal()], [], '', timeframe, false, now);
    assert.deepEqual(result.bars, [], `${timeframe} chartCandles is authoritative even when empty`);
    assert.deepEqual(result.levels, []);
    assert.deepEqual(result.markers, []);
  }
});

test('explicit formation/refTime sources are honored and incomplete formation cannot be promoted', () => {
  const selected = { ...range(), referenceTime: null, refTime: at };
  const result = crtChartModel({ ...frame, activeRanges: [selected] }, [], [], '', '1H', false, now);
  assert.equal(result.markers.find(marker => marker.label === 'Reference').time, at);
  assert.equal(result.markers.find(marker => marker.label === 'Bull CRT sweep').time, at + 60 * minute);
  const incomplete = crtChartModel({ chartCandles: [bar()], developing: { ...bar(at + 60 * minute), complete: false }, activeRanges: [selected] }, [], [], '', '1H', false, now);
  assert.equal(incomplete.markers.some(marker => marker.label === 'Bull CRT sweep'), false);
});

test('unverified observed tick candles stay amber and a live target marker belongs to its opening minute', () => {
  const candles = frame.chartCandles;
  const end = candles.at(-1).endTime;
  const observed = { time: end, endTime: end + minute, open: 100, high: 111, low: 99, close: 105, complete: false, livePartial: true };
  const result = crtChartModel({ chartCandles: candles, activeRanges: [], observedCandles: [observed], developing: observed,
    live: { completedObservations: [{ observedAt: end, threshold: 110 }] } }, [], [], '', '1M', false, end + 1000);
  assert.equal(result.livePartial, true); assert.equal(result.pendingCandles.length, 1);
  assert.equal(result.candles.length, candles.length);
  assert.equal(result.markers[0].time, end, 'a tick at the new bar open must not be backdated to the prior close');
  assert.equal(result.signal, undefined);
});

test('live charts follow new bars only at the right edge and retain a zoomed historical view', () => {
  assert.deepEqual(crtFollowViewport({ from: 70, to: 102 }, 100, 101), { from: 71, to: 103 });
  assert.equal(crtFollowViewport({ from: 20, to: 60 }, 100, 101), null);
  assert.deepEqual(crtFollowViewport({ from: 950, to: 1002 }, 1000, 120), { from: 70, to: 122 });
  assert.equal(crtFollowViewport(null, 0, 120), null);
});

test('a verified live quote line updates even during a shortened higher-timeframe tail, without creating a trade entry', () => {
  const result = crtChartModel({ ...frame, live: { fresh: true, price: 108.5 } }, [], [], 'a', '4H', false, now);
  assert.equal(result.levels.find(level => level.kind === 'quote').price, 108.5);
  assert.equal(result.levels.some(level => level.kind === 'entry'), false);
  const stale = crtChartModel({ ...frame, live: { fresh: false, price: 108.5 } }, [], [], 'a', '4H', false, now);
  assert.equal(stale.levels.some(level => level.kind === 'quote'), false);
});
