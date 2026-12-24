<script lang="ts">
  import { onMount } from 'svelte';
  import { createChart, CandlestickSeries, ColorType, LineStyle, TickMarkType, type IChartApi, type ISeriesApi, type IPriceLine, type Time, type UTCTimestamp } from 'lightweight-charts';
  type Bar = { time: number; open: number; high: number; low: number; close: number };
  let { candles, forming, levels, chartKey, compact = false }: {
    candles: Bar[]; forming?: Bar; levels: { price: number; label: string; kind?: string }[]; chartKey: string; compact?: boolean;
  } = $props();
  let host: HTMLDivElement;
  let chart = $state.raw<IChartApi>();
  let series = $state.raw<ISeriesApi<'Candlestick'>>();
  let version = $state(0);
  let error = $state('');
  let fittedKey = '';
  let lines: IPriceLine[] = [];
  const timeFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
  const dateFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' });
  onMount(() => {
    try {
      const instance = createChart(host, {
        autoSize: true, height: compact ? 140 : 310,
        layout: { background: { type: ColorType.Solid, color: 'transparent' }, attributionLogo: true, fontSize: 11, fontFamily: 'ui-monospace,monospace' },
        timeScale: { timeVisible: true, borderVisible: false, tickMarkFormatter: (time: Time, type: TickMarkType) => typeof time === 'number' ? (type === TickMarkType.Time || type === TickMarkType.TimeWithSeconds ? timeFormat : dateFormat).format(time * 1000) : null },
        rightPriceScale: { borderVisible: false },
        localization: { timeFormatter: (time: Time) => typeof time === 'number' ? `${dateFormat.format(time * 1000)} ${timeFormat.format(time * 1000)} IST` : String(time) },
      });
      chart = instance;
      series = instance.addSeries(CandlestickSeries, { upColor: '#31a579', downColor: '#d76b61', wickUpColor: '#31a579', wickDownColor: '#d76b61', borderVisible: false, priceLineVisible: false });
      const observer = new MutationObserver(() => version++);
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
      return () => { observer.disconnect(); instance.remove(); chart = undefined; series = undefined; };
    } catch { error = 'Chart unavailable. Exact spot plan remains readable below.'; }
  });
  $effect(() => {
    void version;
    if (!chart) return;
    const css = getComputedStyle(document.documentElement);
    chart.applyOptions({ layout: { textColor: css.getPropertyValue('--muted').trim() }, grid: { vertLines: { color: css.getPropertyValue('--line-soft').trim() }, horzLines: { color: css.getPropertyValue('--line-soft').trim() } } });
  });
  $effect(() => {
    if (!chart || !series) return;
    const bars = candles.map(bar => ({ ...bar, time: Math.floor(bar.time / 1000) as UTCTimestamp }));
    series.setData(forming && forming.time > (candles.at(-1)?.time ?? -Infinity) ? [...bars, { ...forming, time: Math.floor(forming.time / 1000) as UTCTimestamp, color: '#d38b4080', wickColor: '#d38b40' }] : bars);
    if (candles.length && fittedKey !== chartKey) { chart.timeScale().fitContent(); fittedKey = chartKey; }
  });
  $effect(() => {
    if (!series) return;
    for (const line of lines) series.removePriceLine(line);
    lines = levels.filter(level => Number.isFinite(level.price)).map(level => series!.createPriceLine({ price: level.price, title: level.label, color: level.kind === 'stop' ? '#d76b61' : level.kind === 'entry' ? '#31a579' : '#9d79cf', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true }));
  });
</script>

<div class="chart" class:compact data-testid="tandem-chart"><div bind:this={host}></div>{#if error}<p role="alert">{error}</p>{:else if !candles.length}<p>No completed candles available.</p>{/if}</div>
<style>.chart{height:310px;position:relative;min-width:0;overflow:hidden}.chart>div{height:310px;width:100%}.chart.compact,.chart.compact>div{height:140px}.chart p{position:absolute;inset:44% 20px auto;text-align:center;font-size:12px;color:var(--muted);pointer-events:none}</style>
