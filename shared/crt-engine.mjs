// Pure replay analytics. OHLC timestamps are bar opens in seconds on input;
// every timestamp in the JSON result is milliseconds. No orders or fills.
const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const IST = 330 * MINUTE;
const OPEN = 555;
const CLOSE = 930;
const TIMEFRAMES = ['MN', 'W', 'D', '4H', '3H', '2H', '1H', '30M', '15M'];
const DURATIONS = { '4H': 240, '3H': 180, '2H': 120, '1H': 60, '30M': 30, '15M': 15 };
const WEIGHTS = { MN: 6, W: 5, D: 4, '2H': 3, '1H': 2, '30M': 1 };
const INTERMEDIATE = ['4H', '3H', '2H', '1H', '30M'];
const DEFAULTS = {
  biasWeights: WEIGHTS,
  biasPolicy: 'One vote per timeframe; opposing active ranges on one timeframe cancel its vote.',
  atrPeriod: 14,
  atrMethod: 'Simple mean of 14 prior true ranges; the candidate candle is excluded.',
  orderBlockMinBodyRatio: 0.35,
  orderBlockMinRangeAtr: 0.5,
  orderBlockPolicy: 'Every setup, including 15M CRT, needs a qualifying opposite 15M candle inside formation and a later 15M close beyond it; 1H OB is supporting only.',
  stopBufferAtr: 0.05,
  stopBufferFallback: '5% of setup formation span if 14 prior 15M true ranges are unavailable.',
  minRR: 1,
  strongBiasScore: 10,
  entryRequiresAligned1HCrt: true,
  aPlusPolicy: 'Pattern only: pre-existing aligned weighted bias at opposing intermediate completion and later aligned creation; not entry eligibility.',
  entryPolicy: 'Immutable confirmation 15M close, original stop and nearest target stack at that instant; current price is separate. Never an executable fill.',
  confirmationExpiry: 'Confirmation expires at its own session cutoff. An expired entry never revives; a fresh setup/confirmation is required.',
  developing1HPolicy: 'Constituent-only provisional context, never a confirmed range or fully confirmed entry.',
  exitPolicy: 'objective-based',
  originalTimeBasedExit: 'Alternative: a new 15M candle strictly takes the favorable previous candle extreme, without requiring a close beyond it.',
  originalTimeBasedExitTimeframe: '15M',
  managementPolicy: 'Smaller aligned objective completion may support a partial; breakeven also requires a later confirmed favorable 15M pivot. Guidance only, no fixed-R adjustment.',
  objectiveCollisionPolicy: 'Target touch retires the objective before a same-bar invalidation; no fill is inferred.',
  positionCollisionPolicy: 'Unknown stop/target order requires finer data; stop-first for any later simulation.',
  calendarPolicy: 'Nominal Monday-Friday hours; W/MN confirm at 15:30 IST on the last regular weekday of their period, extended for later observed special sessions. Holidays may bring the actual close earlier; calendar unverified.',
  confirmationTimeframe: '15M',
};
const LIMITATIONS = [
  'Analytical spot/index levels only: no executable instrument, fills, orders, position sizing, fees or slippage.',
  'No exchange holiday or special-session calendar supplied; missing weekdays may be holidays or missing data.',
  'Only completed input 15M candles are used. Developing bars contain completed constituents, not live partial OHLC.',
  'OHLC does not establish within-bar event order. Gap re-sweeps require observable return then a later breach.',
  'Lifecycle is replayed only over supplied history; earlier active ranges and events in missing data are unknown.',
  'Active means not retired by supplied observations, not proven uninterrupted validity across missing sessions.',
  'Weekly/monthly coverage cannot be certified without an exchange calendar; incomplete leading periods are excluded.',
  'Body ratio, ATR threshold, bias weights and stop buffer are explicit research defaults, not validated profitability rules.',
  'All touch/management observations are retrospective from closed 15M OHLC, not live intrabar alerts; exact touch times and fills are unknown.',
];

/** Session-aligned live display slots; quotes never certify a candle close. */
export function crtLiveSlot(timeframe, time) {
  if (!Number.isFinite(time) || time < 0 || time > 8.64e15 - 32 * DAY) return null;
  const day = localDay(time);
  if (weekday(day) === 0 || weekday(day) === 6 || time < day + OPEN * MINUTE || time >= day + CLOSE * MINUTE) return null;
  const duration = { ...DURATIONS, '5M': 5, '3M': 3, '1M': 1 }[timeframe];
  if (duration) {
    const start = day + OPEN * MINUTE + Math.floor((time - day - OPEN * MINUTE) / (duration * MINUTE)) * duration * MINUTE;
    const endTime = start + duration * MINUTE;
    return endTime <= day + CLOSE * MINUTE ? { time: start, endTime } : null;
  }
  if (timeframe === 'D') return { time: day + OPEN * MINUTE, endTime: day + CLOSE * MINUTE };
  if (!['W', 'MN'].includes(timeframe)) return null;
  const bounds = period(day, timeframe);
  let last = bounds.end - DAY;
  while (weekday(last) === 0 || weekday(last) === 6) last -= DAY;
  return { time: bounds.start, endTime: last + CLOSE * MINUTE };
}

export function crtExpectedClosedBoundary(timeframe, time) {
  if (!Number.isFinite(time) || time < 0 || time > 8.64e15 - 32 * DAY) return 0;
  const day = localDay(time), duration = { ...DURATIONS, '5M': 5, '3M': 3, '1M': 1 }[timeframe];
  if (duration) {
    if (weekday(day) === 0 || weekday(day) === 6 || time < day + OPEN * MINUTE) return 0;
    const count = Math.floor((Math.min(time, day + CLOSE * MINUTE) - day - OPEN * MINUTE) / (duration * MINUTE));
    return count > 0 ? day + (OPEN + count * duration) * MINUTE : 0;
  }
  if (timeframe === 'D') return weekday(day) !== 0 && weekday(day) !== 6 && time >= day + CLOSE * MINUTE ? day + CLOSE * MINUTE : 0;
  if (!['W', 'MN'].includes(timeframe)) return 0;
  const bounds = period(day, timeframe);
  let last = bounds.end - DAY;
  while (weekday(last) === 0 || weekday(last) === 6) last -= DAY;
  const close = last + CLOSE * MINUTE;
  return time >= close ? close : 0;
}

export function crtFormationDirection(reference, formation) {
  if (!reference || reference.high <= reference.low || !(formation.close > reference.low && formation.close < reference.high)) return null;
  if (formation.low < reference.low && formation.high < reference.high) return 'bullish';
  if (formation.high > reference.high && formation.low > reference.low) return 'bearish';
  return null;
}

function localDay(time) {
  return Math.floor((time + IST) / DAY) * DAY - IST;
}

function weekday(day) {
  return new Date(day + IST).getUTCDay();
}

function sessionOpen(asOf) {
  const day = localDay(asOf);
  return weekday(day) !== 0 && weekday(day) !== 6 && asOf >= day + OPEN * MINUTE && asOf < day + CLOSE * MINUTE;
}

function period(day, timeframe) {
  const date = new Date(day + IST);
  if (timeframe === 'W') {
    const start = day - ((date.getUTCDay() + 6) % 7) * DAY;
    return { start, end: start + 7 * DAY };
  }
  return {
    start: Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) - IST,
    end: Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) - IST,
  };
}

function aggregate(parts, time, endTime, source, complete = true) {
  return {
    time, endTime, observedThrough: parts.at(-1).endTime, open: parts[0].open,
    high: Math.max(...parts.map(x => x.high)), low: Math.min(...parts.map(x => x.low)),
    close: parts.at(-1).close, source, complete, constituentCount: parts.length,
  };
}

function normalize(input, kind, asOf, limitations, stepMinutes = 15) {
  if (input !== undefined && !Array.isArray(input)) {
    limitations.push(`${kind}: expected an array; ignored.`);
  }
  const byTime = new Map();
  const conflicts = new Set();
  let rejected = 0;
  let pending = 0;
  for (const raw of Array.isArray(input) ? input : []) {
    if (!raw || !['time', 'open', 'high', 'low', 'close'].every(key => typeof raw[key] === 'number' && Number.isFinite(raw[key]) && Math.abs(raw[key]) <= Number.MAX_SAFE_INTEGER) || raw.time < 0 || raw.time * 1000 > 8.64e15 ||
        raw.low > raw.high || raw.open < raw.low || raw.open > raw.high || raw.close < raw.low || raw.close > raw.high) {
      rejected++;
      continue;
    }
    const time = raw.time * 1000;
    const day = localDay(time);
    const minute = (time - day) / MINUTE;
    if (kind === 'intraday' && (weekday(day) === 0 || weekday(day) === 6 || minute < OPEN || minute + stepMinutes > CLOSE || (minute - OPEN) % stepMinutes !== 0)) {
      rejected++;
      continue;
    }
    const start = kind === 'daily' ? day + OPEN * MINUTE : time;
    const endTime = kind === 'daily' ? day + CLOSE * MINUTE : time + stepMinutes * MINUTE;
    if (endTime > asOf || time > asOf) {
      pending++;
      continue;
    }
    const bar = { time: start, endTime, open: raw.open, high: raw.high, low: raw.low, close: raw.close, source: kind, complete: true, constituentCount: kind === 'daily' ? null : 1 };
    const prior = byTime.get(start);
    if (prior && ['open', 'high', 'low', 'close'].some(key => prior[key] !== bar[key])) conflicts.add(start);
    else byTime.set(start, bar);
  }
  for (const time of conflicts) byTime.delete(time);
  if (rejected) limitations.push(`${kind}: ignored ${rejected} malformed, off-grid or non-regular-session candles.`);
  if (pending) limitations.push(`${kind}: excluded ${pending} unclosed/future candles to prevent lookahead.`);
  if (conflicts.size) limitations.push(`${kind}: excluded ${conflicts.size} conflicting duplicate timestamps.`);
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

function buildFrames(daily, intraday, asOf, limitations) {
  const frames = Object.fromEntries(TIMEFRAMES.map(timeframe => [timeframe, { timeframe, confirmedBars: [], developing: null }]));
  const byDay = new Map();
  for (const bar of intraday) {
    const day = localDay(bar.time);
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(bar);
  }
  const dailyMap = new Map(daily.map(bar => [localDay(bar.time), bar]));
  for (const [day, parts] of byDay) {
    if (parts.length === 25) {
      const synthesized = aggregate(parts, day + OPEN * MINUTE, day + CLOSE * MINUTE, 'intraday');
      if (!dailyMap.has(day)) dailyMap.set(day, synthesized);
      else if (['open', 'high', 'low', 'close'].some(key => dailyMap.get(day)[key] !== synthesized[key])) {
        limitations.push(`Daily/intraday OHLC disagree for ${new Date(day + IST).toISOString().slice(0, 10)}; authoritative daily bar used for D/W/MN.`);
      }
    }
    for (const [timeframe, duration] of Object.entries(DURATIONS)) {
      const buckets = new Map();
      for (const bar of parts) {
        const bucket = Math.floor((bar.time - day - OPEN * MINUTE) / (duration * MINUTE));
        if (!buckets.has(bucket)) buckets.set(bucket, []);
        buckets.get(bucket).push(bar);
      }
      for (const [bucket, members] of buckets) {
        const start = day + (OPEN + bucket * duration) * MINUTE;
        const end = start + duration * MINUTE;
        const fullSlot = end <= day + CLOSE * MINUTE;
        const complete = fullSlot && members.length === duration / 15 && members[0].time === start && members.at(-1).endTime === end;
        const bar = aggregate(members, start, end, 'intraday', complete);
        if (complete) frames[timeframe].confirmedBars.push(bar);
        else if (fullSlot && asOf >= start && asOf < end && day === localDay(asOf)) frames[timeframe].developing = bar;
      }
    }
    if (day === localDay(asOf) && asOf < day + CLOSE * MINUTE) {
      frames.D.developing = aggregate(parts, day + OPEN * MINUTE, day + CLOSE * MINUTE, 'intraday', false);
    }
  }
  frames.D.confirmedBars = [...dailyMap.values()].sort((a, b) => a.time - b.time);
  for (const timeframe of ['MN', 'W']) {
    const buckets = new Map();
    const days = [...frames.D.confirmedBars];
    if (frames.D.developing) days.push(frames.D.developing);
    for (const bar of days) {
      const bounds = period(localDay(bar.time), timeframe);
      if (!buckets.has(bounds.start)) buckets.set(bounds.start, { ...bounds, parts: [] });
      buckets.get(bounds.start).parts.push(bar);
    }
    for (const { start, end, parts } of buckets.values()) {
      let firstWeekday = start;
      while (weekday(firstWeekday) === 0 || weekday(firstWeekday) === 6) firstWeekday += DAY;
      const leadingPartial = localDay(parts[0].time) > firstWeekday && start === period(localDay(days[0].time), timeframe).start;
      let lastWeekday = end - DAY;
      while (weekday(lastWeekday) === 0 || weekday(lastWeekday) === 6) lastWeekday -= DAY;
      const closeTime = Math.max(lastWeekday + CLOSE * MINUTE, ...parts.map(part => part.endTime));
      const complete = closeTime <= asOf && !leadingPartial && parts.every(x => x.complete);
      const bar = aggregate(parts, start, closeTime, 'daily', complete);
      const observed = new Set(parts.filter(x => x.complete).map(x => localDay(x.time)));
      const missingWeekdays = [];
      for (let day = start; day < Math.min(end, localDay(asOf) + (asOf >= localDay(asOf) + CLOSE * MINUTE ? DAY : 0)); day += DAY) {
        if (weekday(day) !== 0 && weekday(day) !== 6 && !observed.has(day)) missingWeekdays.push(new Date(day + IST).toISOString().slice(0, 10));
      }
      bar.coverage = { calendarVerified: false, observedSessions: observed.size, missingWeekdays };
      if (missingWeekdays.length) limitations.push(`${timeframe} ${new Date(start + IST).toISOString().slice(0, 10)}: ${missingWeekdays.length} absent weekdays (holidays or missing data); calendar OHLC coverage unverified.`);
      if (complete) frames[timeframe].confirmedBars.push(bar);
      else if (start <= asOf && asOf < closeTime) frames[timeframe].developing = bar;
      if (leadingPartial) limitations.push(`${timeframe}: leading calendar period lacks its first regular weekday; excluded from confirmed references.`);
    }
  }
  if (intraday.length === 0) limitations.push('No completed 15M history: intraday CRT, order-block triggers, stop monitoring and SMT are unavailable.');
  for (const [day, parts] of byDay) {
    const expected = Math.min(25, Math.max(0, Math.floor((Math.min(asOf, day + CLOSE * MINUTE) - day - OPEN * MINUTE) / (15 * MINUTE))));
    if (parts.length < expected) limitations.push(`Intraday coverage ${new Date(day + IST).toISOString().slice(0, 10)}: ${parts.length}/${expected} expected closed 15M bars; incomplete aggregates excluded.`);
  }
  return frames;
}

/** Shared closed-candle aggregation only; no strategy, range or signal analysis. */
export function buildCandleFrames(market = {}, asOf = Date.now()) {
  if (typeof asOf !== 'number' || !Number.isFinite(asOf) || asOf < 0 || asOf > 8.64e15 - 32 * DAY) throw new TypeError('asOf must be a finite epoch-millisecond timestamp');
  const limitations = [];
  const daily = normalize(market?.daily, 'daily', asOf, limitations);
  const intraday = normalize(market?.intraday, 'intraday', asOf, limitations);
  const frames = buildFrames(daily, intraday, asOf, limitations);
  return { frames, daily, intraday, limitations: limitations.map(message => message.startsWith('No completed 15M history:')
    ? 'No completed 15M history: intraday aggregation is unavailable.' : message) };
}

function priorAtr(bars, index) {
  if (index < DEFAULTS.atrPeriod) return null;
  let sum = 0;
  for (let i = index - DEFAULTS.atrPeriod; i < index; i++) {
    const bar = bars[i];
    const previousClose = bars[i - 1]?.close ?? bar.open;
    sum += Math.max(bar.high - bar.low, Math.abs(bar.high - previousClose), Math.abs(bar.low - previousClose));
  }
  return sum / DEFAULTS.atrPeriod;
}

function gapSweepObserved(reference, formation, direction, timeframe, intraday, durations = DURATIONS) {
  const boundary = direction === 'bullish' ? reference.low : reference.high;
  const onSide = value => direction === 'bullish' ? value >= boundary : value <= boundary;
  if (onSide(formation.open)) return true;
  if (!durations[timeframe]) return true; // Higher-timeframe gaps remain explicitly tagged.
  let returnedAt = Infinity;
  for (const bar of intraday) {
    if (bar.time < formation.time || bar.endTime > formation.endTime) continue;
    if ((bar.time >= returnedAt || onSide(bar.open)) && (direction === 'bullish' ? bar.low < boundary : bar.high > boundary)) return true;
    if (onSide(bar.close)) returnedAt = Math.min(returnedAt, bar.endTime);
  }
  return false;
}

function replayRanges(symbol, frames, intraday, timeframes = TIMEFRAMES, durations = DURATIONS, touchFrames = ['15M', 'D'], patterns = true) {
  const ranges = [];
  const completeAndCreate = [];
  const events = [];
  for (const timeframe of timeframes) {
    const bars = frames[timeframe].confirmedBars;
    bars.forEach((bar, index) => events.push({ at: bar.endTime, timeframe, bar, reference: bars[index - 1] ?? null }));
  }
  events.sort((a, b) => a.at - b.at || timeframes.indexOf(a.timeframe) - timeframes.indexOf(b.timeframe));
  let index = 0;
  while (index < events.length) {
    const at = events[index].at;
    const batch = [];
    while (index < events.length && events[index].at === at) batch.push(events[index++]);
    const { direction, score, strength } = computeBias(ranges.filter(x => x.status === 'active'));
    const priorBias = { direction, score, strength };
    // Touches and own-timeframe invalidations precede any new formation at this close.
    for (const range of ranges.filter(x => x.status === 'active')) {
      const touchBars = batch.filter(x => touchFrames.includes(x.timeframe) && x.bar.time >= range.confirmedAt);
      if (!patterns) touchBars.sort((a, b) => (a.bar.endTime - a.bar.time) - (b.bar.endTime - b.bar.time));
      const touch = touchBars.find(({ bar }) => range.direction === 'bullish' ? bar.high >= range.target : bar.low <= range.target);
      const own = batch.find(x => x.timeframe === range.timeframe);
      const invalid = own && (range.direction === 'bullish' ? own.bar.close < range.boundary : own.bar.close > range.boundary);
      if (touch || invalid) {
        const gap = touch && (range.direction === 'bullish' ? touch.bar.open >= range.target : touch.bar.open <= range.target);
        range.status = touch ? 'completed' : 'invalidated';
        range.retiredAt = gap ? touch.bar.time : at;
        range.retirementReason = touch ? (gap ? 'opening-through-target' : 'target-touched') : 'own-timeframe-close-through-boundary';
        range.retirementPrecision = gap ? 'bar-open' : 'bar-close-observation';
        range.retirementObservedAt = at;
        range.retirementWindow = touch ? { start: touch.bar.time, end: touch.bar.endTime } : { start: at, end: at };
        range.ambiguousTargetAndInvalidation = Boolean(touch && invalid);
        const retirementBias = computeBias(ranges.filter(x => x.confirmedAt <= range.retiredAt && (x.retiredAt === null || x.retiredAt >= range.retiredAt)));
        range.biasAtRetirement = { direction: retirementBias.direction, score: retirementBias.score, strength: retirementBias.strength };
      }
    }
    for (const { timeframe, bar, reference } of batch) {
      const direction = crtFormationDirection(reference, bar);
      if (!direction) continue;
      const bullish = direction === 'bullish';
      if (!gapSweepObserved(reference, bar, direction, timeframe, intraday, durations)) continue;
      const range = {
        id: `${symbol}:${timeframe}:${bar.endTime}:${direction}`, symbol, timeframe, direction,
        referenceTime: reference.time, referenceEndTime: reference.endTime,
        referenceHigh: reference.high, referenceLow: reference.low,
        formationTime: bar.time, formationEndTime: bar.endTime,
        formationHigh: bar.high, formationLow: bar.low,
        boundary: bullish ? reference.low : reference.high,
        sweepExtreme: bullish ? bar.low : bar.high,
        target: bullish ? reference.high : reference.low,
        confirmedAt: bar.endTime, status: 'active', retiredAt: null, retirementReason: null,
        retirementPrecision: null, retirementObservedAt: null, retirementWindow: null, ambiguousTargetAndInvalidation: false,
        gapPattern: bullish ? bar.open < reference.low : bar.open > reference.high,
        biasAtCreation: { ...priorBias }, biasAtRetirement: null,
      };
      for (const completed of patterns ? ranges.filter(x => x.status === 'completed' && x.direction !== direction && x.retiredAt < range.confirmedAt) : []) {
        // A completion is paired once with the first later aligned creation, not every later range.
        if (!completeAndCreate.some(x => x.completedRangeId === completed.id)) completeAndCreate.push({
          completedRangeId: completed.id, createdRangeId: range.id,
          completedAt: completed.retiredAt, createdAt: range.confirmedAt, direction,
          completedTimeframe: completed.timeframe, createdTimeframe: timeframe,
          biasAtCompletion: completed.biasAtRetirement, biasAtCreation: { ...priorBias },
          aPlusQualified: INTERMEDIATE.includes(completed.timeframe) && completed.biasAtRetirement?.direction === direction && priorBias.direction === direction,
        });
      }
      const aPlusPairs = completeAndCreate.filter(x => x.createdRangeId === range.id && x.aPlusQualified);
      range.aPlus = {
        qualified: aPlusPairs.length > 0, patternOnly: true, evaluatedAt: range.confirmedAt,
        completedRangeIds: aPlusPairs.map(x => x.completedRangeId),
        reason: aPlusPairs.length > 0 ? 'Aligned weighted bias existed at intermediate opposing completion and a strictly later aligned creation.' : 'No qualifying earlier intermediate completion under pre-existing aligned weighted bias.',
      };
      ranges.push(range);
    }
  }
  return { ranges, completeAndCreate };
}

/** Neutral candle aggregation; minute frames require genuine complete 1M constituents. */
export function buildMinuteCandleFrames(market = {}, asOf = Date.now()) {
  let built = buildCandleFrames(market, asOf);
  const minuteLimitations = [];
  const minute = normalize(market.oneMinute, 'intraday', asOf, minuteLimitations, 1)
    .filter(bar => Math.min(bar.open, bar.high, bar.low, bar.close) > 0);
  const existing = new Set(built.intraday.map(bar => bar.time));
  const quarters = new Map();
  for (const bar of minute) {
    const start = localDay(bar.time) + OPEN * MINUTE;
    const time = start + Math.floor((bar.time - start) / (15 * MINUTE)) * 15 * MINUTE;
    if (!quarters.has(time)) quarters.set(time, []);
    quarters.get(time).push(bar);
  }
  const backfill = [];
  for (const [time, parts] of quarters) if (!existing.has(time) && parts.length === 15 && parts.every((bar, index) => bar.time === time + index * MINUTE)) {
    const bar = aggregate(parts, time, time + 15 * MINUTE, 'genuine-one-minute', true);
    backfill.push({ time: time / 1000, open: bar.open, high: bar.high, low: bar.low, close: bar.close });
  }
  if (backfill.length) built = buildCandleFrames({ ...market, intraday: [...built.intraday.map(bar => ({ ...bar, time: bar.time / 1000 })), ...backfill] }, asOf);
  const limitations = [...built.limitations, ...minuteLimitations];
  if (backfill.length) limitations.push(`${backfill.length} missing 15M bars were aggregated from complete genuine 1M constituents, never from live partial quotes.`);
  const observedMinutes = new Set(minute.map(bar => bar.time));
  const minuteDays = new Set(minute.map(bar => localDay(bar.time)));
  const firstDay = minute.length ? localDay(minute[0].time) : Infinity;
  const lastDay = minute.length ? localDay(minute.at(-1).time) : -Infinity;
  for (const day of built.daily.map(bar => localDay(bar.time))) if (day >= firstDay && day <= lastDay) minuteDays.add(day);
  let missingMinutes = 0;
  for (const day of minuteDays) {
    const observedEnd = minute.filter(bar => localDay(bar.time) === day).at(-1)?.endTime ?? day + CLOSE * MINUTE;
    const through = asOf >= day + CLOSE * MINUTE ? day + CLOSE * MINUTE : observedEnd;
    for (let time = day + OPEN * MINUTE; time + MINUTE <= through; time += MINUTE) if (!observedMinutes.has(time)) missingMinutes++;
  }
  const minuteFresh = !sessionOpen(asOf) || !minute.length || asOf - minute.at(-1).endTime <= 120000;
  const latestDay = Math.max(built.intraday.length ? localDay(built.intraday.at(-1).time) : -Infinity,
    minute.length ? localDay(minute.at(-1).time) : -Infinity);
  let recentFifteenComplete = true;
  if (Number.isFinite(latestDay)) {
    const observed = new Set(built.intraday.map(bar => bar.time));
    for (let time = latestDay + OPEN * MINUTE; time + 15 * MINUTE <= Math.min(asOf, latestDay + CLOSE * MINUTE); time += 15 * MINUTE) {
      if (!observed.has(time)) recentFifteenComplete = false;
    }
  }
  if (missingMinutes) limitations.push(`One-minute coverage has ${missingMinutes} missing regular-session observations; small-timeframe alignment is unavailable.`);
  if (!minuteFresh) limitations.push('Current-session one-minute history is stale; small-timeframe alignment is unavailable.');
  const frames = built.frames;
  for (const duration of [5, 3, 1]) {
    const timeframe = `${duration}M`;
    frames[timeframe] = { timeframe, confirmedBars: [], developing: null };
    const buckets = new Map();
    for (const bar of minute) {
      const start = localDay(bar.time) + OPEN * MINUTE;
      const time = start + Math.floor((bar.time - start) / (duration * MINUTE)) * duration * MINUTE;
      if (!buckets.has(time)) buckets.set(time, []);
      buckets.get(time).push(bar);
    }
    for (const [time, parts] of buckets) {
      const endTime = time + duration * MINUTE;
      const complete = parts.length === duration && parts.every((bar, index) => bar.time === time + index * MINUTE);
      const bar = aggregate(parts, time, endTime, 'genuine-one-minute', complete);
      if (complete) frames[timeframe].confirmedBars.push(bar);
      else if (time <= asOf && asOf < endTime && localDay(time) === localDay(asOf)) frames[timeframe].developing = bar;
    }
  }
  for (const timeframe of TIMEFRAMES) {
    const slot = crtLiveSlot(timeframe, asOf);
    if (!slot || slot.endTime <= asOf) continue;
    const parts = minute.filter(bar => bar.time >= slot.time && bar.endTime <= asOf && bar.endTime <= slot.endTime);
    if (!parts.length) continue;
    const partial = aggregate(parts, slot.time, slot.endTime, 'verified-one-minute-constituents', false);
    const previous = frames[timeframe].developing;
    frames[timeframe].developing = previous?.time === slot.time ? { ...previous,
      high: Math.max(previous.high, partial.high), low: Math.min(previous.low, partial.low),
      close: (previous.observedThrough ?? 0) > partial.observedThrough ? previous.close : partial.close,
      observedThrough: Math.max(previous.observedThrough ?? 0, partial.observedThrough),
      complete: false, observedMinuteCount: parts.length, source: 'closed-constituents-with-verified-minute-updates' } : partial;
  }
  return { ...built, frames, limitations, minute, minuteCount: minute.length,
    minuteCoverageComplete: missingMinutes === 0 && minuteFresh, recentFifteenComplete, asOf };
}

/** Same CRT lifecycle, with genuine 1M constituents for the three execution-scale frames. */
export function buildCrtPairFrames(symbol, market = {}, asOf = Date.now()) {
  const built = buildMinuteCandleFrames(market, asOf);
  const { frames, limitations, minute } = built;
  const timeframes = [...TIMEFRAMES, '5M', '3M', '1M'];
  const observations = [...built.intraday, ...minute].sort((a, b) => a.endTime - b.endTime || a.time - b.time);
  const { ranges } = replayRanges(symbol, frames, observations, timeframes, { ...DURATIONS, '5M': 5, '3M': 3, '1M': 1 }, ['1M', '15M', 'D'], false);
  for (const timeframe of timeframes) {
    frames[timeframe].activeRanges = ranges.filter(range => range.timeframe === timeframe && range.status === 'active');
    frames[timeframe].retiredRanges = ranges.filter(range => range.timeframe === timeframe && range.status !== 'active');
  }
  return { frames, limitations, minuteCount: minute.length, minuteCoverageComplete: built.minuteCoverageComplete,
    recentFifteenComplete: built.recentFifteenComplete, asOf };
}

function computeBias(activeRanges) {
  const contributors = Object.entries(WEIGHTS).map(([timeframe, weight]) => {
    const ranges = activeRanges.filter(x => x.timeframe === timeframe);
    const directions = new Set(ranges.map(x => x.direction));
    return { timeframe, direction: directions.size === 1 ? ranges[0].direction : 'neutral', weight, rangeIds: ranges.map(x => x.id) };
  });
  const score = contributors.reduce((sum, x) => sum + (x.direction === 'bullish' ? x.weight : x.direction === 'bearish' ? -x.weight : 0), 0);
  const direction = score > 0 ? 'bullish' : score < 0 ? 'bearish' : 'neutral';
  const strength = Math.abs(score) >= DEFAULTS.strongBiasScore ? 'strong' : score === 0 ? 'neutral' : 'directional';
  return {
    direction, score, strength, label: `${strength === 'strong' ? 'STRONG ' : ''}${direction.toUpperCase()}`,
    reason: `Weighted score ${score}; strong requires absolute score >= ${DEFAULTS.strongBiasScore}. Opposing ranges on one timeframe cancel that vote.`,
    weights: { ...WEIGHTS }, contributors,
    conflicted: activeRanges.some(x => x.direction === 'bullish') && activeRanges.some(x => x.direction === 'bearish'),
  };
}

function targetsFor(activeRanges, price, direction) {
  if (price === null) return [];
  return activeRanges.filter(x => x.direction === direction && (direction === 'bullish' ? x.target > price : x.target < price))
    .map(x => ({ rangeId: x.id, timeframe: x.timeframe, direction, price: x.target, distance: Math.abs(x.target - price) }))
    .sort((a, b) => a.distance - b.distance || TIMEFRAMES.indexOf(a.timeframe) - TIMEFRAMES.indexOf(b.timeframe) || a.rangeId.localeCompare(b.rangeId));
}

function rangesAt(ranges, time) {
  return time === null ? [] : ranges.filter(x => x.confirmedAt <= time && (x.retirementObservedAt === null || x.retirementObservedAt > time));
}

function oneHourContext(frames, intraday, asOf) {
  const day = localDay(asOf);
  const start = day + (OPEN + Math.floor((asOf - day - OPEN * MINUTE) / (60 * MINUTE)) * 60) * MINUTE;
  const parts = intraday.filter(x => x.time >= start && x.endTime <= asOf && x.endTime <= start + 60 * MINUTE);
  const reference = frames['1H'].confirmedBars.filter(x => x.endTime <= start).at(-1) ?? null;
  const bar = start >= day + OPEN * MINUTE && start + 60 * MINUTE <= day + CLOSE * MINUTE && parts.length > 0 ? aggregate(parts, start, start + 60 * MINUTE, 'intraday', false) : null;
  const contiguous = bar !== null && parts.length === (parts.at(-1).endTime - start) / (15 * MINUTE);
  let direction = null;
  if (bar && reference && contiguous && bar.close > reference.low && bar.close < reference.high) {
    if (bar.low < reference.low && bar.high < reference.high) direction = 'bullish';
    if (bar.high > reference.high && bar.low > reference.low) direction = 'bearish';
    if (direction && !gapSweepObserved(reference, bar, direction, '1H', parts)) direction = null;
  }
  return {
    timeframe: '1H', status: direction ? 'provisional' : bar ? 'developing-no-pattern' : 'unavailable',
    direction, confirmed: false, eligible: false, asOf, observedThrough: bar ? parts.at(-1).endTime : null,
    bar, reference, boundary: direction ? direction === 'bullish' ? reference.low : reference.high : null,
    sweepExtreme: direction ? direction === 'bullish' ? bar.low : bar.high : null,
    target: direction ? direction === 'bullish' ? reference.high : reference.low : null,
    reason: direction ? 'Partial 1H sweep-and-return from completed 15M constituents only; may change before 1H close.' : 'No eligible developing 1H CRT pattern from available completed constituents.',
  };
}

function touchObservation(bar, threshold) {
  return {
    triggered: bar !== null, threshold, observedAt: bar?.endTime ?? null,
    window: bar ? { start: bar.time, end: bar.endTime } : null,
    requiresClose: false, precision: 'closed-15M-retrospective', liveIntrabar: false,
  };
}

function managementGuidance(range, ranges, intraday, triggerTime, entry, stop, cutoff, selectedRange, price, asOf) {
  const sign = range.direction === 'bullish' ? 1 : -1;
  const stopBar = intraday.find(x => x.time >= triggerTime && x.time < cutoff && (sign > 0 ? x.low <= stop : x.high >= stop));
  const endedAt = Math.min(cutoff, stopBar?.endTime ?? Infinity, range.retirementObservedAt ?? Infinity, selectedRange?.retirementObservedAt ?? Infinity);
  const events = ranges.filter(x => x.direction === range.direction && TIMEFRAMES.indexOf(x.timeframe) > TIMEFRAMES.indexOf(range.timeframe) &&
    x.id !== selectedRange?.id && x.status === 'completed' && x.retiredAt > triggerTime && x.retirementObservedAt <= endedAt &&
    x.retirementWindow.end - x.retirementWindow.start <= 15 * MINUTE && sign * (x.target - entry) > 0)
    .map(x => ({
      type: 'smaller-aligned-range-completed', rangeId: x.id, timeframe: x.timeframe, target: x.target,
      observedAt: x.retirementObservedAt, window: { ...x.retirementWindow },
      precision: 'closed-15M-retrospective', liveIntrabar: false,
      sequenceUnknown: stopBar?.endTime === x.retirementObservedAt,
    }));
  const usable = events.filter(x => !x.sequenceUnknown && x.observedAt < endedAt);
  let pivot = null;
  if (usable.length > 0) {
    const completedAt = Math.min(...usable.map(x => x.observedAt));
    for (let i = 1; i < intraday.length - 1; i++) {
      const [left, middle, right] = [intraday[i - 1], intraday[i], intraday[i + 1]];
      if (middle.time < completedAt || right.endTime >= endedAt || left.endTime !== middle.time || middle.endTime !== right.time) continue;
      const favorable = sign > 0 ? middle.low > entry && middle.low < left.low && middle.low < right.low : middle.high < entry && middle.high > left.high && middle.high > right.high;
      if (favorable) pivot = { timeframe: '15M', time: middle.time, confirmedAt: right.endTime, price: sign > 0 ? middle.low : middle.high };
    }
  }
  const canMove = pivot !== null && price !== null && sign * (price - entry) > 0 && sign * (entry - stop) > 0;
  const historicalOnly = asOf >= endedAt;
  return {
    advisoryOnly: true, positionKnown: false, executed: false, noFixedRAdjustment: true, events, historicalOnly, validUntil: endedAt,
    partial: { status: historicalOnly ? 'historical-only' : usable.length ? 'consider' : 'waiting-for-smaller-aligned-completion', fraction: null, reason: 'Only structural objective completion supports consideration; no position size, fill or automatic partial is assumed.' },
    breakeven: { status: historicalOnly ? 'historical-only' : canMove ? 'consider' : 'waiting-for-structure', stop: canMove && !historicalOnly ? entry : null, pivot, reason: 'Needs smaller aligned completion and a later confirmed favorable 15M swing; tighten only, never automatically at a fixed R.' },
  };
}

function signalAnalysis(ranges, frames, asOf, price, bias, limitations) {
  const intraday = frames['15M'].confirmedBars;
  const observedTimes = new Set(intraday.map(x => x.time));
  const observedDays = new Set([...frames.D.confirmedBars, ...intraday].map(x => localDay(x.time)));
  const active = ranges.filter(x => x.status === 'active');
  const orderBlocks = [];
  const signals = [];
  const exits = [];
  for (const range of ranges) {
    const sign = range.direction === 'bullish' ? 1 : -1;
    const atrIndex = intraday.findIndex(x => x.endTime >= range.confirmedAt);
    // ATR at setup confirmation can include its final closed constituent, but not a later bar.
    const atr = atrIndex >= 0 && intraday[atrIndex].endTime === range.confirmedAt ? priorAtr(intraday, atrIndex + 1) : null;
    const stopBuffer = DEFAULTS.stopBufferAtr * (atr ?? range.formationHigh - range.formationLow);
    const stop = range.sweepExtreme - sign * stopBuffer;
    const blocks = [];
    for (const timeframe of ['1H', '15M']) {
      const bars = frames[timeframe].confirmedBars;
      let candidate = null;
      bars.forEach((bar, index) => {
        if (bar.time < range.formationTime || bar.endTime > range.confirmedAt) return;
        const span = bar.high - bar.low;
        const bodyRatio = span > 0 ? Math.abs(bar.close - bar.open) / span : 0;
        const barAtr = priorAtr(bars, index);
        const opposite = sign > 0 ? bar.close < bar.open : bar.close > bar.open;
        if (opposite && span > 0 && bodyRatio >= DEFAULTS.orderBlockMinBodyRatio && barAtr !== null && span >= DEFAULTS.orderBlockMinRangeAtr * barAtr) {
          candidate = {
            id: `${range.id}:OB:${timeframe}:${bar.time}`, setupId: range.id, timeframe, direction: range.direction,
            time: bar.time, endTime: bar.endTime, high: bar.high, low: bar.low, bodyRatio, atr: barAtr,
            threshold: sign > 0 ? bar.high : bar.low, status: 'untriggered', confirmedAt: null, discardedAt: null, reason: null,
          };
        }
      });
      if (candidate) blocks.push(candidate);
    }
    const triggerBlock = blocks.find(x => x.timeframe === '15M') ?? null;
    const threshold = triggerBlock?.threshold ?? null;
    let triggerTime = null;
    let discardedAt = null;
    let discardReason = null;
    for (const bar of intraday) {
      if (bar.time < range.confirmedAt || (range.retirementObservedAt !== null && bar.time >= range.retirementObservedAt)) continue;
      if (triggerTime !== null && bar.time >= localDay(triggerTime) + CLOSE * MINUTE) break;
      if (sign > 0 ? bar.low <= stop : bar.high >= stop) {
        discardedAt = bar.endTime;
        discardReason = triggerTime === null ? 'planned-stop-touched-before-confirmation' : 'planned-stop-touched';
        break;
      }
      if (triggerTime !== null) {
        if (threshold !== null && (sign > 0 ? bar.close < threshold : bar.close > threshold)) {
          discardedAt = bar.endTime;
          discardReason = 'close-back-through-trigger';
          break;
        }
      } else if (threshold !== null && (sign > 0 ? bar.close > threshold : bar.close < threshold)) triggerTime = bar.endTime;
    }
    for (const block of blocks) {
      let confirmed = null;
      let discarded = null;
      for (const bar of intraday) {
        if (bar.time < range.confirmedAt || (range.retirementObservedAt !== null && bar.time >= range.retirementObservedAt)) continue;
        if (confirmed !== null && (sign > 0 ? bar.close < block.threshold : bar.close > block.threshold)) {
          discarded = bar.endTime;
          break;
        }
        if (confirmed === null && (sign > 0 ? bar.close > block.threshold : bar.close < block.threshold)) confirmed = bar.endTime;
      }
      block.confirmedAt = confirmed;
      block.discardedAt = discarded ?? discardedAt ?? range.retiredAt;
      block.status = block.discardedAt !== null ? 'discarded' : confirmed !== null ? 'confirmed' : 'untriggered';
      block.reason = discarded ? 'close-back-through-trigger' : discardReason ?? (range.status !== 'active' ? `setup-${range.status}` : null);
      orderBlocks.push(block);
    }
    const entryReference = triggerTime === null ? null : intraday.find(x => x.endTime === triggerTime).close;
    const atConfirmation = rangesAt(ranges, triggerTime);
    const confirmationBias = triggerTime === null ? null : computeBias(atConfirmation);
    const opposingAtConfirmation = atConfirmation.filter(x => x.direction !== range.direction);
    const confirmed1H = atConfirmation.filter(x => x.timeframe === '1H' && x.direction === range.direction);
    const provisional1H = triggerTime === null ? null : oneHourContext(frames, intraday, triggerTime);
    const provisionalOnly = triggerTime !== null && confirmed1H.length === 0 && provisional1H.direction === range.direction;
    const targets = targetsFor(atConfirmation, entryReference, range.direction);
    const selectedTarget = targets[0] ?? null;
    const selectedRange = selectedTarget ? ranges.find(x => x.id === selectedTarget.rangeId) : null;
    const risk = entryReference === null ? null : sign * (entryReference - stop);
    const reward = entryReference === null || !targets.length ? null : sign * (targets[0].price - entryReference);
    const rr = risk !== null && risk > 0 && reward !== null ? reward / risk : null;
    const cutoff = triggerTime === null ? null : localDay(triggerTime) + CLOSE * MINUTE;
    const expired = cutoff !== null && asOf >= cutoff;
    const confirmation = triggerTime === null ? null : {
      time: triggerTime, entryReference, stop, stopBuffer, stopBufferBasis: atr === null ? 'formation-span-fallback' : '15M-ATR',
      targets, risk, reward, rr, bias: confirmationBias,
      opposingRangeIds: opposingAtConfirmation.map(x => x.id),
      aligned1HRangeIds: confirmed1H.map(x => x.id), oneHourContext: provisional1H,
    };
    const fresh = intraday.length > 0 && asOf - intraday.at(-1).endTime <= 15 * MINUTE && localDay(intraday.at(-1).time) === localDay(asOf);
    let monitoringMissingBars = 0;
    for (const day of observedDays) {
      if (day + CLOSE * MINUTE <= range.confirmedAt || day > asOf) continue;
      for (let time = Math.max(day + OPEN * MINUTE, range.confirmedAt); time + 15 * MINUTE <= Math.min(day + CLOSE * MINUTE, asOf); time += 15 * MINUTE) {
        if (!observedTimes.has(time)) monitoringMissingBars++;
      }
    }
    const checks = [
      ['setup-active', 'Setup range is active', range.status === 'active'],
      ['aligned-1H-crt', 'An aligned confirmed 1H CRT exists at confirmation and remains active', confirmed1H.some(x => x.status === 'active')],
      ['meaningful-15M-ob', 'A meaningful 15M order block is required on every setup timeframe', triggerBlock !== null],
      ['trigger-confirmed', 'Subsequent 15M close confirms trigger', triggerTime !== null],
      ['trigger-valid', 'Trigger has not been discarded', discardedAt === null],
      ['confirmation-session-valid', 'Original confirmation has not reached its own session cutoff', !expired],
      ['trigger-side', 'Current price remains beyond trigger without changing the entry snapshot', threshold !== null && price !== null && sign * (price - threshold) > 0],
      ['risk-positive', 'Stop remains on risk side', risk !== null && risk > 0],
      ['unfinished-target', 'Original nearest aligned target is still unfinished', selectedRange?.status === 'active'],
      ['minimum-rr', 'Nearest target offers at least 1R before costs', rr !== null && rr >= DEFAULTS.minRR],
      ['timing-at-confirmation', 'No unresolved opposing objective at the original confirmation close', triggerTime !== null && opposingAtConfirmation.length === 0],
      ['unopposed-context', 'No unresolved opposing active objective', !active.some(x => x.direction !== range.direction)],
      ['bias-aligned', 'Directional weighted bias aligns both at confirmation and now; neutral fails', bias.direction === range.direction && confirmationBias?.direction === range.direction],
      ['session-schedule-open', 'Within nominal weekday session before cutoff (calendar unverified)', sessionOpen(asOf)],
      ['fresh-reference', 'Same-session completed 15M reference is recent', fresh],
      ['monitoring-coverage', 'No missing post-confirmation 15M bars in observed trading sessions', monitoringMissingBars === 0],
    ];
    const checklist = checks.map(([key, label, passed]) => ({ key, label, passed }));
    const blockers = checklist.filter(x => !x.passed).map(x => x.key);
    if (!triggerBlock) blockers.push('no-qualifying-15M-order-block');
    if (expired) blockers.push('confirmation-session-expired');
    const status = expired ? 'expired' : discardedAt !== null || range.status !== 'active' ? 'discarded' : provisionalOnly ? 'provisional' : triggerTime !== null && confirmed1H.length > 0 && confirmationBias.direction === range.direction ? 'confirmed' : 'waiting';
    signals.push({
      id: `${range.id}:signal`, setupId: range.id, timeframe: range.timeframe, direction: range.direction,
      status, triggerTime, threshold, stop, stopBuffer, stopBufferBasis: atr === null ? 'formation-span-fallback' : '15M-ATR',
      entryReference, currentPrice: price, confirmation, targets, risk, reward, rr, eligible: status === 'confirmed' && blockers.length === 0,
      blockers, checklist, orderBlockId: triggerBlock?.id ?? null, discardedAt,
      discardReason: discardReason ?? (range.status !== 'active' ? `setup-${range.status}` : null),
      aPlus: { ...range.aPlus },
      monitoringMissingBars, monitoringCalendarVerified: false,
      expiresAt: cutoff, requiresFreshConfirmation: expired || discardedAt !== null || (triggerTime !== null && (confirmed1H.length === 0 || confirmationBias.direction !== range.direction || opposingAtConfirmation.length > 0)),
    });
    if (triggerTime !== null) {
      const afterTrigger = intraday.filter(x => x.time >= triggerTime && x.time < cutoff && (range.retirementObservedAt === null || x.time < range.retirementObservedAt));
      const objectiveBar = selectedTarget === null ? null : afterTrigger.find(bar => sign > 0 ? bar.high >= selectedTarget.price : bar.low <= selectedTarget.price) ?? null;
      let previousExtreme = null;
      let timeBar = null;
      for (let i = 1; i < intraday.length; i++) {
        const bar = intraday[i];
        const previous = intraday[i - 1];
        if (bar.time < triggerTime || bar.time >= cutoff || (range.retirementObservedAt !== null && bar.time >= range.retirementObservedAt) || previous.endTime !== bar.time) continue;
        if (sign > 0 ? bar.high > previous.high : bar.low < previous.low) {
          previousExtreme = sign > 0 ? previous.high : previous.low;
          timeBar = bar;
          break;
        }
      }
      const stopTargetAmbiguous = selectedTarget !== null && afterTrigger.some(bar =>
        (sign > 0 ? bar.low <= stop && bar.high >= selectedTarget.price : bar.high >= stop && bar.low <= selectedTarget.price));
      const reasons = [];
      if (range.status !== 'active') reasons.push(`setup-${range.status}`);
      if (discardReason === 'planned-stop-touched') reasons.push('price-stop');
      if (selectedRange?.status === 'completed') reasons.push('first-selected-target-completed');
      if (selectedRange?.status === 'invalidated') reasons.push('selected-target-invalidated');
      if (!sessionOpen(asOf)) reasons.push('session-cutoff-or-closed');
      const firstCutoffAfterTrigger = cutoff;
      if (asOf >= firstCutoffAfterTrigger) reasons.push('session-cutoff-after-trigger');
      if (stopTargetAmbiguous) reasons.push('stop-target-sequence-unknown');
      exits.push({
        setupId: range.id, direction: range.direction, stop, target: selectedTarget?.price ?? null,
        selectedTarget, selectedTargetStatus: selectedRange?.status ?? null,
        cutoff: '15:30', rules: ['price-stop', 'first-target', 'setup-or-target-invalidation', 'session-cutoff'],
        status: reasons.length ? 'exit-required' : 'monitor', reasons,
        positionKnown: false, stopTargetAmbiguous, positionCarryoverAllowed: false, firstCutoffAfterTrigger,
        policy: 'objective-based',
        objectiveBasedExit: { label: 'Objective-Based Exit', ...touchObservation(objectiveBar, selectedTarget?.price ?? null) },
        originalTimeBasedExit: { label: 'Original Time-Based Exit', timeframe: '15M', rule: sign > 0 ? 'New candle strictly takes previous candle high; close beyond is not required.' : 'New candle strictly takes previous candle low; close beyond is not required.', ...touchObservation(timeBar, previousExtreme) },
        management: managementGuidance(range, ranges, intraday, triggerTime, entryReference, stop, cutoff, selectedRange, price, asOf),
      });
    }
  }
  if (intraday.length < DEFAULTS.atrPeriod) limitations.push('Insufficient 15M ATR warmup; ATR-qualified order blocks unavailable and stop buffer uses declared formation-span fallback.');
  return { orderBlocks, signals, exits, developing1H: oneHourContext(frames, intraday, asOf) };
}

function smtFor(symbol, marketResults) {
  const result = [];
  const bars = marketResults[symbol].timeframes.find(x => x.timeframe === '15M').confirmedBars;
  if (bars.length < 2) return result;
  const current = bars.at(-1);
  const previous = bars.at(-2);
  for (const [peer, market] of Object.entries(marketResults)) {
    if (peer === symbol) continue;
    const peerBars = market.timeframes.find(x => x.timeframe === '15M').confirmedBars;
    const alignedPrevious = peerBars.find(x => x.time === previous.time);
    const alignedCurrent = peerBars.find(x => x.time === current.time);
    if (!alignedPrevious || !alignedCurrent) continue;
    if (current.low < previous.low && alignedCurrent.low >= alignedPrevious.low) result.push({
      peer, timeframe: '15M', direction: 'bullish', at: current.endTime, supportingOnly: true,
      description: 'This index made a lower low; the timestamp-aligned peer did not. Two-bar comparison, not a confirmed swing divergence.',
    });
    if (current.high > previous.high && alignedCurrent.high <= alignedPrevious.high) result.push({
      peer, timeframe: '15M', direction: 'bearish', at: current.endTime, supportingOnly: true,
      description: 'This index made a higher high; the timestamp-aligned peer did not. Two-bar comparison, not a confirmed swing divergence.',
    });
  }
  return result;
}

/**
 * Analyze supplied OHLC histories without mutating them or retaining hidden state.
 * @param {Record<string, {daily?: Array, intraday?: Array}>} markets
 * @param {number} asOf Epoch milliseconds. The caller should persist it for replay.
 * @returns {object} JSON-safe, versioned analytics, never executable orders.
 */
export function analyzeMarkets(markets, asOf = Date.now()) {
  if (!markets || typeof markets !== 'object' || Array.isArray(markets)) throw new TypeError('markets must be an object keyed by symbol');
  if (typeof asOf !== 'number' || !Number.isFinite(asOf) || asOf < 0 || asOf > 8.64e15 - 32 * DAY) throw new TypeError('asOf must be a finite epoch-millisecond timestamp');
  const results = {};
  for (const symbol of Object.keys(markets).sort()) {
    const input = markets[symbol] ?? {};
    const limitations = [];
    const daily = normalize(input.daily, 'daily', asOf, limitations);
    const intraday = normalize(input.intraday, 'intraday', asOf, limitations);
    const frames = buildFrames(daily, intraday, asOf, limitations);
    const { ranges, completeAndCreate } = replayRanges(symbol, frames, intraday);
    const activeRanges = ranges.filter(x => x.status === 'active');
    const retiredRanges = ranges.filter(x => x.status !== 'active');
    const lastIntraday = intraday.at(-1);
    const lastDaily = frames.D.confirmedBars.at(-1);
    const latest = !lastIntraday ? lastDaily : !lastDaily || lastIntraday.endTime >= lastDaily.endTime ? lastIntraday : lastDaily;
    const lastPrice = latest?.close ?? null;
    const bias = computeBias(activeRanges);
    const analytics = signalAnalysis(ranges, frames, asOf, lastPrice, bias, limitations);
    Object.defineProperty(results, symbol, { enumerable: true, configurable: true, writable: true, value: {
      symbol, asOf, lastPrice, lastBarTime: latest?.endTime ?? null,
      timeframes: TIMEFRAMES.map(timeframe => ({
        ...frames[timeframe], activeRanges: activeRanges.filter(x => x.timeframe === timeframe), retiredRanges: retiredRanges.filter(x => x.timeframe === timeframe),
      })),
      activeRanges, retiredRanges, bias,
      opposingIntermediate: activeRanges.filter(x => INTERMEDIATE.includes(x.timeframe) && x.direction !== bias.direction),
      completeAndCreate, ...analytics,
      targetStacks: { bullish: targetsFor(activeRanges, lastPrice, 'bullish'), bearish: targetsFor(activeRanges, lastPrice, 'bearish') },
      smt: [], limitations,
    } });
  }
  for (const symbol of Object.keys(results)) results[symbol].smt = smtFor(symbol, results);
  return {
    schemaVersion: 1, asOf, timeZone: 'Asia/Kolkata',
    session: { open: '09:15', close: '15:30', isOpen: sessionOpen(asOf) ? null : false, scheduleOpen: sessionOpen(asOf), calendarVerified: false },
    defaults: structuredClone(DEFAULTS), limitations: [...LIMITATIONS], markets: results,
  };
}
