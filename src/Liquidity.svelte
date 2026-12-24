<script lang="ts">
  import { analyzeLiquidityMarkets, normalizeLiquidityOptions } from '../shared/liquidityEngine';
  import { generateLiquiditySimulation, LIQUIDITY_SIMULATION_SCENARIOS, LIQUIDITY_SIMULATION_MAX_STEP } from '../shared/liquidity-simulation';
  import LiquidityChart from './LiquidityChart.svelte';
  import LiquidityManual from './LiquidityManual.svelte';
  import LiquidityGuide from './LiquidityGuide.svelte';
  import LiquidityEqualTable from './LiquidityEqualTable.svelte';
  import LiquidityEqualChart from './LiquidityEqualChart.svelte';
  import { instruments, timeframes, currentSetup, displayAction, isFreshQuote, formatLevels, updateFormingCandle, livePlanExitReason, traderGuidance, type Candle, type Snapshot, type Quote, type Source, type FormingCandle } from './liquidity-view';
  let { authorized, connectedAt, connectionState, now, navigate, onUnauthorized }: {
    authorized: boolean; connectedAt: number | null; connectionState: 'loading' | 'loaded' | 'unavailable';
    now: number; navigate: (event: MouseEvent) => void; onUnauthorized: () => void;
  } = $props();
  type JournalEntry = { id: string; recordedAt: number; source: Source; symbol: string; setupId: string; direction: string; entry: number; stop: number; tp1: number; tp2: number | null; notes?: string };
  let source = $state<Source>('FYERS');
  let selected = $state(instruments[0].symbol);
  let selectedFrame = $state('');
  let validOnly = $state(false);
  let snapshot = $state<Snapshot | null>(null);
  let offline = $state<Snapshot | null>(null);
  let receivedAt = $state(0);
  let loading = $state(false);
  let error = $state('');
  let notice = $state('');
  let quotes = $state<Record<string, Quote>>({});
  let liveRetired = $state<Record<string, string>>({});
  let forming = $state<Record<string, FormingCandle | undefined>>({});
  let streamState = $state('connecting');
  let streamMessage = $state('');
  let generation = $state(0);
  let entryStart = $state('09:15');
  let entryEnd = $state('15:30');
  let draftStart = $state('09:15');
  let draftEnd = $state('15:30');
  let tolerance = $state(.08);
  let draftTolerance = $state(.08);
  let displacementAtr = $state(.5);
  let displacementPercent = $state(.1);
  let draftDisplacementAtr = $state(.5);
  let draftDisplacementPercent = $state(.1);
  let settingsError = $state('');
  let showSettings = $state(false);
  let showPools = $state(true);
  let showZones = $state(true);
  let showSweeps = $state(true);
  let showTrade = $state(true);
  let showManual = $state(false);
  let showGuide = $state(false);
  let scenario = $state<typeof LIQUIDITY_SIMULATION_SCENARIOS[number]>('bullish');
  let step = $state(0);
  let manualInput = $state<{ markets: Record<string, { daily: Candle[]; intraday: Candle[] }>; asOf: number } | null>(null);
  let showJournal = $state(false);
  let journal = $state<JournalEntry[]>([]);
  let journalError = $state('');
  let journalLoading = $state(false);
  let saving = $state(false);
  let notes = $state('');
  let logPlan = $state<Omit<JournalEntry, 'id' | 'recordedAt'> | null>(null);
  let journalDialog = $state<HTMLDialogElement>();
  let refreshNow: (() => Promise<void>) | undefined;
  const priceFormat = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const ist = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  const fullIST = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
  const price = (value: number | null | undefined) => typeof value === 'number' && Number.isFinite(value) ? priceFormat.format(value) : 'Unavailable';
  const stamp = (value?: number | null) => value ? `${fullIST.format(value)} IST` : 'Unavailable';
  let active = $derived(source === 'FYERS' ? authorized ? snapshot : null : offline);
  let market = $derived(active?.markets[selected]);
  let setup = $derived(currentSetup(market));
  let management = $derived(market?.management.find(item => item.setupId === setup?.id));
  let historyStatus = $derived(active?.data?.instruments?.[selected]?.status);
  let historyBad = $derived(['stale', 'empty', 'unavailable'].includes(historyStatus ?? '') || !!error || !snapshot || now - receivedAt > 90_000 || now - snapshot.asOf > 90_000);
  let equalityStale = $derived(source === 'FYERS' && (!authorized || !!error || !snapshot || now - receivedAt > 90_000 || now - snapshot.asOf > 90_000));
  let fresh = $derived(source === 'FYERS' && authorized && isFreshQuote(quotes[selected], streamState, generation, now));
  let usable = $derived(source !== 'FYERS' ? !!offline : authorized && fresh && !historyBad);
  let analysisTime = $derived(source === 'FYERS' ? now : active?.asOf ?? now);
  let liveBlocker = $derived(source === 'FYERS' && setup ? liveRetired[`${selected}:${setup.id}`]
    || (fresh ? livePlanExitReason(setup, quotes[selected].price) : null) : null);
  let action = $derived(liveBlocker ? 'WAIT' : displayAction(market, usable, analysisTime, { start: entryStart, end: entryEnd }));
  let executionAllowed = $derived(action !== 'WAIT');
  let filtered = $derived(validOnly && action === 'WAIT');
  let visibleSetup = $derived(filtered ? undefined : setup);
  let frameLevels = $derived((market?.levels ?? []).filter(level => !selectedFrame || level.timeframe === selectedFrame));
  let pending = $derived(market?.frames.find(frame => frame.timeframe === '15M')?.developing);
  let quotePending = $derived(fresh && forming[selected]?.generation === generation && now < (forming[selected]?.endTime ?? 0) ? forming[selected] : undefined);
  let status = $derived(source === 'SIMULATED' ? 'SIMULATED / NOT FYERS' : source === 'MANUAL' ? 'MANUAL / NOT LIVE'
    : connectionState === 'loading' ? 'CHECKING AUTHORIZATION' : !authorized ? 'NOT AUTHORIZED'
    : fresh ? 'FYERS LIVE' : streamState === 'reconnecting' ? 'FYERS RECONNECTING' : 'FYERS NOT LIVE');
  let waitReason = $derived(source === 'FYERS' && !authorized ? 'Authorize FYERS to load broker history and live quotes.'
    : source === 'FYERS' && !fresh ? 'Fresh FYERS quote required. Cached or disconnected data cannot activate a trade plan.'
    : source === 'FYERS' && historyBad ? 'Historical analysis is unavailable or stale. WAIT until refresh succeeds.'
    : liveBlocker ? liveBlocker
    : setup?.freshUntil != null && analysisTime >= setup.freshUntil ? 'Entry confirmation has aged out. Historical levels and structural management remain context only.'
    : market?.decision.reasons.join(' ') || 'No confirmed eligible liquidity setup.');
  let guidance = $derived(traderGuidance({ market, setup, action, source, usable, at: analysisTime, waitReason, entryStart, entryEnd }));

  function applySettings(event: SubmitEvent) {
    event.preventDefault();
    try {
      normalizeLiquidityOptions({ entryStart: draftStart, entryEnd: draftEnd, equalityTolerancePercent: draftTolerance,
        displacementAtr: draftDisplacementAtr, displacementPercent: draftDisplacementPercent });
      entryStart = draftStart; entryEnd = draftEnd; tolerance = draftTolerance;
      displacementAtr = draftDisplacementAtr; displacementPercent = draftDisplacementPercent;
      settingsError = ''; showSettings = false;
    } catch (cause) { settingsError = cause instanceof Error ? cause.message : 'Invalid execution window.'; }
  }

  $effect(() => {
    const settings = { entryStart, entryEnd, equalityTolerancePercent: tolerance, displacementAtr, displacementPercent };
    if (source === 'SIMULATED') {
      const fixture = generateLiquiditySimulation(scenario, step);
      offline = analyzeLiquidityMarkets(fixture.markets, fixture.asOf, settings);
    } else if (source === 'MANUAL' && manualInput) {
      offline = analyzeLiquidityMarkets(manualInput.markets, manualInput.asOf, settings);
    } else if (source !== 'MANUAL') offline = null;
  });

  $effect(() => {
    void connectedAt;
    const params = new URLSearchParams({ entryStart, entryEnd, equalityTolerancePercent: String(tolerance),
      displacementAtr: String(displacementAtr), displacementPercent: String(displacementPercent) });
    if (!authorized || source !== 'FYERS') { snapshot = null; receivedAt = 0; error = ''; loading = false; return; }
    let disposed = false, pendingRequest = false;
    let controller: AbortController | undefined;
    snapshot = null; receivedAt = 0; error = '';
    async function refresh() {
      if (disposed || pendingRequest) return;
      pendingRequest = true; loading = true; controller = new AbortController();
      const timeout = window.setTimeout(() => controller?.abort(), 25_000);
      try {
        const response = await fetch(`/api/liquidity?${params}`, { cache: 'no-store', signal: controller.signal });
        const data = await response.json();
        if (disposed) return;
        if (response.status === 401) { snapshot = null; quotes = {}; onUnauthorized(); return; }
        if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : `Liquidity history unavailable (HTTP ${response.status}).`);
        if (data.schemaVersion !== 1 || !Number.isFinite(data.asOf) || !data.markets || Array.isArray(data.markets)) throw new Error('Unsupported liquidity analysis response.');
        snapshot = data; receivedAt = Date.now(); error = '';
      } catch (cause) {
        if (!disposed) error = cause instanceof Error && cause.name !== 'AbortError' ? cause.message : 'History request timed out.';
      } finally {
        window.clearTimeout(timeout); pendingRequest = false; if (!disposed) loading = false;
      }
    }
    void refresh(); refreshNow = refresh;
    const interval = window.setInterval(() => { void refresh(); }, 30_000);
    return () => { disposed = true; controller?.abort(); window.clearInterval(interval); refreshNow = undefined; };
  });

  $effect(() => {
    void connectedAt;
    quotes = {}; forming = {}; liveRetired = {}; streamState = 'connecting'; streamMessage = ''; generation = 0;
    if (!authorized || source !== 'FYERS') return;
    if (typeof EventSource === 'undefined') { streamState = 'unavailable'; return; }
    const stream = new EventSource('/api/market-watch/stream');
    const parse = (event: MessageEvent) => { try { return JSON.parse(event.data); } catch { return null; } };
    stream.addEventListener('status', (event: MessageEvent) => {
      const data = parse(event);
      if (!['connecting', 'live', 'reconnecting', 'unavailable', 'disconnected'].includes(data?.state)) return;
      if (data.state !== streamState && data.state !== 'live') { generation++; forming = {}; }
      streamState = data.state; streamMessage = typeof data.message === 'string' ? data.message : '';
      if (data.state === 'disconnected') { quotes = {}; stream.close(); onUnauthorized(); }
    });
    function store(data: { symbol?: string; price?: number; timestamp?: number } | null, update: boolean) {
      if (!data || !instruments.some(item => item.symbol === data.symbol) || typeof data.price !== 'number' || !Number.isFinite(data.price) || data.price <= 0) return;
      const receipt = Date.now();
      const at = typeof data.timestamp === 'number' && Number.isFinite(data.timestamp) && data.timestamp > 0 ? data.timestamp : update ? receipt : 0;
      const previous = quotes[data.symbol!];
      if (previous && (at < previous.at || (!update && previous.update))) return;
      quotes[data.symbol!] = { price: data.price, at, receivedAt: receipt, generation, update };
      if (update && at <= receipt + 5000 && receipt - at < 30_000) {
        forming[data.symbol!] = updateFormingCandle(forming[data.symbol!], quotes[data.symbol!]);
        for (const plan of snapshot?.markets[data.symbol!]?.setups ?? []) {
          if (plan.confirmedAt === null || at < plan.confirmedAt || receipt >= plan.expiresAt) continue;
          const reason = livePlanExitReason(plan, data.price);
          if (reason) liveRetired[`${data.symbol}:${plan.id}`] = reason;
        }
      }
    }
    stream.addEventListener('quote', (event: MessageEvent) => store(parse(event), true));
    stream.addEventListener('snapshot', (event: MessageEvent) => { const data = parse(event); if (Array.isArray(data)) data.forEach(item => store(item, false)); });
    stream.addEventListener('error', () => { generation++; forming = {}; streamState = 'reconnecting'; });
    return () => stream.close();
  });

  function manualAnalyze(data: { daily: Candle[]; intraday: Candle[] }, asOf: number) {
    manualInput = { markets: { [selected]: data }, asOf }; source = 'MANUAL'; notice = 'Manual candles analyzed locally. No broker data was requested.';
  }

  async function copyLevels() {
    if (!setup) return;
    try { await navigator.clipboard.writeText(`${executionAllowed ? '' : 'WAIT / CONTEXT ONLY - NOT A CURRENT ENTRY\n'}${formatLevels(selected, source, setup)}`); notice = 'Analytical levels copied. No order was placed.'; }
    catch { notice = 'Clipboard unavailable. Levels remain readable in the plan.'; }
  }

  async function openJournal(log = false) {
    logPlan = log && executionAllowed && setup && setup.entryReference && setup.stop && setup.targets.find(target => target.role === 'TP1') ? {
      source, symbol: selected, setupId: setup.id, direction: setup.direction, entry: setup.entryReference, stop: setup.stop,
      tp1: setup.targets.find(target => target.role === 'TP1')!.price, tp2: setup.targets.find(target => target.role === 'TP2')?.price ?? null,
    } : null;
    notes = ''; journalError = ''; showJournal = true; journalLoading = true;
    try {
      const response = await fetch('/api/liquidity/journal', { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok || !Array.isArray(data.entries)) throw new Error(data.error || 'Could not load local journal.');
      journal = data.entries;
    } catch (cause) { journalError = cause instanceof Error ? cause.message : 'Could not load local journal.'; }
    finally { journalLoading = false; }
  }
  $effect(() => { if (showJournal) journalDialog?.showModal(); });
  async function savePlan(event: SubmitEvent) {
    event.preventDefault(); if (!logPlan || saving) return;
    saving = true; journalError = '';
    try {
      const response = await fetch('/api/liquidity/journal', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...logPlan, notes, kind: 'analytical-plan' }) });
      const data = await response.json();
      if (!response.ok || !data.entry) throw new Error(data.error || 'Could not save analytical plan.');
      journal = [data.entry, ...journal]; logPlan = null; notice = 'Analytical plan saved locally. This is not an executed broker trade.';
    } catch (cause) { journalError = cause instanceof Error ? cause.message : 'Could not save analytical plan.'; }
    finally { saving = false; }
  }
</script>

<div class="liquidity">
  <div class="liq-heading"><div><p class="eyebrow">READ THE POOLS. WAIT FOR THE TRAP.</p><h1>Liquidity <span>Workspace</span></h1></div><div class="liq-clock"><strong>{ist.format(now)}</strong><span>IST / Asia Kolkata</span></div></div>
  <div class="liq-toolbar">
    <div class="liq-indices" aria-label="Monitored indices">{#each instruments as instrument}
      {@const item = active?.markets[instrument.symbol]}
      {@const liveQuote = source === 'FYERS' ? quotes[instrument.symbol] : undefined}
      <button class:selected={selected === instrument.symbol} aria-pressed={selected === instrument.symbol} onclick={() => { selected = instrument.symbol; selectedFrame = ''; forming = {}; }}><span>{instrument.name}<i title="Always monitored" aria-label="Monitored"></i></span><strong>{price(liveQuote?.price ?? item?.lastPrice)}</strong><small>{source === 'FYERS' ? isFreshQuote(liveQuote, streamState, generation, now) ? 'LIVE QUOTE' : liveQuote ? 'CACHED QUOTE' : 'AWAITING QUOTE' : source}</small></button>
    {/each}</div>
    <div class="liq-controls"><div class="liq-source" aria-label="Data source"><button class:selected={source === 'FYERS'} aria-pressed={source === 'FYERS'} onclick={() => { source = 'FYERS'; notice = ''; }}>FYERS</button><button class:selected={source === 'SIMULATED'} aria-pressed={source === 'SIMULATED'} onclick={() => { source = 'SIMULATED'; notice = ''; }}>SIMULATED</button>{#if source === 'MANUAL'}<span>MANUAL</span>{/if}</div><button class="liq-window" onclick={() => showSettings = !showSettings} aria-expanded={showSettings}>Window {entryStart} - {entryEnd} IST <span>Edit</span></button><label class="liq-checkbox"><input type="checkbox" bind:checked={validOnly} /> Valid setups only</label></div>
  </div>
  {#if showSettings}<form class="liq-settings" onsubmit={applySettings}><label>Entry from<input type="time" bind:value={draftStart} required /></label><label>Entry until<input type="time" bind:value={draftEnd} required /></label><label>EQH/EQL tolerance %<input type="number" min="0.05" max="0.12" step="0.01" bind:value={draftTolerance} required /></label><label>Min displacement ATR<input type="number" min="0" max="10" step="0.05" bind:value={draftDisplacementAtr} required /></label><label>Min displacement %<input type="number" min="0" max="10" step="0.01" bind:value={draftDisplacementPercent} required /></label><button class="primary">Apply settings</button><p>Entry window does not re-anchor candles: 09:15 - 15:30 IST. Displacement uses the larger of the ATR and percentage floors; at least one must be positive.</p>{#if settingsError}<p role="alert">{settingsError}</p>{/if}</form>{/if}
  <div class="liq-feed"><span class="liq-feed-badge" class:live={fresh} class:synthetic={source !== 'FYERS'} role="status"><i></i>{status}</span><span>{source === 'FYERS' ? `${loading ? 'Refreshing' : 'Closed-candle history'} / 30s refresh / ${historyStatus ?? 'awaiting history'}` : `ISOLATED ${source} DATA / NO FYERS REQUESTS / NOT BROKER TRADES`}</span><button onclick={() => void openJournal()}>Local journal ({journal.length})</button>{#if source === 'FYERS' && authorized}<button disabled={loading} onclick={() => void refreshNow?.()}>Refresh</button>{/if}</div>
  {#if source === 'SIMULATED'}<div class="liq-simulation"><label>Fixture<select bind:value={scenario}>{#each LIQUIDITY_SIMULATION_SCENARIOS as name}<option value={name}>{name}</option>{/each}</select></label><button class="secondary" disabled={step >= LIQUIDITY_SIMULATION_MAX_STEP} onclick={() => step++}>Advance 15m</button><button class="secondary" onclick={() => step = 0}>Reset</button><span>Step {step} / replay {stamp(active?.asOf)}. Synthetic market conditions, not guaranteed entries.</span></div>{/if}
  {#if error}<p class="liq-alert" role="alert">{error} Cached evidence is not a current trade plan.</p>{/if}
  {#if notice}<p class="liq-notice" role="status">{notice}</p>{/if}

  <section class="liq-hero" class:buy={action === 'BUY'} class:sell={action === 'SELL'} aria-label="Current liquidity decision">
    <div class="liq-decision"><span class="liq-kicker">{instruments.find(item => item.symbol === selected)?.name} / {source}</span><strong data-testid="liquidity-action">{action}</strong><p>{guidance.title}. {guidance.next}</p></div>
    <div class="liq-plan" class:evidence={!executionAllowed}>
      <div><span>ENTRY</span><strong>{price(visibleSetup?.entryReference)}</strong><small>Confirmation close / not a fill</small></div>
      <div><span>STOP LOSS</span><strong>{price(visibleSetup?.stop)}</strong><small>{visibleSetup?.stop != null && visibleSetup.entryReference != null ? `${price(Math.abs(visibleSetup.entryReference - visibleSetup.stop))} pts risk` : 'Awaiting confirmed structure'}</small></div>
      {#each ['TP1', 'TP2'] as role}{@const target = visibleSetup?.targets.find(item => item.role === role)}<div><span>{role} / LIQUIDITY</span><strong>{price(target?.price)}</strong><small>{target && visibleSetup?.entryReference != null ? `${price(Math.abs(target.price - visibleSetup.entryReference))} pts / ${target.timeframe}` : 'No clean pool reported'}</small></div>{/each}
      <p>{executionAllowed ? `Confirmed ${stamp(setup?.confirmedAt)} / fresh until ${stamp(setup?.freshUntil)}` : setup ? 'CONTEXT ONLY / not an actionable entry' : 'Levels appear only when the engine has supporting evidence.'}</p>
    </div>
  </section>

  <div class="liq-workbench">
    <section class="liq-matrix" aria-labelledby="matrix-title"><div class="liq-section-head"><h2 id="matrix-title">Liquidity matrix</h2><span>9 TF / all monitored</span></div><div class="liq-matrix-header"><span>TF</span><span>BIAS</span><span>BSL / EQH</span><span>SSL / EQL</span><span>STATE</span></div>
      {#each timeframes as timeframe}
         {@const frame = market?.frames.find(item => item.timeframe === timeframe)}
         {@const held = (market?.levels ?? []).filter(level => level.timeframe === timeframe && level.state === 'TRAP_CONFIRMED')}
         <button class="liq-frame" class:highlighted={frame?.state === 'ACTIVE'} class:selected={selectedFrame === timeframe} aria-pressed={selectedFrame === timeframe} title={`${timeframe}: ${held.filter(level => level.side === 'SSL').length} bullish SSL traps; ${held.filter(level => level.side === 'BSL').length} bearish BSL traps. Held context, not a new entry. Select this row, then open How to trade for dates and levels.`} onclick={() => selectedFrame = selectedFrame === timeframe ? '' : timeframe}>
           <strong>{timeframe}</strong><span class="liq-row-bias" title={frame?.bias ?? 'Unavailable'}>{frame?.bias === 'bullish' ? 'BULL' : frame?.bias === 'bearish' ? 'BEAR' : frame?.bias === 'conflicted' ? 'MIXED' : '-'}</span>
           <span class="liq-row-price liq-pool-count" title={frame?.nearestBSL ? `${frame.nearestBSL.kind} / ${price(Math.abs(frame.nearestBSL.price - (market?.lastPrice ?? 0)))} points away` : 'No clean BSL above price'}><b>{frame?.nearestBSL ? price(frame.nearestBSL.price) : '-'}</b>{#if frame?.nearestBSL?.kind === 'EQH'}<small>EQH</small>{/if}</span>
           <span class="liq-row-price liq-pool-count" title={frame?.nearestSSL ? `${frame.nearestSSL.kind} / ${price(Math.abs(frame.nearestSSL.price - (market?.lastPrice ?? 0)))} points away` : 'No clean SSL below price'}><b>{frame?.nearestSSL ? price(frame.nearestSSL.price) : '-'}</b>{#if frame?.nearestSSL?.kind === 'EQL'}<small>EQL</small>{/if}</span>
           <span class="liq-state">{frame?.liquidityStatus ?? 'NO DATA'}</span>
         </button>
      {/each}
      <div class="liq-bias"><span class="liq-kicker">DIRECTIONAL DRAW / {market?.bias.timeframe ?? 'NO QUALIFYING TF'}</span><strong class:conflicted={market?.bias.direction === 'conflicted'}>{market?.bias.direction?.toUpperCase() ?? 'UNAVAILABLE'}</strong><p>{market?.bias.reason ?? 'History is required to identify held sweeps and clean opposite pools.'}</p></div>
    </section>
    <section class="liq-chart-panel" aria-labelledby="chart-title"><div class="liq-section-head"><div><h2 id="chart-title">15m execution map <span>{selectedFrame || 'ALL TF'}</span></h2><p>{stamp(market?.lastBarTime)} / completed candles only</p></div><div class="liq-guide-actions"><button class="liq-link" onclick={() => showGuide = true}>How to trade</button><button class="liq-link" onclick={() => selectedFrame = ''} disabled={!selectedFrame}>All levels</button></div></div>
      <div class="liq-chart-toggles"><label><input type="checkbox" bind:checked={showPools} /> BSL / SSL</label><label><input type="checkbox" bind:checked={showZones} /> EQH / EQL zones</label><label><input type="checkbox" bind:checked={showSweeps} /> Sweeps / traps</label><label><input type="checkbox" bind:checked={showTrade} /> Entry / SL / TP</label></div>
      {#if filtered}<p class="liq-filter-note liq-filter-empty"><strong>No valid setup.</strong> Ineligible entry levels are hidden; candles and liquidity remain market context.</p>{/if}<LiquidityChart candles={market?.candles ?? []} levels={market?.levels ?? []} setup={visibleSetup} {selectedFrame} {showPools} {showZones} {showSweeps} {showTrade} pendingCandle={quotePending} chartKey={`${source}:${selected}`} />
      <div class="liq-chart-context"><span class="liq-kicker">{quotePending ? 'AMBER = QUOTE-ONLY FORMING / PARTIAL / NOT CONFIRMED' : pending ? 'FORMING BAR / NOT CONFIRMATION' : 'PENDING FORMING BAR / NO DATA'}</span><span>{quotePending ? `Observed O ${price(quotePending.open)} H ${price(quotePending.high)} L ${price(quotePending.low)} C ${price(quotePending.close)} / never engine input` : pending ? `O ${price(pending.open)} H ${price(pending.high)} L ${price(pending.low)} C ${price(pending.close)}` : source === 'FYERS' ? 'Live quotes are context only; refresh does not confirm an incomplete candle.' : 'Fixture/manual replay confirms only fully completed bars.'}</span>{#if market?.historySummary}<span>{market.historySummary.candles.returned} / {market.historySummary.candles.total} candles displayed</span>{/if}</div>
    </section>
  </div>

  <section class="liq-bottom"><div class="liq-checks"><div class="liq-section-head"><h2>Execution rule checks</h2><span>Engine evidence, not execution</span></div><ul><li class:passed={usable}><b>{usable ? 'PASS' : 'LOCK'}</b> {source === 'FYERS' ? 'Fresh quote + current history' : `${source} context only`}</li>{#each setup?.checklist ?? [] as check}<li class:passed={check.passed}><b>{check.passed ? 'PASS' : 'WAIT'}</b> {check.label}</li>{:else}<li><b>WAIT</b> No confirmed setup checklist available.</li>{/each}</ul></div><div class="liq-management"><span class="liq-kicker">STRUCTURAL MANAGEMENT / ADVISORY</span><strong>BE {management?.breakeven?.status === 'available' ? 'AVAILABLE' : 'LOCKED'}</strong><p>{management?.breakeven?.status === 'available' ? `Structure-based stop ${price(management.breakeven.stop)}. No automatic order modification.` : 'Breakeven stays locked until the engine confirms the required structure. Never moved at a fixed R multiple.'}</p><span>Trailing: {management?.trailing?.status ?? 'locked'}{management?.trailing?.stop != null ? ` / ${price(management.trailing.stop)}` : ''}</span></div><div class="liq-actions"><button class="primary" disabled={!executionAllowed} onclick={() => void openJournal(true)}>LOG TRADE</button><button class="secondary" disabled={!setup?.entryReference} onclick={copyLevels}>COPY LEVELS</button><button class="secondary" onclick={() => showManual = true}>MANUAL OHLC</button><small>Read-only analytics. No order execution.</small></div></section>
  <LiquidityEqualTable rows={market?.equalLiquidity ?? []} {source} instrument={instruments.find(item => item.symbol === selected)?.name ?? selected}
    asOf={active?.asOf ?? null} now={source === 'FYERS' ? Math.max(now, receivedAt) : now} stale={equalityStale} tolerancePercent={tolerance} />
  <section class="eq-chart-section" aria-label="Equal zone charts by timeframe">
    <div class="eq-chart-head"><p class="eq-chart-eyebrow">UNSWEPT EQUAL ZONES / CHART</p><h2>Equal Highs / Equal Lows by timeframe</h2><p>Shaded bands show resting zones detected in supplied closed-candle history. Dashed lines mark zone centre. Not an entry signal.</p></div>
    <div class="eq-chart-scroll">    {#each market?.equalLiquidity ?? [] as row}
      {#if row.equalHighs.length > 0 || row.equalLows.length > 0}
        <LiquidityEqualChart {row} instrument={instruments.find(item => item.symbol === selected)?.name ?? selected} {source} asOf={active?.asOf ?? null} {now} stale={equalityStale} side="both" />
      {:else}
        <div class="eq-chart-empty"><p>{row.timeframe}: no resting equal highs or equal lows detected in supplied history.</p></div>
      {/if}
    {/each}</div>
  </section>
  <details class="liq-evidence"><summary>Level prices, data coverage and engine assumptions ({frameLevels.length} levels)</summary><div class="liq-evidence-body"><p>Engine {stamp(active?.asOf)} / fetched {source === 'FYERS' ? stamp(receivedAt || null) : 'Local computation / no broker fetch'}. Current quote and confirmation entry are separate. FYERS LIVE requires a fresh update, not a snapshot or history refresh.</p>{#if market?.historySummary}<p>API presentation: {market.historySummary.candles.returned} of {market.historySummary.candles.total} candles, {market.historySummary.levels.returned} of {market.historySummary.levels.total} levels, {market.historySummary.setups.returned} of {market.historySummary.setups.total} setups. Current plans and resting pools are retained; historical presentation is bounded.</p>{/if}{#if streamMessage && source === 'FYERS'}<p>{streamMessage}</p>{/if}<div class="liq-level-list">{#each frameLevels as level}<div><strong>{level.timeframe} {level.side} / {level.kind}</strong><span>{price(level.price)}</span><span>{level.state.replaceAll('_', ' ')}</span><span>Zone {price(level.zoneLow)} - {price(level.zoneHigh)}</span></div>{:else}<p>No level evidence available for this selection.</p>{/each}</div>{#each active?.limitations ?? [] as limitation}<p>{limitation}</p>{/each}{#each active?.data?.instruments?.[selected]?.errors ?? [] as item}<p class="liq-error">{item.message}</p>{/each}<a href="/" onclick={navigate}>Broker connection settings</a></div></details>
  {#if market?.levels.some(level => level.objectiveConsumedAt != null)}
    <details class="liq-evidence"><summary>Used objectives: excluded from clean targets</summary><div class="liq-evidence-body">
      <p>A selected objective was touched. It is no longer a clean target; an unswept source level can still form a later sweep/trap. No trade fill is assumed.</p>
      {#each market.levels.filter(level => level.objectiveConsumedAt != null) as level}<p>{level.timeframe} {level.side} / {price(level.side === 'BSL' ? level.zoneLow : level.zoneHigh)} / observed {stamp(level.objectiveConsumedAt)}</p>{/each}
    </div></details>
  {/if}
</div>

{#if showManual}<LiquidityManual symbol={selected} onAnalyze={manualAnalyze} onClose={() => showManual = false} />{/if}
{#if showGuide}<LiquidityGuide {market} {setup} {management} {action} {source} {usable} at={analysisTime} {waitReason} {entryStart} {entryEnd} {selectedFrame} onClose={() => showGuide = false} />{/if}
{#if showJournal}<dialog class="liq-journal" bind:this={journalDialog} onclose={() => { showJournal = false; logPlan = null; }} aria-labelledby="journal-title"><div class="liq-journal-head"><div><p class="eyebrow">ON THIS MACHINE ONLY</p><h2 id="journal-title">Liquidity journal</h2></div><button class="secondary" onclick={() => { showJournal = false; logPlan = null; }}>Close</button></div><p class="liq-journal-info">Records are analytical plans, not executed broker trades. SIMULATED and MANUAL entries always retain their source.</p>{#if logPlan}<form onsubmit={savePlan}><h3>{logPlan.source} / {logPlan.direction.toUpperCase()} / {logPlan.symbol}</h3><p>Entry {price(logPlan.entry)} / SL {price(logPlan.stop)} / TP1 {price(logPlan.tp1)} / TP2 {price(logPlan.tp2)}</p><label for="journal-notes">Notes (optional)</label><textarea id="journal-notes" maxlength="500" rows="3" bind:value={notes}></textarea><button class="primary" disabled={saving}>{saving ? 'Saving...' : 'Save analytical plan'}</button></form>{/if}{#if journalError}<p class="liq-alert" role="alert">{journalError}</p>{/if}{#if journalLoading}<p class="liq-journal-info">Loading local records...</p>{:else}<div class="liq-journal-entries">{#each journal as entry (entry.id)}<article><div><strong>{entry.source} / {entry.direction.toUpperCase()}</strong><span>{stamp(entry.recordedAt)}</span></div><p>{entry.symbol} / Entry {price(entry.entry)} / SL {price(entry.stop)} / TP1 {price(entry.tp1)} / TP2 {price(entry.tp2)}</p>{#if entry.notes}<p>{entry.notes}</p>{/if}<small>Analytical plan / not a broker trade</small></article>{:else}<p>No analytical plans have been recorded on this machine.</p>{/each}</div>{/if}</dialog>{/if}

<style>
  :global(.shell:has(.liquidity) main){max-width:1800px;padding:20px 24px}.liquidity{min-width:0;font-size:12px}.liq-heading{display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;gap:12px}.liq-heading .eyebrow{font-size:9px}.liq-heading h1{font-size:34px;margin:3px 0 0;letter-spacing:-.04em}.liq-heading h1 span{color:var(--muted);font-style:italic}.liq-clock{display:grid;text-align:right;font:10px ui-monospace,monospace;color:var(--muted)}.liq-clock strong{font-size:21px;letter-spacing:.04em;color:var(--text)}.liq-clock span{margin-top:3px}.liq-toolbar{display:flex;gap:14px;justify-content:space-between;align-items:stretch}.liq-indices{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;flex:1}.liq-indices button{padding:8px 12px;border:1px solid var(--line);border-radius:8px;background:var(--surface);color:var(--text);text-align:left;min-width:0}.liq-indices button.selected{border-color:var(--active-border);background:var(--selected);box-shadow:inset 0 2px var(--active-border)}.liq-indices button>span{display:flex;justify-content:space-between;align-items:center;font-weight:700}.liq-indices i{height:5px;width:5px;border-radius:50%;background:var(--green)}.liq-indices strong{display:block;font:18px ui-monospace,monospace;margin:3px 0}.liq-indices small{font:8px ui-monospace,monospace;letter-spacing:.06em}.liq-controls{display:grid;gap:5px;min-width:225px}.liq-source{display:flex;background:var(--surface-muted);border-radius:6px;padding:2px;gap:2px}.liq-source button{flex:1;background:none;border:0;border-radius:4px;color:var(--muted);font:700 10px ui-monospace,monospace;padding:5px 9px}.liq-source button.selected{background:var(--surface);color:var(--text);box-shadow:0 1px 4px #0002}.liq-source span{padding:5px}.liq-window{border:0;padding:3px 0;background:none;color:var(--text);font:11px ui-monospace,monospace;text-align:left}.liq-window span{color:var(--green);text-decoration:underline;margin-left:6px}.liq-checkbox{display:flex;align-items:center;gap:6px;font-size:11px;font-weight:500;margin:0}input[type=checkbox]{width:12px;height:12px;padding:0;accent-color:var(--button);margin:0}.liq-settings{display:flex;flex-wrap:wrap;gap:12px;align-items:end;background:var(--surface);border:1px solid var(--line);padding:12px;border-radius:8px;margin-top:8px}.liq-settings label{font-size:10px}.liq-settings input{max-width:140px;padding:5px}.liq-settings p{width:100%;color:var(--muted)}.liq-feed{display:flex;gap:10px;align-items:center;color:var(--muted);font-size:10px;padding:10px 0;flex-wrap:wrap}.liq-feed-badge{font:700 9px ui-monospace,monospace;background:var(--warning-bg);color:var(--warning-text);padding:4px 7px;border-radius:4px;white-space:nowrap}.liq-feed-badge.live{background:var(--live-bg);color:var(--live-text)}.liq-feed-badge.synthetic{background:var(--provider-bg);color:var(--provider-text)}.liq-feed-badge i{display:inline-block;height:5px;width:5px;background:currentColor;border-radius:50%;margin-right:5px}.liq-feed button{border:0;background:none;color:var(--green);padding:2px;font-size:10px}.liq-feed button:first-of-type{margin-left:auto}.liq-hero{display:grid;grid-template-columns:minmax(220px,.95fr) minmax(0,2fr);gap:20px;padding:16px 20px;background:var(--surface);border:1px solid var(--line);border-left:4px solid var(--warning-text);border-radius:9px;margin-bottom:12px}.liq-hero.buy{border-left-color:var(--green);background:var(--success-bg)}.liq-hero.sell{border-left-color:var(--danger);background:var(--danger-bg)}.liq-kicker{font:9px ui-monospace,monospace;letter-spacing:.04em;color:var(--muted)}.liq-decision>strong{display:block;font:700 42px/.98 ui-monospace,monospace;letter-spacing:-.07em;margin:8px 0}.liq-hero.buy .liq-decision>strong{color:var(--green)}.liq-hero.sell .liq-decision>strong{color:var(--danger)}.liq-decision p{font-size:11px;color:var(--muted);max-width:450px;line-height:1.4}.liq-plan{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));align-content:center;gap:12px}.liq-plan>div{border-left:1px solid var(--line);padding-left:12px;min-width:0}.liq-plan span{font:9px ui-monospace,monospace;color:var(--muted)}.liq-plan strong{display:block;font:600 clamp(13px,1.5vw,21px) ui-monospace,monospace;margin:7px 0;overflow-wrap:anywhere}.liq-plan small{font-size:9px;line-height:1.4}.liq-plan>p{grid-column:1/-1;font:9px ui-monospace,monospace;text-align:right;color:var(--muted)}.liq-plan.evidence strong{color:var(--muted)}.liq-workbench{display:grid;grid-template-columns:minmax(250px,.8fr) minmax(0,1.9fr);gap:12px}.liq-matrix,.liq-chart-panel,.liq-bottom{background:var(--surface);border:1px solid var(--line);border-radius:9px;min-width:0;overflow:hidden}.liq-section-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:11px 13px;border-bottom:1px solid var(--line-soft)}.liq-section-head h2{font-size:12px;font-weight:650}.liq-section-head span,.liq-section-head p{font-size:9px;color:var(--muted)}.liq-section-head h2 span{margin-left:7px;font:9px ui-monospace,monospace}.liq-section-head p{margin-top:3px}.liq-matrix-header,.liq-frame{display:grid;grid-template-columns:34px 1fr 64px;gap:8px;align-items:center}.liq-matrix-header{font:8px ui-monospace,monospace;padding:8px 13px;color:var(--muted)}.liq-matrix-header span:last-child{text-align:right}.liq-frame{width:100%;border:0;border-top:1px solid var(--line-soft);background:none;color:var(--muted);text-align:left;padding:8px 13px;font-size:10px;min-height:31px}.liq-frame>strong{font:600 11px ui-monospace,monospace;color:var(--text)}.liq-frame.highlighted{background:var(--active-bg);color:var(--active-label);box-shadow:inset 3px 0 var(--active-border)}.liq-frame.selected{outline:1px solid var(--active-border);outline-offset:-1px;background:var(--selected)}.liq-frame:hover{background:var(--hover)}.liq-pool-count{text-align:right;font:10px ui-monospace,monospace}.liq-pool-count b:first-child{color:var(--warning-text)}.liq-pool-count b:last-child{color:var(--provider-text)}.liq-state{font:8px ui-monospace,monospace;font-weight:650;letter-spacing:.025em}.liq-bias{padding:10px 13px;background:var(--surface-subtle);border-top:1px solid var(--line)}.liq-bias>strong{display:block;color:var(--green);font:700 14px ui-monospace,monospace;margin:3px 0}.liq-bias>strong.conflicted{color:var(--warning-text)}.liq-bias p{color:var(--muted);font-size:10px;line-height:1.35}.liq-chart-toggles{display:flex;flex-wrap:wrap;gap:8px 12px;padding:7px 12px}.liq-chart-toggles label{display:flex;align-items:center;gap:5px;font-size:9px;font-weight:500;margin:0}.liq-link{background:none;border:0;color:var(--green);font-size:10px;white-space:nowrap;padding:0}.liq-chart-context{display:flex;gap:7px;flex-wrap:wrap;border-top:1px solid var(--line-soft);padding:8px 12px;color:var(--muted);font-size:9px}.liq-bottom{display:grid;grid-template-columns:minmax(0,1.6fr) minmax(190px,1fr) 150px;gap:0;margin-top:12px}.liq-checks .liq-section-head{border-bottom:0;padding-bottom:5px}.liq-checks ul{list-style:none;padding:0 13px 10px;margin:0;display:flex;flex-wrap:wrap;gap:6px 12px}.liq-checks li{font-size:9px;color:var(--muted)}.liq-checks b{font:700 8px ui-monospace,monospace;color:var(--warning-text);margin-right:3px}.liq-checks li.passed b{color:var(--green)}.liq-management{border-inline:1px solid var(--line);padding:11px 13px}.liq-management>strong{display:block;font:700 12px ui-monospace,monospace;margin:5px 0}.liq-management p,.liq-management>span:last-child{font-size:9px;color:var(--muted);line-height:1.45}.liq-actions{display:grid;gap:5px;padding:11px}.liq-actions button{font:700 9px ui-monospace,monospace;padding:6px 8px}.liq-actions button:disabled{cursor:not-allowed}.liq-actions small{font-size:8px;margin:0;line-height:1.4}.liq-evidence{margin-top:10px;color:var(--muted);font-size:10px}.liq-evidence summary{cursor:pointer}.liq-evidence-body{padding:12px;background:var(--surface);border:1px solid var(--line);border-radius:8px;margin-top:7px}.liq-evidence p{margin:5px 0}.liq-level-list{display:grid;gap:4px;margin:10px 0;max-height:260px;overflow:auto}.liq-level-list>div{display:grid;grid-template-columns:1fr 90px 1fr 1.5fr;gap:8px;padding:5px;border-bottom:1px solid var(--line-soft);font:10px ui-monospace,monospace}.liq-alert,.liq-notice{padding:8px 10px;border-radius:6px;margin:0 0 10px;font-size:11px;background:var(--warning-bg);color:var(--warning-text)}.liq-notice{background:var(--success-bg);color:var(--success-text)}.liq-error{color:var(--danger)}.liq-simulation{display:flex;gap:8px;flex-wrap:wrap;align-items:center;padding:8px 10px;background:var(--provider-bg);color:var(--provider-text);margin-bottom:10px;border-radius:7px;font-size:10px}.liq-simulation label{display:flex;align-items:center;gap:6px;margin:0;font-size:10px}.liq-simulation select{background:var(--surface);color:var(--text);border:1px solid var(--line);padding:5px;border-radius:4px}.liq-simulation button{font-size:10px;padding:5px 8px}.liq-filter-empty{height:330px;display:flex;flex-direction:column;justify-content:center;align-items:center;padding:30px;text-align:center;gap:8px;color:var(--muted)}
  .liq-journal{width:min(900px,calc(100% - 24px));max-height:90dvh;padding:0;border:1px solid var(--line);border-radius:12px;color:var(--text);background:var(--surface)}.liq-journal::backdrop{background:#0009}.liq-journal-head{display:flex;justify-content:space-between;gap:12px;align-items:center;padding:20px 22px 10px}.liq-journal h2{font:normal 30px Georgia,serif}.liq-journal-info{color:var(--muted);font-size:12px;padding:0 22px 14px}.liq-journal form{border-block:1px solid var(--line);background:var(--surface-subtle)}.liq-journal h3{font-size:13px;margin:0 0 8px}.liq-journal form p{font:11px ui-monospace,monospace;margin-bottom:12px}.liq-journal textarea{width:100%;resize:vertical;padding:8px;color:var(--text);background:var(--surface);border:1px solid var(--input-border);border-radius:6px;margin-bottom:8px}.liq-journal-entries{padding:10px 22px 22px;font-size:12px}.liq-journal-entries article{padding:12px 0;border-bottom:1px solid var(--line)}.liq-journal-entries article>div{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:11px}.liq-journal-entries p{overflow-wrap:anywhere;margin-top:5px}.liq-journal-entries span,.liq-journal-entries small{color:var(--muted);font-size:10px}
  @media(min-width:1400px){.liq-workbench{grid-template-columns:minmax(300px,.85fr) minmax(0,2fr)}}
  @media(max-width:1150px){:global(.shell:has(.liquidity) main){padding:16px}.liq-toolbar{flex-direction:column;gap:8px}.liq-controls{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between}.liq-source{min-width:180px}.liq-hero{gap:12px;padding:13px}.liq-plan{gap:8px}.liq-plan>div{padding-left:8px}.liq-workbench{grid-template-columns:240px minmax(0,1fr)}.liq-bottom{grid-template-columns:minmax(0,1.5fr) minmax(180px,1fr)}.liq-actions{grid-column:1/-1;display:flex;flex-wrap:wrap;border-top:1px solid var(--line);align-items:center}.liq-actions small{margin-left:auto}.liq-management{border-right:0}}
  @media(max-width:850px){.liq-hero{grid-template-columns:1fr}.liq-decision{display:grid;grid-template-columns:90px 1fr;gap:4px 10px}.liq-decision>.liq-kicker{grid-column:1/-1}.liq-decision>strong{font-size:35px;margin:5px 0}.liq-decision p{align-self:center}.liq-plan strong{font-size:16px}.liq-workbench{grid-template-columns:210px minmax(0,1fr)}.liq-matrix-header,.liq-frame{grid-template-columns:28px 1fr 50px;gap:5px;padding-inline:10px}.liq-heading h1{font-size:29px}.liq-heading .eyebrow{font-size:8px}}
  @media(max-width:700px){.liq-workbench{display:flex;flex-direction:column}.liq-chart-panel{order:-1}.liq-matrix-header,.liq-frame{grid-template-columns:45px 1fr 90px}.liq-frame{padding-block:10px}.liq-bottom{grid-template-columns:1fr}.liq-management{border-inline:0;border-top:1px solid var(--line)}.liq-checks ul{gap:9px}.liq-checks li{font-size:11px}.liq-actions{display:grid;grid-template-columns:1fr 1fr}.liq-actions small{margin:0}.liq-actions button{min-height:37px}.liq-level-list>div{grid-template-columns:1fr 1fr}.liq-hero{margin-bottom:10px}.liq-plan{gap:8px 0}.liq-plan>div{padding-left:6px}.liq-plan span{font-size:8px}.liq-plan strong{font-size:13px}.liq-plan small{font-size:8px}.liq-clock strong{font-size:17px}.liq-clock span{font-size:8px}.liq-heading h1{font-size:26px}.liq-heading .eyebrow{display:none}.liq-indices button{padding:8px}.liq-indices button>span{font-size:10px}.liq-indices strong{font-size:14px}.liq-indices small{font-size:7px}.liq-controls{gap:8px}.liq-source{min-width:160px}.liq-feed{gap:7px}.liq-feed>span:nth-child(2){flex-basis:100%;order:2}.liq-hero .liq-kicker{font-size:8px}.liq-journal-head{padding:16px}.liq-journal-info,.liq-journal-entries{padding-inline:16px}}
  @media(min-width:1100px) and (max-height:950px){
    :global(.shell:has(.liquidity) main){padding:12px 18px}.liquidity{--liq-extra:0px;--liq-notice:0px}.liquidity:has(.liq-simulation){--liq-extra:50px}.liquidity:has(.liq-notice){--liq-notice:35px}.liq-heading{margin-bottom:10px}.liq-heading .eyebrow{font-size:8px}.liq-heading h1{font-size:27px}.liq-feed{padding-block:6px}.liq-hero{padding:10px 14px;gap:12px;margin-bottom:10px}.liq-decision>strong{font-size:34px;margin-block:6px}.liq-decision p{max-height:31px;overflow:auto}.liq-workbench{height:clamp(240px,calc(100dvh - 430px - var(--liq-extra) - var(--liq-notice)),410px)}.liq-matrix{display:grid;grid-template-rows:auto auto repeat(9,minmax(0,1fr)) auto}.liq-frame{min-height:0;padding-block:3px}.liq-bias{padding-block:7px}.liq-bias p{max-height:27px;overflow:auto}.liq-chart-panel{display:flex;flex-direction:column}.liq-chart-panel>.liq-section-head,.liq-chart-toggles,.liq-chart-context{flex:none}.liq-chart-context{padding-block:6px}:global(.liq-chart-panel .chart-area){height:auto;flex:1;min-height:100px}:global(.liq-chart-panel .chart-host){position:absolute;inset:0;height:100%}.liq-filter-empty{height:auto;flex:1;min-height:100px}.liq-bottom{grid-template-columns:minmax(0,1.6fr) minmax(190px,1fr) 150px;margin-top:10px}.liq-checks ul{max-height:70px;overflow:auto}.liq-management{padding-block:9px;border-right:1px solid var(--line)}.liq-management p{max-height:40px;overflow:auto}.liq-actions{grid-column:auto;display:grid;border-top:0;gap:4px;padding:9px}.liq-actions small{margin:0}.liq-actions button{padding-block:5px}.liq-evidence{margin-top:7px}
  }
  .liq-filter-note{font-size:10px;color:var(--warning-text);background:var(--warning-bg);padding:5px 12px;margin:0;flex:none}
  @media(min-width:1100px) and (max-height:950px){.liq-workbench{height:clamp(220px,calc(100dvh - 460px - var(--liq-extra) - var(--liq-notice)),410px)}.liq-frame{padding-block:1px}}
  @media(max-width:700px){.liq-plan{grid-template-columns:repeat(2,minmax(0,1fr));gap:14px 0}.liq-plan strong{font-size:18px}.liq-plan small{font-size:10px}.liq-plan span,.liq-indices small,.liq-chart-toggles label{font-size:10px}.liq-frame .liq-state,.liq-pool-count{font-size:11px}.liq-frame{min-height:40px}.liq-chart-context{font-size:10px}.liq-bias p{font-size:11px}.liq-indices strong{font-size:16px}.liq-indices small{font-size:8px}}
  .liq-workbench{grid-template-columns:minmax(350px,1fr) minmax(0,1.7fr)}
  .liq-matrix-header,.liq-frame{grid-template-columns:28px 44px minmax(64px,1fr) minmax(64px,1fr) 50px;gap:6px}
  .liq-matrix-header span{text-align:left}.liq-row-bias{font:8px ui-monospace,monospace}.liq-row-price{min-width:0;overflow-wrap:anywhere;font:9px ui-monospace,monospace;text-align:left}.liq-row-price small{font:7px ui-monospace,monospace;margin:0}.liq-row-price b{font-weight:500}.liq-frame .liq-row-price:nth-child(3) b{color:var(--warning-text)}.liq-frame .liq-row-price:nth-child(4) b{color:var(--provider-text)}
  .liq-filter-empty.liq-filter-note{height:auto;min-height:0;display:block;flex:none;text-align:left;padding:7px 12px;margin:0;font-size:10px}
  .liq-evidence{margin-top:3px}
  .liq-guide-actions{display:flex;gap:12px;align-items:center;flex-wrap:wrap;justify-content:flex-end}
  @media(min-width:1100px) and (max-height:950px){:global(.shell:has(.liquidity) main){padding-bottom:6px}}
  @media(max-width:370px){.liq-matrix-header,.liq-frame{grid-template-columns:24px 34px minmax(0,1fr) minmax(0,1fr) 44px;gap:4px;padding-inline:7px}.liq-row-price{font-size:8px}.liq-state{font-size:7px}}
  .eq-chart-section{min-width:0;margin:16px 0 0;border:1px solid var(--line);border-radius:10px;background:var(--surface);overflow:hidden}
  .eq-chart-head{display:flex;justify-content:space-between;align-items:center;gap:16px;padding:13px 16px;border-bottom:1px solid var(--line)}
  .eq-chart-head>div{display:flex;flex-direction:column;gap:4px}
  .eq-chart-eyebrow{font-size:9px;letter-spacing:.08em;overflow-wrap:anywhere}
  .eq-chart-head h2{font:normal 20px/1.2 Georgia,serif;margin:2px 0}
  .eq-chart-head p{font-size:11px;color:var(--muted);margin:0}
  .eq-chart-scroll{display:flex;flex-direction:column;gap:10px;padding:10px 16px;overflow:auto;max-height:70vh}
  .eq-chart-empty{padding:16px;text-align:center;color:var(--muted);font-size:11px;border:1px dashed var(--line);border-radius:6px;background:var(--surface-subtle)}
  @media(max-width:700px){.eq-chart-head{align-items:start;flex-direction:column;gap:10px;padding:13px 14px}.eq-chart-scroll{padding:10px 14px}}
</style>
