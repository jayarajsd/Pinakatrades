import test from 'node:test';
import assert from 'node:assert/strict';
import { createCrtPairService, CRT_PAIR_SYMBOLS } from '../server/crt-pair-service.mjs';

const asOf = Date.parse('2026-12-18T10:00:00+05:30');
const session = { appId: 'test-app', token: 'not-a-real-token', deadline: asOf + 3600000 };
function harness() {
  let now = asOf, highCalls = 0, lowCalls = 0, minuteStatus = 'ready';
  const bars = Array.from({ length: 30 }, (_, i) => ({ time: Date.parse('2026-12-18T09:15:00+05:30') / 1000 + i * 60, open: 100, high: 110, low: 90, close: 100 }));
  const higher = { getHistory: async () => { highCalls++; return { markets: Object.fromEntries(CRT_PAIR_SYMBOLS.map(symbol => [symbol, { daily: [], intraday: [] }])),
    data: { fetchedAt: now, instruments: Object.fromEntries(CRT_PAIR_SYMBOLS.map(symbol => [symbol, { status: 'ready', gaps: [] }])) } }; } };
  const lower = { getHistory: async () => { lowCalls++; return { markets: Object.fromEntries(CRT_PAIR_SYMBOLS.map(symbol => [symbol, { oneMinute: bars }])),
    data: { fetchedAt: now, instruments: Object.fromEntries(CRT_PAIR_SYMBOLS.map(symbol => [symbol, { status: minuteStatus, gaps: [] }])) } }; } };
  const service = createCrtPairService(higher, lower, { now: () => now });
  return { service, higher, lower, counts: () => [highCalls, lowCalls], advance: ms => now += ms, setMinuteStatus: status => minuteStatus = status };
}
test('pair API shares history, deduplicates concurrent reads and isolates cached results', async () => {
  const h = harness();
  const [a, b] = await Promise.all([h.service.get(session), h.service.get(session)]);
  assert.deepEqual(h.counts(), [1, 1]); assert.equal(a.pairs.length, 13); assert.equal(Object.keys(a.markets).length, 3);
  assert.equal(a.data.source, 'FYERS');
  a.markets[CRT_PAIR_SYMBOLS[0]].timeframes.length = 0;
  assert.ok(b.markets[CRT_PAIR_SYMBOLS[0]].timeframes.length > 0);
  await h.service.get(session); assert.deepEqual(h.counts(), [1, 1]);
  h.advance(30001); await h.service.get(session); assert.deepEqual(h.counts(), [2, 2]);
});
test('cache never bypasses token changes, clear or expiry', async () => {
  const h = harness(); await h.service.get(session); await h.service.get({ ...session, token: 'changed' }); assert.deepEqual(h.counts(), [2, 2]);
  h.service.clear(); await h.service.get(session); assert.deepEqual(h.counts(), [3, 3]);
  h.advance(3600001); await assert.rejects(h.service.get(session), error => error.code === 'auth');
});
test('missing minute history is UNAVAILABLE, never waiting for a CRT that cannot be observed', async () => {
  const h = harness(); h.setMinuteStatus('stale');
  const result = await h.service.get(session);
  assert.equal(result.markets[CRT_PAIR_SYMBOLS[0]].pairs.find(pair => pair.id === '3M-1M').state, 'UNAVAILABLE');
});
test('clear during loading prevents later source requests and old cache repopulation', async () => {
  const h = harness(); let release;
  h.higher.getHistory = () => new Promise(resolve => { release = resolve; });
  const pending = h.service.get(session); h.service.clear(); release({ markets: {}, data: { instruments: {} } });
  await assert.rejects(pending, error => error.code === 'cleared'); assert.equal(h.counts()[1], 0);
});

test('reconciliation bypasses only the 30-second analysis cache with a five-second computation bound', async () => {
  const h = harness();
  await h.service.get(session);
  h.advance(5001); await h.service.get(session, { reconcile: true });
  assert.deepEqual(h.counts(), [2, 2]);
  await h.service.get(session, { reconcile: true });
  assert.deepEqual(h.counts(), [2, 2]);
});
