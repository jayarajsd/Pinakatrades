import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCrtMatchRows, CRT_MATCH_INSTRUMENTS } from './crt-match-view.ts';
import { createCrtPairLiveState, setCrtPairStreamState, observeCrtPairQuote, projectCrtPairLive } from '../shared/crt-pair-live.mjs';
import { crtExpectedClosedBoundary } from '../shared/crt-engine.mjs';

const now = Date.parse('2026-12-22T08:00:00+05:30');
const frame = (directions, patch = {}) => ({ timeframe: '15M', available: true, lastConfirmedAt: now - 1000,
  activeRanges: directions.map((direction, index) => ({ id: `range-${index}`, direction, status: 'active',
    confirmedAt: now - 10000, target: direction === 'bullish' ? 130 : 90, retiredAt: null })), ...patch });
const snapshot = frames => ({ asOf: now, markets: Object.fromEntries(CRT_MATCH_INSTRUMENTS.map((instrument, index) => [instrument.symbol, { timeframes: [frames[index]] }])) });
const row = (frames, stale = false) => buildCrtMatchRows(snapshot(frames), { now, stale }).find(row => row.timeframe === '15M');

test('CRT Match always provides all twelve requested timeframes and three independent comparisons', () => {
  const rows = buildCrtMatchRows(undefined, { now, stale: false });
  assert.deepEqual(rows.map(row => row.timeframe), ['MN', 'W', 'D', '4H', '3H', '2H', '1H', '30M', '15M', '5M', '3M', '1M']);
  assert.equal(rows.length, 12);
  assert.ok(rows.every(row => row.frames.length === 3 && row.comparisons.length === 3 && row.summary.state === 'UNAVAILABLE'));
});

test('same-direction CRTs match for both bulls and bears, including all-three consensus', () => {
  for (const direction of ['bullish', 'bearish']) {
    const result = row([frame([direction]), frame([direction]), frame([direction])]);
    assert.ok(result.comparisons.every(pair => pair.state === 'MATCH' && pair.direction === direction && pair.tone === direction));
    assert.equal(result.summary.state, 'MATCH');
    assert.equal(result.frames[0].objectives[0].price, direction === 'bullish' ? 130 : 90);
  }
});

test('two matching indices remain a match while a third index is bearish, empty, or unverified', () => {
  for (const [third, allState, otherState] of [[frame(['bearish']), 'MISMATCH', 'MISMATCH'],
    [frame([]), 'WAITING', 'WAITING'], [frame([], { available: false }), 'UNAVAILABLE', 'UNAVAILABLE']]) {
    const result = row([frame(['bullish']), frame(['bullish']), third]);
    assert.deepEqual(result.comparisons.map(pair => pair.state), ['MATCH', otherState, otherState]);
    assert.equal(result.summary.state, allState);
  }
});

test('waiting is symmetric, distinct from no active CRTs, and does not certify unknown older absence', () => {
  const result = row([frame([]), frame(['bullish']), frame([])]);
  assert.deepEqual(result.comparisons.map(pair => pair.state), ['WAITING', 'NO_CRT', 'WAITING']);
  assert.equal(result.comparisons[0].direction, 'bullish');
  assert.match(result.comparisons[0].label, /1 of 2 formed/);
  assert.equal(row([frame([]), frame([]), frame([])]).summary.state, 'NO_CRT');
});

test('both directions on an index are conflicted and never cherry-picked for matching', () => {
  const result = row([frame(['bullish', 'bearish']), frame(['bullish']), frame(['bullish'])]);
  assert.deepEqual(result.comparisons.map(pair => pair.state), ['CONFLICTED', 'CONFLICTED', 'MATCH']);
  assert.equal(result.summary.state, 'CONFLICTED');
});

test('stale, missing, future, provisional, retired, or unverified ranges cannot become current matches', () => {
  for (const patch of [{ available: false },
    { activeRanges: [{ ...frame(['bullish']).activeRanges[0], confirmedAt: now + 1 }] },
    { activeRanges: [{ ...frame(['bullish']).activeRanges[0], provisional: true }] },
    { activeRanges: [{ ...frame(['bullish']).activeRanges[0], retiredAt: now - 1 }] }]) {
    const result = row([frame(['bullish'], patch), frame(['bullish']), frame(['bullish'])]);
    assert.equal(result.comparisons[0].state, 'UNAVAILABLE');
    assert.equal(result.comparisons[2].state, 'MATCH');
  }
  const stale = row([frame(['bullish']), frame(['bullish']), frame(['bullish'])], true);
  assert.ok(stale.comparisons.every(pair => pair.state === 'UNAVAILABLE' && pair.tone === 'muted'));
  const candidate = row([frame([], { developing: { direction: 'bullish' }, live: { candidateDirection: 'bullish' } }), frame(['bullish']), frame(['bullish'])]);
  assert.equal(candidate.comparisons[0].state, 'WAITING');
});

test('live boundary crossings are amber risks, not premature invalidations', () => {
  const result = row([frame(['bullish'], { live: { invalidationPending: true } }), frame(['bullish']), frame(['bullish'])]);
  assert.equal(result.comparisons[0].state, 'MATCH');
  assert.equal(result.comparisons[0].tone, 'risk');
  assert.equal(result.comparisons[2].tone, 'bullish');
});

test('shared tick projection removes only the touched index objective and gates stale or disconnected indices independently', () => {
  const liveNow = Date.parse('2026-12-22T09:16:10+05:30');
  const base = snapshot(CRT_MATCH_INSTRUMENTS.map((instrument, index) => frame(['bullish'], {
    lastConfirmedAt: crtExpectedClosedBoundary('15M', liveNow),
    activeRanges: [{ ...frame(['bullish']).activeRanges[0], id: instrument.symbol, confirmedAt: now - 10000 }],
  })));
  for (const market of Object.values(base.markets)) {
    market.pairs = [];
    market.timeframes.push({ timeframe: '1M', available: true, sourceAvailable: true, lastConfirmedAt: liveNow + 60000, activeRanges: [] });
  }
  let state = setCrtPairStreamState(createCrtPairLiveState(), 'live', liveNow);
  for (const instrument of CRT_MATCH_INSTRUMENTS) state = observeCrtPairQuote(state, { symbol: instrument.symbol, price: 105, timestamp: liveNow }, liveNow, true, base);
  const project = (state, time = liveNow) => buildCrtMatchRows(projectCrtPairLive(base, state, time), { now: time, stale: false }).find(row => row.timeframe === '15M');
  assert.equal(project(state).summary.state, 'MATCH');
  state = observeCrtPairQuote(state, { symbol: CRT_MATCH_INSTRUMENTS[0].symbol, price: 131, timestamp: liveNow }, liveNow, true, base);
  assert.deepEqual(project(state).comparisons.map(pair => pair.state), ['WAITING', 'WAITING', 'MATCH']);
  state = observeCrtPairQuote(state, { symbol: CRT_MATCH_INSTRUMENTS[0].symbol, price: 105, timestamp: liveNow }, liveNow, true, base);
  assert.equal(project(state).comparisons[0].state, 'WAITING', 'a price pullback cannot resurrect a completed CRT');
  assert.equal(project(state, liveNow + 16000).summary.state, 'UNAVAILABLE');
  assert.equal(project(setCrtPairStreamState(state, 'reconnecting', liveNow)).summary.state, 'UNAVAILABLE');
});
