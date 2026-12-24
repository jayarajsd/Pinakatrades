import { list, record, type Fields } from './crt-view.ts';

export function pairFrameLabel(frame: Fields | undefined): string {
  if (!frame || frame.available !== true) {
    const live = record(frame?.live);
    return live.closePending === true ? 'Awaiting verified close' : live.status === 'reconciling' ? 'History catch-up'
      : ['waiting', 'stale'].includes(String(live.status)) ? 'Live feed unverified' : 'Data unavailable';
  }
  const directions = new Set(list(frame.activeRanges).map(record).filter(range => range.status === 'active').map(range => range.direction));
  if (directions.has('bullish') && directions.has('bearish')) return 'Bullish + bearish CRT';
  if (directions.has('bullish')) return 'Bullish CRT';
  if (directions.has('bearish')) return 'Bearish CRT';
  return 'No active CRT';
}

export function filteredCrtPairs(pairs: Fields[], filter: string) {
  return pairs.filter(pair => filter === 'all' || pair.state === filter);
}

export function matrixFrame(frame: Fields | undefined, timeframe: string, asOf: number) {
  const observed = list(frame?.activeRanges).map(record).filter(range => range.status === 'active');
  const active = observed.filter(range => ['bullish', 'bearish'].includes(String(range.direction))
    && typeof range.confirmedAt === 'number' && Number.isFinite(range.confirmedAt) && range.confirmedAt <= asOf
    && range.retiredAt == null && range.provisional !== true);
  const available = frame?.available === true && active.length === observed.length;
  const directions = [...new Set(active.map(range => String(range.direction)))];
  const objectives = new Map<string, { direction: string; price: number }>();
  for (const range of active) if (typeof range.target === 'number' && Number.isFinite(range.target) && range.target > 0) {
    objectives.set(`${range.direction}:${range.target}`, { direction: String(range.direction), price: range.target });
  }
  const formations = active.map(range => Number(range.confirmedAt));
  const recentClosed = record(list(frame?.confirmedBars).at(-1));
  const live = record(frame?.live);
  return { timeframe, available, activeCount: active.length, observedCount: observed.length, hasCrt: available && active.length > 0,
    label: !available ? live.closePending === true ? 'AWAIT VERIFIED CLOSE' : live.status === 'reconciling' ? 'HISTORY CATCH-UP' : 'UNAVAILABLE'
      : directions.length > 1 ? 'BULLISH + BEARISH' : directions[0]?.toUpperCase() ?? 'NO ACTIVE CRT',
    directions, objectives: [...objectives.values()].sort((a, b) => a.direction === b.direction ? a.direction === 'bullish' ? a.price - b.price : b.price - a.price : a.direction === 'bullish' ? -1 : 1),
    latestFormationAt: formations.length ? Math.max(...formations) : null,
    lastClosedAt: typeof frame?.lastConfirmedAt === 'number' ? frame.lastConfirmedAt : typeof recentClosed.endTime === 'number' ? recentClosed.endTime : null,
    developing: Boolean(frame?.developing), liveRisk: live.invalidationPending === true,
    liveFresh: live.fresh === true, livePrice: typeof live.price === 'number' && Number.isFinite(live.price) ? live.price : null,
    closePending: live.closePending === true,
    liveNotice: typeof live.reason === 'string' ? live.reason : '',
    liveCandidate: typeof live.candidateDirection === 'string' ? live.candidateDirection : null };
}

export function buildCrtPairMatrix(pairs: Fields[], frames: Fields[], { asOf, stale }: { asOf: number; stale: boolean }) {
  const summaries = new Map(frames.map(frame => [String(frame.timeframe), matrixFrame(frame, String(frame.timeframe), asOf)]));
  return pairs.map((pair, index) => {
    const higher = summaries.get(String(pair.higher)) ?? matrixFrame(undefined, String(pair.higher), asOf);
    const lower = summaries.get(String(pair.lower)) ?? matrixFrame(undefined, String(pair.lower), asOf);
    const verified = higher.available && lower.available && ['ALIGNED', 'CONFLICTED', 'WAITING', 'NO_HIGHER_CRT'].includes(String(pair.state));
    const confirmedCount = Number(higher.hasCrt) + Number(lower.hasCrt);
    const bothConfirmed = verified && confirmedCount === 2;
    const sameDirection = higher.directions.length === 1 && lower.directions.length === 1 && higher.directions[0] === lower.directions[0];
    const aligned = bothConfirmed && sameDirection && pair.state === 'ALIGNED' && pair.direction === higher.directions[0];
    const state = !verified || pair.state === 'ALIGNED' && !aligned ? 'UNAVAILABLE' : String(pair.state);
    const liveRisk = higher.liveRisk || lower.liveRisk;
    const tone = stale || !verified || state === 'UNAVAILABLE' ? 'muted' : liveRisk ? 'risk' : aligned ? higher.directions[0] : bothConfirmed ? 'conflict' : state === 'WAITING' ? 'waiting' : 'neutral';
    const rank = tone === 'muted' ? 5 : liveRisk ? 1 : aligned ? 0 : bothConfirmed ? 1 : state === 'WAITING' ? 2 : 3;
    const statusLabel = state === 'UNAVAILABLE' && (higher.closePending || lower.closePending) ? 'AWAIT FYERS CLOSE'
      : liveRisk && verified ? 'BOUNDARY RISK / CLOSE PENDING' : state === 'ALIGNED' ? `${higher.directions[0].toUpperCase()} ALIGNED`
      : state === 'CONFLICTED' ? 'CONFLICTING CRTs'
      : state === 'WAITING' ? `WAIT ${String(pair.direction ?? '').toUpperCase()} ${String(pair.lower)}`
      : state === 'NO_HIGHER_CRT' ? 'NO HIGHER CRT' : 'DATA UNAVAILABLE';
    return { id: String(pair.id), pair, index, higher, lower, verified, confirmedCount, bothConfirmed: bothConfirmed && state !== 'UNAVAILABLE', aligned, liveRisk, state, tone, rank,
      highlight: bothConfirmed && state !== 'UNAVAILABLE' && !stale, statusLabel,
      confirmationLabel: !verified || state === 'UNAVAILABLE' ? 'Not verified' : stale ? `Cached ${confirmedCount} / 2` : `${confirmedCount} / 2 confirmed` };
  });
}

export function orderCrtPairMatrix(rows: ReturnType<typeof buildCrtPairMatrix>, confirmedFirst: boolean) {
  return confirmedFirst ? [...rows].sort((a, b) => a.rank - b.rank || a.index - b.index) : [...rows];
}
