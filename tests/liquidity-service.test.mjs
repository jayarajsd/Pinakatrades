import test from 'node:test';
import assert from 'node:assert/strict';
import { createCrtService } from '../server/crt-service.mjs';
import { analyzeMarkets, buildCandleFrames } from '../shared/crt-engine.mjs';
import { generateLiquiditySimulation, LIQUIDITY_SIMULATION_SCENARIOS, LIQUIDITY_SIMULATION_MAX_STEP } from '../shared/liquidity-simulation.ts';

const SYMBOLS = ['NSE:NIFTY50-INDEX', 'BSE:SENSEX-INDEX', 'NSE:NIFTYBANK-INDEX'];
const stamp = text => Date.parse(text) / 1000;
const session = { appId: 'test-app', token: 'private-token', deadline: Date.parse('2027-01-01') };
const response = (candles = []) => ({ ok: true, status: 200, json: async () => ({ s: 'ok', code: 200, candles }) });

function harness(handler = () => response(), initial = '2026-12-18T10:05:00Z') {
  let clock = Date.parse(initial);
  const calls = [];
  const history = createCrtService({ now: () => clock, requestSpacingMs: 0, timeoutMs: 50,
    fetch: async (url, options) => {
      calls.push({ url, options });
      return handler(url, options, calls.length);
    } });
  return { history, calls, now: () => clock, advance: ms => { clock += ms; } };
}

test('invalid Liquidity settings fail before consuming FYERS history requests', async () => {
  const { createLiquidityService } = await import('../server/liquidity-service.mjs');
  let calls = 0;
  const liquidity = createLiquidityService({ getHistory: async () => { calls++; throw new Error('History should not be requested'); } });
  await assert.rejects(liquidity.get(session, { entryStart: '08:00' }), RangeError);
  await assert.rejects(liquidity.get(session, { equalityTolerancePercent: 99 }), RangeError);
  assert.equal(calls, 0);
});

test('neutral candle builder exactly shares CRT session and calendar frames without mutating input', () => {
  const daily = Array.from({ length: 5 }, (_, index) => ({
    time: stamp('2026-11-23T00:00:00Z') + index * 86400, open: 100, high: 110, low: 90, close: 105,
  }));
  const intraday = Array.from({ length: 25 }, (_, index) => ({
    time: stamp('2026-11-27T03:45:00Z') + index * 900, open: 100, high: 110, low: 90, close: 105,
  }));
  const input = { daily, intraday };
  const original = structuredClone(input);
  const asOf = Date.parse('2026-11-27T10:00:00Z');
  const built = buildCandleFrames(input, asOf);
  const analyzed = analyzeMarkets({ index: input }, asOf).markets.index;
  for (const frame of analyzed.timeframes) {
    const { activeRanges, retiredRanges, ...candles } = frame;
    assert.deepEqual(built.frames[frame.timeframe], candles);
  }
  assert.equal(built.frames['4H'].confirmedBars.length, 1, '135-minute remainder is not a 4H bar');
  assert.equal(built.frames['1H'].confirmedBars.length, 6);
  assert.equal(built.frames['4H'].confirmedBars[0].time, Date.parse('2026-11-27T03:45:00Z'));
  assert.equal(built.frames.W.confirmedBars.at(-1).endTime, asOf, 'week confirms Friday at 15:30 IST');
  assert.deepEqual(input, original);
});

test('shared frame builder confirms month at its last regular session close without future OHLC', () => {
  const daily = [];
  for (let day = stamp('2026-11-02T00:00:00Z'); day <= stamp('2026-11-30T00:00:00Z'); day += 86400) {
    if (![0, 6].includes(new Date(day * 1000).getUTCDay())) {
      daily.push({ time: day, open: 100, high: 110, low: 90, close: 105 });
    }
  }
  const asOf = Date.parse('2026-11-30T10:00:00Z');
  assert.equal(buildCandleFrames({ daily }, asOf - 1).frames.MN.confirmedBars.length, 0);
  const frame = buildCandleFrames({ daily }, asOf).frames.MN;
  assert.equal(frame.confirmedBars.length, 1);
  assert.equal(frame.confirmedBars[0].endTime, asOf);
  assert.equal(frame.confirmedBars[0].time, Date.parse('2026-10-31T18:30:00Z'));
  assert.equal(frame.confirmedBars[0].coverage.calendarVerified, false);
  assert.deepEqual(buildCandleFrames({ daily: [...daily, { time: stamp('2026-12-01T00:00:00Z'), open: 200, high: 300, low: 100, close: 250 }] }, asOf).frames.MN, frame);
});

test('shared raw history and CRT calls deduplicate broker requests and isolate returned data', async () => {
  const { history, calls } = harness(url => response(url.searchParams.get('resolution') === 'D'
    ? [[stamp('2026-12-18T00:00:00Z'), 100, 110, 90, 105]]
    : [[stamp('2026-12-18T09:45:00Z'), 100, 110, 90, 105]]));
  const [raw, crt] = await Promise.all([history.getHistory(session), history.get(session)]);
  assert.equal(calls.length, 12);
  assert.equal(raw.asOf, crt.asOf);
  assert.equal(raw.markets[SYMBOLS[0]].intraday[0].time, stamp('2026-12-18T09:45:00Z'));
  assert.equal(raw.data.instruments[SYMBOLS[0]].status, 'partial');
  raw.markets[SYMBOLS[0]].intraday[0].close = 777;
  raw.data.instruments[SYMBOLS[0]].status = 'mutated';
  const next = await history.getHistory(session);
  assert.equal(next.markets[SYMBOLS[0]].intraday[0].close, 105);
  assert.equal(next.data.instruments[SYMBOLS[0]].status, 'partial');
  assert.ok(!JSON.stringify(next).includes('private-token'));
  assert.equal(calls.length, 12);
});

test('shared history authenticates before cache access and resets for every session identity field', async () => {
  const { history, calls, advance } = harness();
  await history.getHistory(session);
  let count = calls.length;
  for (const next of [
    { ...session, token: 'replacement-token' },
    { ...session, appId: 'replacement-app' },
    { ...session, deadline: session.deadline + 1000 },
  ]) {
    await history.getHistory(next);
    assert.equal(calls.length, count + 12);
    count = calls.length;
  }
  const expiring = { ...session, deadline: Date.parse('2026-12-18T10:05:10Z') };
  await history.getHistory(expiring);
  count = calls.length;
  advance(10001);
  await assert.rejects(history.getHistory(expiring), error => error.code === 'auth' && error.status === 401);
  assert.equal(calls.length, count);
  for (const invalid of [null, {}, { ...session, deadline: NaN }]) {
    await assert.rejects(history.getHistory(invalid), error => error.code === 'auth');
  }
});

test('synthetic scenarios are deterministic isolated closed-candle inputs, never injected signals', () => {
  for (const scenario of LIQUIDITY_SIMULATION_SCENARIOS) {
    const first = generateLiquiditySimulation(scenario);
    assert.deepEqual(generateLiquiditySimulation(scenario), first);
    assert.equal(first.source, 'SIMULATED');
    assert.deepEqual(Object.keys(first.markets), SYMBOLS);
    assert.equal(Object.hasOwn(first, 'decision'), false);
    const advanced = generateLiquiditySimulation(scenario, 1);
    assert.equal(advanced.asOf - first.asOf, 900000);
    for (const symbol of SYMBOLS) {
      const market = first.markets[symbol];
      const built = buildCandleFrames(market, first.asOf);
      assert.equal(built.intraday.length, market.intraday.length);
      assert.ok(market.intraday.every(bar => bar.time * 1000 + 900000 <= first.asOf));
      assert.deepEqual(advanced.markets[symbol].intraday.slice(0, -1), market.intraday);
      market.intraday[0].close = 777;
      assert.notEqual(generateLiquiditySimulation(scenario).markets[symbol].intraday[0].close, 777);
    }
  }
  assert.ok(generateLiquiditySimulation('bullish', LIQUIDITY_SIMULATION_MAX_STEP));
  assert.throws(() => generateLiquiditySimulation('unknown'), RangeError);
  for (const step of [-1, NaN, 1.5, LIQUIDITY_SIMULATION_MAX_STEP + 1]) {
    assert.throws(() => generateLiquiditySimulation('bullish', step), RangeError);
  }
});

test('bullish and bearish simulations produce real mirrored eligible plans with distinct structural targets', async () => {
  const { analyzeLiquidityMarkets } = await import('../shared/liquidityEngine.ts');
  for (const [scenario, action] of [['bullish', 'BUY'], ['bearish', 'SELL']]) {
    const simulation = generateLiquiditySimulation(scenario);
    const analysis = analyzeLiquidityMarkets(simulation.markets, simulation.asOf);
    for (const market of Object.values(analysis.markets)) {
      assert.equal(market.decision.action, action);
      const selected = market.setups.find(setup => setup.id === market.decision.setupId);
      assert.equal(selected.eligible, true);
      assert.notEqual(selected.targets[0].price, selected.targets[1].price);
      assert.ok(selected.targets.every(target => market.levels.some(level => level.id === target.levelId)));
    }
  }
});

test('simulation progression unlocks advisory breakeven only after TP1 plus later structure, then retires at TP2', async () => {
  const { analyzeLiquidityMarkets } = await import('../shared/liquidityEngine.ts');
  for (const scenario of ['bullish', 'bearish']) {
    const replay = step => {
      const simulation = generateLiquiditySimulation(scenario, step);
      return analyzeLiquidityMarkets(simulation.markets, simulation.asOf).markets[SYMBOLS[0]];
    };
    const initial = replay(0);
    const setupId = initial.decision.setupId;
    assert.ok(setupId);
    assert.equal(initial.management.find(item => item.setupId === setupId).breakeven.status, 'locked');
    const touched = replay(4).management.find(item => item.setupId === setupId);
    assert.ok(touched.tp1TouchedAt);
    assert.equal(touched.breakeven.status, 'locked');
    assert.equal(touched.breakeven.stop, null);
    const structured = replay(8).management.find(item => item.setupId === setupId);
    assert.equal(structured.breakeven.status, 'available');
    assert.ok(structured.breakeven.pivot.confirmedAt > structured.tp1TouchedAt);
    assert.equal(structured.advisoryOnly, true);
    assert.equal(structured.executed, false);
    const finished = replay(10).management.find(item => item.setupId === setupId);
    assert.equal(finished.breakeven.status, 'historical-only');
    assert.ok(finished.exitReasons.includes('external-TP2-observed'));
  }
});

test('liquidity and CRT share one broker load while options and returned analyses remain isolated', async () => {
  const { createLiquidityService } = await import('../server/liquidity-service.mjs');
  const seed = generateLiquiditySimulation('bullish');
  const { history, calls, now } = harness(url => {
    const market = seed.markets[url.searchParams.get('symbol')];
    const bars = url.searchParams.get('resolution') === 'D' ? market.daily : market.intraday;
    return response(bars.map(bar => [bar.time, bar.open, bar.high, bar.low, bar.close]));
  }, new Date(seed.asOf).toISOString());
  const liquidity = createLiquidityService(history, { now });
  const [first, second, crt] = await Promise.all([
    liquidity.get(session), liquidity.get(session, { equalityTolerancePercent: 0.12 }), history.get(session),
  ]);
  assert.equal(calls.length, 12);
  assert.equal(first.defaults.equalityTolerancePercent, 0.08);
  assert.equal(second.defaults.equalityTolerancePercent, 0.12);
  assert.equal(first.asOf, now());
  assert.equal(first.data.historyAsOf, crt.asOf);
  assert.equal(first.data.mode, 'historical');
  assert.equal(first.data.source, 'FYERS');
  assert.equal(first.data.closedCandlesOnly, true);
  assert.equal(first.data.analysisTimeframe, '15M');
  assert.equal(first.data.liveIntrabar, false);
  assert.equal(first.data.refreshIntervalMs, 30000);
  for (const market of Object.values(first.markets)) {
    assert.ok(market.candles.every(bar => bar.time + 900000 <= first.asOf));
  }
  first.defaults.equalityTolerancePercent = 999;
  first.data.instruments[SYMBOLS[0]].status = 'mutated';
  const next = await liquidity.get(session);
  assert.equal(next.defaults.equalityTolerancePercent, 0.08);
  assert.notEqual(next.data.instruments[SYMBOLS[0]].status, 'mutated');
  assert.equal(calls.length, 12);
  assert.ok(!JSON.stringify(next).includes('private-token'));
});

test('per-instrument stale or failed history suppresses otherwise eligible plans without blocking healthy peers', async () => {
  const { createLiquidityService } = await import('../server/liquidity-service.mjs');
  const seed = generateLiquiditySimulation('bullish');
  const data = { mode: 'historical', closedCandlesOnly: true, fetchedAt: seed.asOf, instruments: {} };
  for (const symbol of SYMBOLS) data.instruments[symbol] = { status: 'ready', errors: [] };
  const raw = { asOf: seed.asOf, markets: seed.markets, data };
  const liquidity = createLiquidityService({ getHistory: async () => structuredClone(raw) }, { now: () => seed.asOf });
  assert.equal((await liquidity.get(session)).markets[SYMBOLS[1]].decision.action, 'BUY', 'fixture must be independently eligible before retrieval gating');
  for (const status of ['stale', 'unavailable', 'empty', 'partial']) {
    data.instruments[SYMBOLS[1]] = { status, errors: [{ code: 'unavailable', message: 'Historical data is temporarily unavailable.' }] };
    const result = await liquidity.get(session);
    assert.equal(result.markets[SYMBOLS[0]].decision.action, 'BUY');
    assert.equal(result.markets[SYMBOLS[2]].decision.action, 'BUY');
    const failed = result.markets[SYMBOLS[1]];
    assert.equal(failed.decision.action, 'WAIT');
    assert.equal(failed.decision.setupId, null);
    assert.ok(failed.setups.length > 0);
    for (const setup of failed.setups) {
      assert.equal(setup.eligible, false);
      assert.ok(setup.blockers.includes('history-unavailable'));
      assert.equal(setup.checklist.find(check => check.key === 'history-available').passed, false);
    }
  }
});

test('API presentation bounds candles and history while retaining every resting pool and current plan reference', async () => {
  const { createLiquidityService } = await import('../server/liquidity-service.mjs');
  const { analyzeLiquidityMarkets } = await import('../shared/liquidityEngine.ts');
  const seed = generateLiquiditySimulation('bullish');
  const full = analyzeLiquidityMarkets(seed.markets, seed.asOf);
  const data = { instruments: Object.fromEntries(SYMBOLS.map(symbol => [symbol, { status: 'ready', errors: [] }])) };
  const service = createLiquidityService({ getHistory: async () => ({ markets: seed.markets, asOf: seed.asOf, data }) }, { now: () => seed.asOf });
  const compact = await service.get(session);
  for (const symbol of SYMBOLS) {
    const market = compact.markets[symbol];
    const original = full.markets[symbol];
    assert.equal(market.candles.length, 200);
    assert.equal(market.historySummary.candles.total, original.candles.length);
    assert.equal(market.historySummary.candles.returned, 200);
    for (const frame of market.frames) assert.ok(frame.confirmedBars.length <= 200);
    const ids = new Set(market.levels.map(level => level.id));
    for (const level of original.levels.filter(level => level.state === 'RESTING')) assert.ok(ids.has(level.id));
    for (const setup of original.setups.filter(setup => setup.status === 'waiting' || setup.status === 'confirmed')) {
      assert.ok(market.setups.some(item => item.id === setup.id));
    }
    for (const setup of market.setups) {
      assert.ok(ids.has(setup.levelId));
      for (const target of setup.targets) assert.ok(ids.has(target.levelId));
    }
    for (const level of market.levels) assert.ok(level.events.length <= 20 && level.pivotTimes.length <= 20);
    for (const frame of market.frames) assert.ok(frame.levelIds.every(id => ids.has(id)));
  }
  assert.ok(Buffer.byteLength(JSON.stringify(compact)) < 500000, '12-session fixture stays comfortably below a megabyte');
  assert.equal(seed.markets[SYMBOLS[0]].intraday.length, 304, 'response compaction cannot mutate reusable raw history');
});

test('liquidity uses current evaluation time rather than the cached history clock', async () => {
  const { createLiquidityService } = await import('../server/liquidity-service.mjs');
  const { history, calls, now, advance } = harness();
  const liquidity = createLiquidityService(history, { now });
  const first = await liquidity.get(session);
  advance(10000);
  const second = await liquidity.get(session);
  assert.equal(second.asOf, first.asOf + 10000);
  assert.equal(second.data.historyAsOf, first.data.historyAsOf);
  assert.equal(calls.length, 12);
  for (const market of Object.values(second.markets)) assert.equal(market.decision.action, 'WAIT');
});

test('liquidity cannot read prior-session analysis after clear, identity change or expiry', async () => {
  const { createLiquidityService } = await import('../server/liquidity-service.mjs');
  const { history, calls, now, advance } = harness();
  const liquidity = createLiquidityService(history, { now });
  assert.throws(() => createLiquidityService(), TypeError);
  const expiring = { ...session, deadline: now() + 20000 };
  await liquidity.get(expiring);
  await liquidity.get({ ...expiring, token: 'replacement-token' });
  assert.equal(calls.length, 24);
  history.clear();
  await liquidity.get(expiring);
  assert.equal(calls.length, 36);
  advance(20001);
  await assert.rejects(liquidity.get(expiring), error => error.code === 'auth' && error.status === 401);
  assert.equal(calls.length, 36);
});
