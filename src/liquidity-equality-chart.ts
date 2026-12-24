import type { LiquidityEqualRow, LiquidityCandle } from '../shared/liquidityEngine';
import type { Source } from './liquidity-view';

const minute = 60_000;
const day = 24 * 60 * minute;

export function formatLiquidityEqualityTime(timestamp: number | null | undefined, timeframe?: string, abbreviated = true): string {
  if (timestamp == null || !Number.isFinite(timestamp) || timestamp < 0 || timestamp > 8.64e15) return 'Unavailable';
  const date = new Date(timestamp);
  if (timeframe === 'MN') {
    return new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', month: 'short', year: 'numeric' }).format(date);
  }
  const parts = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(date);
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? '';
  return `${get('day')} ${get('month')} ${get('year')} ${get('hour')}:${get('minute')} IST`;
}

export function normalizeEqualityChartCandles(candles: LiquidityCandle[] | undefined, asOf: number): { time: number; endTime: number; open: number; high: number; low: number; close: number }[] {
  if (!Array.isArray(candles) || !Number.isFinite(asOf) || asOf < 0 || asOf > 8.64e15) return [];
  const seen = new Set<number>();
  const valid: { time: number; endTime: number; open: number; high: number; low: number; close: number }[] = [];
  for (const raw of candles) {
    if (!raw || typeof raw !== 'object') continue;
    const { time, endTime, open, high, low, close, complete } = raw as LiquidityCandle;
    if (typeof time !== 'number' || !Number.isFinite(time) || time <= 0 || time % 1000 !== 0 || time > 8.64e15) continue;
    if (typeof endTime !== 'number' || !Number.isFinite(endTime) || endTime <= time) continue;
    if ([open, high, low, close].some(v => typeof v !== 'number' || !Number.isFinite(v) || v <= 0)) continue;
    if (low > high || open < low || open > high || close < low || close > high) continue;
    if (complete !== true) continue;
    if (time > asOf || endTime > asOf) continue;
    const barTime = time;
    if (seen.has(barTime)) continue;
    seen.add(barTime);
    valid.push({ time: barTime, endTime, open, high, low, close });
  }
  valid.sort((a, b) => a.time - b.time);
  return valid;
}

export interface ChartZone {
  kind: 'EQH' | 'EQL';
  id: string;
  price: number;
  zoneLow: number;
  zoneHigh: number;
  pivotCount: number;
  formedAt: number;
  updatedAt: number;
  label: string;
  status: 'verified' | 'observed-unverified';
}

export interface ChartMarker {
  time: number;
  price: number;
  label: string;
}

export interface ChartModel {
  evidenceOnly: boolean;
  verifiedZoneCount: number;
  zones: ChartZone[];
  markers: ChartMarker[];
  candles: { time: number; endTime: number; open: number; high: number; low: number; close: number }[];
}

export function liquidityEqualityChartModel(row: LiquidityEqualRow | undefined, context: { source: Source; asOf: number; now: number; stale: boolean }, side: 'both' | 'eqh' | 'eql' = 'both'): ChartModel {
  const asOf = context.asOf;
  const now = context.now;
  const stale = context.stale;
  const source = context.source;
  const snapshotValid = typeof asOf === 'number' && Number.isFinite(asOf) && asOf >= 0 && asOf <= 8.64e15 && asOf <= now;
  const effectiveAsOf = row ? Math.min(asOf, row.lastConfirmedAt ?? Infinity) : asOf;
  const candles = normalizeEqualityChartCandles(row?.chartCandles, snapshotValid ? effectiveAsOf : NaN);

  const candleEndByTime = new Map<number, number>();
  for (const c of candles) candleEndByTime.set(c.time, c.endTime);

  const sideNorm = (side ?? 'both').toLowerCase() as 'both' | 'eqh' | 'eql';
  const highs = sideNorm === 'both' || sideNorm === 'eqh' ? (row?.equalHighs ?? []) : [];
  const lows = sideNorm === 'both' || sideNorm === 'eql' ? (row?.equalLows ?? []) : [];

  const allZones = [...highs.map(z => ({ ...z, kind: 'EQH' as const })), ...lows.map(z => ({ ...z, kind: 'EQL' as const }))];

  // Dedup zones by ID; duplicates make the evidence unsafe to certify
  const seenIds = new Set<string>();
  const dedupedZones: typeof allZones = [];
  let duplicateIds = false;
  for (const z of allZones) {
    if (seenIds.has(z.id)) { duplicateIds = true; continue; }
    seenIds.add(z.id);
    dedupedZones.push(z);
  }

  // Zones with future formedAt or updatedAt cannot be certified
  const hasFutureZone = dedupedZones.some(z => z.formedAt > asOf || z.updatedAt > asOf);

  const isUnverified = !row || !snapshotValid || stale || row.available !== true || row.lastConfirmedAt == null || row.lastConfirmedAt > asOf || (source === 'FYERS' && now > asOf);
  const evidenceOnly = isUnverified || duplicateIds || hasFutureZone;

  const zones: ChartZone[] = dedupedZones.map(zone => ({
    kind: zone.kind,
    id: zone.id,
    price: zone.price,
    zoneLow: zone.zoneLow,
    zoneHigh: zone.zoneHigh,
    pivotCount: zone.pivotCount,
    formedAt: zone.formedAt,
    updatedAt: zone.updatedAt,
    label: `${zone.kind} ${new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(zone.price)}`,
    status: evidenceOnly || duplicateIds || hasFutureZone ? 'observed-unverified' : 'verified',
  }));

  // Pivot markers use distinct original pivots, not confirmation closes or future bars.
  // A pivot time must map to a candle whose endTime is at or before the zone's formedAt.
  const pivotTimes = new Set<number>();
  const markers: ChartMarker[] = [];
  for (const zone of dedupedZones) {
    const times = Array.isArray(zone.pivotTimes) ? zone.pivotTimes : [];
    for (const t of times) {
      if (typeof t !== 'number' || !Number.isFinite(t) || t <= 0 || t > asOf || pivotTimes.has(t)) continue;
      const candleEnd = candleEndByTime.get(t);
      if (candleEnd == null || candleEnd > zone.formedAt) continue;
      pivotTimes.add(t);
      markers.push({ time: t, price: zone.price, label: `${zone.kind === 'EQH' ? 'Equal high pivot' : 'Equal low pivot'}${evidenceOnly || duplicateIds || hasFutureZone ? ' (observed-unverified)' : ''}` });
    }
  }
  markers.sort((a, b) => a.time - b.time);

  const verifiedZoneCount = evidenceOnly || duplicateIds || hasFutureZone ? 0 : zones.filter(z => z.status === 'verified').length;

  return { evidenceOnly, verifiedZoneCount, zones, markers, candles };
}
