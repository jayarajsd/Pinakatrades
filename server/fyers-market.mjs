import { Worker } from 'node:worker_threads';

export const INDEX_SYMBOLS = ['NSE:NIFTY50-INDEX', 'BSE:SENSEX-INDEX', 'NSE:NIFTYBANK-INDEX'];
export const TANDEM_FEED_SYMBOLS = [...INDEX_SYMBOLS, 'NSE:HDFCBANK-EQ', 'NSE:ICICIBANK-EQ'];
const authErrors = new Set([-8, -15, -16, -17, 401]);

function numeric(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return undefined;
  const result = Number(value);
  return Number.isFinite(result) ? result : undefined;
}

function quote(symbol, value, snapshot, symbols) {
  const price = numeric(snapshot ? value?.lp : value?.ltp);
  if (!symbols.includes(symbol) || price === undefined || price <= 0) return;
  const feedTime = snapshot ? undefined : numeric(value.exch_feed_time);
  return {
    symbol, price, change: numeric(value.ch), changePercent: numeric(value.chp),
    timestamp: feedTime > 0 ? (feedTime < 1e12 ? feedTime * 1000 : feedTime) : undefined,
  };
}

export function openIndexFeed(session, handlers, symbols = INDEX_SYMBOLS) {
  const { appId, token } = session;
  const worker = new Worker(new URL('./fyers-socket-worker.mjs', import.meta.url), {
    workerData: { authorization: `${appId}:${token}`, symbols }, stdout: true, stderr: true,
  });
  // Do not forward SDK output. Broker errors can include request details.
  worker.stdout.resume();
  worker.stderr.resume();
  const snapshot = new AbortController();
  let stopped = false;
  let timeout;

  function close() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timeout);
    snapshot.abort();
    void worker.terminate().catch(() => {});
  }

  function finish(options) {
    if (stopped) return;
    close();
    handlers.closed(options);
  }

  timeout = setTimeout(() => finish(), 15000);
  worker.on('message', (message) => {
    if (stopped) return;
    if (message.event === 'ready') {
      clearTimeout(timeout);
    } else if (message.event === 'quote') {
      clearTimeout(timeout);
      const update = quote(message.data?.symbol, message.data, false, symbols);
      if (update) handlers.quote(update);
    } else if (message.event === 'error') {
      const authorizationRejected = authErrors.has(Number(message.code));
      finish({ authorizationRejected, rejected: authorizationRejected || message.rejected === true });
    }
  });
  worker.on('error', () => finish());
  worker.on('exit', () => finish());

  const endpoint = new URL('https://api-t1.fyers.in/data/quotes');
  endpoint.searchParams.set('symbols', symbols.join(','));
  void fetch(endpoint, {
    redirect: 'error', signal: AbortSignal.any([snapshot.signal, AbortSignal.timeout(8000)]),
    headers: { Authorization: `${appId}:${token}` },
  }).then(async (response) => {
    if (response.status === 401) return finish({ authorizationRejected: true });
    const body = await response.json();
    if (stopped) return;
    if (authErrors.has(Number(body?.code))) return finish({ authorizationRejected: true });
    if (!response.ok || !Array.isArray(body?.d)) return;
    for (const entry of body.d) {
      if (entry.s !== 'ok') continue;
      const update = quote(entry.n, entry.v, true, symbols);
      if (update) handlers.quote(update, true);
    }
  }).catch(() => { /* live streaming is independent of the snapshot */ });
  return close;
}

export function openTandemFeed(session, handlers) {
  return openIndexFeed(session, handlers, TANDEM_FEED_SYMBOLS);
}
