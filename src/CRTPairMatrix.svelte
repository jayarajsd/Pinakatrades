<script lang="ts">
  import { buildCrtPairMatrix, orderCrtPairMatrix } from './crt-pair-view';
  import type { Fields } from './crt-view';

  let { pairs, frames, filter, instrument, asOf, stale, onOpen }: {
    pairs: Fields[]; frames: Fields[]; filter: string; instrument: string; asOf: number; stale: boolean; onOpen: (id: string) => void;
  } = $props();
  let confirmedFirst = $state(true);
  let rows = $derived(buildCrtPairMatrix(pairs, frames, { asOf, stale }));
  let shown = $derived(orderCrtPairMatrix(rows.filter(row => filter === 'all' || row.pair.state === filter), confirmedFirst));
  let totals = $derived({ both: rows.filter(row => row.bothConfirmed).length,
    bullish: rows.filter(row => row.aligned && row.higher.directions[0] === 'bullish').length,
    bearish: rows.filter(row => row.aligned && row.higher.directions[0] === 'bearish').length,
    conflicting: rows.filter(row => row.state === 'CONFLICTED').length, waiting: rows.filter(row => row.state === 'WAITING').length,
    risk: rows.filter(row => row.liveRisk).length });
  const number = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const clock = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
  const stamp = (value: number | null) => value == null ? 'Unavailable' : `${clock.format(value)} IST`;
</script>

<section class="pair-matrix panel" aria-labelledby="pair-matrix-title" data-testid="crt-pair-matrix">
  <div class="matrix-heading"><div><p class="eyebrow">QUICK SCAN / {instrument}</p><h2 id="pair-matrix-title">CRT Pair Confirmation Matrix</h2><p>{rows.length} total pairs / {shown.length} shown. The Show filter applies to the matrix and cards.</p></div><label><input type="checkbox" bind:checked={confirmedFirst} /> Confirmed first</label></div>
  <div class="matrix-totals" aria-label="Totals for all pairs"><span><strong>{totals.both}</strong> both confirmed</span><span class:bull={!stale}><strong>{totals.bullish}</strong> bullish aligned</span><span class:bear={!stale}><strong>{totals.bearish}</strong> bearish aligned</span><span><strong>{totals.conflicting}</strong> conflicting</span><span><strong>{totals.waiting}</strong> waiting</span>{#if totals.risk}<span class="cached-note"><strong>{totals.risk}</strong> live boundary risks</span>{/if}{#if stale}<span class="cached-note">Cached totals: current highlighting is disabled.</span>{/if}</div>
  <div class="matrix-legend"><span class="legend-bull">Bullish alignment</span><span class="legend-bear">Bearish alignment</span><span class="legend-conflict">Conflict or live boundary risk</span><span>Gray: unavailable or cached. Objectives are not entry prices.</span></div>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (A named scroll region must be keyboard-focusable for arrow-key scrolling.) -->
  <div class="matrix-scroll" tabindex="0" role="region" aria-label={`${instrument} CRT pair confirmation table; scroll for more rows or columns`}>
    <table><caption>Confirmed means an active, closed-candle-confirmed CRT in the supplied history. Both confirmed does not imply alignment or permission to enter. On small screens, scroll horizontally; the pair column stays visible.</caption>
      <thead><tr><th scope="col">Pair</th><th scope="col">Higher Timeframe</th><th scope="col">Lower Timeframe</th><th scope="col">Confirmation</th><th scope="col">Pair Status</th><th scope="col">Inspect</th></tr></thead>
      <tbody>{#each shown as row (row.id)}
        <tr data-matrix-pair={row.id} data-tone={row.tone} class:both-confirmed={row.highlight} class:cached={stale}>
          <th scope="row"><strong>{String(row.pair.higher)} + {String(row.pair.lower)}</strong></th>
          {#each [row.higher, row.lower] as frame}
            <td><div class="frame-status"><strong>{frame.timeframe}</strong><span class:bull={!stale && frame.available && frame.label === 'BULLISH'} class:bear={!stale && frame.available && frame.label === 'BEARISH'}>{frame.label}</span></div>
              <small>{frame.available ? `${frame.activeCount} active confirmed ${frame.activeCount === 1 ? 'CRT' : 'CRTs'}` : `${frame.observedCount} observed / not verified`}</small>
              <div class="objectives">{#each frame.objectives.slice(0, 3) as objective}<span class:bull={!stale && frame.available && objective.direction === 'bullish'} class:bear={!stale && frame.available && objective.direction === 'bearish'}>{objective.direction === 'bullish' ? 'Bull' : 'Bear'} objective <b>{number.format(objective.price)}</b>{#if frame.liveFresh && frame.livePrice != null}<small>{number.format(Math.abs(objective.price - frame.livePrice))} points from live quote</small>{/if}</span>{/each}{#if frame.objectives.length > 3}<small>+{frame.objectives.length - 3} objectives in card</small>{/if}</div>
              {#if frame.hasCrt}<small>Latest formation: {stamp(frame.latestFormationAt)}</small>{:else}<small>Last candle: {stamp(frame.lastClosedAt)}</small>{/if}
              {#if frame.developing}<small class="developing">Developing candle excluded</small>{/if}
              {#if frame.liveCandidate}<small class="developing">Live {frame.liveCandidate} candidate / NOT confirmed</small>{/if}
              {#if frame.liveRisk}<small class="developing">Price beyond boundary; source close required.</small>{/if}
              {#if frame.liveNotice}<small>{frame.liveNotice}</small>{/if}
            </td>
          {/each}
          <td><strong class="confirmation-count">{row.confirmationLabel}</strong><small>{!row.verified ? 'Missing or insufficient evidence' : row.bothConfirmed ? row.aligned ? 'Both active, same direction' : 'Confirmed does not mean aligned' : 'Waiting for a complete pair'}</small></td>
          <td><strong class="status-label">{row.statusLabel}</strong><small>{String(row.pair.reason ?? '')}</small></td>
          <td><button class="secondary" onclick={() => onOpen(row.id)} aria-label={`View ${String(row.pair.higher)} + ${String(row.pair.lower)} paired charts`}>View charts</button></td>
        </tr>
      {:else}<tr><td colspan="6" class="matrix-empty">No pairs match this filter.</td></tr>{/each}</tbody>
    </table>
  </div>
</section>

<style>
  .pair-matrix{margin:18px 0;min-width:0;overflow:hidden}.matrix-heading{display:flex;justify-content:space-between;align-items:center;gap:16px;padding:17px 18px;border-bottom:1px solid var(--line)}h2{font:normal 26px/1.2 Georgia,serif;margin:4px 0}.matrix-heading p:last-child{font-size:12px;color:var(--muted)}.matrix-heading label{display:flex;align-items:center;gap:7px;font-size:12px;margin:0;white-space:nowrap}.matrix-heading input{width:auto}.matrix-totals{display:flex;flex-wrap:wrap;gap:10px 18px;padding:12px 18px;font-size:12px;background:var(--surface-subtle);border-bottom:1px solid var(--line)}.matrix-totals strong{font:700 17px ui-monospace,monospace;margin-right:3px}.matrix-legend{display:flex;flex-wrap:wrap;gap:7px 16px;padding:10px 18px;font-size:11px;color:var(--muted)}.matrix-legend>span:not(:last-child)::before{content:'';display:inline-block;width:8px;height:8px;border-radius:2px;background:currentColor;margin-right:6px}.legend-bull,.bull{color:var(--green)}.legend-bear,.bear{color:var(--danger)}.legend-conflict,.developing{color:var(--warning-text)}.cached-note{color:var(--warning-text)}.matrix-scroll{overflow:auto;max-height:680px;isolation:isolate;scrollbar-gutter:stable}table{width:100%;min-width:940px;border-spacing:0;border-collapse:separate;table-layout:fixed;font-size:12px}caption{text-align:left;padding:9px 18px 13px;font-size:11px;color:var(--muted);line-height:1.5}th,td{text-align:left;vertical-align:top;box-sizing:border-box;padding:12px 10px;border-bottom:1px solid var(--line);overflow-wrap:anywhere}thead th{position:sticky;top:0;z-index:3;background:var(--surface-subtle);font-size:10px;letter-spacing:.04em;text-transform:uppercase;border-top:1px solid var(--line)}thead th:nth-child(1){width:85px;left:0;z-index:4}thead th:nth-child(2),thead th:nth-child(3){width:23%}thead th:nth-child(4){width:115px}thead th:nth-child(5){width:165px}thead th:nth-child(6){width:105px}tbody tr{--row-bg:var(--surface);--row-accent:var(--line)}tbody tr[data-tone=bullish]{--row-bg:var(--active-bg);--row-accent:var(--active-border)}tbody tr[data-tone=bearish]{--row-bg:var(--danger-bg);--row-accent:var(--danger)}tbody tr[data-tone=conflict]{--row-bg:var(--warning-bg);--row-accent:var(--warning-text)}tbody tr.cached{--row-bg:var(--surface-muted);--row-accent:var(--line)}tbody th,tbody td{background:var(--row-bg)}tbody th{position:sticky;left:0;z-index:2;font-size:13px;border-left:4px solid transparent}tbody .both-confirmed th{border-left-color:var(--row-accent)}.frame-status{display:flex;gap:7px;align-items:baseline;flex-wrap:wrap;margin-bottom:5px}.frame-status>strong{font:700 12px ui-monospace,monospace}.frame-status>span{font-size:10px;font-weight:750}.matrix-scroll small{display:block;font-size:10px;color:var(--muted);line-height:1.45;margin-top:5px}.objectives{display:grid;gap:4px;margin:6px 0;font-size:11px}.objectives b{font:650 12px ui-monospace,monospace}.confirmation-count{display:inline-block;border:1px solid var(--row-accent);border-radius:5px;padding:5px 7px;font:700 10px ui-monospace,monospace;text-transform:uppercase;background:var(--surface)}.status-label{font-size:11px;line-height:1.4;display:block}.matrix-scroll button{font-size:11px;padding:7px 8px}.matrix-empty{padding:25px;text-align:center;color:var(--muted)}
  @media(max-width:700px){.matrix-heading{align-items:start;flex-direction:column;padding:14px}h2{font-size:23px}.matrix-totals{padding:11px 14px;gap:9px 13px}.matrix-legend{padding:10px 14px}.matrix-scroll{max-height:600px}}
  tbody tr[data-tone=risk]{--row-bg:var(--warning-bg);--row-accent:var(--warning-text)}
</style>
