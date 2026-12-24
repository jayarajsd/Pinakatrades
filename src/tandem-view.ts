export const tandemIndices = [
  { symbol: 'NSE:NIFTY50-INDEX', name: 'Nifty 50', role: '5m confirmation' },
  { symbol: 'NSE:NIFTYBANK-INDEX', name: 'Nifty Bank', role: '5m confirmation' },
  { symbol: 'BSE:SENSEX-INDEX', name: 'Sensex', role: '1m / 3m execution' },
];
export const tandemStocks = [
  { symbol: 'NSE:HDFCBANK-EQ', name: 'HDFC Bank' },
  { symbol: 'NSE:ICICIBANK-EQ', name: 'ICICI Bank' },
];
export type TandemQuote = { price: number; at: number; receivedAt: number; generation: number; update: boolean };
export type TandemBar = { time: number; endTime?: number; open: number; high: number; low: number; close: number };
export type TandemForming = TandemBar & { generation: number; observedAt: number };
export type TandemObservation = { time: number; lastAt: number; low: number; high: number };
export function freshTandemQuote(quote: TandemQuote | undefined, state: string, generation: number, now: number) {
  return !!quote && quote.update && Number.isFinite(quote.price) && quote.price > 0 && state === 'live' && quote.generation === generation && Number.isFinite(quote.at)
    && quote.at > 0 && quote.at <= now + 5000 && quote.receivedAt <= now + 5000
    && now - Math.min(quote.at, quote.receivedAt) < 30_000;
}
export function tandemWindowOpen(at: number, windows: { start: string; end: string }[]) {
  const date = new Date(at + 330 * 60_000), minute = date.getUTCHours() * 60 + date.getUTCMinutes();
  const parse = (time: string) => { const [h, m] = time.split(':').map(Number); return h * 60 + m; };
  return windows.some(window => minute >= parse(window.start) && minute < parse(window.end));
}
export function formingTandemBar(previous: TandemForming | undefined, quote: TandemQuote, timeframe: 1 | 3): TandemForming | undefined {
  if (!quote.update || !Number.isFinite(quote.price) || quote.price <= 0 || !Number.isFinite(quote.at) || quote.at <= 0) return;
  const day = Math.floor((quote.at + 330 * 60_000) / 86_400_000) * 86_400_000 - 330 * 60_000;
  const minute = (quote.at - day) / 60_000;
  if (minute < 555 || minute >= 930) return;
  const time = day + 555 * 60_000 + Math.floor((minute - 555) / timeframe) * timeframe * 60_000;
  if (previous?.time === time && previous.generation === quote.generation && previous.observedAt <= quote.at) {
    return { ...previous, high: Math.max(previous.high, quote.price), low: Math.min(previous.low, quote.price), close: quote.price, observedAt: quote.at };
  }
  return { time, endTime: time + timeframe * 60_000, open: quote.price, high: quote.price, low: quote.price, close: quote.price, generation: quote.generation, observedAt: quote.at };
}
export function tandemEntryAction(input: {
  action?: string; eligible: boolean; usable: boolean; now: number; freshUntil?: number | null; expiresAt?: number | null;
  windows: { start: string; end: string }[]; quoteBlocker?: string | null;
}) {
  return input.usable && input.eligible && !input.quoteBlocker && Number.isFinite(input.freshUntil) && Number.isFinite(input.expiresAt)
    && input.now < input.freshUntil! && input.now < input.expiresAt! && tandemWindowOpen(input.now, input.windows)
    && ['BUY', 'SELL'].includes(input.action ?? '') ? input.action! : 'WAIT';
}
export function tandemQuoteBreach(input: {
  direction: string; entryAt: number; stop: number; target?: number | null; nseLevels: { symbol: string; price: number }[];
}, symbol: string, quote: TandemQuote) {
  if (!quote.update || !Number.isFinite(quote.price) || quote.price <= 0 || !Number.isFinite(quote.at) || quote.at < input.entryAt) return null;
  const bullish = input.direction === 'bullish';
  const nse = input.nseLevels.find(level => level.symbol === symbol);
  if (nse && (bullish ? quote.price <= nse.price : quote.price >= nse.price)) return 'NSE divergence: a confirmation index lost its breakout level. Hard-exit hypothesis; do not reopen this setup.';
  if (symbol !== 'BSE:SENSEX-INDEX') return null;
  if (bullish ? quote.price <= input.stop : quote.price >= input.stop) return 'Sensex spot stop reached. No fresh entry from this setup.';
  if (input.target != null && (bullish ? quote.price >= input.target : quote.price <= input.target)) return 'Sensex spot target reached. Do not chase the old entry.';
  return null;
}

export function rememberTandemQuote(previous: TandemObservation[], quote: TandemQuote): TandemObservation[] {
  if (!quote.update || !Number.isFinite(quote.price) || quote.price <= 0 || !Number.isFinite(quote.at) || quote.at <= 0) return previous;
  const time = Math.floor(quote.at / 60000) * 60000;
  const next = previous.filter(item => item.time >= time - 90 * 60000);
  const existing = next.find(item => item.time === time);
  if (existing) return next.map(item => item === existing ? { ...item, lastAt: Math.max(item.lastAt, quote.at), low: Math.min(item.low, quote.price), high: Math.max(item.high, quote.price) } : item);
  return [...next, { time, lastAt: quote.at, low: quote.price, high: quote.price }].sort((a, b) => a.time - b.time).slice(-91);
}

export function observedTandemBreach(input: Parameters<typeof tandemQuoteBreach>[0], observations: Record<string, TandemObservation[]>): string | null {
  for (const [symbol, samples] of Object.entries(observations)) for (const sample of samples) {
    if (sample.time < input.entryAt) continue;
    for (const price of [sample.low, sample.high]) {
      const reason = tandemQuoteBreach(input, symbol, { price, at: sample.lastAt, receivedAt: sample.lastAt, update: true, generation: 0 });
      if (reason) return reason;
    }
  }
  return null;
}
