import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeLiquidityMarkets, normalizeLiquidityOptions, parseManualOHLC } from '../shared/liquidityEngine.ts';

const at = (date, clock = '15:30') => Date.parse(`${date}T${clock}:00+05:30`);
const candle = (date, clock, open, high, low, close) => ({ time: at(date, clock) / 1000, open, high, low, close });
const run = (intraday = [], asOf = at('2026-12-18'), options = {}, daily = []) => analyzeLiquidityMarkets({ TEST: { daily, intraday } }, asOf, options).markets.TEST;
const frame = (market, name) => market.frames.find(item => item.timeframe === name);
const loose = { displacementAtr: 0, displacementPercent: 0.1 };

function entryFixture(bearish = false, extra = []) {
  const closes = [1000, 1002, 1001, 999, 994, 986, 989, 996, 1000, 1004, 1008, 1015, 1020, 1030, 1025, 1015, 1010, 1008, 1005, 1004, 1002, 1001, 1003, 1002, 1000];
  const dates = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'];
  const bars = dates.flatMap(date => closes.map((close, index) => {
    const open = index ? closes[index - 1] : 1000;
    return { time: at(date, '09:15') / 1000 + index * 900, open, high: index === 13 ? 1040 : date === '2026-12-17' && index === 22 ? 1015 : Math.max(open, close) + 6, low: index === 5 ? 970 : Math.min(open, close) - 5, close };
  }));
  const current = [[1000, 1004, 990, 995], [995, 998, 965, 980], [980, 990, 975, 986], [986, 995, 980, 990], ...extra];
  bars.push(...current.map(([open, high, low, close], index) => ({ time: at('2026-12-18', '09:15') / 1000 + index * 900, open, high, low, close })));
  return bearish ? bars.map(bar => ({ ...bar, open: 2000 - bar.open, high: 2000 - bar.low, low: 2000 - bar.high, close: 2000 - bar.close })) : bars;
}

function pivotFixture(side = 'SSL') {
  const bars = [
    candle('2026-12-18', '09:15', 101, 104, 100, 102),
    candle('2026-12-18', '09:30', 102, 103, 95, 97),
    candle('2026-12-18', '09:45', 97, 104, 96, 102),
  ];
  return side === 'SSL' ? bars : bars.map(bar => ({ ...bar, open: 200 - bar.open, high: 200 - bar.low, low: 200 - bar.high, close: 200 - bar.close }));
}

test('publishes a deterministic JSON-safe independent nine-frame contract without fabricating liquidity', () => {
  const asOf = at('2026-12-18', '12:00');
  const result = analyzeLiquidityMarkets({ TEST: {} }, asOf);
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.asOf, asOf);
  assert.equal(result.timeZone, 'Asia/Kolkata');
  assert.deepEqual(result.markets.TEST.frames.map(frame => frame.timeframe), ['MN', 'W', 'D', '4H', '3H', '2H', '1H', '30M', '15M']);
  assert.ok(result.markets.TEST.frames.every(frame => frame.state === 'NO_LIQUIDITY'));
  assert.equal(result.markets.TEST.bias.direction, 'neutral');
  assert.equal(result.markets.TEST.decision.action, 'WAIT');
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  assert.deepEqual(result, analyzeLiquidityMarkets({ TEST: {} }, asOf));
});

test('normalizes explicit percentage/ATR research defaults and rejects unsafe options', () => {
  const defaults = normalizeLiquidityOptions();
  assert.equal(defaults.equalityTolerancePercent, 0.08);
  assert.equal(defaults.entryStart, '09:15');
  assert.equal(defaults.entryEnd, '15:30');
  assert.equal(defaults.maxEntryAgeMinutes, 30);
  assert.equal(normalizeLiquidityOptions({ entryStart: '10:00', entryEnd: '14:45' }).entryEnd, '14:45');
  for (const options of [{ equalityTolerancePercent: 0.049 }, { equalityTolerancePercent: 0.121 }, { pivotRight: 0 }, { pivotLeft: 1.5 }, { displacementAtr: 0, displacementPercent: 0 }, { stopBufferAtr: 0, stopBufferPercent: 0 }, { entryStart: '08:00' }, { entryEnd: '16:00' }, { entryStart: '12:00', entryEnd: '11:00' }, { entryStart: '9:15' }, { maxFreshnessMinutes: Infinity }, { unknown: 1 }, { constructor: 1 }, { toString: 1 }]) assert.throws(() => normalizeLiquidityOptions(options));
  defaults.entryStart = '11:00';
  assert.equal(normalizeLiquidityOptions().entryStart, '09:15');
});

test('requires both confirmed pivot sides and later displacement before registering a pool', () => {
  const bars = [
    candle('2026-12-18', '09:15', 101, 103, 100, 101),
    candle('2026-12-18', '09:30', 100, 102, 95, 97),
    candle('2026-12-18', '09:45', 97, 100, 96, 98),
    candle('2026-12-18', '10:00', 98, 106, 97, 105),
  ];
  const options = { displacementAtr: 0, displacementPercent: 10 };
  assert.equal(run(bars, at('2026-12-18', '09:45'), options).levels.length, 0);
  assert.equal(run(bars, at('2026-12-18', '10:00'), options).levels.length, 0);
  const full = run(bars, at('2026-12-18', '10:15'), options);
  const low = full.levels.find(level => level.timeframe === '15M' && level.side === 'SSL');
  assert.ok(low);
  assert.equal(low.price, 95);
  assert.equal(low.registeredAt, at('2026-12-18', '10:15'));
  assert.equal(low.state, 'RESTING');
  assert.equal(low.pivotTimes[0], at('2026-12-18', '09:30'));
});

test('manual parser accepts explicit-zone ISO or seconds, reports bad lines, and never fabricates candles', () => {
  const result = parseManualOHLC('time,open,high,low,close\n2026-12-18T09:15:00+05:30,100,102,98,101\n1797566700 101 103 100 102\n2026-12-18T09:15:00,100,102,98,101\n1797566700000,100,102,98,101\n1,100,99,98,100\n# comment');
  assert.equal(result.candles.length, 2);
  assert.equal(result.candles[0].time, at('2026-12-18', '09:15') / 1000);
  assert.deepEqual(result.errors.map(error => error.line), [4, 5, 6]);
  assert.deepEqual(parseManualOHLC(''), { candles: [], errors: [] });
});

test('sweep and own-frame reclaim consumes a level once; mirrored high/low traps use no CRT boundary rule', () => {
  for (const side of ['SSL', 'BSL']) {
    const bars = pivotFixture(side);
    const values = side === 'SSL' ? [102, 120, 94, 103] : [98, 106, 80, 97];
    bars.push(candle('2026-12-18', '10:00', ...values));
    const market = run(bars, at('2026-12-18', '10:15'), loose);
    const level = market.levels.find(item => item.timeframe === '15M' && item.side === side && item.pivotTimes[0] === at('2026-12-18', '09:30'));
    assert.equal(level.state, 'TRAP_CONFIRMED');
    assert.deepEqual(level.events.map(event => event.type), ['registered', 'swept', 'trap-confirmed']);
    assert.equal(level.sweptAt, at('2026-12-18', '10:15'));
    const setup = market.setups.find(item => item.levelId === level.id);
    assert.equal(setup.confirmedAt, at('2026-12-18', '10:15'));
    assert.equal(setup.entryReference, values[3]);
    assert.equal(setup.entryKind, 'confirmation-close-plan-not-fill');
    assert.equal(setup.label, side === 'SSL' ? 'BUY_BELOW_LOW' : 'SELL_ABOVE_HIGH');
    assert.ok(setup.blockers.includes('bias'), '15M-only evidence never creates higher-timeframe bias');
    assert.equal(setup.eligible, false);
  }
});

test('strict close acceptance invalidates while an exact boundary close is not acceptance', () => {
  const bars = pivotFixture();
  bars.push(candle('2026-12-18', '10:00', 102, 103, 94, 95));
  const exact = run(bars, at('2026-12-18', '10:15'), loose);
  const id = exact.levels.find(item => item.timeframe === '15M' && item.side === 'SSL').id;
  assert.equal(exact.levels.find(item => item.id === id).state, 'SWEPT');
  const invalid = run([...bars, candle('2026-12-18', '10:15', 95, 96, 93, 94)], at('2026-12-18', '10:30'), loose);
  assert.equal(invalid.levels.find(item => item.id === id).state, 'INVALIDATED');
  assert.equal(invalid.levels.find(item => item.id === id).reason, 'own-timeframe-acceptance-through-pool');
  assert.equal(invalid.setups.find(item => item.levelId === id).status, 'invalidated');
});

test('an assigned objective is consumed on exact touch and cannot remain a clean target or be reissued', () => {
  for (const bearish of [false, true]) {
    const before = run(entryFixture(bearish), at('2026-12-18', '10:15'));
    const plan = before.setups.find(item => item.eligible);
    assert.ok(plan);
    const target = plan.targets.find(item => item.role === 'TP1');
    const touched = run(entryFixture(bearish, [[990, 1015, 985, 1010]]), at('2026-12-18', '10:30'));
    const level = touched.levels.find(item => item.id === target.levelId);
    assert.equal(touched.setups.find(item => item.id === plan.id).tp1TouchedAt, at('2026-12-18', '10:30'));
    assert.equal(level.state, 'RESTING', 'a touch alone is not a fabricated sweep');
    assert.equal(level.objectiveConsumedAt, at('2026-12-18', '10:30'));
    assert.equal(touched.bias.contributors.some(item => item.targetLevelId === level.id), false);
    const sweptLater = run(entryFixture(bearish, [[990, 1015, 985, 1010], [1010, 1016, 1005, 1010]]), at('2026-12-18', '10:45'));
    assert.equal(sweptLater.levels.find(item => item.id === level.id).state, 'TRAP_CONFIRMED', 'a used objective can still be the source of a later observed opposite trap');
    assert.deepEqual(sweptLater.setups.find(item => item.id === plan.id).targets, plan.targets, 'original targets remain immutable');
  }
});

test('matrix coordinates come from clean liquidity, not counts or consumed objectives', () => {
  const market = run(entryFixture(), at('2026-12-18', '10:15'));
  const row = frame(market, '30M');
  const cleanBSL = market.levels.filter(item => item.timeframe === '30M' && item.side === 'BSL' && item.state === 'RESTING' && item.objectiveConsumedAt === null && item.zoneLow > market.lastPrice).sort((a, b) => a.zoneLow - b.zoneLow)[0];
  assert.equal(row.nearestBSL?.price, cleanBSL?.zoneLow);
  assert.ok(['bullish', 'bearish', 'conflicted', 'neutral'].includes(row.bias));
  const touched = run(entryFixture(false, [[990, 1015, 985, 1010]]), at('2026-12-18', '10:30'));
  assert.notEqual(frame(touched, '30M').nearestBSL?.levelId, cleanBSL.id);
});

test('opening through a pool is invalidation, never an assumed sweep or gap fill', () => {
  const market = run([...pivotFixture(), candle('2026-12-18', '10:00', 94, 103, 93, 102)], at('2026-12-18', '10:15'), loose);
  const level = market.levels.find(item => item.timeframe === '15M' && item.side === 'SSL');
  assert.equal(level.state, 'INVALIDATED');
  assert.equal(level.reason, 'unobserved-gap-through-pool');
  assert.equal(level.sweptAt, null);
  assert.equal(market.setups.some(item => item.levelId === level.id), false);
});

test('bullish and bearish plans require HTF bias, a 15M reclaim, and distinct actual nearest internal/external pools', () => {
  for (const bearish of [false, true]) {
    const market = run(entryFixture(bearish), at('2026-12-18', '10:15'));
    assert.equal(market.bias.direction, bearish ? 'bearish' : 'bullish');
    assert.equal(market.bias.timeframe, '1H');
    assert.equal(market.decision.action, bearish ? 'SELL' : 'BUY');
    const setup = market.setups.find(item => item.id === market.decision.setupId);
    assert.equal(setup.timeframe, '1H');
    assert.equal(setup.entryReference, bearish ? 1010 : 990);
    assert.equal(setup.sweepExtreme, bearish ? 1035 : 965);
    assert.ok(bearish ? setup.stop > 1035 : setup.stop < 965);
    assert.deepEqual(setup.targets.map(target => [target.role, target.timeframe, target.price]), [['TP1', '30M', bearish ? 985 : 1015], ['TP2', '2H', bearish ? 960 : 1040]]);
    assert.ok(setup.targets.every(target => market.levels.find(level => level.id === target.levelId)?.state === 'RESTING'));
    assert.ok(setup.checklist.every(check => check.passed));
    assert.equal(setup.eligible, true);
    const management = market.management.find(item => item.setupId === setup.id);
    assert.equal(management.breakeven.status, 'locked');
    assert.equal(management.breakeven.stop, null);
    assert.equal(management.executed, false);
  }
});

test('clusters respected equal pivots causally within tolerance and never reissues a consumed zone', () => {
  for (const bearish of [false, true]) {
    let bars = [...pivotFixture(),
      candle('2026-12-18', '10:00', 102, 104, 95.04, 102),
      candle('2026-12-18', '10:15', 102, 104, 96, 102),
      candle('2026-12-18', '10:30', 102, 104, 94, 102),
      candle('2026-12-18', '10:45', 102, 104, 96, 102),
      candle('2026-12-18', '11:00', 102, 104, 95.02, 102),
      candle('2026-12-18', '11:15', 102, 104, 96, 102),
    ];
    if (bearish) bars = bars.map(bar => ({ ...bar, open: 200 - bar.open, high: 200 - bar.low, low: 200 - bar.high, close: 200 - bar.close }));
    const early = run(bars, at('2026-12-18', '10:00'), loose);
    const initial = early.levels.find(level => level.timeframe === '15M' && level.side === (bearish ? 'BSL' : 'SSL'));
    assert.equal(initial.kind, 'PIVOT');
    const clustered = run(bars, at('2026-12-18', '10:30'), loose).levels.find(level => level.id === initial.id);
    assert.equal(clustered.kind, bearish ? 'EQH' : 'EQL');
    assert.equal(clustered.pivotTimes.length, 2);
    assert.equal(clustered.registeredAt, at('2026-12-18', '10:00'));
    assert.equal(clustered.updatedAt, at('2026-12-18', '10:30'));
    const full = run(bars, at('2026-12-18', '11:30'), loose);
    const consumed = full.levels.find(level => level.id === initial.id);
    assert.equal(consumed.state, 'TRAP_CONFIRMED');
    assert.equal(consumed.pivotTimes.length, 2);
    assert.equal(full.levels.filter(level => level.timeframe === '15M' && level.side === consumed.side && Math.abs(level.price - consumed.price) < 0.1).length, 1);
  }
});

test('aggregates DEPLETED separately from no liquidity and excludes ambiguous dual-side sweeps', () => {
  const bars = [
    candle('2026-12-18', '09:15', 102, 105, 100, 103),
    candle('2026-12-18', '09:30', 103, 110, 101, 104),
    candle('2026-12-18', '09:45', 104, 106, 95, 100),
    candle('2026-12-18', '10:00', 100, 107, 99, 103),
    candle('2026-12-18', '10:15', 103, 111, 94, 103),
  ];
  const market = run(bars, at('2026-12-18', '10:30'), loose);
  assert.equal(frame(market, '15M').state, 'DEPLETED');
  assert.equal(frame(market, 'MN').state, 'NO_LIQUIDITY');
  assert.ok(market.levels.filter(level => level.timeframe === '15M').every(level => level.reason === 'ambiguous-dual-sweep'));
  assert.ok(market.setups.every(setup => !setup.eligible));
  assert.equal(market.decision.action, 'WAIT');
});

test('exact sweep extreme includes all 15M bars through confirmation; entry, buffer, targets and bias then stay immutable', () => {
  for (const bearish of [false, true]) {
    const originalBars = entryFixture(false);
    originalBars.at(-1).low = 960;
    const mirror = bars => bearish ? bars.map(bar => ({ ...bar, open: 2000 - bar.open, high: 2000 - bar.low, low: 2000 - bar.high, close: 2000 - bar.close })) : bars;
    const first = run(mirror(originalBars), at('2026-12-18', '10:15'));
    const original = first.setups.find(setup => setup.id === first.decision.setupId);
    assert.ok(original);
    assert.equal(original.sweepExtreme, bearish ? 1040 : 960);
    assert.equal(original.stop, bearish ? 1040 + original.stopBuffer : 960 - original.stopBuffer);
    const laterBars = [...originalBars, candle('2026-12-18', '10:15', 990, 1007, 980, 1004)];
    const later = run(mirror(laterBars), at('2026-12-18', '10:30')).setups.find(setup => setup.id === original.id);
    for (const key of ['entryReference', 'confirmedAt', 'stop', 'stopBuffer', 'sweepExtreme', 'targets', 'biasAtConfirmation', 'eligibleAtConfirmation']) assert.deepEqual(later[key], original[key], key);
    assert.notEqual(run(mirror(laterBars), at('2026-12-18', '10:30')).lastPrice, original.entryReference);
  }
});

test('TP1 alone and fixed-R movement never unlock BE; later confirmed favorable structure unlocks advisory BE/trailing symmetrically', () => {
  const extra = [[990, 1016, 986, 1010], [1010, 1020, 1005, 1015], [1015, 1018, 1002, 1012], [1012, 1022, 1008, 1018]];
  for (const bearish of [false, true]) {
    const initial = run(entryFixture(bearish), at('2026-12-18', '10:15'));
    const id = initial.decision.setupId;
    const touched = run(entryFixture(bearish, extra), at('2026-12-18', '10:30')).management.find(item => item.setupId === id);
    assert.equal(touched.tp1TouchedAt, at('2026-12-18', '10:30'));
    assert.equal(touched.partial.status, 'consider');
    assert.equal(touched.partial.executed, false);
    assert.equal(touched.breakeven.status, 'locked');
    const unconfirmed = run(entryFixture(bearish, extra), at('2026-12-18', '11:00')).management.find(item => item.setupId === id);
    assert.equal(unconfirmed.breakeven.status, 'locked');
    const confirmed = run(entryFixture(bearish, extra), at('2026-12-18', '11:15')).management.find(item => item.setupId === id);
    assert.equal(confirmed.breakeven.status, 'available');
    assert.equal(confirmed.breakeven.stop, bearish ? 1010 : 990);
    assert.equal(confirmed.breakeven.pivot.price, bearish ? 998 : 1002);
    assert.equal(confirmed.breakeven.pivot.confirmedAt, at('2026-12-18', '11:15'));
    assert.equal(confirmed.trailing.status, 'available');
    assert.ok(bearish ? confirmed.trailing.stop < 998 + 5 : confirmed.trailing.stop > 1002 - 5);
    assert.equal(confirmed.executed, false);
    assert.equal(confirmed.positionKnown, false);
  }
});

test('old confirmations expire permanently, freshness and configurable execution windows never revive them', () => {
  const bars = entryFixture();
  const original = run(bars, at('2026-12-18', '10:15'));
  const id = original.decision.setupId;
  const stale = run(bars, at('2026-12-18', '10:46'));
  assert.equal(stale.decision.action, 'WAIT');
  assert.equal(stale.dataQuality.stale, true);
  assert.ok(stale.setups.find(setup => setup.id === id).blockers.includes('stale-15M-data'));
  const expired = run(bars, at('2026-12-21', '10:15'));
  assert.equal(expired.setups.find(setup => setup.id === id).status, 'expired');
  assert.equal(expired.decision.action, 'WAIT');
  assert.equal(expired.management.find(item => item.setupId === id).breakeven.status, 'historical-only');
  assert.ok(expired.levels.some(level => level.state === 'RESTING'), 'pool lifetime is separate from entry session expiry');
  const narrowed = run(bars, at('2026-12-18', '10:15'), { entryStart: '10:30', entryEnd: '14:45' });
  assert.equal(narrowed.decision.action, 'WAIT');
  assert.ok(narrowed.setups.some(setup => setup.confirmationBlockers.includes('window')));
  assert.equal(frame(narrowed, '1H').confirmedBars.at(-1).time, at('2026-12-18', '09:15'));
  const atCutoff = run(bars, at('2026-12-18', '15:30'));
  assert.ok(atCutoff.setups.every(setup => setup.status === 'expired' || setup.status === 'invalidated'));
});

test('higher-timeframe held sweeps ignore intraframe wick breaks until their own close accepts through the pool', () => {
  const initial = run(entryFixture(), at('2026-12-18', '10:15'));
  const id = initial.bias.sourceLevelId;
  const bars = entryFixture(false, [[990, 1005, 960, 980], [980, 990, 975, 985], [985, 995, 972, 980], [980, 990, 965, 969]]);
  const wick = run(bars, at('2026-12-18', '10:30'));
  assert.equal(wick.levels.find(level => level.id === id).state, 'TRAP_CONFIRMED');
  const close = run(bars, at('2026-12-18', '11:15'));
  assert.equal(close.levels.find(level => level.id === id).state, 'INVALIDATED');
  assert.equal(close.levels.find(level => level.id === id).invalidatedAt, at('2026-12-18', '11:15'));
});

test('unresolved opposing held HTF evidence exposes CONFLICTED and never falls back to a lower-frame signal', () => {
  const bars = entryFixture(false, [[990, 1016, 986, 1010], [1010, 1014, 1000, 1010]]);
  assert.equal(run(bars, at('2026-12-18', '10:30')).bias.direction, 'bullish', 'unfinished 30M candle is not a confirmed bearish sweep');
  const market = run(bars, at('2026-12-18', '10:45'));
  assert.equal(market.bias.direction, 'conflicted');
  assert.equal(market.bias.timeframe, '1H');
  assert.ok(market.bias.contributors.some(item => item.direction === 'bullish' && item.timeframe === '1H'));
  assert.ok(market.bias.contributors.some(item => item.direction === 'bearish' && item.timeframe === '30M'));
  assert.equal(market.decision.action, 'WAIT');
  assert.ok(market.setups.every(setup => !setup.eligible));
});

test('missing observations, conflicting duplicates and unclosed future OHLC never produce an eligible or retroactive plan', () => {
  const bars = entryFixture();
  const saved = structuredClone(bars);
  const good = run(bars, at('2026-12-18', '10:15'));
  const missing = run(bars.filter(bar => bar.time !== at('2026-12-18', '09:45') / 1000), at('2026-12-18', '10:15'));
  assert.equal(missing.dataQuality.missingCurrentSessionBars, 1);
  assert.equal(missing.decision.action, 'WAIT');
  assert.equal(frame(missing, '1H').confirmedBars.some(bar => bar.time === at('2026-12-18', '09:15')), false);
  const conflicted = run([...bars, { ...bars.at(-1), close: 989 }], at('2026-12-18', '10:15'));
  assert.equal(conflicted.decision.action, 'WAIT');
  assert.match(conflicted.limitations.join(' '), /conflicting duplicate/);
  const future = run([...bars, candle('2026-12-18', '10:15', 990, 100000, 1, 1000)], at('2026-12-18', '10:20'));
  assert.deepEqual(future.levels, good.levels);
  assert.deepEqual(future.setups.map(setup => [setup.id, setup.entryReference, setup.stop, setup.targets]), good.setups.map(setup => [setup.id, setup.entryReference, setup.stop, setup.targets]));
  assert.equal(future.lastPrice, 990);
  assert.deepEqual(bars, saved);
});

test('a missing real objective blocks entry rather than creating an arbitrary R target', () => {
  const bars = entryFixture();
  const altered = bars.map(bar => {
    const minute = (bar.time - at('2026-12-17', '09:15') / 1000) / 900;
    return minute === 22 ? { ...bar, high: 1009 } : bar;
  });
  const market = run(altered, at('2026-12-18', '10:15'));
  assert.equal(market.decision.action, 'WAIT');
  assert.ok(market.setups.filter(setup => setup.confirmedAt).every(setup => setup.blockers.includes('target-order')));
  assert.ok(market.setups.flatMap(setup => setup.targets).every(target => market.levels.some(level => level.id === target.levelId && level.price === target.price)));
});

test('strict OHLC validation excludes non-positive, malformed, off-grid and millisecond input bars', () => {
  const bad = [candle('2026-12-18', '09:15', 0, 1, -1, 0), candle('2026-12-18', '09:30', 100, 99, 98, 100), candle('2026-12-18', '09:46', 100, 102, 98, 101), { time: at('2026-12-18', '10:00'), open: 100, high: 102, low: 98, close: 101 }];
  const market = run(bad, at('2026-12-18', '10:15'));
  assert.equal(market.candles.length, 0);
  assert.equal(market.decision.action, 'WAIT');
  assert.equal(market.dataQuality.status, 'empty');
  assert.ok(market.levels.length === 0);
});

test('all nine fixed-session frames are causal and price-mirrored, including calendar MN/W/D aggregates', () => {
  const daily = [];
  for (let time = at('2026-04-01', '00:00'), n = 0; time < at('2026-12-18', '00:00'); time += 86400000, n++) {
    const day = new Date(time + 330 * 60000).getUTCDay();
    if (day === 0 || day === 6) continue;
    const month = new Date(time + 330 * 60000).getUTCMonth();
    const high = time === at('2026-07-15', '00:00') ? 1170 : [1080, 1070, 1090, 1150, 1100, 1120, 1110, 1130, 1090][month - 3] + n % 5;
    const low = [960, 900, 950, 940, 930, 920, 910, 900, 880][month - 3] - n % 5;
    daily.push({ time: time / 1000, open: 1000, high, low, close: 1000 });
  }
  const bullish = run(entryFixture(), at('2026-12-18', '10:15'), {}, daily);
  const mirroredDaily = daily.map(bar => ({ ...bar, open: 2000 - bar.open, high: 2000 - bar.low, low: 2000 - bar.high, close: 2000 - bar.close }));
  const bearish = run(entryFixture(true), at('2026-12-18', '10:15'), {}, mirroredDaily);
  for (const name of ['MN', 'W', 'D', '4H', '3H', '2H', '1H', '30M', '15M']) {
    const a = frame(bullish, name), b = frame(bearish, name);
    assert.ok(a.confirmedBars.length > 0, name);
    assert.equal(a.confirmedBars.length, b.confirmedBars.length, name);
    assert.ok(a.confirmedBars.every(bar => bar.endTime <= at('2026-12-18', '10:15')), name);
    for (let i = 0; i < a.confirmedBars.length; i++) {
      assert.equal(a.confirmedBars[i].high, 2000 - b.confirmedBars[i].low, name);
      assert.equal(a.confirmedBars[i].low, 2000 - b.confirmedBars[i].high, name);
    }
    assert.equal(a.restingBSL, b.restingSSL, name);
    assert.equal(a.restingSSL, b.restingBSL, name);
  }
  assert.ok(bullish.levels.some(level => level.timeframe === 'MN'));
  assert.ok(bullish.levels.some(level => level.timeframe === 'W'));
  assert.ok(bullish.levels.some(level => level.timeframe === 'D'));
});

test('daily evidence of a breach hidden inside missing 15M data cannot remain a clean resting target', () => {
  const bars = entryFixture();
  const initial = run(bars, at('2026-12-18', '10:15'));
  const targetId = initial.setups.find(setup => setup.id === initial.decision.setupId).targets.find(target => target.role === 'TP2').levelId;
  const partial = [...bars, candle('2026-12-21', '09:15', 1000, 1005, 995, 1000)];
  const daily = [candle('2026-12-21', '00:00', 1000, 1050, 980, 1000)];
  const after = run(partial, at('2026-12-21'), {}, daily);
  assert.equal(after.levels.find(level => level.id === targetId).state, 'INVALIDATED');
  assert.equal(after.levels.find(level => level.id === targetId).reason, 'unobserved-incomplete-session-crossing');
  assert.equal(after.levels.find(level => level.id === targetId).sweptAt, null);
});

test('fresh bars do not turn an aged confirmation plan back into a current entry', () => {
  const extra = [[990, 1001, 985, 995], [995, 1002, 990, 998], [998, 1004, 992, 1000]];
  const initial = run(entryFixture(), at('2026-12-18', '10:15'));
  const later = run(entryFixture(false, extra), at('2026-12-18', '11:00'));
  const setup = later.setups.find(item => item.id === initial.decision.setupId);
  assert.equal(later.dataQuality.stale, false);
  assert.equal(setup.eligible, false);
  assert.ok(setup.blockers.includes('stale-confirmation'));
  assert.equal(setup.entryReference, 990);
  const independentTtl = run(entryFixture(false, extra), at('2026-12-18', '10:45'), { maxEntryAgeMinutes: 15, maxFreshnessMinutes: 120 });
  assert.equal(independentTtl.dataQuality.stale, false);
  assert.ok(independentTtl.setups.find(item => item.id === initial.decision.setupId).blockers.includes('stale-confirmation'));
});

test('clustered destination targets use the first zone edge reached, not its farther sweep boundary', () => {
  const bars = entryFixture().map(bar => {
    if (bar.time === at('2026-12-17', '14:15') / 1000) return { ...bar, high: 1015 };
    if (bar.time === at('2026-12-17', '14:45') / 1000) return { ...bar, high: 1009 };
    if (bar.time === at('2026-12-18', '09:15') / 1000) return { ...bar, high: 1014.5 };
    return bar;
  });
  const market = run(bars, at('2026-12-18', '10:15'));
  const setup = market.setups.find(item => item.id === market.decision.setupId);
  assert.ok(setup);
  const tp1 = setup.targets.find(target => target.role === 'TP1');
  const pool = market.levels.find(level => level.id === tp1.levelId);
  assert.equal(pool.kind, 'EQH');
  assert.equal(pool.zoneLow, 1014.5);
  assert.equal(pool.zoneHigh, 1015);
  assert.equal(tp1.price, 1014.5);
});

test('the closing 15:15-15:30 candle still observes existing objectives before the plan becomes historical', () => {
  const extra = Array.from({ length: 21 }, (_, index) => index === 20 ? [990, 1045, 980, 1040] : [990, 1000, 980, 990]);
  const first = run(entryFixture(), at('2026-12-18', '10:15'));
  const last = run(entryFixture(false, extra), at('2026-12-18'));
  const setup = last.setups.find(item => item.id === first.decision.setupId);
  assert.equal(setup.tp1TouchedAt, at('2026-12-18'));
  assert.equal(setup.tp2TouchedAt, at('2026-12-18'));
  assert.ok(setup.exitReasons.includes('external-TP2-observed'));
  assert.equal(setup.eligible, false);
  assert.equal(last.management.find(item => item.setupId === setup.id).breakeven.status, 'historical-only');
});

test('a shortened session tail can consume a prospective HTF pivot before its next-session registration', () => {
  const prior = Array.from({ length: 25 }, (_, index) => ({ time: at('2026-12-17', '09:15') / 1000 + index * 900, open: 100, high: index === 24 ? 111 : index >= 20 ? 110 : 102, low: 98, close: 100 }));
  const next = Array.from({ length: 4 }, (_, index) => ({ time: at('2026-12-18', '09:15') / 1000 + index * 900, open: 100, high: 102, low: 98, close: 100 }));
  for (const bearish of [false, true]) {
    const bars = [...prior, ...next].map(bar => bearish ? { ...bar, open: 200 - bar.open, high: 200 - bar.low, low: 200 - bar.high, close: 200 - bar.close } : bar);
    const market = run(bars, at('2026-12-18', '10:15'), loose);
    assert.equal(market.levels.some(level => level.timeframe === '1H' && level.side === (bearish ? 'SSL' : 'BSL') && level.price === (bearish ? 90 : 110)), false);
  }
});

test('hidden crossings on the registration day and contradictory complete sessions both quarantine intraday targets', () => {
  const bars = entryFixture();
  const initial = run(bars, at('2026-12-18', '10:15'));
  const id = initial.setups.find(setup => setup.id === initial.decision.setupId).targets.find(target => target.role === 'TP2').levelId;
  const registeredAt = initial.levels.find(level => level.id === id).registeredAt;
  const date = new Date(registeredAt + 330 * 60000).toISOString().slice(0, 10);
  const daily = [candle(date, '00:00', 1000, 1050, 970, 1000)];
  for (const missing of [false, true]) {
    const input = missing ? bars.filter(bar => bar.time !== registeredAt / 1000) : bars;
    const market = run(input, at('2026-12-18', '10:15'), {}, daily);
    assert.equal(market.levels.find(level => level.id === id).state, 'INVALIDATED');
    assert.equal(market.decision.action, 'WAIT');
    assert.ok(market.bias.contributors.every(item => item.targetLevelId !== id));
  }
});

test('a prospective pivot cannot register after a daily-proven hidden tail breach', () => {
  const prior = Array.from({ length: 24 }, (_, index) => ({ time: at('2026-12-17', '09:15') / 1000 + index * 900, open: 100, high: index >= 20 ? 110 : 102, low: 98, close: 100 }));
  const next = Array.from({ length: 4 }, (_, index) => ({ time: at('2026-12-18', '09:15') / 1000 + index * 900, open: 100, high: 102, low: 98, close: 100 }));
  const market = run([...prior, ...next], at('2026-12-18', '10:15'), loose, [candle('2026-12-17', '00:00', 100, 111, 98, 100)]);
  assert.equal(market.levels.some(level => level.timeframe === '1H' && level.side === 'BSL' && level.price === 110), false);
});
