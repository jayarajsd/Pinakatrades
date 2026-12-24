import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeTandemMarkets, normalizeTandemOptions, TANDEM_SYMBOLS } from '../shared/tandemEngine.ts';
import { generateTandemSimulation, TANDEM_SIMULATION_SCENARIOS, TANDEM_SIMULATION_MAX_STEP } from '../shared/tandem-simulation.ts';

const at = (clock, date = '2026-12-18') => Date.parse(`${date}T${clock}:00+05:30`);
const MINUTE = 60_000;
const run = (fixture, options = {}, asOf = fixture.asOf) => analyzeTandemMarkets(fixture.markets, asOf, options);
const fixture = (scenario = 'aligned-bullish', step = 0) => generateTandemSimulation(scenario, step);
const rows = (input, name) => input.markets[TANDEM_SYMBOLS[name]].intraday;
const frame = (result, name, size) => result.markets[TANDEM_SYMBOLS[name]].frames.find(item => item.timeframe === `${size}M`).confirmedBars;
const replace = (input, name, clock, values) => Object.assign(rows(input, name).find(row => row.time === at(clock) / 1_000), values);

test('missing inputs produce an explained WAIT and JSON-safe deterministic output', () => {
  const result = analyzeTandemMarkets({}, at('10:00'));
  assert.equal(result.decision.action, 'WAIT');
  assert.equal(Object.keys(result.markets).length, 5);
  assert.equal(result.setups.length, 0);
  assert.ok(result.decision.reasons.length);
  assert.deepEqual(result, JSON.parse(JSON.stringify(result)));
  assert.deepEqual(result, analyzeTandemMarkets({}, at('10:00')));
  assert.equal(normalizeTandemOptions().syncBars, 0);
  assert.equal(TANDEM_SYMBOLS.sensex, 'BSE:SENSEX-INDEX');
});

for (const [scenario, action, direction] of [['aligned-bullish', 'BUY', 'bullish'], ['aligned-bearish', 'SELL', 'bearish']]) {
  test(`${scenario} is a genuine deterministic eligible engine fixture`, () => {
    const input = fixture(scenario), original = structuredClone(input);
    const result = run(input);
    assert.equal(result.decision.action, action);
    assert.equal(result.decision.stage, 'ENTRY_READY');
    const setup = result.setups.find(item => item.eligible);
    assert.ok(setup);
    assert.equal(setup.direction, direction);
    assert.equal(setup.pairedAt, at('09:35'));
    assert.equal(setup.triggerTime, at('09:36'));
    assert.equal(setup.confirmations.nifty.level.type, direction === 'bullish' ? 'ORH' : 'ORL');
    assert.equal(setup.confirmations.nifty.time, setup.confirmations.bank.time);
    assert.ok(setup.banks.every(bank => bank.passed && bank.volume.status === 'rising'));
    assert.ok(setup.plan.rr >= result.options.minRR);
    assert.equal(setup.plan.analyticalOnly, true);
    assert.equal(setup.plan.executed, false);
    assert.ok(setup.plan.targets.every(target => target.knownAt <= setup.pairedAt));
    assert.deepEqual(input, original);
    assert.deepEqual(result, run(input));
    assert.deepEqual(result, JSON.parse(JSON.stringify(result)));
    assert.equal(Object.hasOwn(input, 'decision'), false);
  });
}

test('simulation contract has bounded deterministic raw scenarios and permanent divergence', () => {
  assert.deepEqual(TANDEM_SIMULATION_SCENARIOS, ['aligned-bullish', 'aligned-bearish', 'lagging', 'divergence']);
  for (const scenario of TANDEM_SIMULATION_SCENARIOS) {
    assert.deepEqual(fixture(scenario), fixture(scenario));
    assert.equal(Object.keys(fixture(scenario).markets).length, 5);
    assert.equal(fixture(scenario).source, 'SIMULATED');
  }
  assert.equal(run(fixture('lagging')).decision.action, 'WAIT');
  const cancelled = run(fixture('divergence'));
  assert.equal(cancelled.decision.action, 'WAIT');
  assert.match(cancelled.decision.reasons.join(' '), /Hard divergence/);
  const recovered = run(fixture('divergence', 1));
  assert.equal(recovered.decision.action, 'WAIT');
  assert.equal(recovered.setups[0].id, cancelled.setups[0].id);
  assert.equal(recovered.setups[0].endedAt, at('09:36'));
  assert.equal(recovered.setups[0].plan, null);
  assert.equal(fixture('aligned-bullish', TANDEM_SIMULATION_MAX_STEP).asOf, at('09:56'));
  for (const value of [-1, 0.5, NaN, 21]) assert.throws(() => fixture('aligned-bullish', value), RangeError);
  assert.throws(() => fixture('invented'), RangeError);
});

test('Sensex execution must be closed strictly after the NSE pair, never the pair candle', () => {
  const input = fixture();
  const before = run(input, {}, at('09:34'));
  assert.equal(before.setups.length, 0);
  const paired = run(input, {}, at('09:35'));
  assert.equal(paired.decision.action, 'WAIT');
  assert.equal(paired.decision.stage, 'AWAITING_SENSEX');
  assert.equal(paired.setups[0].plan, null);
  assert.equal(paired.setups[0].breakoutAt, null);
  assert.equal(run(input, {}, at('09:36') - 1).plan, null);
  assert.equal(run(input).plan.time, at('09:36'));
});

test('all timeframes use exact complete contiguous constituents anchored at 09:15 IST', () => {
  const input = fixture('aligned-bullish', 20), result = run(input);
  for (const size of [1, 3, 5, 15, 30]) {
    const bars = frame(result, 'sensex', size);
    assert.equal(bars.length, Math.floor(41 / size));
    for (const bar of bars) {
      assert.equal((bar.time - at('09:15')) % (size * MINUTE), 0);
      assert.equal(bar.endTime - bar.time, size * MINUTE);
      assert.ok(bar.endTime <= input.asOf);
      const parts = rows(input, 'sensex').filter(row => row.time * 1_000 >= bar.time && row.time * 1_000 < bar.endTime);
      assert.equal(parts.length, size);
      assert.equal(bar.open, parts[0].open);
      assert.equal(bar.close, parts.at(-1).close);
      assert.equal(bar.high, Math.max(...parts.map(part => part.high)));
      assert.equal(bar.low, Math.min(...parts.map(part => part.low)));
    }
  }
  rows(input, 'sensex').splice(1, 1);
  const gap = run(input);
  for (const size of [3, 5, 15, 30]) assert.ok(!frame(gap, 'sensex', size).some(bar => bar.time === at('09:15')));
  assert.equal(gap.markets[TANDEM_SYMBOLS.sensex].dataQuality.missingCurrentMinutes, 1);
  assert.equal(gap.decision.action, 'WAIT');
});

test('future candles and future daily extremes cannot alter a prefix replay', () => {
  const input = fixture('aligned-bullish', 20);
  const result = run(input, {}, at('09:36'));
  const prefix = structuredClone(input);
  for (const market of Object.values(prefix.markets)) market.intraday = market.intraday.filter(row => (row.time + 60) * 1_000 <= at('09:36'));
  assert.deepEqual(result, run(prefix, {}, at('09:36')));
  for (const market of Object.values(input.markets)) {
    market.daily.push({ time: at('09:15') / 1_000, open: 1_000, high: 1_000_000, low: 1, close: 1_000 });
    market.intraday.push({ time: at('10:00') / 1_000, open: 1_000, high: 1_000_000, low: 1, close: 1_000 });
  }
  assert.deepEqual(result, run(input, {}, at('09:36')));
});

test('a known future timestamp is ignored even if its future OHLC is malformed', () => {
  const input = fixture(), expected = run(input);
  rows(input, 'sensex').push({ time: at('10:00') / 1_000, open: -1, high: 1, low: -2, close: 0 });
  input.markets[TANDEM_SYMBOLS.nifty].daily.push({ time: at('09:15') / 1_000, open: -1, high: 1, low: -2, close: 0 });
  assert.deepEqual(run(input), expected);
});

test('actual stock volume is preserved and aggregated, while fake index volume is omitted', () => {
  const input = fixture();
  for (const name of ['nifty', 'bank', 'sensex']) for (const row of rows(input, name)) row.volume = 123_456;
  const result = run(input, { requireStockVolume: true });
  assert.equal(result.decision.action, 'BUY');
  for (const name of ['nifty', 'bank', 'sensex']) {
    for (const marketFrame of result.markets[TANDEM_SYMBOLS[name]].frames) assert.ok(marketFrame.confirmedBars.every(bar => !Object.hasOwn(bar, 'volume')));
    assert.ok(result.markets[TANDEM_SYMBOLS[name]].daily.every(bar => !Object.hasOwn(bar, 'volume')));
  }
  for (const bank of result.banks) assert.deepEqual(bank.volume, { status: 'rising', current: 1_000, prior: 500, required: true });
  assert.equal(frame(result, 'hdfc', 5).find(bar => bar.endTime === at('09:35')).volume, 1_000);
});

for (const stock of ['hdfc', 'icici']) {
  test(`${stock} lagging or wrong-way participation blocks an otherwise aligned cohort`, () => {
    for (const wrong of [false, true]) {
      const input = fixture();
      for (const row of rows(input, stock).filter(row => row.time >= at('09:30') / 1_000 && row.time < at('09:35') / 1_000)) {
        const base = stock === 'hdfc' ? 1_000 : 1_400;
        Object.assign(row, { open: base, high: base + 1, low: base - 1, close: wrong ? base - 0.8 : base });
      }
      const result = run(input);
      assert.equal(result.decision.action, 'WAIT');
      assert.equal(result.setups[0].status, 'cancelled');
      const participation = result.banks.find(bank => bank.symbol === TANDEM_SYMBOLS[stock]);
      assert.equal(participation.passed, false);
      assert.match(participation.reasons.join(' '), /directional|relative/);
    }
  });
}

test('missing optional stock volume is disclosed; required, falling, or zero volume fails closed', () => {
  for (const stock of ['hdfc', 'icici']) {
    const missing = fixture();
    for (const row of rows(missing, stock)) delete row.volume;
    assert.equal(run(missing).decision.action, 'BUY');
    const required = run(missing, { requireStockVolume: true });
    assert.equal(required.decision.action, 'WAIT');
    assert.equal(required.banks.find(bank => bank.symbol === TANDEM_SYMBOLS[stock]).volume.status, 'unavailable');
    const falling = fixture();
    for (const row of rows(falling, stock).filter(row => row.time >= at('09:30') / 1_000)) row.volume = 50;
    assert.equal(run(falling).decision.action, 'WAIT');
    assert.equal(run(falling).banks.find(bank => bank.symbol === TANDEM_SYMBOLS[stock]).volume.status, 'not-rising');
    for (const row of rows(falling, stock)) row.volume = 0;
    assert.equal(run(falling, { requireStockVolume: true }).decision.action, 'WAIT');
  }
});

function laggedFixture() {
  const input = fixture('lagging', 5);
  for (const stock of ['hdfc', 'icici']) {
    const scale = stock === 'hdfc' ? 1 : 1.4;
    for (let minute = 0; minute < 5; minute++) {
      const row = rows(input, stock).find(row => row.time === at('09:35') / 1_000 + minute * 60);
      const open = 1_015 + minute * 3;
      Object.assign(row, { open: open * scale, high: (open + 4) * scale, low: (open - 1) * scale, close: (open + 3) * scale, volume: 300 });
    }
  }
  replace(input, 'sensex', '09:40', { open: 80_880, high: 81_680, low: 80_800, close: 81_600 });
  return input;
}

test('pairing requires the same 5M close by default; exactly one bar is explicit tolerance', () => {
  const input = laggedFixture();
  assert.equal(run(input).setups.length, 0);
  const allowed = run(input, { syncBars: 1 });
  assert.equal(allowed.decision.action, 'BUY');
  assert.equal(allowed.setups[0].confirmations.nifty.time, at('09:35'));
  assert.equal(allowed.setups[0].confirmations.bank.time, at('09:40'));
  assert.equal(allowed.plan.time, at('09:41'));
  assert.equal(run(fixture(), { syncBars: 1 }).decision.action, 'BUY');
  const tooLate = fixture('lagging', 10);
  const original = rows(tooLate, 'bank').map(row => ({ ...row }));
  for (const row of rows(tooLate, 'bank').filter(row => row.time >= at('09:35') / 1_000)) {
    const earlier = original.find(part => part.time === row.time - 300);
    Object.assign(row, { open: earlier.open, high: earlier.high, low: earlier.low, close: earlier.close });
  }
  assert.equal(run(tooLate, { syncBars: 1 }).setups.length, 0);
});

test('a tolerated earlier break must hold its fixed level until the later peer close', () => {
  const input = laggedFixture();
  replace(input, 'nifty', '09:35', { open: 25_375, high: 25_400, low: 25_075, close: 25_100 });
  assert.equal(run(input, { syncBars: 1 }).setups.length, 0);
});

test('pairing never matches different level types or opposing directions', () => {
  const different = fixture();
  different.markets[TANDEM_SYMBOLS.bank].daily[0].high = 50_250;
  rows(different, 'bank')[0].high = 51_000;
  assert.equal(run(different).setups.length, 0);
  const opposite = fixture();
  opposite.markets[TANDEM_SYMBOLS.bank] = fixture('aligned-bearish').markets[TANDEM_SYMBOLS.bank];
  assert.equal(run(opposite).setups.length, 0);
});

test('a weak first level-cross cannot be replaced by a later strong catch-up bar', () => {
  const input = fixture('aligned-bullish', 5);
  for (const row of rows(input, 'nifty').filter(row => row.time >= at('09:30') / 1_000 && row.time < at('09:35') / 1_000)) {
    Object.assign(row, { open: 25_000, high: 25_500, low: 24_875, close: 25_150 });
  }
  for (const row of rows(input, 'nifty').filter(row => row.time >= at('09:35') / 1_000)) {
    Object.assign(row, { open: 25_150, high: 25_775, low: 25_125, close: 25_750 });
  }
  const result = run(input, { syncBars: 1 });
  assert.equal(result.setups.length, 0);
  assert.ok(!result.events.some(event => event.type === 'break' && event.symbol === TANDEM_SYMBOLS.nifty));
});

test('3M execution waits for a complete post-pair 09:36-09:39 IST bar', () => {
  const input = fixture('aligned-bullish', 3);
  for (const [clock, open, close] of [['09:36', 80_800, 81_040], ['09:37', 81_040, 81_280], ['09:38', 81_280, 81_520]]) {
    replace(input, 'sensex', clock, { open, close, high: close + 40, low: open - 40 });
  }
  const before = run(input, { executionTimeframe: 3 }, at('09:38'));
  assert.equal(before.plan, null);
  assert.equal(before.setups[0].breakoutAt, null);
  const result = run(input, { executionTimeframe: 3 });
  assert.equal(result.decision.action, 'BUY');
  assert.equal(result.plan.executionTimeframe, '3M');
  assert.equal(result.plan.time, at('09:39'));
  assert.equal(result.plan.entryReference, 81_520);
});

test('retest mode requires a later strong candle touching the frozen execution level', () => {
  const input = fixture('aligned-bullish', 2);
  assert.equal(run(input, { triggerMode: 'retest' }, at('09:36')).plan, null);
  const paired = run(input, { triggerMode: 'retest' }, at('09:36')).setups[0];
  replace(input, 'sensex', '09:36', { open: paired.executionLevel + 8, high: paired.executionLevel + 600, low: paired.executionLevel - 8, close: paired.executionLevel + 560 });
  const result = run(input, { triggerMode: 'retest' }, at('09:37'));
  assert.equal(result.decision.action, 'BUY');
  assert.equal(result.plan.triggerMode, 'retest');
  assert.equal(result.setups[0].breakoutAt, at('09:36'));
  assert.equal(result.plan.time, at('09:37'));
});

test('entry snapshot is immutable through fresh prices, entry TTL and later hard divergence', () => {
  const original = run(fixture());
  const later = fixture('aligned-bullish', 5), result = run(later);
  assert.deepEqual(result.plan, original.plan);
  assert.equal(result.decision.action, 'WAIT');
  assert.equal(result.decision.stage, 'MONITOR');
  assert.equal(result.setups[0].eligibleAtConfirmation, true);
  assert.equal(run(later, {}, at('09:39')).decision.action, 'WAIT');
  const bad = fixture('aligned-bullish', 2);
  replace(bad, 'bank', '09:36', { open: 50_750, high: 50_800, low: 50_150, close: 50_200 });
  const exited = run(bad);
  assert.equal(exited.decision.action, 'WAIT');
  assert.equal(exited.decision.stage, 'EXIT_REQUIRED');
  assert.equal(exited.setups[0].endedAt, at('09:37'));
  assert.deepEqual(exited.plan, original.plan);
  assert.match(exited.decision.reasons.join(' '), /Hard divergence/);
});

test('hard divergence includes exact level equality on a closed candle, not a wick', () => {
  for (const scenario of ['aligned-bullish', 'aligned-bearish']) {
    const initial = run(fixture(scenario)), input = fixture(scenario, 1);
    const level = initial.setups[0].confirmations.nifty.level.price;
    const row = rows(input, 'nifty').at(-1);
    const direction = initial.setups[0].direction;
    const other = direction === 'bullish' ? level + 200 : level - 200;
    Object.assign(row, { open: other, high: Math.max(other, level) + 1, low: Math.min(other, level) - 1, close: other });
    assert.equal(run(input).decision.action, initial.decision.action);
    row.close = level;
    const cancelled = run(input);
    assert.equal(cancelled.decision.action, 'WAIT');
    assert.equal(cancelled.setups[0].status, 'exit-required');
  }
});

test('execution windows are half-open IST entry gates and cannot revive a cohort', () => {
  const input = fixture('aligned-bullish', 5);
  const before = run(input, { executionWindows: [{ start: '09:36', end: '10:00' }] });
  assert.equal(before.plan, null);
  assert.match(before.decision.reasons.join(' '), /Paired confirmation is outside/);
  const atEnd = run(input, { executionWindows: [{ start: '09:30', end: '09:36' }, { start: '09:37', end: '10:00' }] });
  assert.equal(atEnd.plan, null);
  assert.equal(atEnd.setups[0].status, 'expired');
  assert.equal(atEnd.setups[0].endedAt, at('09:36'));
  const ttl = run(input, { maxSetupAgeMinutes: 1 });
  assert.equal(ttl.plan, null);
  assert.equal(ttl.setups[0].endedAt, at('09:36'));
  assert.equal(run(fixture('aligned-bullish', 1), { maxEntryAgeMinutes: 1 }).decision.action, 'WAIT');
});

test('stale, missing, malformed and duplicate source data block actionable eligibility', () => {
  const stale = run(fixture(), {}, at('09:39'));
  assert.equal(stale.decision.action, 'WAIT');
  assert.match(stale.decision.reasons.join(' '), /stale/);
  for (const name of Object.keys(TANDEM_SYMBOLS)) {
    for (const kind of ['gap', 'duplicate', 'malformed', 'unavailable']) {
      const input = fixture();
      if (kind === 'gap') rows(input, name).splice(1, 1);
      if (kind === 'duplicate') rows(input, name).push({ ...rows(input, name)[1], close: rows(input, name)[1].close + 0.1 });
      if (kind === 'malformed') rows(input, name).push({ time: at('09:15') / 1_000, open: -1, high: 1, low: -2, close: 0 });
      if (kind === 'unavailable') input.markets[TANDEM_SYMBOLS[name]].status = 'unavailable';
      const result = run(input);
      assert.equal(result.decision.action, 'WAIT', `${name}/${kind}`);
      assert.equal(result.markets[TANDEM_SYMBOLS[name]].dataQuality.ready, false);
      if (kind === 'duplicate') {
        assert.equal(result.markets[TANDEM_SYMBOLS[name]].dataQuality.duplicateMinutes, 1);
        assert.ok(!frame(result, name, 1).some(bar => bar.time === at('09:16')));
      }
    }
  }
});

test('missing post-confirmation monitoring data permanently cancels before any later recovery', () => {
  const input = fixture('aligned-bullish', 4);
  rows(input, 'icici').splice(20, 1);
  const result = run(input);
  assert.equal(result.setups[0].plan, null);
  assert.equal(result.setups[0].endedAt, at('09:36'));
  assert.match(result.decision.reasons.join(' '), /Missing post-confirmation/);
  assert.equal(result.setups[0].status, 'cancelled');
});

test('stop and target touches before trigger cancel conservatively without an assumed fill', () => {
  for (const kind of ['stop', 'target']) {
    const input = fixture('aligned-bullish', 2), setup = run(input, {}, at('09:35')).setups[0];
    const row = rows(input, 'sensex').find(row => row.time === at('09:35') / 1_000);
    if (kind === 'stop') row.low = setup.structuralStop * 0.99;
    else row.high = setup.targetSnapshot[0].price;
    const result = run(input);
    assert.equal(result.plan, null);
    assert.equal(result.setups[0].status, 'cancelled');
    assert.equal(result.setups[0].endedAt, at('09:36'));
    assert.match(result.decision.reasons.join(' '), kind === 'stop' ? /stop touched/ : /target touched before entry/);
  }
});

test('configured minimum RR cannot manufacture a target or move a structural stop', () => {
  const input = fixture();
  assert.equal(run(input, { minRR: 10 }).plan, null);
  assert.match(run(input, { minRR: 10 }).decision.reasons.join(' '), /minimum RR/);
  const regular = run(input), buffered = run(input, { stopBufferPercent: 0.5 });
  assert.equal(regular.plan.entryReference, buffered.plan.entryReference);
  assert.deepEqual(regular.plan.targets, buffered.plan.targets);
  assert.ok(buffered.plan.stop < regular.plan.stop);
  assert.ok(buffered.plan.risk > regular.plan.risk);
  assert.ok(buffered.plan.rr < regular.plan.rr);
});

test('daily levels use actual previous supplied session, never synthetic calendar subtraction', () => {
  const input = fixture();
  for (const market of Object.values(input.markets)) market.daily[0].time = at('09:15', '2026-12-11') / 1_000;
  const result = run(input);
  assert.equal(result.decision.action, 'BUY');
  for (const market of Object.values(result.markets)) {
    const prior = market.levels.find(level => level.type === 'PDH');
    assert.equal(prior.pivotTime, at('09:15', '2026-12-11'));
    assert.equal(prior.registeredAt, at('09:15'));
  }
  assert.equal(result.session.calendarVerified, false);
  assert.equal(result.session.isOpen, null);
});

test('a contradictory daily extreme cannot advertise an old swing as a clean target', () => {
  const input = fixture();
  const prior = Array.from({ length: 375 }, (_, minute) => ({
    time: (at('09:15', '2026-12-17') + minute * MINUTE) / 1_000,
    open: 80_000, high: minute >= 10 && minute < 15 ? 86_400 : 80_400, low: 79_600, close: 80_000,
  }));
  rows(input, 'sensex').unshift(...prior);
  const result = run(input);
  const swing = result.markets[TANDEM_SYMBOLS.sensex].levels.find(level => level.type === 'SWING_HIGH' && level.timeframe === '5M');
  assert.ok(swing);
  assert.equal(swing.price, 86_400);
  assert.ok(result.setups[0].targetSnapshot.every(target => target.levelId !== swing.id));
});

test('missing historical touch chronology quarantines old targets without inventing a sweep', () => {
  const input = fixture();
  const prior = Array.from({ length: 30 }, (_, minute) => ({
    time: (at('09:15', '2026-12-17') + minute * MINUTE) / 1_000,
    open: 80_000, high: minute >= 10 && minute < 15 ? 86_400 : 80_400, low: 79_600, close: 80_000,
  }));
  rows(input, 'sensex').unshift(...prior);
  const result = run(input);
  assert.ok(result.markets[TANDEM_SYMBOLS.sensex].levels.some(level => level.type === 'SWING_HIGH' && level.timeframe === '5M'));
  assert.ok(result.setups[0].targetSnapshot.every(target => target.price !== 86_400));
  assert.ok(!result.events.some(event => /sweep|fill/.test(event.type)));
});

test('3M and 5M trailing pivots are post-entry causal observations, never stop modifications', () => {
  const input = fixture('aligned-bullish', 20), options = { pivotLeft: 1, pivotRight: 1 };
  const original = run(input, options, at('09:36')).plan;
  for (const row of rows(input, 'sensex').filter(row => row.time >= at('09:36') / 1_000)) {
    let low = row.time < at('09:39') / 1_000 ? 1_020 : row.time < at('09:42') / 1_000 ? 1_015 : 1_020;
    if (row.time >= at('09:45') / 1_000 && row.time < at('09:50') / 1_000) low = 1_010;
    if (row.time >= at('09:50') / 1_000) low = 1_015;
    Object.assign(row, { open: 81_920, high: 82_400, low: low * 80, close: 82_000 });
  }
  const before = run(input, options, at('09:44'));
  assert.ok(!before.setups[0].trailObservations.some(item => item.pivotTime === at('09:39')));
  const result = run(input, options), trails = result.setups[0].trailObservations;
  assert.ok(trails.some(item => item.timeframe === '3M' && item.pivotTime === at('09:39') && item.confirmedAt === at('09:45')));
  assert.ok(trails.some(item => item.timeframe === '5M' && item.pivotTime === at('09:45') && item.confirmedAt === at('09:55')));
  assert.ok(trails.every(item => item.advisoryOnly && item.pivotTime >= original.time && item.confirmedAt > item.pivotTime));
  assert.deepEqual(result.plan, original);
});

test('original session cutoff retires the immutable entry; last-minute objective touches are still observed', () => {
  const input = fixture(), original = run(input).plan;
  for (const name of Object.keys(TANDEM_SYMBOLS)) {
    const last = rows(input, name).at(-1);
    for (let time = at('09:36'); time < at('15:30'); time += MINUTE) {
      rows(input, name).push({ ...last, time: time / 1_000, open: last.close, high: last.close + 1, low: last.close - 1, close: last.close });
    }
  }
  const result = run(input, {}, at('15:30'));
  assert.deepEqual(result.plan, original);
  assert.equal(result.setups[0].status, 'expired');
  assert.equal(result.setups[0].endedAt, at('15:30'));
  assert.equal(result.decision.action, 'WAIT');
  rows(input, 'sensex').at(-1).high = original.targets[0].price;
  const target = run(input, {}, at('15:30'));
  assert.equal(target.setups[0].status, 'exit-required');
  assert.equal(target.setups[0].endedAt, at('15:30'));
  assert.match(target.setups[0].exitReasons.join(' '), /first structural target touched/);
  assert.equal(run(input, {}, at('09:36', '2026-12-21')).decision.action, 'WAIT');
  assert.equal(run(input, {}, at('09:36', '2026-12-21')).setups.length, 0);
});

test('causal pivots register only on the rightmost complete close on every supported frame', () => {
  for (const size of [1, 3, 5, 15, 30]) {
    const intraday = Array.from({ length: size * 3 }, (_, index) => {
      const group = Math.floor(index / size), high = group === 1 ? 110 : 105;
      return { time: (at('09:15') + index * MINUTE) / 1_000, open: 100, high, low: group === 1 ? 90 : 95, close: 100 };
    });
    const input = { [TANDEM_SYMBOLS.sensex]: { intraday } }, confirmedAt = at('09:15') + size * 3 * MINUTE;
    const options = { pivotLeft: 1, pivotRight: 1 };
    const find = result => result.markets[TANDEM_SYMBOLS.sensex].levels.filter(level => level.timeframe === `${size}M` && level.type.startsWith('SWING'));
    assert.equal(find(analyzeTandemMarkets(input, confirmedAt - 1, options)).length, 0, `${size}M early`);
    const levels = find(analyzeTandemMarkets(input, confirmedAt, options));
    assert.equal(levels.length, 2, `${size}M confirmed`);
    assert.ok(levels.every(level => level.pivotTime === at('09:15') + size * MINUTE && level.registeredAt === confirmedAt));
    intraday.splice(size * 2, 1);
    assert.equal(find(analyzeTandemMarkets(input, confirmedAt, options)).length, 0, `${size}M gap`);
  }
});

test('session aggregation never bridges overnight or invents a shortened 30M tail', () => {
  const intraday = [];
  for (const date of ['2026-12-17', '2026-12-18']) {
    for (let minute = 0; minute < 375; minute++) intraday.push({ time: (at('09:15', date) + minute * MINUTE) / 1_000, open: 100, high: 101, low: 99, close: 100 });
  }
  const result = analyzeTandemMarkets({ [TANDEM_SYMBOLS.sensex]: { intraday } }, at('15:30'));
  for (const size of [1, 3, 5, 15, 30]) assert.equal(frame(result, 'sensex', size).length, 2 * Math.floor(375 / size));
  assert.equal(frame(result, 'sensex', 30).at(-1).endTime, at('15:15'));
  assert.ok(result.markets[TANDEM_SYMBOLS.sensex].levels.filter(level => level.type.startsWith('SWING')).length === 0);
  assert.equal(result.session.isOpen, false);
  assert.equal(result.decision.action, 'WAIT');
});

test('option validation is strict and option/default arrays are not shared', () => {
  for (const invalid of [null, [], { unknown: 1 }, { syncBars: 2 }, { executionTimeframe: 5 }, { triggerMode: 'wick' },
    { requireStockVolume: 'true' }, { pivotLeft: 1.5 }, { pivotRight: 0 }, { minBodyRatio: NaN }, { maxEntryAgeMinutes: Infinity },
    { executionWindows: [] }, { executionWindows: [{ start: '09:00', end: '10:00' }] },
    { executionWindows: [{ start: '9:30', end: '10:00' }] }, { executionWindows: [{ start: '09:30', end: '24:00' }] },
    { executionWindows: [{ start: '09:30', end: '10:00', extra: true }] },
    { executionWindows: [{ start: '09:30', end: '10:00' }, { start: '09:59', end: '10:30' }] }]) assert.throws(() => normalizeTandemOptions(invalid));
  const input = { executionWindows: [{ start: '09:30', end: '10:00' }] }, options = normalizeTandemOptions(input);
  options.executionWindows[0].end = '10:15';
  assert.equal(input.executionWindows[0].end, '10:00');
  const defaults = normalizeTandemOptions();
  defaults.executionWindows[0].end = '09:40';
  assert.equal(normalizeTandemOptions().executionWindows[0].end, '10:30');
  for (const time of [NaN, Infinity, 1_797_566_760, -1]) assert.throws(() => analyzeTandemMarkets({}, time), RangeError);
});
