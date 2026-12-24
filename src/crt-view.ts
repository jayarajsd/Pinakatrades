export type Value = string | number | boolean | null | Value[] | { [key: string]: Value };
export type Fields = { [key: string]: Value };

export function record(value: Value | undefined): Fields {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

export function list(value: Value | undefined): Value[] { return Array.isArray(value) ? value : []; }

export function frameStates(frame: Fields | undefined): string[] {
  if (!frame) return ['UNAVAILABLE'];
  if (!list(frame.confirmedBars).length) return ['NO CONFIRMED CANDLES'];
  const active = list(frame.activeRanges).map(record);
  const directions = ['bullish', 'bearish'].filter(direction => active.some(range => range.direction === direction));
  if (directions.length) return directions.map(direction => `${direction.toUpperCase()} CRT`);
  const latest = list(frame.retiredRanges).map(record).sort((a, b) =>
    Number(b.retirementObservedAt ?? b.retiredAt ?? 0) - Number(a.retirementObservedAt ?? a.retiredAt ?? 0))[0];
  return [latest?.status === 'completed' ? 'COMPLETED' : latest?.status === 'invalidated' ? 'INVALIDATED' : 'NONE'];
}

export function targetLevels(targets: Value | undefined, risk: Value | undefined) {
  const grouped = new Map<number, { label: string; price: number; points: number; rr: number | null; timeframes: string[]; horizon: string }>();
  for (const target of list(targets).map(record)) {
    if (typeof target.price !== 'number' || !Number.isFinite(target.price) ||
      typeof target.distance !== 'number' || !Number.isFinite(target.distance) || typeof target.timeframe !== 'string') continue;
    const existing = grouped.get(target.price);
    if (existing) {
      if (!existing.timeframes.includes(target.timeframe)) existing.timeframes.push(target.timeframe);
      if (!['W', 'MN'].includes(target.timeframe)) existing.horizon = 'Intraday candidate (heuristic)';
      continue;
    }
    grouped.set(target.price, { label: '', price: target.price, points: target.distance,
      rr: typeof risk === 'number' && risk > 0 ? target.distance / risk : null,
      timeframes: [target.timeframe], horizon: ['W', 'MN'].includes(target.timeframe) ? 'Swing objective (W/MN)' : 'Intraday candidate (heuristic)' });
  }
  return [...grouped.values()].sort((a, b) => a.points - b.points).slice(0, 3)
    .map((target, index) => ({ ...target, label: `TP${index + 1}` }));
}

export function selectSignals(market: Fields | undefined) {
  const active = new Map(list(market?.activeRanges).map(record)
    .filter(range => range.status === 'active' && typeof range.id === 'string')
    .map(range => [range.id, range]));
  const ended = new Set(list(market?.exits).map(record)
    .filter(exit => exit.status === 'exit-required').map(exit => exit.setupId));
  const current: Fields[] = [];
  const historical: Fields[] = [];
  for (const signal of list(market?.signals).map(record)) {
    (active.has(signal.setupId) && !ended.has(signal.setupId)
      && (signal.status === 'waiting' || signal.status === 'confirmed' || signal.status === 'provisional') ? current : historical).push(signal);
  }
  const time = (signal: Fields) => {
    const value = signal.triggerTime ?? active.get(signal.setupId)?.confirmedAt;
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
  };
  current.sort((a, b) => Number(b.eligible === true) - Number(a.eligible === true) || time(b) - time(a));
  historical.sort((a, b) => time(b) - time(a));
  return { current, historical, aPlus: current.map(signal => record(signal.aPlus)) };
}
