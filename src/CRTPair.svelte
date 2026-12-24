<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import CRTChart from './CRTChart.svelte';
  import CRTPairMatrix from './CRTPairMatrix.svelte';
  import CRTMatch from './CRTMatch.svelte';
  import { CRT_PAIRS } from '../shared/crt-pair-engine.mjs';
  import { record, list, type Fields } from './crt-view';
  import { pairFrameLabel, filteredCrtPairs } from './crt-pair-view';
  import { createCrtPairLiveState, setCrtPairStreamState, observeCrtPairQuote, reconcileCrtPairLive, projectCrtPairLive } from '../shared/crt-pair-live.mjs';

  let { authorized, connectedAt, connectionState, now, navigate, onUnauthorized, matchMode = false }: {
    authorized: boolean; connectedAt: number | null; connectionState: 'loading' | 'loaded' | 'unavailable';
    now: number; navigate: (event: MouseEvent) => void; onUnauthorized: () => void; matchMode?: boolean;
  } = $props();
  const instruments = [
    { symbol: 'NSE:NIFTY50-INDEX', name: 'Nifty 50', exchange: 'NSE' },
    { symbol: 'NSE:NIFTYBANK-INDEX', name: 'Bank Nifty', exchange: 'NSE' },
    { symbol: 'BSE:SENSEX-INDEX', name: 'SENSEX', exchange: 'BSE' },
  ];
  let selected = $state(instruments[0].symbol);
  let historySnapshot = $state<Fields>();
  let liveState = createCrtPairLiveState();
  let renderedLive = $state.raw(liveState);
  let flushTimer: number | undefined;
  let snapshot = $derived(projectCrtPairLive(historySnapshot, renderedLive, now) as Fields | undefined);
  let loading = $state(false), error = $state('');
  let filter = $state('all'), statusOnly = $state(false);
  let opened = $state<Record<string, boolean>>({});
  let rangeChoices = $state<Record<string, string>>({});
  let expanded = $state<string | null>(null);
  let dialog = $state<HTMLDialogElement>();
  let matrixSelected = $state<string | null>(null);
  let refreshNow: ((reconcile?: boolean) => Promise<void>) | undefined;
  const number = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
  const clock = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'medium' });
  const stamp = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? `${clock.format(value)} IST` : 'Unavailable';
  const price = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? number.format(value) : 'Unavailable';
  let market = $derived(record(record(snapshot?.markets)[selected]));
  let frames = $derived(list(market.timeframes).map(record));
  let pairs = $derived(snapshot ? list(market.pairs).map(record) : CRT_PAIRS.map(pair => ({ ...pair, state: 'UNAVAILABLE', label: 'Awaiting FYERS history', reason: 'No confirmed broker analysis is available.' })));
  let visible = $derived(filteredCrtPairs(pairs, filter));
  let live = $derived(record(market.live));
  let transport = $derived(record(record(snapshot?.data).live));
  let historyStale = $derived(!!historySnapshot && (!!error || typeof historySnapshot.asOf !== 'number' || now - historySnapshot.asOf > 90000));
  let stale = $derived(historyStale || transport.regularSession === true && live.status !== 'live');
  let coverage = $derived(record(market.coverage));
  let connectionLabel = $derived(connectionState === 'loading' ? 'Checking connection' : !authorized ? 'Not authorized'
    : historyStale ? 'Cached / stale closed-candle history' : loading && !historySnapshot ? 'Loading FYERS candles'
    : !historySnapshot ? 'Unavailable' : transport.regularSession !== true ? 'Market closed / last confirmed history'
    : live.status === 'live' ? 'FYERS LIVE quotes / closed-candle CRT rules'
    : live.status === 'reconciling' ? 'Live prices / reconciling closed history' : 'Awaiting fresh verified FYERS ticks');
  const findFrame = (timeframe: string) => frames.find(frame => frame.timeframe === timeframe);
  function flushLive(immediate = false) {
    if (immediate) { if (flushTimer !== undefined) window.clearTimeout(flushTimer); flushTimer = undefined; renderedLive = liveState; return; }
    if (flushTimer !== undefined) return;
    flushTimer = window.setTimeout(() => { flushTimer = undefined; renderedLive = liveState; }, 200);
  }
  onDestroy(() => { if (flushTimer !== undefined) window.clearTimeout(flushTimer); });
  function lazyCharts(node: HTMLElement, id: string) {
    if (typeof IntersectionObserver === 'undefined') { opened[id] = true; return; }
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) { opened[id] = true; observer.disconnect(); } }, { rootMargin: '160px' });
    observer.observe(node);
    return { destroy() { observer.disconnect(); } };
  }
  function expand(timeframe: string) { expanded = timeframe; queueMicrotask(() => dialog?.showModal()); }
  async function openPairCharts(id: string) {
    filter = 'all'; statusOnly = false; opened[id] = true; matrixSelected = id;
    await tick();
    const card = [...document.querySelectorAll<HTMLElement>('.pair-card')].find(node => node.dataset.pairId === id);
    card?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    card?.focus({ preventScroll: true });
  }

  $effect(() => {
    const identity = connectedAt;
    if (!authorized) { historySnapshot = undefined; expanded = null; return; }
    let disposed = false, active = false, queued = false, controller: AbortController | undefined;
    let queuedTimer: number | undefined;
    untrack(() => { historySnapshot = undefined; error = ''; });
    async function refresh(reconcile = false) {
      if (disposed) return;
      if (active) { queued ||= reconcile; return; }
      active = true; loading = true; controller = new AbortController();
      const timeout = window.setTimeout(() => controller?.abort(), 60000);
      try {
        const response = await fetch(`/api/crt-pair${reconcile ? '?reconcile=1' : ''}`, { cache: 'no-store', signal: controller.signal });
        const result = await response.json();
        if (response.status === 401) { if (!disposed) { historySnapshot = undefined; expanded = null; onUnauthorized(); } return; }
        if (!response.ok) throw Error(result.error || 'CRT Pair history could not load.');
        if (!result.markets || !Array.isArray(result.pairs) || result.pairs.length !== 13 || !Number.isFinite(result.asOf)) throw Error('Invalid CRT Pair response.');
        if (!disposed) { historySnapshot = result; liveState = reconcileCrtPairLive(liveState, result); flushLive(true); error = ''; }
      } catch (cause) { if (!disposed) error = cause instanceof Error && cause.name !== 'AbortError' ? cause.message : 'CRT Pair request timed out. Previous data is cached context only.'; }
      finally {
        window.clearTimeout(timeout); active = false;
        if (!disposed) {
          loading = false;
          if (queued) { queued = false; if (queuedTimer !== undefined) window.clearTimeout(queuedTimer); queuedTimer = window.setTimeout(() => { queuedTimer = undefined; void refresh(true); }, 500); }
        }
      }
    }
    refreshNow = refresh; void refresh();
    const interval = window.setInterval(() => { void refresh(true); }, 15000);
    return () => { disposed = true; refreshNow = undefined; window.clearInterval(interval); if (queuedTimer !== undefined) window.clearTimeout(queuedTimer); controller?.abort(); };
  });
  $effect(() => {
    void connectedAt;
    liveState = createCrtPairLiveState(); flushLive(true);
    if (!authorized) return;
    let disposed = false;
    const feed = new EventSource('/api/crt-pair/stream');
    const parse = (event: MessageEvent) => { try { return JSON.parse(event.data); } catch { return null; } };
    feed.addEventListener('status', event => {
      const message = parse(event); if (disposed || !message) return;
      liveState = setCrtPairStreamState(liveState, message.state, Date.now()); flushLive(true);
      if (message.state === 'disconnected') { feed.close(); historySnapshot = undefined; onUnauthorized(); }
      else if (message.state === 'live' || message.state === 'reconnecting') void refreshNow?.(true);
    });
    feed.addEventListener('snapshot', event => {
      const values = parse(event); if (disposed || !Array.isArray(values)) return;
      for (const quote of values) liveState = observeCrtPairQuote(liveState, quote, Date.now(), false, historySnapshot);
      flushLive();
    });
    feed.addEventListener('quote', event => {
      const quote = parse(event); if (disposed || !quote) return;
      liveState = observeCrtPairQuote(liveState, quote, Date.now(), true, historySnapshot); flushLive();
    });
    feed.onerror = () => { if (!disposed) { liveState = setCrtPairStreamState(liveState, 'reconnecting', Date.now()); flushLive(true); void refreshNow?.(true); } };
    return () => { disposed = true; feed.close(); };
  });
  let lastClockMinute = -1;
  $effect(() => {
    const minute = Math.floor(now / 60000);
    if (minute !== lastClockMinute) { const previous = lastClockMinute; lastClockMinute = minute; if (previous !== -1 && authorized) void refreshNow?.(true); }
  });
</script>

<div class="crt-pair-page">
  <header class="pair-heading"><p class="eyebrow">{matchMode ? 'CROSS-INDEX CONTEXT / FYERS' : 'MULTI-TIMEFRAME CONTEXT / FYERS'}</p><h1>{matchMode ? 'CRT Match' : 'CRT Pair'}</h1><p>{matchMode ? 'Nifty, Bank Nifty and Sensex. Compare confirmed CRT directions on the same timeframe.' : 'Two confirmed candle-range objectives. One clear alignment view. Not an automatic entry signal.'}</p></header>
  <section class="pair-status panel"><div><strong data-testid="pair-data-status">{connectionLabel}</strong>
    <p>Closed-history analysis: {stamp(historySnapshot?.asOf)} / last observed quote: {stamp(live.timestamp)} / current clock: {stamp(now)}.</p>
    <p>FYERS streaming updates are coalesced at 200 ms. Broker history reconciles at minute boundaries, reconnects and every 15 seconds.</p>
    <p>{matchMode ? '12 timeframes / 3 index comparisons per timeframe' : '13 pairs'} / genuine 1M constituents / session 09:15-15:30 IST. New CRTs and invalidation require verified closes, never partial tick candles.</p>
  </div><div class="pair-controls"><button class="secondary" disabled={!authorized || loading} onclick={() => { void refreshNow?.(true); }}>{loading ? 'Refreshing...' : 'Refresh'}</button>{#if !matchMode}<label><input type="checkbox" bind:checked={statusOnly} /> Status only</label><label>Show<select bind:value={filter}><option value="all">All 13 pairs</option><option value="ALIGNED">Aligned</option><option value="WAITING">Waiting for lower CRT</option><option value="CONFLICTED">Conflicting</option><option value="NO_HIGHER_CRT">No higher CRT</option><option value="UNAVAILABLE">Data unavailable</option></select></label>{/if}</div></section>
  {#if !authorized}<p class="pair-warning">Authorize in <a href="/" onclick={navigate}>Broker connection</a> to load genuine history. This tab has no demo or simulated fallback.</p>{/if}
  {#if error}<p class="pair-warning" role="alert">{error}</p>{/if}
  {#if stale}<p class="pair-warning">The displayed relationships are cached evidence, not current alignment. Charts do not certify a live trade.</p>{/if}
  {#if matchMode}
    <CRTMatch {snapshot} {now} stale={historyStale} onOpen={(symbol, timeframe) => { selected = symbol; expand(timeframe); }} />
  {:else}
  <div class="pair-instruments" aria-label="CRT Pair instruments">{#each instruments as instrument}
    {@const item = record(record(snapshot?.markets)[instrument.symbol])}
    {@const itemPairs = list(item.pairs).map(record)}
    {@const tick = record(item.live)}
    <button class:chosen={selected === instrument.symbol} aria-pressed={selected === instrument.symbol} onclick={() => { selected = instrument.symbol; expanded = null; }}><strong>{instrument.name}</strong><b class="pair-live-price">{price(tick.price)}</b><span>{instrument.exchange} / {itemPairs.filter(pair => pair.state === 'ALIGNED').length} aligned / {itemPairs.filter(pair => pair.state === 'WAITING').length} waiting / {itemPairs.filter(pair => pair.state === 'CONFLICTED').length} conflicting</span><small>{tick.fresh === true ? 'LIVE observed quote' : 'Last quote / not verified live'} / {stamp(tick.timestamp)}</small><small>Observed context, not independent entry permission.</small></button>
  {/each}</div>
  <p class="pair-help">A bullish higher CRT with no active lower CRT waits for a bullish lower formation; shorts mirror this. An opposing lower CRT or both directions on either timeframe is a conflict. Chart selection never changes the pair classification.</p>

  <CRTPairMatrix {pairs} {frames} {filter} instrument={instruments.find(item => item.symbol === selected)?.name ?? selected}
    asOf={typeof snapshot?.asOf === 'number' ? snapshot.asOf : now} {stale} onOpen={id => { void openPairCharts(id); }} />

  <div class="pair-grid" data-testid="crt-pair-grid">{#each visible as pair (String(pair.id))}
    {@const high = String(pair.higher)}{@const low = String(pair.lower)}
    {@const higher = findFrame(high)}{@const lower = findFrame(low)}
    <article class="pair-card panel" tabindex="-1" class:matrix-selected={matrixSelected === pair.id} class:aligned={pair.state === 'ALIGNED' && !stale && !pair.liveWarning} class:waiting={pair.state === 'WAITING' && !stale} class:conflict={pair.state === 'CONFLICTED' && !stale} class:live-risk={Boolean(pair.liveWarning)} data-pair-id={String(pair.id)} use:lazyCharts={String(pair.id)}>
      <div class="pair-card-head"><div><h2>{high} + {low}</h2><p>{pairFrameLabel(higher)} + {pairFrameLabel(lower)}</p></div><span class="badge" class:live={pair.state === 'ALIGNED' && !stale && !pair.liveWarning}>{pair.liveWarning ? 'BOUNDARY RISK / CLOSE PENDING' : stale ? 'CACHED CONTEXT' : String(pair.label)}</span></div>
      <p class="pair-reason">{String(pair.reason)}</p>
      {#if pair.liveWarning}<p class="pair-amber pair-reason">{String(pair.liveWarning)}</p>{/if}
      <div class="pair-frame-summary">{#each [high, low] as timeframe}
         {@const frame = findFrame(timeframe)}
         {@const observed = record(frame?.live)}
        <div><strong>{timeframe} / {pairFrameLabel(frame)}</strong><p>{list(frame?.activeRanges).length} observed active ranges / last close {stamp(frame?.lastConfirmedAt)}</p>
          {#each list(frame?.activeRanges).map(record) as range}<p><span class:bull={range.direction === 'bullish'} class:bear={range.direction === 'bearish'}>{range.direction === 'bullish' ? 'Bullish' : 'Bearish'} objective {price(range.target)}</span>{#if observed.fresh === true && typeof observed.price === 'number' && typeof range.target === 'number'} / {price(Math.abs(range.target - observed.price))} points from live quote{/if} / swept extreme {price(range.sweepExtreme)} / formed {stamp(range.confirmedAt)}</p>{:else}<p>{frame?.available === true ? `No confirmed active ${timeframe} CRT in the supplied history.` : 'History unavailable or insufficient; do not infer absence.'}</p>{/each}
          {#if frame?.developing}<p class="pair-amber">Developing {timeframe} candle: not a confirmed CRT.</p>{/if}
          {#if observed.candidateDirection}<p class="pair-amber">Live {String(observed.candidateDirection)} candidate / UNCONFIRMED, no active CRT added.</p>{/if}
          {#if observed.closePending}<p class="pair-amber">Awaiting verified {timeframe} close through {stamp(observed.expectedClose)}.</p>{/if}
        </div>
      {/each}</div>
      {#if !statusOnly}<div class="pair-charts">{#if opened[String(pair.id)]}{#each [high, low] as timeframe}
        {@const frame = findFrame(timeframe)}
        <section><div class="pair-chart-head"><h3>{timeframe} / active CRT map</h3><button class="text-button" disabled={!frame} onclick={() => expand(timeframe)} aria-label={`Expand ${String(pair.id)} ${timeframe} chart`}>Expand</button></div>
          <CRTChart {frame} signals={[]} exits={[]} chartKey={`${selected}:${timeframe}`} {timeframe} evidenceOnly={stale || frame?.available !== true} now={typeof snapshot?.asOf === 'number' ? snapshot.asOf : now}
            selectedRangeId={rangeChoices[`${selected}:${timeframe}`]} onRangeChange={(id: string) => rangeChoices[`${selected}:${timeframe}`] = id} />
        </section>
      {/each}{:else}<button class="secondary pair-chart-placeholder" onclick={() => opened[String(pair.id)] = true}>Load {high} and {low} charts</button>{/if}</div>{/if}
    </article>
  {:else}<p class="pair-empty">No pairs match this filter. Missing data does not qualify as waiting for a new CRT.</p>{/each}</div>

  {/if}
  <details class="pair-data"><summary>Source, history coverage and interpretation</summary><p>FYERS raw history only. 1M/3M/5M have approximately 15 calendar days; higher frames use approximately 90 calendar days of 15M and 3 years of daily candles. Older unseen lower-frame ranges cannot be certified as absent. No active CRT means none remains active in the supplied history, not that one has never formed.</p><p>Higher history last fetched: {stamp(record(snapshot?.data).higherFetchedAt)}. Minute source cache checked: {stamp(record(snapshot?.data).minuteCacheCheckedAt)}. A cache check is not necessarily a new broker request; each chart shows its last closed candle.</p><p>Higher status: {String(record(coverage.higher).status ?? 'unavailable')}. Minute status: {String(record(coverage.oneMinute).status ?? 'unavailable')}. Calendar verification is unavailable; valid ranges carry across sessions until objective completion or own-timeframe invalidation is observed.</p><p>Finer 1M observations refine target touches and gap-return/re-sweep paths. Counts can update earlier or differ from CRT Monitor where it has only 15M evidence. No new entry or order-block confirmation is inferred by comparing CRTs.</p><ul>{#each list(market.limitations).slice(0, 18) as limitation}<li>{String(limitation)}</li>{/each}</ul><a href="/crt" onclick={navigate}>Open CRT Monitor for the separate entry checklist</a></details>
</div>

{#if expanded}
  {@const frame = findFrame(expanded)}
  <dialog class="pair-dialog" bind:this={dialog} onclose={() => expanded = null} aria-labelledby="pair-expanded-title"><div class="pair-card-head"><h2 id="pair-expanded-title">{instruments.find(item => item.symbol === selected)?.name} / {expanded}</h2><button class="secondary" onclick={() => expanded = null}>Close chart</button></div><div class="pair-dialog-body"><p>CRT {matchMode ? 'match' : 'pair'} context only. No entry signal is generated by alignment.</p><CRTChart {frame} signals={[]} exits={[]} chartKey={`${selected}:${expanded}`} timeframe={expanded} evidenceOnly={stale || frame?.available !== true} expanded now={typeof snapshot?.asOf === 'number' ? snapshot.asOf : now}
    selectedRangeId={rangeChoices[`${selected}:${expanded}`]} onRangeChange={(id: string) => rangeChoices[`${selected}:${expanded}`] = id} /></div></dialog>
{/if}

<style>
  .crt-pair-page{min-width:0}.pair-heading{padding:26px 0 22px}.pair-heading h1{font-size:50px}.pair-heading>p:last-child{font-size:13px;color:var(--muted)}.pair-status{padding:16px;display:flex;justify-content:space-between;align-items:start;gap:18px}.pair-status p,.pair-help,.pair-reason{font-size:12px;color:var(--muted)}.pair-status p{margin-top:5px}.pair-controls{display:flex;align-items:center;gap:12px;flex-wrap:wrap}.pair-controls label{display:flex;align-items:center;gap:6px;font-size:12px;margin:0}.pair-controls input{width:auto}select{max-width:100%;min-width:0;border:1px solid var(--input-border);border-radius:5px;padding:7px;background:var(--surface);color:var(--text);font-size:12px}.pair-instruments{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin:16px 0}.pair-instruments button{display:grid;gap:5px;text-align:left;padding:15px;border:1px solid var(--line);background:var(--surface);color:var(--text);border-radius:8px;min-width:0}.pair-instruments .chosen{background:var(--selected);border-color:var(--active-border);box-shadow:inset 0 3px var(--active-border)}.pair-instruments span{font-size:12px}.pair-instruments small{font-size:10px}.pair-help{margin:12px 0 16px}.pair-grid{display:grid;gap:18px}.pair-card{overflow:hidden}.pair-card.aligned{border-color:var(--active-border);box-shadow:inset 3px 0 var(--active-border)}.pair-card.waiting{border-left:3px solid var(--warning-text)}.pair-card.conflict{border-left:3px solid var(--danger)}.pair-card-head{display:flex;justify-content:space-between;gap:14px;align-items:start;padding:16px;border-bottom:1px solid var(--line)}h2{font-size:18px}h3{font-size:13px;margin:0}.pair-card-head p{font-size:12px;margin-top:4px;color:var(--muted)}.pair-card-head .badge{white-space:normal;text-align:right}.pair-reason{padding:10px 16px}.pair-frame-summary,.pair-charts{display:grid;grid-template-columns:1fr 1fr;gap:16px;padding:0 16px 16px}.pair-frame-summary>div{background:var(--surface-subtle);border:1px solid var(--line);padding:12px;border-radius:7px;min-width:0}.pair-frame-summary strong{font-size:12px}.pair-frame-summary p{font-size:11px;color:var(--muted);margin-top:6px;overflow-wrap:anywhere}.bull{color:var(--green)}.bear{color:var(--danger)}.pair-amber{color:var(--warning-text)!important}.pair-chart-head{display:flex;justify-content:space-between;align-items:center;gap:10px}.pair-charts>section{min-width:0}.pair-chart-placeholder{min-height:220px;grid-column:1/-1}.pair-warning{padding:12px;border-radius:6px;background:var(--warning-bg);color:var(--warning-text);font-size:12px;margin-top:12px}.pair-data{margin-top:20px;font-size:12px;color:var(--muted)}.pair-data summary{cursor:pointer;color:var(--green)}.pair-data p{margin-top:10px}.pair-empty{padding:18px;color:var(--muted);font-size:13px}.pair-dialog{width:min(1200px,calc(100% - 24px));max-height:92dvh;padding:0;border:1px solid var(--line);border-radius:10px;background:var(--surface);color:var(--text)}.pair-dialog::backdrop{background:#000a}.pair-dialog-body{padding:16px;min-width:0}.pair-dialog-body>p{font-size:12px;color:var(--muted)}
  @media(min-width:1800px){.pair-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
  .pair-card.matrix-selected{outline:2px solid var(--active-border);outline-offset:3px;scroll-margin-top:20px}
  .pair-card.live-risk{border-left:3px solid var(--warning-text)}.pair-live-price{font:700 20px ui-monospace,monospace;overflow-wrap:anywhere}
  @media(max-width:900px){.pair-status{display:block}.pair-controls{margin-top:14px}}
  @media(max-width:700px){.pair-frame-summary,.pair-charts{grid-template-columns:minmax(0,1fr)}.pair-instruments{gap:6px}.pair-instruments button{padding:10px 7px}.pair-instruments strong{font-size:12px}.pair-instruments span{font-size:10px}.pair-instruments small{display:none}.pair-card-head{flex-wrap:wrap}.pair-card-head .badge{text-align:left}.pair-heading h1{font-size:42px}}
</style>
