<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { createChart, CandlestickSeries, createSeriesMarkers, ColorType, LineStyle, TickMarkType, type AutoscaleInfo, type IChartApi, type ISeriesApi, type IPriceLine, type ISeriesMarkersPluginApi, type Time, type UTCTimestamp } from 'lightweight-charts';
  import { crtChartModel, crtFollowViewport, formatChartTime } from './crt-chart';
  import { list, record, type Fields } from './crt-view';

  let { frame, signals, exits, chartKey, timeframe, evidenceOnly, expanded = false, selectedRangeId, onRangeChange, now }: {
    frame: Fields | undefined; signals: Fields[]; exits: Fields[]; chartKey: string; timeframe: string; evidenceOnly: boolean; expanded?: boolean;
    selectedRangeId?: string; onRangeChange?: (id: string) => void; now?: number;
  } = $props();
  const id = $props.id();
  const number = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 });
  let host: HTMLDivElement;
  let chart = $state.raw<IChartApi>();
  let series = $state.raw<ISeriesApi<'Candlestick'>>();
  let markers: ISeriesMarkersPluginApi<Time> | undefined;
  let lines: IPriceLine[] = [];
  let selectionKey = $state('');
  let selectedId = $state('');
  let clock = $state(Date.now());
  let themeVersion = $state(0);
  let error = $state('');
  let fittedKey: string | undefined;
  let focusedKey: string | undefined;
  let previousBarCount = 0;
  let fitLevels = $state(true);
  let shade = $state<{ x: number; y: number; width: number; height: number } | null>(null);
  let scheduleProjection = () => {};
  let rangeChoice = $derived(selectedRangeId ?? (selectionKey === chartKey ? selectedId : ''));
  let model = $derived(crtChartModel(frame, signals, exits, rangeChoice, timeframe, evidenceOnly, now ?? Math.max(clock, Date.now())));
  let candleData = $derived(crtChartModel(frame, [], [], '', timeframe, true));
  let opposing = $derived(model.ranges.some(range => range.direction === 'bullish') && model.ranges.some(range => range.direction === 'bearish'));
  let palette = $state({ bullish: '#1f644d', bearish: '#923324', neutral: '#57665e', developing: '#a36815' });

  $effect(() => {
    const key = chartKey;
    untrack(() => { selectedId = ''; selectionKey = key; });
  });

  $effect(() => {
    if (now !== undefined || !model.signal) return;
    const deadlines = [model.signal.expiresAt, model.signal.freshUntil].filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
    if (!deadlines.length) return;
    const timer = window.setTimeout(() => { clock = Date.now(); }, Math.min(2_147_483_647, Math.max(1, Math.min(...deadlines) - Date.now() + 1)));
    return () => window.clearTimeout(timer);
  });

  onMount(() => {
    let instance: IChartApi | undefined;
    let observer: MutationObserver | undefined;
    try {
      instance = createChart(host, {
        autoSize: true, height: expanded ? 450 : 220,
        layout: { background: { type: ColorType.Solid, color: 'transparent' }, attributionLogo: true, fontFamily: 'ui-monospace,monospace', fontSize: 10 },
        rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.18, bottom: 0.16 } },
        timeScale: { borderVisible: false, timeVisible: !['MN', 'W', 'D'].includes(timeframe), secondsVisible: false, tickMarkFormatter: (time: Time, type: TickMarkType) => typeof time === 'number' ? formatChartTime(time * 1000, ['MN', 'W', 'D'].includes(timeframe) || type === TickMarkType.Time || type === TickMarkType.TimeWithSeconds ? timeframe : 'D') : null },
        localization: { timeFormatter: (time: Time) => typeof time === 'number' ? formatChartTime(time * 1000, timeframe, true) : '' },
      });
      const candles = instance.addSeries(CandlestickSeries, { borderVisible: false, priceLineVisible: false, lastValueVisible: false });
      markers = createSeriesMarkers(candles, [], { autoScale: true });
      series = candles;
      chart = instance;
      let animation: number | undefined;
      function projectRange() {
        animation = undefined;
        const selected = untrack(() => model.selected);
        const bars = untrack(() => model.bars);
        if (!selected || !series || !bars.length) { shade = null; return; }
        const start = Number(selected.referenceTime ?? selected.refTime), last = bars.at(-1)!;
        const left = instance!.timeScale().timeToCoordinate(Math.floor(start / 1000) as UTCTimestamp);
        const right = instance!.timeScale().timeToCoordinate(Math.floor(last.time / 1000) as UTCTimestamp);
        const high = series.priceToCoordinate(Number(selected.referenceHigh));
        const low = series.priceToCoordinate(Number(selected.referenceLow));
        if (left == null || right == null || high == null || low == null) { shade = null; return; }
        const x = Math.max(0, left), y = Math.max(0, Math.min(high, low));
        const width = Math.min(instance!.timeScale().width(), right + 6) - x;
        const height = Math.min(host.clientHeight - instance!.timeScale().height(), Math.max(high, low)) - y;
        shade = width > 0 && height > 0 ? { x, y, width, height } : null;
      }
      scheduleProjection = () => { if (animation === undefined) animation = requestAnimationFrame(projectRange); };
      instance.timeScale().subscribeVisibleTimeRangeChange(scheduleProjection);
      const resize = new ResizeObserver(scheduleProjection); resize.observe(host);
      host.addEventListener('pointermove', scheduleProjection);
      host.addEventListener('wheel', scheduleProjection, { passive: true });
      observer = new MutationObserver(() => { themeVersion++; });
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style', 'class'] });
      return () => {
        observer?.disconnect(); resize.disconnect();
        instance?.timeScale().unsubscribeVisibleTimeRangeChange(scheduleProjection);
        host.removeEventListener('pointermove', scheduleProjection); host.removeEventListener('wheel', scheduleProjection);
        if (animation !== undefined) cancelAnimationFrame(animation);
        scheduleProjection = () => {};
        markers?.detach(); instance?.remove(); markers = undefined; chart = undefined; series = undefined;
      };
    } catch { error = 'Chart unavailable. Exact levels remain readable below.'; }
    return () => {
      observer?.disconnect();
      markers?.detach();
      instance?.remove(); // autoSize owns and disconnects its ResizeObserver.
      markers = undefined;
      chart = undefined;
      series = undefined;
    };
  });

  $effect(() => {
    void themeVersion;
    if (!chart || !series) return;
    const css = getComputedStyle(document.documentElement);
    const color = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
    const next = { bullish: color('--green', '#1f644d'), bearish: color('--danger', '#923324'), neutral: color('--muted', '#57665e'), developing: color('--warning-text', '#a36815') };
    palette = next;
    chart.applyOptions({ layout: { textColor: color('--text', '#182820') }, grid: { vertLines: { color: color('--line-soft', '#edf0eb') }, horzLines: { color: color('--line-soft', '#edf0eb') } } });
    series.applyOptions({ upColor: next.bullish, downColor: next.bearish, wickUpColor: next.bullish, wickDownColor: next.bearish });
  });

  $effect(() => {
    if (!chart) return;
    chart.applyOptions({ height: expanded ? 450 : 220, timeScale: { timeVisible: !['MN', 'W', 'D'].includes(timeframe) } });
  });

  $effect(() => {
    if (!chart || !series) return;
    const visible = fittedKey === chartKey ? chart.timeScale().getVisibleRange() : null;
    const following = fittedKey === chartKey ? crtFollowViewport(chart.timeScale().getVisibleLogicalRange(), previousBarCount, candleData.bars.length) : null;
    try {
      series.setData(candleData.bars.map(bar => ({ time: Math.floor(bar.time / 1000) as UTCTimestamp, open: bar.open, high: bar.high, low: bar.low, close: bar.close,
        ...(candleData.pendingCandles.some(pending => pending.time === bar.time) ? { color: palette.developing, wickColor: palette.developing, borderColor: palette.developing } : {}) })));
      if (following) chart.timeScale().setVisibleLogicalRange(following);
      else if (visible && candleData.bars.length) chart.timeScale().setVisibleRange(visible);
      else if (candleData.bars.length && fittedKey !== chartKey) { chart.timeScale().fitContent(); fittedKey = chartKey; }
      previousBarCount = candleData.bars.length;
       error = '';
       scheduleProjection();
    } catch { error = 'Chart could not display this snapshot. Exact levels remain readable below.'; }
  });

  $effect(() => {
    if (!series || !markers) return;
    try {
      for (const line of lines) series.removePriceLine(line);
      lines = model.levels.map(level => series!.createPriceLine({ price: level.price, title: level.label, color: palette[level.tone], lineWidth: level.kind === 'reference' ? 1 : 2,
        lineStyle: level.kind === 'reference' || level.kind === 'entry' ? LineStyle.Solid : LineStyle.Dashed, axisLabelVisible: true }));
      markers.setMarkers(model.markers.map(marker => ({ time: Math.floor(marker.time / 1000) as UTCTimestamp, position: marker.position, price: marker.price, shape: marker.shape, text: marker.label, color: palette[marker.tone] })));
      const values = model.levels.map(level => level.price);
      series.applyOptions({ autoscaleInfoProvider: (original: () => AutoscaleInfo | null) => {
        const info = original();
        if (!info?.priceRange || !fitLevels || !values.length) return info;
        return { ...info, priceRange: { minValue: Math.min(info.priceRange.minValue, ...values), maxValue: Math.max(info.priceRange.maxValue, ...values) } };
      } });
      const nextFocus = `${chartKey}:${model.selected?.id ?? ''}`;
      if (chart && focusedKey !== nextFocus && model.selected) {
        const index = model.bars.findIndex(bar => bar.time === Number(model.selected!.referenceTime ?? model.selected!.refTime));
        if (index >= 0) chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, index - 2), to: model.bars.length + 2 });
      }
      focusedKey = nextFocus;
      scheduleProjection();
    } catch { error = 'Chart could not display this snapshot. Exact levels remain readable below.'; }
  });
</script>

<div class="crt-chart" class:expanded data-testid="crt-chart" data-chart-key={chartKey} data-selected-range={model.selected?.id ?? ''}>
  {#if model.ranges.length > 1 || rangeChoice}
    <label for={`${id}-range`}>Active range</label>
    <select id={`${id}-range`} value={rangeChoice} onchange={(event) => { selectedId = event.currentTarget.value; onRangeChange?.(selectedId); }} aria-label={`${timeframe} active CRT range`}>
      <option value="">{model.ranges.length > 1 ? 'Select one range to inspect' : 'Automatic single range'}</option>
      {#each model.ranges as range (String(range.id))}<option value={String(range.id)}>{range.direction === 'bullish' ? 'Bullish' : 'Bearish'} / {formatChartTime(Number(range.confirmedAt), timeframe, true)}</option>{/each}
    </select>
  {/if}
  <div class="chart-tools"><label><input type="checkbox" checked={fitLevels} onchange={event => { fitLevels = event.currentTarget.checked; chart?.priceScale('right').applyOptions({ autoScale: true }); scheduleProjection(); }} /> Fit all levels</label><button type="button" onclick={() => { chart?.priceScale('right').applyOptions({ autoScale: true }); chart?.timeScale().scrollToRealTime(); scheduleProjection(); }}>Latest</button><button type="button" onclick={() => { chart?.priceScale('right').applyOptions({ autoScale: true }); chart?.timeScale().fitContent(); scheduleProjection(); }}>Fit candles</button></div>
  <div class="chart-area" role="img" aria-label={`${timeframe} CRT candles in IST. ${error || (!model.candles.length ? 'No complete candles available. ' : '')} Exact levels and eligibility are listed below.`}>
    <div class="chart-host" bind:this={host}></div>
    {#if shade && model.selected}<svg class="range-shade" width="100%" height="100%" aria-hidden="true"><rect x={shade.x} y={shade.y} width={shade.width} height={shade.height} fill={model.selected.direction === 'bullish' ? palette.bullish : palette.bearish} fill-opacity="0.10" stroke={model.selected.direction === 'bullish' ? palette.bullish : palette.bearish} stroke-opacity="0.45" stroke-dasharray="4 3" /></svg>{/if}
    {#if error}<p class="empty" role="alert">{error}</p>{:else if !model.candles.length}<p class="empty">No complete {timeframe} candles available.{model.developing ? ' Amber candle is developing only.' : ''}</p>{/if}
  </div>
  <p class="chart-clock">{model.candles.length} closed {timeframe} candles / latest {formatChartTime(model.candles.at(-1)?.endTime ?? model.candles.at(-1)?.time ?? NaN, timeframe, true)}. {model.selected ? 'Shaded area: selected active reference range.' : ''}</p>
  <div class="legend" aria-label={`${timeframe} chart legend and levels`}>
    <p class="key"><span class="bull">Bullish / up</span><span class="bear">Bearish / down</span>{#if model.developing}<span class="amber">Amber: developing, not confirmed</span>{/if}</p>
     {#if model.ranges.length > 1 && !model.selected}<p>{opposing ? 'Both bullish and bearish CRTs are active.' : 'Multiple CRT ranges are active.'} Select one active range. Plans are not combined.</p>
    {:else if rangeChoice && !model.selected}<p>The selected range is no longer active. Select a current range.</p>
    {:else if model.selected}
      <p class:bull={model.selected.direction === 'bullish'} class:bear={model.selected.direction === 'bearish'}><strong>{model.selected.direction === 'bullish' ? 'Bullish' : 'Bearish'} CRT</strong> / confirmed {formatChartTime(Number(model.selected.confirmedAt), timeframe, true)}</p>
      {#if opposing}<p class="amber">Opposing CRTs remain active. Selecting a range does not resolve the conflict.</p>{/if}
      <dl>{#each model.levels as level}<div><dt>{level.label}</dt><dd>{number.format(level.price)}</dd></div>{/each}<div><dt>Sweep extreme</dt><dd>{typeof model.selected.sweepExtreme === 'number' && Number.isFinite(model.selected.sweepExtreme) ? number.format(model.selected.sweepExtreme) : 'Unavailable'}</dd></div></dl>
      {#if model.signal}<p><strong class:bull={model.signal.direction === 'bullish'} class:bear={model.signal.direction === 'bearish'}>{model.signal.direction === 'bullish' ? 'LONG' : 'SHORT'} analytical candidate</strong> / 15M confirmation {formatChartTime(Number(model.signal.triggerTime), timeframe, true)}</p>
      {:else}<p>{evidenceOnly ? 'Cached / unavailable evidence only. No current entry.' : 'No eligible confirmed entry for this range. Range context is not a trade.'}</p>{/if}
      {#if model.exit}<p>Exit model: {String(model.exit.status ?? 'Unavailable')}{list(model.exit.reasons).length ? ` / ${list(model.exit.reasons).join(', ')}` : ''}.</p>
        {#if record(model.exit.objectiveBasedExit).triggered === true}<p>Objective exit observed: {typeof record(model.exit.objectiveBasedExit).threshold === 'number' ? number.format(Number(record(model.exit.objectiveBasedExit).threshold)) : 'Unavailable'} / {formatChartTime(Number(record(model.exit.objectiveBasedExit).observedAt), timeframe, true)} (closed-bar evidence, not a fill).</p>{/if}
      {/if}
     {:else}<p>No active confirmed CRT range reported.</p>{/if}
     {#if model.livePartial}<p class="amber">Live partial observations only. Amber candles include observed ticks, not complete broker OHLC or a confirmed CRT. A closed slot can remain amber until FYERS verification arrives.</p>{/if}
    <p class="disclaimer">Dashed CRT objective = prior high for bulls / prior low for bears, not a guaranteed exit. Entry, stop and TP are analytical references, not orders or fills.</p>
  </div>
</div>

<style>
  .crt-chart{min-width:0;margin-top:10px}.chart-area{position:relative;height:220px;min-width:0;overflow:hidden}.chart-host{height:220px;width:100%;max-width:100%}.expanded .chart-area,.expanded .chart-host{height:450px}.empty{position:absolute;inset:35% 12px auto;text-align:center;color:var(--muted);font-size:12px;pointer-events:none;background:var(--surface)}label{font-size:11px;margin:0 0 4px}select{width:100%;min-width:0;font:inherit;font-size:11px;padding:7px;color:var(--text);background:var(--surface);border:1px solid var(--input-border);border-radius:5px;margin-bottom:7px}.legend{border-top:1px solid var(--line-soft);font-size:11px;color:var(--text);padding-top:8px;overflow-wrap:anywhere}.legend p{margin:5px 0}.key{display:flex;flex-wrap:wrap;gap:4px 10px}.bull{color:var(--green)}.bear{color:var(--danger)}.amber{color:var(--warning-text)}.key span::before{content:'';display:inline-block;width:7px;height:7px;background:currentColor;border-radius:2px;margin-right:4px}dl{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px 9px;margin:8px 0}dt{color:var(--muted);font-size:10px}dd{margin:0;font:600 11px ui-monospace,monospace;font-variant-numeric:tabular-nums}.disclaimer{color:var(--muted);font-size:10px;line-height:1.5}
  .range-shade{position:absolute;inset:0;pointer-events:none}.chart-tools{display:flex;justify-content:space-between;align-items:center;gap:7px;margin-bottom:6px}.chart-tools label{display:flex;align-items:center;gap:5px;font-size:10px;margin:0}.chart-tools input{width:auto;min-height:0}.chart-tools button{background:var(--surface);border:1px solid var(--input-border);border-radius:4px;padding:4px 7px;font-size:10px;color:var(--text)}.chart-clock{font-size:10px;color:var(--muted);margin:5px 0;overflow-wrap:anywhere}
</style>
