import { buildCandleFrames, buildMinuteCandleFrames, crtExpectedClosedBoundary } from './crt-engine.mjs';

// Input times are bar-open seconds; every output time is milliseconds. Pure OHLC
// replay only: a confirmation close is a plan reference, never an assumed fill.
export const LIQUIDITY_TIMEFRAMES = Object.freeze(['MN', 'W', 'D', '4H', '3H', '2H', '1H', '30M', '15M'] as const);
export const LIQUIDITY_EQUAL_TIMEFRAMES = Object.freeze([...LIQUIDITY_TIMEFRAMES, '5M', '3M', '1M'] as const);
export type LiquidityTimeframe = typeof LIQUIDITY_EQUAL_TIMEFRAMES[number];
export type LiquidityDirection = 'bullish' | 'bearish';
export type LiquidityState = 'RESTING' | 'SWEPT' | 'TRAP_CONFIRMED' | 'INVALIDATED';
export interface LiquidityOHLC { time: number; open: number; high: number; low: number; close: number }
export interface LiquidityMarketInput { daily?: LiquidityOHLC[]; intraday?: LiquidityOHLC[]; oneMinute?: LiquidityOHLC[] }
export interface LiquidityCandle extends LiquidityOHLC { endTime: number; complete: boolean }
export interface LiquidityOptions {
  pivotLeft?: number; pivotRight?: number; atrPeriod?: number;
  displacementAtr?: number; displacementPercent?: number; displacementMaxBars?: number;
  equalityTolerancePercent?: number; acceptancePercent?: number; reclaimPercent?: number;
  stopBufferAtr?: number; stopBufferPercent?: number; maxFreshnessMinutes?: number; maxEntryAgeMinutes?: number;
  entryStart?: string; entryEnd?: string;
}
export type NormalizedLiquidityOptions = Required<LiquidityOptions>;
export interface LiquidityLevel {
  id: string; timeframe: LiquidityTimeframe; side: 'BSL' | 'SSL'; kind: 'PIVOT' | 'EQH' | 'EQL';
  price: number; zoneLow: number; zoneHigh: number; pivotTimes: number[];
  registeredAt: number; updatedAt: number; state: LiquidityState; respectedTouches: number;
  sweptAt: number | null; sweepExtreme: number | null; confirmedAt: number | null;
  invalidatedAt: number | null; reason: string; events: { at: number; type: string; price: number }[];
  objectiveAssignedAt: number | null; objectiveConsumedAt: number | null;
}
export interface LiquidityEqualZone {
  id: string; price: number; zoneLow: number; zoneHigh: number;
  pivotCount: number; formedAt: number; updatedAt: number;
  pivotTimes?: number[];
}
export interface LiquidityEqualRow {
  timeframe: LiquidityTimeframe; available: boolean; reason: string;
  confirmedBarCount: number; lastConfirmedAt: number | null; expectedClosedThrough: number;
  equalHighs: LiquidityEqualZone[]; equalLows: LiquidityEqualZone[];
  retiredHighCount: number; retiredLowCount: number;
  chartCandles?: LiquidityCandle[];
  chartCoverage?: { total: number; returned: number; from: number | null; to: number | null; extendedForZones: boolean };
}
export interface LiquidityBiasContributor {
  timeframe: LiquidityTimeframe; direction: LiquidityDirection; sourceLevelId: string; targetLevelId: string;
}
export interface LiquidityBias {
  direction: LiquidityDirection | 'neutral' | 'conflicted'; timeframe: LiquidityTimeframe | null;
  sourceLevelId: string | null; targetLevelId: string | null; reason: string;
  contributors: LiquidityBiasContributor[];
}
export interface LiquidityTarget { role: 'TP1' | 'TP2'; levelId: string; timeframe: LiquidityTimeframe; price: number }
export interface LiquiditySetup {
  id: string; levelId: string; timeframe: LiquidityTimeframe; direction: LiquidityDirection;
  label: 'BUY_BELOW_LOW' | 'SELL_ABOVE_HIGH'; status: 'waiting' | 'confirmed' | 'expired' | 'invalidated';
  sweptAt: number; sweepStart: number; confirmedAt: number | null; expiresAt: number;
  freshUntil: number | null;
  entryReference: number | null; entryKind: 'confirmation-close-plan-not-fill';
  sweepExtreme: number; stop: number | null; stopBuffer: number | null; targets: LiquidityTarget[];
  biasAtConfirmation: LiquidityBias | null; eligibleAtConfirmation: boolean; eligible: boolean;
  blockers: string[]; confirmationBlockers: string[];
  checklist: { key: string; label: string; passed: boolean }[];
  exitReasons: string[]; tp1TouchedAt: number | null; tp2TouchedAt: number | null;
  monitoringGap: boolean; ambiguous: boolean;
}
export interface LiquidityPivot { time: number; confirmedAt: number; price: number }
export interface LiquidityManagement {
  setupId: string; advisoryOnly: true; executed: false; positionKnown: false;
  tp1TouchedAt: number | null; tp2TouchedAt: number | null;
  partial: { status: 'locked' | 'consider' | 'historical-only'; executed: false; fraction: null };
  breakeven: { status: 'locked' | 'available' | 'historical-only'; stop: number | null; pivot: LiquidityPivot | null; reason: string };
  trailing: { status: 'locked' | 'available' | 'historical-only'; stop: number | null; pivot: LiquidityPivot | null; reason: string };
  exitReasons: string[];
}

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const IST = 330 * MINUTE;
const PRIORITY: LiquidityTimeframe[] = ['MN', 'W', 'D', '2H', '1H', '30M'];
const DURATIONS: Partial<Record<LiquidityTimeframe, number>> = { '4H': 240, '3H': 180, '2H': 120, '1H': 60, '30M': 30, '15M': 15, '5M': 5, '3M': 3, '1M': 1 };
const BASE: NormalizedLiquidityOptions = {
  pivotLeft: 1, pivotRight: 1, atrPeriod: 14, displacementAtr: 0.5,
  displacementPercent: 0.1, displacementMaxBars: 8, equalityTolerancePercent: 0.08,
  acceptancePercent: 0.02, reclaimPercent: 0, stopBufferAtr: 0.05,
  stopBufferPercent: 0.02, maxFreshnessMinutes: 30, maxEntryAgeMinutes: 30, entryStart: '09:15', entryEnd: '15:30',
};
const LIMITATIONS = [
  'Independent liquidity analysis; no CRT conditions, executable orders, fills, actual positions or assumed partial execution.',
  'OHLC confirms a swept wick and reclaim only at candle close; intrabar ordering and executable entry prices are unknown.',
  'Only closed supplied candles are observed. Gaps through a pool invalidate it without inventing a sweep.',
  'Daily-proven extremes hidden from 15M data quarantine crossed intraday pools; unknown timing is not treated as clean liquidity.',
  'Fixed Asia/Kolkata 09:15-15:30 candle sessions; execution window is configurable and does not re-anchor candles.',
  'Exchange holiday/special-session calendar is unverified; missing sessions cannot be certified as holidays versus missing data.',
  'Pivots require strict left/right extrema plus later displacement; thresholds are explicit research defaults, not profitability claims.',
  'ATR is the mean of prior true ranges. Before ATR warm-up, the declared percentage floor alone is used.',
  'Equality tolerance groups only unconsumed same-side same-frame pivots; consumed zones are never reissued in supplied replay.',
  'Bias uses held own-frame confirmed sweeps plus clean opposite pools, in MN/W/D/2H/1H/30M priority; unresolved opposing evidence blocks entries.',
  'Stops and targets are immutable confirmation-time plans. No synthetic R targets, fixed-R breakeven, fees or slippage assumptions.',
  'Clustered targets use the first zone edge reached; entry sweeps must breach the far edge and reclaim through the near edge.',
  'An objective selected by a confirmed analytical plan is consumed on its next observed touch. It is not reused as a clean target; the unswept level may still supply a later sweep/trap.',
  'maxFreshnessMinutes limits latest 15M observation age; separate maxEntryAgeMinutes limits entry age. Fresh prices never revive an aged plan.',
  'TP1 touch alone does not unlock breakeven: a later confirmed favorable 15M higher-low/lower-high is also required.',
  'Trailing and partial management are advisory; actual trade execution and position state are not known.',
];

function minuteOf(clock: string): number {
  if (typeof clock !== 'string' || !/^\d{2}:\d{2}$/.test(clock)) throw new RangeError('Execution times must use HH:MM.');
  const [hours, minutes] = clock.split(':').map(Number);
  if (hours > 23 || minutes > 59) throw new RangeError('Invalid execution time.');
  return hours * 60 + minutes;
}

export function normalizeLiquidityOptions(options: LiquidityOptions = {}): NormalizedLiquidityOptions {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('Liquidity options must be an object.');
  for (const key of Object.keys(options)) if (!Object.hasOwn(BASE, key)) throw new TypeError(`Unknown liquidity option: ${key}`);
  const result = { ...BASE, ...options };
  const bounds: Record<string, [number, number]> = {
    pivotLeft: [1, 10], pivotRight: [1, 10], atrPeriod: [1, 100], displacementMaxBars: [1, 100],
    displacementAtr: [0, 10], displacementPercent: [0, 10], equalityTolerancePercent: [0.05, 0.12],
    acceptancePercent: [0, 5], reclaimPercent: [0, 5], stopBufferAtr: [0, 10], stopBufferPercent: [0, 5],
    maxFreshnessMinutes: [1, 120], maxEntryAgeMinutes: [1, 120],
  };
  for (const [key, [min, max]] of Object.entries(bounds)) {
    const value = result[key as keyof typeof result];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max ||
        (['pivotLeft', 'pivotRight', 'atrPeriod', 'displacementMaxBars'].includes(key) && !Number.isInteger(value))) {
      throw new RangeError(`${key} must be ${min}..${max}${['pivotLeft', 'pivotRight', 'atrPeriod', 'displacementMaxBars'].includes(key) ? ' and an integer' : ''}.`);
    }
  }
  if (!result.displacementAtr && !result.displacementPercent) throw new RangeError('Displacement must have a positive ATR or percentage threshold.');
  if (!result.stopBufferAtr && !result.stopBufferPercent) throw new RangeError('A positive stop buffer is required.');
  const start = minuteOf(result.entryStart);
  const end = minuteOf(result.entryEnd);
  if (start < 555 || end > 930 || start >= end) throw new RangeError('Execution window must lie within 09:15-15:30.');
  if (result.displacementMaxBars < result.pivotRight) throw new RangeError('displacementMaxBars must include pivotRight confirmation bars.');
  return result;
}

function dayOf(time: number): number { return Math.floor((time + IST) / DAY) * DAY - IST; }
function cutoff(time: number, options: NormalizedLiquidityOptions): number { return dayOf(time) + minuteOf(options.entryEnd) * MINUTE; }
function inWindow(time: number, options: NormalizedLiquidityOptions): boolean {
  const weekday = new Date(time + IST).getUTCDay();
  const minute = (time - dayOf(time)) / MINUTE;
  return weekday !== 0 && weekday !== 6 && minute >= minuteOf(options.entryStart) && minute < minuteOf(options.entryEnd);
}
function atr(bars: LiquidityCandle[], index: number, period: number): number | null {
  if (index < period) return null;
  let sum = 0;
  for (let i = index - period; i < index; i++) {
    const bar = bars[i];
    const previous = bars[i - 1]?.close ?? bar.open;
    sum += Math.max(bar.high - bar.low, Math.abs(bar.high - previous), Math.abs(bar.low - previous));
  }
  return sum / period;
}
function beyond(level: LiquidityLevel, price: number, percent = 0): boolean {
  return level.side === 'BSL' ? price > level.zoneHigh * (1 + percent / 100) : price < level.zoneLow * (1 - percent / 100);
}
function reclaimed(level: LiquidityLevel, price: number, percent: number): boolean {
  return level.side === 'SSL' ? price > level.zoneHigh * (1 + percent / 100) : price < level.zoneLow * (1 - percent / 100);
}
function directionOf(level: LiquidityLevel): LiquidityDirection { return level.side === 'SSL' ? 'bullish' : 'bearish'; }
function favorable(direction: LiquidityDirection, price: number, entry: number): boolean { return direction === 'bullish' ? price > entry : price < entry; }
function targetEdge(level: LiquidityLevel): number { return level.side === 'BSL' ? level.zoneLow : level.zoneHigh; }
function nearest(levels: LiquidityLevel[], direction: LiquidityDirection, price: number): LiquidityLevel | undefined {
  return levels.filter(level => level.state === 'RESTING' && level.objectiveConsumedAt === null && level.side === (direction === 'bullish' ? 'BSL' : 'SSL') && favorable(direction, targetEdge(level), price))
    .sort((a, b) => Math.abs(targetEdge(a) - price) - Math.abs(targetEdge(b) - price) || a.registeredAt - b.registeredAt || a.id.localeCompare(b.id))[0];
}

function computeBias(levels: LiquidityLevel[], price: number): LiquidityBias {
  const contributors: LiquidityBiasContributor[] = [];
  for (const timeframe of PRIORITY) {
    for (const direction of ['bullish', 'bearish'] as const) {
      const source = levels.filter(level => level.timeframe === timeframe && level.state === 'TRAP_CONFIRMED' && directionOf(level) === direction)
        .sort((a, b) => b.confirmedAt! - a.confirmedAt!)[0];
      const target = nearest(levels.filter(level => level.timeframe === timeframe), direction, price);
      if (source && target) contributors.push({ timeframe, direction, sourceLevelId: source.id, targetLevelId: target.id });
    }
  }
  const first = contributors[0];
  const conflict = contributors.some(item => item.direction !== first?.direction);
  return {
    direction: conflict ? 'conflicted' : first?.direction ?? 'neutral', timeframe: first?.timeframe ?? null,
    sourceLevelId: first?.sourceLevelId ?? null, targetLevelId: first?.targetLevelId ?? null, contributors,
    reason: conflict ? 'Unresolved opposing held higher-timeframe sweeps; no eligible entry.' : first ? `${first.timeframe} held sweep with a clean opposite resting pool; strict hierarchy, no score.` : 'No held higher-timeframe sweep with a clean opposite resting pool.',
  };
}

type Frames = Record<LiquidityTimeframe, { timeframe: LiquidityTimeframe; confirmedBars: LiquidityCandle[]; developing: LiquidityCandle | null }>;
interface Candidate { at: number; timeframe: LiquidityTimeframe; side: 'BSL' | 'SSL'; price: number; pivotTime: number }
interface UnobservedSession { bar: LiquidityCandle; hiddenHigh: boolean; hiddenLow: boolean; reason: string }

function candidates(frames: Frames, options: NormalizedLiquidityOptions, unobserved: UnobservedSession[], timeframes: readonly LiquidityTimeframe[] = LIQUIDITY_TIMEFRAMES): Candidate[] {
  const result: Candidate[] = [];
  for (const timeframe of timeframes) {
    const bars = frames[timeframe].confirmedBars;
    for (let i = options.pivotLeft; i < bars.length - options.pivotRight; i++) {
      const pivot = bars[i];
      const neighbors = bars.slice(i - options.pivotLeft, i + options.pivotRight + 1);
      const duration = DURATIONS[timeframe];
      if (duration && neighbors.some((bar, n) => n > 0 && dayOf(bar.time) === dayOf(neighbors[n - 1].time) && bar.time !== neighbors[n - 1].endTime)) continue;
      for (const side of ['BSL', 'SSL'] as const) {
        const price = side === 'BSL' ? pivot.high : pivot.low;
        if (!neighbors.every(bar => bar === pivot || (side === 'BSL' ? bar.high < price : bar.low > price))) continue;
        for (let j = i + 1; j < Math.min(bars.length, i + options.displacementMaxBars + 1); j++) {
          const bar = bars[j];
          if ((side === 'BSL' ? bar.high > price : bar.low < price) || (duration && dayOf(bar.time) === dayOf(bars[j - 1].time) && bar.time !== bars[j - 1].endTime)) break;
          if (j < i + options.pivotRight) continue;
          const priorAtr = atr(bars, j, options.atrPeriod);
          if (priorAtr === null && options.displacementPercent === 0) continue;
          const threshold = Math.max(price * options.displacementPercent / 100, (priorAtr ?? 0) * options.displacementAtr);
          if ((side === 'BSL' ? price - bar.close : bar.close - price) < threshold) continue;
          if (duration && timeframe !== '15M' && frames['15M'].confirmedBars.some(part => part.time >= pivot.endTime && part.endTime <= bar.endTime &&
              (side === 'BSL' ? part.high > price : part.low < price))) break;
          if (duration && unobserved.some(session => session.bar.endTime <= bar.endTime && session.bar.endTime > pivot.endTime &&
              (side === 'BSL' ? session.hiddenHigh && session.bar.high > price : session.hiddenLow && session.bar.low < price))) break;
          result.push({ at: bar.endTime, timeframe, side, price, pivotTime: pivot.time });
          break;
        }
      }
    }
  }
  return result.sort((a, b) => a.at - b.at || timeframes.indexOf(a.timeframe) - timeframes.indexOf(b.timeframe) || a.pivotTime - b.pivotTime);
}

function register(symbol: string, candidate: Candidate, levels: LiquidityLevel[], options: NormalizedLiquidityOptions): void {
  const near = (level: LiquidityLevel) => level.timeframe === candidate.timeframe && level.side === candidate.side &&
    Math.abs(candidate.price - level.price) <= level.price * options.equalityTolerancePercent / 100;
  if (levels.some(level => near(level) && (level.state !== 'RESTING' || level.objectiveConsumedAt !== null))) return;
  const existing = levels.find(level => near(level) && level.state === 'RESTING');
  if (existing) {
    if (existing.pivotTimes.includes(candidate.pivotTime)) return;
    existing.pivotTimes.push(candidate.pivotTime);
    existing.zoneLow = Math.min(existing.zoneLow, candidate.price);
    existing.zoneHigh = Math.max(existing.zoneHigh, candidate.price);
    existing.price = existing.side === 'BSL' ? existing.zoneHigh : existing.zoneLow;
    existing.kind = existing.side === 'BSL' ? 'EQH' : 'EQL';
    existing.updatedAt = candidate.at;
    existing.events.push({ at: candidate.at, type: 'equal-pivot-clustered', price: candidate.price });
    return;
  }
  levels.push({
    id: `${symbol}:${candidate.timeframe}:${candidate.side}:${candidate.pivotTime}`,
    timeframe: candidate.timeframe, side: candidate.side, kind: 'PIVOT', price: candidate.price,
    zoneLow: candidate.price, zoneHigh: candidate.price, pivotTimes: [candidate.pivotTime],
    registeredAt: candidate.at, updatedAt: candidate.at, state: 'RESTING', respectedTouches: 0,
    sweptAt: null, sweepExtreme: null, confirmedAt: null, invalidatedAt: null,
    objectiveAssignedAt: null, objectiveConsumedAt: null,
    reason: 'Confirmed pivot plus observed displacement.', events: [{ at: candidate.at, type: 'registered', price: candidate.price }],
  });
}

function invalidate(level: LiquidityLevel, at: number, reason: string): void {
  level.state = 'INVALIDATED'; level.invalidatedAt = at; level.reason = reason;
  level.events.push({ at, type: reason, price: level.price });
}

function makeSetup(level: LiquidityLevel, bar: LiquidityCandle, options: NormalizedLiquidityOptions): LiquiditySetup {
  const direction = directionOf(level);
  return {
    id: `${level.id}:sweep:${bar.endTime}`, levelId: level.id, timeframe: level.timeframe, direction,
    label: direction === 'bullish' ? 'BUY_BELOW_LOW' : 'SELL_ABOVE_HIGH', status: 'waiting',
    sweptAt: bar.endTime, sweepStart: bar.time, confirmedAt: null, expiresAt: cutoff(bar.time, options), freshUntil: null,
    entryReference: null, entryKind: 'confirmation-close-plan-not-fill', sweepExtreme: level.sweepExtreme!,
    stop: null, stopBuffer: null, targets: [], biasAtConfirmation: null,
    eligibleAtConfirmation: false, eligible: false, blockers: ['waiting-for-confirmed-15M-reclaim'], confirmationBlockers: [], checklist: [],
    exitReasons: [], tp1TouchedAt: null, tp2TouchedAt: null, monitoringGap: false, ambiguous: false,
  };
}

function observe(levels: LiquidityLevel[], setups: LiquiditySetup[], bar: LiquidityCandle, options: NormalizedLiquidityOptions): void {
  const swept: LiquidityLevel[] = [];
  for (const level of levels) {
    if (bar.time < level.registeredAt || level.state === 'INVALIDATED') continue;
    const extreme = level.side === 'BSL' ? bar.high : bar.low;
    if (level.state === 'RESTING') {
      if (level.objectiveAssignedAt !== null && bar.time >= level.objectiveAssignedAt &&
          level.objectiveConsumedAt === null && (level.side === 'BSL' ? bar.high >= targetEdge(level) : bar.low <= targetEdge(level))) {
        level.objectiveConsumedAt = bar.endTime;
        level.events.push({ at: bar.endTime, type: 'objective-touched-not-a-fill', price: targetEdge(level) });
      }
      if (!beyond(level, extreme)) {
        if (bar.low <= level.zoneHigh && bar.high >= level.zoneLow) level.respectedTouches++;
        continue;
      }
      if (beyond(level, bar.open)) {
        invalidate(level, bar.endTime, 'unobserved-gap-through-pool');
        continue;
      }
      level.state = 'SWEPT'; level.sweptAt = bar.endTime; level.sweepExtreme = extreme;
      level.reason = 'Observed breach from the resting side; liquidity consumed once.';
      level.events.push({ at: bar.endTime, type: 'swept', price: extreme });
      swept.push(level);
      setups.push(makeSetup(level, bar, options));
    } else if (level.state === 'SWEPT') {
      level.sweepExtreme = level.side === 'BSL' ? Math.max(level.sweepExtreme!, extreme) : Math.min(level.sweepExtreme!, extreme);
    }
  }
  // A candle taking both sides of one frame cannot establish the trap sequence.
  for (const level of swept) {
    if (swept.some(other => other.timeframe === level.timeframe && other.side !== level.side)) {
      const setup = setups.find(item => item.levelId === level.id)!;
      setup.ambiguous = true;
      invalidate(level, bar.endTime, 'ambiguous-dual-sweep');
    }
  }
}

function checkOwnClose(levels: LiquidityLevel[], timeframe: LiquidityTimeframe, bar: LiquidityCandle, options: NormalizedLiquidityOptions): void {
  for (const level of levels) {
    if (level.timeframe !== timeframe || (level.state !== 'SWEPT' && level.state !== 'TRAP_CONFIRMED') || level.sweptAt! > bar.endTime) continue;
    if (beyond(level, bar.close, options.acceptancePercent)) invalidate(level, bar.endTime, 'own-timeframe-acceptance-through-pool');
    else if (level.state === 'SWEPT' && reclaimed(level, bar.close, options.reclaimPercent)) {
      level.state = 'TRAP_CONFIRMED'; level.confirmedAt = bar.endTime;
      level.reason = 'Swept liquidity reclaimed on a confirmed own-timeframe close.';
      level.events.push({ at: bar.endTime, type: 'trap-confirmed', price: bar.close });
    }
  }
}

function confirm(setup: LiquiditySetup, level: LiquidityLevel, bar: LiquidityCandle, index: number, intraday: LiquidityCandle[], levels: LiquidityLevel[], options: NormalizedLiquidityOptions): void {
  if (setup.status !== 'waiting' || level.state !== 'TRAP_CONFIRMED' || bar.endTime < setup.sweptAt || bar.time < setup.sweepStart || !reclaimed(level, bar.close, options.reclaimPercent)) return;
  setup.confirmedAt = bar.endTime;
  setup.freshUntil = Math.min(setup.expiresAt, bar.endTime + options.maxEntryAgeMinutes * MINUTE);
  setup.status = 'confirmed';
  setup.entryReference = bar.close;
  setup.stopBuffer = Math.max(bar.close * options.stopBufferPercent / 100, (atr(intraday, index, options.atrPeriod) ?? 0) * options.stopBufferAtr);
  setup.stop = setup.direction === 'bullish' ? setup.sweepExtreme - setup.stopBuffer : setup.sweepExtreme + setup.stopBuffer;
  const internal = nearest(levels.filter(item => ['30M', '1H'].includes(item.timeframe)), setup.direction, bar.close);
  const external = nearest(levels.filter(item => ['2H', '4H', 'D'].includes(item.timeframe)), setup.direction, bar.close);
  if (internal) setup.targets.push({ role: 'TP1', levelId: internal.id, timeframe: internal.timeframe, price: targetEdge(internal) });
  if (external) setup.targets.push({ role: 'TP2', levelId: external.id, timeframe: external.timeframe, price: targetEdge(external) });
  setup.biasAtConfirmation = computeBias(levels, bar.close);
  const assigned = new Set([...setup.targets.map(target => target.levelId), ...setup.biasAtConfirmation.contributors.map(item => item.targetLevelId)]);
  const destinations = levels.filter(item => assigned.has(item.id));
  for (const pool of levels) {
    if (pool.state === 'RESTING' && pool.objectiveConsumedAt === null && pool.objectiveAssignedAt === null &&
        destinations.some(target => target.side === pool.side && targetEdge(target) === targetEdge(pool))) pool.objectiveAssignedAt = bar.endTime;
  }
  setup.checklist = [
    { key: 'trap', label: 'Swept pool reclaimed on its own confirmed timeframe', passed: true },
    { key: '15M-reclaim', label: 'Confirmed 15M reclaim close after an observed sweep', passed: true },
    { key: 'stop-layout', label: 'Positive buffered stop beyond the exact observed sweep extreme', passed: setup.stop > 0 && favorable(setup.direction, bar.close, setup.stop) },
    { key: 'bias', label: 'Strict unconflicted higher-timeframe bias aligns', passed: setup.biasAtConfirmation.direction === setup.direction },
    { key: 'internal-target', label: 'Real nearest clean 30M/1H internal TP1', passed: Boolean(internal) },
    { key: 'external-target', label: 'Real nearest clean 2H/4H/D external TP2', passed: Boolean(external) },
    { key: 'target-order', label: 'External objective lies beyond internal objective', passed: Boolean(internal && external && favorable(setup.direction, targetEdge(external), targetEdge(internal))) },
    { key: 'window', label: 'Confirmation occurs inside its original execution session/window', passed: inWindow(bar.endTime, options) && bar.endTime < setup.expiresAt },
    { key: 'coverage', label: 'Uninterrupted 15M observations since sweep', passed: !setup.monitoringGap },
    { key: 'unambiguous', label: 'No same-frame dual sweep ambiguity', passed: !setup.ambiguous },
  ];
  setup.confirmationBlockers = setup.checklist.filter(check => !check.passed).map(check => check.key);
  setup.eligibleAtConfirmation = setup.confirmationBlockers.length === 0;
}

function managementFor(setup: LiquiditySetup, bars: LiquidityCandle[], asOf: number): LiquidityManagement {
  const historical = setup.status !== 'confirmed' || asOf >= setup.expiresAt || setup.exitReasons.length > 0;
  let chosen: LiquidityPivot | null = null;
  let prior: LiquidityPivot | null = null;
  if (setup.confirmedAt !== null) {
    for (let i = 1; i < bars.length - 1; i++) {
      const left = bars[i - 1], pivot = bars[i], right = bars[i + 1];
      if (left.endTime !== pivot.time || pivot.endTime !== right.time) continue;
      const price = setup.direction === 'bullish' ? pivot.low : pivot.high;
      const isPivot = setup.direction === 'bullish' ? price < left.low && price < right.low : price > left.high && price > right.high;
      if (!isPivot) continue;
      const current = { time: pivot.time, confirmedAt: right.endTime, price };
      if (prior && setup.tp1TouchedAt !== null && pivot.time >= setup.tp1TouchedAt && right.endTime > setup.tp1TouchedAt &&
          favorable(setup.direction, price, prior.price) && favorable(setup.direction, price, setup.entryReference!) &&
          (!chosen || favorable(setup.direction, price, chosen.price))) chosen = current;
      prior = current;
    }
  }
  const status = historical ? 'historical-only' : chosen ? 'available' : 'locked';
  const trailingStop = chosen && setup.stopBuffer !== null ? chosen.price + (setup.direction === 'bullish' ? -setup.stopBuffer : setup.stopBuffer) : null;
  return {
    setupId: setup.id, advisoryOnly: true, executed: false, positionKnown: false,
    tp1TouchedAt: setup.tp1TouchedAt, tp2TouchedAt: setup.tp2TouchedAt,
    partial: { status: historical ? 'historical-only' : setup.tp1TouchedAt === null ? 'locked' : 'consider', executed: false, fraction: null },
    breakeven: { status, stop: status === 'available' ? setup.entryReference : null, pivot: chosen, reason: historical ? 'Expired or observed exit; historical guidance only.' : chosen ? 'TP1 touched, followed by a confirmed favorable 15M structural pivot above/below entry.' : 'Locked until TP1 touch plus a later confirmed favorable 15M higher-low/lower-high.' },
    trailing: { status: status === 'available' && !favorable(setup.direction, trailingStop!, setup.entryReference!) ? 'locked' : status, stop: status === 'available' && favorable(setup.direction, trailingStop!, setup.entryReference!) ? trailingStop : null, pivot: chosen, reason: 'Advisory structure-buffer stop only; never changes the original plan or assumes execution.' },
    exitReasons: [...setup.exitReasons],
  };
}

const INTRADAY_TIMEFRAMES = new Set<LiquidityTimeframe>(['30M', '15M', '5M', '3M', '1M']);
const DURATION_MINUTES: Record<LiquidityTimeframe, number> = { MN: 43200, W: 10080, D: 1440, '4H': 240, '3H': 180, '2H': 120, '1H': 60, '30M': 30, '15M': 15, '5M': 5, '3M': 3, '1M': 1 };

function hasTimeframeGaps(bars: LiquidityCandle[], timeframe: LiquidityTimeframe): boolean {
  if (!INTRADAY_TIMEFRAMES.has(timeframe) || bars.length < 2) return false;
  const expectedMs = DURATION_MINUTES[timeframe]! * MINUTE;
  for (let i = 1; i < bars.length; i++) {
    const gap = bars[i].time - bars[i - 1].time;
    if (gap > expectedMs * 1.5) return true;
  }
  return false;
}

function equalLiquidityRows(symbol: string, market: LiquidityMarketInput, higherFrames: Frames, higherLevels: LiquidityLevel[], asOf: number, options: NormalizedLiquidityOptions, higherComplete: boolean): LiquidityEqualRow[] {
  const smallFrames: LiquidityTimeframe[] = ['5M', '3M', '1M'];
  const built = buildMinuteCandleFrames({ oneMinute: market.oneMinute, daily: market.daily }, asOf);
  const frames = built.frames as unknown as Frames;
  const registrations = candidates(frames, options, [], smallFrames);
  const levels: LiquidityLevel[] = [];
  const observations: LiquiditySetup[] = [];
  const closes = new Map<number, { timeframe: LiquidityTimeframe; bar: LiquidityCandle }[]>();
  for (const timeframe of smallFrames) for (const bar of frames[timeframe].confirmedBars) {
    if (!closes.has(bar.endTime)) closes.set(bar.endTime, []);
    closes.get(bar.endTime)!.push({ timeframe, bar });
  }
  let next = 0;
  // These diagnostic pools never feed the nine-frame bias, entries, or targets.
  for (const bar of built.minute) {
    observe(levels, observations, bar, options);
    for (const own of closes.get(bar.endTime) ?? []) checkOwnClose(levels, own.timeframe, own.bar, options);
    while (next < registrations.length && registrations[next].at <= bar.endTime) register(symbol, registrations[next++], levels, options);
  }
  const zone = (level: LiquidityLevel): LiquidityEqualZone => ({ id: level.id, price: level.price,
    zoneLow: level.zoneLow, zoneHigh: level.zoneHigh, pivotCount: level.pivotTimes.length,
    formedAt: level.events.find(event => event.type === 'equal-pivot-clustered')?.at ?? level.updatedAt, updatedAt: level.updatedAt });
  return LIQUIDITY_EQUAL_TIMEFRAMES.map(timeframe => {
    const small = smallFrames.includes(timeframe);
    const bars = (small ? frames : higherFrames)[timeframe].confirmedBars;
    const lastConfirmedAt = bars.at(-1)?.endTime ?? null;
    const expectedClosedThrough = crtExpectedClosedBoundary(timeframe, asOf);
    const enough = bars.length >= options.pivotLeft + options.pivotRight + 1;
    // Per-timeframe completeness: small frames need full genuine 1M coverage;
    // higher frames need enough confirmed bars, at least one verified close,
    // and no gaps in the intraday bar sequence (missing candles can hide sweeps).
    const complete = small ? built.minuteCoverageComplete : enough && lastConfirmedAt != null && !hasTimeframeGaps(bars, timeframe);
    const available = enough && complete && (lastConfirmedAt ?? 0) >= expectedClosedThrough;
    const own = (small ? levels : higherLevels).filter(level => level.timeframe === timeframe);
    const resting = (level: LiquidityLevel) => level.state === 'RESTING' && level.objectiveConsumedAt === null;
    const equalHighs = own.filter(level => level.kind === 'EQH');
    const equalLows = own.filter(level => level.kind === 'EQL');
    return { timeframe, available, confirmedBarCount: bars.length, lastConfirmedAt, expectedClosedThrough,
      reason: !enough ? 'Insufficient completed candles to confirm pivots and displacement.'
        : !complete ? `${small ? 'Genuine 1M' : 'Higher-timeframe'} history has missing or incomplete observations; current pools cannot be verified.`
        : !available ? 'Awaiting the latest verified timeframe close.' : 'Confirmed closed-candle pools in the supplied history; not a live unswept guarantee.',
      equalHighs: equalHighs.filter(resting).map(zone), equalLows: equalLows.filter(resting).map(zone),
      retiredHighCount: equalHighs.filter(level => !resting(level)).length,
      retiredLowCount: equalLows.filter(level => !resting(level)).length,
      chartCandles: bars.slice(-50).map(bar => ({ time: bar.time, endTime: bar.endTime, open: bar.open, high: bar.high, low: bar.low, close: bar.close, complete: true })),
      chartCoverage: { total: bars.length, returned: Math.min(50, bars.length), from: bars[0]?.time ?? null, to: bars.at(-1)?.time ?? null, extendedForZones: false } };
  });
}

function analyzeMarket(symbol: string, market: LiquidityMarketInput, asOf: number, options: NormalizedLiquidityOptions) {
  let nonPositive = 0;
  const positiveOnly = (bars: LiquidityOHLC[] | undefined) => Array.isArray(bars) ? bars.filter(bar => {
    if (bar && typeof bar.low === 'number' && bar.low <= 0) { nonPositive++; return false; }
    return true;
  }) : bars;
  const built = buildCandleFrames({ daily: positiveOnly(market.daily), intraday: positiveOnly(market.intraday) }, asOf) as unknown as { frames: Frames; daily: LiquidityCandle[]; intraday: LiquidityCandle[]; limitations: string[] };
  if (nonPositive) built.limitations.push(`Excluded ${nonPositive} candles with non-positive prices.`);
  const { frames, intraday } = built;
  const byDay = new Map<number, LiquidityCandle[]>();
  for (const bar of intraday) {
    const day = dayOf(bar.time);
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day)!.push(bar);
  }
  const unobserved: UnobservedSession[] = frames.D.confirmedBars.flatMap(bar => {
    const parts = byDay.get(dayOf(bar.time)) ?? [];
    const knownHigh = parts.length ? Math.max(...parts.map(part => part.high)) : -Infinity;
    const knownLow = parts.length ? Math.min(...parts.map(part => part.low)) : Infinity;
    const hiddenHigh = bar.high > knownHigh, hiddenLow = bar.low < knownLow;
    return hiddenHigh || hiddenLow ? [{ bar, hiddenHigh, hiddenLow, reason: parts.length < 25 ? 'unobserved-incomplete-session-crossing' : 'inconsistent-daily-intraday-crossing' }] : [];
  });
  const uncertainByClose = new Map(unobserved.map(session => [session.bar.endTime, session]));
  const levels: LiquidityLevel[] = [];
  const setups: LiquiditySetup[] = [];
  const registrations = candidates(frames, options, unobserved);
  const events = LIQUIDITY_TIMEFRAMES.flatMap(timeframe => frames[timeframe].confirmedBars.map(bar => ({ at: bar.endTime, timeframe, bar })));
  events.sort((a, b) => a.at - b.at || LIQUIDITY_TIMEFRAMES.indexOf(a.timeframe) - LIQUIDITY_TIMEFRAMES.indexOf(b.timeframe));
  const intradayIndex = new Map(intraday.map((bar, index) => [bar.endTime, index]));
  let eventIndex = 0, candidateIndex = 0;
  let previous15M: LiquidityCandle | null = null;
  while (eventIndex < events.length) {
    const at = events[eventIndex].at;
    const batch: typeof events = [];
    while (eventIndex < events.length && events[eventIndex].at === at) batch.push(events[eventIndex++]);
    const execution = batch.find(event => event.timeframe === '15M')?.bar;
    const daily = batch.find(event => event.timeframe === 'D')?.bar;
    if (execution) {
      for (const setup of setups) {
        if (setup.status === 'expired' || setup.status === 'invalidated') continue;
        if (execution.endTime > setup.expiresAt) { setup.status = 'expired'; continue; }
        if (execution.time < setup.sweepStart) continue;
        if (previous15M && previous15M.endTime !== execution.time) setup.monitoringGap = true;
        if (setup.status === 'waiting') {
          setup.sweepExtreme = setup.direction === 'bullish' ? Math.min(setup.sweepExtreme, execution.low) : Math.max(setup.sweepExtreme, execution.high);
        } else if (execution.time >= setup.confirmedAt!) {
          if (setup.monitoringGap && !setup.exitReasons.includes('missing-post-confirmation-observations')) setup.exitReasons.push('missing-post-confirmation-observations');
          const stopHit = setup.direction === 'bullish' ? execution.low <= setup.stop! : execution.high >= setup.stop!;
          const tp1 = setup.targets.find(target => target.role === 'TP1');
          const tp2 = setup.targets.find(target => target.role === 'TP2');
          const touched = (target: LiquidityTarget) => setup.direction === 'bullish' ? execution.high >= target.price : execution.low <= target.price;
          if (tp1 && touched(tp1) && setup.tp1TouchedAt === null) setup.tp1TouchedAt = at;
          if (tp2 && touched(tp2) && setup.tp2TouchedAt === null) { setup.tp2TouchedAt = at; setup.exitReasons.push('external-TP2-observed'); }
          if (stopHit) { setup.status = 'invalidated'; setup.exitReasons.push('planned-stop-observed'); }
          if (stopHit && (tp1 && touched(tp1) || tp2 && touched(tp2))) setup.exitReasons.push('stop-target-order-unknown');
        }
      }
      observe(levels, setups, execution, options);
      previous15M = execution;
    }
    if (daily) {
      // Daily OHLC can observe calendar pools, but cannot invent missing 15M/1H
      // trap chronology. Retire crossed intraday pools when that path is unknown.
      observe(levels.filter(level => DURATIONS[level.timeframe] === undefined), setups, daily, options);
    }
    for (const event of batch) checkOwnClose(levels, event.timeframe, event.bar, options);
    while (candidateIndex < registrations.length && registrations[candidateIndex].at <= at) register(symbol, registrations[candidateIndex++], levels, options);
    const uncertain = uncertainByClose.get(at);
    if (uncertain) {
      for (const level of levels) {
        if (DURATIONS[level.timeframe] === undefined || level.state === 'INVALIDATED' || level.registeredAt > at) continue;
        const extreme = level.side === 'BSL' ? uncertain.bar.high : uncertain.bar.low;
        const hidden = level.side === 'BSL' ? uncertain.hiddenHigh : uncertain.hiddenLow;
        if (hidden && beyond(level, extreme)) invalidate(level, at, uncertain.reason);
      }
    }
    for (const setup of setups) {
      const level = levels.find(item => item.id === setup.levelId)!;
      if (level.state === 'INVALIDATED' && setup.status !== 'expired' && setup.status !== 'invalidated') {
        setup.status = 'invalidated'; setup.exitReasons.push(level.reason);
      }
      if (execution) confirm(setup, level, execution, intradayIndex.get(at)!, intraday, levels, options);
    }
  }
  const last = intraday.at(-1);
  const lastPrice = last?.close ?? frames.D.confirmedBars.at(-1)?.close ?? null;
  const lastBarTime = last?.endTime ?? null;
  const currentDay = dayOf(asOf);
  const expected = Math.max(0, Math.min(25, Math.floor((Math.min(asOf, currentDay + 930 * MINUTE) - currentDay - 555 * MINUTE) / (15 * MINUTE))));
  const present = intraday.filter(bar => dayOf(bar.time) === currentDay).length;
  const missingCurrentSessionBars = Math.max(0, expected - present);
  const stale = lastBarTime === null || dayOf(lastBarTime - 1) !== currentDay || asOf - lastBarTime > options.maxFreshnessMinutes * MINUTE;
  const bias = computeBias(levels, lastPrice ?? 0);
  const dataQuality = { status: !last ? 'empty' : stale ? 'stale' : missingCurrentSessionBars > 0 ? 'partial' : 'ready', stale, missingCurrentSessionBars, lastClosed15MAt: lastBarTime, calendarVerified: false };
  for (const setup of setups) {
    if (asOf >= setup.expiresAt && setup.status !== 'invalidated') setup.status = 'expired';
    const blockers = [...setup.confirmationBlockers];
    if (setup.status !== 'confirmed') blockers.push(setup.status === 'waiting' ? 'waiting-for-confirmed-15M-reclaim' : setup.status);
    if (stale) blockers.push('stale-15M-data');
    if (setup.freshUntil !== null && asOf > setup.freshUntil) blockers.push('stale-confirmation');
    if (missingCurrentSessionBars > 0) blockers.push('missing-current-session-data');
    if (!inWindow(asOf, options)) blockers.push('outside-execution-window');
    if (bias.direction !== setup.direction) blockers.push('current-bias-not-aligned');
    if (setup.tp1TouchedAt !== null) blockers.push('TP1-already-observed');
    blockers.push(...setup.exitReasons);
    setup.blockers = [...new Set(blockers)];
    setup.eligible = setup.eligibleAtConfirmation && setup.blockers.length === 0;
  }
  const eligible = setups.filter(setup => setup.eligible).sort((a, b) => b.confirmedAt! - a.confirmedAt!)[0];
  return {
    symbol, asOf, lastPrice, lastBarTime, dataQuality, bias,
    equalLiquidity: equalLiquidityRows(symbol, market, frames, levels, asOf, options,
      missingCurrentSessionBars === 0 && nonPositive === 0 && !built.limitations.some(note =>
        /^(Intraday coverage |Daily\/intraday OHLC disagree|(?:daily|intraday): (?:ignored |excluded \d+ conflicting|expected an array))/.test(note))),
    frames: LIQUIDITY_TIMEFRAMES.map(timeframe => {
      const own = levels.filter(level => level.timeframe === timeframe);
      const resting = own.filter(level => level.state === 'RESTING' && level.objectiveConsumedAt === null);
      const nearestBSL = lastPrice === null ? undefined : nearest(own, 'bullish', lastPrice);
      const nearestSSL = lastPrice === null ? undefined : nearest(own, 'bearish', lastPrice);
      const bullish = own.some(level => level.state === 'TRAP_CONFIRMED' && level.side === 'SSL') && Boolean(nearestBSL);
      const bearish = own.some(level => level.state === 'TRAP_CONFIRMED' && level.side === 'BSL') && Boolean(nearestSSL);
      const coordinate = (level: LiquidityLevel | undefined) => level ? { levelId: level.id, price: targetEdge(level), kind: level.kind } : null;
      return { ...frames[timeframe], state: resting.length ? 'ACTIVE' : own.length ? 'DEPLETED' : 'NO_LIQUIDITY',
        bias: bullish && bearish ? 'conflicted' : bullish ? 'bullish' : bearish ? 'bearish' : 'neutral',
        nearestBSL: coordinate(nearestBSL), nearestSSL: coordinate(nearestSSL),
        liquidityStatus: own.some(level => level.state === 'SWEPT') ? 'SWEPT'
          : own.some(level => level.state === 'TRAP_CONFIRMED') ? 'TRAP' : resting.length ? 'RESTING' : own.length ? 'DEPLETED' : 'NO LIQ',
        restingBSL: resting.filter(level => level.side === 'BSL').length, restingSSL: resting.filter(level => level.side === 'SSL').length, levelIds: own.map(level => level.id) };
    }),
    levels, setups: setups.sort((a, b) => b.sweptAt - a.sweptAt || a.id.localeCompare(b.id)),
    decision: { action: eligible ? eligible.direction === 'bullish' ? 'BUY' : 'SELL' : 'WAIT', setupId: eligible?.id ?? null, reasons: eligible ? ['All causal liquidity gates passed; analytical plan, not an executed trade.'] : [...new Set(setups.flatMap(setup => setup.blockers))].slice(0, 20).concat(setups.length ? [] : ['No eligible observed sweep and confirmed reclaim.']) },
    management: setups.filter(setup => setup.confirmedAt !== null).map(setup => managementFor(setup, intraday, asOf)),
    candles: intraday, limitations: built.limitations,
  };
}

export function analyzeLiquidityMarkets(markets: Record<string, LiquidityMarketInput>, asOf: number = Date.now(), options: LiquidityOptions = {}) {
  if (!Number.isFinite(asOf) || asOf < 0 || asOf > 8.64e15) throw new RangeError('asOf must be a finite epoch-millisecond timestamp.');
  if (!markets || typeof markets !== 'object' || Array.isArray(markets)) throw new TypeError('markets must be an object keyed by symbol.');
  const defaults = normalizeLiquidityOptions(options);
  const scheduleOpen = inWindow(asOf, { ...defaults, entryStart: '09:15', entryEnd: '15:30' });
  return {
    schemaVersion: 1, asOf, timeZone: 'Asia/Kolkata',
    session: { open: '09:15', close: '15:30', entryStart: defaults.entryStart, entryEnd: defaults.entryEnd, scheduleOpen, executionWindowOpen: inWindow(asOf, defaults), isOpen: scheduleOpen ? null : false, calendarVerified: false },
    defaults, limitations: [...LIMITATIONS],
    markets: Object.fromEntries(Object.entries(markets).map(([symbol, market]) => [symbol, analyzeMarket(symbol, market ?? {}, asOf, defaults)])),
  };
}

export type LiquidityAnalysis = ReturnType<typeof analyzeLiquidityMarkets>;
export type LiquidityMarketAnalysis = ReturnType<typeof analyzeMarket>;

export function parseManualOHLC(text: string): { candles: LiquidityOHLC[]; errors: { line: number; message: string }[] } {
  if (typeof text !== 'string') throw new TypeError('Manual OHLC must be text.');
  const candles: LiquidityOHLC[] = [];
  const errors: { line: number; message: string }[] = [];
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || /^(time|timestamp|date)[,\s]/i.test(line)) continue;
    const values = line.split(/[,\s]+/);
    if (values.length !== 5 || values.some(value => !value)) { errors.push({ line: index + 1, message: 'Expected timestamp,open,high,low,close (seconds or ISO with explicit timezone).' }); continue; }
    const time = /^\d+(\.\d+)?$/.test(values[0]) ? Number(values[0]) : /(?:Z|[+-]\d{2}:\d{2})$/.test(values[0]) ? Date.parse(values[0]) / 1000 : NaN;
    const [open, high, low, close] = values.slice(1).map(Number);
    if (![time, open, high, low, close].every(Number.isFinite) || time < 0 || time * 1000 > 8.64e15 || time > 100_000_000_000 || low <= 0 || low > high || open < low || open > high || close < low || close > high) {
      errors.push({ line: index + 1, message: 'Invalid OHLC or timestamp. Use positive prices and epoch seconds, not milliseconds.' }); continue;
    }
    candles.push({ time, open, high, low, close });
  }
  return { candles, errors };
}
