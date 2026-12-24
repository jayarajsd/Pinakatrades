import { list, record, type Fields } from './crt-view.ts';
import { matrixFrame } from './crt-pair-view.ts';

export const CRT_MATCH_INSTRUMENTS = [
  { symbol: 'NSE:NIFTY50-INDEX', name: 'Nifty 50' },
  { symbol: 'NSE:NIFTYBANK-INDEX', name: 'Bank Nifty' },
  { symbol: 'BSE:SENSEX-INDEX', name: 'Sensex' },
];
export const CRT_MATCH_TIMEFRAMES = [
  ['MN', 'Monthly'], ['W', 'Weekly'], ['D', 'Daily'], ['4H', '4 hour'],
  ['3H', '3 hour'], ['2H', '2 hour'], ['1H', '1 hour'], ['30M', '30 min'],
  ['15M', '15 min'], ['5M', '5 min'], ['3M', '3 min'], ['1M', '1 min'],
];
export const CRT_MATCH_COMPARISONS = [
  { id: 'nifty-bank', label: 'Nifty / Bank Nifty', indexes: [0, 1] },
  { id: 'nifty-sensex', label: 'Nifty / Sensex', indexes: [0, 2] },
  { id: 'bank-sensex', label: 'Bank Nifty / Sensex', indexes: [1, 2] },
];

type FrameSummary = ReturnType<typeof matrixFrame>;
function compare(frames: FrameSummary[], stale: boolean) {
  const liveRisk = frames.some(frame => frame.liveRisk);
  const directions = new Set(frames.flatMap(frame => frame.directions));
  const missing = frames.filter(frame => !frame.hasCrt).length;
  const state = stale || frames.some(frame => !frame.available) ? 'UNAVAILABLE'
    : frames.some(frame => frame.directions.length > 1) ? 'CONFLICTED'
    : directions.size > 1 ? 'MISMATCH' : missing === frames.length ? 'NO_CRT'
    : missing > 0 ? 'WAITING' : 'MATCH';
  const direction = directions.size === 1 ? [...directions][0] : null;
  const label = state === 'UNAVAILABLE' ? stale ? 'Cached / unverified' : 'Data unverified'
    : state === 'CONFLICTED' ? 'Both directions active'
    : state === 'MISMATCH' ? 'Bullish / bearish mismatch'
    : state === 'NO_CRT' ? 'No active CRTs'
    : state === 'WAITING' ? `Waiting / ${frames.length - missing} of ${frames.length} formed`
    : `${direction === 'bullish' ? 'Bullish' : 'Bearish'} match`;
  const tone = state === 'UNAVAILABLE' ? 'muted' : liveRisk ? 'risk'
    : state === 'MATCH' ? direction : ['MISMATCH', 'CONFLICTED'].includes(state) ? 'conflict'
    : state === 'WAITING' ? 'waiting' : 'neutral';
  return { state, direction, label, tone, liveRisk };
}

export function buildCrtMatchRows(snapshot: Fields | undefined, { now, stale }: { now: number; stale: boolean }) {
  const markets = record(snapshot?.markets);
  return CRT_MATCH_TIMEFRAMES.map(([timeframe, name]) => {
    const frames = CRT_MATCH_INSTRUMENTS.map(instrument => {
      const market = record(markets[instrument.symbol]);
      const frame = list(market.timeframes).map(record).find(frame => frame.timeframe === timeframe);
      return { ...matrixFrame(frame, timeframe, now), ...instrument };
    });
    return { timeframe, name, frames, summary: compare(frames, stale),
      comparisons: CRT_MATCH_COMPARISONS.map(pair => ({ ...pair, ...compare(pair.indexes.map(index => frames[index]), stale) })) };
  });
}
