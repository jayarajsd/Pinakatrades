<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { createChart, CandlestickSeries, ColorType, LineStyle, TickMarkType } from 'lightweight-charts';
  import type { IChartApi, ISeriesApi, UTCTimestamp, Time } from 'lightweight-charts';
  import type { LiquidityEqualRow, LiquidityCandle } from '../shared/liquidityEngine';
  import type { Source } from './liquidity-view';

  let { row, instrument, source, asOf, now, stale, side = 'both' }: {
    row?: LiquidityEqualRow; instrument: string; source: Source; asOf: number | null;
    now: number; stale: boolean; side?: 'both' | 'eqh' | 'eql';
  } = $props();

  let host: HTMLDivElement;
  let chart = $state.raw<IChartApi>();
  let series = $state.raw<ISeriesApi<'Candlestick'>>();
  let zones = $state<{ id: string; top: number; height: number; side: string; label: string }[]>([]);
  let version = $state(0);
  let error = $state('');
  let fittedKey = '';

  const number = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const ist = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  const tickTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
  const tickDate = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' });

  const allZones = $derived([
    ...(side === 'both' || side === 'eqh' ? (row?.equalHighs ?? []).map(z => ({ ...z, kind: 'EQH' as const })) : []),
    ...(side === 'both' || side === 'eql' ? (row?.equalLows ?? []).map(z => ({ ...z, kind: 'EQL' as const })) : []),
  ]);

  function positionZones() {
    if (!series) { zones = []; return; }
    const s = series;
    zones = allZones.map((zone): { id: string; top: number; height: number; side: string; label: string } | null => {
      const high = s.priceToCoordinate(zone.zoneHigh);
      const low = s.priceToCoordinate(zone.zoneLow);
      if (high === null || low === null) return null;
      return { id: zone.id, top: Math.min(high, low), height: Math.max(3, Math.abs(low - high)), side: zone.kind, label: `${zone.kind} ${number.format(zone.price)}` };
    }).filter((z): z is { id: string; top: number; height: number; side: string; label: string } => z != null);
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
      const observer = new MutationObserver(() => { version++; });
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
      const resize = new ResizeObserver(() => { positionZones(); });
      resize.observe(host);
      instance.timeScale().subscribeVisibleLogicalRangeChange(positionZones);
      instance.subscribeCrosshairMove(positionZones);
      host.addEventListener('wheel', positionZones, { passive: true });
      return () => { observer.disconnect(); resize.disconnect(); host.removeEventListener('wheel', positionZones); instance.remove(); chart = undefined; series = undefined; };
    } catch { error = 'Chart unavailable in this browser.'; }
  });

  $effect(() => {
    void version;
    if (!chart) return;
    const css = getComputedStyle(document.documentElement);
    chart.applyOptions({ layout: { textColor: css.getPropertyValue('--muted').trim() }, grid: { vertLines: { color: css.getPropertyValue('--line-soft').trim() }, horzLines: { color: css.getPropertyValue('--line-soft').trim() } } });
  });

  const clock = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
  const stamp = (value: number | null) => value != null && Number.isFinite(value) && value >= 0 && value <= 8.64e15 ? `${clock.format(value)} IST` : 'Unavailable';

  $effect(() => {
    if (!series || !chart) return;
    const candles = row?.chartCandles ?? [];
    const cdata = candles.map(bar => ({ ...bar, time: Math.floor(bar.time / 1000) as UTCTimestamp }));
    series.setData(cdata);
    if (cdata.length && fittedKey !== `${instrument}:${row?.timeframe}`) { chart.timeScale().fitContent(); fittedKey = `${instrument}:${row?.timeframe}`; }
    if (!cdata.length) fittedKey = '';
    untrack(positionZones);
  });

  let priceLines: { id: string; pl: ReturnType<ISeriesApi<'Candlestick'>['createPriceLine']> }[] = [];
  $effect(() => {
    if (!series) return;
    const s = series;
    const activeLines = allZones.map((zone) => ({ id: zone.id, price: zone.price, color: zone.kind === 'EQH' ? '#d38b40' : '#5489c9', title: `${zone.kind} ${number.format(zone.price)}` }));
    for (const old of priceLines) { try { s.removePriceLine(old.pl); } catch {} }
    priceLines = [];
    for (const line of activeLines) {
      const pl = s.createPriceLine({ price: line.price, color: line.color, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: line.title });
      priceLines.push({ id: line.id, pl });
    }
    positionZones();
  });
</script>

<div class="equal-chart-area" data-testid="liquidity-equality-chart" data-timeframe={row?.timeframe ?? ''} data-evidence-only={row?.available === true ? 'false' : 'true'} data-zone-count={allZones.length}>
  <div class="equal-chart-head">
    <div>
      <p class="eyebrow">CLOSED-CANDLE EQUALITY ZONES / {instrument}</p>
      <h2>{row?.timeframe} Equal Highs / Equal Lows</h2>
    </div>
    <div class="equal-chart-meta">
      <strong>{row?.available === true ? 'Verified history' : 'Unverified / observed context'}</strong>
      <span>{source === 'FYERS' ? 'FYERS broker history' : `${source} replay`}</span>
      <span>Observed through: {stamp(row?.lastConfirmedAt ?? null)}</span>
    </div>
  </div>
  <div class="equal-chart-host" bind:this={host}></div>
  <div class="equal-zone-layer" aria-hidden="true">{#each zones as zone (zone.id)}
    <div class="equal-zone" class:eq-high={zone.side === 'EQH'} class:eq-low={zone.side === 'EQL'} style:top={`${zone.top}px`} style:height={`${zone.height}px`}>
      <span>{zone.label}</span>
    </div>
  {/each}</div>
  {#if error}<p class="equal-empty" role="alert">{error}</p>
  {:else if !row?.chartCandles?.length}<p class="equal-empty">No candlestick history available for this timeframe.</p>
  {:else if allZones.length === 0}<p class="equal-empty">No resting {side === 'eqh' ? 'equal highs' : side === 'eql' ? 'equal lows' : 'equal highs or equal lows'} detected in supplied history.</p>
  {/if}
  <p class="equal-note">Shaded bands show resting (unswept) equal zones in the supplied closed-candle history. Dashed price lines mark the zone centre price. Not a live unswept guarantee and not an entry signal.</p>
</div>

<style>
  .equal-chart-area{min-width:0;max-width:100%;margin:12px 0;border:1px solid var(--line);border-radius:10px;background:var(--surface);overflow:hidden;color:var(--text)}
  .equal-chart-head{display:flex;justify-content:space-between;align-items:center;gap:16px;padding:13px 16px;border-bottom:1px solid var(--line)}
  .equal-chart-head>div{display:flex;flex-direction:column;gap:4px}
  .eyebrow{font-size:9px;letter-spacing:.08em;overflow-wrap:anywhere}
  h2{font:normal 20px/1.2 Georgia,serif;margin:2px 0}
  .equal-chart-meta{display:grid;gap:3px;text-align:right;font-size:10px;color:var(--muted);overflow-wrap:anywhere}
  .equal-chart-meta strong{font:700 11px ui-monospace,monospace;color:var(--text)}
  .equal-chart-host{position:relative;height:330px;width:100%}
  .equal-zone-layer{position:absolute;inset:0 72px 28px 0;pointer-events:none;overflow:hidden}
  .equal-zone{position:absolute;left:0;right:0;background:rgb(84 137 201 / .16);border-block:1px solid rgb(84 137 201 / .4)}
  .equal-zone.eq-high{background:rgb(211 139 64 / .16);border-color:rgb(211 139 64 / .4)}
  .equal-zone.eq-low{background:rgb(84 137 201 / .16);border-color:rgb(84 137 201 / .4)}
  .equal-zone span{position:absolute;right:8px;top:2px;font:9px ui-monospace,monospace;color:var(--text);background:var(--surface);padding:1px 5px;border-radius:3px;border:1px solid var(--line)}
  .equal-empty{position:absolute;inset:42% 16px auto;text-align:center;color:var(--muted);font-size:12px;pointer-events:none}
  .equal-note{font-size:11px;line-height:1.6;color:var(--muted);padding:10px 16px;border-top:1px solid var(--line);overflow-wrap:anywhere}
  @media(max-width:700px){.equal-chart-head{align-items:start;flex-direction:column;gap:10px;padding:13px 14px}.equal-chart-meta{text-align:left}}
</style>
