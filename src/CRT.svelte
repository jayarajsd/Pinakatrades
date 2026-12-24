<script lang="ts">
  import { record, list, selectSignals, frameStates, targetLevels, type Value, type Fields } from './crt-view';
  import CRTChart from './CRTChart.svelte';
  type Snapshot = { schemaVersion: number; asOf: number; markets: Record<string, Fields>; defaults?: Value; session?: Value; limitations?: Value; data?: Value };
  let { authorized, connectedAt, connectionState, now, navigate, onUnauthorized }: {
    authorized: boolean; connectedAt: number | null;
    connectionState: 'loading' | 'loaded' | 'unavailable'; now: number;
    navigate: (event: MouseEvent) => void;
    onUnauthorized: () => void;
  } = $props();
  const instruments = [
    { symbol: 'NSE:NIFTY50-INDEX', name: 'Nifty 50' },
    { symbol: 'BSE:SENSEX-INDEX', name: 'SENSEX' },
    { symbol: 'NSE:NIFTYBANK-INDEX', name: 'Nifty Bank' },
  ];
  const timeframes = ['MN', 'W', 'D', '4H', '3H', '2H', '1H', '30M', '15M'];
  const ist = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'medium' });
  const numbers = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 });
  let selected = $state(instruments[0].symbol);
  let snapshot = $state<Snapshot | null>(null);
  let receivedAt = $state<number | null>(null);
  let error = $state('');
  let loading = $state(false);
  let listLimit = $state(20);
  let showHistory = $state(false);
  let expandedFrame = $state<string | null>(null);
  let chartDialog = $state<HTMLDialogElement>();
  let selectedRanges = $state<Record<string, string>>({});
  let refreshNow: (() => Promise<void>) | undefined;
  let market = $derived(authorized ? snapshot?.markets[selected] : undefined);
  let bias = $derived(record(market?.bias));
  let frames = $derived(list(market?.timeframes));
  let chartSignals = $derived(list(market?.signals).map(record));
  let chartExits = $derived(list(market?.exits).map(record));
  let history = $derived(record(snapshot?.data));
  let instrumentData = $derived(record(record(history.instruments)[selected]));
  let signalGroups = $derived(selectSignals(market));
  let aPlus = $derived(signalGroups.aPlus);
  let developing = $derived(record(market?.developing1H));
  let stale = $derived(!!snapshot && (!!error || instrumentData.status === 'stale' || now - snapshot.asOf > 90_000 || now - (receivedAt ?? 0) > 90_000));
  let noData = $derived(instrumentData.status === 'empty' || (market !== undefined && market.lastPrice === null));
  let unavailable = $derived(instrumentData.status === 'unavailable' || (snapshot !== null && !market));
  let evidenceOnly = $derived(stale || noData || unavailable);
  let status = $derived(connectionState === 'loading' ? 'Checking authorization' : connectionState === 'unavailable' ? 'Authorization unavailable'
    : !authorized ? 'Not authorized' : error ? snapshot ? 'Stale' : 'Unavailable' : stale ? 'Stale'
    : unavailable ? 'Unavailable' : noData ? 'No candle data' : snapshot ? 'Analysis available' : 'Awaiting data');

  function label(key: string) { return key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' '); }
  function timestamp(value: unknown) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 8.64e15 ? `${ist.format(value)} IST` : 'Unavailable';
  }
  function scalar(value: Value | undefined, key = ''): string {
    if (value === undefined || value === null) return 'Unavailable';
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    if (typeof value === 'number') return !Number.isFinite(value) ? 'Unavailable' : /(?:At|Time)$/.test(key) || ['time', 'asOf', 'at', 'requestedFrom', 'requestedTo', 'first', 'last'].includes(key) ? timestamp(value) : numbers.format(value);
    return String(value);
  }
  function expandChart(timeframe: string) {
    expandedFrame = timeframe;
    queueMicrotask(() => chartDialog?.showModal());
  }

  $effect(() => {
    const sessionKey = connectedAt;
    if (!authorized) { snapshot = null; receivedAt = null; error = ''; loading = false; return; }
    let disposed = false;
    let controller: AbortController | undefined;
    let pending = false;
    snapshot = null; receivedAt = null; error = '';
    async function refresh() {
      if (pending || disposed) return;
      pending = true; loading = true;
      controller = new AbortController();
      const timeout = window.setTimeout(() => controller?.abort(), 25_000);
      try {
        const response = await fetch('/api/crt', { cache: 'no-store', signal: controller.signal });
        const data = await response.json();
        if (response.status === 401) {
          if (!disposed) { snapshot = null; receivedAt = null; onUnauthorized(); }
          return;
        }
        if (!response.ok) throw new Error(typeof data?.error === 'string' ? data.error : `CRT unavailable (HTTP ${response.status}).`);
        if (data?.schemaVersion !== 1 || !data.markets || typeof data.markets !== 'object' || Array.isArray(data.markets)
          || typeof data.asOf !== 'number' || !Number.isFinite(data.asOf) || data.asOf <= 0 || data.asOf > 8.64e15) throw new Error('CRT returned an unsupported or incomplete data schema.');
        if (!disposed) { snapshot = data; receivedAt = Date.now(); error = ''; }
      } catch (cause) {
        if (!disposed) error = cause instanceof Error && cause.name !== 'AbortError' ? cause.message : 'CRT request timed out. Data is unavailable until a successful refresh.';
      } finally {
        window.clearTimeout(timeout);
        pending = false;
        if (!disposed) loading = false;
      }
    }
    void refresh();
    refreshNow = refresh;
    const interval = window.setInterval(() => { void refresh(); }, 30_000);
    return () => { disposed = true; refreshNow = undefined; window.clearInterval(interval); controller?.abort(); };
  });
</script>

{#snippet details(value: Value | undefined, depth = 0)}
  {#if value === undefined || value === null}
    <p class="crt-empty">Unavailable</p>
  {:else if Array.isArray(value)}
    {#if value.length === 0}<p class="crt-empty">None reported by engine.</p>{:else}
      <ul class="crt-items">{#each value.slice(0, listLimit) as item}<li>{@render details(item, depth + 1)}</li>{/each}</ul>
      {#if value.length > listLimit}<p class="crt-help">Showing {listLimit} of {value.length} in engine order.</p><button class="secondary" onclick={() => listLimit += 20}>Show 20 more per list</button>{/if}
    {/if}
  {:else if typeof value === 'object'}
    {#if Object.keys(value).length === 0}<p class="crt-empty">Unavailable</p>{:else}
      <dl class="crt-facts">{#each Object.entries(value) as [key, item]}
        <div><dt>{label(key)}</dt><dd>{#if item !== null && typeof item === 'object'}{@render details(item, depth + 1)}{:else}{scalar(item, key)}{/if}</dd></div>
      {/each}</dl>
    {/if}
  {:else}<span>{scalar(value)}</span>{/if}
{/snippet}

{#snippet signalCards(signals: Fields[], historical = false)}
  {#each signals.slice(0, listLimit) as signal}
    <article class="crt-signal" data-setup-id={scalar(signal.setupId)}>
      <div class="crt-signal-head"><h3>{scalar(signal.timeframe)} {scalar(signal.direction)}</h3><span class="badge" class:live={!historical && !evidenceOnly && signal.eligible === true}>{historical ? 'Historical / not a current entry' : evidenceOnly ? 'Cached evidence / not a current entry' : signal.status === 'provisional' ? 'Provisional / not eligible' : signal.eligible === true ? 'Eligible analytical candidate' : 'Waiting / blocked'}</span></div>
      <p class="crt-help">Setup: {scalar(signal.setupId)} &middot; {scalar(signal.status)} &middot; Trigger: {timestamp(signal.triggerTime)}</p>
      <dl class="crt-key-fields">
        <div><dt>Confirmation entry (immutable, not a fill)</dt><dd>{scalar(signal.entryReference)}</dd></div>
        <div><dt>Current reference price (separate)</dt><dd>{scalar(signal.currentPrice)}</dd></div>
        <div><dt>Confirmation expires</dt><dd>{timestamp(signal.expiresAt)}</dd></div>
        <div><dt>Stop</dt><dd>{scalar(signal.stop)}</dd></div><div><dt>Risk / Reward</dt><dd>{scalar(signal.risk)} / {scalar(signal.reward)}</dd></div>
        <div><dt>RR</dt><dd>{scalar(signal.rr)}</dd></div><div><dt>Stop buffer</dt><dd>{scalar(signal.stopBuffer)} ({scalar(signal.stopBufferBasis)})</dd></div>
        <div><dt>A+ pattern only</dt><dd>{scalar(record(signal.aPlus).qualified)}: {scalar(record(signal.aPlus).reason)}</dd></div>
      </dl>
      <h4>Entry Checklist</h4><ul class="crt-checklist">{#each list(signal.checklist).map(record) as check}<li class:passed={check.passed === true}><strong>{check.passed === true ? 'PASS' : check.passed === false ? 'BLOCKED' : 'UNKNOWN'}</strong> {scalar(check.label)}</li>{:else}<li>Checklist unavailable.</li>{/each}</ul>
      {#if list(signal.blockers).length}<p class="crt-error">Blockers: {list(signal.blockers).map(item => scalar(item)).join(', ')}</p>{/if}
       <h4>Targets At Entry</h4>
       {#if signal.rr !== null && typeof signal.rr === 'number' && signal.rr < 1}<p class="crt-error">Low R:R: the nearest objective offers less than 1R before costs.</p>{/if}
       <ul class="crt-checklist">{#each targetLevels(signal.targets, signal.risk) as target}<li><strong>{target.label}</strong> {scalar(target.price)} &middot; {scalar(target.points)} points &middot; {scalar(target.rr)}R &middot; {target.timeframes.join(' / ')}<br /><span class="crt-help">{target.horizon}</span></li>{:else}<li>Unavailable</li>{/each}</ul>
       <p class="crt-help">Horizon is a timeframe heuristic, not a prediction of same-day reachability. Targets and R:R use the immutable confirmation close; fees and slippage are excluded.</p>
      <details><summary>Additional engine evidence</summary>{@render details(signal)}</details>
    </article>
  {:else}<p class="crt-empty">{historical ? 'No historical signals reported.' : market ? 'No current active setup candidates. Retired or exited signals are not current entries.' : 'Current setup data unavailable.'}</p>{/each}
  {#if signals.length > listLimit}<p class="crt-help">Showing {listLimit} of {signals.length}, prioritized then newest first.</p><button class="secondary" onclick={() => listLimit += 20}>Show 20 more</button>{/if}
{/snippet}

{#snippet exitMode(mode: Fields, title: string)}
  <h4>{title}</h4><dl class="crt-key-fields"><div><dt>Observed trigger</dt><dd>{scalar(mode.triggered)}</dd></div><div><dt>Threshold</dt><dd>{scalar(mode.threshold)}</dd></div><div><dt>Observed at closed-bar end</dt><dd>{timestamp(mode.observedAt)}</dd></div><div><dt>Close beyond required</dt><dd>{scalar(mode.requiresClose)}</dd></div></dl>
  <p class="crt-help">{mode.rule ? scalar(mode.rule) : ''} Closed-15M retrospective evidence, not a live intrabar alert or an execution.</p>
{/snippet}

<div class="topline"><span>WORKSPACE <b>/</b> CRT</span><a href="/" onclick={navigate}>Broker connection &#8599;</a></div>
<header><p class="eyebrow">CANDLE RANGE THEORY</p><h1>CRT Monitor</h1><p>Three indices. Nine timeframes. Read-only setup intelligence.</p></header>

<section class="panel crt-status" aria-label="CRT data status">
  <div class="panel-head"><div><h2>Data status</h2><p>FYERS history &middot; Refresh every 30 seconds while authorized</p></div><span class="badge" class:waiting={stale || loading} role="status">{status}</span></div>
  <div class="crt-padding">
    {#if connectionState === 'unavailable'}<p role="alert">Could not check FYERS authorization. Return to Broker connection to retry.</p>
    {:else if !authorized}<p>{connectionState === 'loading' ? 'Checking FYERS authorization.' : 'Authorize FYERS in Broker connection to load CRT analysis.'}</p>{/if}
    {#if error}<p class="crt-error" role="alert">{error} {snapshot ? 'Last successful analysis remains visible, but is stale. Do not treat it as a current setup.' : 'No analysis is available.'}</p>{/if}
    {#if stale && !error}<p class="crt-error">Analysis is stale. The last successful snapshot is not current.</p>{/if}
    {#if noData}<p class="crt-error">No candle data is available for this instrument. Missing data is not proof that no CRT exists.</p>{/if}
    <dl class="crt-meta"><div><dt>Engine analysis</dt><dd>{timestamp(snapshot?.asOf)}</dd></div><div><dt>Last successful fetch</dt><dd>{timestamp(receivedAt)}</dd></div><div><dt>Session authorized</dt><dd>{timestamp(connectedAt)}</dd></div></dl>
    <p class="crt-help">Historical, closed-candle analysis is not a live quote or a fill. A fresh fetch does not make old market candles current. Check history coverage and gaps below.</p>
    {#if authorized}<button class="secondary" disabled={loading} onclick={() => { void refreshNow?.(); }}>{loading ? 'Refreshing...' : 'Retry now'}</button>{/if}
  </div>
</section>

<div class="crt-instruments" aria-label="Select monitored instrument">
  {#each instruments as instrument}
    {@const item = authorized ? snapshot?.markets[instrument.symbol] : undefined}
    {@const source = record(record(history.instruments)[instrument.symbol])}
    {@const activeCount = list(item?.activeRanges).length}
    <button class="crt-instrument" class:has-active={activeCount > 0} class:selected={selected === instrument.symbol} aria-pressed={selected === instrument.symbol} onclick={() => { expandedFrame = null; selected = instrument.symbol; }}>
       <strong>{instrument.name}</strong><span class="crt-price">{scalar(item?.lastPrice)}</span><span>{scalar(record(item?.bias).direction)} bias</span><small>{item ? source.status === 'stale' || source.status === 'unavailable' ? 'Stale / unavailable history' : stale ? 'Stale analysis' : 'Analysis received' : 'Data unavailable'}{source.status ? ` / ${scalar(source.status)}` : ''}</small>
       {#if activeCount > 0}<span class="crt-active-marker">{activeCount} active CRT ranges</span>{/if}
    </button>
  {/each}
</div>

<section class="panel crt-section" aria-labelledby="crt-timeframes">
   <div class="panel-head"><div><h2 id="crt-timeframes">{instruments.find(item => item.symbol === selected)?.name} / Timeframe states</h2><p>Last candle: {timestamp(market?.lastBarTime)}. Developing bars are not confirmed signals.</p><p>Charts use FYERS closed candles. An active CRT shows a directional objective, not permission to enter. Expand a chart for detailed levels.</p></div></div>
  <div class="crt-timeframes">{#each timeframes as timeframe}
    {@const frame = frames.map(record).find(item => item.timeframe === timeframe)}
    {@const hasActive = list(frame?.activeRanges).length > 0}
    <div class="crt-frame" class:has-active={hasActive} data-timeframe={timeframe}><div class="crt-frame-heading"><h3>{timeframe}</h3>{#if hasActive}<span class="crt-active-marker">ACTIVE</span>{/if}</div><p>{frame ? list(frame.confirmedBars).length ? `${list(frame.activeRanges).length} active ranges` : 'No confirmed candles' : 'Unavailable'}</p>
        {#each frameStates(frame) as state}<p class="crt-state">{state}</p>{/each}
       <CRTChart {frame} signals={chartSignals} exits={chartExits} chartKey={`${selected}:${timeframe}`} {timeframe} {evidenceOnly} {now}
         selectedRangeId={selectedRanges[`${selected}:${timeframe}`]}
         onRangeChange={(id: string) => selectedRanges[`${selected}:${timeframe}`] = id} />
       <button class="secondary crt-expand" disabled={!frame} onclick={() => expandChart(timeframe)} aria-label={`Expand ${timeframe} CRT chart`}>Expand chart</button>
       {#if frame}<small>{scalar(frame.confirmedBarCount ?? list(frame.confirmedBars).length)} confirmed bars used</small><details><summary>Range &amp; candle state</summary>{@render details(frame)}</details>{/if}
    </div>
  {/each}</div>
</section>

{#if expandedFrame}
  {@const frame = frames.map(record).find(item => item.timeframe === expandedFrame)}
  <dialog class="crt-chart-dialog" bind:this={chartDialog} onclose={() => expandedFrame = null} aria-labelledby="crt-expanded-title">
    <div class="panel-head"><div><h2 id="crt-expanded-title">{instruments.find(item => item.symbol === selected)?.name} / {expandedFrame} CRT chart</h2><p>FYERS historical candles / {evidenceOnly ? 'cached or unavailable evidence' : 'closed-candle analysis'} / no orders or fills</p></div><button class="secondary" onclick={() => expandedFrame = null}>Close chart</button></div>
    <div class="crt-expanded-body"><CRTChart {frame} signals={chartSignals} exits={chartExits} chartKey={`${selected}:${expandedFrame}`} timeframe={expandedFrame} {evidenceOnly} {now} expanded
      selectedRangeId={selectedRanges[`${selected}:${expandedFrame}`]}
      onRangeChange={(id: string) => selectedRanges[`${selected}:${expandedFrame}`] = id} /></div>
  </dialog>
{/if}

<div class="crt-grid">
  <section class="panel crt-section"><div class="panel-head"><h2>Explained directional bias</h2><span class="badge">{scalar(bias.label ?? bias.direction)}</span></div><div class="crt-padding"><dl class="crt-key-fields"><div><dt>Weighted score</dt><dd>{scalar(bias.score)}</dd></div><div><dt>Strength / conflict</dt><dd>{scalar(bias.strength)} / {scalar(bias.conflicted)}</dd></div></dl><p class="crt-help">{scalar(bias.reason)}</p><ul class="crt-checklist">{#each list(bias.contributors).map(record) as contributor}<li><strong>{scalar(contributor.timeframe)}</strong> {scalar(contributor.direction)} / weight {scalar(contributor.weight)}</li>{/each}</ul><p class="crt-help">Bias is weighted context, not an entry instruction. Check opposing ranges and the entry checklist.</p></div></section>
  <section class="panel crt-section"><div class="panel-head"><h2>Developing 1H context</h2><span class="badge waiting">{scalar(developing.status)}</span></div><div class="crt-padding"><p class="crt-help">Provisional only. Never a confirmed range or a fully eligible entry.</p><dl class="crt-key-fields"><div><dt>Direction</dt><dd>{scalar(developing.direction)}</dd></div><div><dt>Boundary / Sweep extreme</dt><dd>{scalar(developing.boundary)} / {scalar(developing.sweepExtreme)}</dd></div><div><dt>Target</dt><dd>{scalar(developing.target)}</dd></div><div><dt>Observed through</dt><dd>{timestamp(developing.observedThrough)}</dd></div></dl><p class="crt-help">{scalar(developing.reason)}</p></div></section>
  <section class="panel crt-section"><div class="panel-head"><h2>Opposing intermediate ranges</h2></div><div class="crt-padding">{@render details(market?.opposingIntermediate)}</div></section>
   <section class="panel crt-section"><div class="panel-head"><h2>Current A+ / Complete &amp; Create</h2><span class="badge" data-testid="current-a-plus">{evidenceOnly ? 'Cached A+ evidence / not current' : aPlus.some(grade => grade.qualified === true) ? 'Current A+ pattern' : aPlus.some(grade => grade.qualified === false) ? 'Current A+ not qualified' : 'No current A+ evidence'}</span></div><div class="crt-padding">{#each signalGroups.current as signal}<p class="crt-help">{scalar(signal.timeframe)} {scalar(signal.direction)}: {scalar(record(signal.aPlus).reason)}</p>{/each}<p class="crt-help">Only active, non-discarded setups without an exit-required state contribute to this headline. A+ is a pattern badge, not entry eligibility. Historical A+ evidence remains in historical signal cards.</p></div></section>
  <section class="panel crt-section crt-full"><div class="panel-head"><h2>Current entry checklist &amp; signals ({signalGroups.current.length})</h2></div><div class="crt-padding"><p class="crt-help">Active setups first, eligible candidates first, then newest trigger. Analytical references only; no orders, executions or fills.{stale ? ' Snapshot is stale.' : ''}</p><div data-testid="current-signals">{@render signalCards(signalGroups.current)}</div><details ontoggle={(event) => { showHistory = event.currentTarget.open; }}><summary>Historical / retired / exited signals ({signalGroups.historical.length})</summary>{#if showHistory}{@render signalCards(signalGroups.historical, true)}{/if}</details></div></section>
  <section class="panel crt-section"><div class="panel-head"><h2>Current order blocks / 1H &amp; 15M</h2></div><div class="crt-padding">{#each list(market?.orderBlocks).map(record).filter(block => signalGroups.current.some(signal => signal.setupId === block.setupId)).slice(0, listLimit) as block}<article class="crt-signal"><h3>{scalar(block.timeframe)} {scalar(block.direction)} / {scalar(block.status)}</h3><p class="crt-help">{timestamp(block.endTime)}</p><dl class="crt-key-fields"><div><dt>High / Low</dt><dd>{scalar(block.high)} / {scalar(block.low)}</dd></div><div><dt>Body ratio</dt><dd>{scalar(block.bodyRatio)}</dd></div><div><dt>ATR / Threshold</dt><dd>{scalar(block.atr)} / {scalar(block.threshold)}</dd></div></dl><p class="crt-help">{scalar(block.reason)}</p></article>{:else}<p class="crt-empty">No order blocks reported for current setups.</p>{/each}</div></section>
  <section class="panel crt-section"><div class="panel-head"><h2>Targets / RR / Stops</h2></div><div class="crt-padding">{@render details(market?.targetStacks)}<p class="crt-help">Entry, risk/reward and stops are shown in each signal when supplied. Unreported values are unavailable.</p></div></section>
  <section class="panel crt-section"><div class="panel-head"><h2>Exit conditions &amp; management</h2></div><div class="crt-padding"><p class="crt-help">Modeled management events only. Positions and fills are unknown. Active monitoring first; historical exit-required records follow, newest session first.</p>{#each list(market?.exits).map(record).sort((a, b) => Number(b.status === 'monitor') - Number(a.status === 'monitor') || Number(b.firstCutoffAfterTrigger ?? 0) - Number(a.firstCutoffAfterTrigger ?? 0)).slice(0, listLimit) as exit}<article class="crt-signal"><h3>{scalar(exit.direction)} / {scalar(exit.status)}</h3><p class="crt-help">Setup: {scalar(exit.setupId)} &middot; Policy: {scalar(exit.policy)}</p><dl class="crt-key-fields"><div><dt>Stop / First target</dt><dd>{scalar(exit.stop)} / {scalar(exit.target)}</dd></div><div><dt>Session cutoff</dt><dd>{scalar(exit.cutoff)} IST</dd></div></dl><p class="crt-help">Reasons: {list(exit.reasons).map(item => scalar(item)).join(', ') || 'None reported'}</p>{@render exitMode(record(exit.objectiveBasedExit), 'Objective-Based Exit (selected policy)')}{@render exitMode(record(exit.originalTimeBasedExit), 'Original Time-Based Exit (alternative)')}<h4>Structural Partial / Breakeven Guidance</h4><dl class="crt-key-fields"><div><dt>Partial</dt><dd>{scalar(record(record(exit.management).partial).status)}</dd></div><div><dt>Breakeven</dt><dd>{scalar(record(record(exit.management).breakeven).status)}</dd></div><div><dt>Suggested stop (advisory only)</dt><dd>{scalar(record(record(exit.management).breakeven).stop)}</dd></div></dl><p class="crt-help">{scalar(record(record(exit.management).partial).reason)} {scalar(record(record(exit.management).breakeven).reason)}</p><details><summary>Management evidence &amp; rules</summary>{@render details(exit)}</details></article>{:else}<p class="crt-empty">No exit monitoring records reported.</p>{/each}</div></section>
  <section class="panel crt-section"><div class="panel-head"><h2>SMT divergence</h2></div><div class="crt-padding">{@render details(market?.smt)}</div></section>
</div>
 <section class="panel crt-section"><div class="panel-head"><h2>Rules &amp; data limitations</h2></div><div class="crt-padding"><p class="crt-help">Engine rule defaults, including the 0.35 body filter, timeframe weights and ATR buffer, are reported below. These are model assumptions, not guarantees.</p><h3>Active engine defaults</h3>{@render details(snapshot?.defaults)}<h3>Market session</h3>{@render details(snapshot?.session)}<h3>History status &amp; candle coverage</h3>{@render details(Object.keys(instrumentData).length ? instrumentData : undefined)}<p class="crt-help">History fetched: {timestamp(history.fetchedAt)}</p><h3>Dashboard history window</h3>{@render details(market?.replaySummary)}<h3>Data limitations</h3>{@render details(snapshot?.limitations)}{@render details(market?.limitations)}</div></section>
<footer>PINAKA TRADES <span>CRT ANALYTICS &middot; NO ORDER EXECUTION</span></footer>

<style>
  .crt-full{grid-column:1/-1}.crt-signal{padding:16px 0;border-bottom:1px solid var(--line)}.crt-signal:first-child{padding-top:0}.crt-signal-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}.crt-key-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:12px 0;font-size:12px}.crt-key-fields dt{font-size:11px;color:var(--muted)}.crt-key-fields dd{margin:2px 0;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}.crt-checklist{list-style:none;padding:0;display:grid;gap:7px;font-size:12px}.crt-checklist strong{color:var(--danger);font-size:10px;margin-right:5px}.crt-checklist .passed strong{color:var(--green)}h4{font-size:12px;margin:14px 0 7px}.crt-signal details{font-size:12px;margin:12px 0}
  h2{font-size:16px}h3{font-size:13px;margin:0 0 8px}.panel-head p,.crt-help,.crt-empty{font-size:12px;color:var(--muted)}.crt-padding{padding:20px 24px}.crt-status{margin-bottom:18px}.crt-meta{display:flex;flex-wrap:wrap;gap:12px 28px;margin:12px 0}.crt-meta dt{font-size:11px;color:var(--muted)}.crt-meta dd{margin:2px 0;font-size:12px;font-variant-numeric:tabular-nums}.crt-error{color:var(--danger);font-size:13px;margin-bottom:12px}.crt-instruments{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin:20px 0}.crt-instrument{display:flex;flex-direction:column;align-items:flex-start;gap:5px;text-align:left;background:var(--surface);border:1px solid var(--line);border-radius:9px;padding:17px;color:inherit;min-width:0}.crt-instrument.selected{border-color:var(--green);box-shadow:inset 0 3px var(--green);background:var(--selected)}.crt-price{font:28px Georgia,serif;overflow-wrap:anywhere}.crt-instrument>span:last-of-type{font-size:12px}.crt-instrument small{font-size:11px}.crt-section{margin-bottom:18px}.crt-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 18px;align-items:start}.crt-timeframes{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;padding:18px}.crt-frame{padding:12px;border:1px solid var(--line);border-radius:7px;min-width:0}.crt-frame>p{font-size:12px}.crt-frame small{font-size:11px}.crt-frame details{margin-top:10px;font-size:11px}summary{cursor:pointer;color:var(--green)}.crt-facts{margin:0;font-size:12px}.crt-facts>div{padding:7px 0;border-bottom:1px solid var(--line-soft)}.crt-facts dt{color:var(--muted);text-transform:capitalize;font-size:11px}.crt-facts dd{margin:3px 0 0;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}.crt-facts .crt-facts{padding-left:10px;border-left:2px solid var(--line)}.crt-items{padding-left:17px;margin:0;display:grid;gap:10px}.crt-help{margin:12px 0}.crt-padding>h3{margin-top:18px}.crt-empty{padding:4px 0}
  .crt-frame-heading{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:8px}.crt-frame-heading h3{margin:0}
  .crt-frame.has-active{background:var(--active-bg);border-color:var(--active-border);box-shadow:inset 3px 0 var(--active-border)}
  .crt-instrument.has-active{border-left:3px solid var(--active-border)}
  .crt-active-marker{display:inline-block;font:700 10px ui-monospace,monospace;letter-spacing:.04em;color:var(--active-label);background:var(--live-bg);border:1px solid var(--active-border);border-radius:4px;padding:3px 5px}
  .crt-expand{margin:10px 0 7px;width:100%}.crt-chart-dialog{width:min(1200px,calc(100% - 24px));max-height:92dvh;padding:0;color:var(--text);background:var(--surface);border:1px solid var(--line);border-radius:12px}.crt-chart-dialog::backdrop{background:#000a}.crt-expanded-body{padding:16px;min-width:0}
  @media(max-width:970px){.crt-grid{grid-template-columns:minmax(0,1fr)}}
  @media(max-width:620px){.crt-padding{padding:16px}.crt-instruments{gap:7px}.crt-instrument{padding:12px 8px}.crt-price{font-size:21px}.crt-instrument strong{font-size:12px}.crt-timeframes{grid-template-columns:repeat(2,minmax(0,1fr));padding:12px}.panel-head{flex-wrap:wrap}.crt-meta{display:grid}}
  @media(max-width:1300px){.crt-timeframes{grid-template-columns:repeat(2,minmax(0,1fr))}}
  @media(max-width:760px){.crt-timeframes{grid-template-columns:minmax(0,1fr)}}
</style>
