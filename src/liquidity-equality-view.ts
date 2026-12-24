import { LIQUIDITY_EQUAL_TIMEFRAMES, type LiquidityEqualRow, type LiquidityEqualZone } from '../shared/liquidityEngine.ts';
import { crtExpectedClosedBoundary } from '../shared/crt-engine.mjs';
import type { Source } from './liquidity-view';

const labels: Record<string, string> = { MN: 'Monthly', W: 'Weekly', D: 'Daily' };
const timestamp = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 8.64e15;
const count = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;

export function buildLiquidityEqualityRows(rows: LiquidityEqualRow[] = [], context: {
  source: Source; asOf: number | null; now: number; stale: boolean;
}) {
  const snapshotValid = timestamp(context.asOf) && (context.source !== 'FYERS' || timestamp(context.now) && context.asOf <= context.now);
  const observedAt = snapshotValid ? context.asOf! : -1;
  return LIQUIDITY_EQUAL_TIMEFRAMES.map(timeframe => {
    const matches = Array.isArray(rows) ? rows.filter(item => item?.timeframe === timeframe) : [];
    const row = matches[0];
    const lastConfirmedAt = timestamp(row?.lastConfirmedAt) && row.lastConfirmedAt <= observedAt ? row.lastConfirmedAt : null;
    const confirmedBarCount = count(row?.confirmedBarCount) ? row.confirmedBarCount : null;
    const expectedClosedThrough = timestamp(row?.expectedClosedThrough) && row.expectedClosedThrough <= observedAt ? row.expectedClosedThrough : null;
    const retiredHighCount = count(row?.retiredHighCount) ? row.retiredHighCount : null;
    const retiredLowCount = count(row?.retiredLowCount) ? row.retiredLowCount : null;
    const validZone = (zone: LiquidityEqualZone) => !!zone && typeof zone.id === 'string' && zone.id.trim().length > 0
      && Number.isFinite(zone.price) && Number.isFinite(zone.zoneLow) && Number.isFinite(zone.zoneHigh)
      && zone.zoneLow > 0 && zone.zoneLow <= zone.price && zone.price <= zone.zoneHigh
      && count(zone.pivotCount) && zone.pivotCount >= 2 && timestamp(zone.formedAt) && timestamp(zone.updatedAt)
      && zone.formedAt <= zone.updatedAt && lastConfirmedAt != null && zone.updatedAt <= lastConfirmedAt;
    const equalHighs = Array.isArray(row?.equalHighs) ? row.equalHighs.filter(validZone) : [];
    const equalLows = Array.isArray(row?.equalLows) ? row.equalLows.filter(validZone) : [];
    const zonesValid = Array.isArray(row?.equalHighs) && Array.isArray(row?.equalLows)
      && equalHighs.length === row.equalHighs.length && equalLows.length === row.equalLows.length;
    const requiredClose = context.source === 'FYERS' ? crtExpectedClosedBoundary(timeframe, context.now) : 0;
    const reason = !row ? 'Timeframe history was not supplied.'
      : matches.length !== 1 ? 'Duplicate timeframe rows; source evidence is ambiguous.'
      : !snapshotValid ? 'Snapshot timestamp is unavailable, malformed or in the future.'
      : context.stale ? 'Cached / stale history; presence and absence are unverified.'
      : row.available !== true ? typeof row.reason === 'string' && row.reason || 'Timeframe source history is unavailable.'
      : lastConfirmedAt == null ? 'No valid confirmed source close is available.'
      : confirmedBarCount == null || confirmedBarCount < 1 || expectedClosedThrough == null || retiredHighCount == null || retiredLowCount == null
        ? 'History counts or close-boundary metadata are missing or malformed.'
      : requiredClose > lastConfirmedAt ? 'A new source close is due; waiting for verified closed-candle history.'
      : expectedClosedThrough > lastConfirmedAt ? 'The expected source close is not yet verified.'
      : !zonesValid ? 'Some zone evidence is unconfirmed or malformed; presence and absence are unverified.'
      : '';
    const verified = !reason;
    const sideLabel = (count: number) => !verified ? count ? `${count} observed ${count === 1 ? 'zone' : 'zones'} / unverified` : 'Unknown / not verified'
      : count ? `${count} resting ${count === 1 ? 'zone' : 'zones'}` : 'None detected in supplied history';
    return {
      timeframe, label: labels[timeframe] ?? timeframe, state: verified ? 'verified' : 'unverified',
      statusLabel: verified ? 'Verified history' : 'Unverified',
      highLabel: sideLabel(equalHighs.length), lowLabel: sideLabel(equalLows.length), equalHighs, equalLows,
      reason: reason || (typeof row?.reason === 'string' && row.reason) || 'Closed source history verified.',
      confirmedBarCount, lastConfirmedAt, expectedClosedThrough, retiredHighCount, retiredLowCount,
    };
  });
}
