import { crtLiveSlot, crtExpectedClosedBoundary, crtFormationDirection } from './crt-engine.mjs';
import { classifyCrtPair } from './crt-pair-engine.mjs';

export const CRT_PAIR_LIVE_SYMBOLS = ['NSE:NIFTY50-INDEX', 'NSE:NIFTYBANK-INDEX', 'BSE:SENSEX-INDEX'];
const MINUTE = 60000;
const finite = value => typeof value === 'number' && Number.isFinite(value);
const requiredThrough = now => crtLiveSlot('1M', now) ? Math.ceil(now / MINUTE) * MINUTE : crtExpectedClosedBoundary('1M', now);
const fingerprint = range => JSON.stringify([range.id, range.direction, range.target, range.confirmedAt]);
const hit = (range, sample) => range.direction === 'bullish' ? sample.high >= range.target : sample.low <= range.target;

export function createCrtPairLiveState() {
  return { state: 'connecting', generation: 0, ticks: {}, observations: {}, completed: {}, requiredThrough: {} };
}

export function setCrtPairStreamState(previous, status, now) {
  if (!['live', 'connecting', 'reconnecting', 'unavailable', 'disconnected'].includes(status)) status = 'unavailable';
  const changed = (status === 'live') !== (previous.state === 'live');
  return { ...previous, state: status, generation: previous.generation + Number(changed),
    requiredThrough: changed ? Object.fromEntries(CRT_PAIR_LIVE_SYMBOLS.map(symbol => [symbol, Math.max(previous.requiredThrough[symbol] ?? 0, requiredThrough(now))])) : previous.requiredThrough };
}

export function reconcileCrtPairLive(previous, base) {
  if (!base?.markets) return previous;
  let completed = previous.completed;
  for (const symbol of CRT_PAIR_LIVE_SYMBOLS) for (const frame of base.markets[symbol]?.timeframes ?? []) for (const range of frame.activeRanges ?? []) {
    if (range.status !== 'active' || !finite(range.target) || !finite(range.confirmedAt)) continue;
    const key = fingerprint(range);
    if (completed[key]) continue;
    const sample = (previous.observations[symbol] ?? []).find(item => item.time >= range.confirmedAt && hit(range, item));
    if (!sample) continue;
    if (completed === previous.completed) completed = { ...completed };
    completed[key] = { rangeId: range.id, timeframe: frame.timeframe, symbol, observedAt: range.direction === 'bullish' ? sample.highAt : sample.lowAt,
      price: range.direction === 'bullish' ? sample.high : sample.low, threshold: range.target,
      provenance: 'Actual regular-session FYERS quote at or beyond objective; not an order fill or inferred first-touch time.' };
  }
  return completed === previous.completed ? previous : { ...previous, completed };
}

export function observeCrtPairQuote(previous, quote, receivedAt, update = true, base) {
  if (!quote || !CRT_PAIR_LIVE_SYMBOLS.includes(quote.symbol) || !finite(quote.price) || quote.price <= 0) return previous;
  const timestamp = finite(quote.timestamp) ? quote.timestamp : 0;
  const prior = previous.ticks[quote.symbol];
  if (prior && (prior.timestamp > timestamp || !update && prior.update)) return previous;
  const verified = update && previous.state === 'live' && timestamp > 0 && timestamp <= receivedAt + 5000 && receivedAt - timestamp < 15000;
  if (update && !verified) return previous;
  const ticks = { ...previous.ticks, [quote.symbol]: { symbol: quote.symbol, price: quote.price, timestamp, receivedAt,
    update: verified, generation: previous.generation } };
  let next = { ...previous, ticks };
  if (!verified || !crtLiveSlot('1M', timestamp)) return next;
  if (prior?.update && prior.generation === previous.generation && receivedAt - prior.receivedAt >= 15000) {
    next.requiredThrough = { ...previous.requiredThrough, [quote.symbol]: Math.max(previous.requiredThrough[quote.symbol] ?? 0, requiredThrough(receivedAt)) };
  }
  const start = Math.floor(timestamp / MINUTE) * MINUTE;
  const samples = (previous.observations[quote.symbol] ?? []).filter(item => item.time >= start - 90 * MINUTE);
  const current = samples.find(item => item.time === start);
  const sample = current ? { ...current, high: Math.max(current.high, quote.price), low: Math.min(current.low, quote.price), close: quote.price,
    lastAt: timestamp, highAt: quote.price > current.high ? timestamp : current.highAt, lowAt: quote.price < current.low ? timestamp : current.lowAt }
    : { time: start, endTime: start + MINUTE, open: quote.price, high: quote.price, low: quote.price, close: quote.price,
      firstAt: timestamp, lastAt: timestamp, highAt: timestamp, lowAt: timestamp };
  next.observations = { ...previous.observations, [quote.symbol]: [...samples.filter(item => item !== current), sample].sort((a, b) => a.time - b.time).slice(-91) };
  return reconcileCrtPairLive(next, base);
}

function fresh(tick, state, now) {
  return Boolean(tick?.update && state.state === 'live' && tick.generation === state.generation && now >= tick.receivedAt - 5000
    && now - tick.receivedAt < 15000 && tick.timestamp <= now + 5000 && now - tick.timestamp < 15000);
}

function formingBars(frame, samples) {
  const groups = new Map();
  const closed = frame.lastConfirmedAt ?? 0;
  for (const sample of samples) {
    const slot = crtLiveSlot(frame.timeframe, sample.firstAt);
    if (!slot || slot.endTime <= closed) continue;
    if (frame.developing?.time === slot.time && sample.lastAt < (frame.developing.observedThrough ?? 0)) continue;
    let bar = groups.get(slot.time);
    if (!bar) {
      const history = frame.developing?.time === slot.time ? frame.developing : null;
      bar = { time: slot.time, endTime: slot.endTime, open: history?.open ?? sample.open, high: history?.high ?? sample.high,
        low: history?.low ?? sample.low, close: sample.close, complete: false, livePartial: true, source: 'observed-live-ticks',
        firstObservedAt: sample.firstAt, lastObservedAt: sample.lastAt };
      groups.set(slot.time, bar);
    }
    bar.high = Math.max(bar.high, sample.high); bar.low = Math.min(bar.low, sample.low); bar.close = sample.close;
    bar.lastObservedAt = sample.lastAt;
  }
  return [...groups.values()].sort((a, b) => a.time - b.time).slice(-4);
}

export function projectCrtPairLive(base, state, now) {
  if (!base?.markets) return base;
  const regularSession = Boolean(crtLiveSlot('1M', now));
  const markets = {};
  for (const [symbol, market] of Object.entries(base.markets)) {
    const tick = state.ticks[symbol], isFresh = fresh(tick, state, now);
    const minuteFrame = market.timeframes.find(frame => frame.timeframe === '1M');
    const reconciled = minuteFrame?.sourceAvailable !== false && (minuteFrame?.lastConfirmedAt ?? 0) >= (state.requiredThrough[symbol] ?? 0);
    const status = !regularSession ? 'session-closed' : !isFresh ? tick?.update ? 'stale' : 'waiting' : !reconciled ? 'reconciling' : 'live';
    const timeframes = market.timeframes.map(frame => {
      const retired = [], active = [];
      for (const range of frame.activeRanges ?? []) {
        const completion = state.completed[fingerprint(range)];
        if (completion) retired.push({ ...range, status: 'completed', retiredAt: completion.observedAt, retirementObservedAt: completion.observedAt,
          retirementReason: 'live-quote-objective-observed', retirementPrecision: 'observed live quote; not first-touch or fill',
          retirementWindow: { start: completion.observedAt, end: completion.observedAt }, liveObservation: completion });
        else active.push(range);
      }
      const expectedClose = crtExpectedClosedBoundary(frame.timeframe, now);
      const closePending = expectedClose > (frame.lastConfirmedAt ?? 0);
      const invalidationPending = Boolean(regularSession && isFresh && active.some(range =>
        range.direction === 'bullish' ? tick.price < range.boundary : tick.price > range.boundary));
      const partials = regularSession && isFresh ? formingBars(frame, state.observations[symbol] ?? []) : [];
      const developing = partials.at(-1) ?? frame.developing;
      const reference = (frame.chartCandles ?? frame.confirmedBars ?? []).at(-1);
      const candidate = developing?.livePartial && developing.endTime > now && !closePending
        ? crtFormationDirection(reference, developing) : null;
      const reason = closePending ? `${frame.timeframe} close is awaiting verified FYERS candle data.`
        : regularSession && !isFresh ? 'Fresh actual index ticks are not verified.'
        : !reconciled ? 'Closed 1M history has not yet covered the connection or observation gap.' : '';
      return { ...frame, activeRanges: active, retiredRanges: [...retired, ...(frame.retiredRanges ?? [])].slice(0, 12),
        retiredRangeCount: (frame.retiredRangeCount ?? frame.retiredRanges?.length ?? 0) + retired.length,
        available: frame.available === true && !closePending && reconciled && (!regularSession || isFresh),
        developing, observedCandles: partials,
        live: { status, price: tick?.price ?? null, timestamp: tick?.timestamp ?? null, fresh: isFresh && regularSession,
          reconciled, closePending, expectedClose, invalidationPending, candidateDirection: candidate,
          reason, partialObservation: Boolean(partials.length),
          completedObservations: Object.values(state.completed).filter(item => item.symbol === symbol && item.timeframe === frame.timeframe
            && ((frame.activeRanges ?? []).some(range => range.id === item.rangeId) || (frame.retiredRanges ?? []).some(range => range.id === item.rangeId && range.status === 'completed')))
            .sort((a, b) => a.observedAt - b.observedAt).slice(-12) } };
    });
    const byTimeframe = Object.fromEntries(timeframes.map(frame => [frame.timeframe, frame]));
    const pairs = market.pairs.map(pair => {
      const high = byTimeframe[pair.higher], low = byTimeframe[pair.lower];
      const result = classifyCrtPair(high, low);
      const warning = high?.live.invalidationPending || low?.live.invalidationPending
        ? 'Live price crossed an invalidation boundary; the source timeframe close is still required.' : null;
      if (result.state === 'UNAVAILABLE') {
        result.reason = [high?.live.reason, low?.live.reason, result.reason].filter(Boolean).join(' ');
        if (high?.live.closePending || low?.live.closePending) result.label = 'Awaiting verified candle close';
        else if (regularSession && !reconciled) result.label = 'Reconciling live observations';
        else if (regularSession && !isFresh) result.label = 'Live feed not verified';
      }
      return { ...pair, ...result, liveWarning: warning };
    });
    markets[symbol] = { ...market, timeframes, pairs, activeRanges: timeframes.flatMap(frame => frame.activeRanges),
      live: { status, price: tick?.price ?? null, timestamp: tick?.timestamp ?? null, receivedAt: tick?.receivedAt ?? null,
        fresh: isFresh && regularSession, reconciled, historyRequiredThrough: state.requiredThrough[symbol] ?? 0 } };
  }
  return { ...base, markets, data: { ...base.data, mode: 'live-observations-and-verified-closed-candles',
    live: { transport: state.state, generation: state.generation, projectedAt: now, regularSession,
      label: 'Tick observations update prices, target completions and partial candles; only verified closed FYERS candles confirm new CRTs or close-based invalidation.' } } };
}
