import { openIndexFeed } from './fyers-market.mjs';

export function createMarketWatch(openFeed = openIndexFeed, onAuthorizationRejected = () => {}) {
  let current;

  function send(client, event, data) {
    if (client.destroyed || client.writableEnded) return;
    if (client.writableLength > 64 * 1024) {
      client.destroy();
      return;
    }
    client.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  function stop(feed, notify = false) {
    if (current !== feed) return;
    current = undefined;
    clearTimeout(feed.retry);
    clearTimeout(feed.expiry);
    clearInterval(feed.keepalive);
    feed.close?.();
    if (notify) for (const client of feed.clients) {
      send(client, 'status', { state: 'disconnected', message: 'Authorize with FYERS to resume market data.' });
      client.end();
    }
  }

  function subscribe(client, session) {
    client.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      'x-accel-buffering': 'no',
    });
    client.flushHeaders();
    if (!session.token || session.deadline <= Date.now()) {
      send(client, 'status', { state: 'disconnected', message: 'Authorize with FYERS to receive market data.' });
      return client.end();
    }
    if (current && (current.token !== session.token || current.deadline !== session.deadline)) stop(current, true);
    const feed = current || {
      token: session.token, deadline: session.deadline, clients: new Set(), quotes: new Map(),
      status: { state: 'connecting' }, retryDelay: 2000,
    };
    const start = !current;
    current = feed;
    feed.clients.add(client);
    client.once('close', () => {
      feed.clients.delete(client);
      if (!feed.clients.size) stop(feed);
    });
    send(client, 'status', feed.status);
    if (feed.quotes.size) send(client, 'snapshot', [...feed.quotes.values()]);
    if (!start) return;

    function publishStatus(state, message) {
      feed.status = { state, message };
      for (const conn of feed.clients) send(conn, 'status', feed.status);
    }
    function connect() {
      if (current !== feed) return;
      try {
        feed.close = openFeed(session, {
          quote(quote, snapshot = false) {
            if (current !== feed || (snapshot && feed.quotes.has(quote.symbol))) return;
            feed.quotes.set(quote.symbol, quote);
            if (snapshot) {
              for (const conn of feed.clients) send(conn, 'snapshot', [...feed.quotes.values()]);
              return;
            }
            feed.retryDelay = 2000;
            if (feed.status.state !== 'live') publishStatus('live');
            for (const conn of feed.clients) send(conn, 'quote', quote);
          },
          closed({ rejected = false, authorizationRejected = false } = {}) {
            if (current !== feed) return;
            if (authorizationRejected) {
              stop(feed, true);
              onAuthorizationRejected(session);
              return;
            }
            publishStatus(rejected ? 'unavailable' : 'reconnecting', rejected
              ? 'FYERS did not accept the market-data subscription.' : 'Waiting to restore the FYERS stream.');
            if (rejected) return;
            feed.retry = setTimeout(connect, feed.retryDelay);
            feed.retryDelay = Math.min(feed.retryDelay * 2, 30000);
          },
        });
      } catch {
        publishStatus('unavailable', 'The FYERS data feed could not be started.');
      }
    }
    feed.expiry = setTimeout(() => stop(feed, true), session.deadline - Date.now());
    feed.keepalive = setInterval(() => {
      for (const conn of feed.clients) {
        if (conn.destroyed || conn.writableEnded) continue;
        if (conn.writableLength > 64 * 1024) conn.destroy();
        else conn.write(': keepalive\n\n');
      }
    }, 15000);
    connect();
  }

  return { subscribe, disconnect() { if (current) stop(current, true); } };
}
