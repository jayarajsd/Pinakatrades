<script lang="ts">
  import { untrack } from 'svelte';
  import TandemChart from './TandemChart.svelte';
  import { analyzeTandemMarkets, normalizeTandemOptions, TANDEM_SYMBOLS, type TandemAnalysis, type TandemSetup } from '../shared/tandemEngine';
  import { generateTandemSimulation, TANDEM_SIMULATION_SCENARIOS, TANDEM_SIMULATION_MAX_STEP } from '../shared/tandem-simulation';
  import { summarizeTandemOptions, type TandemOptionSummary } from '../shared/tandemOptions';
  import { tandemIndices, tandemStocks, freshTandemQuote, formingTandemBar, tandemEntryAction, tandemQuoteBreach, rememberTandemQuote, observedTandemBreach, type TandemQuote, type TandemForming, type TandemObservation } from './tandem-view';

  let { authorized, connectedAt, connectionState, now, navigate, onUnauthorized }: {
    authorized: boolean; connectedAt: number | null; connectionState: 'loading' | 'loaded' | 'unavailable'; now: number;
    navigate: (event: MouseEvent) => void; onUnauthorized: () => void;
  } = $props();
  type InstrumentData = { status: string; gaps: { date: string; missingCandles: number }[]; errors: { message: string }[]; oneMinute?: { count: number }; freshness?: { ageMs: number | null } };
  type Snapshot = TandemAnalysis & { uiSource: 'FYERS' | 'SIMULATED'; uiFeedEpoch?: number; data?: { ready: boolean; instruments: Record<string, InstrumentData>; fetchedAt: number }; optionSummary?: TandemOptionSummary };
  let source = $state<'FYERS' | 'SIMULATED'>('FYERS');
  let scenario = $state<(typeof TANDEM_SIMULATION_SCENARIOS)[number]>('aligned-bullish');
  let step = $state(0);
  let timeframe = $state<1 | 3>(1);
  let triggerMode = $state<'breakout' | 'retest'>('breakout');
  let syncBars = $state<0 | 1>(0);
  let requireVolume = $state(false);
  let includeOptions = $state(true);
  let snapshot = $state<Snapshot>();
  let loading = $state(false);
  let error = $state('');
  let notice = $state('');
  let refreshNow: (() => Promise<void>) | undefined;
  let streamState = $state('disconnected');
  let generation = $state(0);
  let quotes = $state<Record<string, TandemQuote>>({});
  let forming = $state<Record<string, TandemForming>>({});
  let retired = $state<Record<string, string>>({});
  let observations = $state<Record<string, TandemObservation[]>>({});
  let feedEpoch = $state(0);
  let historyRequiredThrough = $state(0);
  let windows = $state(normalizeTandemOptions().executionWindows);
  let showSettings = $state(false);
  let showGuide = $state(false);
  let guide = $state<HTMLDialogElement>();
  let draftMorningStart = $state('09:30'), draftMorningEnd = $state('10:30');
  let draftAfternoonStart = $state('13:30'), draftAfternoonEnd = $state('15:00');
  let settingsError = $state('');
  const priceFormat = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const timeFormat = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'medium' });
  const price = (n: number | null | undefined) => n == null || !Number.isFinite(n) ? 'Unavailable' : priceFormat.format(n);
  const stamp = (n: number | null | undefined) => n == null || !Number.isFinite(n) ? 'Unavailable' : `${timeFormat.format(n)} IST`;
  const symbols = Object.values(TANDEM_SYMBOLS);
  let options = $derived({ executionTimeframe: timeframe, triggerMode, syncBars, requireStockVolume: requireVolume, executionWindows: windows });
  let analysisTime = $derived(source === 'SIMULATED' ? snapshot?.asOf ?? now : now);
  let setup = $derived(snapshot?.setups.find(item => item.id === snapshot?.decision.setupId));
  let plan = $derived(setup?.plan ?? snapshot?.plan);
  let fresh = $derived(symbols.every(symbol => freshTandemQuote(quotes[symbol], streamState, generation, now)));
  let historyHealthy = $derived(snapshot?.uiSource === source && (source === 'SIMULATED'
    || snapshot.data?.ready === true && snapshot.uiFeedEpoch === feedEpoch && !error && snapshot.asOf <= now + 5000 && now - snapshot.asOf < 90000
      && symbols.every(symbol => (snapshot?.markets[symbol]?.lastBarTime ?? 0) >= historyRequiredThrough)));
  let settingsMatch = $derived(snapshot?.options.executionTimeframe === timeframe && snapshot.options.triggerMode === triggerMode
    && snapshot.options.syncBars === syncBars && snapshot.options.requireStockVolume === requireVolume
    && JSON.stringify(snapshot.options.executionWindows) === JSON.stringify(windows));
  let usable = $derived(historyHealthy && settingsMatch && (source === 'SIMULATED' || authorized && fresh));
  function breachPlan(cohort: TandemSetup) {
    return { direction: cohort.direction, entryAt: cohort.pairedAt,
      stop: cohort.plan?.stop ?? (cohort.structuralStop ?? NaN) * (cohort.direction === 'bullish' ? 1 - (snapshot?.options.stopBufferPercent ?? 0) / 100 : 1 + (snapshot?.options.stopBufferPercent ?? 0) / 100),
      target: cohort.plan?.targets[0]?.price ?? cohort.targetSnapshot[0]?.price,
      nseLevels: [{ symbol: TANDEM_SYMBOLS.nifty, price: cohort.confirmations.nifty.level.price }, { symbol: TANDEM_SYMBOLS.bank, price: cohort.confirmations.bank.level.price }] };
  }
  let quoteBlocker = $derived(source === 'FYERS' && setup ? retired[setup.id] || observedTandemBreach(breachPlan(setup), observations) : null);
  let action = $derived(tandemEntryAction({ action: snapshot?.decision.action, eligible: setup?.eligible ?? false, usable,
    now: analysisTime, freshUntil: plan?.freshUntil, expiresAt: plan?.expiresAt, windows, quoteBlocker }));
  let reason = $derived(source === 'FYERS' && !authorized ? 'Authorize FYERS to load genuine 1-minute history and the live five-symbol feed.'
    : error ? error : source === 'FYERS' && !historyHealthy ? 'History is incomplete, stale or still loading. No current entry can be verified.'
    : quoteBlocker ? quoteBlocker : source === 'FYERS' && !fresh ? 'Waiting for fresh live updates on all three indices and both bank stocks. Snapshots do not qualify.'
    : action === 'WAIT' ? snapshot?.decision.reasons.join(' ') || 'Waiting for a synchronized NSE break.'
    : 'Both NSE 5-minute breaks and bank participation passed, followed by a later Sensex execution close. Analytical spot reference, not a fill.');
  let optionSummary = $derived(snapshot?.optionSummary);
  let sensexCandles = $derived(snapshot?.candles[`${timeframe}M`].slice(-150) ?? []);
  let pending = $derived(source === 'FYERS' && freshTandemQuote(quotes[TANDEM_SYMBOLS.sensex], streamState, generation, now)
    && forming[TANDEM_SYMBOLS.sensex]?.time === formingTandemBar(undefined, quotes[TANDEM_SYMBOLS.sensex], timeframe)?.time ? forming[TANDEM_SYMBOLS.sensex] : undefined);
  let chartLevels = $derived([
    ...(snapshot?.markets[TANDEM_SYMBOLS.sensex].nearLevels.above.slice(0, 2) ?? []).map(level => ({ price: level.price, label: level.type })),
    ...(snapshot?.markets[TANDEM_SYMBOLS.sensex].nearLevels.below.slice(0, 2) ?? []).map(level => ({ price: level.price, label: level.type })),
    ...(plan ? [{ price: plan.entryReference, label: 'ENTRY REF', kind: 'entry' }, { price: plan.stop, label: 'SPOT SL', kind: 'stop' }, ...plan.targets.slice(0, 3).map((target, i) => ({ price: target.price, label: `TP${i + 1} ${target.type}` }))] : []),
  ]);

  $effect(() => {
    if (source !== 'SIMULATED') return;
    const fixture = generateTandemSimulation(scenario, step);
    const analysis = analyzeTandemMarkets(fixture.markets, fixture.asOf, options);
    snapshot = { ...analysis, uiSource: 'SIMULATED', optionSummary: summarizeTandemOptions({ spot: analysis.markets[TANDEM_SYMBOLS.sensex].lastPrice, asOf: fixture.asOf }) };
    error = ''; notice = ''; loading = false;
  });
  $effect(() => {
    if (source !== 'FYERS') return;
    void connectedAt;
    const epoch = feedEpoch;
    const settings = { ...options, includeOptionsChain: includeOptions };
    if (!authorized) { snapshot = undefined; return; }
    let disposed = false, active = false, controller: AbortController | undefined;
    untrack(() => { snapshot = undefined; error = ''; });
    async function refresh() {
      if (active || disposed) return;
      active = true; loading = true; controller = new AbortController();
      const timer = window.setTimeout(() => controller?.abort(), 45000);
      try {
        const response = await fetch(`/api/tandem?${new URLSearchParams({ settings: JSON.stringify(settings) })}`, { cache: 'no-store', signal: controller.signal });
        const result = await response.json();
        if (response.status === 401) { if (!disposed) { snapshot = undefined; onUnauthorized(); } return; }
        if (!response.ok) throw new Error(result.error || 'Tandem request failed.');
        if (!result.markets || !result.decision || !Array.isArray(result.setups)) throw new Error('Invalid Tandem analysis response.');
        if (!disposed) { snapshot = { ...result, uiSource: 'FYERS', uiFeedEpoch: epoch }; error = ''; }
      } catch (cause) { if (!disposed) error = cause instanceof Error && cause.name !== 'AbortError' ? cause.message : 'Tandem request timed out; previous evidence is not current.'; }
      finally { window.clearTimeout(timer); active = false; if (!disposed) loading = false; }
    }
    refreshNow = refresh; void refresh(); const timer = window.setInterval(refresh, 30000);
    return () => { disposed = true; refreshNow = undefined; window.clearInterval(timer); controller?.abort(); };
  });
  $effect(() => {
    void connectedAt;
    quotes = {}; forming = {}; generation = 0; streamState = 'disconnected';
    if (source !== 'FYERS' || !authorized) return;
    let disposed = false;
    const feed = new EventSource('/api/tandem/stream');
    const read = (event: MessageEvent) => { try { return JSON.parse(event.data); } catch { return null; } };
    const accept = (data: { symbol?: string; price?: number; timestamp?: number }, update: boolean) => {
      if (disposed || !data?.symbol || !symbols.includes(data.symbol as typeof symbols[number]) || typeof data.price !== 'number' || !Number.isFinite(data.price) || data.price <= 0) return;
      const at = typeof data.timestamp === 'number' ? data.timestamp : 0, receivedAt = Date.now();
      if (quotes[data.symbol]?.at > at) return;
      const quote = { price: data.price, at, receivedAt, generation, update };
      quotes[data.symbol] = quote;
      if (!update || !freshTandemQuote(quote, streamState, generation, receivedAt)) return;
      observations[data.symbol] = rememberTandemQuote(observations[data.symbol] ?? [], quote);
      if (data.symbol === TANDEM_SYMBOLS.sensex) forming[data.symbol] = formingTandemBar(forming[data.symbol], quote, timeframe)!;
      for (const cohort of snapshot?.setups ?? []) {
        if (!['waiting', 'confirmed'].includes(cohort.status)) continue;
        const breach = tandemQuoteBreach(breachPlan(cohort), data.symbol, quote);
        if (breach) retired[cohort.id] = breach;
      }
    };
    function reconnectBoundary() {
      generation++; feedEpoch++; historyRequiredThrough = Math.ceil(Date.now() / 60000) * 60000; forming = {};
    }
    feed.addEventListener('status', event => {
      const data = read(event); if (disposed || !data) return;
      if ((data.state === 'live') !== (streamState === 'live')) reconnectBoundary();
      streamState = data.state; if (data.state === 'disconnected') feed.close();
    });
    feed.addEventListener('snapshot', event => { const rows = read(event); if (Array.isArray(rows)) rows.forEach(row => accept(row, false)); });
    feed.addEventListener('quote', event => accept(read(event), true));
    feed.onerror = () => { if (disposed) return; if (streamState !== 'reconnecting') reconnectBoundary(); streamState = 'reconnecting'; };
    return () => { disposed = true; feed.close(); };
  });
  $effect(() => { void timeframe; forming = {}; });
  $effect(() => { void connectedAt; void authorized; retired = {}; observations = {}; });
  $effect(() => {
    if (source !== 'FYERS' || snapshot?.uiSource !== 'FYERS') return;
    for (const cohort of snapshot.setups) {
      if (!['waiting', 'confirmed'].includes(cohort.status)) continue;
      const reason = observedTandemBreach(breachPlan(cohort), observations);
      if (reason && !untrack(() => retired[cohort.id])) retired[cohort.id] = reason;
    }
  });
  function applySettings(event: SubmitEvent) {
    event.preventDefault();
    try {
      const next = [{ start: draftMorningStart, end: draftMorningEnd }, { start: draftAfternoonStart, end: draftAfternoonEnd }];
      normalizeTandemOptions({ ...options, executionWindows: next }); windows = next; settingsError = ''; showSettings = false;
    } catch { settingsError = 'Use ordered, nonoverlapping windows between 09:15 and 15:30 IST.'; }
  }
  function changeSource(next: 'FYERS' | 'SIMULATED') {
    if (source === next) return;
    snapshot = undefined; error = ''; notice = ''; source = next;
  }
  function openGuide() { showGuide = true; queueMicrotask(() => guide?.showModal()); }
  async function copyPlan() {
    if (!plan || !setup) return;
    const text = [`TANDEM THEORY / ${source} / ${action === 'WAIT' ? 'CONTEXT ONLY' : action}`, `Confirmed ${stamp(plan.time)}`,
      `Nifty broken level ${price(setup.confirmations.nifty.level.price)}; Bank Nifty ${price(setup.confirmations.bank.level.price)}`,
      `Sensex spot entry ${price(plan.entryReference)}; stop ${price(plan.stop)}; ${plan.targets.map((target, i) => `TP${i + 1} ${price(target.price)}`).join('; ')}`,
      'No option premium target inferred. Analytical reference, no order or fill.'].join('\n');
    try { await navigator.clipboard.writeText(text); notice = 'Analytical spot plan copied.'; } catch { notice = 'Clipboard unavailable. The exact plan remains visible.'; }
  }
</script>

<div class="tandem">
  <header class="tandem-heading"><div><p class="eyebrow">CROSS-INDEX RESEARCH / NO AUTOMATED ORDERS</p><h1>Tandem Theory</h1><p>Broad-market confirmation. Banking participation. Sensex execution.</p></div><div class="tandem-heading-actions"><span>{stamp(now)}</span><button class="secondary" onclick={openGuide}>Strategy guide</button></div></header>
  <div class="tandem-controls"><div class="source-toggle" aria-label="Data source"><button class:chosen={source === 'FYERS'} aria-pressed={source === 'FYERS'} onclick={() => changeSource('FYERS')}>FYERS</button><button class:chosen={source === 'SIMULATED'} aria-pressed={source === 'SIMULATED'} onclick={() => changeSource('SIMULATED')}>SIMULATED</button></div>
    <label>Sensex execution<select bind:value={timeframe}><option value={1}>1 minute</option><option value={3}>3 minutes</option></select></label>
    <label>Trigger<select bind:value={triggerMode}><option value="breakout">Breakout close</option><option value="retest">Confirmed retest</option></select></label>
    <label>Sync tolerance<select bind:value={syncBars}><option value={0}>Same 5m close</option><option value={1}>Within one 5m bar</option></select></label>
    <label class="check"><input type="checkbox" bind:checked={requireVolume} /> Require actual bank-stock volume</label>
    <label class="check"><input type="checkbox" bind:checked={includeOptions} /> Fetch option chain</label>
    <button class="secondary" onclick={() => showSettings = !showSettings}>Entry windows</button>
    {#if source === 'FYERS'}<button class="secondary" disabled={loading || !authorized} onclick={() => { void refreshNow?.(); }}>{loading ? 'Loading...' : 'Refresh'}</button>{/if}
  </div>
  {#if source === 'SIMULATED'}<div class="simulation"><strong>SIMULATED / NO BROKER DATA</strong><label>Scenario<select bind:value={scenario} onchange={() => step = 0}>{#each TANDEM_SIMULATION_SCENARIOS as item}<option value={item}>{item}</option>{/each}</select></label><button class="secondary" disabled={step === 0} onclick={() => step--}>Previous minute</button><span>Step {step}</span><button class="secondary" disabled={step >= TANDEM_SIMULATION_MAX_STEP} onclick={() => step++}>Next minute</button><span>Replay: {stamp(snapshot?.asOf)}</span></div>{/if}
  {#if showSettings}<form class="window-settings" onsubmit={applySettings}><label>Morning from<input type="time" bind:value={draftMorningStart} required /></label><label>Until<input type="time" bind:value={draftMorningEnd} required /></label><label>Afternoon from<input type="time" bind:value={draftAfternoonStart} required /></label><label>Until<input type="time" bind:value={draftAfternoonEnd} required /></label><button class="primary">Apply windows</button><p>Research defaults only. Candles remain anchored at 09:15 IST.</p>{#if settingsError}<p role="alert">{settingsError}</p>{/if}</form>{/if}
  <section class="decision" class:buy={action === 'BUY'} class:sell={action === 'SELL'} aria-label="Tandem decision"><div><p class="eyebrow">{source} / {source === 'FYERS' ? fresh ? 'FRESH QUOTES' : 'QUOTES NOT VERIFIED LIVE' : 'ISOLATED REPLAY'}</p><strong data-testid="tandem-action">{action}</strong><span class="stage">{quoteBlocker ? 'DIVERGENCE / EXIT GUARD' : snapshot?.decision.stage ?? 'AWAITING DATA'}</span><p>{reason}</p></div><div class="decision-plan"><span>{action === 'WAIT' ? 'CONTEXT ONLY / NOT A NEW ENTRY' : 'SENSEX SPOT PLAN / NOT OPTION PREMIUM'}</span><dl><div><dt>Entry reference</dt><dd>{price(plan?.entryReference)}</dd></div><div><dt>Initial spot SL</dt><dd>{price(plan?.stop)}</dd></div><div><dt>Nearest target</dt><dd>{price(plan?.targets[0]?.price)}</dd></div><div><dt>Initial R:R</dt><dd>{plan ? `${price(plan.rr)}R` : 'Unavailable'}</dd></div></dl>{#if plan}<p>Confirmed {stamp(plan.time)} / fresh until {stamp(plan.freshUntil)}</p><button class="text-button" onclick={copyPlan}>Copy analytical plan</button>{/if}</div></section>
  {#if error}<p class="error" role="alert">{error}</p>{/if}{#if notice}<p role="status">{notice}</p>{/if}
  {#if source === 'FYERS' && !authorized}<p class="connection-note">{connectionState === 'loading' ? 'Checking broker authorization...' : 'FYERS is not authorized.'} <a href="/" onclick={navigate}>Open Broker connection</a>. Simulation remains available without a broker session.</p>{/if}

  <section class="index-grid" aria-label="Three-index confirmation workspace">{#each tandemIndices as instrument}
    {@const item = snapshot?.markets[instrument.symbol]}
    {@const confirmation = instrument.symbol === TANDEM_SYMBOLS.nifty ? setup?.confirmations.nifty : instrument.symbol === TANDEM_SYMBOLS.bank ? setup?.confirmations.bank : undefined}
    <article class="panel"><div class="index-head"><div><h2>{instrument.name}</h2><p>{instrument.role}</p></div><strong>{price(source === 'FYERS' && freshTandemQuote(quotes[instrument.symbol], streamState, generation, now) ? quotes[instrument.symbol].price : item?.lastPrice)}</strong></div>
      <TandemChart compact candles={item?.frames.find(frame => frame.timeframe === '5M')?.confirmedBars.slice(-24) ?? []} levels={confirmation ? [{ price: confirmation.level.price, label: confirmation.level.type }] : []} chartKey={`${source}:${instrument.symbol}:${scenario}`} />
      <div class="index-info"><span>15M: {item?.frames.find(frame => frame.timeframe === '15M')?.direction ?? 'unavailable'}</span><span>30M: {item?.frames.find(frame => frame.timeframe === '30M')?.direction ?? 'unavailable'}</span><p>{confirmation ? `${confirmation.level.type} ${price(confirmation.level.price)} / 5m close ${price(confirmation.bar.close)} / ${stamp(confirmation.time)}` : 'No matched confirmation in the selected cohort.'}</p><p>{source === 'SIMULATED' ? 'SIMULATED candle' : freshTandemQuote(quotes[instrument.symbol], streamState, generation, now) ? `Displayed: LIVE quote at ${stamp(quotes[instrument.symbol].at)}. Closed data` : 'Displayed: FYERS last closed 1M candle, NOT a live quote.'} {stamp(item?.lastBarTime)} / {item?.dataQuality.status ?? 'unavailable'}</p></div>
    </article>
  {/each}</section>

  <div class="tandem-grid"><section class="panel"><div class="section-head"><h2>Sensex execution map / {timeframe}M</h2><span>{triggerMode} / {source}</span></div><TandemChart candles={sensexCandles} forming={pending} levels={chartLevels} chartKey={`${source}:${scenario}:${timeframe}`} /><p class="panel-note">{pending ? 'Amber candle: partial observed live ticks only; not a completed trigger.' : 'Completed genuine 1-minute constituents only.'} Entry and target lines are immutable analytical references, including historical context.</p>
    <div class="target-grid">{#each plan?.targets.slice(0, 3) ?? [] as target, i}<div><strong>TP{i + 1} {price(target.price)}</strong><span>{target.type} / {target.timeframe}</span><span>{price(Math.abs(target.price - plan!.entryReference))} points</span></div>{/each}</div>
  </section>
  <section class="panel bank-panel"><div class="section-head"><h2>Bank participation</h2><span>At the paired 5m close</span></div>{#each tandemStocks as stock}
    {@const evidence = snapshot?.banks.find(bank => bank.symbol === stock.symbol)}
    <article><div><h3>{stock.name}</h3><span class="badge" class:live={evidence?.passed}>{evidence ? evidence.passed ? 'PASSED' : 'BLOCKED' : 'NOT CONFIRMED'}</span></div>
      {#if source === 'FYERS' && freshTandemQuote(quotes[stock.symbol], streamState, generation, now)}<p>LIVE quote: {price(quotes[stock.symbol].price)} / {stamp(quotes[stock.symbol].at)}</p>
      {:else}<p>{source === 'SIMULATED' ? 'SIMULATED last candle' : 'FYERS last closed 1M candle, NOT live'}: {price(snapshot?.markets[stock.symbol].lastPrice)} / {stamp(snapshot?.markets[stock.symbol].lastBarTime)}</p>{/if}
      <p>Body {evidence?.bodyRatio == null ? 'unavailable' : `${Math.round(evidence.bodyRatio * 100)}%`} / relative move {price(evidence?.relativeMove)} of prior range</p><p>Actual stock volume: <strong>{evidence?.volume.status ?? 'unavailable'}</strong>{evidence?.volume.status === 'unavailable' ? requireVolume ? ' / required: blocks entry' : ' / optional, not invented confirmation' : ''}</p>{#each evidence?.reasons ?? [] as message}<p class="warning">{message}</p>{/each}</article>
  {/each}<p class="panel-note">Index volume is ignored. Nifty and Bank Nifty overlap, so their agreement is not statistically independent proof of a Sensex expansion.</p></section></div>

  <section class="panel option-panel"><div class="section-head"><div><h2>Sensex options / manual verification</h2><p>{optionSummary?.status ?? 'unavailable'} / received {stamp(optionSummary?.receivedAt)}</p></div><span class="badge waiting">GAMMA / SHORT COVERING UNVERIFIED</span></div>
    <p class="panel-note">Expiry {stamp(optionSummary?.expiry)}. Lot/tick sizes are joined by exact symbol, never inferred from a weekday. Reference prices are not executable orders. {source === 'SIMULATED' ? 'Simulation has no fabricated option chain.' : 'Missing exchange quote timestamps disable execution-ready status.'}</p>
    <div class="option-columns">{#each [{ title: 'CALL references / bullish', rows: optionSummary?.calls ?? [] }, { title: 'PUT references / bearish', rows: optionSummary?.puts ?? [] }] as group}<div><h3>{group.title}</h3><div class="table-scroll"><table><thead><tr><th>Strike</th><th>Type</th><th>Bid / ask</th><th>Lot / tick</th><th>Delta</th></tr></thead><tbody>{#each group.rows as contract}<tr><td>{price(contract.strike)}</td><td>{contract.moneyness}</td><td>{price(contract.bid)} / {price(contract.ask)}</td><td>{contract.lotSize} / {price(contract.tickSize)}</td><td>{price(contract.delta)}{contract.deltaBand ? ' / 0.50-0.65 band' : ''}</td></tr>{:else}<tr><td colspan="5">No verified, non-expired contracts matched. Contract sizing unavailable.</td></tr>{/each}</tbody></table></div>{#each group.rows.slice(0, 1) as contract}<p class="panel-note">{contract.symbol} / premium at ask per lot {price(contract.premiumAtAskPerLot)} INR / metadata updated {contract.lastUpdate}. This is premium exposure, not a spot-stop loss estimate.</p>{/each}</div>{/each}</div>
    <div class="oi-grid"><div><h3>Reported Call OI concentrations</h3>{#each optionSummary?.oi.calls ?? [] as wall}<p>{price(wall.strike)} / OI {wall.oi} / reported baseline change {wall.baselineOiChange ?? 'unknown'} / expiry {wall.expiryVerified ? 'matched' : 'unverified'}</p>{:else}<p>Unavailable</p>{/each}</div><div><h3>Reported Put OI concentrations</h3>{#each optionSummary?.oi.puts ?? [] as wall}<p>{price(wall.strike)} / OI {wall.oi} / reported baseline change {wall.baselineOiChange ?? 'unknown'} / expiry {wall.expiryVerified ? 'matched' : 'unverified'}</p>{:else}<p>Unavailable</p>{/each}</div></div>
    <p class="panel-note">{optionSummary?.oi.explanation ?? 'OI alone cannot identify writer covering or dealer gamma. Missing chain data does not become positive confluence.'}</p>
    {#if optionSummary?.spread}<div class="spread"><h3>{optionSummary.spread.type} / indicative snapshot</h3><p>Buy {optionSummary.spread.buySymbol}; sell {optionSummary.spread.sellSymbol}. Width {optionSummary.spread.width} points / lot {optionSummary.spread.lotSize}.</p><p>Ask-minus-bid debit {price(optionSummary.spread.indicativeDebit)} points. Indicative max loss {price(optionSummary.spread.indicativeMaxLossPerLot)} INR and max profit {price(optionSummary.spread.indicativeMaxProfitPerLot)} INR per matched lot.</p><p>{optionSummary.spread.note}</p></div>{:else}<p class="panel-note">Defined-risk spread illustration is unavailable until a directional plan and same-expiry, same-lot 300-500-point legs have valid quotes.</p>{/if}
  </section>

  <section class="panel management"><div class="section-head"><h2>Invalidation and exits</h2><span>No position or fill is assumed</span></div><div class="management-grid"><div><h3>Hard divergence</h3><p>For a long, either NSE confirmation index returning to or below its frozen broken level blocks the entry and raises an exit warning. Reverse for shorts. Live observations latch the warning; recovery cannot revive that cohort.</p>{#if quoteBlocker}<p class="warning" role="status">{quoteBlocker}</p>{/if}</div><div><h3>Spot stop and targets</h3><p>Respect {price(plan?.stop)} as the plan's Sensex spot invalidation level. A target touch ends that fresh opportunity. Option premium exits require actual contract prices; spot points are not premium points.</p>{#each setup?.exitReasons ?? [] as exit}<p class="warning">{exit}</p>{/each}</div><div><h3>Structural trailing</h3>{#each setup?.trailObservations.slice(-3) ?? [] as trail}<p>{trail.timeframe}: {price(trail.price)} / confirmed {stamp(trail.confirmedAt)}</p>{:else}<p>No subsequent confirmed 3M/5M swing supports a new trail yet.</p>{/each}<p>Advisory only. Do not widen the original risk or assume that a proposed stop modification filled.</p></div></div></section>
  <details class="data-details"><summary>Rules, data coverage and hypothesis limitations</summary><p>Analysis {stamp(snapshot?.asOf)}. Regular session 09:15-15:30 IST; exchange holiday calendar unverified. Windows: {windows.map(window => `${window.start}-${window.end}`).join(' / ')}. Strength, timing and RR values are research defaults, not proven edge.</p>{#each symbols as symbol}<p>{symbol}: {snapshot?.data?.instruments[symbol]?.status ?? snapshot?.markets[symbol]?.dataQuality.status ?? 'unavailable'} / {snapshot?.data?.instruments[symbol]?.oneMinute?.count ?? snapshot?.markets[symbol]?.frames.find(frame => frame.timeframe === '1M')?.confirmedBars.length ?? 0} one-minute candles. {snapshot?.data?.instruments[symbol]?.errors.map(item => item.message).join(' ') ?? ''}</p>{/each}<ul>{#each snapshot?.limitations ?? [] as limitation}<li>{limitation}</li>{/each}{#each optionSummary?.limitations ?? [] as limitation}<li>{limitation}</li>{/each}</ul><p>Source documents: <a href="https://fyers.in/api-docs/v3/api/market-information/symbol-master/symbol-master-file/" target="_blank" rel="noreferrer">FYERS contract master</a>; <a href="https://fyers.in/api-docs/v3/api/market-data/option-chain/" target="_blank" rel="noreferrer">FYERS option-chain fields</a>.</p></details>
</div>

{#if showGuide}<dialog bind:this={guide} onclose={() => showGuide = false} aria-labelledby="tandem-guide-title"><div class="guide-head"><h2 id="tandem-guide-title">Tandem Theory: alignment before acceleration</h2><button class="secondary" onclick={() => showGuide = false}>Close guide</button></div><div class="guide-body"><p><strong>Research hypothesis, not an established return forecast.</strong> Overlapping heavyweights may make broad-market and banking alignment useful context for Sensex, but correlated signals are not independent confirmation. The supplied weight figures and future lot-size change were not independently established here and are not coded as trading facts.</p><h3>Long sequence</h3><ol><li>Map PDH/PDL, the completed 09:15-09:30 opening range and causally confirmed swings. Keep Sensex's 15M/30M context visible.</li><li>Both Nifty and Bank Nifty must close strong 5M candles above the same category of their own levels, within the chosen sync tolerance. Equal index point changes are irrelevant.</li><li>HDFC Bank and ICICI Bank must pass their own directional/body-strength checks. Actual stock volume must rise when available; enabling the strict volume checkbox blocks missing volume.</li><li>Only after both NSE closes, wait for a later completed Sensex 1M/3M breakout or retest confirmation. Do not enter on Sensex alone.</li><li>Use the frozen Sensex spot entry, structural stop, nearest untouched target and initial RR. Do not chase a plan after its freshness deadline.</li></ol><h3>Short sequence</h3><p>Mirror the rules: both NSE indices confirm below their own lows, both banks participate lower, then Sensex gives a later downside trigger. Calls are not the short-side option; put references or a bear put spread are the directional alternatives.</p><h3>Options are a separate decision</h3><p>ATM and one or two strikes ITM are manual-verification references. Delta is shown only if provided with a valid sign. Use actual expiry, lot and tick metadata; verify bid/ask and use an appropriate limit rather than chase widened spreads. No option order is placed by this app.</p><p>OI concentrations can identify levels to watch, but OI decline cannot establish writer short covering or dealer gamma. No fixed Thursday expiry, 20/25 lot transition, 3.25x leverage or guaranteed "explosive move" is assumed. The index price ratio is merely a point-scale comparison.</p><h3>Exit discipline</h3><p>Divergence is the hard warning: either NSE index losing its frozen level cancels the cohort, even if it later recovers. Respect Sensex spot stop/target observations, review later confirmed 3M/5M swing trails, and flatten by the plan cutoff or earlier broker rules. A spot stop cannot specify the option premium loss.</p><p>A same-expiry bull call or bear put debit spread may bound expiry payoff risk. The app only calculates a reference spread when exact 300-500-point legs, lot sizes and bid/ask quotes match; snapshot debit and payoff figures exclude fees, slippage and legging risk.</p><h3>What this does not prove</h3><p>The proposed 09:30-10:30 and 13:30-15:00 windows, body filters and RR floor must be replayed and tested on unseen sessions with costs. Missing or stale data means WAIT. Simulation is deterministic engine replay, not historical profitability or live-market evidence.</p></div></dialog>{/if}

<style>
  .tandem{min-width:0}.tandem-heading{display:flex;justify-content:space-between;align-items:start;gap:20px;padding:24px 0}.tandem-heading h1{font-size:48px}.tandem-heading p:last-child{color:var(--muted);font-size:13px}.tandem-heading-actions{display:grid;justify-items:end;gap:10px;font:11px ui-monospace,monospace}.tandem-controls,.simulation,.window-settings{display:flex;align-items:center;flex-wrap:wrap;gap:12px;padding:12px 0}.tandem-controls label,.window-settings label{font-size:11px;display:grid;gap:4px;margin:0}.tandem-controls .check{display:flex;align-items:center;max-width:170px}.check input{width:auto}.source-toggle{display:flex}.source-toggle button{font:700 11px ui-monospace,monospace;background:var(--surface);color:var(--text);border:1px solid var(--input-border);padding:10px}.source-toggle button:first-child{border-radius:6px 0 0 6px}.source-toggle button:last-child{border-radius:0 6px 6px 0}.source-toggle .chosen{background:var(--active-bg);border-color:var(--active-border)}select{font:12px system-ui,sans-serif;padding:7px;border:1px solid var(--input-border);border-radius:5px;background:var(--surface);color:var(--text);max-width:100%}.simulation{padding:12px;background:var(--warning-bg);color:var(--warning-text);border-radius:8px;font-size:12px;margin-bottom:12px}.simulation label{margin:0;display:flex;gap:7px;align-items:center;font-size:12px}.window-settings{background:var(--surface-subtle);padding:14px;border-radius:8px;margin-bottom:12px}.window-settings p{font-size:12px}.decision{display:grid;grid-template-columns:1fr 1fr;gap:25px;padding:20px;border:1px solid var(--line);border-radius:10px;background:var(--surface-subtle);margin:12px 0 18px}.decision.buy{border-color:var(--active-border);background:var(--active-bg)}.decision.sell{border-color:var(--danger);background:var(--danger-bg)}.decision>div>strong{font:normal 52px/1 Georgia,serif;display:inline-block;margin:8px 12px 8px 0}.decision p{font-size:12px}.stage{font:10px ui-monospace,monospace;color:var(--muted)}.decision-plan>span{font:10px ui-monospace,monospace;color:var(--muted)}.decision-plan dl{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin:12px 0}.decision-plan dt{font-size:10px;color:var(--muted)}.decision-plan dd{font:16px ui-monospace,monospace;margin:5px 0;overflow-wrap:anywhere}.index-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;margin-bottom:18px}.index-head{display:flex;justify-content:space-between;gap:10px;padding:14px}.index-head h2,.section-head h2{font-size:15px}.index-head p,.index-info{font-size:11px;color:var(--muted)}.index-head>strong{font:20px Georgia,serif}.index-info{padding:10px 14px}.index-info>span{margin-right:12px}.index-info p{margin-top:5px}.tandem-grid{display:grid;grid-template-columns:minmax(0,1.8fr) minmax(260px,1fr);gap:18px;margin-bottom:18px}.section-head{display:flex;justify-content:space-between;gap:14px;align-items:center;padding:15px;border-bottom:1px solid var(--line)}.section-head span,.section-head p{font-size:11px;color:var(--muted)}.panel-note{font-size:11px;color:var(--muted);padding:10px 15px}.target-grid{display:flex;flex-wrap:wrap;gap:16px;padding:10px 15px}.target-grid>div{display:grid;gap:4px;font-size:11px}.target-grid span{color:var(--muted)}.bank-panel article{padding:15px;border-bottom:1px solid var(--line)}.bank-panel article>div{display:flex;justify-content:space-between;gap:8px}.bank-panel h3{font-size:13px}.bank-panel p{font-size:11px;margin-top:6px}.warning{color:var(--warning-text)}.option-panel{margin-bottom:18px}.option-columns,.oi-grid{display:grid;grid-template-columns:1fr 1fr;gap:20px;padding:15px}.option-columns h3,.oi-grid h3,.management h3{font-size:13px;margin:0 0 8px}.table-scroll{overflow:auto}table{width:100%;border-collapse:collapse;text-align:left;font-size:10px}th,td{padding:8px 5px;border-bottom:1px solid var(--line);white-space:nowrap}th{color:var(--muted)}.oi-grid p,.spread p{font-size:11px;margin-top:6px}.spread{padding:15px;border-top:1px solid var(--line)}.spread h3{font-size:14px}.management-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:20px;padding:15px}.management-grid p{font-size:12px}.data-details{font-size:12px;margin-top:18px;color:var(--muted)}.data-details summary{cursor:pointer;color:var(--green)}.data-details p{margin-top:10px}.data-details li{margin-bottom:7px}.error{color:var(--danger);font-size:13px;margin-bottom:12px}.connection-note{padding:12px;background:var(--warning-bg);color:var(--warning-text);border-radius:6px;font-size:12px;margin-bottom:15px}dialog{width:min(850px,calc(100% - 24px));max-height:90dvh;padding:0;border:1px solid var(--line);border-radius:10px;background:var(--surface);color:var(--text)}dialog::backdrop{background:#000a}.guide-head{padding:18px;display:flex;justify-content:space-between;gap:12px;align-items:center;border-bottom:1px solid var(--line)}.guide-head h2{font:25px Georgia,serif}.guide-body{padding:18px;font-size:13px;line-height:1.65}.guide-body h3{margin:18px 0 7px;font-size:15px}.guide-body p{margin-bottom:10px}.guide-body li{margin-bottom:8px}
  @media(max-width:1100px){.decision{grid-template-columns:1fr}.tandem-grid{grid-template-columns:1fr}.decision-plan dl{grid-template-columns:repeat(4,minmax(0,1fr))}.index-grid{gap:8px}.index-head{flex-direction:column}}
  @media(max-width:700px){.tandem-heading{display:block}.tandem-heading h1{font-size:40px}.tandem-heading-actions{justify-items:start;margin-top:12px}.index-grid,.option-columns,.oi-grid,.management-grid{grid-template-columns:1fr}.index-head{flex-direction:row}.decision{padding:14px}.decision-plan dl{grid-template-columns:repeat(2,minmax(0,1fr))}.section-head{flex-wrap:wrap}.guide-head{align-items:flex-start}.simulation label{display:grid}.tandem-controls .check{max-width:none}}
</style>
