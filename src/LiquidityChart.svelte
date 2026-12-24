<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { createChart, CandlestickSeries, createSeriesMarkers, ColorType, LineStyle, TickMarkType, type IChartApi, type ISeriesApi, type IPriceLine, type UTCTimestamp, type Time, type ISeriesMarkersPluginApi } from 'lightweight-charts';
  import { liquidityMarkers, type Candle, type Level, type Setup } from './liquidity-view';
  let { candles, levels, setup, selectedFrame, showPools, showZones, showSweeps, showTrade, chartKey, pendingCandle }: {
    candles: Candle[]; levels: Level[]; setup?: Setup; selectedFrame: string;
    showPools: boolean; showZones: boolean; showSweeps: boolean; showTrade: boolean;
    chartKey: string;
    pendingCandle?: Candle;
  } = $props();
  let host: HTMLDivElement;
  let chart = $state.raw<IChartApi>();
  let series = $state.raw<ISeriesApi<'Candlestick'>>();
  let zones = $state<{ id: string; top: number; height: number; side: string; label: string }[]>([]);
  let version = $state(0);
  let lines: IPriceLine[] = [];
  let error = $state('');
  let markers: ISeriesMarkersPluginApi<Time> | undefined;
  let fittedKey = '';
  const ist = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  const tickTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
  const tickDate = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' });

  function positionZones() {
    if (!series || !showZones) { zones = []; return; }
    zones = levels.filter(level => ['EQH', 'EQL'].includes(level.kind) && level.state === 'RESTING' && level.objectiveConsumedAt == null
      && (!selectedFrame || level.timeframe === selectedFrame)).flatMap(level => {
      const high = series!.priceToCoordinate(level.zoneHigh), low = series!.priceToCoordinate(level.zoneLow);
      return high === null || low === null ? [] : [{ id: level.id, top: Math.min(high, low), height: Math.max(3, Math.abs(low - high)), side: level.side, label: `${level.timeframe} ${level.kind}` }];
    });
  }
  onMount(() => {
    try {
      const instance = createChart(host, {
        autoSize: true, height: 330,
        layout: { background: { type: ColorType.Solid, color: 'transparent' }, attributionLogo: true, fontFamily: 'ui-monospace, monospace', fontSize: 10 },
        timeScale: { timeVisible: true, secondsVisible: false, borderVisible: false, tickMarkFormatter: (time: Time, type: TickMarkType) => typeof time === 'number' ? (type === TickMarkType.Time || type === TickMarkType.TimeWithSeconds ? tickTime : tickDate).format(time * 1000) : null },
        rightPriceScale: { borderVisible: false },
        localization: { timeFormatter: (time: Time) => typeof time === 'number' ? `${ist.format(time * 1000)} IST` : String(time) },
      });
      const bars = instance.addSeries(CandlestickSeries, { upColor: '#31a579', downColor: '#d76b61', borderVisible: false, wickUpColor: '#31a579', wickDownColor: '#d76b61', priceLineVisible: false });
      chart = instance; series = bars;
      markers = createSeriesMarkers(bars, []);
      const observer = new MutationObserver(() => { version++; });
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
      const resize = new ResizeObserver(() => { positionZones(); });
      resize.observe(host);
      instance.timeScale().subscribeVisibleLogicalRangeChange(positionZones);
      instance.subscribeCrosshairMove(positionZones);
      host.addEventListener('wheel', positionZones, { passive: true });
      return () => { observer.disconnect(); resize.disconnect(); host.removeEventListener('wheel', positionZones); markers?.detach(); instance.remove(); chart = undefined; series = undefined; };
    } catch { error = 'Chart unavailable in this browser. Exact levels remain available in the matrix and plan.'; }
  });
  $effect(() => {
    void version;
    if (!chart) return;
    const css = getComputedStyle(document.documentElement);
    chart.applyOptions({ layout: { textColor: css.getPropertyValue('--muted').trim() }, grid: { vertLines: { color: css.getPropertyValue('--line-soft').trim() }, horzLines: { color: css.getPropertyValue('--line-soft').trim() } } });
  });
  $effect(() => {
    if (!series || !chart) return;
    const bars = candles.map(bar => ({ ...bar, time: Math.floor(bar.time / 1000) as UTCTimestamp }));
    series.setData(pendingCandle && pendingCandle.time > (candles.at(-1)?.time ?? -Infinity)
      ? [...bars, { ...pendingCandle, time: Math.floor(pendingCandle.time / 1000) as UTCTimestamp, color: '#d38b4080', borderColor: '#d38b40', wickColor: '#d38b40' }] : bars);
    if (candles.length && fittedKey !== chartKey) { chart.timeScale().fitContent(); fittedKey = chartKey; }
    if (!candles.length) fittedKey = '';
    untrack(positionZones);
  });
  $effect(() => {
    if (!series) return;
    for (const line of lines) series.removePriceLine(line);
    lines = [];
    const add = (price: number | null | undefined, title: string, color: string, thick = false) => {
      if (typeof price !== 'number' || !Number.isFinite(price)) return;
      lines.push(series!.createPriceLine({ price, color, lineWidth: thick ? 2 : 1, lineStyle: thick ? LineStyle.Solid : LineStyle.Dashed, axisLabelVisible: true, title }));
    };
    if (showPools) for (const level of levels.filter(level => level.state === 'RESTING' && level.objectiveConsumedAt == null && (!selectedFrame || level.timeframe === selectedFrame))) {
      add(level.price, `${level.timeframe} ${level.side}`, level.side === 'BSL' ? '#d38b40' : '#5489c9');
    }
    if (showTrade && setup) {
      add(setup.entryReference, 'ENTRY', '#31a579', true); add(setup.stop, 'SL', '#d76b61', true);
      for (const target of setup.targets) add(target.price, target.role, '#9d79cf', true);
    }
    positionZones();
  });
  $effect(() => {
    if (!series || !markers) return;
    markers.setMarkers(showSweeps ? liquidityMarkers(candles, levels, selectedFrame).map(marker => ({
      time: Math.floor(marker.time / 1000) as UTCTimestamp, position: marker.side === 'BSL' ? 'aboveBar' as const : 'belowBar' as const,
      shape: marker.side === 'BSL' ? 'arrowDown' as const : 'arrowUp' as const, color: marker.phase === 'TRAP' ? '#9d79cf' : '#d38b40', text: marker.label,
    })) : []);
  });
</script>

<div class="chart-area" data-testid="liquidity-chart">
  <div class="chart-host" bind:this={host}></div>
  <div class="zone-layer" aria-hidden="true">{#each zones as zone (zone.id)}<div class="zone" class:bsl={zone.side === 'BSL'} style:top={`${zone.top}px`} style:height={`${zone.height}px`}><span>{zone.label}</span></div>{/each}</div>
  {#if error}<p class="empty" role="alert">{error}</p>{:else if !candles.length}<p class="empty">No completed 15-minute candles available.</p>{/if}
</div>
<style>
  .chart-area{position:relative;min-width:0;height:330px;overflow:hidden}.chart-host{height:330px;width:100%}.zone-layer{position:absolute;inset:0 72px 28px 0;pointer-events:none;overflow:hidden}.zone{position:absolute;left:0;right:0;background:rgb(84 137 201 / .16);border-block:1px solid rgb(84 137 201 / .4)}.zone.bsl{background:rgb(211 139 64 / .16);border-color:rgb(211 139 64 / .4)}.zone span{position:absolute;right:8px;top:2px;font:9px ui-monospace,monospace;color:var(--text)}.empty{position:absolute;inset:42% 16px auto;text-align:center;color:var(--muted);font-size:12px;pointer-events:none}
</style>
