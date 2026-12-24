<script lang="ts">
  const indices = [
    { symbol: 'NSE:NIFTY50-INDEX', name: 'Nifty 50', exchange: 'NSE' },
    { symbol: 'BSE:SENSEX-INDEX', name: 'SENSEX', exchange: 'BSE' },
    { symbol: 'NSE:NIFTYBANK-INDEX', name: 'Nifty Bank', exchange: 'NSE' },
  ] as const;
  type IndexSymbol = typeof indices[number]['symbol'];
  type StreamState = 'connecting' | 'live' | 'reconnecting' | 'unavailable' | 'disconnected';
  type DisplayState = 'Not authorized' | 'Awaiting' | 'Live' | 'Stale' | 'Unavailable';
  type Quote = {
    price: number;
    change?: number;
    changePercent?: number;
    time?: number;
    timeIsReceipt: boolean;
    receivedAt: number;
    generation: number;
  };

  let { authorized, connectedAt, connectionState, now, navigate }: {
    authorized: boolean;
    connectedAt: number | null;
    connectionState: 'loading' | 'loaded' | 'unavailable';
    now: number;
    navigate: (event: MouseEvent) => void;
  } = $props();

  const staleAfter = 30_000;
  const ist = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'medium',
  });
  const valueFormat = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const changeFormat = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero',
  });

  let quotes = $state<Partial<Record<IndexSymbol, Quote>>>({});
  let streamState = $state<StreamState>('connecting');
  let streamMessage = $state('');
  let generation = $state(0);

  function isNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
  }

  function isTime(value: unknown): value is number {
    return isNumber(value) && value > 0 && value <= 8.64e15;
  }

  function payload(event: MessageEvent): unknown {
    try { return JSON.parse(event.data); }
    catch { return null; }
  }

  function storeQuote(data: unknown, receivedAt: number, snapshot = false) {
    if (!data || typeof data !== 'object') return;
    const { symbol, price, change, changePercent, timestamp } = data as Record<string, unknown>;
    const index = indices.find((item) => item.symbol === symbol);
    if (!index || !isNumber(price)) return;
    // A snapshot may be cached; its receipt time does not make it fresh.
    const timeIsReceipt = !snapshot && !isTime(timestamp);
    const time = isTime(timestamp) ? timestamp : timeIsReceipt ? receivedAt : undefined;
    const previous = quotes[index.symbol];
    if (previous?.time !== undefined && (time === undefined ||
        (!previous.timeIsReceipt && !timeIsReceipt && time < previous.time))) return;
    quotes[index.symbol] = {
      price, change: isNumber(change) ? change : undefined,
      changePercent: isNumber(changePercent) ? changePercent : undefined,
      time, timeIsReceipt, receivedAt, generation,
    };
  }

  function updateStatus(state: StreamState, message = '') {
    // Keep prices visible across an interruption without treating them as fresh on reconnect.
    if (state !== streamState && (state === 'reconnecting' || state === 'unavailable')) generation++;
    streamState = state;
    streamMessage = message;
  }

  $effect(() => {
    if (!authorized) {
      quotes = {};
      streamState = 'connecting';
      streamMessage = '';
      generation = 0;
      return;
    }

    if (typeof EventSource === 'undefined') {
      streamState = 'unavailable';
      return;
    }
    const stream = new EventSource('/api/market-watch/stream');
    stream.addEventListener('status', (event: MessageEvent) => {
      const data = payload(event);
      if (!data || typeof data !== 'object') return;
      const { state, message } = data as Record<string, unknown>;
      if (state === 'connecting' || state === 'live' || state === 'reconnecting' || state === 'unavailable' || state === 'disconnected') {
        updateStatus(state, typeof message === 'string' ? message : '');
        if (state === 'disconnected') {
          quotes = {};
          stream.close();
        }
      }
    });
    stream.addEventListener('quote', (event: MessageEvent) => storeQuote(payload(event), Date.now()));
    stream.addEventListener('snapshot', (event: MessageEvent) => {
      const data = payload(event);
      if (!Array.isArray(data)) return;
      const receivedAt = Date.now();
      for (const quote of data) storeQuote(quote, receivedAt, true);
    });
    stream.addEventListener('error', () => {
      if (streamState !== 'disconnected') updateStatus(stream.readyState === EventSource.CLOSED ? 'unavailable' : 'reconnecting');
    });
    return () => stream.close();
  });

  function age(quote: Quote) {
    return quote.time === undefined ? undefined : Math.max(0, now - Math.min(quote.time, quote.receivedAt));
  }

  function isFresh(quote: Quote) {
    return streamState === 'live' && quote.generation === generation && (age(quote) ?? Infinity) < staleAfter;
  }

  function quoteAge(quote: Quote) {
    const ms = age(quote);
    if (ms === undefined) return 'Quote time unavailable';
    const seconds = Math.floor(ms / 1000);
    if (seconds < 60) return `${seconds}s ago`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s ago`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds / 60) % 60}m ago`;
    return `${Math.floor(seconds / 86400)}d ${Math.floor(seconds / 3600) % 24}h ago`;
  }

  let activeQuotes = $derived(authorized ? Object.values(quotes) : []);
  let latest = $derived(activeQuotes.reduce<Quote | undefined>((newest, quote) =>
    (quote.time ?? 0) > (newest?.time ?? 0) ? quote : newest, undefined));
  let status: DisplayState = $derived(
    connectionState === 'loading' ? 'Awaiting' : connectionState === 'unavailable' ? 'Unavailable'
      : !authorized || streamState === 'disconnected' ? 'Not authorized' : streamState === 'unavailable' ? 'Unavailable'
      : activeQuotes.some(isFresh) ? 'Live' : activeQuotes.length ? 'Stale' : 'Awaiting',
  );
  let description = $derived(
    connectionState === 'loading' ? 'Checking FYERS authorization.'
      : connectionState === 'unavailable' ? 'Could not check FYERS authorization.'
      : !authorized ? 'Authorize FYERS in Broker connection to start receiving quotes.'
      : streamState === 'disconnected' ? streamMessage || 'Authorize FYERS in Broker connection to resume market data.'
      : status === 'Live' ? 'Receiving fresh index quotes.'
      : status === 'Unavailable' ? streamMessage || 'The FYERS quote stream is unavailable.'
      : streamState === 'reconnecting' ? streamMessage || 'Reconnecting to the FYERS quote stream.'
      : status === 'Stale' ? 'Showing last known prices while waiting for fresh quotes.'
      : 'Waiting for fresh quotes from FYERS.',
  );
</script>

<div class="topline"><span>WORKSPACE <b>/</b> MARKETS</span><a href="/" onclick={navigate}>Broker connection &#8599;</a></div>
<header><p class="eyebrow">INDIAN INDICES</p><h1>Market Watch</h1><p>Track Nifty 50, SENSEX and Nifty Bank in one place.</p></header>

<section class="panel" aria-labelledby="ticker-title">
  <div class="panel-head">
    <div class="provider"><span class="provider-mark" aria-hidden="true">F</span><div><h2 id="ticker-title">Index ticker</h2><p>Source: FYERS</p></div></div>
    <span class="badge" class:live={status === 'Live'} class:waiting={status === 'Awaiting' || status === 'Stale'} role="status"><i aria-hidden="true"></i>{status}</span>
  </div>

  <div class="ticker-meta">
    <p>{description}</p>
    <dl>
      <div><dt>Connection authorized</dt><dd>
        {#if isTime(connectedAt)}
          <time datetime={new Date(connectedAt).toISOString()}>{ist.format(connectedAt)} IST</time>
        {:else}&mdash;{/if}
      </dd></div>
      <div><dt>Latest quote</dt><dd>
        {#if latest?.time !== undefined}
          <time datetime={new Date(latest.time).toISOString()}>{ist.format(latest.time)} IST</time>{latest.timeIsReceipt ? ' (received)' : ''}
        {:else}&mdash;{/if}
      </dd></div>
    </dl>
  </div>

  <ul class="ticker-grid">
    {#each indices as { symbol, name, exchange } (symbol)}
      {@const quote = authorized ? quotes[symbol] : undefined}
      {@const quoteStatus = quote ? isFresh(quote) ? 'Live' : 'Stale' : status === 'Live' || status === 'Stale' ? 'Awaiting' : status}
      <li class="ticker-card">
        <div class="ticker-card-head"><h3>{name}</h3><span class="eyebrow">{exchange}</span></div>
        <p class="ticker-price">{quote ? valueFormat.format(quote.price) : '\u2014'}</p>
        <p class="ticker-change" class:up={(quote?.change ?? quote?.changePercent ?? 0) > 0} class:down={(quote?.change ?? quote?.changePercent ?? 0) < 0}>
          {#if quote?.change !== undefined}{changeFormat.format(quote.change)}{/if}
          {#if quote?.changePercent !== undefined}{quote.change !== undefined ? ` (${changeFormat.format(quote.changePercent)}%)` : `${changeFormat.format(quote.changePercent)}%`}{/if}
          {#if quote?.change === undefined && quote?.changePercent === undefined}&mdash;{/if}
        </p>
        <div class="ticker-card-foot">
          <span class="badge" class:live={quoteStatus === 'Live'} class:waiting={quoteStatus === 'Awaiting' || quoteStatus === 'Stale'}>{quoteStatus}</span>
          {#if quote}<span>{quoteAge(quote)}</span>{/if}
        </div>
      </li>
    {/each}
  </ul>
</section>
<footer>PINAKA TRADES <span>FYERS MARKET DATA &middot; NO ORDER EXECUTION</span></footer>
