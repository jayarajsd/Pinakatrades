import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeMarkets } from '../shared/crt-engine.mjs';

const at = (date, clock = '15:30') => Date.parse(`${date}T${clock}:00+05:30`);
const candle = (date, clock, open, high, low, close) => ({
  time: at(date, clock) / 1000, open, high, low, close,
});
const frame = (result, name, symbol = 'TEST') => result.markets[symbol].timeframes.find(x => x.timeframe === name);
const run = (intraday, asOf, daily = []) => analyzeMarkets({ TEST: { daily, intraday } }, asOf);
const dayBars = (date, count = 25, values = [100, 110, 90, 100]) => Array.from({ length: count }, (_, i) => ({
  time: at(date, '09:15') / 1000 + i * 900,
  open: values[0], high: values[1], low: values[2], close: values[3],
}));
const dailyCandle = (date, open, high, low, close) => candle(date, '00:00', open, high, low, close);

test('returns a deterministic, JSON-safe nine-timeframe analytical contract', () => {
  const asOf = at('2026-12-18', '12:00');
  const result = analyzeMarkets({ TEST: { daily: [], intraday: [] } }, asOf);
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.asOf, asOf);
  assert.equal(result.timeZone, 'Asia/Kolkata');
  assert.deepEqual(result.markets.TEST.timeframes.map(x => x.timeframe), ['MN', 'W', 'D', '4H', '3H', '2H', '1H', '30M', '15M']);
  assert.equal(result.markets.TEST.bias.direction, 'neutral');
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  assert.deepEqual(analyzeMarkets({ TEST: {} }, asOf), result);
});

test('anchors all intraday bars at 09:15 IST and excludes shortened session tails', () => {
  const result = run(dayBars('2026-12-18'), at('2026-12-18'));
  for (const [name, count] of [['4H', 1], ['3H', 2], ['2H', 3], ['1H', 6], ['30M', 12], ['15M', 25]]) {
    const bars = frame(result, name).confirmedBars;
    assert.equal(bars.length, count, name);
    assert.equal(bars[0].time, at('2026-12-18', '09:15'));
    assert.equal(bars[0].open, 100);
    assert.equal(bars[0].high, 110);
    assert.equal(bars[0].low, 90);
    assert.equal(bars[0].close, 100);
    assert.equal(frame(result, name).developing, null);
  }
  assert.equal(frame(result, 'D').confirmedBars.length, 1);
  assert.equal(frame(result, 'D').confirmedBars[0].endTime, at('2026-12-18'));
  assert.equal(result.session.isOpen, false);
});

test('does not use unclosed 15M or daily OHLC and exposes developing constituent-only bars', () => {
  const bars = dayBars('2026-12-18');
  bars[1].high = 99999;
  const result = run(bars, at('2026-12-18', '09:35'), [dailyCandle('2026-12-18', 100, 99999, 1, 5000)]);
  assert.equal(frame(result, '15M').confirmedBars.length, 1);
  assert.equal(frame(result, '15M').developing, null);
  assert.equal(frame(result, '1H').confirmedBars.length, 0);
  assert.equal(frame(result, '1H').developing.high, 110);
  assert.equal(frame(result, 'D').confirmedBars.length, 0);
  assert.equal(frame(result, 'D').developing.high, 110);
  assert.equal(result.markets.TEST.lastPrice, 100);
  assert.equal(result.markets.TEST.lastBarTime, at('2026-12-18', '09:30'));
});

test('incomplete buckets cannot be reference candles or stitch across overnight breaks', () => {
  const bars = [...dayBars('2026-12-17', 3), ...dayBars('2026-12-18', 3)];
  const result = run(bars, at('2026-12-18', '10:00'));
  assert.equal(frame(result, '1H').confirmedBars.length, 0);
  assert.equal(frame(result, '1H').developing.constituentCount, 3);
  assert.equal(frame(result, '30M').confirmedBars.length, 2);
  assert.match(result.markets.TEST.limitations.join(' '), /incomplete aggregates excluded/);
});

test('W and MN confirm at last regular session close; partial leading history is excluded', () => {
  const weekly = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'].map(date => dailyCandle(date, 100, 110, 90, 100));
  const beforeClose = run([], at('2026-12-18', '15:29'), weekly);
  assert.equal(frame(beforeClose, 'W').confirmedBars.length, 0);
  assert.ok(frame(beforeClose, 'W').developing);
  const friday = run([], at('2026-12-18'), weekly);
  assert.equal(frame(friday, 'W').confirmedBars.length, 1);
  assert.equal(frame(friday, 'W').developing, null);
  const monday = run([], at('2026-12-21', '00:00'), weekly);
  assert.equal(frame(monday, 'W').confirmedBars.length, 1);
  assert.equal(frame(monday, 'W').confirmedBars[0].endTime, at('2026-12-18'));
  const partial = run([], at('2026-12-21', '00:00'), weekly.slice(1));
  assert.equal(frame(partial, 'W').confirmedBars.length, 0);
  const month = [dailyCandle('2026-12-01', 100, 110, 90, 100), dailyCandle('2026-12-31', 100, 120, 80, 110)];
  assert.equal(frame(run([], at('2026-12-31', '15:29'), month), 'MN').confirmedBars.length, 0);
  const monthClose = frame(run([], at('2026-12-31'), month), 'MN');
  assert.equal(monthClose.confirmedBars.length, 1);
  assert.equal(monthClose.confirmedBars[0].endTime, at('2026-12-31'));
  const january = run([], at('2027-01-01', '00:00'), month);
  assert.equal(frame(january, 'MN').confirmedBars.length, 1);
  assert.equal(frame(january, 'MN').confirmedBars[0].high, 120);
});

test('Nifty weekly evidence shows both unfinished bearish and bullish CRTs after 18 December close', () => {
  const daily = [
    ['2026-11-23', [25700, 25992.6, 25343.85, 25800]],
    ['2026-11-30', [25785.7, 26150.55, 25457.15, 25698.9]],
    ['2026-12-07', [25726.9, 26142.05, 25549.9, 25921.8]],
    ['2026-12-14', [25989.15, 26050.2, 25455.9, 25728.55]],
  ].flatMap(([monday, values]) => Array.from({ length: 5 }, (_, offset) => {
    const date = new Date(Date.parse(`${monday}T00:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
    return dailyCandle(date, ...values);
  }));
  for (const asOf of [at('2026-12-18'), at('2026-12-20', '14:30')]) {
    const weekly = frame(run([], asOf, daily), 'W');
    assert.equal(weekly.activeRanges.length, 2);
    assert.deepEqual(weekly.activeRanges.map(range => [range.direction, range.target]), [['bearish', 25343.85], ['bullish', 26142.05]]);
    assert.equal(weekly.confirmedBars.at(-1).endTime, at('2026-12-18'));
    assert.equal(weekly.developing, null);
  }
});

test('deduplicates identical bars, rejects conflicting duplicates and invalid OHLC without mutating input', () => {
  const good = candle('2026-12-18', '09:15', 100, 110, 90, 105);
  const conflict = candle('2026-12-18', '09:30', 100, 110, 90, 105);
  const bars = [good, { ...good }, conflict, { ...conflict, close: 106 },
    candle('2026-12-18', '09:45', 111, 110, 90, 100),
    candle('2026-12-18', '09:16', 100, 110, 90, 100),
    candle('2026-12-19', '09:15', 100, 110, 90, 100)];
  const saved = structuredClone(bars);
  const result = run(bars, at('2026-12-21'));
  assert.equal(frame(result, '15M').confirmedBars.length, 1);
  assert.match(result.markets.TEST.limitations.join(' '), /conflicting duplicate/);
  assert.match(result.markets.TEST.limitations.join(' '), /malformed/);
  assert.deepEqual(bars, saved);
});

test('strict sweep and inside-close rules reject boundary closes, target touches and dual sweeps', () => {
  const reference = candle('2026-12-18', '09:15', 100, 110, 90, 100);
  for (const [high, low, close] of [[108, 85, 90], [110, 85, 95], [111, 85, 95], [108, 90, 95], [115, 92, 110]]) {
    const result = run([reference, candle('2026-12-18', '09:30', 100, high, low, close)], at('2026-12-18', '09:45'));
    assert.equal(frame(result, '15M').activeRanges.length, 0, `${high}/${low}/${close}`);
  }
  const result = run([reference, candle('2026-12-18', '09:30', 100, 108, 85, 95)], at('2026-12-18', '09:45'));
  const range = frame(result, '15M').activeRanges[0];
  assert.equal(range.direction, 'bullish');
  assert.equal(range.referenceHigh, 110);
  assert.equal(range.referenceLow, 90);
  assert.equal(range.sweepExtreme, 85);
  assert.equal(range.boundary, 90);
  assert.equal(range.target, 110);
  assert.equal(range.confirmedAt, at('2026-12-18', '09:45'));
});

test('wick and exact boundary close do not invalidate a range; strict own-timeframe close does', () => {
  const base = [candle('2026-12-18', '09:15', 100, 110, 90, 100), candle('2026-12-18', '09:30', 100, 108, 85, 95)];
  const exact = [...base, candle('2026-12-18', '09:45', 95, 107, 80, 90)];
  const active = run(exact, at('2026-12-18', '10:00')).markets.TEST;
  const original = active.activeRanges.find(x => x.confirmedAt === at('2026-12-18', '09:45'));
  assert.ok(original);
  const pendingEntry = active.signals.find(x => x.setupId === original.id);
  assert.equal(pendingEntry.status, 'discarded', 'the entry stop was breached even though the CRT remains active');
  assert.equal(pendingEntry.discardReason, 'planned-stop-touched-before-confirmation');
  assert.equal(active.exits.some(x => x.setupId === original.id), false);
  const invalid = run([...exact, candle('2026-12-18', '10:00', 91, 105, 88, 89)], at('2026-12-18', '10:15')).markets.TEST;
  const retired = invalid.retiredRanges.find(x => x.id === original.id);
  assert.equal(retired.status, 'invalidated');
  assert.equal(retired.retiredAt, at('2026-12-18', '10:15'));
});

test('carries multiple active same-timeframe ranges over sessions, week and month boundaries', () => {
  const daily = [
    dailyCandle('2026-11-26', 150, 200, 100, 150),
    dailyCandle('2026-11-27', 150, 190, 90, 120),
    dailyCandle('2026-11-30', 120, 180, 80, 110),
    dailyCandle('2026-12-01', 110, 170, 101, 120),
  ];
  const result = run([], at('2026-12-02', '09:00'), daily);
  const active = frame(result, 'D').activeRanges;
  assert.equal(active.length, 2);
  assert.deepEqual(active.map(x => x.target), [200, 190]);
  assert.deepEqual(active.map(x => x.status), ['active', 'active']);
  assert.equal(result.markets.TEST.bias.score, 4);
  assert.equal(result.markets.TEST.bias.contributors.find(x => x.timeframe === 'D').weight, 4);
});

test('a gap through target completes a carried range without assuming execution at the level', () => {
  const bars = [
    candle('2026-12-17', '09:15', 100, 110, 90, 100),
    candle('2026-12-17', '09:30', 100, 108, 85, 95),
    candle('2026-12-18', '09:15', 115, 118, 112, 116),
  ];
  const result = run(bars, at('2026-12-18', '09:30'));
  const retired = frame(result, '15M').retiredRanges[0];
  assert.equal(retired.status, 'completed');
  assert.equal(retired.retirementReason, 'opening-through-target');
  assert.equal(retired.retiredAt, at('2026-12-18', '09:15'));
  assert.equal(result.markets.TEST.targetStacks.bullish.some(x => x.rangeId === retired.id), false);
  assert.equal('fill' in retired, false);
});

test('intraday gap beyond sweep boundary requires an observable return and later fresh breach', () => {
  const reference = candle('2026-12-17', '15:15', 100, 110, 90, 100);
  const gap = candle('2026-12-18', '09:15', 85, 105, 80, 95);
  assert.equal(frame(run([reference, gap], at('2026-12-18', '09:30')), '15M').activeRanges.length, 0);
  const prior = dayBars('2026-12-17', 4, [100, 110, 90, 100]);
  const returnedAndReswept = [
    candle('2026-12-18', '09:15', 85, 100, 80, 95),
    candle('2026-12-18', '09:30', 95, 100, 85, 96),
    candle('2026-12-18', '09:45', 96, 105, 91, 100),
    candle('2026-12-18', '10:00', 100, 105, 92, 100),
  ];
  const qualified = frame(run([...prior, ...returnedAndReswept], at('2026-12-18', '10:15')), '1H').activeRanges;
  assert.equal(qualified.length, 1);
  assert.equal(qualified[0].gapPattern, true);
  const unproven = returnedAndReswept.map((bar, i) => i === 1 ? { ...bar, low: 91 } : bar);
  assert.equal(frame(run([...prior, ...unproven], at('2026-12-18', '10:15')), '1H').activeRanges.length, 0);
});

test('shortened higher-timeframe tail prices still complete an existing full-bar objective', () => {
  const first = dayBars('2026-12-17', 25, [150, 200, 100, 150]);
  const second = dayBars('2026-12-18', 25, [150, 190, 90, 120]);
  for (let i = 16; i < second.length; i++) Object.assign(second[i], { open: 120, high: 200, low: 110, close: 130 });
  const result = run([...first, ...second], at('2026-12-18'));
  const range = frame(result, '4H').retiredRanges.find(x => x.confirmedAt === at('2026-12-18', '13:15'));
  assert.equal(frame(result, '4H').confirmedBars.length, 2);
  assert.equal(range.status, 'completed');
  assert.equal(range.retiredAt, at('2026-12-18', '13:30'));
});

test('Complete and Create requires a demonstrably earlier opposing completion, not coexistence', () => {
  const bars = [
    candle('2026-12-18', '09:15', 100, 110, 90, 100),
    candle('2026-12-18', '09:30', 100, 115, 95, 105),
    candle('2026-12-18', '09:45', 105, 110, 85, 100),
    candle('2026-12-18', '10:00', 100, 108, 80, 95),
  ];
  const result = run(bars, at('2026-12-18', '10:15')).markets.TEST;
  const created = result.activeRanges.find(x => x.timeframe === '15M' && x.confirmedAt === at('2026-12-18', '10:15'));
  assert.ok(created);
  assert.equal(result.completeAndCreate.length, 1);
  assert.ok(result.activeRanges.some(x => x.id === result.completeAndCreate[0].createdRangeId && x.direction === created.direction && x.confirmedAt === created.confirmedAt));
  assert.ok(result.completeAndCreate[0].completedAt < result.completeAndCreate[0].createdAt);
  const sameBar = run(bars.slice(0, 3), at('2026-12-18', '10:00')).markets.TEST;
  assert.equal(sameBar.completeAndCreate.length, 0);
});

test('D range invalidation waits for D close, not an intraday close beyond the D boundary', () => {
  const daily = [dailyCandle('2026-12-16', 150, 200, 100, 150), dailyCandle('2026-12-17', 150, 190, 90, 120)];
  const bars = [candle('2026-12-18', '09:15', 120, 130, 80, 85)];
  assert.equal(frame(run(bars, at('2026-12-18', '09:30'), daily), 'D').activeRanges.length, 1);
  const closed = run(bars, at('2026-12-18'), [...daily, dailyCandle('2026-12-18', 120, 130, 80, 85)]);
  assert.equal(frame(closed, 'D').activeRanges.length, 0);
  assert.equal(frame(closed, 'D').retiredRanges[0].status, 'invalidated');
});

const obFixture = (close = 93) => [
  ...dayBars('2026-12-17', 14),
  candle('2026-12-18', '09:15', 100, 105, 85, close),
  candle('2026-12-18', '09:30', 100, 108, 92, 100),
  candle('2026-12-18', '09:45', 100, 108, 92, 100),
  candle('2026-12-18', '10:00', 100, 108, 92, 100),
];
const entryFixture = () => [
  ...dayBars('2026-12-17', 25, [100, 150, 90, 100]),
  candle('2026-12-18', '09:15', 110, 115, 85, 95),
  candle('2026-12-18', '09:30', 100, 114, 92, 100),
  candle('2026-12-18', '09:45', 100, 114, 92, 100),
  candle('2026-12-18', '10:00', 100, 114, 92, 100),
  candle('2026-12-18', '10:15', 100, 118, 99, 116),
];

test('15M OB uses the inclusive .35 body ratio and prior ATR, then waits for a later close', () => {
  const initial = run(obFixture(), at('2026-12-18', '10:15')).markets.TEST;
  const setup = initial.activeRanges.find(x => x.timeframe === '1H');
  const block = initial.orderBlocks.find(x => x.setupId === setup.id && x.timeframe === '15M');
  assert.equal(block.bodyRatio, 0.35);
  assert.equal(block.threshold, 105);
  assert.equal(block.atr, 20);
  assert.equal(block.status, 'untriggered');
  assert.equal(initial.signals.find(x => x.setupId === setup.id).status, 'waiting');
  const touched = run([...obFixture(), candle('2026-12-18', '10:15', 100, 109, 99, 104)], at('2026-12-18', '10:30')).markets.TEST;
  assert.equal(touched.signals.find(x => x.setupId === setup.id).status, 'waiting');
  const confirmed = run([...obFixture(), candle('2026-12-18', '10:15', 100, 109, 99, 106)], at('2026-12-18', '10:30')).markets.TEST;
  const signal = confirmed.signals.find(x => x.setupId === setup.id);
  assert.equal(signal.status, 'confirmed');
  assert.equal(signal.triggerTime, at('2026-12-18', '10:30'));
  assert.equal(signal.entryReference, 106);
  assert.equal(signal.eligible, false);
  assert.ok(signal.blockers.includes('minimum-rr'));
  const tooSmall = run(obFixture(93.0001), at('2026-12-18', '10:15')).markets.TEST;
  assert.equal(tooSmall.orderBlocks.some(x => x.setupId === setup.id && x.timeframe === '15M'), false);
});

test('order blocks require ATR-sized range and a full ATR warmup rather than silently qualifying', () => {
  const small = obFixture();
  small[14] = candle('2026-12-18', '09:15', 104, 105, 99, 100);
  small[15] = candle('2026-12-18', '09:30', 100, 108, 85, 100);
  const result = run(small, at('2026-12-18', '10:15')).markets.TEST;
  const setup = result.activeRanges.find(x => x.timeframe === '1H');
  assert.ok(setup);
  assert.equal(result.orderBlocks.some(x => x.setupId === setup.id && x.timeframe === '15M'), false);
  const noWarmup = run(obFixture().slice(10), at('2026-12-18', '10:15')).markets.TEST;
  assert.equal(noWarmup.orderBlocks.length, 0);
  assert.match(noWarmup.limitations.join(' '), /ATR warmup/);
});

test('1H order block is exposed as context for higher-timeframe setups', () => {
  const warmup = ['2026-12-14', '2026-12-15', '2026-12-16'].flatMap(date => dayBars(date, 25, [100, 150, 90, 100]));
  const formation = dayBars('2026-12-17', 8, [100, 140, 95, 110]);
  formation[0] = candle('2026-12-17', '09:15', 130, 140, 85, 100);
  formation[1] = candle('2026-12-17', '09:30', 100, 130, 95, 100);
  formation[2] = candle('2026-12-17', '09:45', 100, 130, 95, 100);
  formation[3] = candle('2026-12-17', '10:00', 100, 130, 95, 100);
  const result = run([...warmup, ...formation], at('2026-12-17', '11:15')).markets.TEST;
  const setup = result.activeRanges.find(x => x.timeframe === '2H' && x.confirmedAt === at('2026-12-17', '11:15'));
  assert.ok(setup);
  const oneHour = result.orderBlocks.find(x => x.setupId === setup.id && x.timeframe === '1H');
  assert.ok(oneHour);
  assert.equal(oneHour.high, 140);
  assert.equal(oneHour.low, 85);
  assert.equal(oneHour.bodyRatio, 30 / 55);
  assert.equal(oneHour.atr, 60);
  assert.equal(result.signals.find(x => x.setupId === setup.id).orderBlockId.includes(':15M:'), true);
});

test('confirmed OB trigger discarded by a later wrong-side close does not discard the higher CRT', () => {
  const bars = [...obFixture(),
    candle('2026-12-18', '10:15', 100, 109, 99, 106),
    candle('2026-12-18', '10:30', 106, 108, 100, 104),
    candle('2026-12-18', '10:45', 104, 109, 101, 107),
  ];
  const result = run(bars, at('2026-12-18', '11:00')).markets.TEST;
  const setup = result.activeRanges.find(x => x.timeframe === '1H');
  assert.ok(setup);
  const signal = result.signals.find(x => x.setupId === setup.id);
  assert.equal(signal.status, 'discarded');
  assert.equal(signal.discardReason, 'close-back-through-trigger');
  assert.equal(signal.discardedAt, at('2026-12-18', '10:45'));
  assert.equal(signal.triggerTime, at('2026-12-18', '10:30'));
});

test('a 15M CRT without meaningful OB keeps its range and planned stop but has no entry or RR', () => {
  const bars = [
    candle('2026-12-18', '09:15', 150, 200, 100, 150),
    candle('2026-12-18', '09:30', 130, 150, 90, 110),
  ];
  const result = run(bars, at('2026-12-18', '09:45'));
  const signal = result.markets.TEST.signals[0];
  assert.equal(signal.threshold, null);
  assert.equal(signal.stop, 87);
  assert.equal(signal.stopBuffer, 3);
  assert.equal(signal.stopBufferBasis, 'formation-span-fallback');
  assert.deepEqual(signal.targets, []);
  assert.equal(signal.entryReference, null);
  assert.equal(signal.triggerTime, null);
  assert.equal(signal.risk, null);
  assert.equal(signal.reward, null);
  assert.equal(signal.rr, null);
  assert.equal(result.markets.TEST.targetStacks.bullish[0].price, 200);
  assert.equal(signal.eligible, false);
  assert.ok(signal.blockers.includes('aligned-1H-crt'));
  assert.equal(result.session.scheduleOpen, true);
  assert.equal(result.session.isOpen, null);
  assert.equal(result.session.calendarVerified, false);
  assert.equal('order' in signal, false);
  assert.equal('fill' in signal, false);
  assert.equal(signal.aPlus.qualified, false);
  const stale = run(bars, at('2026-12-18', '10:01')).markets.TEST.signals[0];
  assert.equal(stale.eligible, false);
  assert.ok(stale.blockers.includes('fresh-reference'));
});

test('an unconfirmed carried CRT never invents a direct trigger on the next session opening', () => {
  const old = [
    candle('2026-12-17', '09:15', 150, 200, 100, 150),
    candle('2026-12-17', '09:30', 130, 150, 90, 110),
  ];
  const continued = run([...old, candle('2026-12-18', '09:15', 110, 130, 101, 120)], at('2026-12-18', '09:30')).markets.TEST;
  assert.equal(continued.signals[0].triggerTime, null);
  assert.equal(continued.signals[0].status, 'waiting');
  assert.equal(continued.signals[0].eligible, false);
  assert.ok(continued.signals[0].blockers.includes('aligned-1H-crt'));
  const boundary = run([...old, candle('2026-12-18', '09:15', 110, 130, 100, 100)], at('2026-12-18', '09:30')).markets.TEST;
  assert.equal(boundary.signals[0].status, 'waiting');
  assert.equal(boundary.signals[0].eligible, false);
  assert.ok(boundary.signals[0].blockers.includes('trigger-side'));
});

test('targets are nearest-first and do not skip the nearer objective to inflate RR', () => {
  const daily = [
    dailyCandle('2026-12-14', 150, 200, 100, 150),
    dailyCandle('2026-12-15', 150, 190, 90, 120),
    dailyCandle('2026-12-16', 120, 180, 80, 110),
    dailyCandle('2026-12-17', 110, 170, 101, 120),
  ];
  const bars = [candle('2026-12-18', '09:15', 150, 185, 100, 150), candle('2026-12-18', '09:30', 150, 180, 90, 175)];
  const result = run(bars, at('2026-12-18', '09:45'), daily).markets.TEST;
  assert.deepEqual(result.targetStacks.bullish.map(x => x.price), [185, 190, 200]);
  const signal = result.signals.find(x => x.timeframe === '15M');
  assert.deepEqual(signal.targets, []);
  assert.equal(signal.reward, null);
  assert.equal(signal.eligible, false);
  assert.ok(signal.blockers.includes('minimum-rr'));
});

test('exits report simultaneous stop and target ambiguity and the original selected objective', () => {
  const bars = [...entryFixture(), candle('2026-12-18', '10:30', 116, 151, 80, 120)];
  const result = run(bars, at('2026-12-18', '10:45')).markets.TEST;
  const exit = result.exits.find(x => x.setupId.includes(':1H:'));
  assert.equal(exit.target, 150);
  assert.equal(exit.selectedTargetStatus, 'completed');
  assert.equal(exit.stopTargetAmbiguous, true);
  assert.equal(exit.positionKnown, false);
  assert.equal(exit.status, 'exit-required');
  assert.ok(exit.reasons.includes('price-stop'));
  assert.ok(exit.reasons.includes('first-selected-target-completed'));
  assert.ok(exit.reasons.includes('stop-target-sequence-unknown'));
});

test('a 15:30 confirmation is nontradable and reports the mandatory session cutoff', () => {
  const today = dayBars('2026-12-18', 25, [100, 114, 92, 100]);
  today.splice(0, 4, ...entryFixture().slice(25, 29));
  today[24] = candle('2026-12-18', '15:15', 100, 118, 99, 116);
  const bars = [...dayBars('2026-12-17', 25, [100, 150, 90, 100]), ...today];
  const result = run(bars, at('2026-12-18'));
  const signal = result.markets.TEST.signals.find(x => x.timeframe === '1H');
  assert.equal(signal.status, 'expired');
  assert.equal(signal.triggerTime, at('2026-12-18'));
  assert.equal(signal.eligible, false);
  assert.ok(signal.blockers.includes('session-schedule-open'));
  assert.ok(result.markets.TEST.exits.find(x => x.setupId === signal.setupId).reasons.includes('session-cutoff-or-closed'));
});

test('SMT is supporting-only, timestamp-aligned and cannot independently create a signal', () => {
  const a = [candle('2026-12-18', '09:15', 100, 110, 90, 100), candle('2026-12-18', '09:30', 100, 108, 85, 89)];
  const b = [candle('2026-12-18', '09:15', 200, 210, 190, 200), candle('2026-12-18', '09:30', 200, 208, 195, 200)];
  const result = analyzeMarkets({ A: { intraday: a }, B: { intraday: b } }, at('2026-12-18', '09:45'));
  assert.equal(result.markets.A.smt.length, 1);
  assert.equal(result.markets.A.smt[0].direction, 'bullish');
  assert.equal(result.markets.A.smt[0].peer, 'B');
  assert.equal(result.markets.A.smt[0].supportingOnly, true);
  assert.equal(result.markets.A.signals.length, 0);
  const unaligned = analyzeMarkets({ A: { intraday: a }, B: { intraday: b.slice(0, 1) } }, at('2026-12-18', '09:45'));
  assert.equal(unaligned.markets.A.smt.length, 0);
});

test('supplied special-session daily data is retained while live calendar status stays unverified', () => {
  const saturday = dailyCandle('2026-12-19', 100, 110, 90, 105);
  const result = run([], at('2026-12-19'), [saturday]);
  assert.equal(frame(result, 'D').confirmedBars.length, 1);
  assert.equal(result.session.isOpen, false);
  assert.equal(result.session.calendarVerified, false);
});

test('future OHLC cannot change historical ranges, order blocks, triggers or bias', () => {
  const closed = [...obFixture(), candle('2026-12-18', '10:15', 100, 109, 99, 106)];
  const future = [candle('2026-12-18', '10:30', 106, 10000, 1, 5000), ...dayBars('2026-12-21')];
  const asOf = at('2026-12-18', '10:30');
  const before = run(closed, asOf).markets.TEST;
  const after = run([...closed, ...future], asOf, [dailyCandle('2026-12-18', 100, 10000, 1, 5000)]).markets.TEST;
  for (const key of ['timeframes', 'activeRanges', 'retiredRanges', 'bias', 'orderBlocks', 'signals', 'exits', 'completeAndCreate']) assert.deepEqual(after[key], before[key], key);
});

test('validates the public request and guards derived numeric JSON safety', () => {
  assert.throws(() => analyzeMarkets(null, at('2026-12-18')), TypeError);
  assert.throws(() => analyzeMarkets([], at('2026-12-18')), TypeError);
  assert.throws(() => analyzeMarkets({}, NaN), TypeError);
  assert.throws(() => analyzeMarkets({}, '2026-12-18'), TypeError);
  const result = run([candle('2026-12-18', '09:15', 1e308, 1e308, -1e308, 0)], at('2026-12-18'));
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  assert.equal(frame(result, '15M').confirmedBars.length, 0);
});

test('weighted bias votes once per eligible timeframe, cancels internal opposition and explains strength', () => {
  const daily = [
    dailyCandle('2026-12-14', 150, 200, 100, 150),
    dailyCandle('2026-12-15', 150, 190, 90, 120),
    dailyCandle('2026-12-16', 150, 195, 95, 150),
  ];
  const result = run([], at('2026-12-16'), daily).markets.TEST;
  assert.equal(frame({ markets: { TEST: result } }, 'D').activeRanges.length, 2);
  assert.equal(result.bias.score, 0);
  assert.equal(result.bias.direction, 'neutral');
  assert.equal(result.bias.strength, 'neutral');
  assert.equal(result.bias.conflicted, true);
  assert.deepEqual(Object.keys(result.bias.weights), ['MN', 'W', 'D', '2H', '1H', '30M']);
  const highContext = [
    dailyCandle('2026-10-01', 150, 300, 100, 150),
    dailyCandle('2026-11-02', 150, 290, 90, 150),
    dailyCandle('2026-11-09', 150, 280, 80, 150),
    dailyCandle('2026-11-30', 150, 270, 70, 150),
  ];
  const strong = run([], at('2026-12-01', '00:00'), highContext).markets.TEST.bias;
  assert.equal(strong.score, 15);
  assert.equal(strong.strength, 'strong');
  assert.equal(strong.label, 'STRONG BULLISH');
  assert.match(strong.reason, /score 15.*>= 10/);
});

test('4H and 3H opposing objectives are exposed but excluded from weighted bias', () => {
  const daily = [
    dailyCandle('2026-10-01', 150, 300, 100, 150), dailyCandle('2026-11-02', 150, 290, 90, 150),
    dailyCandle('2026-11-09', 150, 280, 80, 150), dailyCandle('2026-11-30', 150, 270, 70, 150),
  ];
  const intraday = [...dayBars('2026-12-16', 25, [150, 190, 100, 150]), ...dayBars('2026-12-17', 16, [150, 195, 110, 150])];
  const market = run(intraday, at('2026-12-17', '13:15'), daily).markets.TEST;
  // The synthesized Dec 16 daily range is still aligned with the existing bullish daily objective.
  assert.equal('4H' in market.bias.weights, false);
  assert.equal('3H' in market.bias.weights, false);
  assert.equal('15M' in market.bias.weights, false);
  assert.equal(market.bias.direction, 'bullish');
  assert.ok(market.opposingIntermediate.some(x => x.timeframe === '4H' && x.direction === 'bearish'));
  assert.ok(market.opposingIntermediate.some(x => x.timeframe === '3H' && x.direction === 'bearish'));
});

test('A+ is an event-time chronological pattern, distinct from an eligible entry', () => {
  const daily = [dailyCandle('2026-12-16', 150, 300, 100, 150), dailyCandle('2026-12-17', 150, 290, 90, 150)];
  const bars = [
    ...dayBars('2026-12-18', 4, [160, 200, 120, 160]),
    ...dayBars('2026-12-18', 8, [170, 210, 130, 170]).slice(4),
    candle('2026-12-18', '11:15', 170, 200, 110, 150),
    candle('2026-12-18', '11:30', 150, 200, 140, 150),
    candle('2026-12-18', '11:45', 150, 200, 140, 150),
    candle('2026-12-18', '12:00', 150, 200, 140, 150),
  ];
  const initial = run(bars, at('2026-12-18', '12:15'), daily).markets.TEST;
  const pattern = initial.completeAndCreate.find(x => x.aPlusQualified && x.completedTimeframe === '1H');
  assert.ok(pattern);
  assert.equal(pattern.completedAt, at('2026-12-18', '11:30'));
  assert.equal(pattern.createdAt, at('2026-12-18', '11:45'));
  assert.equal(pattern.biasAtCompletion.direction, 'bullish');
  assert.equal(pattern.biasAtCreation.direction, 'bullish');
  const signal = initial.signals.find(x => x.setupId === pattern.createdRangeId);
  assert.equal(signal.aPlus.qualified, true);
  assert.equal(signal.aPlus.patternOnly, true);
  assert.equal(signal.eligible, false);
  // A later change to higher-timeframe bias must not rewrite the historical badge.
  const later = run(bars, at('2026-12-18'), [...daily, dailyCandle('2026-12-18', 160, 210, 70, 80)]).markets.TEST;
  assert.equal(later.signals.find(x => x.setupId === signal.setupId).aPlus.qualified, true);
  assert.deepEqual(later.signals.find(x => x.setupId === signal.setupId).aPlus, signal.aPlus);
});

test('an aligned 1H CRT plus ATR-qualified 15M OB can pass the analytical entry checklist', () => {
  const bars = [
    ...dayBars('2026-12-17', 25, [100, 150, 90, 100]),
    candle('2026-12-18', '09:15', 110, 115, 85, 90),
    candle('2026-12-18', '09:30', 100, 114, 92, 100),
    candle('2026-12-18', '09:45', 100, 114, 92, 100),
    candle('2026-12-18', '10:00', 100, 114, 92, 100),
    candle('2026-12-18', '10:15', 100, 118, 99, 116),
  ];
  const result = run(bars, at('2026-12-18', '10:30')).markets.TEST;
  const signal = result.signals.find(x => x.timeframe === '1H');
  assert.equal(signal.eligible, true);
  assert.deepEqual(signal.blockers, []);
  assert.ok(signal.checklist.every(x => x.passed));
  assert.equal(signal.stopBufferBasis, '15M-ATR');
  assert.ok(signal.rr >= 1);
  assert.equal(result.orderBlocks.some(x => x.setupId === signal.setupId && x.timeframe === '1H'), false);
  assert.equal(result.exits.find(x => x.setupId === signal.setupId).positionKnown, false);
});

test('unobserved post-confirmation intraday prices block eligibility without discarding the carried CRT', () => {
  const daily = [dailyCandle('2026-12-16', 150, 300, 100, 150), dailyCandle('2026-12-17', 150, 290, 90, 150)];
  const bars = dayBars('2026-12-18', 2, [150, 200, 120, 150]);
  const result = run(bars, at('2026-12-18', '09:45'), daily).markets.TEST;
  const dailySetup = result.signals.find(x => x.timeframe === 'D');
  assert.ok(dailySetup);
  assert.equal(dailySetup.monitoringMissingBars, 0);
  const missing = run([bars[1]], at('2026-12-18', '09:45'), daily).markets.TEST.signals.find(x => x.timeframe === 'D');
  assert.equal(missing.monitoringMissingBars, 1);
  assert.ok(missing.blockers.includes('monitoring-coverage'));
  assert.equal(run([bars[1]], at('2026-12-18', '09:45'), daily).markets.TEST.activeRanges.some(x => x.id === missing.setupId), true);
});

test('bearish formations, OB confirmation, stops, targets and RR mirror the bullish rules', () => {
  const bars = [...obFixture(), candle('2026-12-18', '10:15', 100, 109, 99, 106)];
  const mirrored = bars.map(x => ({ time: x.time, open: 300 - x.open, high: 300 - x.low, low: 300 - x.high, close: 300 - x.close }));
  const bullish = run(bars, at('2026-12-18', '10:30')).markets.TEST;
  const bearish = run(mirrored, at('2026-12-18', '10:30')).markets.TEST;
  assert.equal(bearish.bias.score, -bullish.bias.score);
  const original = bullish.signals.find(x => x.timeframe === '1H');
  const inverse = bearish.signals.find(x => x.timeframe === '1H');
  assert.equal(inverse.direction, 'bearish');
  assert.equal(inverse.status, 'confirmed');
  assert.equal(inverse.triggerTime, original.triggerTime);
  assert.equal(inverse.threshold, 300 - original.threshold);
  assert.equal(inverse.stop, 300 - original.stop);
  assert.equal(inverse.targets[0].price, 300 - original.targets[0].price);
  assert.equal(inverse.risk, original.risk);
  assert.equal(inverse.reward, original.reward);
  assert.equal(inverse.rr, original.rr);
});

test('confirmation entry, stop, nearest target stack and RR stay immutable while current price changes', () => {
  const bars = entryFixture();
  const initial = run(bars, at('2026-12-18', '10:30')).markets.TEST.signals.find(x => x.timeframe === '1H');
  const later = run([...bars, candle('2026-12-18', '10:30', 116, 125, 110, 120)], at('2026-12-18', '10:45')).markets.TEST.signals.find(x => x.setupId === initial.setupId);
  assert.equal(initial.entryReference, 116);
  assert.equal(later.currentPrice, 120);
  for (const key of ['entryReference', 'stop', 'stopBuffer', 'targets', 'risk', 'reward', 'rr', 'confirmation']) assert.deepEqual(later[key], initial[key], key);
  assert.equal(later.checklist.find(x => x.key === 'minimum-rr').passed, true);
  const newObjective = run([...bars,
    candle('2026-12-18', '10:30', 116, 130, 110, 117),
    candle('2026-12-18', '10:45', 120, 125, 105, 116),
  ], at('2026-12-18', '11:00')).markets.TEST;
  assert.equal(newObjective.targetStacks.bullish[0].price, 130);
  const preserved = newObjective.signals.find(x => x.setupId === initial.setupId);
  assert.equal(preserved.targets[0].price, 150);
  assert.deepEqual(preserved.confirmation, initial.confirmation);
});

test('15M CRT has no direct-entry bypass and all eligible signals have meaningful 15M OB evidence', () => {
  const bars = [...dayBars('2026-12-17', 25, [100, 150, 90, 100]),
    candle('2026-12-18', '09:15', 100, 115, 85, 95), candle('2026-12-18', '09:30', 100, 120, 95, 116)];
  const missing = run(bars, at('2026-12-18', '09:45')).markets.TEST.signals.find(x => x.timeframe === '15M');
  assert.equal(missing.triggerTime, null);
  assert.equal(missing.entryReference, null);
  assert.ok(missing.blockers.includes('no-qualifying-15M-order-block'));
  const market = run(entryFixture(), at('2026-12-18', '10:30')).markets.TEST;
  assert.ok(market.signals.some(x => x.eligible && x.timeframe === '15M'));
  for (const signal of market.signals.filter(x => x.eligible)) {
    const block = market.orderBlocks.find(x => x.id === signal.orderBlockId);
    assert.equal(block.timeframe, '15M');
    assert.ok(block.bodyRatio >= 0.35);
    assert.ok(block.high - block.low >= 0.5 * block.atr);
    assert.ok(signal.triggerTime > block.endTime);
  }
});

test('neutral higher-timeframe bias explicitly fails the directional bias gate', () => {
  const bars = [...dayBars('2026-12-17', 25, [100, 150, 90, 100]), candle('2026-12-18', '09:15', 110, 115, 85, 95)];
  const market = run(bars, at('2026-12-18', '09:30')).markets.TEST;
  assert.equal(market.bias.direction, 'neutral');
  for (const signal of market.signals) assert.equal(signal.checklist.find(x => x.key === 'bias-aligned').passed, false);
});

test('later resolution of opposing timing cannot validate an earlier blocked confirmation', () => {
  const bars = [...dayBars('2026-12-17', 25, [100, 150, 90, 100]),
    candle('2026-12-18', '09:15', 110, 115, 85, 90),
    candle('2026-12-18', '09:30', 100, 114, 92, 100),
    candle('2026-12-18', '09:45', 100, 114, 92, 100),
    candle('2026-12-18', '10:00', 100, 125, 90, 100),
    candle('2026-12-18', '10:15', 100, 130, 99, 116)];
  const first = run(bars, at('2026-12-18', '10:30')).markets.TEST;
  const original = first.signals.find(signal => signal.timeframe === '1H');
  assert.equal(original.eligible, false);
  assert.ok(first.activeRanges.some(range => range.timeframe === '30M' && range.direction === 'bearish'));
  const later = run([...bars, candle('2026-12-18', '10:30', 116, 120, 89, 116)], at('2026-12-18', '10:45')).markets.TEST;
  const signal = later.signals.find(item => item.id === original.id);
  assert.equal(later.activeRanges.some(range => range.direction === 'bearish'), false);
  assert.equal(signal.triggerTime, original.triggerTime);
  assert.equal(signal.eligible, false, 'timing must have passed at the original entry close');
  assert.equal(signal.requiresFreshConfirmation, true);
  assert.ok(signal.blockers.includes('timing-at-confirmation'));
});

test('a breach of the planned sweep stop before entry requires a fresh setup', () => {
  const bars = entryFixture();
  bars.at(-1).low = 80;
  const market = run(bars, at('2026-12-18', '10:30')).markets.TEST;
  const signal = market.signals.find(item => item.timeframe === '1H');
  assert.ok(market.activeRanges.some(range => range.id === signal.setupId), 'range lifecycle remains close based');
  assert.equal(signal.eligible, false, 'a reclaimed close must not reuse the breached original stop');
  assert.equal(signal.triggerTime, null);
  assert.equal(signal.discardReason, 'planned-stop-touched-before-confirmation');
});

test('a confirmation expires at its own session cutoff and cannot resurrect next session', () => {
  const bars = entryFixture();
  const initial = run(bars, at('2026-12-18', '10:30')).markets.TEST.signals.find(x => x.timeframe === '1H');
  assert.equal(initial.eligible, true);
  const cutoff = run(bars, at('2026-12-18')).markets.TEST.signals.find(x => x.setupId === initial.setupId);
  assert.equal(cutoff.status, 'expired');
  assert.equal(cutoff.eligible, false);
  const next = run([...bars, candle('2026-12-21', '09:15', 116, 125, 110, 120)], at('2026-12-21', '09:30')).markets.TEST;
  const signal = next.signals.find(x => x.setupId === initial.setupId);
  assert.equal(signal.status, 'expired');
  assert.equal(signal.triggerTime, initial.triggerTime);
  assert.equal(signal.entryReference, 116);
  assert.equal(signal.requiresFreshConfirmation, true);
  assert.ok(signal.blockers.includes('confirmation-session-expired'));
  assert.ok(next.activeRanges.some(x => x.id === initial.setupId));
});

test('developing 1H CRT is provisional context and cannot retroactively fully confirm an earlier trigger', () => {
  const bars = entryFixture();
  bars[26] = candle('2026-12-18', '09:30', 100, 118, 92, 116);
  bars[27] = candle('2026-12-18', '09:45', 116, 118, 100, 116);
  bars[28] = candle('2026-12-18', '10:00', 116, 118, 100, 116);
  const initial = run(bars, at('2026-12-18', '09:45')).markets.TEST;
  assert.equal(initial.developing1H.status, 'provisional');
  assert.equal(initial.developing1H.direction, 'bullish');
  assert.equal(initial.developing1H.confirmed, false);
  assert.equal(initial.developing1H.observedThrough, at('2026-12-18', '09:45'));
  assert.equal(initial.activeRanges.some(x => x.timeframe === '1H'), false);
  const signal = initial.signals.find(x => x.timeframe === '15M');
  assert.equal(signal.status, 'provisional');
  assert.equal(signal.eligible, false);
  assert.equal(signal.confirmation.oneHourContext.status, 'provisional');
  const later = run(bars, at('2026-12-18', '10:30')).markets.TEST.signals.find(x => x.setupId === signal.setupId);
  assert.equal(later.status, 'provisional');
  assert.deepEqual(later.confirmation, signal.confirmation);
});

test('objective exit and original favorable-previous-extreme exit are distinct retrospective wick observations', () => {
  const bars = [...entryFixture(), candle('2026-12-18', '10:30', 116, 130, 110, 117)];
  const before = run(bars, at('2026-12-18', '10:35')).markets.TEST.exits.find(x => x.setupId.includes(':1H:'));
  assert.equal(before.originalTimeBasedExit.triggered, false);
  const after = run(bars, at('2026-12-18', '10:45')).markets.TEST.exits.find(x => x.setupId === before.setupId);
  assert.equal(after.objectiveBasedExit.triggered, false);
  assert.equal(after.originalTimeBasedExit.triggered, true);
  assert.equal(after.originalTimeBasedExit.threshold, 118);
  assert.equal(after.originalTimeBasedExit.requiresClose, false);
  assert.equal(after.originalTimeBasedExit.observedAt, at('2026-12-18', '10:45'));
  assert.equal(after.originalTimeBasedExit.precision, 'closed-15M-retrospective');
  assert.equal(after.originalTimeBasedExit.liveIntrabar, false);
  assert.equal(after.policy, 'objective-based');
  assert.equal(after.status, 'monitor');
  const reached = run([...bars, candle('2026-12-18', '10:45', 117, 151, 116, 120)], at('2026-12-18', '11:00')).markets.TEST.exits.find(x => x.setupId === before.setupId);
  assert.equal(reached.objectiveBasedExit.triggered, true);
  assert.equal(reached.objectiveBasedExit.requiresClose, false);
  assert.equal(reached.objectiveBasedExit.observedAt, at('2026-12-18', '11:00'));
  const mirrored = bars.map(x => ({ time: x.time, open: 300 - x.open, high: 300 - x.low, low: 300 - x.high, close: 300 - x.close }));
  const short = run(mirrored, at('2026-12-18', '10:45')).markets.TEST.exits.find(x => x.setupId.includes(':1H:'));
  assert.equal(short.originalTimeBasedExit.triggered, true);
  assert.equal(short.originalTimeBasedExit.threshold, 182);
  assert.equal(short.objectiveBasedExit.triggered, false);
  assert.equal(short.originalTimeBasedExit.requiresClose, false);
});

test('smaller aligned completion provides structural partial guidance and breakeven waits for confirmed favorable structure', () => {
  const bars = [...entryFixture(),
    candle('2026-12-18', '10:30', 116, 130, 110, 117),
    candle('2026-12-18', '10:45', 120, 125, 105, 115),
    candle('2026-12-18', '11:00', 115, 132, 113, 118),
    candle('2026-12-18', '11:15', 120, 130, 119, 125),
    candle('2026-12-18', '11:30', 124, 129, 117, 124),
    candle('2026-12-18', '11:45', 124, 133, 120, 128),
  ];
  const earlier = run(bars, at('2026-12-18', '11:15')).markets.TEST.exits.find(x => x.setupId.includes(':1H:'));
  assert.equal(earlier.management.partial.status, 'consider');
  assert.equal(earlier.management.breakeven.status, 'waiting-for-structure');
  assert.equal(earlier.management.noFixedRAdjustment, true);
  assert.equal(earlier.management.advisoryOnly, true);
  assert.ok(earlier.management.events.some(x => x.timeframe === '15M' && x.target === 130));
  const later = run(bars, at('2026-12-18', '12:00')).markets.TEST.exits.find(x => x.setupId === earlier.setupId);
  assert.equal(later.management.breakeven.status, 'consider');
  assert.equal(later.management.breakeven.stop, 116);
  assert.equal(later.management.breakeven.pivot.price, 117);
  assert.equal(later.management.breakeven.pivot.confirmedAt, at('2026-12-18', '12:00'));
  assert.equal(later.management.partial.fraction, null);
  assert.equal(later.management.executed, false);
  const expired = run(bars, at('2026-12-18')).markets.TEST.exits.find(x => x.setupId === earlier.setupId).management;
  assert.equal(expired.historicalOnly, true);
  assert.equal(expired.partial.status, 'historical-only');
  assert.equal(expired.breakeven.stop, null);
  const mirrored = bars.map(x => ({ time: x.time, open: 300 - x.open, high: 300 - x.low, low: 300 - x.high, close: 300 - x.close }));
  const short = run(mirrored, at('2026-12-18', '12:00')).markets.TEST.exits.find(x => x.setupId.includes(':1H:')).management;
  assert.equal(short.partial.status, 'consider');
  assert.equal(short.breakeven.status, 'consider');
  assert.equal(short.breakeven.stop, 184);
  assert.equal(short.breakeven.pivot.price, 183);
});

test('favorable movement past 1R alone never creates structural partial or breakeven guidance', () => {
  const bars = [...entryFixture(), candle('2026-12-18', '10:30', 116, 149.9, 116, 149.8)];
  const market = run(bars, at('2026-12-18', '10:45')).markets.TEST;
  const signal = market.signals.find(x => x.timeframe === '1H');
  assert.ok(149.8 - signal.entryReference > signal.risk);
  const guidance = market.exits.find(x => x.setupId === signal.setupId).management;
  assert.deepEqual(guidance.events, []);
  assert.equal(guidance.partial.status, 'waiting-for-smaller-aligned-completion');
  assert.equal(guidance.breakeven.status, 'waiting-for-structure');
  assert.equal(guidance.breakeven.stop, null);
});

test('a fresh later-session setup can confirm independently without reviving an expired entry', () => {
  const bars = [...entryFixture(),
    candle('2026-12-21', '09:15', 100, 105, 80, 90),
    candle('2026-12-21', '09:30', 100, 110, 90, 100),
    candle('2026-12-21', '09:45', 100, 110, 90, 100),
    candle('2026-12-21', '10:00', 100, 110, 90, 100),
    candle('2026-12-21', '10:15', 100, 109, 99, 106),
  ];
  const market = run(bars, at('2026-12-21', '10:30')).markets.TEST;
  const old = market.signals.find(x => x.timeframe === '1H' && x.triggerTime === at('2026-12-18', '10:30'));
  const fresh = market.signals.find(x => x.timeframe === '1H' && x.triggerTime === at('2026-12-21', '10:30'));
  assert.ok(old);
  assert.ok(fresh);
  assert.equal(old.status, 'expired');
  assert.equal(old.entryReference, 116);
  assert.equal(fresh.status, 'confirmed');
  assert.equal(fresh.entryReference, 106);
  assert.notEqual(fresh.id, old.id);
  assert.equal(fresh.requiresFreshConfirmation, false);
});
