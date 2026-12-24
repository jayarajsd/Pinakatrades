<script lang="ts">
  import { parseManualOHLC } from '../shared/liquidityEngine';
  import type { Candle } from './liquidity-view';
  let { symbol, onAnalyze, onClose }: {
    symbol: string;
    onAnalyze: (data: { daily: Candle[]; intraday: Candle[] }, asOf: number) => void;
    onClose: () => void;
  } = $props();
  let daily = $state('');
  let intraday = $state('');
  let asOf = $state(new Date().toISOString());
  let error = $state('');
  let dialog: HTMLDialogElement;
  $effect(() => { dialog?.showModal(); });
  function analyze(event: SubmitEvent) {
    event.preventDefault();
    try {
      const parse = (text: string) => {
        const result = parseManualOHLC(text);
        if (result.errors.length) throw new Error(`Row ${result.errors[0].line}: ${result.errors[0].message}`);
        if (result.candles.length > 10_000) throw new Error('Use at most 10,000 candles per input.');
        if (new Set(result.candles.map(bar => bar.time)).size !== result.candles.length) throw new Error('Duplicate candle times are not allowed.');
        return result.candles;
      };
      const data = { daily: parse(daily), intraday: parse(intraday) };
      const at = Date.parse(asOf);
      if (!Number.isFinite(at) || !/(?:Z|[+-]\d{2}:\d{2})$/.test(asOf)) throw new Error('Enter an ISO analysis time with timezone.');
      if (!data.daily.length && !data.intraday.length) throw new Error('Enter at least one OHLC candle. Missing history will remain explicitly unavailable.');
      onAnalyze(data, at);
      onClose();
    } catch (cause) { error = cause instanceof Error ? cause.message : 'Invalid OHLC input.'; }
  }
</script>

<dialog bind:this={dialog} onclose={onClose} aria-labelledby="manual-title">
  <form onsubmit={analyze}>
    <div class="modal-head"><div><p class="eyebrow">ISOLATED MANUAL ANALYSIS</p><h2 id="manual-title">Manual OHLC</h2></div><button class="secondary" type="button" onclick={onClose} aria-label="Close manual OHLC">Close</button></div>
    <p>{symbol}. Uses the same shared Liquidity engine. It does not request FYERS, merge broker candles, or imply a broker trade.</p>
    <label for="manual-asof">Analysis time (ISO with timezone)</label><input id="manual-asof" bind:value={asOf} required />
    <p class="help">CSV: <code>time,open,high,low,close</code>. Time is epoch seconds or ISO with timezone. Daily and 15-minute bars must use their actual session opening timestamp. Only completed bars at the analysis time are confirmed.</p>
    <label for="manual-daily">Daily candles</label><textarea id="manual-daily" bind:value={daily} rows="5" spellcheck="false"></textarea>
    <label for="manual-intraday">15-minute candles</label><textarea id="manual-intraday" bind:value={intraday} rows="7" spellcheck="false"></textarea>
    {#if error}<p class="manual-error" role="alert">{error}</p>{/if}
    <div class="actions"><button class="primary" type="submit">Analyze manual candles</button><span class="help">MANUAL / not live</span></div>
  </form>
</dialog>

<style>
  dialog{width:min(760px,calc(100% - 24px));max-height:90dvh;padding:0;border:1px solid var(--line);border-radius:12px;color:var(--text);background:var(--surface)}
  dialog::backdrop{background:rgb(0 0 0 / .6)}form{padding:22px}.modal-head{display:flex;justify-content:space-between;gap:12px;align-items:center;margin-bottom:12px}h2{font:normal 30px Georgia,serif}p{font-size:13px;color:var(--muted);margin:10px 0}label{margin-top:14px}.help{font-size:12px}textarea{width:100%;resize:vertical;background:var(--surface-subtle);color:var(--text);border:1px solid var(--input-border);border-radius:6px;padding:10px;font:12px/1.5 ui-monospace,monospace}.manual-error{color:var(--danger)}.actions{justify-content:space-between}
</style>
