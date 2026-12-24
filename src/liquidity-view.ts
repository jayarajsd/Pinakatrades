import type { LiquidityOHLC, LiquidityLevel, LiquiditySetup, LiquidityManagement, LiquidityAnalysis, LiquidityMarketAnalysis } from '../shared/liquidityEngine';

export const instruments = [
  { symbol: 'NSE:NIFTY50-INDEX', name: 'Nifty 50' },
  { symbol: 'BSE:SENSEX-INDEX', name: 'SENSEX' },
  { symbol: 'NSE:NIFTYBANK-INDEX', name: 'Nifty Bank' },
];
export const timeframes = ['MN', 'W', 'D', '4H', '3H', '2H', '1H', '30M', '15M'];
export type Candle = LiquidityOHLC & { endTime?: number };
export type Level = LiquidityLevel;
export type Setup = LiquiditySetup;
export type Management = LiquidityManagement;
export type Market = LiquidityMarketAnalysis & {
  historySummary?: { candles: { total: number; returned: number }; levels: { total: number; returned: number }; setups: { total: number; returned: number } };
};
export type Snapshot = Omit<LiquidityAnalysis, 'markets'> & {
  markets: Record<string, Market>;
  data?: { fetchedAt?: number; instruments?: Record<string, { status: string; errors?: { message: string }[] }> };
};
export type Quote = { price: number; at: number; receivedAt: number; generation: number; update: boolean };
export type FormingCandle = Candle & { generation: number; observedAt: number; partial: true };
export type Source = 'FYERS' | 'SIMULATED' | 'MANUAL';

export function isFreshQuote(quote: Quote | undefined, state: string, generation: number, now: number) {
  return !!quote && quote.update && state === 'live' && quote.generation === generation
    && quote.at <= now + 5000 && now - Math.min(quote.at, quote.receivedAt) < 30_000;
}

export function updateFormingCandle(previous: FormingCandle | undefined, quote: Quote): FormingCandle | undefined {
  if (!quote.update) return;
  const day = Math.floor((quote.at + 330 * 60_000) / 86_400_000) * 86_400_000 - 330 * 60_000;
  const minute = (quote.at - day) / 60_000;
  const weekday = new Date(quote.at + 330 * 60_000).getUTCDay();
  if (weekday === 0 || weekday === 6 || minute < 555 || minute >= 930) return;
  const time = day + 555 * 60_000 + Math.floor((minute - 555) / 15) * 900_000;
  if (previous?.time === time && previous.generation === quote.generation && previous.observedAt <= quote.at) {
    return { ...previous, high: Math.max(previous.high, quote.price), low: Math.min(previous.low, quote.price), close: quote.price, observedAt: quote.at };
  }
  return { time, endTime: time + 900_000, open: quote.price, high: quote.price, low: quote.price, close: quote.price, observedAt: quote.at, generation: quote.generation, partial: true };
}

export function currentSetup(market: Market | undefined): Setup | undefined {
  if (!market) return;
  return market.setups.find(item => item.id === market.decision.setupId)
    ?? [...market.setups].filter(item => item.status !== 'expired' && item.status !== 'invalidated')
      .sort((a, b) => Number(b.eligible) - Number(a.eligible)
        || Number(b.eligibleAtConfirmation === true) - Number(a.eligibleAtConfirmation === true)
        || (b.confirmedAt ?? 0) - (a.confirmedAt ?? 0))[0];
}

export function displayAction(market: Market | undefined, usable: boolean, now: number, window?: { start: string; end: string }) {
  const setup = currentSetup(market);
  const clock = new Date(now + 330 * 60_000);
  const minute = clock.getUTCHours() * 60 + clock.getUTCMinutes();
  const minuteOf = (value: string) => { const [hour, minute] = value.split(':').map(Number); return hour * 60 + minute; };
  const insideWindow = !window || (minute >= minuteOf(window.start) && minute < minuteOf(window.end));
  return usable && setup?.eligible && setup.status === 'confirmed'
    && insideWindow && (setup.freshUntil == null || setup.freshUntil > now)
    && (setup.expiresAt == null || setup.expiresAt > now)
    && ['BUY', 'SELL'].includes(market?.decision.action ?? '') ? market!.decision.action : 'WAIT';
}

export function livePlanExitReason(setup: Setup | undefined, price: number): string | null {
  if (!setup || setup.status !== 'confirmed' || setup.stop == null || !Number.isFinite(price)) return null;
  if (setup.direction === 'bullish' ? price <= setup.stop : price >= setup.stop) return 'Live quote reached the planned stop. A fresh setup is required.';
  const target = setup.targets.find(item => item.role === 'TP1');
  if (target && (setup.direction === 'bullish' ? price >= target.price : price <= target.price)) return 'Live quote reached TP1. This is no longer a fresh entry.';
  return null;
}

export function explainLiquidityBlocker(reason: string): string {
  const explanations: Record<string, string> = {
    bias: 'The higher-timeframe sweep evidence is not clearly aligned with this direction.',
    'current-bias-not-aligned': 'The current higher-timeframe direction conflicts with this setup.',
    'internal-target': 'There is no clean 30M/1H liquidity level for TP1. Do not invent a target.',
    'external-target': 'There is no clean 2H/4H/D liquidity level for TP2.',
    'target-order': 'The external objective is not beyond the internal objective. The plan is incomplete.',
    window: 'The confirmation was outside its permitted execution window.',
    'outside-execution-window': 'New entries are currently outside the configured execution window.',
    'stale-15M-data': 'The closed-candle history is too old for a new entry.',
    'stale-confirmation': 'This confirmation is too old. Wait for a fresh setup; do not chase it.',
    'history-unavailable': 'The history request is stale or incomplete; a current entry cannot be verified.',
    'missing-current-session-data': 'Current-session candles are missing. Wait for reliable history.',
    coverage: 'Observations are missing between the sweep and confirmation.',
    unambiguous: 'Both sides were swept and the sequence cannot be established from OHLC.',
    'waiting-for-confirmed-15M-reclaim': 'A sweep alone is insufficient. Wait for the required closed-candle reclaim.',
    'TP1-already-observed': 'The first target has already traded. It is not a fresh entry.',
    'planned-stop-observed': 'The planned stop has traded. Do not reuse the old entry.',
    'external-TP2-observed': 'The final liquidity objective has traded. The original plan has finished.',
    'stop-target-order-unknown': 'Stop and target traded within one candle; the execution sequence is unknown.',
    expired: 'The original session cutoff passed. A valid old level is not a fresh entry signal.',
    invalidated: 'The setup has failed its price or data-validity rules.',
  };
  return explanations[reason] ?? reason.replaceAll('-', ' ');
}

export function traderGuidance(input: {
  market?: Market; setup?: Setup; action: string; source: Source; usable: boolean; at: number;
  waitReason: string; entryStart: string; entryEnd: string;
}) {
  const { market, setup, action, source, usable, at, waitReason, entryStart, entryEnd } = input;
  const direction = action === 'BUY' ? 'long' : 'short';
  const liveCandidate = usable && ['BUY', 'SELL'].includes(action) && setup?.eligible === true && setup.status === 'confirmed'
    && (setup.freshUntil == null || at < setup.freshUntil) && (setup.expiresAt == null || at < setup.expiresAt);
  if (liveCandidate) return {
    title: `${source === 'FYERS' ? 'Confirmed' : source === 'SIMULATED' ? 'Simulated' : 'Manual'} ${direction} candidate`,
    next: `${action === 'BUY' ? 'SSL was swept and reclaimed' : 'BSL was swept and rejected'}; the 15M close and target gates passed. Use the displayed plan, not the liquidity level as an early entry.`,
    detail: 'Entry is the confirmation-close reference, not a guaranteed market fill. Check current executable price, spread, stop risk, contract sizing and remaining target distance before manual execution.',
  };
  if (!usable) return { title: 'WAIT: current evidence unavailable', next: 'Do not enter from cached traps, snapshots or an incomplete feed.', detail: waitReason };
  if (market?.bias.direction === 'conflicted') return {
    title: 'WAIT: higher-timeframe conflict',
    next: 'Bullish and bearish held traps coexist. Wait for a clear direction and a fresh, aligned 15M entry.',
    detail: 'A BULL or BEAR row does not override a CONFLICTED overall bias. Do not count TRAP badges as votes or enter simply because a level was swept.',
  };
  if (setup?.freshUntil != null && at >= setup.freshUntil) return {
    title: 'WAIT: confirmation aged out', next: 'Do not chase the old entry. Wait for a fresh sweep and confirmed rejection.', detail: waitReason,
  };
  if (!setup && !market?.levels.some(level => level.state === 'RESTING' && level.objectiveConsumedAt == null)) return {
    title: 'WAIT: no clean liquidity', next: 'Skip the trade until respected levels and a clean opposing target are built.', detail: waitReason,
  };
  if (!setup || setup.status === 'waiting') return {
    title: 'WAIT: sweep or reclaim not confirmed', next: 'Mark the levels, let price take liquidity, and wait for the required 15M close. No entry before the trap.', detail: waitReason,
  };
  return { title: 'WAIT: checklist incomplete', next: `No new entry until the full checklist passes inside ${entryStart}-${entryEnd} IST.`,
    detail: setup.blockers?.length ? setup.blockers.map(explainLiquidityBlocker).join(' ') : waitReason };
}

export function formatLevels(symbol: string, source: Source, setup: Setup) {
  return `${source} ANALYTICAL PLAN - ${symbol}\n${setup.direction.toUpperCase()} ${setup.timeframe}\nEntry ${setup.entryReference}\nSL ${setup.stop}\n${setup.targets.map(target => `${target.role} ${target.price} (${target.timeframe})`).join('\n')}\nNot an order, fill, or broker trade.`;
}

export function liquidityMarkers(candles: Candle[], levels: Level[], timeframe = '') {
  return levels.filter(level => !timeframe || level.timeframe === timeframe).flatMap(level =>
    [{ phase: 'SWEEP', at: level.sweptAt }, { phase: 'TRAP', at: level.confirmedAt }].flatMap(event => {
      if (event.at == null) return [];
      // Engine evidence is timestamped at bar close; never assign it to the next open.
      const bar = candles.find(bar => bar.time < event.at! && event.at! <= (bar.endTime ?? bar.time + 900_000));
      return bar ? [{ time: bar.time, side: level.side, phase: event.phase, label: `${level.timeframe} ${level.side} ${event.phase}` }] : [];
    })).sort((a, b) => a.time - b.time);
}
