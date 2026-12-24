import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeLiquidityMarkets } from '../shared/liquidityEngine.ts';
import { generateLiquiditySimulation } from '../shared/liquidity-simulation.ts';
import { createLiquidityService } from '../server/liquidity-service.mjs';

const start = Date.parse('2026-12-22T09:15:00+05:30');
const options = { displacementAtr: 0, displacementPercent: 0.1 };
function minuteFixture(duration = 1, mirror = false, second = 109.95) {
  return [105, 110, 106, second, 106, 106].flatMap((high, i) => Array.from({ length: duration }, (_, j) => {
    const bar = { time: start / 1000 + (i * duration + j) * 60, open: 100, high, low: 95, close: 100 };
    return mirror ? { ...bar, open: 200 - bar.open, high: 200 - bar.low, low: 200 - bar.high, close: 200 - bar.close } : bar;
  }));
}
function run(oneMinute, now, settings = options, extra = {}) {
  return analyzeLiquidityMarkets({ TEST: { ...extra, oneMinute } }, now, settings).markets.TEST;
}
const getRow = (market, timeframe) => market.equalLiquidity.find(row => row.timeframe === timeframe);

test('equality table always exposes twelve timeframes and missing candles are unavailable, never proof of absence', () => {
  const market = run([], start);
  assert.deepEqual(market.equalLiquidity.map(row => row.timeframe), ['MN', 'W', 'D', '4H', '3H', '2H', '1H', '30M', '15M', '5M', '3M', '1M']);
  assert.ok(market.equalLiquidity.every(row => !row.available && !row.equalHighs.length && !row.equalLows.length));
});

test('genuine 1M constituents confirm independent EQH and EQL on 1M, 3M, and 5M with zones and distinct pivot counts', () => {
  for (const duration of [1, 3, 5]) for (const mirror of [false, true]) {
    const market = run(minuteFixture(duration, mirror), start + 6 * duration * 60000);
    const row = getRow(market, `${duration}M`);
    assert.equal(row.available, true);
    const zones = mirror ? row.equalLows : row.equalHighs;
    assert.equal(zones.length, 1);
    assert.equal(zones[0].pivotCount, 2);
    assert.equal(zones[0].zoneLow, mirror ? 90 : 109.95);
    assert.equal(zones[0].zoneHigh, mirror ? 90.05 : 110);
    assert.equal(zones[0].formedAt, start + 5 * duration * 60000);
    assert.equal(row.confirmedBarCount, 6);
  }
});

test('smaller frames are never derived from 15M candles, and 09:15 alignment or missing minutes cannot be invented', () => {
  const oneMinute = minuteFixture(5);
  const intraday = [0, 15].map(index => ({ time: start / 1000 + index * 60, open: 100, high: 110, low: 95, close: 100 }));
  const missing = run([], start + 30 * 60000, options, { intraday });
  for (const timeframe of ['1M', '3M', '5M']) assert.equal(getRow(missing, timeframe).available, false);
  const gap = run(oneMinute.filter((bar, index) => index !== 7), start + 30 * 60000);
  for (const timeframe of ['1M', '3M', '5M']) {
    assert.equal(getRow(gap, timeframe).available, false);
    assert.match(getRow(gap, timeframe).reason, /missing|stale/);
  }
  const shifted = run(oneMinute.map(bar => ({ ...bar, time: bar.time + 1 })), start + 31 * 60000);
  assert.equal(getRow(shifted, '1M').confirmedBarCount, 0);
});

test('unconfirmed right pivots, developing bars, and future observations cannot confirm equal liquidity', () => {
  const all = minuteFixture(3);
  const asOf = start + 12 * 60000;
  const prefix = all.filter(bar => bar.time * 1000 + 60000 <= asOf);
  assert.deepEqual(run(all, asOf).equalLiquidity, run(prefix, asOf).equalLiquidity);
  assert.equal(getRow(run(all, asOf), '3M').equalHighs.length, 0);
  assert.equal(getRow(run(all, start + 15 * 60000), '3M').equalHighs.length, 1);
});

test('configurable equality tolerance groups only qualified pivots within its percentage band', () => {
  const minutes = minuteFixture(1, false, 109.88);
  assert.equal(getRow(run(minutes, start + 6 * 60000), '1M').equalHighs.length, 0);
  const wide = getRow(run(minutes, start + 6 * 60000, { ...options, equalityTolerancePercent: 0.12 }), '1M');
  assert.equal(wide.equalHighs.length, 1);
  assert.equal(wide.equalHighs[0].zoneLow, 109.88);
});

test('swept or gapped-through equal zones leave the resting table and remain counted as historical', () => {
  for (const mirror of [false, true]) for (const gap of [false, true]) {
    const bars = minuteFixture(1, mirror);
    const extra = { time: start / 1000 + 360, open: gap ? 111 : 100, high: 112, low: gap ? 110 : 95, close: gap ? 111 : 100 };
    bars.push(mirror ? { ...extra, open: 200 - extra.open, high: 200 - extra.low, low: 200 - extra.high, close: 200 - extra.close } : extra);
    const row = getRow(run(bars, start + 7 * 60000), '1M');
    assert.equal((mirror ? row.equalLows : row.equalHighs).length, 0);
    assert.equal(mirror ? row.retiredLowCount : row.retiredHighCount, 1);
  }
});

test('minute diagnostic pools do not alter existing nine-frame bias, setups, targets, decisions, or management', () => {
  const seed = generateLiquiditySimulation('bullish');
  const symbol = Object.keys(seed.markets)[0];
  const highOnly = analyzeLiquidityMarkets(seed.markets, seed.asOf).markets[symbol];
  const enriched = analyzeLiquidityMarkets({ [symbol]: { ...seed.markets[symbol], oneMinute: minuteFixture() } }, seed.asOf).markets[symbol];
  for (const key of ['bias', 'setups', 'levels', 'decision', 'management', 'frames']) assert.deepEqual(enriched[key], highOnly[key]);
  for (const row of highOnly.equalLiquidity.slice(0, 9)) {
    const current = highOnly.levels.filter(level => level.timeframe === row.timeframe && level.state === 'RESTING' && level.objectiveConsumedAt === null);
    assert.deepEqual(row.equalHighs.map(zone => zone.id), current.filter(level => level.kind === 'EQH').map(level => level.id));
    assert.deepEqual(row.equalLows.map(zone => zone.id), current.filter(level => level.kind === 'EQL').map(level => level.id));
  }
});

test('service shares genuine minute history, isolates per-source failures, and never promotes small pools into entry plans', async () => {
  const clock = start + 6 * 60000;
  const session = { appId: 'test', token: 'test-only', deadline: clock + 3600000 };
  let minuteCalls = 0, minuteStatus = 'ready', highStatus = 'unavailable';
  const higher = { getHistory: async () => ({ asOf: clock, markets: { TEST: {} }, data: { instruments: { TEST: { status: highStatus, errors: [] } } } }) };
  const minute = { getHistory: async (received, settings) => {
    minuteCalls++; assert.equal(received, session); assert.deepEqual(settings, { reconcile: true });
    return { markets: { TEST: { oneMinute: minuteFixture() } }, data: { fetchedAt: clock, instruments: { TEST: { status: minuteStatus } } } };
  } };
  const service = createLiquidityService(higher, { now: () => clock, minuteHistory: minute });
  const first = await service.get(session, options);
  assert.equal(getRow(first.markets.TEST, '1M').available, true);
  assert.equal(getRow(first.markets.TEST, '1M').equalHighs.length, 1);
  assert.equal(getRow(first.markets.TEST, '15M').available, false);
  assert.equal(first.markets.TEST.decision.action, 'WAIT');
  assert.equal(first.markets.TEST.levels.length, 0);
  minuteStatus = 'stale'; highStatus = 'ready';
  const failed = await service.get(session, options);
  assert.equal(getRow(failed.markets.TEST, '1M').available, false);
  assert.equal(minuteCalls, 2);
  minute.getHistory = async () => { throw Object.assign(new Error('changed'), { code: 'cleared' }); };
  await assert.rejects(service.get(session, options), error => error.code === 'cleared');
  minute.getHistory = async () => { throw Object.assign(new Error('expired'), { code: 'auth' }); };
  await assert.rejects(service.get(session, options), error => error.code === 'auth');
  minute.getHistory = async () => { throw new Error('temporary failure'); };
  assert.equal(getRow((await service.get(session, options)).markets.TEST, '1M').available, false);
});

test('missing higher-frame observations cannot certify a resting equal pool or its absence even after a current close arrives', () => {
  const intraday = [105, 110, 106, 109.95, 106, 106].map((high, index) => ({
    time: start / 1000 + index * 900, open: 100, high, low: 95, close: 100,
  }));
  assert.equal(getRow(run([], start + 90 * 60000, options, { intraday }), '15M').available, true);
  const sweep = { time: start / 1000 + 90 * 60, open: 100, high: 111, low: 95, close: 100 };
  const current = { time: start / 1000 + 105 * 60, open: 100, high: 106, low: 95, close: 100 };
  const now = start + 120 * 60000;
  const full = getRow(run([], now, options, { intraday: [...intraday, sweep, current] }), '15M');
  const missing = getRow(run([], now, options, { intraday: [...intraday, current] }), '15M');
  assert.equal(full.equalHighs.length, 0);
  assert.equal(full.available, true);
  assert.equal(missing.equalHighs.length, 1, 'old observed context may remain inspectable');
  assert.equal(missing.available, false, 'a current final close does not repair a missing earlier sweep observation');
  assert.match(missing.reason, /missing/);
  const absent = getRow(run([], now, options, { intraday: [...intraday, current].map(bar => ({ ...bar, high: 105 })) }), '15M');
  assert.equal(absent.equalHighs.length, 0);
  assert.equal(absent.available, false, 'missing pivot observations also forbid certified absence');
});

test('partial higher-source status is unverified even if supplied bars appear contiguous', async () => {
  const intraday = [105, 110, 106, 109.95, 106, 106].map((high, index) => ({ time: start / 1000 + index * 900, open: 100, high, low: 95, close: 100 }));
  const now = start + 90 * 60000;
  const service = createLiquidityService({ getHistory: async () => ({ asOf: now, markets: { TEST: { intraday } },
    data: { instruments: { TEST: { status: 'partial', errors: [] } } } }) }, { now: () => now });
  const row = getRow((await service.get({}, options)).markets.TEST, '15M');
  assert.equal(row.equalHighs.length, 1);
  assert.equal(row.available, false);
  assert.match(row.reason, /incomplete/);
});

test('an unresponsive optional minute source cannot exhaust the request budget or hide healthy higher rows', async () => {
  const intraday = [105, 110, 106, 109.95, 106, 106].map((high, index) => ({ time: start / 1000 + index * 900, open: 100, high, low: 95, close: 100 }));
  const now = start + 90 * 60000;
  let rejectMinute;
  const service = createLiquidityService({ getHistory: async () => ({ asOf: now, markets: { TEST: { intraday } },
    data: { instruments: { TEST: { status: 'ready', errors: [] } } } }) }, {
    now: () => now, minuteTimeoutMs: 15,
    minuteHistory: { getHistory: () => new Promise((resolve, reject) => { rejectMinute = reject; }) },
  });
  const before = performance.now();
  const result = await service.get({}, options);
  assert.ok(performance.now() - before < 1000, 'optional diagnostics return within their own bounded timeout');
  assert.equal(getRow(result.markets.TEST, '15M').available, true);
  assert.equal(getRow(result.markets.TEST, '15M').equalHighs.length, 1);
  assert.equal(getRow(result.markets.TEST, '1M').available, false);
  rejectMinute(new Error('late transport failure'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(getRow(result.markets.TEST, '15M').available, true, 'late completion cannot mutate the response');
});
