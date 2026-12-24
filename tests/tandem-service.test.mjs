import test from 'node:test';
import assert from 'node:assert/strict';
import { createTandemService } from '../server/tandem-service.mjs';
import { generateTandemSimulation } from '../shared/tandem-simulation.ts';

const SYMBOLS = ['NSE:NIFTY50-INDEX', 'BSE:SENSEX-INDEX', 'NSE:NIFTYBANK-INDEX', 'NSE:HDFCBANK-EQ', 'NSE:ICICIBANK-EQ'];
const DAY = 86400;
const stamp = text => Date.parse(text) / 1000;
const candle = (time, volume = 100) => [time, 100, 110, 90, 105, volume];
const session = { appId: 'test-app', token: 'private-token', deadline: Date.parse('2027-01-01') };
const response = (candles = []) => ({ ok: true, status: 200, json: async () => ({ s: 'ok', code: 200, candles }) });
const chain = () => ({ ok: true, status: 200, json: async () => ({ s: 'ok', code: 200, data: {
  optionsChain: [{ symbol: 'BSE:SENSEX-INDEX', option_type: '', strike_price: -1, ltp: 80000 },
    { symbol: 'BSE:SENSEX26DEC80000CE', option_type: 'CE', strike_price: 80000, ask: 12, bid: 10,
      ltp: 11, oi: 200, oich: -10, prev_oi: 210, volume: 100, fyToken: 'must-not-leave',
      greeks: { delta: 0.5, gamma: 0.001, theta: -3, vega: 4, iv: 20, secret: 'private-token' },
      quoteTimestamp: 123, lotSize: 25, secret: 'private-token' }],
  expiryData: [{ date: '31-12-2026', expiry: '1798704000', expiry_flag: 1, secret: 'private-token' }],
  callOi: 200, putOi: 300, secret: 'private-token',
} }) });

function harness(handler = () => response(), initial = '2026-12-18T04:05:00Z', settings = {}) {
  let clock = Date.parse(initial);
  const calls = [];
  const service = createTandemService({ now: () => clock, requestSpacingMs: 0, timeoutMs: 20,
    ...settings, fetch: async (url, options) => {
      calls.push({ url, options });
      // Advance simulated transport time so service-side quota checks remain real.
      clock += 210;
      return handler(url, options, calls.length);
    } });
  return { service, calls, advance: ms => { clock += ms; }, now: () => clock };
}
const history = service => service.get(session, { includeOptionsChain: false });

test('official FYERS contract requests genuine 15-day 1M and 60-day daily history for five instruments', async () => {
  const { service, calls } = harness();
  const result = await history(service);
  assert.equal(calls.length, 10);
  assert.deepEqual(Object.keys(result.data.instruments), SYMBOLS);
  assert.equal(result.data.closedCandlesOnly, true);
  assert.equal(result.data.analysisTimeframe, '1M');
  assert.equal(result.data.liveIntrabar, false);
  for (const symbol of SYMBOLS) {
    const requests = calls.filter(({ url }) => url.searchParams.get('symbol') === symbol);
    assert.deepEqual(requests.map(({ url }) => url.searchParams.get('resolution')), ['D', '1']);
    for (const { url, options } of requests) {
      const days = url.searchParams.get('resolution') === 'D' ? 60 : 15;
      const span = +url.searchParams.get('range_to') - +url.searchParams.get('range_from');
      assert.ok(span >= days * DAY && span < (days + 1) * DAY);
      assert.equal(url.origin + url.pathname, 'https://api-t1.fyers.in/data/history');
      assert.equal(url.searchParams.get('date_format'), '0');
      assert.equal(url.searchParams.get('cont_flag'), '1');
      assert.equal(options.method, 'GET');
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.Authorization, 'test-app:private-token');
      assert.ok(options.signal instanceof AbortSignal);
    }
  }
  assert.ok(!JSON.stringify(result).includes('private-token'));
});

test('normalization precedes broker side effects and authorization always precedes cache reads', async () => {
  const { service, calls } = harness();
  for (const options of [null, [], 3, 'bad', { unknown: true }, { syncBars: 2 }, { includeOptionsChain: 1 }, { minRR: NaN }]) {
    await assert.rejects(service.get(session, options), error => error instanceof TypeError || error instanceof RangeError);
  }
  assert.equal(calls.length, 0);
  for (const invalid of [null, {}, { ...session, deadline: 0 }, { ...session, deadline: NaN }, { ...session, token: '' }]) {
    await assert.rejects(service.get(invalid), error => error.code === 'auth' && error.status === 401);
  }
  assert.equal(calls.length, 0);
});

test('concurrent loads deduplicate, cached data is immutable, option changes do not refetch history', async () => {
  const { service, calls, advance } = harness();
  const [first, second] = await Promise.all([history(service), history(service)]);
  assert.equal(calls.length, 10);
  first.data.instruments[SYMBOLS[0]].status = 'mutated';
  first.options.executionWindows[0].start = 'mutated';
  assert.notEqual(second.data.instruments[SYMBOLS[0]].status, 'mutated');
  const changed = await service.get(session, { includeOptionsChain: false, executionTimeframe: 3 });
  assert.equal(changed.options.executionTimeframe, 3);
  assert.notEqual(changed.options.executionWindows[0].start, 'mutated');
  advance(20000);
  await history(service);
  assert.equal(calls.length, 10);
});

test('each credential or deadline identity change and explicit clear discards cache', async () => {
  const { service, calls } = harness();
  await history(service);
  for (const next of [{ ...session, token: 'replacement' }, { ...session, appId: 'other-app' },
    { ...session, deadline: session.deadline + 1000 }]) {
    const count = calls.length;
    await service.get(next, { includeOptionsChain: false });
    assert.equal(calls.length - count, 10);
  }
  service.clear();
  const count = calls.length;
  await history(service);
  assert.equal(calls.length - count, 10);
});

test('expiry cannot read fresh cached data or return a pending load', async () => {
  const { service, calls, advance, now } = harness();
  const expiring = { ...session, deadline: now() + 10000 };
  await service.get(expiring, { includeOptionsChain: false });
  const count = calls.length;
  advance(10000);
  await assert.rejects(service.get(expiring), error => error.code === 'auth');
  assert.equal(calls.length, count);
  const pending = harness(() => { pending.advance(100000); return response(); });
  await assert.rejects(pending.service.get({ ...session, deadline: pending.now() + 1000 }), error => error.code === 'auth');
});

test('IST session anchoring admits 09:15, excludes 15:30 and unclosed/misaligned minutes, and keeps real stock volume only', async () => {
  const open = stamp('2026-12-18T03:45:00Z');
  const { service } = harness(url => response(url.searchParams.get('resolution') === 'D'
    ? [candle(stamp('2026-12-17T00:00:00Z')), candle(stamp('2026-12-18T00:00:00Z'))]
    : [candle(open), candle(open + 60, 0), candle(open + 120, -1), candle(open + 180, NaN),
      candle(open + 119), candle(open - 60), candle(stamp('2026-12-18T10:00:00Z'))]), '2026-12-18T03:49:00Z');
  const result = await history(service);
  const index = result.markets[SYMBOLS[0]].frames[0].confirmedBars;
  const stock = result.markets[SYMBOLS[3]].frames[0].confirmedBars;
  assert.equal(index.length, 4);
  assert.equal(index[0].time, open * 1000);
  assert.equal(index[0].endTime, (open + 60) * 1000);
  assert.ok(index.every(bar => !Object.hasOwn(bar, 'volume')));
  assert.deepEqual(stock.map(bar => bar.volume), [100, 0, undefined, undefined]);
  assert.equal(result.data.instruments[SYMBOLS[0]].daily.lastDate, '2026-12-17');
  assert.equal(result.data.instruments[SYMBOLS[0]].rejectedCandles, 1, 'only the in-session off-grid timestamp is malformed');
  assert.ok(result.data.instruments[SYMBOLS[0]].ignoredCandles >= 2, 'unfinished and out-of-session rows are excluded, not treated as bad price evidence');
});

test('conflicting duplicates quarantine the minute; identical duplicates do not double count', async () => {
  const open = stamp('2026-12-18T03:45:00Z');
  const { service } = harness(url => response(url.searchParams.get('resolution') === 'D' ? [] : [
    candle(open + 60), candle(open), candle(open + 60), [open, 100, 111, 90, 106], candle(open),
    [open + 120, 100, 80, 90, 105], ['bad', 100, 110, 90, 105],
  ]));
  const result = await history(service);
  assert.equal(result.data.instruments[SYMBOLS[0]].oneMinute.count, 1);
  assert.equal(result.data.instruments[SYMBOLS[0]].oneMinute.first, (open + 60) * 1000);
  assert.equal(result.data.instruments[SYMBOLS[0]].rejectedCandles, 3);
});

test('gap detection uses actual exchange sessions without inventing holiday bars', async () => {
  const prior = stamp('2026-12-17T00:00:00Z');
  const { service } = harness(url => response(url.searchParams.get('resolution') === 'D'
    ? url.searchParams.get('symbol').startsWith('BSE:') ? [candle(prior)] : []
    : [candle(stamp('2026-12-18T03:45:00Z'))]));
  const result = await history(service);
  assert.ok(!result.data.instruments[SYMBOLS[0]].gaps.some(gap => gap.date === '2026-12-17'));
  assert.equal(result.data.instruments[SYMBOLS[1]].gaps.find(gap => gap.date === '2026-12-17').missingCandles, 375);
  assert.equal(result.decision.action, 'WAIT');
  assert.equal(result.data.ready, false);
  assert.equal(result.data.instruments[SYMBOLS[0]].freshness.calendarVerified, false);
});

test('incremental minute refresh overlaps recent sessions, preserves rejected diagnostics until refetch', async () => {
  const { service, calls, advance } = harness(url => response(url.searchParams.get('resolution') === 'D'
    ? [candle(stamp('2026-12-17T00:00:00Z'))]
    : [candle(stamp('2026-12-18T03:45:00Z')), ['bad']]));
  const first = await history(service);
  assert.equal(first.data.instruments[SYMBOLS[0]].rejectedCandles, 1);
  const count = calls.length;
  advance(61000);
  const second = await history(service);
  assert.equal(calls.length - count, 5);
  assert.ok(calls.slice(count).every(({ url }) => url.searchParams.get('resolution') === '1'));
  assert.ok(calls.slice(count).every(({ url }) => +url.searchParams.get('range_to') - +url.searchParams.get('range_from') < 3 * DAY));
  assert.equal(second.data.instruments[SYMBOLS[0]].rejectedCandles, 1);
});

test('HTTP/body auth failures terminate immediately without returning stale analysis or raw messages', async () => {
  for (const handler of [() => ({ ok: false, status: 401 }),
    () => ({ ok: true, status: 200, json: async () => ({ s: 'error', code: -16, message: 'private-token' }) })]) {
    const { service, calls } = harness(handler);
    await assert.rejects(history(service), error => error.code === 'auth' && error.status === 401 && !error.message.includes('private-token'));
    assert.equal(calls.length, 1);
  }
});

test('optional option-chain permission denial does not invalidate an otherwise usable broker session', async () => {
  const { service } = harness(url => url.pathname.endsWith('options-chain-v3') ? { ok: false, status: 403 } : response());
  const result = await service.get(session);
  assert.equal(result.optionsEnvelope.status, 'unavailable');
  assert.equal(result.optionsEnvelope.errors[0].code, 'permission');
  assert.equal(result.data.instruments[SYMBOLS[0]].errors.length, 0);
});

test('HTTP/body quota failures pause broker calls across clear and honor Retry-After', async () => {
  for (const handler of [() => ({ status: 429, ok: false, headers: { get: () => '120' } }),
    () => ({ status: 200, ok: true, json: async () => ({ s: 'error', code: -429, message: 'private-token' }) })]) {
    const { service, calls, advance } = harness(handler);
    const result = await history(service);
    assert.equal(calls.length, 1);
    assert.equal(result.data.instruments[SYMBOLS[0]].errors[0].code, 'rate_limit');
    assert.ok(!JSON.stringify(result).includes('private-token'));
    service.clear();
    advance(31000);
    await history(service);
    assert.equal(calls.length, 1);
    advance(121000);
    await history(service);
    assert.equal(calls.length, 2);
  }
});

test('local sliding quota stops a burst even when spacing is configured to zero', async () => {
  let clock = Date.parse('2026-12-18T04:05:00Z');
  let calls = 0;
  const service = createTandemService({ now: () => clock, requestSpacingMs: 0, fetch: async () => { calls++; return response(); } });
  const result = await history(service);
  assert.equal(calls, 5);
  assert.equal(result.data.instruments[SYMBOLS[2]].errors[0].code, 'rate_limit');
  clock += 31000;
  await history(service);
  assert.equal(calls, 10);
});

test('timeouts bound transports and body parsing that ignore abort; raw transport errors are sanitized', async () => {
  for (const handler of [() => new Promise(() => {}),
    () => ({ ok: true, status: 200, json: () => new Promise(() => {}) }),
    () => { throw new Error('private-token transport details'); }]) {
    const { service } = harness(handler, undefined, { timeoutMs: 5 });
    const result = await history(service);
    const error = result.data.instruments[SYMBOLS[0]].errors[0];
    assert.ok(['timeout', 'unavailable'].includes(error.code));
    assert.ok(!JSON.stringify(result).includes('private-token'));
  }
});

test('overall history budget prevents later broker side effects after repeated timeouts', async () => {
  const { service, calls } = harness(() => new Promise(() => {}), undefined, { timeoutMs: 5, loadTimeoutMs: 400 });
  const result = await service.get(session);
  assert.equal(calls.length, 2);
  assert.equal(result.data.instruments[SYMBOLS.at(-1)].errors[0].code, 'timeout');
  assert.equal(result.optionsEnvelope.errors[0].code, 'timeout', 'optional chain cannot exceed the history load budget');
});

test('invalid provider bodies never expose arbitrary broker messages', async () => {
  for (const body of [{ s: 'ok', candles: null }, { s: 'error', message: 'private-token' }, null]) {
    const { service } = harness(() => ({ ok: true, status: 200, json: async () => body }));
    const result = await history(service);
    assert.equal(result.data.instruments[SYMBOLS[0]].errors[0].code, 'invalid_data');
    assert.ok(!JSON.stringify(result).includes('private-token'));
  }
});

test('refresh failure retains old candles explicitly stale and blocks new entry', async () => {
  let failed = false;
  const { service, advance } = harness(url => {
    if (failed) throw new Error('private-token');
    return response([candle(stamp(url.searchParams.get('resolution') === 'D' ? '2026-12-17T00:00:00Z' : '2026-12-18T03:45:00Z'))]);
  });
  const first = await history(service);
  failed = true;
  advance(61000);
  const second = await history(service);
  assert.equal(second.data.instruments[SYMBOLS[0]].status, 'stale');
  assert.equal(second.data.instruments[SYMBOLS[0]].oneMinute.last, first.data.instruments[SYMBOLS[0]].oneMinute.last);
  assert.equal(second.decision.action, 'WAIT');
  assert.ok(second.setups.every(setup => !setup.eligible));
});

test('clear during a pending load cancels even an abort-ignoring transport and cannot repopulate cache', async () => {
  let release;
  const { service, calls } = harness((url, options, count) => count === 1 ? new Promise(resolve => { release = resolve; }) : response());
  const pending = history(service);
  await new Promise(resolve => setImmediate(resolve));
  service.clear();
  await assert.rejects(pending, error => error.code === 'cleared');
  release({ status: 429, ok: false, headers: { get: () => '99999' } });
  await new Promise(resolve => setImmediate(resolve));
  const result = await service.get({ ...session, token: 'replacement' }, { includeOptionsChain: false });
  assert.equal(calls.length, 11);
  assert.equal(result.data.instruments[SYMBOLS[0]].status, 'empty');
  assert.equal(calls.at(-1).options.headers.Authorization, 'test-app:replacement');
});

test('option-chain-v3 preserves documented fields and nested Greeks but never invents metadata or timestamps', async () => {
  const { service, calls } = harness(url => url.pathname.endsWith('options-chain-v3') ? chain() : response());
  const result = await service.get(session);
  const call = calls.at(-1);
  assert.equal(call.url.origin + call.url.pathname, 'https://api-t1.fyers.in/data/options-chain-v3');
  assert.deepEqual(Object.fromEntries(call.url.searchParams), { symbol: 'BSE:SENSEX-INDEX', strikecount: '10', timestamp: '', greeks: '1' });
  assert.equal(result.optionsEnvelope.status, 'partial');
  assert.equal(result.optionsEnvelope.quoteTimestamp, null);
  assert.equal(result.optionsEnvelope.freshnessKnown, false);
  assert.equal(result.optionsEnvelope.metadata.status, 'unavailable');
  const row = result.optionsEnvelope.providerData.optionsChain[1];
  assert.deepEqual(row.greeks, { delta: 0.5, gamma: 0.001, theta: -3, vega: 4, iv: 20 });
  assert.equal(row.oi, 200);
  assert.ok(!Object.hasOwn(row, 'lotSize'));
  assert.ok(!Object.hasOwn(row, 'quoteTimestamp'));
  assert.ok(!JSON.stringify(result).includes('private-token'));
  assert.ok(!JSON.stringify(result).includes('must-not-leave'));
  result.optionsEnvelope.providerData.optionsChain[1].ltp = 999;
  assert.equal((await service.get(session)).optionsEnvelope.providerData.optionsChain[1].ltp, 11);
  assert.equal(calls.length, 11);
});

test('chain failures are optional, retain prior envelope as stale, and opt-out makes no chain calls', async () => {
  let failed = false;
  const { service, calls, advance } = harness(url => {
    if (!url.pathname.endsWith('options-chain-v3')) return response();
    if (failed) throw new Error('private-token');
    return chain();
  });
  assert.equal((await history(service)).optionsEnvelope.status, 'disabled');
  assert.equal(calls.length, 10);
  await service.get(session);
  failed = true;
  advance(31000);
  const result = await service.get(session);
  assert.equal(result.optionsEnvelope.status, 'stale');
  assert.equal(result.optionsEnvelope.providerData.optionsChain[1].ltp, 11);
  assert.equal(result.optionsEnvelope.errors[0].code, 'unavailable');
  assert.ok(!JSON.stringify(result).includes('private-token'));
});

test('compacts public bars and stacks after full replay, with total counts and millisecond times', async () => {
  const start = stamp('2026-12-17T03:45:00Z');
  const intraday = Array.from({ length: 375 }, (_, i) => [start + i * 60, 100, 110 + i % 7, 90 - i % 7, 105, 100]);
  const { service } = harness(url => response(url.searchParams.get('resolution') === 'D' ? [candle(start)] : intraday));
  const result = await history(service);
  assert.equal(result.data.instruments[SYMBOLS[0]].oneMinute.count, 375);
  assert.equal(result.historySummary.candles['1M'].total, 375);
  assert.equal(result.candles['1M'].length, 200);
  assert.equal(result.historySummary.markets[SYMBOLS[0]].frames['1M'].total, 375);
  assert.equal(result.markets[SYMBOLS[0]].frames[0].confirmedBars.length, 120);
  assert.ok(result.candles['1M'].every(bar => bar.time > 1e12 && bar.endTime === bar.time + 60000));
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 1000000);
});

test('healthy complete history allows real engine BUY/SELL but a missing historical minute safely blocks entry', async () => {
  for (const scenario of ['aligned-bullish', 'aligned-bearish']) {
    const simulation = generateTandemSimulation(scenario);
    for (const market of Object.values(simulation.markets)) {
      const prior = market.daily[0];
      market.daily.push(...Array.from({ length: 29 }, (_, i) => ({ ...prior, time: prior.time - (16 + i) * DAY })));
      const rows = Array.from({ length: 375 }, (_, i) => ({ ...prior, time: prior.time + i * 60,
        high: prior.open * 1.001, low: prior.open * 0.999, volume: 100 }));
      market.intraday.unshift(...rows);
    }
    const make = gap => harness(url => {
      const market = simulation.markets[url.searchParams.get('symbol')];
      const rows = url.searchParams.get('resolution') === 'D' ? market.daily
        : market.intraday.filter((_, i) => !gap || i !== 5);
      return response(rows.map(row => [row.time, row.open, row.high, row.low, row.close, row.volume]));
    }, new Date(simulation.asOf).toISOString());
    const healthy = await history(make(false).service);
    assert.equal(healthy.data.ready, true);
    assert.equal(healthy.decision.action, scenario === 'aligned-bullish' ? 'BUY' : 'SELL');
    assert.ok(healthy.setups.some(setup => setup.eligible));
    const broken = await history(make(true).service);
    assert.equal(broken.data.ready, false);
    assert.equal(broken.decision.action, 'WAIT');
    assert.ok(broken.setups.every(setup => !setup.eligible));
    assert.ok(broken.decision.reasons.includes('required-history-unavailable'));
    assert.equal(broken.data.instruments[SYMBOLS[0]].gaps[0].missingCandles, 1);
  }
});

test('normal publication lag uses a shared closed boundary without inventing gaps or renewing entry TTL', async () => {
  const simulation = generateTandemSimulation();
  for (const market of Object.values(simulation.markets)) {
    const prior = market.daily[0];
    market.daily.push(...Array.from({ length: 29 }, (_, i) => ({ ...prior, time: prior.time - (16 + i) * DAY })));
    market.intraday.unshift(...Array.from({ length: 375 }, (_, i) => ({ ...prior, time: prior.time + i * 60, high: prior.open * 1.001, low: prior.open * .999, volume: 100 })));
  }
  const now = simulation.asOf + 61000;
  const { service, now: clock } = harness(url => {
    const market = simulation.markets[url.searchParams.get('symbol')], prior = market.daily[0];
    const rows = url.searchParams.get('resolution') === 'D'
      ? [...market.daily, { ...prior, time: stamp('2026-12-18T00:00:00Z') }]
      : [...market.intraday, { ...prior, time: stamp('2026-12-17T10:00:00Z') }, { ...prior, time: Math.floor(now / 60000) * 60 }];
    return response(rows.map(row => [row.time, row.open, row.high, row.low, row.close, row.volume]));
  }, new Date(now).toISOString());
  const result = await service.get(session, { includeOptionsChain: false });
  assert.equal(result.data.ready, true);
  assert.equal(result.asOf, simulation.asOf, 'engine uses the shared observed closed boundary');
  assert.equal(result.data.evaluatedAt, clock(), 'live wall clock remains visible');
  assert.equal(result.data.instruments[SYMBOLS[0]].rejectedCandles, 0);
  assert.equal(result.data.instruments[SYMBOLS[0]].gaps.length, 0);
  assert.equal(result.decision.action, 'BUY');
  const expired = await service.get(session, { includeOptionsChain: false, maxEntryAgeMinutes: 1 });
  assert.equal(expired.decision.action, 'WAIT', 'a lagged analysis boundary must not revive an entry expired on the live clock');
  assert.ok(expired.setups.every(setup => !setup.eligible));
});

test('raw minute history for CRT Pair shares the authenticated cache and never fetches an option chain', async () => {
  const { service, calls } = harness(() => response([[stamp('2026-12-18T03:45:00Z'), 100, 110, 90, 105, 100]]));
  const first = await service.getHistory(session);
  assert.ok(first.markets[SYMBOLS[0]].oneMinute.length);
  const count = calls.length;
  first.markets[SYMBOLS[0]].oneMinute[0].close = 999;
  const second = await service.getHistory(session);
  assert.equal(second.markets[SYMBOLS[0]].oneMinute[0].close, 105);
  assert.equal(calls.length, count);
  assert.ok(calls.every(call => !call.url.pathname.includes('options-chain')));
  await assert.rejects(service.getHistory({ ...session, deadline: 1 }), error => error.code === 'auth');
  assert.equal(calls.length, count);
});

test('CRT Pair reconciliation retries lagged closed index minutes with a ten-second quota bound', async () => {
  const h = harness(() => response([[stamp('2026-12-18T03:45:00Z'), 100, 110, 90, 105, 100]]));
  await h.service.getHistory(session);
  const count = h.calls.length;
  await h.service.getHistory(session, { reconcile: true });
  assert.equal(h.calls.length, count + 3, 'only the three index minute streams are retried');
  await h.service.getHistory(session, { reconcile: true });
  assert.equal(h.calls.length, count + 3);
  h.advance(10001); await h.service.getHistory(session, { reconcile: true });
  assert.equal(h.calls.length, count + 6);
  assert.ok(h.calls.every(call => !call.url.pathname.includes('options-chain')));
});

test('full fifteen-session history stays under one MB while coverage retains the full count', async () => {
  const start = stamp('2026-12-03T03:45:00Z');
  const rows = Array.from({ length: 15 }, (_, day) => Array.from({ length: 375 }, (_, minute) =>
    candle(start + day * DAY + minute * 60))).flat();
  const { service } = harness(url => response(url.searchParams.get('resolution') === 'D'
    ? Array.from({ length: 45 }, (_, day) => candle(start - day * DAY)) : rows), '2026-12-18T10:01:00Z');
  const result = await history(service);
  assert.equal(result.data.instruments[SYMBOLS[0]].oneMinute.count, 5625);
  assert.equal(result.historySummary.markets[SYMBOLS[0]].frames['1M'].total, 5625);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 1000000);
});
