import test from 'node:test';
import assert from 'node:assert/strict';
import { createCrtService } from '../server/crt-service.mjs';

const SYMBOLS = ['NSE:NIFTY50-INDEX', 'BSE:SENSEX-INDEX', 'NSE:NIFTYBANK-INDEX'];
const DAY = 86400;
const stamp = text => Date.parse(text) / 1000;
const candle = time => [time, 100, 110, 90, 105, 0];
const session = { appId: 'test-app', token: 'private-token', deadline: Date.parse('2027-01-01') };
const response = (candles = []) => ({ ok: true, status: 200, json: async () => ({ s: 'ok', code: 200, candles }) });

function harness(handler = () => response(), initial = '2026-12-18T10:05:00Z') {
  let clock = Date.parse(initial);
  const calls = [];
  const service = createCrtService({ now: () => clock, requestSpacingMs: 0, timeoutMs: 20,
    fetch: async (url, options) => {
      calls.push({ url, options });
      return handler(url, options, calls.length);
    } });
  return { service, calls, advance: ms => { clock += ms; } };
}

test('official history request contract, 90-day intraday and chunked three-year daily', async () => {
  const { service, calls } = harness();
  const result = await service.get(session);
  assert.equal(result.data.mode, 'historical');
  assert.equal(result.data.closedCandlesOnly, true);
  assert.equal(result.data.refreshIntervalMs, 30000);
  assert.deepEqual(Object.keys(result.data.instruments), SYMBOLS);
  for (const symbol of SYMBOLS) {
    const daily = calls.filter(({ url }) => url.searchParams.get('symbol') === symbol && url.searchParams.get('resolution') === 'D');
    assert.equal(daily.length, 3);
    for (let i = 0; i < daily.length; i++) {
      const params = daily[i].url.searchParams;
      assert.ok(+params.get('range_to') - +params.get('range_from') < 366 * DAY);
      if (i) assert.equal(+params.get('range_from'), +daily[i - 1].url.searchParams.get('range_to') + 1);
    }
    const intraday = calls.find(({ url }) => url.searchParams.get('symbol') === symbol && url.searchParams.get('resolution') === '15');
    assert.ok(+intraday.url.searchParams.get('range_to') - +intraday.url.searchParams.get('range_from') < 100 * DAY);
  }
  for (const { url, options } of calls) {
    assert.equal(url.origin + url.pathname, 'https://api-t1.fyers.in/data/history');
    assert.equal(url.searchParams.get('date_format'), '0');
    assert.equal(url.searchParams.get('cont_flag'), '1');
    assert.equal(options.headers.Authorization, 'test-app:private-token');
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
  }
  assert.ok(!JSON.stringify(result).includes('private-token'));
});

test('deduplicates concurrent requests and caches isolated results for 30 seconds', async () => {
  const { service, calls, advance } = harness();
  const [a, b] = await Promise.all([service.get(session), service.get(session)]);
  const count = calls.length;
  assert.equal(count, 12);
  a.data.instruments[SYMBOLS[0]].status = 'mutated';
  assert.notEqual(b.data.instruments[SYMBOLS[0]].status, 'mutated');
  advance(29999);
  assert.notEqual((await service.get(session)).data.instruments[SYMBOLS[0]].status, 'mutated');
  assert.equal(calls.length, count);
  advance(2);
  await service.get(session);
  assert.equal(calls.length, count, 'no candle boundary change means no unnecessary broker request');
});

test('token changes and clear discard cached history', async () => {
  const { service, calls } = harness();
  await service.get(session);
  const initial = calls.length;
  await service.get({ ...session, token: 'replacement' });
  assert.equal(calls.length, initial * 2);
  assert.equal(calls.at(-1).options.headers.Authorization, 'test-app:replacement');
  service.clear();
  await service.get(session);
  assert.equal(calls.length, initial * 3);
});

test('expires sessions before accessing cache and rejects malformed sessions', async () => {
  const { service, calls, advance } = harness();
  for (const invalid of [null, {}, { ...session, deadline: 0 }, { ...session, deadline: NaN }]) {
    await assert.rejects(service.get(invalid), error => error.code === 'auth' && error.status === 401);
  }
  assert.equal(calls.length, 0);
  const expiring = { ...session, deadline: Date.parse('2026-12-18T10:05:10Z') };
  await service.get(expiring);
  const count = calls.length;
  advance(10001);
  await assert.rejects(service.get(expiring), error => error.code === 'auth');
  assert.equal(calls.length, count, 'expired session cannot read a still-fresh cache');
});

test('conflicting duplicates and off-session bars are excluded instead of inventing a price', async () => {
  const time = stamp('2026-12-18T09:30:00Z');
  const { service } = harness(url => response(url.searchParams.get('resolution') === 'D' ? [] : [
    candle(time), [time, 100, 111, 90, 106], candle(time + 1), candle(stamp('2026-12-18T02:00:00Z')),
  ]));
  const result = await service.get(session);
  const instrument = result.data.instruments[SYMBOLS[0]];
  assert.equal(instrument.intraday.count, 0);
  assert.equal(instrument.rejectedCandles, 3);
});

test('rejects invalid response bodies with only a safe public status', async () => {
  for (const body of [{ s: 'ok', candles: null }, { s: 'error', message: 'private-token' }]) {
    const { service } = harness(() => ({ ok: true, status: 200, json: async () => body }));
    const result = await service.get(session);
    assert.equal(result.data.instruments[SYMBOLS[0]].errors[0].code, 'invalid_data');
    assert.ok(!JSON.stringify(result).includes('private-token'));
  }
});

test('cached history retains rejected-candle diagnostics when no broker refetch occurs', async () => {
  const { service, calls, advance } = harness(url => response(url.searchParams.get('resolution') === 'D'
    ? [] : [['bad', 100, 110, 90, 105]]));
  const first = await service.get(session);
  assert.equal(first.data.instruments[SYMBOLS[0]].rejectedCandles, 1);
  const count = calls.length;
  advance(30001);
  const second = await service.get(session);
  assert.equal(calls.length, count, 'no closed candle boundary crossed');
  assert.equal(second.data.instruments[SYMBOLS[0]].rejectedCandles, 1,
    'unchanged history must not silently lose its data-quality warning');
});

test('FYERS provenance preserves real broker fetch times when only analysis is recomputed', async () => {
  const { service, calls, advance } = harness(() => response([]));
  const first = await service.get(session);
  const count = calls.length;
  assert.equal(first.data.source, 'FYERS');
  assert.equal(first.data.instruments[SYMBOLS[0]].streams.intradayFetchedAt, first.data.fetchedAt);
  advance(30001);
  const second = await service.get(session);
  assert.equal(calls.length, count);
  assert.equal(second.data.fetchedAt, first.data.fetchedAt, 'recomputation is not another FYERS fetch');
  assert.ok(second.data.computedAt > first.data.computedAt);
  assert.equal(second.data.instruments[SYMBOLS[0]].streams.intradayFetchedAt,
    first.data.instruments[SYMBOLS[0]].streams.intradayFetchedAt);
});

test('closed bars only, sorted deduplication, invalid OHLC rejection and per-exchange calendars', async () => {
  const closed = stamp('2026-12-18T04:00:00Z');
  const open = stamp('2026-12-18T04:15:00Z');
  const holiday = stamp('2026-12-17T00:00:00Z');
  const { service } = harness(url => {
    const daily = url.searchParams.get('resolution') === 'D';
    const bse = url.searchParams.get('symbol').startsWith('BSE:');
    return response(daily ? [candle(stamp('2026-12-16T00:00:00Z')), ...(bse ? [candle(holiday)] : []), candle(stamp('2026-12-18T00:00:00Z'))]
      : [candle(open), candle(closed), candle(closed), [closed + 1, 100, 80, 90, 105], ['bad', 1, 2, 1, 1]]);
  }, '2026-12-18T04:20:00Z');
  const result = await service.get(session);
  const nse = result.data.instruments[SYMBOLS[0]];
  const bse = result.data.instruments[SYMBOLS[1]];
  assert.equal(nse.intraday.count, 1);
  assert.equal(nse.intraday.last, closed * 1000);
  assert.equal(nse.daily.lastDate, '2026-12-16', 'current daily candle excluded before exchange close');
  assert.ok(nse.rejectedCandles >= 2);
  assert.ok(!nse.gaps.some(gap => gap.date === '2026-12-17'));
  assert.equal(bse.gaps.find(gap => gap.date === '2026-12-17').missingCandles, 25);
  assert.equal(nse.status, 'partial');
});

test('auth HTTP and broker-body failures are sanitized and never returned as stale analysis', async () => {
  for (const handler of [
    () => ({ status: 401, ok: false }),
    () => ({ status: 403, ok: false }),
    () => ({ status: 200, ok: true, json: async () => ({ s: 'error', code: -16, message: 'private-token broker internals' }) }),
  ]) {
    const { service, calls } = harness(handler);
    await assert.rejects(service.get(session), error => error.code === 'auth' && !error.message.includes('private-token'));
    assert.equal(calls.length, 1);
  }
});

test('HTTP and body rate limits pause remaining requests and honor retry-after', async () => {
  for (const handler of [
    () => ({ status: 429, ok: false, headers: { get: () => '120' } }),
    () => ({ status: 200, ok: true, json: async () => ({ s: 'error', code: -429, message: 'private-token' }) }),
  ]) {
    const { service, calls, advance } = harness(handler);
    const result = await service.get(session);
    assert.equal(calls.length, 1);
    assert.equal(result.data.instruments[SYMBOLS[0]].errors[0].code, 'rate_limit');
    assert.ok(!JSON.stringify(result).includes('private-token'));
    advance(31000);
    await service.get(session);
    assert.equal(calls.length, 1);
    advance(121000);
    await service.get(session);
    assert.equal(calls.length, 2);
  }
});

test('bounds timeouts even if injected transport ignores abort and sanitizes network failures', async () => {
  const { service } = harness(() => new Promise(() => {}));
  const result = await service.get(session);
  assert.equal(result.data.instruments[SYMBOLS[0]].errors[0].code, 'timeout');
  const broken = harness(() => { throw new Error('private-token internal transport details'); });
  const unavailable = await broken.service.get(session);
  assert.ok(!JSON.stringify(unavailable).includes('private-token'));
  assert.equal(unavailable.data.instruments[SYMBOLS[0]].status, 'unavailable');
});

test('incrementally refreshes closed 15m candles without refetching all daily history', async () => {
  const { service, calls, advance } = harness(url => response([candle(url.searchParams.get('resolution') === 'D'
    ? stamp('2026-12-18T00:00:00Z') : stamp('2026-12-18T09:45:00Z'))]));
  await service.get(session);
  const count = calls.length;
  advance(15 * 60000);
  await service.get(session);
  assert.equal(calls.length - count, 3);
  assert.ok(calls.slice(count).every(({ url }) => url.searchParams.get('resolution') === '15'));
  assert.ok(calls.slice(count).every(({ url }) => +url.searchParams.get('range_to') - +url.searchParams.get('range_from') < 3 * DAY));
});

test('keeps prior closed history explicitly stale after refresh failure', async () => {
  let failed = false;
  const { service, advance } = harness(url => {
    if (failed) throw new Error('do not disclose');
    return response([candle(url.searchParams.get('resolution') === 'D'
      ? stamp('2026-12-18T00:00:00Z') : stamp('2026-12-18T09:45:00Z'))]);
  });
  const first = await service.get(session);
  failed = true;
  advance(15 * 60000);
  const second = await service.get(session);
  assert.equal(second.data.instruments[SYMBOLS[0]].status, 'stale');
  assert.equal(second.data.instruments[SYMBOLS[0]].intraday.last, first.data.instruments[SYMBOLS[0]].intraday.last);
});

test('failed daily history blocks intraday entries even when intraday candles alone appear eligible', async () => {
  const previous = stamp('2026-12-17T03:45:00Z');
  const intraday = [
    ...Array.from({ length: 25 }, (_, index) => [previous + index * 900, 100, 150, 90, 100]),
    [stamp('2026-12-18T03:45:00Z'), 110, 115, 85, 90],
    [stamp('2026-12-18T04:00:00Z'), 100, 114, 92, 100],
    [stamp('2026-12-18T04:15:00Z'), 100, 114, 92, 100],
    [stamp('2026-12-18T04:30:00Z'), 100, 114, 92, 100],
    [stamp('2026-12-18T04:45:00Z'), 100, 118, 99, 116],
  ];
  const { service } = harness(url => {
    if (url.searchParams.get('resolution') === 'D') throw new Error('private broker details');
    return response(intraday);
  }, '2026-12-18T05:00:00Z');
  const result = await service.get(session);
  assert.equal(result.data.instruments[SYMBOLS[0]].status, 'stale');
  assert.equal(result.markets[SYMBOLS[0]].signals.some(signal => signal.eligible), false);
  assert.ok(result.markets[SYMBOLS[0]].signals.some(signal => signal.blockers.includes('history-unavailable')));
});

test('clear during pending load cannot repopulate cache with old credentials', async () => {
  let release;
  let first = true;
  const { service, calls } = harness(() => {
    if (first) { first = false; return new Promise(resolve => { release = resolve; }); }
    return response();
  });
  const pending = service.get(session);
  service.clear();
  release(response());
  await assert.rejects(pending, error => error.code === 'cleared');
  await service.get({ ...session, token: 'new-token' });
  assert.equal(calls.at(-1).options.headers.Authorization, 'test-app:new-token');
});
