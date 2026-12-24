import test from 'node:test';
import assert from 'node:assert/strict';
import { pairFrameLabel, filteredCrtPairs, buildCrtPairMatrix, orderCrtPairMatrix } from './crt-pair-view.ts';

test('missing data is never presented as no CRT and both directions remain explicit', () => {
  assert.equal(pairFrameLabel(undefined), 'Data unavailable');
  assert.equal(pairFrameLabel({ available: false, activeRanges: [] }), 'Data unavailable');
  assert.equal(pairFrameLabel({ available: true, activeRanges: [] }), 'No active CRT');
  assert.equal(pairFrameLabel({ available: true, activeRanges: [{ direction: 'bullish', status: 'active' }, { direction: 'bearish', status: 'active' }] }), 'Bullish + bearish CRT');
});
test('pair filters preserve original contexts and never recalculate alignment from chart selection', () => {
  const pairs = [{ id: 'a', state: 'ALIGNED' }, { id: 'b', state: 'WAITING' }, { id: 'c', state: 'CONFLICTED' }];
  assert.equal(filteredCrtPairs(pairs, 'all').length, 3);
  assert.deepEqual(filteredCrtPairs(pairs, 'WAITING'), [pairs[1]]);
  assert.equal(pairs.length, 3);
});

const asOf = 1797900000000;
const makeFrame = (timeframe, directions, patch = {}) => ({ timeframe, available: true, lastConfirmedAt: asOf - 1000,
  activeRanges: directions.map((direction, index) => ({ id: `${timeframe}-${index}`, status: 'active', direction,
    confirmedAt: asOf - 10000 - index, retiredAt: null, target: direction === 'bullish' ? 26100 + index : 25400 - index })), ...patch });

test('matrix highlights both confirmed separately from bullish/bearish alignment and conflict', () => {
  const frames = [makeFrame('D', ['bullish']), makeFrame('4H', ['bullish']), makeFrame('3H', ['bearish']), makeFrame('2H', [])];
  const pairs = [{ id: 'D-4H', higher: 'D', lower: '4H', state: 'ALIGNED', direction: 'bullish' },
    { id: 'D-3H', higher: 'D', lower: '3H', state: 'CONFLICTED', direction: null },
    { id: 'D-2H', higher: 'D', lower: '2H', state: 'WAITING', direction: 'bullish' }];
  const [aligned, opposed, waiting] = buildCrtPairMatrix(pairs, frames, { asOf, stale: false });
  assert.equal(aligned.bothConfirmed, true); assert.equal(aligned.tone, 'bullish'); assert.equal(aligned.highlight, true);
  assert.equal(opposed.bothConfirmed, true); assert.equal(opposed.aligned, false); assert.equal(opposed.tone, 'conflict');
  assert.equal(waiting.bothConfirmed, false); assert.equal(waiting.confirmedCount, 1); assert.equal(waiting.state, 'WAITING');
  assert.equal(aligned.higher.objectives[0].price, 26100); assert.equal(aligned.higher.latestFormationAt, asOf - 10000);
});

test('both directions on one timeframe never become a green confirmation and shorts mirror longs', () => {
  const frames = [makeFrame('W', ['bullish', 'bearish']), makeFrame('D', ['bullish']), makeFrame('1H', ['bearish']), makeFrame('15M', ['bearish'])];
  const rows = buildCrtPairMatrix([{ id: 'W-D', higher: 'W', lower: 'D', state: 'CONFLICTED' },
    { id: '1H-15M', higher: '1H', lower: '15M', state: 'ALIGNED', direction: 'bearish' }], frames, { asOf, stale: false });
  assert.equal(rows[0].higher.label, 'BULLISH + BEARISH'); assert.equal(rows[0].tone, 'conflict');
  assert.equal(rows[1].tone, 'bearish'); assert.equal(rows[1].aligned, true);
});

test('developing, future, retired, unavailable and stale evidence cannot receive current confirmation highlights', () => {
  const pair = [{ id: 'D-1H', higher: 'D', lower: '1H', state: 'ALIGNED', direction: 'bullish' }];
  for (const lower of [makeFrame('1H', [], { developing: { direction: 'bullish' } }), makeFrame('1H', ['bullish'], { available: false }),
    makeFrame('1H', ['bullish'], { activeRanges: [{ status: 'active', direction: 'bullish', confirmedAt: asOf + 1000 }] }),
    makeFrame('1H', ['bullish'], { activeRanges: [{ status: 'completed', direction: 'bullish', confirmedAt: asOf - 1000 }] })]) {
    const row = buildCrtPairMatrix(pair, [makeFrame('D', ['bullish']), lower], { asOf, stale: false })[0];
    assert.equal(row.highlight, false); assert.equal(row.bothConfirmed, false);
  }
  const cached = buildCrtPairMatrix(pair, [makeFrame('D', ['bullish']), makeFrame('1H', ['bullish'])], { asOf, stale: true })[0];
  assert.equal(cached.bothConfirmed, true); assert.equal(cached.highlight, false); assert.equal(cached.tone, 'muted');
});

test('confirmed-first sort is stable, preserves original pair order option and does not mutate its input', () => {
  const pairs = [{ id: 'wait', higher: 'D', lower: '2H', state: 'WAITING', direction: 'bullish' },
    { id: 'opposed', higher: 'D', lower: '3H', state: 'CONFLICTED' }, { id: 'aligned', higher: 'D', lower: '4H', state: 'ALIGNED', direction: 'bullish' }];
  const rows = buildCrtPairMatrix(pairs, [makeFrame('D', ['bullish']), makeFrame('2H', []), makeFrame('3H', ['bearish']), makeFrame('4H', ['bullish'])], { asOf, stale: false });
  assert.deepEqual(orderCrtPairMatrix(rows, true).map(row => row.id), ['aligned', 'opposed', 'wait']);
  assert.deepEqual(orderCrtPairMatrix(rows, false).map(row => row.id), ['wait', 'opposed', 'aligned']);
  assert.deepEqual(rows.map(row => row.id), ['wait', 'opposed', 'aligned']);
});

test('a live boundary breach is amber risk, not a premature closed-candle invalidation', () => {
  const row = buildCrtPairMatrix([{ id: 'D-1H', higher: 'D', lower: '1H', state: 'ALIGNED', direction: 'bullish' }],
    [makeFrame('D', ['bullish']), makeFrame('1H', ['bullish'], { live: { invalidationPending: true, fresh: true, price: 25000 } })], { asOf, stale: false })[0];
  assert.equal(row.bothConfirmed, true); assert.equal(row.tone, 'risk'); assert.equal(row.liveRisk, true);
  assert.match(row.statusLabel, /CLOSE PENDING/);
});
