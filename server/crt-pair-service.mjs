import { analyzeCrtPairs } from '../shared/crt-pair-engine.mjs';
import { chartWindow } from './crt-response.mjs';

export const CRT_PAIR_SYMBOLS = ['NSE:NIFTY50-INDEX', 'NSE:NIFTYBANK-INDEX', 'BSE:SENSEX-INDEX'];
const failure = code => Object.assign(new Error(code === 'auth' ? 'Authorize FYERS to load CRT Pair.' : 'CRT Pair session changed.'), { code, status: code === 'auth' ? 401 : 409 });

export function createCrtPairService(higherHistory, minuteHistory, { now = Date.now } = {}) {
  let current;
  function clear() { current = undefined; }
  async function source(service, session, options) {
    try {
      const history = await service.getHistory(session, options);
      if (!history?.markets || !history.data?.instruments) throw Error('Invalid history response');
      return history;
    }
    catch (error) {
      if (['auth', 'cleared'].includes(error.code)) throw error;
      return { markets: {}, data: { source: 'FYERS', instruments: {}, error: 'Broker history is unavailable; no substitute candles were generated.' } };
    }
  }
  return {
    clear,
    async get(session, { reconcile = false } = {}) {
      if (typeof session?.appId !== 'string' || !session.appId || typeof session.token !== 'string' || !session.token || !Number.isFinite(session.deadline) || session.deadline <= now()) { clear(); throw failure('auth'); }
      if (!current || current.appId !== session.appId || current.token !== session.token || current.deadline !== session.deadline) {
        current = { appId: session.appId, token: session.token, deadline: session.deadline };
      }
      const state = current;
      if (state.result && now() - state.computedAt < (reconcile ? 5000 : 30000)) return structuredClone(state.result);
      state.pending ||= (async () => {
        // Sequential loaders share the existing caches and avoid a new parallel burst of broker calls.
        const higher = await source(higherHistory, session);
        if (current !== state) throw failure('cleared');
        if (session.deadline <= now()) throw failure('auth');
        const minute = await source(minuteHistory, session, { reconcile });
        if (current !== state) throw failure('cleared');
        if (session.deadline <= now()) throw failure('auth');
        const markets = Object.fromEntries(CRT_PAIR_SYMBOLS.map(symbol => {
          const high = higher.markets[symbol] ?? {}, low = minute.markets[symbol] ?? {};
          const highData = higher.data.instruments[symbol], lowData = minute.data.instruments[symbol];
          return [symbol, { daily: high.daily ?? [], intraday: high.intraday ?? [], oneMinute: low.oneMinute ?? [],
            historyStatus: highData?.status ?? 'unavailable',
            minuteStatus: lowData?.status === 'ready' ? 'ready' : 'unavailable' }];
        }));
        const analysis = analyzeCrtPairs(markets, now());
        for (const market of Object.values(analysis.markets)) {
          market.timeframes = market.timeframes.map(frame => ({ ...frame, ...chartWindow(frame),
            confirmedBarCount: frame.confirmedBars.length, confirmedBars: frame.confirmedBars.slice(-2),
            retiredRangeCount: frame.retiredRanges.length, retiredRanges: [...frame.retiredRanges].sort((a, b) => b.retirementObservedAt - a.retirementObservedAt).slice(0, 5) }));
          market.coverage = { higher: higher.data.instruments[market.symbol] ?? { status: 'unavailable' },
            oneMinute: minute.data.instruments[market.symbol] ?? { status: 'unavailable' } };
        }
        const result = { ...analysis, data: { source: 'FYERS', mode: 'closed-candle-analysis', refreshIntervalMs: 30000,
          computedAt: now(), higherFetchedAt: higher.data.fetchedAt ?? null, minuteCacheCheckedAt: minute.data.fetchedAt ?? null,
          higherCoverage: 'Approximately 3 years daily and 90 calendar days 15M', minuteCoverage: 'Approximately 15 calendar days genuine 1M',
          limitations: ['History is shared with CRT and Tandem; no simulation fallback and no option-chain requests.',
            'Charts and pair states are observed-history context, not live ticks, signals, orders or fills.'],
          errors: [higher.data.error, minute.data.error].filter(Boolean) } };
        if (current !== state) throw failure('cleared');
        if (session.deadline <= now()) throw failure('auth');
        state.result = result; state.computedAt = now();
        return result;
      })().finally(() => { state.pending = undefined; });
      return structuredClone(await state.pending);
    },
  };
}
