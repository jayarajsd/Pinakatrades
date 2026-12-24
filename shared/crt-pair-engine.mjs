import { buildCrtPairFrames, crtExpectedClosedBoundary } from './crt-engine.mjs';

export const CRT_PAIRS = [
  ['MN', 'W'], ['W', 'D'], ['D', '4H'], ['D', '3H'], ['D', '2H'], ['D', '1H'],
  ['4H', '1H'], ['3H', '1H'], ['1H', '15M'], ['15M', '5M'], ['15M', '3M'], ['5M', '3M'], ['3M', '1M'],
].map(([higher, lower]) => ({ id: `${higher}-${lower}`, higher, lower }));

export function classifyCrtPair(higher, lower) {
  const directions = frame => [...new Set((frame?.activeRanges ?? []).filter(range => range.status === 'active').map(range => range.direction))];
  const top = directions(higher), bottom = directions(lower);
  if (!higher?.available || !lower?.available) return { state: 'UNAVAILABLE', direction: null, label: 'Data unavailable',
    reason: 'Missing, stale, or insufficient history is not proof that no CRT exists.' };
  if (top.length > 1 || bottom.length > 1) return { state: 'CONFLICTED', direction: null, label: 'Conflicting active CRTs', reason: 'At least one timeframe holds both bullish and bearish objectives. Do not cherry-pick a matching range.' };
  if (!top.length) return { state: 'NO_HIGHER_CRT', direction: null, label: 'No active higher CRT', reason: 'The higher timeframe has no active confirmed objective in the supplied history.' };
  if (!bottom.length) return { state: 'WAITING', direction: top[0], label: `${top[0] === 'bullish' ? 'Bullish' : 'Bearish'} higher CRT / waiting for ${lower.timeframe}`,
    reason: `Wait for a confirmed ${top[0]} ${lower.timeframe} CRT. A developing candle does not qualify.` };
  if (top[0] !== bottom[0]) return { state: 'CONFLICTED', direction: null, label: 'Opposing timeframes', reason: 'The higher and lower active objectives point in opposite directions.' };
  return { state: 'ALIGNED', direction: top[0], label: `${top[0] === 'bullish' ? 'Bullish' : 'Bearish'} CRT alignment`,
    reason: 'Both timeframes hold same-direction unfinished objectives. This is alignment context, not a trade entry or order.' };
}

export function analyzeCrtPairs(markets, asOf = Date.now()) {
  const result = {};
  for (const [symbol, input] of Object.entries(markets)) {
    const built = buildCrtPairFrames(symbol, input, asOf);
    for (const frame of Object.values(built.frames)) {
      const small = ['1M', '3M', '5M'].includes(frame.timeframe);
      const status = small ? input.minuteStatus : input.historyStatus;
      frame.lastConfirmedAt = frame.confirmedBars.at(-1)?.endTime ?? null;
      frame.expectedClosedThrough = crtExpectedClosedBoundary(frame.timeframe, asOf);
      frame.verificationPending = frame.expectedClosedThrough > (frame.lastConfirmedAt ?? 0);
      frame.sourceAvailable = (small ? (status === undefined || status === 'ready') && built.minuteCoverageComplete
        : !['stale', 'unavailable', 'empty'].includes(status) && (['MN', 'W', 'D'].includes(frame.timeframe) || built.recentFifteenComplete)) && frame.confirmedBars.length >= 2;
      frame.available = frame.sourceAvailable && !frame.verificationPending;
      frame.historySource = small ? 'Genuine FYERS 1M candles, approximately 15 calendar days' : 'FYERS daily (3 years) / 15M (90 calendar days)';
    }
    result[symbol] = { symbol, timeframes: Object.values(built.frames), activeRanges: Object.values(built.frames).flatMap(frame => frame.activeRanges),
      pairs: CRT_PAIRS.map(pair => ({ ...pair, ...classifyCrtPair(built.frames[pair.higher], built.frames[pair.lower]) })),
      signals: [], exits: [], orderBlocks: [], completeAndCreate: [], retiredRanges: [],
      limitations: [...built.limitations, 'Pair alignment does not validate an entry, order block, stop, position or fill.',
        'One-minute history is shorter than the higher-timeframe history. Unknown older ranges cannot be certified as absent.',
        'Finer closed 1M observations refine target touches and gap-return/re-sweep paths; pair counts can update earlier or differ where the original CRT tab has only 15M evidence.'] };
  }
  return { schemaVersion: 1, asOf, timeZone: 'Asia/Kolkata', source: 'FYERS', contextOnly: true, pairs: CRT_PAIRS, markets: result };
}
