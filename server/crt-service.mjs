import { setTimeout as delay } from 'node:timers/promises';
import { analyzeMarkets } from '../shared/crt-engine.mjs';

const SYMBOLS = ['NSE:NIFTY50-INDEX', 'BSE:SENSEX-INDEX', 'NSE:NIFTYBANK-INDEX'];
const DAY = 86400;
const IST = 19800;
const AUTH_CODES = new Set([-8, -15, -16, -17, 401, 403]);
const messages = {
  auth: 'Authorize with FYERS to load historical analysis.',
  timeout: 'FYERS history request timed out.',
  rate_limit: 'FYERS history rate limit reached. Requests are paused.',
  unavailable: 'Historical data is temporarily unavailable.',
  invalid_data: 'FYERS returned invalid historical candle data.',
  cleared: 'Historical analysis session changed. Retry with the current session.',
};

function failure(code, retryAt) {
  return Object.assign(new Error(messages[code]), {
    code, status: code === 'auth' ? 401 : code === 'rate_limit' ? 429 : code === 'cleared' ? 409 : 503,
    ...(retryAt ? { retryAt } : {}),
  });
}

function date(seconds) { return new Date((seconds + IST) * 1000).toISOString().slice(0, 10); }
function midnight(seconds) { return Math.floor((seconds + IST) / DAY) * DAY - IST; }

function normalize(rows, resolution, asOf, from, to) {
  const bars = new Map();
  const conflicts = new Set();
  const issues = [];
  let rejected = 0;
  const reject = (reason, time) => {
    rejected++;
    if (issues.length < 128) issues.push({ reason, time: Number.isFinite(time) && time > 0 ? time * 1000 : null });
  };
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 5 || !row.slice(0, 5).every(Number.isFinite)) { reject('malformed', row?.[0]); continue; }
    const [time, open, high, low, close] = row;
    if (time <= 0 || !Number.isInteger(time) || Math.min(open, high, low, close) <= 0 ||
        low > Math.min(open, close) || high < Math.max(open, close) || high < low) { reject('invalid-price', time); continue; }
    const end = resolution === 'D' ? midnight(time) + 15.5 * 3600 : time + 900;
    if (time < from || time > to || end > asOf) continue;
    if (resolution !== 'D') {
      const offset = time - midnight(time) - 9.25 * 3600;
      if (offset < 0 || offset >= 6.25 * 3600 || offset % 900 !== 0) { reject('non-regular-session', time); continue; }
    }
    const previous = bars.get(time);
    if (previous && (previous.open !== open || previous.high !== high || previous.low !== low || previous.close !== close)) {
      conflicts.add(time);
    }
    bars.set(time, { time, open, high, low, close });
  }
  for (const time of conflicts) { bars.delete(time); reject('conflicting-duplicate', time); }
  return { bars: [...bars.values()].sort((a, b) => a.time - b.time), rejected, issues };
}

function coverage(bars, from, to) {
  return {
    requestedFrom: from * 1000, requestedTo: to * 1000, count: bars.length,
    first: bars.length ? bars[0].time * 1000 : null,
    last: bars.length ? bars.at(-1).time * 1000 : null,
    firstDate: bars.length ? date(bars[0].time) : null,
    lastDate: bars.length ? date(bars.at(-1).time) : null,
  };
}

function gaps(daily, intraday, asOf, from) {
  const present = new Set(intraday.map(bar => bar.time));
  const sessions = new Set(daily.filter(bar => bar.time >= from).map(bar => midnight(bar.time)));
  // Daily timestamps are the session calendar, not a weekday or shared NSE/BSE calendar.
  for (const bar of intraday) sessions.add(midnight(bar.time));
  const result = [];
  for (const day of [...sessions].sort((a, b) => a - b)) {
    let missing = 0;
    for (let time = day + 9.25 * 3600; time < day + 15.5 * 3600 && time + 900 <= asOf; time += 900) {
      if (time >= from && !present.has(time)) missing++;
    }
    if (missing) result.push({ date: date(day), missingCandles: missing });
  }
  return result;
}

/** Official contract: https://fyers.in/api-docs/v3/api/market-data/historical-data/
 * Standard limits: https://fyers.in/api-docs/v3/getting-started/plans-and-limits/
 * 15m <=100 days/request, D <=366; Standard retention 1y intraday / 5y daily.
 */
export function createCrtService({ fetch: fetchImpl = globalThis.fetch, now = Date.now,
  timeoutMs = 8000, requestSpacingMs = 300 } = {}) {
  let current;
  let nextRequest = 0;

  function clear() {
    current?.controller.abort();
    current = undefined;
  }

  async function request(state, symbol, resolution, from, to) {
    if (state.controller.signal.aborted) throw failure('cleared');
    if (state.deadline <= now()) throw failure('auth');
    if (state.blockedUntil > now()) throw failure('rate_limit', state.blockedUntil);
    const wait = Math.max(0, nextRequest - now());
    nextRequest = Math.max(nextRequest, now()) + requestSpacingMs;
    if (wait) {
      try { await delay(wait, undefined, { signal: state.controller.signal }); }
      catch { throw failure('cleared'); }
    }
    if (state.deadline <= now()) throw failure('auth');
    const endpoint = new URL('https://api-t1.fyers.in/data/history');
    endpoint.search = new URLSearchParams({ symbol, resolution, date_format: '0',
      range_from: String(from), range_to: String(to), cont_flag: '1' });
    const controller = new AbortController();
    const signal = AbortSignal.any([state.controller.signal, controller.signal]);
    let timer;
    try {
      // The race also bounds response.json() and test transports that ignore AbortSignal.
      const response = await Promise.race([
        (async () => {
          const res = await fetchImpl(endpoint, { headers: { Authorization: `${state.appId}:${state.token}` },
            redirect: 'error', signal });
          if (res.status === 401 || res.status === 403) throw failure('auth');
          if (res.status === 429) {
            const header = res.headers?.get('retry-after');
            const retry = Number(header);
            const until = Number.isFinite(retry) ? now() + retry * 1000 : Date.parse(header);
            state.blockedUntil = Math.max(now() + 60000, Number.isFinite(until) ? until : 0);
            throw failure('rate_limit', state.blockedUntil);
          }
          if (!res.ok) throw failure('unavailable');
          const body = await res.json();
          if (AUTH_CODES.has(Number(body?.code))) throw failure('auth');
          if (Math.abs(Number(body?.code)) === 429) {
            state.blockedUntil = now() + 60000;
            throw failure('rate_limit', state.blockedUntil);
          }
          if (body?.s !== 'ok' || !Array.isArray(body.candles)) throw failure('invalid_data');
          return body.candles;
        })(),
        new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(failure('timeout')); }, timeoutMs); }),
      ]);
      if (state.controller.signal.aborted) throw failure('cleared');
      return response;
    } catch (error) {
      if (state.controller.signal.aborted) throw failure('cleared');
      if (Object.hasOwn(messages, error?.code) && error.message === messages[error.code]) throw error;
      throw failure('unavailable');
    } finally { clearTimeout(timer); }
  }

  async function load(state) {
    const asOf = Math.floor(now() / 1000);
    const startDate = new Date(asOf * 1000);
    startDate.setUTCFullYear(startDate.getUTCFullYear() - 3);
    const dailyFrom = midnight(Math.floor(startDate.getTime() / 1000));
    const intradayFrom = midnight(asOf - 90 * DAY);
    const markets = {};
    const instruments = {};
    for (const symbol of SYMBOLS) {
      const stored = state.histories[symbol] ||= {};
      const errors = [];
      for (const [name, resolution, from, chunkDays, key] of [
        ['daily', 'D', dailyFrom, 366, `${date(asOf)}:${asOf >= midnight(asOf) + 15.5 * 3600}`],
        ['intraday', '15', intradayFrom, 100, Math.floor(asOf / 900)],
      ]) {
        if (stored[`${name}Key`] === key) continue;
        const previous = stored[name] || [];
        // Refresh an overlapping session; never synthesize missing prices or sessions.
        const rangeFrom = previous.length ? Math.max(from, midnight(previous.at(-1).time) - DAY) : from;
        const collected = [];
        const issues = [];
        let rejected = 0;
        try {
          const until = resolution === '15' ? asOf - 900 : asOf;
          for (let cursor = rangeFrom; cursor <= until; cursor += chunkDays * DAY) {
            const end = Math.min(until, cursor + chunkDays * DAY - 1);
            const normalized = normalize(await request(state, symbol, resolution, cursor, end), resolution, asOf, cursor, end);
            collected.push(...normalized.bars);
            rejected += normalized.rejected;
            issues.push(...normalized.issues);
          }
          stored[name] = [...new Map([...previous.filter(bar => bar.time < rangeFrom), ...collected]
            .filter(bar => bar.time >= from).map(bar => [bar.time, bar])).values()].sort((a, b) => a.time - b.time);
          stored[`${name}Key`] = key;
          stored[`${name}Rejected`] = rejected;
          stored[`${name}Issues`] = [...(stored[`${name}Issues`] ?? []).filter(issue =>
            rangeFrom > from && (issue.time === null || issue.time < rangeFrom * 1000)), ...issues];
          stored[`${name}FetchedAt`] = now();
        } catch (error) {
          if (error.code === 'auth' || error.code === 'cleared') throw error;
          errors.push({ stream: name, code: error.code, message: error.message, ...(error.retryAt ? { retryAt: error.retryAt } : {}) });
        }
      }
      const daily = (stored.daily || []).filter(bar => bar.time >= dailyFrom);
      const intraday = (stored.intraday || []).filter(bar => bar.time >= intradayFrom);
      const missing = gaps(daily, intraday, asOf, intradayFrom);
      const rejected = (stored.dailyRejected || 0) + (stored.intradayRejected || 0);
      markets[symbol] = { daily, intraday };
      instruments[symbol] = {
        status: errors.length ? (daily.length || intraday.length ? 'stale' : 'unavailable')
          : !daily.length || !intraday.length ? 'empty' : missing.length || rejected ? 'partial' : 'ready',
        daily: coverage(daily, dailyFrom, asOf), intraday: coverage(intraday, intradayFrom, asOf - 900),
        gaps: missing, rejectedCandles: rejected,
        rejectedCandlesScope: 'Most recent successful retrieval per history stream; retained between broker refreshes.', errors,
        streams: { dailyFetchedAt: stored.dailyFetchedAt ?? null, intradayFetchedAt: stored.intradayFetchedAt ?? null },
        quality: Object.fromEntries(['daily', 'intraday'].map(name => [name, {
          rejectedCandles: Math.max(stored[`${name}Rejected`] ?? 0, stored[`${name}Issues`]?.length ?? 0), issues: stored[`${name}Issues`] ?? [],
          errors: errors.filter(error => error.stream === name),
        }])),
        calendar: 'Actual instrument daily timestamps; absent dates are not assumed to be trading sessions.',
      };
    }
    if (state.controller.signal.aborted || current !== state) throw failure('cleared');
    if (state.deadline <= now()) throw failure('auth');
    const fetchedTimes = Object.values(instruments).flatMap(item => Object.values(item.streams)).filter(Number.isFinite);
    return { asOf: asOf * 1000, markets, data: {
      source: 'FYERS', mode: 'historical', closedCandlesOnly: true, refreshIntervalMs: 30000,
      fetchedAt: fetchedTimes.length ? Math.max(...fetchedTimes) : null, computedAt: now(),
      label: 'Closed-candle historical analysis; refreshed every 30 seconds, not tick-by-tick.',
      instruments,
      limitations: ['No exchange holiday calendar is inferred from weekdays.',
        'Gap counts assume regular 09:15-15:30 sessions; special sessions may differ.',
        'Absent daily sessions cannot be distinguished from missing broker daily data.',
        'Historical candle timestamps do not establish live feed freshness.'],
    } };
  }

  async function getHistory(session) {
    if (!session?.appId || !session.token || !Number.isFinite(session.deadline) || session.deadline <= now()) {
      clear(); throw failure('auth');
    }
    if (!current || current.appId !== session.appId || current.token !== session.token || current.deadline !== session.deadline) {
      clear();
      current = { ...session, controller: new AbortController(), histories: {} };
    }
    const state = current;
    if (state.result && now() - state.cachedAt < 30000) return structuredClone(state.result);
    if (!state.pending) {
      state.pending = load(state).then(result => {
        if (current === state) { state.result = result; state.cachedAt = now(); }
        return result;
      }).catch(error => {
        if (error.code === 'auth' && current === state) clear();
        throw error;
      }).finally(() => { state.pending = undefined; });
    }
    return structuredClone(await state.pending);
  }

  async function get(session) {
    const history = await getHistory(session);
    const analysis = analyzeMarkets(history.markets, history.asOf);
    for (const symbol of SYMBOLS) {
      const historyAvailable = ['ready', 'partial'].includes(history.data.instruments[symbol].status);
      for (const signal of analysis.markets[symbol].signals) {
        signal.checklist.push({ key: 'history-available', label: 'FYERS history retrieval succeeded; no stale or unavailable history', passed: historyAvailable });
        if (!historyAvailable) {
          signal.eligible = false;
          signal.blockers.push('history-unavailable');
        }
      }
    }
    return { ...analysis, data: history.data };
  }
  return { get, getHistory, clear };
}
