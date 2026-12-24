import { test } from 'node:test';
import assert from 'node:assert/strict';
import { currentSetup, displayAction, isFreshQuote, formatLevels, liquidityMarkers, updateFormingCandle, livePlanExitReason, traderGuidance, explainLiquidityBlocker } from './liquidity-view.ts';

const setup = { id: 'confirmed', status: 'confirmed', eligible: true, confirmedAt: 200, expiresAt: 2000,
  direction: 'bullish', timeframe: '1H', entryReference: 100, stop: 90, targets: [{ role: 'TP1', price: 110, timeframe: '30M' }] };
const market = { decision: { action: 'BUY', setupId: setup.id }, setups: [setup] };

test('trader guidance makes opposing traps WAIT context, never a trade from a badge', () => {
  const context = { market: { ...market, levels: [{ state: 'TRAP_CONFIRMED', side: 'SSL' }, { state: 'TRAP_CONFIRMED', side: 'BSL' }], bias: { direction: 'conflicted' } }, setup: { ...setup, eligible: false, blockers: ['bias'] }, action: 'WAIT', source: 'FYERS', usable: true, at: 1000, waitReason: 'conflicted', entryStart: '09:15', entryEnd: '15:30' };
  const original = structuredClone(context);
  const guidance = traderGuidance(context);
  assert.match(guidance.title, /WAIT.*conflict/);
  assert.match(guidance.next, /fresh.*15M/);
  assert.match(guidance.detail, /not count TRAP badges/);
  assert.deepEqual(context, original);
});

test('trader guidance distinguishes long and short candidates, stale feed, old confirmation and no liquidity', () => {
  const context = { market: { ...market, levels: [], bias: { direction: 'bullish' } }, setup, action: 'BUY', source: 'SIMULATED', usable: true, at: 1000, waitReason: 'stale', entryStart: '09:15', entryEnd: '15:30' };
  assert.match(traderGuidance(context).title, /Simulated long candidate/);
  assert.match(traderGuidance(context).next, /SSL was swept and reclaimed/);
  assert.match(traderGuidance({ ...context, action: 'SELL', setup: { ...setup, direction: 'bearish' } }).next, /BSL was swept and rejected/);
  assert.match(traderGuidance({ ...context, usable: false }).title, /WAIT/);
  assert.match(traderGuidance({ ...context, action: 'WAIT', setup: { ...setup, freshUntil: 900 } }).title, /aged out/);
  assert.match(traderGuidance({ ...context, action: 'WAIT', setup: undefined }).title, /no clean liquidity/);
  assert.match(explainLiquidityBlocker('internal-target'), /Do not invent a target/);
  assert.match(explainLiquidityBlocker('TP1-already-observed'), /not a fresh entry/);
});

test('UI action requires usable data, confirmed eligible unexpired setup, and an engine decision', () => {
  assert.equal(displayAction(market, true, 1000), 'BUY');
  assert.equal(displayAction(market, false, 1000), 'WAIT');
  assert.equal(displayAction(market, true, 2000), 'WAIT');
  assert.equal(displayAction({ ...market, setups: [{ ...setup, freshUntil: 1000 }] }, true, 1000), 'WAIT');
  assert.equal(displayAction({ ...market, setups: [{ ...setup, eligible: false }] }, true, 1000), 'WAIT');
  assert.equal(displayAction({ ...market, setups: [{ ...setup, status: 'waiting' }] }, true, 1000), 'WAIT');
  assert.equal(displayAction({ ...market, decision: { action: 'WAIT' } }, true, 1000), 'WAIT');
});

test('a live stop or first objective touch immediately blocks a fresh entry without inventing a fill', () => {
  assert.equal(livePlanExitReason(setup, 102), null);
  assert.match(livePlanExitReason(setup, 110), /TP1/);
  assert.match(livePlanExitReason(setup, 90), /stop/);
  const short = { ...setup, direction: 'bearish', stop: 110, targets: [{ role: 'TP1', price: 90 }] };
  assert.match(livePlanExitReason(short, 89), /TP1/);
  assert.match(livePlanExitReason(short, 110), /stop/);
  assert.equal(livePlanExitReason(short, 100), null);
});

test('UI execution window is checked against the current IST clock between polls', () => {
  const snapshot = { ...market, setups: [{ ...setup, expiresAt: null }] };
  const window = { start: '09:15', end: '15:30' };
  assert.equal(displayAction(snapshot, true, Date.parse('2026-12-18T09:14:59+05:30'), window), 'WAIT');
  assert.equal(displayAction(snapshot, true, Date.parse('2026-12-18T09:15:00+05:30'), window), 'BUY');
  assert.equal(displayAction(snapshot, true, Date.parse('2026-12-18T15:30:00+05:30'), window), 'WAIT');
});

test('decision setup wins over history; fallback prioritizes eligible newest without mutating input', () => {
  const candidates = [
    { ...setup, id: 'expired', status: 'expired', confirmedAt: 1000 },
    { ...setup, id: 'waiting', eligible: false, confirmedAt: 900 },
    setup,
    { ...setup, id: 'newer', confirmedAt: 300 },
  ];
  assert.equal(currentSetup({ ...market, setups: candidates }).id, 'confirmed');
  assert.equal(currentSetup({ ...market, decision: { action: 'WAIT', setupId: null }, setups: candidates }).id, 'newer');
  assert.equal(candidates[0].id, 'expired');
});

test('FYERS LIVE requires a fresh update in the current live generation, never cached snapshot', () => {
  const quote = { price: 100, at: 900, receivedAt: 950, generation: 1, update: true };
  assert.equal(isFreshQuote(quote, 'live', 1, 1000), true);
  assert.equal(isFreshQuote({ ...quote, update: false }, 'live', 1, 1000), false);
  assert.equal(isFreshQuote(quote, 'reconnecting', 1, 1000), false);
  assert.equal(isFreshQuote(quote, 'live', 2, 1000), false);
  assert.equal(isFreshQuote(quote, 'live', 1, 31_000), false);
  assert.equal(isFreshQuote({ ...quote, at: 100_000 }, 'live', 1, 1000), false);
});

test('management context keeps an originally eligible plan ahead of newer rejected confirmations', () => {
  const original = { ...setup, eligible: false, eligibleAtConfirmation: true };
  const rejected = { ...setup, id: 'rejected', eligible: false, eligibleAtConfirmation: false, confirmedAt: 900 };
  assert.equal(currentSetup({ ...market, decision: { action: 'WAIT', setupId: null }, setups: [rejected, original] }).id, original.id);
});

test('copied levels preserve explicit simulated provenance and no fill claim', () => {
  const text = formatLevels('NSE:NIFTY50-INDEX', 'SIMULATED', setup);
  assert.match(text, /^SIMULATED ANALYTICAL PLAN/);
  assert.match(text, /Entry 100\nSL 90\nTP1 110/);
  assert.match(text, /Not an order, fill, or broker trade/);
});

test('chart events belong to the closed bar, and later trap confirmation is not backdated to the sweep', () => {
  const candles = [0, 900000, 1800000].map(time => ({ time, endTime: time + 900000 }));
  const level = { timeframe: '1H', side: 'SSL', sweptAt: 900000, confirmedAt: 2700000 };
  const events = liquidityMarkers(candles, [level]);
  assert.deepEqual(events.map(event => [event.time, event.phase]), [[0, 'SWEEP'], [1800000, 'TRAP']]);
  assert.equal(liquidityMarkers(candles, [level], '2H').length, 0);
  assert.equal(liquidityMarkers(candles, [{ ...level, sweptAt: 3600000, confirmedAt: null }]).length, 0, 'no marker invented across missing observations');
});

test('quote-only forming context is session-aligned, explicitly partial, and resets across buckets or reconnects', () => {
  const at = Date.parse('2026-12-18T09:16:00+05:30');
  const quote = { price: 100, at, receivedAt: at, generation: 1, update: true };
  const first = updateFormingCandle(undefined, quote);
  assert.equal(first.time, Date.parse('2026-12-18T09:15:00+05:30'));
  assert.equal(first.partial, true);
  const second = updateFormingCandle(first, { ...quote, price: 105, at: at + 1000 });
  assert.deepEqual([second.open, second.high, second.low, second.close], [100, 105, 100, 105]);
  const next = updateFormingCandle(second, { ...quote, price: 99, at: at + 900000 });
  assert.deepEqual([next.open, next.high, next.low, next.close], [99, 99, 99, 99]);
  assert.equal(updateFormingCandle(second, { ...quote, generation: 2, price: 98 }).open, 98);
  assert.equal(updateFormingCandle(first, { ...quote, update: false }), undefined);
  assert.equal(updateFormingCandle(first, { ...quote, at: Date.parse('2026-12-18T15:30:00+05:30') }), undefined);
  assert.equal(updateFormingCandle(first, { ...quote, at: Date.parse('2026-12-20T10:15:00+05:30') }), undefined);
});
