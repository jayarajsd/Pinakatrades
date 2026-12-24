<script lang="ts">
  import { record, type Fields } from './crt-view';
  import { buildCrtMatchRows, CRT_MATCH_INSTRUMENTS, CRT_MATCH_COMPARISONS } from './crt-match-view';

  let { snapshot, now, stale, onOpen }: {
    snapshot: Fields | undefined; now: number; stale: boolean;
    onOpen: (symbol: string, timeframe: string) => void;
  } = $props();
  let filter = $state('all');
  let rows = $derived(buildCrtMatchRows(snapshot, { now, stale }));
  let visible = $derived(rows.filter(row => filter === 'all' || row.summary.state === filter
    || row.comparisons.some(pair => pair.state === filter)));
  const number = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
  const clock = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'medium' });
  const stamp = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? `${clock.format(value)} IST` : 'Unavailable';
  const price = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? number.format(value) : 'Unavailable';
</script>

<section class="match-quotes" aria-label="CRT Match index quotes">
  {#each CRT_MATCH_INSTRUMENTS as instrument}
    {@const live = record(record(record(snapshot?.markets)[instrument.symbol]).live)}
    <div class="panel"><strong>{instrument.name}</strong><b>{price(live.price)}</b><span>{live.fresh === true ? 'LIVE observed quote' : 'Last quote / not verified live'}</span><small>{stamp(live.timestamp)}</small></div>
  {/each}
</section>

<section class="match-panel panel" aria-labelledby="match-title" data-testid="crt-match">
  <div class="match-toolbar"><div><p class="eyebrow">SAME TIMEFRAME / DIFFERENT INDICES</p><h2 id="match-title">Cross-index CRT matrix</h2><p>12 timeframes. Three indices. Every two-index comparison stays independent.</p></div>
    <label>Show comparisons<select bind:value={filter} aria-label="CRT Match filter"><option value="all">All 12 timeframes</option><option value="MATCH">Matching CRTs</option><option value="MISMATCH">Opposing CRTs</option><option value="WAITING">Waiting for formation</option><option value="CONFLICTED">Both directions active</option><option value="NO_CRT">No active CRTs</option><option value="UNAVAILABLE">Unverified data</option></select></label>
  </div>
  <div class="match-counts" aria-label="CRT Match counts"><span><b>{rows.filter(row => row.summary.state === 'MATCH').length}</b> all-three matches</span><span><b>{rows.reduce((sum, row) => sum + row.comparisons.filter(pair => pair.state === 'MATCH').length, 0)}</b> two-index matches / 36</span><span><b>{rows.filter(row => row.comparisons.some(pair => pair.state === 'MISMATCH')).length}</b> rows with opposition</span></div>
  <p class="match-help">Scroll horizontally to compare indices and pairs. Select an index cell to inspect its CRT chart. A filter includes a row when any pair or the all-three summary matches.</p>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (The named scroll region needs keyboard access for horizontal scrolling.) -->
  <div class="match-scroll" role="region" aria-label="Cross-index CRT comparisons, scroll horizontally" tabindex="0">
    <table><caption class="sr-only">Confirmed active CRT direction by timeframe, index, and index pair</caption><thead><tr><th scope="col">Timeframe</th>{#each CRT_MATCH_INSTRUMENTS as instrument}<th scope="col">{instrument.name}</th>{/each}{#each CRT_MATCH_COMPARISONS as pair}<th scope="col">{pair.label}</th>{/each}<th scope="col">All three</th></tr></thead>
      <tbody>{#each visible as row (row.timeframe)}<tr data-match-timeframe={row.timeframe}>
        <th scope="row"><strong>{row.name}</strong><small>{row.timeframe}</small></th>
        {#each row.frames as frame}<td><button class="match-cell" data-match-symbol={frame.symbol} data-tone={stale || !frame.available ? 'muted' : frame.liveRisk ? 'risk' : frame.directions.length > 1 ? 'conflict' : frame.directions[0] ?? 'neutral'} disabled={!snapshot} onclick={() => onOpen(frame.symbol, row.timeframe)} aria-label={`Open ${frame.name} ${row.name} CRT chart`}>
          <strong>{frame.label}</strong><small>{stale ? 'Cached context / not current' : !frame.available ? `${frame.observedCount} observed / not verified` : `${frame.activeCount} confirmed active CRTs`}</small>
          {#each frame.objectives.slice(0, 3) as target}<small>{target.direction === 'bullish' ? 'Bull' : 'Bear'} objective {price(target.price)}</small>{/each}
          {#if frame.objectives.length > 3}<small>+{frame.objectives.length - 3} objectives in chart</small>{/if}
          <small>Last close: {stamp(frame.lastClosedAt)}</small>
          {#if frame.liveRisk}<small class="risk-notice">Boundary crossed / close required</small>{/if}
          {#if frame.liveCandidate}<small class="risk-notice">{frame.liveCandidate} candidate / unconfirmed</small>{/if}
          {#if frame.liveNotice}<small>{frame.liveNotice}</small>{/if}
        </button></td>{/each}
        {#each [...row.comparisons, row.summary] as comparison}<td><div class="match-result" data-tone={comparison.tone} data-match-state={comparison.state}><strong>{comparison.label}</strong>{#if comparison.liveRisk}<small class="risk-notice">Boundary risk / verify close</small>{/if}</div></td>{/each}
      </tr>{:else}<tr><td colspan="8" class="match-empty">No timeframes match this filter.</td></tr>{/each}</tbody>
    </table>
  </div>
  <div class="match-legend"><p><strong>Match:</strong> both indices have one confirmed active direction and agree. <strong>Mismatch:</strong> one is bullish and the other bearish. <strong>Waiting:</strong> one has an active CRT and the other has no active CRT in the supplied history.</p><p><strong>Both directions active:</strong> an index holds bullish and bearish objectives; no range is cherry-picked. <strong>Unverified:</strong> missing history, stale ticks, pending closes or reconnection catch-up, not proof that a CRT has not formed.</p><p>Live candidates never count as confirmed. Objective completion can remove an active CRT; a close-based invalidation still requires its own timeframe close. Matches are context only, not entry signals or orders.</p></div>
</section>

<style>
  .match-quotes{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin:16px 0}.match-quotes>div{display:grid;gap:6px;padding:16px;min-width:0}.match-quotes b{font:700 24px ui-monospace,monospace}.match-quotes span,.match-quotes small{font-size:11px;color:var(--muted)}
  .match-panel{min-width:0;overflow:hidden}.match-toolbar{display:flex;justify-content:space-between;align-items:start;gap:20px;padding:20px}.match-toolbar h2{font-size:23px;margin:5px 0}.match-toolbar p,.match-help,.match-legend{font-size:12px;color:var(--muted)}.match-toolbar label{display:grid;gap:7px;margin:0;font-size:12px}select{max-width:100%;border:1px solid var(--input-border);border-radius:5px;padding:8px;background:var(--surface);color:var(--text)}
  .match-counts{display:flex;flex-wrap:wrap;gap:10px 24px;padding:0 20px 16px;font-size:12px}.match-counts b{font-size:18px;margin-right:5px}.match-help{padding:0 20px 14px}.match-scroll{overflow-x:auto;max-width:100%;border-top:1px solid var(--line)}table{border-collapse:collapse;width:100%;min-width:1460px;text-align:left;font-size:12px}caption{text-align:left}th,td{padding:10px;border-bottom:1px solid var(--line);vertical-align:top}thead th{background:var(--surface-subtle);font-size:11px}tbody th{width:100px;position:sticky;left:0;background:var(--surface);z-index:1}th small{display:block;margin-top:5px;color:var(--muted)}
  .match-cell{display:grid;gap:6px;text-align:left;width:100%;min-width:185px;padding:12px;background:var(--surface-subtle);color:var(--text);border:1px solid var(--line);border-left:3px solid var(--line);border-radius:5px}.match-cell small{font-size:10px;font-weight:400;line-height:1.5;color:var(--muted)}.match-cell:hover{outline:1px solid var(--active-border)}.match-result{display:grid;gap:8px;padding:12px;min-width:135px;border-left:3px solid var(--line);background:var(--surface-subtle);border-radius:4px}.match-result small{font-size:10px}
  [data-tone="bullish"]{border-left-color:var(--green);color:var(--green)}[data-tone="bearish"],[data-tone="conflict"]{border-left-color:var(--danger);color:var(--danger)}[data-tone="risk"],[data-tone="waiting"]{border-left-color:var(--warning-text);color:var(--warning-text)}[data-tone="muted"]{color:var(--muted)}.risk-notice{color:var(--warning-text)!important}.match-legend{padding:16px 20px;display:grid;gap:10px;line-height:1.6}.match-empty{padding:24px}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}button:focus-visible,select:focus-visible,.match-scroll:focus-visible{outline:2px solid var(--active-border);outline-offset:-2px}
  @media(max-width:700px){.match-toolbar{flex-direction:column;padding:16px}.match-toolbar label{width:100%}.match-quotes{gap:6px}.match-quotes>div{padding:10px 7px}.match-quotes strong{font-size:12px}.match-quotes b{font-size:17px}.match-quotes small{overflow-wrap:anywhere;font-size:9px}.match-counts{padding:0 16px 14px;gap:10px}.match-help{padding:0 16px 12px}.match-legend{padding:16px}}
</style>
