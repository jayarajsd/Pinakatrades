import test from 'node:test';
import assert from 'node:assert/strict';
import { createCrtPairLiveState, setCrtPairStreamState, observeCrtPairQuote, reconcileCrtPairLive, projectCrtPairLive } from '../shared/crt-pair-live.mjs';
import { crtLiveSlot, crtExpectedClosedBoundary } from '../shared/crt-engine.mjs';

const at = clock => Date.parse(`2026-12-22T${clock}+05:30`);
const symbol = 'NSE:NIFTY50-INDEX';
const time = at('09:16:00');
function history() {
  const bar = { time: at('09:15:00'), endTime: time, open: 100, high: 108, low: 95, close: 105 };
  const frame = (tf, target) => ({ timeframe: tf, available: true, lastConfirmedAt: tf === '1M' ? time : at('09:15:00'), chartCandles: [bar], confirmedBars: [bar],
    activeRanges: [{ id: tf, timeframe: tf, status: 'active', direction: 'bullish', target, boundary: 90, referenceHigh: target, referenceLow: 90, confirmedAt: at('09:15:00') }], retiredRanges: [], retiredRangeCount: 0 });
  return { asOf: time, markets: { [symbol]: { symbol, timeframes: [frame('1M', 110), frame('3M', 120)], pairs: [{ id: '3M-1M', higher: '3M', lower: '1M' }] } }, data: {} };
}
const connect = now => setCrtPairStreamState(createCrtPairLiveState(), 'live', now);
const quote = (price, timestamp = time) => ({ symbol, price, timestamp });

test('fresh actual ticks retire an observed target immediately, reclassify pairs and never resurrect on pullback or refresh', () => {
  const base = history();
  let state = observeCrtPairQuote(connect(time), quote(111), time, true, base);
  let view = projectCrtPairLive(base, state, time);
  const frame = view.markets[symbol].timeframes.find(f => f.timeframe === '1M');
  assert.equal(frame.activeRanges.length, 0); assert.equal(frame.retiredRanges[0].status, 'completed');
  assert.equal(view.markets[symbol].pairs[0].state, 'WAITING');
  state = observeCrtPairQuote(state, quote(105, time + 1000), time + 1000, true, base);
  view = projectCrtPairLive(history(), state, time + 1000);
  assert.equal(view.markets[symbol].timeframes[0].activeRanges.length, 0);
  assert.equal(base.markets[symbol].timeframes[0].activeRanges.length, 1, 'history is immutable');
});
test('snapshots, stale, future, nonpositive and pre-confirmation ticks never complete a range', () => {
  for (const [tick, receipt, update] of [[quote(111), time, false], [quote(111, time - 60000), time, true], [quote(111, time + 10000), time, true], [quote(0), time, true], [quote(111, at('09:14:59')), at('09:14:59'), true]]) {
    const state = observeCrtPairQuote(connect(time), tick, receipt, update, history());
    assert.equal(projectCrtPairLive(history(), state, time).markets[symbol].timeframes[0].activeRanges.length, 1);
  }
});
test('quotes observed during loading are reconciled later, including transient target touches', () => {
  let state = observeCrtPairQuote(connect(time), quote(111), time, true);
  state = observeCrtPairQuote(state, quote(105, time + 1000), time + 1000, true);
  state = reconcileCrtPairLive(state, history());
  assert.equal(projectCrtPairLive(history(), state, time + 1000).markets[symbol].timeframes[0].activeRanges.length, 0);
});
test('boundary breaches remain provisional until the source timeframe closes', () => {
  const state = observeCrtPairQuote(connect(time), quote(89), time, true, history());
  const view = projectCrtPairLive(history(), state, time);
  assert.equal(view.markets[symbol].timeframes[0].activeRanges[0].status, 'active');
  assert.equal(view.markets[symbol].timeframes[0].live.invalidationPending, true);
  assert.match(view.markets[symbol].pairs[0].liveWarning, /close/i);
});
test('a new observed sweep/reclaim is partial context, never a new confirmed CRT', () => {
  const base = history(); base.markets[symbol].timeframes[0].activeRanges = [];
  let state = observeCrtPairQuote(connect(time), quote(100), time, true, base);
  state = observeCrtPairQuote(state, quote(94, time + 1000), time + 1000, true, base);
  state = observeCrtPairQuote(state, quote(101, time + 2000), time + 2000, true, base);
  const frame = projectCrtPairLive(base, state, time + 2000).markets[symbol].timeframes[0];
  assert.equal(frame.activeRanges.length, 0); assert.equal(frame.live.candidateDirection, 'bullish');
  assert.equal(frame.developing.complete, false); assert.equal(frame.developing.livePartial, true);
});
test('reconnect requires closed history catch-up; known completions survive the new generation', () => {
  let state = observeCrtPairQuote(connect(time), quote(111), time, true, history());
  state = setCrtPairStreamState(state, 'reconnecting', time + 61000);
  state = setCrtPairStreamState(state, 'live', time + 62000);
  state = observeCrtPairQuote(state, quote(105, time + 62000), time + 62000, true, history());
  let view = projectCrtPairLive(history(), state, time + 62000);
  assert.equal(view.markets[symbol].live.status, 'reconciling');
  assert.equal(view.markets[symbol].timeframes[0].activeRanges.length, 0);
  assert.equal(view.markets[symbol].pairs[0].state, 'UNAVAILABLE');
});
test('display slots honor 09:15 anchors, shortened tails, and no post-session target assumptions', () => {
  assert.equal(crtLiveSlot('3M', at('09:19:00')).time, at('09:18:00'));
  assert.equal(crtLiveSlot('4H', at('13:16:00')), null);
  assert.equal(crtExpectedClosedBoundary('1H', at('15:30:00')), at('15:15:00'));
  const state = observeCrtPairQuote(connect(at('16:00:00')), quote(130, at('16:00:00')), at('16:00:00'), true, history());
  assert.equal(projectCrtPairLive(history(), state, at('16:00:00')).markets[symbol].timeframes[0].activeRanges.length, 1);
});

test('bearish completions mirror bullish touches and retain a changed target as a separate objective', () => {
  const base = history();
  for (const frame of base.markets[symbol].timeframes) Object.assign(frame.activeRanges[0], { direction: 'bearish', target: frame.timeframe === '1M' ? 90 : 80, boundary: 110 });
  const state = observeCrtPairQuote(connect(time), quote(89), time, true, base);
  const view = projectCrtPairLive(base, state, time);
  assert.equal(view.markets[symbol].timeframes[0].activeRanges.length, 0);
  assert.equal(view.markets[symbol].pairs[0].direction, 'bearish');
  const corrected = history(); corrected.markets[symbol].timeframes[0].activeRanges[0].target = 150;
  assert.equal(projectCrtPairLive(corrected, state, time).markets[symbol].timeframes[0].activeRanges.length, 1);
});

test('a slightly older live tick cannot overwrite newer verified constituent OHLC', () => {
  const base = history(), now = time + 60000;
  base.markets[symbol].timeframes[0].lastConfirmedAt = now;
  base.markets[symbol].timeframes[1].developing = { time: at('09:15:00'), endTime: at('09:18:00'), observedThrough: now,
    open: 100, high: 108, low: 95, close: 106, complete: false };
  const state = observeCrtPairQuote(connect(now), quote(105, now - 1000), now, true, base);
  assert.equal(projectCrtPairLive(base, state, now).markets[symbol].timeframes[1].developing.close, 106);
});
