<script lang="ts">
  import type { LiquidityEqualRow } from '../shared/liquidityEngine';
  import type { Source } from './liquidity-view';
  import { buildLiquidityEqualityRows } from './liquidity-equality-view';

  let { rows = [], source, instrument, asOf, now, stale, tolerancePercent }: {
    rows?: LiquidityEqualRow[]; source: Source; instrument: string; asOf: number | null;
    now: number; stale: boolean; tolerancePercent: number;
  } = $props();
  let frames = $derived(buildLiquidityEqualityRows(rows, { source, asOf, now, stale }));
  const number = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const percent = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 4 });
  const clock = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
  const stamp = (value: number | null) => value != null && Number.isFinite(value) && value >= 0 && value <= 8.64e15 ? `${clock.format(value)} IST` : 'Unavailable';
  let tolerance = $derived(Number.isFinite(tolerancePercent) && tolerancePercent >= 0 ? `${percent.format(tolerancePercent)}%` : 'unavailable');
</script>

<section class="equality-table" aria-labelledby="equality-title" data-testid="liquidity-equality-table">
  <div class="equality-heading">
    <div><p class="eyebrow">CLOSED-CANDLE POOLS / {instrument}</p><h2 id="equality-title">Equal Highs / Equal Lows</h2></div>
    <div class="equality-source"><strong>{source}</strong><span>{source === 'FYERS' ? 'Broker history / not a live unswept guarantee' : `${source} replay / not live FYERS data`}</span><span>Snapshot: {stamp(asOf)}</span></div>
  </div>
  <p class="equality-explanation">Equality tolerance {tolerance}. Zones require confirmed distinct pivots and displacement, not exact numerical equality. Quote wicks and forming candles never confirm a pool.</p>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (A named scroll region must be keyboard-focusable for arrow-key scrolling.) -->
  <div class="equality-scroll" tabindex="0" role="region" aria-label={`${instrument} ${source} equal highs and equal lows table; scroll for more rows or columns`}>
    <table>
      <caption>All 12 timeframes for {instrument} / {source}. Resting means unconsumed in supplied closed-candle observations through each row's timestamp, not guaranteed currently unswept. Scroll horizontally on small screens; the timeframe column stays visible.</caption>
      <thead><tr><th scope="col">Timeframe</th><th scope="col">Equal Highs (EQH)</th><th scope="col">Equal Lows (EQL)</th><th scope="col">Source Evidence</th><th scope="col">Retired / Excluded</th></tr></thead>
      <tbody>
        {#each frames as row (row.timeframe)}
          <tr data-equality-timeframe={row.timeframe} data-equality-state={row.state}>
            <th scope="row"><strong>{row.label}</strong>{#if row.label !== row.timeframe}<small>{row.timeframe}</small>{/if}</th>
            {#each [{ kind: 'EQH', zones: row.equalHighs, label: row.highLabel }, { kind: 'EQL', zones: row.equalLows, label: row.lowLabel }] as side}
              <td class:eq-high={side.kind === 'EQH'} class:eq-low={side.kind === 'EQL'}>
                <strong class="side-status" class:present={row.state === 'verified' && side.zones.length > 0}>{side.label}</strong>
                {#if side.zones.length}
                  <ul class="equality-zones">
                    {#each side.zones as zone}
                      <li><b>{number.format(zone.price)}</b><span>Zone {number.format(zone.zoneLow)} - {number.format(zone.zoneHigh)}</span><span>{zone.pivotCount} confirmed pivots</span><small>Formed {stamp(zone.formedAt)}</small><small>Updated {stamp(zone.updatedAt)}</small></li>
                    {/each}
                  </ul>
                {/if}
              </td>
            {/each}
            <td class="equality-evidence"><strong class="evidence-state">{row.statusLabel}</strong><p>{row.reason}</p><small>Observed through: {stamp(row.lastConfirmedAt)}</small><small>Confirmed candles: {row.confirmedBarCount ?? 'Unknown'}</small><small>Expected closed through: {row.expectedClosedThrough === 0 ? 'No new nominal close due at snapshot' : stamp(row.expectedClosedThrough)}</small></td>
            <td><strong class="retired-count">EQH {row.retiredHighCount ?? 'Unknown'} / EQL {row.retiredLowCount ?? 'Unknown'}</strong><small>Swept, invalidated or objective-used history. Not resting pools.</small></td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
  <p class="equality-note">An empty verified side means none detected in supplied history only; unknown older history cannot be certified absent. Unavailable, stale, missing or pending-close evidence is unverified, never "no EQH/EQL". Closed-candle historical pools do not require a fresh live tick to display. Unavailable offline timeframes are not reconstructed from larger candles.</p>
</section>

<style>
  .equality-table{min-width:0;max-width:100%;margin:14px 0;border:1px solid var(--line);border-radius:10px;background:var(--surface);overflow:hidden;color:var(--text)}
  .equality-heading{display:flex;justify-content:space-between;align-items:center;gap:16px;padding:15px 18px;border-bottom:1px solid var(--line)}
  .eyebrow{font-size:9px;letter-spacing:.08em;overflow-wrap:anywhere}
  h2{font:normal 26px/1.2 Georgia,serif;margin:4px 0}
  .equality-source{display:grid;gap:4px;text-align:right;font-size:10px;color:var(--muted);overflow-wrap:anywhere}
  .equality-source strong{font:700 11px ui-monospace,monospace;color:var(--text)}
  .equality-explanation,.equality-note{font-size:11px;line-height:1.6;color:var(--muted);padding:10px 18px;margin:0;overflow-wrap:anywhere}
  .equality-explanation{background:var(--surface-subtle)}
  .equality-note{border-top:1px solid var(--line)}
  .equality-scroll{min-width:0;max-width:100%;max-height:460px;overflow:auto;isolation:isolate;scrollbar-gutter:stable}
  .equality-scroll:focus-visible{outline:2px solid var(--active-border);outline-offset:-3px}
  table{width:100%;min-width:1000px;table-layout:fixed;border-spacing:0;border-collapse:separate;font-size:12px}
  caption{text-align:left;padding:10px 18px;font-size:11px;color:var(--muted);line-height:1.5}
  th,td{text-align:left;vertical-align:top;padding:12px 10px;border-bottom:1px solid var(--line);overflow-wrap:anywhere;box-sizing:border-box}
  thead th{position:sticky;top:0;z-index:3;background:var(--surface-subtle);border-top:1px solid var(--line);font-size:10px;letter-spacing:.04em;text-transform:uppercase}
  thead th:first-child{width:100px;left:0;z-index:4}
  thead th:nth-child(2),thead th:nth-child(3){width:24%}
  thead th:nth-child(4){width:27%}
  tbody th{position:sticky;left:0;z-index:2;background:var(--surface);border-right:1px solid var(--line);box-shadow:2px 0 0 var(--line)}
  tbody th strong{font-size:12px}
  tbody tr:last-child th,tbody tr:last-child td{border-bottom:0}
  td small,th small{display:block;font-size:10px;color:var(--muted);line-height:1.5;margin-top:5px}
  .side-status{display:block;font-size:11px;line-height:1.4;color:var(--muted)}
  .eq-high .present{color:var(--warning-text)}
  .eq-low .present{color:var(--provider-text)}
  .equality-zones{padding:0;margin:8px 0 0;list-style:none}
  .equality-zones li+li{margin-top:12px;padding-top:10px;border-top:1px dashed var(--line)}
  .equality-zones b{font:600 14px ui-monospace,monospace}
  .equality-zones span{display:block;font-size:10px;margin-top:5px;color:var(--muted)}
  .equality-evidence p{font-size:11px;line-height:1.5;margin:6px 0;color:var(--muted)}
  .evidence-state,.retired-count{font-size:11px;line-height:1.4}
  tr[data-equality-state=unverified] .evidence-state{color:var(--warning-text)}
  @media(max-width:700px){.equality-heading{align-items:start;flex-direction:column;gap:10px;padding:14px}.equality-source{text-align:left}h2{font-size:23px}.equality-explanation,.equality-note{padding:10px 14px}}
</style>
