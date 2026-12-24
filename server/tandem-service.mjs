import { setTimeout as delay } from 'node:timers/promises';
import { analyzeTandemMarkets, normalizeTandemOptions } from '../shared/tandemEngine.ts';

const SYMBOLS = ['NSE:NIFTY50-INDEX', 'BSE:SENSEX-INDEX', 'NSE:NIFTYBANK-INDEX', 'NSE:HDFCBANK-EQ', 'NSE:ICICIBANK-EQ'];
const DAY = 86400;
const IST = 19800;
const AUTH_CODES = new Set([-8, -15, -16, -17, 401]);
const MESSAGES = {
  auth: 'Authorize with FYERS to load Tandem analysis.',
  cleared: 'Tandem authorization changed. Retry with the current session.',
  timeout: 'FYERS data request timed out.',
  rate_limit: 'FYERS data request quota reached. Requests are paused.',
  unavailable: 'FYERS data is temporarily unavailable.',
  invalid_data: 'FYERS returned invalid market data.',
  permission: 'FYERS refused access to this data endpoint. Check the app permissions and plan.',
};
const dayStart = seconds => Math.floor((seconds + IST) / DAY) * DAY - IST;
const date = seconds => new Date((seconds + IST) * 1000).toISOString().slice(0, 10);
const errorFor = (code, retryAt) => Object.assign(new Error(MESSAGES[code]), {
  code, status: code === 'auth' ? 401 : code === 'permission' ? 403 : code === 'cleared' ? 409 : code === 'rate_limit' ? 429 : 503,
  ...(retryAt ? { retryAt } : {}),
});
const publicError = error => ({ code: error.code, message: error.message, ...(error.retryAt ? { retryAt: error.retryAt } : {}) });

function normalize(rows, resolution, from, to, asOf, symbol) {
  const bars = new Map();
  const conflicts = new Set();
  let rejected = 0, ignored = 0;
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 5) { rejected++; continue; }
    const [time, open, high, low, close, volume] = row;
    if (!Number.isInteger(time) || time <= 0 || time > 1e11) { rejected++; continue; }
    const end = resolution === 'D' ? dayStart(time) + 55800 : time + 60;
    if (time < from || time > to) continue;
    if (end > asOf) { ignored++; continue; }
    if (resolution === '1') {
      const offset = time - dayStart(time) - 33300;
      if (offset < 0 || offset >= 22500) { ignored++; continue; }
      if (offset % 60) { rejected++; continue; }
    }
    if (![open, high, low, close].every(Number.isFinite) || Math.min(open, high, low, close) <= 0 ||
        low > Math.min(open, close) || high < Math.max(open, close) || high < low) { rejected++; continue; }
    const bar = { time, open, high, low, close,
      ...(symbol.endsWith('-EQ') && Number.isFinite(volume) && volume >= 0 ? { volume } : {}) };
    const previous = bars.get(time);
    if (previous && ['open', 'high', 'low', 'close', 'volume'].some(key => previous[key] !== bar[key])) conflicts.add(time);
    bars.set(time, bar);
  }
  for (const time of conflicts) { bars.delete(time); rejected++; }
  return { bars: [...bars.values()].sort((a, b) => a.time - b.time), rejected, ignored };
}

// Replay uses the full history; only the public chart/evidence windows are bounded.
function compact(analysis) {
  const summary = { candles: {}, markets: {}, setups: { total: analysis.setups.length }, events: { total: analysis.events.length } };
  const stack = plan => { if (plan?.targets) { plan.targetCount = plan.targets.length; plan.targets = plan.targets.slice(0, 20); } };
  for (const setup of analysis.setups) {
    setup.targetSnapshotCount = setup.targetSnapshot.length;
    setup.targetSnapshot = setup.targetSnapshot.slice(0, 20);
    setup.trailObservationCount = setup.trailObservations.length;
    setup.trailObservations = setup.trailObservations.slice(-40);
    stack(setup.plan);
  }
  const retained = new Set(analysis.setups.slice(-80));
  for (const setup of analysis.setups) if (setup.eligible || ['waiting', 'confirmed'].includes(setup.status) || setup.id === analysis.decision.setupId) retained.add(setup);
  analysis.setups = analysis.setups.filter(setup => retained.has(setup));
  summary.setups.returned = analysis.setups.length;
  const references = new Set();
  for (const event of analysis.events.slice(-200)) if (event.levelId) references.add(event.levelId);
  for (const setup of analysis.setups) {
    for (const event of Object.values(setup.confirmations)) references.add(event.level.id);
    for (const target of [...setup.targetSnapshot, ...(setup.plan?.targets || [])]) references.add(target.levelId);
  }
  for (const [symbol, market] of Object.entries(analysis.markets)) {
    for (const level of [...market.nearLevels.above, ...market.nearLevels.below]) references.add(level.id);
    const frames = {};
    for (const frame of market.frames) {
      frames[frame.timeframe] = { total: frame.confirmedBars.length, returned: Math.min(120, frame.confirmedBars.length) };
      frame.confirmedBars = frame.confirmedBars.slice(-120);
    }
    const total = market.levels.length;
    const recent = new Set(market.levels.slice(-200));
    market.levels = market.levels.filter(level => recent.has(level) || references.has(level.id));
    summary.markets[symbol] = { frames, levels: { total, returned: market.levels.length } };
  }
  for (const [timeframe, bars] of Object.entries(analysis.candles)) {
    summary.candles[timeframe] = { total: bars.length, returned: Math.min(200, bars.length) };
    analysis.candles[timeframe] = bars.slice(-200);
  }
  analysis.events = analysis.events.slice(-200);
  summary.events.returned = analysis.events.length;
  analysis.historySummary = summary;
  return analysis;
}

function coverage(bars, from, to) {
  return { requestedFrom: from * 1000, requestedTo: to * 1000, count: bars.length,
    first: bars.length ? bars[0].time * 1000 : null, last: bars.length ? bars.at(-1).time * 1000 : null,
    firstDate: bars.length ? date(bars[0].time) : null, lastDate: bars.length ? date(bars.at(-1).time) : null };
}

function diagnostics(stored, asOf, coverageThrough = asOf) {
  const daily = stored.daily?.bars || [];
  const intraday = stored.intraday?.bars || [];
  const intradayFrom = dayStart(asOf - 15 * DAY);
  const present = new Set(intraday.map(bar => bar.time));
  const sessions = new Set([...daily.filter(bar => bar.time >= intradayFrom), ...intraday].map(bar => dayStart(bar.time)));
  const gaps = [];
  for (const day of [...sessions].sort((a, b) => a - b)) {
    let missingCandles = 0;
    for (let time = Math.max(intradayFrom, day + 33300); time + 60 <= Math.min(coverageThrough, day + 55800); time += 60) {
      if (!present.has(time)) missingCandles++;
    }
    if (missingCandles) gaps.push({ date: date(day), missingCandles });
  }
  const lastEnd = intraday.length ? (intraday.at(-1).time + 60) * 1000 : null;
  const today = dayStart(asOf);
  const weekday = new Date((today + IST) * 1000).getUTCDay();
  const nominalSession = weekday !== 0 && weekday !== 6 && asOf >= today + 33360 && asOf < today + 55800;
  const ageMs = lastEnd === null ? null : Math.max(0, asOf * 1000 - lastEnd);
  const stale = nominalSession && (ageMs === null || ageMs > 120000);
  const errors = [stored.daily?.error, stored.intraday?.error].filter(Boolean);
  const rejectedCandles = (stored.daily?.rejected || 0) + (stored.intraday?.rejected || 0);
  return {
    status: errors.length ? (daily.length || intraday.length ? 'stale' : 'unavailable')
      : !daily.length || !intraday.length ? 'empty' : stale ? 'stale'
        : gaps.length || rejectedCandles || daily.length < 30 ? 'partial' : 'ready',
    daily: coverage(daily, dayStart(asOf - 60 * DAY), asOf),
    oneMinute: coverage(intraday, intradayFrom, asOf - 60),
    gaps, rejectedCandles, ignoredCandles: (stored.daily?.ignored || 0) + (stored.intraday?.ignored || 0),
    ignoredScope: 'Known unfinished candles and out-of-session prints are excluded, not malformed regular-session OHLC.', errors,
    freshness: { lastClosedBarAt: lastEnd, ageMs, stale, nominalSession, calendarVerified: false,
      label: 'Candle age, not a live quote timestamp; regular-session schedule is not an exchange calendar.' },
    streams: { dailyFetchedAt: stored.daily?.fetchedAt ?? null, oneMinuteFetchedAt: stored.intraday?.fetchedAt ?? null },
  };
}

// Only documented provider field names survive. Authentication/fyToken and arbitrary broker text never leave this module.
function chainData(data) {
  if (!data || !Array.isArray(data.optionsChain) || !Array.isArray(data.expiryData)) throw errorFor('invalid_data');
  const numeric = ['ask', 'bid', 'ltp', 'ltpch', 'ltpchp', 'strike_price', 'fp', 'fpch', 'fpchp', 'oi', 'oich', 'oichp', 'prev_oi', 'volume'];
  function quote(row) {
    if (!row || typeof row.symbol !== 'string' || !/^BSE:[A-Z0-9&_.-]{1,100}$/.test(row.symbol)) return null;
    const result = { symbol: row.symbol };
    if (['CE', 'PE', ''].includes(row.option_type)) result.option_type = row.option_type;
    for (const key of numeric) if (Number.isFinite(row[key])) result[key] = row[key];
    if (row.greeks && typeof row.greeks === 'object') {
      result.greeks = Object.fromEntries(['delta', 'gamma', 'theta', 'vega', 'iv']
        .filter(key => Number.isFinite(row.greeks[key])).map(key => [key, row.greeks[key]]));
    }
    return result;
  }
  return { optionsChain: data.optionsChain.slice(0, 205).map(quote).filter(Boolean),
    expiryData: data.expiryData.slice(0, 100).filter(row => /^\d{2}-\d{2}-\d{4}$/.test(row?.date) && /^\d{9,12}$/.test(String(row?.expiry)))
      .map(row => ({ date: row.date, expiry: String(row.expiry),
        ...(Number.isFinite(row.expiry_flag) ? { expiry_flag: row.expiry_flag } : {}) })),
    ...Object.fromEntries(['callOi', 'putOi'].filter(key => Number.isFinite(data[key])).map(key => [key, data[key]])) };
}

/** FYERS official docs, verified 2026-12-21:
 * https://fyers.in/api-docs/v3/api/market-data/historical-data/
 * https://fyers.in/api-docs/v3/api/market-data/option-chain/
 * https://fyers.in/api-docs/v3/getting-started/plans-and-limits/
 * Endpoint paths also checked against the official fyers-api-v3@2.5.0 SDK.
 * History: 1m <=100 days/request, daily <=366. Standard data: 5/s, 50/min, 5000/day.
 * Dedicated genuine 1m feed: CRT's 15m data cannot reconstruct 1m candles.
 */
export function createTandemService({ fetch: fetchImpl = globalThis.fetch, now = Date.now,
  timeoutMs = 8000, loadTimeoutMs = 25000, requestSpacingMs = 300 } = {}) {
  if (typeof fetchImpl !== 'function' || typeof now !== 'function') throw new TypeError('Invalid Tandem service dependencies.');
  for (const value of [timeoutMs, loadTimeoutMs]) if (!Number.isFinite(value) || value <= 0) throw new RangeError('Timeouts must be positive finite milliseconds.');
  if (!Number.isFinite(requestSpacingMs) || requestSpacingMs < 0) throw new RangeError('Request spacing must be nonnegative finite milliseconds.');
  let current;
  let queue = Promise.resolve();
  let nextRequest = 0;
  let blockedUntil = 0;
  let requests = [];

  function clear() { current?.controller.abort(); current = undefined; }

  function authorized(session) {
    if (typeof session?.appId !== 'string' || !session.appId || typeof session.token !== 'string' || !session.token ||
        !Number.isFinite(session.deadline) || session.deadline <= now()) { clear(); throw errorFor('auth'); }
  }

  function check(state) {
    if (state.controller.signal.aborted || current !== state) throw errorFor('cleared');
    if (state.deadline <= now()) throw errorFor('auth');
  }

  async function request(state, path, parameters, budgetEnd) {
    const job = queue.then(async () => {
      check(state);
      if (now() >= budgetEnd) throw errorFor('timeout');
      if (blockedUntil > now()) throw errorFor('rate_limit', blockedUntil);
      const wait = Math.max(0, nextRequest - now());
      if (wait) {
        if (now() + wait >= budgetEnd) throw errorFor('timeout');
        try { await delay(wait, undefined, { signal: state.controller.signal }); }
        catch { throw errorFor('cleared'); }
      }
      check(state);
      if (now() >= budgetEnd) throw errorFor('timeout');
      const time = now();
      requests = requests.filter(at => at > time - 86400000);
      for (const [window, limit] of [[1000, 5], [60000, 50], [86400000, 5000]]) {
        const inWindow = requests.filter(at => at > time - window);
        if (inWindow.length >= limit) throw errorFor('rate_limit', inWindow[0] + window);
      }
      requests.push(time);
      nextRequest = time + requestSpacingMs;
      const endpoint = new URL(`https://api-t1.fyers.in/data/${path}`);
      endpoint.search = new URLSearchParams(parameters);
      const controller = new AbortController();
      const signal = AbortSignal.any([state.controller.signal, controller.signal]);
      let timer;
      let onAbort;
      try {
        const body = await Promise.race([
          (async () => {
            const response = await fetchImpl(endpoint, { method: 'GET', headers: { Authorization: `${state.appId}:${state.token}` }, redirect: 'error', signal });
            if (signal.aborted) throw errorFor('cleared');
            check(state);
            if (response.status === 401) throw errorFor('auth');
            if (response.status === 403) throw errorFor('permission');
            if (response.status === 429) {
              const raw = response.headers?.get('retry-after');
              const seconds = raw === null || raw === undefined ? NaN : Number(raw);
              const retryAt = Number.isFinite(seconds) ? now() + seconds * 1000 : Date.parse(raw);
              blockedUntil = Math.max(now() + 60000, Number.isFinite(retryAt) ? retryAt : 0);
              throw errorFor('rate_limit', blockedUntil);
            }
            if (!response.ok) throw errorFor('unavailable');
            const value = await response.json();
            if (signal.aborted) throw errorFor('cleared');
            check(state);
            if (AUTH_CODES.has(Number(value?.code))) throw errorFor('auth');
            if (Number(value?.code) === 403) throw errorFor('permission');
            if (Math.abs(Number(value?.code)) === 429) { blockedUntil = now() + 60000; throw errorFor('rate_limit', blockedUntil); }
            if (value?.s !== 'ok') throw errorFor('invalid_data');
            return value;
          })(),
          new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(errorFor('timeout')); }, Math.min(timeoutMs, Math.max(1, budgetEnd - now()))); }),
          new Promise((_, reject) => { onAbort = () => reject(errorFor('cleared')); state.controller.signal.addEventListener('abort', onAbort, { once: true }); }),
        ]);
        check(state);
        return body;
      } catch (error) {
        check(state);
        if (Object.hasOwn(MESSAGES, error?.code) && error.message === MESSAGES[error.code]) throw error;
        throw errorFor('unavailable');
      } finally { clearTimeout(timer); state.controller.signal.removeEventListener('abort', onAbort); }
    });
    queue = job.catch(() => {});
    return job;
  }

  async function loadHistory(state, budgetEnd) {
    const asOf = Math.floor(now() / 1000);
    for (const symbol of SYMBOLS) {
      const stored = state.histories[symbol] ||= {};
      for (const [name, resolution, days, key] of [
        ['daily', 'D', 60, `${date(asOf)}:${asOf >= dayStart(asOf) + 55800}`],
        ['intraday', '1', 15, Math.floor(asOf / 60)],
      ]) {
        const previous = stored[name];
        if (previous?.key === key && !previous.error) continue;
        const from = dayStart(asOf - days * DAY);
        const to = resolution === '1' ? asOf - 60 : asOf;
        const rangeFrom = previous?.bars.length ? Math.max(from, dayStart(previous.bars.at(-1).time) - DAY) : from;
        try {
          const body = await request(state, 'history', { symbol, resolution, date_format: '0',
            range_from: String(rangeFrom), range_to: String(to), cont_flag: '1' }, budgetEnd);
          if (!Array.isArray(body.candles)) throw errorFor('invalid_data');
          const normalized = normalize(body.candles, resolution, rangeFrom, to, asOf, symbol);
          stored[name] = { bars: [...(previous?.bars || []).filter(bar => bar.time >= from && bar.time < rangeFrom), ...normalized.bars],
            key, rejected: normalized.rejected, ignored: normalized.ignored, fetchedAt: now(), error: null };
        } catch (error) {
          if (['auth', 'cleared'].includes(error.code)) throw error;
          stored[name] = { ...previous, bars: (previous?.bars || []).filter(bar => bar.time >= from), error: publicError(error) };
        }
      }
    }
    check(state);
    state.historyAsOf = asOf * 1000;
    state.historyCachedAt = now();
  }

  async function loadChain(state, budgetEnd) {
    try {
      const body = await request(state, 'options-chain-v3', { symbol: 'BSE:SENSEX-INDEX', strikecount: '10', timestamp: '', greeks: '1' }, Math.min(budgetEnd, now() + timeoutMs + 1000));
      const providerData = chainData(body.data);
      state.chain = { status: providerData.optionsChain.some(row => ['CE', 'PE'].includes(row.option_type)) ? 'partial' : 'empty',
        source: 'FYERS', underlying: 'BSE:SENSEX-INDEX', receivedAt: now(), quoteTimestamp: null, freshnessKnown: false,
        providerData, errors: [], metadata: { status: 'unavailable', reason: 'Option chain does not document lot size, tick size or exchange quote timestamps. Verified contract metadata must be joined separately.' } };
    } catch (error) {
      if (['auth', 'cleared'].includes(error.code)) throw error;
      state.chain = { status: state.chain?.providerData ? 'stale' : 'unavailable', source: 'FYERS', underlying: 'BSE:SENSEX-INDEX',
        receivedAt: state.chain?.receivedAt ?? null, quoteTimestamp: null, freshnessKnown: false,
        ...(state.chain?.providerData ? { providerData: state.chain.providerData } : {}), errors: [publicError(error)], metadata: { status: 'unavailable' } };
    }
    state.chainCachedAt = now();
  }

  async function get(session, options = {}) {
    authorized(session); // Never let cached candles bypass authorization, even for invalid analysis options.
    if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('Options must be an object.');
    const { includeOptionsChain = true, ...engineOptions } = options;
    if (typeof includeOptionsChain !== 'boolean') throw new TypeError('includeOptionsChain must be a boolean.');
    const settings = normalizeTandemOptions(engineOptions);
    if (!current || current.appId !== session.appId || current.token !== session.token || current.deadline !== session.deadline) {
      clear(); current = { appId: session.appId, token: session.token, deadline: session.deadline, controller: new AbortController(), histories: {} };
    }
    const state = current;
    const budgetEnd = now() + loadTimeoutMs;
    try {
      if (state.historyCachedAt === undefined || now() - state.historyCachedAt >= 30000) {
        state.historyPending ||= loadHistory(state, budgetEnd).finally(() => { state.historyPending = undefined; });
        await state.historyPending;
      }
      if (includeOptionsChain && (state.chainCachedAt === undefined || now() - state.chainCachedAt >= 30000)) {
        state.chainPending ||= loadChain(state, budgetEnd).finally(() => { state.chainPending = undefined; });
        await state.chainPending;
      }
      check(state);
      const asOf = now();
      const closedEnds = SYMBOLS.map(symbol => (state.histories[symbol].intraday?.bars.at(-1)?.time ?? 0) + 60);
      const commonEnd = Math.min(...closedEnds);
      const coverageThrough = closedEnds.every(end => end > 60) && asOf >= commonEnd * 1000 && asOf - commonEnd * 1000 <= 120000
        ? commonEnd : Math.floor(asOf / 1000);
      const instruments = Object.fromEntries(SYMBOLS.map(symbol => [symbol, diagnostics(state.histories[symbol], Math.floor(asOf / 1000), coverageThrough)]));
      const markets = Object.fromEntries(SYMBOLS.map(symbol => [symbol, {
        daily: state.histories[symbol].daily?.bars || [], intraday: state.histories[symbol].intraday?.bars || [], status: instruments[symbol].status,
      }]));
      const analysis = analyzeTandemMarkets(structuredClone(markets), coverageThrough * 1000, settings);
      const minute = (asOf / 1000 + IST) % DAY / 60;
      const liveWindow = settings.executionWindows.some(window => {
        const minutes = clock => { const [hours, minutes] = clock.split(':').map(Number); return hours * 60 + minutes; };
        return minute >= minutes(window.start) && minute < minutes(window.end);
      });
      let expiredEntry = false;
      for (const setup of analysis.setups) if (setup.eligible && (!liveWindow || !setup.plan || asOf >= setup.plan.freshUntil || asOf >= setup.plan.expiresAt)) {
        setup.eligible = false; expiredEntry = true;
        setup.reasons.push('Current wall clock no longer permits this entry; the common closed-candle boundary cannot renew its TTL.');
      }
      if (expiredEntry && !analysis.setups.some(setup => setup.eligible)) analysis.decision = { ...analysis.decision, action: 'WAIT', stage: 'MONITOR',
        reasons: [...analysis.decision.reasons, 'Current wall clock is outside the entry window or confirmation freshness deadline.'] };
      const missing = SYMBOLS.filter(symbol => instruments[symbol].status !== 'ready');
      if (missing.length) {
        const reason = 'required-history-unavailable';
        analysis.decision = { ...analysis.decision, action: 'WAIT', reasons: [...new Set([...(analysis.decision?.reasons || []), reason])] };
        for (const setup of analysis.setups || []) {
          setup.eligible = false;
          setup.blockers = [...new Set([...(setup.blockers || []), reason])];
        }
        if (analysis.plan) analysis.plan.eligible = false;
      }
      return { ...compact(analysis), data: {
        source: 'FYERS', mode: 'historical', analysisTimeframe: '1M', closedCandlesOnly: true, liveIntrabar: false,
        refreshIntervalMs: 30000, historyAsOf: state.historyAsOf, fetchedAt: state.historyCachedAt, evaluatedAt: asOf, commonClosedThrough: coverageThrough * 1000,
        ready: !missing.length, requiredUnavailable: missing, instruments,
        label: 'Genuine 1-minute history analyzed through the common observed closed boundary (maximum 2-minute publication lag). Entry TTL uses the current wall clock; not live quotes or orders.',
        limitations: ['Daily history requests 60 calendar days to cover approximately 30 sessions; no missing sessions are fabricated.',
          'Gap checks use actual daily sessions and regular 09:15-15:30 hours; exchange holidays and special sessions are not inferred.',
          'This queue bounds Tandem data calls only; other broker clients share the account-wide FYERS quota.'],
      }, optionsEnvelope: includeOptionsChain ? structuredClone(state.chain) : { status: 'disabled', source: 'FYERS', underlying: 'BSE:SENSEX-INDEX', errors: [] } };
    } catch (error) {
      if (error.code === 'auth' && current === state) clear();
      throw error;
    }
  }
  async function getHistory(session, { reconcile = false } = {}) {
    authorized(session);
    const seconds = Math.floor(now() / 1000), day = dayStart(seconds);
    const weekday = new Date((day + IST) * 1000).getUTCDay();
    const expected = ![0, 6].includes(weekday) && seconds >= day + 33300 ? Math.min(Math.floor(seconds / 60) * 60, day + 55800) : 0;
    if (reconcile && current?.appId === session.appId && current.token === session.token && current.deadline === session.deadline
        && expected > day + 33300 && now() - (current.minuteReconciledAt ?? 0) >= 10000) {
      let missing = false;
      for (const symbol of ['NSE:NIFTY50-INDEX', 'NSE:NIFTYBANK-INDEX', 'BSE:SENSEX-INDEX']) {
        const stream = current.histories[symbol]?.intraday;
        if (stream?.bars.length && stream.bars.at(-1).time + 60 < expected) { stream.key = null; missing = true; }
      }
      if (missing) { current.historyCachedAt = undefined; current.minuteReconciledAt = now(); }
    }
    const result = await get(session, { includeOptionsChain: false });
    const state = current;
    authorized(session);
    if (!state || state.appId !== session.appId || state.token !== session.token || state.deadline !== session.deadline) throw errorFor('cleared');
    check(state);
    return { asOf: now(), markets: Object.fromEntries(SYMBOLS.map(symbol => [symbol, {
      daily: structuredClone(state.histories[symbol].daily?.bars || []),
      oneMinute: structuredClone(state.histories[symbol].intraday?.bars || []),
    }])), data: structuredClone(result.data) };
  }
  return { get, getHistory, clear };
}
