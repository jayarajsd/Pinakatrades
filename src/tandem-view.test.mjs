import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshTandemQuote, tandemWindowOpen, formingTandemBar, tandemEntryAction, tandemQuoteBreach, rememberTandemQuote, observedTandemBreach } from './tandem-view.ts';

const now = Date.parse('2026-12-18T10:00:00+05:30');
const windows = [{ start: '09:30', end: '10:30' }, { start: '13:30', end: '15:00' }];
const quote = { price: 100, at: now, receivedAt: now, update: true, generation: 2 };
test('fresh Tandem quotes reject snapshots, stale/future timestamps and old reconnect generations', () => {
  assert.equal(freshTandemQuote(quote, 'live', 2, now), true);
  for (const patch of [{ update: false }, { at: now - 30000 }, { at: now + 6000 }, { at: 0 }, { generation: 1 }]) assert.equal(freshTandemQuote({ ...quote, ...patch }, 'live', 2, now), false);
  assert.equal(freshTandemQuote(quote, 'reconnecting', 2, now), false);
});
test('IST entry windows exclude lunch and exact ending boundaries', () => {
  for (const time of ['09:30', '10:29', '13:30', '14:59']) assert.equal(tandemWindowOpen(Date.parse(`2026-12-18T${time}:00+05:30`), windows), true);
  for (const time of ['09:29', '10:30', '12:00', '15:00']) assert.equal(tandemWindowOpen(Date.parse(`2026-12-18T${time}:00+05:30`), windows), false);
});
test('entry requires explicit expiries and reevaluates clock independently of history polling', () => {
  const input = { action: 'BUY', eligible: true, usable: true, now, windows, freshUntil: now + 1000, expiresAt: now + 10000 };
  assert.equal(tandemEntryAction(input), 'BUY');
  for (const patch of [{ now: now + 1000 }, { usable: false }, { eligible: false }, { freshUntil: null }, { expiresAt: null }, { quoteBlocker: 'NSE divergence' }]) assert.equal(tandemEntryAction({ ...input, ...patch }), 'WAIT');
});
test('quote-only forming bars anchor 09:15 IST and reset on generation/frame boundary', () => {
  const first = formingTandemBar(undefined, quote, 3);
  assert.equal(first.time, now);
  assert.equal(first.endTime, now + 180000);
  const second = formingTandemBar(first, { ...quote, at: now + 1000, price: 105 }, 3);
  assert.deepEqual([second.open, second.high, second.low, second.close], [100, 105, 100, 105]);
  assert.equal(formingTandemBar(second, { ...quote, at: now + 2000, generation: 3, price: 90 }, 3).open, 90);
  assert.equal(formingTandemBar(undefined, { ...quote, at: Date.parse('2026-12-18T15:30:00+05:30') }, 1), undefined);
});
test('NSE divergence, spot stop and objective touch are safety vetoes, never entry signals', () => {
  const plan = { direction: 'bullish', entryAt: now - 1000, stop: 95, target: 110, nseLevels: [{ symbol: 'NSE:NIFTY50-INDEX', price: 99 }] };
  assert.match(tandemQuoteBreach(plan, 'NSE:NIFTY50-INDEX', { ...quote, price: 98 }), /NSE divergence/);
  assert.match(tandemQuoteBreach(plan, 'BSE:SENSEX-INDEX', { ...quote, price: 95 }), /stop/);
  assert.match(tandemQuoteBreach(plan, 'BSE:SENSEX-INDEX', { ...quote, price: 110 }), /target/);
  assert.equal(tandemQuoteBreach(plan, 'NSE:NIFTYBANK-INDEX', quote), null);
  assert.equal(tandemQuoteBreach(plan, 'BSE:SENSEX-INDEX', { ...quote, price: 95, at: now - 2000 }), null);
});

test('observed quote extrema preserve pre-entry cohort divergence through recovery and later history arrival', () => {
  const plan = { direction: 'bullish', entryAt: now, stop: 95, target: 110, nseLevels: [{ symbol: 'NSE:NIFTY50-INDEX', price: 99 }] };
  const first = rememberTandemQuote([], { ...quote, price: 98, at: now + 1000 });
  const recovered = rememberTandemQuote(first, { ...quote, price: 104, at: now + 2000 });
  assert.deepEqual([recovered[0].low, recovered[0].high], [98, 104]);
  assert.match(observedTandemBreach(plan, { 'NSE:NIFTY50-INDEX': recovered }), /NSE divergence/);
  assert.equal(first[0].high, 98, 'the previous observation list is not mutated');
  assert.equal(observedTandemBreach({ ...plan, entryAt: now + 60000 }, { 'NSE:NIFTY50-INDEX': recovered }), null, 'pre-cohort observations cannot cancel a later independent cohort');
  assert.equal(rememberTandemQuote(recovered, { ...quote, update: false }), recovered);
});
