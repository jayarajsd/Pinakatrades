import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeCrtPairs, classifyCrtPair, CRT_PAIRS } from '../shared/crt-pair-engine.mjs';

const at = (day, clock = '15:30') => Date.parse(`${day}T${clock}:00+05:30`);
const session = (day, values) => Array.from({ length: 375 }, (_, i) => ({ time: at(day, '09:15') / 1000 + i * 60,
  open: values[0], high: values[1], low: values[2], close: values[3] }));
function input(oneMinute) {
  const aggregate = parts => ({ time: parts[0].time, open: parts[0].open, high: Math.max(...parts.map(bar => bar.high)),
    low: Math.min(...parts.map(bar => bar.low)), close: parts.at(-1).close });
  const intraday = [], daily = [];
  for (let i = 0; i < oneMinute.length; i += 15) if (oneMinute.slice(i, i + 15).length === 15) intraday.push(aggregate(oneMinute.slice(i, i + 15)));
  for (let i = 0; i < oneMinute.length; i += 375) if (oneMinute.slice(i, i + 375).length === 375) daily.push(aggregate(oneMinute.slice(i, i + 375)));
  return { oneMinute, intraday, daily, historyStatus: 'ready', minuteStatus: 'ready' };
}
const frame = (result, tf) => result.markets.TEST.timeframes.find(item => item.timeframe === tf);
const run = (market, now = at('2026-12-15')) => analyzeCrtPairs({ TEST: market }, now);
const state = directions => ({ available: true, timeframe: '3M', activeRanges: directions.map(direction => ({ direction, status: 'active' })) });

test('publishes precisely the thirteen requested pairs including 15M/3M', () => {
  assert.equal(CRT_PAIRS.length, 13); assert.equal(new Set(CRT_PAIRS.map(pair => pair.id)).size, 13);
  assert.ok(CRT_PAIRS.some(pair => pair.id === '15M-3M'));
});
test('alignment and wait are symmetric; opposition or both directions cannot be cherry-picked', () => {
  for (const direction of ['bullish', 'bearish']) {
    assert.deepEqual([classifyCrtPair(state([direction]), state([direction])).state, classifyCrtPair(state([direction]), state([])).state], ['ALIGNED', 'WAITING']);
    assert.equal(classifyCrtPair(state([direction]), state([])).direction, direction);
    assert.equal(classifyCrtPair(state([direction]), state([direction === 'bullish' ? 'bearish' : 'bullish'])).state, 'CONFLICTED');
    assert.equal(classifyCrtPair(state([direction]), state(['bullish', 'bearish'])).state, 'CONFLICTED');
  }
  assert.equal(classifyCrtPair(state([]), state(['bullish'])).state, 'NO_HIGHER_CRT');
  assert.equal(classifyCrtPair(state(['bullish']), { ...state([]), available: false }).state, 'UNAVAILABLE');
});
test('genuine 1M forms session-aligned 3M/5M CRTs and never derives them from 15M', () => {
  const market = input([...session('2026-12-14', [100, 110, 90, 100]), ...session('2026-12-15', [100, 108, 85, 95])]);
  const result = run(market);
  assert.equal(result.markets.TEST.pairs.find(pair => pair.id === '15M-3M').state, 'ALIGNED');
  for (const tf of ['1M', '3M', '5M']) {
    const source = frame(result, tf);
    assert.equal(source.confirmedBars[0].time, at('2026-12-14', '09:15'));
    assert.equal(source.confirmedBars.length, tf === '1M' ? 750 : tf === '3M' ? 250 : 150);
    assert.ok(source.activeRanges.some(range => range.direction === 'bullish' && range.target === 110));
  }
  const absent = run({ ...market, oneMinute: [] });
  assert.equal(frame(absent, '1M').confirmedBars.length, 0);
  assert.equal(absent.markets.TEST.pairs.find(pair => pair.id === '15M-3M').state, 'UNAVAILABLE');
});
test('a completed lower CRT waits for a fresh formation while the higher objective remains valid', () => {
  const next = session('2026-12-15', [108, 108, 90, 108]);
  for (let i = 0; i < 3; i++) Object.assign(next[i], { open: 100, high: 108, low: 91, close: 100 });
  for (let i = 3; i < 6; i++) Object.assign(next[i], { open: 100, high: 107, low: 85, close: 95 });
  for (let i = 6; i < 9; i++) Object.assign(next[i], { open: 100, high: 108, low: 90, close: 108 });
  const result = run(input([...session('2026-12-14', [100, 110, 90, 100]), ...next]));
  assert.equal(frame(result, '3M').activeRanges.length, 0);
  assert.ok(frame(result, '3M').retiredRanges.some(range => range.status === 'completed'));
  assert.equal(result.markets.TEST.pairs.find(pair => pair.id === '15M-3M').state, 'WAITING');
});
test('small CRTs carry sessions, preserve boundary closes, invalidate on their own close and complete on 1M touches', () => {
  const baseline = [...session('2026-12-14', [100, 110, 90, 100]), ...session('2026-12-15', [100, 108, 85, 95])];
  const initial = run(input(baseline));
  const boundary = [...baseline, ...session('2026-12-16', [95, 109, 80, 90])];
  const held = run(input(boundary), at('2026-12-16'));
  const invalid = run(input([...boundary, ...session('2026-12-17', [90, 109, 79, 89])]), at('2026-12-17'));
  const touched = run(input([...baseline, ...session('2026-12-16', [95, 110, 90, 100])]), at('2026-12-16'));
  for (const tf of ['1M', '3M', '5M', '15M']) {
    const original = frame(initial, tf).activeRanges[0];
    assert.ok(frame(held, tf).activeRanges.some(range => range.id === original.id));
    assert.equal(frame(invalid, tf).retiredRanges.find(range => range.id === original.id).status, 'invalidated');
    const complete = frame(touched, tf).retiredRanges.find(range => range.id === original.id);
    assert.equal(complete.status, 'completed');
    assert.equal(complete.retirementObservedAt, at('2026-12-16', '09:16'));
  }
});
test('bearish mirror, missing constituents, unfinished bars and future data never create false pairs', () => {
  const original = input([...session('2026-12-14', [100, 110, 90, 100]), ...session('2026-12-15', [100, 108, 85, 95])]);
  const mirror = Object.fromEntries(['daily', 'intraday', 'oneMinute'].map(key => [key, original[key].map(bar => ({ ...bar, open: 300 - bar.open, high: 300 - bar.low, low: 300 - bar.high, close: 300 - bar.close }))]));
  assert.equal(run(mirror).markets.TEST.pairs.find(pair => pair.id === '15M-3M').direction, 'bearish');
  const current = at('2026-12-15', '09:17');
  assert.equal(frame(run(original, current), '3M').activeRanges.length, 0);
  assert.ok(frame(run(original, current), '3M').developing);
  const missing = { ...original, oneMinute: original.oneMinute.filter(bar => bar.time !== at('2026-12-15', '09:16') / 1000) };
  const incomplete = run(missing, at('2026-12-15', '09:18'));
  assert.equal(frame(incomplete, '3M').activeRanges.length, 0);
  assert.equal(incomplete.markets.TEST.pairs.find(pair => pair.id === '15M-3M').state, 'UNAVAILABLE');
  const prefix = run(original, current), future = run({ ...original, oneMinute: [...original.oneMinute, ...session('2026-12-16', [500, 1000, 1, 600])] }, current);
  assert.deepEqual(future.markets.TEST.pairs, prefix.markets.TEST.pairs);
});

test('overlapping 1M and 15M observations cannot backdate a gap return before an earlier breach', () => {
  const prior = session('2026-12-14', [100, 110, 90, 100]);
  const next = session('2026-12-15', [85, 89, 80, 85]).slice(0, 15);
  Object.assign(next[14], { open: 85, high: 108, low: 82, close: 95 });
  const rejected = run(input([...prior, ...next]), at('2026-12-15', '09:30'));
  assert.equal(frame(rejected, '15M').activeRanges.length, 0, 'the same completed 15M bar cannot provide both earlier return and later sweep');
  Object.assign(next[13], { open: 85, high: 95, low: 82, close: 92 });
  Object.assign(next[14], { open: 92, high: 108, low: 81, close: 95 });
  const observed = run(input([...prior, ...next]), at('2026-12-15', '09:30'));
  assert.ok(frame(observed, '15M').activeRanges.some(range => range.direction === 'bullish' && range.target === 110));
});

test('verified complete 1M constituents backfill a lagging 15M bar, but incomplete tick-sized history cannot', () => {
  const market = input([...session('2026-12-14', [100, 110, 90, 100]), ...session('2026-12-15', [100, 108, 85, 95])]);
  market.intraday = market.intraday.filter(bar => bar.time !== at('2026-12-15', '09:15') / 1000);
  const verified = run(market);
  assert.ok(frame(verified, '15M').confirmedBars.some(bar => bar.time === at('2026-12-15', '09:15')));
  const incomplete = run({ ...market, oneMinute: market.oneMinute.filter(bar => bar.time !== at('2026-12-15', '09:16') / 1000) });
  assert.equal(frame(incomplete, '15M').confirmedBars.some(bar => bar.time === at('2026-12-15', '09:15')), false);
  assert.equal(frame(incomplete, '15M').sourceAvailable, false);
});
