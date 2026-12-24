export const TANDEM_SYMBOLS = {
  nifty: 'NSE:NIFTY50-INDEX', bank: 'NSE:NIFTYBANK-INDEX', sensex: 'BSE:SENSEX-INDEX',
  hdfc: 'NSE:HDFCBANK-EQ', icici: 'NSE:ICICIBANK-EQ',
} as const;

export type TandemCandleInput = { time: number; open: number; high: number; low: number; close: number; volume?: number };
export type TandemMarketInput = { daily?: TandemCandleInput[]; intraday?: TandemCandleInput[]; status?: string };
export type TandemMarketsInput = Record<string, TandemMarketInput>;
export type TandemOptions = {
  syncBars: 0 | 1; executionTimeframe: 1 | 3; triggerMode: 'breakout' | 'retest';
  executionWindows: { start: string; end: string }[];
  minBodyRatio: number; bankMinBodyRatio: number; bankMinRelativeMove: number; minCloseLocation: number;
  requireStockVolume: boolean; maxSetupAgeMinutes: number; maxEntryAgeMinutes: number;
  maxFreshnessMinutes: number; pivotLeft: number; pivotRight: number; minRR: number; stopBufferPercent: number;
};
export type TandemBar = TandemCandleInput & { endTime: number };
type Direction = 'bullish' | 'bearish';
type LevelType = 'PDH' | 'PDL' | 'ORH' | 'ORL' | 'SWING_HIGH' | 'SWING_LOW';
export type TandemLevel = {
  id: string; symbol: string; type: LevelType; timeframe: string; price: number;
  direction: Direction; registeredAt: number; pivotTime: number; sessionDate: string;
};
type Frame = { timeframe: string; confirmedBars: TandemBar[]; direction: Direction | 'neutral'; lastBar: TandemBar | null };
type Quality = { status: string; rejectedCandles: number; duplicateMinutes: number; missingCurrentMinutes: number; reasons: string[]; ready: boolean };
type Market = {
  symbol: string; daily: TandemBar[]; frames: Frame[]; levels: TandemLevel[];
  nearLevels: { above: TandemLevel[]; below: TandemLevel[] }; dataQuality: Quality;
  lastPrice: number | null; lastBarTime: number | null;
};
type BreakEvent = {
  id: string; type: 'break'; symbol: string; direction: Direction; level: TandemLevel;
  time: number; bar: TandemBar; bodyRatio: number; paired: boolean;
};
type Event = { id: string; type: string; time: number; setupId?: string; symbol?: string; reason?: string; direction?: Direction; levelId?: string };
export type TandemBankParticipation = {
  symbol: string; direction: Direction; time: number; passed: boolean; reasons: string[];
  bodyRatio: number | null; relativeMove: number | null; closeLocation: number | null;
  volume: { status: 'rising' | 'not-rising' | 'unavailable'; current: number | null; prior: number | null; required: boolean };
};
type Target = { levelId: string; type: LevelType; timeframe: string; price: number; knownAt: number };
type Trail = { timeframe: '3M' | '5M'; price: number; pivotTime: number; confirmedAt: number; advisoryOnly: true };
export type TandemPlan = {
  time: number; direction: Direction; executionTimeframe: '1M' | '3M'; triggerMode: 'breakout' | 'retest';
  entryReference: number; stop: number; stopBuffer: number; targets: Target[]; risk: number; reward: number; rr: number;
  freshUntil: number; expiresAt: number; analyticalOnly: true; executed: false;
};
export type TandemSetup = {
  id: string; direction: Direction; levelType: LevelType; pairedAt: number;
  confirmations: { nifty: BreakEvent; bank: BreakEvent }; banks: TandemBankParticipation[];
  executionLevel: number | null; structuralStop: number | null; targetSnapshot: Target[];
  expiresAt: number; breakoutAt: number | null; triggerTime: number | null;
  status: 'waiting' | 'confirmed' | 'cancelled' | 'expired' | 'exit-required';
  reasons: string[]; eligible: boolean; eligibleAtConfirmation: boolean; plan: TandemPlan | null;
  endedAt: number | null; exitReasons: string[]; trailObservations: Trail[];
};

const MINUTE = 60_000;
const OFFSET = 330 * MINUTE;
const OPEN = 9 * 60 + 15;
const CLOSE = 15 * 60 + 30;
const SYMBOLS = Object.values(TANDEM_SYMBOLS);
const INDEXES: string[] = [TANDEM_SYMBOLS.nifty, TANDEM_SYMBOLS.bank, TANDEM_SYMBOLS.sensex];
const STOCKS = [TANDEM_SYMBOLS.hdfc, TANDEM_SYMBOLS.icici];
const DEFAULTS: TandemOptions = {
  syncBars: 0, executionTimeframe: 1, triggerMode: 'breakout',
  executionWindows: [{ start: '09:30', end: '10:30' }, { start: '13:30', end: '15:00' }],
  minBodyRatio: 0.6, bankMinBodyRatio: 0.5, bankMinRelativeMove: 0.5, minCloseLocation: 0.65,
  requireStockVolume: false, maxSetupAgeMinutes: 15, maxEntryAgeMinutes: 3, maxFreshnessMinutes: 2,
  pivotLeft: 2, pivotRight: 2, minRR: 1, stopBufferPercent: 0.02,
};

function clock(value: string) {
  if (typeof value !== 'string' || !/^\d{2}:\d{2}$/.test(value)) throw new TypeError('Clock must use HH:MM IST.');
  const [hour, minute] = value.split(':').map(Number);
  if (hour > 23 || minute > 59) throw new RangeError('Invalid IST clock.');
  return hour * 60 + minute;
}

export function normalizeTandemOptions(input: Partial<TandemOptions> = {}): TandemOptions {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Options must be an object.');
  for (const key of Object.keys(input)) if (!Object.hasOwn(DEFAULTS, key)) throw new TypeError(`Unknown Tandem option: ${key}`);
  const result = { ...DEFAULTS, ...input, executionWindows: (input.executionWindows ?? DEFAULTS.executionWindows).map(window => ({ ...window })) };
  const ranges: Record<string, [number, number]> = {
    minBodyRatio: [0.1, 1], bankMinBodyRatio: [0.1, 1], bankMinRelativeMove: [0, 5], minCloseLocation: [0.5, 1],
    maxSetupAgeMinutes: [1, 60], maxEntryAgeMinutes: [1, 30], maxFreshnessMinutes: [1, 15],
    pivotLeft: [1, 10], pivotRight: [1, 10], minRR: [0, 10], stopBufferPercent: [0, 1],
  };
  for (const [key, [min, max]] of Object.entries(ranges)) {
    const value = result[key as keyof TandemOptions];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new RangeError(`Invalid ${key}.`);
  }
  for (const key of ['pivotLeft', 'pivotRight'] as const) if (!Number.isInteger(result[key])) throw new RangeError(`${key} must be an integer.`);
  if (result.syncBars !== 0 && result.syncBars !== 1) throw new RangeError('syncBars must be 0 or 1.');
  if (result.executionTimeframe !== 1 && result.executionTimeframe !== 3) throw new RangeError('executionTimeframe must be 1 or 3.');
  if (!['breakout', 'retest'].includes(result.triggerMode)) throw new TypeError('Invalid triggerMode.');
  if (typeof result.requireStockVolume !== 'boolean') throw new TypeError('requireStockVolume must be boolean.');
  if (!result.executionWindows.length || result.executionWindows.length > 4) throw new RangeError('Supply one to four execution windows.');
  let priorEnd = OPEN;
  for (const window of result.executionWindows) {
    if (Object.keys(window).some(key => key !== 'start' && key !== 'end')) throw new TypeError('Unknown execution window field.');
    const start = clock(window.start), end = clock(window.end);
    if (start < OPEN || end > CLOSE || start >= end || start < priorEnd) throw new RangeError('Execution windows must be ordered, nonoverlapping, within 09:15-15:30 IST.');
    priorEnd = end;
  }
  return result;
}

function dateOf(time: number) { return new Date(time + OFFSET).toISOString().slice(0, 10); }
function sessionOpen(date: string) { return Date.parse(`${date}T09:15:00+05:30`); }
function sessionClose(date: string) { return sessionOpen(date) + (CLOSE - OPEN) * MINUTE; }
function inWindow(time: number, options: TandemOptions) {
  const minute = ((time + OFFSET) % 86_400_000) / MINUTE;
  return options.executionWindows.some(window => minute >= clock(window.start) && minute < clock(window.end));
}
function body(bar: TandemBar) { return bar.high > bar.low ? Math.abs(bar.close - bar.open) / (bar.high - bar.low) : 0; }
function location(bar: TandemBar, direction: Direction) {
  return bar.high > bar.low ? (direction === 'bullish' ? bar.close - bar.low : bar.high - bar.close) / (bar.high - bar.low) : 0;
}
function beyond(price: number, level: number, direction: Direction) { return direction === 'bullish' ? price > level : price < level; }
function touched(bar: TandemBar, level: number, direction: Direction) { return direction === 'bullish' ? bar.high >= level : bar.low <= level; }
function strong(bar: TandemBar, direction: Direction, ratio: number, options: TandemOptions) {
  return beyond(bar.close, bar.open, direction) && body(bar) >= ratio && location(bar, direction) >= options.minCloseLocation;
}
function frame(market: Market, size: number) { return market.frames.find(item => item.timeframe === `${size}M`)!.confirmedBars; }

function normalize(rows: TandemCandleInput[] | undefined, daily: boolean, symbol: string, asOf: number) {
  const bars = new Map<number, TandemBar>();
  const duplicates = new Set<number>();
  let rejected = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || !Number.isInteger(row.time) || row.time < 1_000_000_000 || row.time > 10_000_000_000) {
      rejected++; continue;
    }
    const rawTime = row.time * 1000, date = dateOf(rawTime), start = sessionOpen(date);
    const time = daily ? start : rawTime;
    const endTime = daily ? sessionClose(date) : time + MINUTE;
    // An unclosed row cannot affect even quality diagnostics in an earlier replay.
    if (endTime > asOf) continue;
    if (![row.open, row.high, row.low, row.close].every(Number.isFinite) || Math.min(row.open, row.high, row.low, row.close) <= 0 ||
      row.high < Math.max(row.open, row.close, row.low) || row.low > Math.min(row.open, row.close)) { rejected++; continue; }
    if (!daily && (time < start || endTime > sessionClose(date) || (time - start) % MINUTE !== 0)) { rejected++; continue; }
    if (duplicates.has(time)) continue;
    if (bars.has(time)) { bars.delete(time); duplicates.add(time); continue; }
    const bar: TandemBar = { time, endTime, open: row.open, high: row.high, low: row.low, close: row.close };
    if (!INDEXES.includes(symbol) && Number.isFinite(row.volume) && row.volume! >= 0) bar.volume = row.volume;
    bars.set(time, bar);
  }
  return { bars: [...bars.values()].sort((a, b) => a.time - b.time), rejected, duplicates: duplicates.size };
}

function aggregate(bars: TandemBar[], minutes: number): TandemBar[] {
  if (minutes === 1) return bars;
  const groups = new Map<number, TandemBar[]>();
  for (const bar of bars) {
    const start = sessionOpen(dateOf(bar.time));
    const key = start + Math.floor((bar.time - start) / (minutes * MINUTE)) * minutes * MINUTE;
    const group = groups.get(key) ?? [];
    group.push(bar); groups.set(key, group);
  }
  const result: TandemBar[] = [];
  for (const [time, parts] of groups) {
    if (parts.length !== minutes || parts.some((bar, i) => bar.time !== time + i * MINUTE)) continue;
    const bar: TandemBar = {
      time, endTime: time + minutes * MINUTE, open: parts[0].open, close: parts.at(-1)!.close,
      high: Math.max(...parts.map(part => part.high)), low: Math.min(...parts.map(part => part.low)),
    };
    if (parts.every(part => part.volume !== undefined)) bar.volume = parts.reduce((sum, part) => sum + part.volume!, 0);
    result.push(bar);
  }
  return result;
}

function levelsFor(market: Market, asOf: number, options: TandemOptions): TandemLevel[] {
  const levels: TandemLevel[] = [], date = dateOf(asOf), start = sessionOpen(date);
  const add = (type: LevelType, timeframe: string, price: number, registeredAt: number, pivotTime: number) => {
    levels.push({ id: `${market.symbol}:${type}:${timeframe}:${pivotTime}`, symbol: market.symbol, type, timeframe, price,
      registeredAt, pivotTime, sessionDate: date, direction: ['PDH', 'ORH', 'SWING_HIGH'].includes(type) ? 'bullish' : 'bearish' });
  };
  const prior = market.daily.filter(bar => bar.endTime <= start).at(-1);
  if (prior) { add('PDH', 'D', prior.high, start, prior.time); add('PDL', 'D', prior.low, start, prior.time); }
  const opening = frame(market, 15).find(bar => bar.time === start);
  if (opening) { add('ORH', '15M', opening.high, opening.endTime, opening.time); add('ORL', '15M', opening.low, opening.endTime, opening.time); }
  const sizes = market.symbol === TANDEM_SYMBOLS.sensex ? [1, 3, 5, 15, 30] : [5];
  for (const size of sizes) {
    const bars = frame(market, size);
    for (let i = options.pivotLeft; i < bars.length - options.pivotRight; i++) {
      const pivot = bars[i], left = bars.slice(i - options.pivotLeft, i), right = bars.slice(i + 1, i + options.pivotRight + 1);
      const window = [...left, pivot, ...right];
      if (window.some((bar, n) => dateOf(bar.time) !== dateOf(pivot.time) || (n && bar.time !== window[n - 1].endTime))) continue;
      const registeredAt = right.at(-1)!.endTime;
      if (registeredAt > asOf) continue;
      if (left.every(bar => bar.high < pivot.high) && right.every(bar => bar.high < pivot.high)) add('SWING_HIGH', `${size}M`, pivot.high, registeredAt, pivot.time);
      if (left.every(bar => bar.low > pivot.low) && right.every(bar => bar.low > pivot.low)) add('SWING_LOW', `${size}M`, pivot.low, registeredAt, pivot.time);
    }
  }
  return levels.sort((a, b) => a.registeredAt - b.registeredAt || a.id.localeCompare(b.id));
}

function cleanLevel(market: Market, level: TandemLevel, time: number) {
  if (level.registeredAt > time) return false;
  const crossed = frame(market, 1).some(bar => bar.time >= level.registeredAt && bar.endTime <= time && touched(bar, level.price, level.direction));
  if (crossed) return false;
  // A daily extreme with unobserved chronology cannot be advertised as a clean old swing target.
  return !market.daily.some(bar => {
    if (bar.endTime <= level.registeredAt || bar.endTime > time || !touched(bar, level.price, level.direction)) return false;
    const parts = frame(market, 1).filter(part => part.time >= bar.time && part.endTime <= bar.endTime);
    if (parts.filter(part => part.time >= level.registeredAt).length < (bar.endTime - Math.max(bar.time, level.registeredAt)) / MINUTE) return true;
    return level.direction === 'bullish' ? bar.high > Math.max(...parts.map(part => part.high)) : bar.low < Math.min(...parts.map(part => part.low));
  });
}

function bankParticipation(market: Market, direction: Direction, time: number, options: TandemOptions): TandemBankParticipation {
  const bars = frame(market, 5).filter(bar => bar.endTime <= time);
  const current = bars.at(-1), prior = bars.at(-2), reasons: string[] = [];
  const valid = !!current && !!prior && current.endTime === time && prior.endTime === current.time && dateOf(prior.time) === dateOf(current.time);
  const bodyRatio = valid ? body(current) : null;
  const relativeMove = valid && prior.high > prior.low ? (direction === 'bullish' ? current.close - prior.close : prior.close - current.close) / (prior.high - prior.low) : null;
  const closeLocation = valid ? location(current, direction) : null;
  const hasVolume = valid && current.volume !== undefined && prior.volume !== undefined && current.volume > 0 && prior.volume > 0;
  const volume: TandemBankParticipation['volume'] = {
    status: hasVolume ? current.volume! > prior.volume! ? 'rising' : 'not-rising' : 'unavailable',
    current: hasVolume ? current.volume! : null, prior: hasVolume ? prior.volume! : null, required: options.requireStockVolume,
  };
  if (!valid) reasons.push('Missing contiguous current/prior closed stock 5M bars.');
  if (valid && !strong(current, direction, options.bankMinBodyRatio, options)) reasons.push('Stock candle lacks directional body/close-location strength.');
  if (relativeMove === null || relativeMove < options.bankMinRelativeMove) reasons.push('Stock move is insufficient relative to its own prior 5M range.');
  if (volume.status === 'not-rising') reasons.push('Actual stock volume is not rising versus its prior 5M bar.');
  if (volume.status === 'unavailable' && options.requireStockVolume) reasons.push('Required actual stock volume is unavailable.');
  return { symbol: market.symbol, direction, time, passed: !reasons.length, reasons, bodyRatio, relativeMove, closeLocation, volume };
}

function currentQuality(market: Market, input: TandemMarketInput, asOf: number, rejected: number, duplicates: number, options: TandemOptions): Quality {
  const date = dateOf(asOf), start = sessionOpen(date), end = Math.min(Math.floor(asOf / MINUTE) * MINUTE, sessionClose(date));
  const bars = frame(market, 1), observed = new Set(bars.filter(bar => bar.time >= start).map(bar => bar.time));
  let missing = 0;
  for (let time = start; time < end; time += MINUTE) if (!observed.has(time)) missing++;
  const last = bars.at(-1), reasons: string[] = [];
  if (!last || dateOf(last.time) !== date) reasons.push('No closed current-session 1M data.');
  if (last && asOf - last.endTime > options.maxFreshnessMinutes * MINUTE) reasons.push('Closed 1M data are stale.');
  if (missing) reasons.push(`${missing} current-session 1M candles missing; no inferred bars.`);
  if (rejected) reasons.push(`${rejected} malformed candles rejected.`);
  if (duplicates) reasons.push(`${duplicates} duplicate timestamps quarantined.`);
  if (input.status && !['ready', 'partial'].includes(input.status)) reasons.push(`Source status ${input.status} is not usable.`);
  if (INDEXES.includes(market.symbol) && !market.daily.some(bar => bar.endTime <= start)) reasons.push('Previous closed daily session is unavailable.');
  return { status: input.status ?? 'observed', rejectedCandles: rejected, duplicateMinutes: duplicates, missingCurrentMinutes: missing, reasons, ready: !reasons.length };
}

export function analyzeTandemMarkets(inputs: TandemMarketsInput, asOf = Date.now(), inputOptions: Partial<TandemOptions> = {}) {
  if (!Number.isFinite(asOf) || asOf < 1_000_000_000_000 || asOf > 10_000_000_000_000) throw new RangeError('asOf must be epoch milliseconds.');
  const options = normalizeTandemOptions(inputOptions), date = dateOf(asOf), start = sessionOpen(date), cutoff = sessionClose(date);
  const markets: Record<string, Market> = {};
  for (const symbol of SYMBOLS) {
    const input = inputs?.[symbol] ?? {}, intraday = normalize(input.intraday, false, symbol, asOf), daily = normalize(input.daily, true, symbol, asOf);
    const frames = [1, 3, 5, 15, 30].map(size => {
      const bars = aggregate(intraday.bars, size), latest = bars.at(-1), prior = bars.at(-2);
      return { timeframe: `${size}M`, confirmedBars: bars, lastBar: latest ?? null,
        direction: latest && prior ? latest.close > prior.close ? 'bullish' as const : latest.close < prior.close ? 'bearish' as const : 'neutral' as const : 'neutral' as const };
    });
    const market: Market = { symbol, daily: daily.bars, frames, levels: [], nearLevels: { above: [], below: [] },
      dataQuality: { status: 'observed', rejectedCandles: 0, duplicateMinutes: 0, missingCurrentMinutes: 0, reasons: [], ready: false },
      lastPrice: intraday.bars.at(-1)?.close ?? null, lastBarTime: intraday.bars.at(-1)?.endTime ?? null };
    market.levels = levelsFor(market, asOf, options);
    market.dataQuality = currentQuality(market, input, asOf, intraday.rejected + daily.rejected, intraday.duplicates + daily.duplicates, options);
    const clean = market.levels.filter(level => cleanLevel(market, level, asOf));
    market.nearLevels.above = clean.filter(level => level.price > (market.lastPrice ?? Infinity)).sort((a, b) => a.price - b.price).slice(0, 8);
    market.nearLevels.below = clean.filter(level => level.price < (market.lastPrice ?? 0)).sort((a, b) => b.price - a.price).slice(0, 8);
    markets[symbol] = market;
  }
  const nifty = markets[TANDEM_SYMBOLS.nifty], bank = markets[TANDEM_SYMBOLS.bank], sensex = markets[TANDEM_SYMBOLS.sensex];
  const breaks: BreakEvent[] = [];
  for (const market of [nifty, bank]) {
    const bars = frame(market, 5).filter(bar => bar.time >= start);
    for (const level of market.levels) {
      let consumed = false;
      const priorHistory = frame(market, 1).some(bar => bar.time >= level.registeredAt && bar.endTime <= start && touched(bar, level.price, level.direction));
      if (priorHistory) continue;
      for (let i = 0; i < bars.length; i++) {
        const bar = bars[i], prior = bars[i - 1];
        if (level.registeredAt > bar.time || consumed) continue;
        if (!beyond(bar.close, level.price, level.direction)) continue;
        consumed = true;
        // No first-bar gap entry, weak-cross catch-up, or post-registration missing-bar reconstruction.
        if (!prior || prior.endTime !== bar.time || beyond(prior.close, level.price, level.direction) || !strong(bar, level.direction, options.minBodyRatio, options)) continue;
        if (frame(market, 1).filter(part => part.time >= Math.max(start, level.registeredAt) && part.endTime <= bar.endTime).length !== (bar.endTime - Math.max(start, level.registeredAt)) / MINUTE) continue;
        breaks.push({ id: `${level.id}:break:${bar.endTime}`, type: 'break', symbol: market.symbol, direction: level.direction, level,
          time: bar.endTime, bar: { ...bar }, bodyRatio: body(bar), paired: false });
      }
    }
  }
  breaks.sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
  const events: Event[] = breaks.map(event => ({ id: event.id, type: 'break', time: event.time, symbol: event.symbol, direction: event.direction, levelId: event.level.id }));
  const setups: TandemSetup[] = [];
  const minuteMaps = new Map<string, Map<number, TandemBar>>(SYMBOLS.map(symbol => [symbol, new Map(frame(markets[symbol], 1).map(bar => [bar.endTime, bar]))]));
  const breakAlive = (event: BreakEvent, time: number) => frame(markets[event.symbol], 1).filter(bar => bar.time >= event.time && bar.endTime <= time)
    .every(bar => beyond(bar.close, event.level.price, event.direction));
  for (const event of breaks) {
    if (event.paired) continue;
    const peer = breaks.find(candidate => !candidate.paired && candidate.symbol !== event.symbol && candidate.direction === event.direction &&
      candidate.level.type === event.level.type && candidate.time <= event.time && event.time - candidate.time <= options.syncBars * 5 * MINUTE && breakAlive(candidate, event.time));
    if (!peer) continue;
    event.paired = true; peer.paired = true;
    const confirmationNifty = event.symbol === nifty.symbol ? event : peer, confirmationBank = event.symbol === bank.symbol ? event : peer;
    const pairedAt = event.time, direction = event.direction;
    const banks = STOCKS.map(symbol => bankParticipation(markets[symbol], direction, pairedAt, options));
    const reference = frame(sensex, 5).find(bar => bar.endTime === pairedAt);
    const executionLevel = reference ? direction === 'bullish' ? reference.high : reference.low : null;
    const structuralStop = reference ? direction === 'bullish' ? reference.low : reference.high : null;
    const targets = reference ? sensex.levels.filter(level => level.direction === direction && cleanLevel(sensex, level, pairedAt) && beyond(level.price, executionLevel!, direction))
      .sort((a, b) => direction === 'bullish' ? a.price - b.price : b.price - a.price)
      .filter((level, i, all) => all.findIndex(other => other.price === level.price) === i)
      .map(level => ({ levelId: level.id, type: level.type, timeframe: level.timeframe, price: level.price, knownAt: level.registeredAt })) : [];
    const reasons: string[] = [];
    if (!banks.every(item => item.passed)) reasons.push('Both HDFC Bank and ICICI Bank must participate at paired confirmation.');
    if (!reference) reasons.push('No complete aligned Sensex 5M reference candle.');
    if (!targets.length) reasons.push('No clean preknown Sensex structural target beyond execution level.');
    if (!inWindow(pairedAt, options)) reasons.push('Paired confirmation is outside configured IST execution windows.');
    const setup: TandemSetup = { id: `tandem:${confirmationNifty.id}|${confirmationBank.id}`, direction, levelType: event.level.type,
      pairedAt, confirmations: { nifty: { ...confirmationNifty, paired: true }, bank: { ...confirmationBank, paired: true } }, banks,
      executionLevel, structuralStop, targetSnapshot: targets, expiresAt: Math.min(pairedAt + options.maxSetupAgeMinutes * MINUTE, cutoff),
      breakoutAt: null, triggerTime: null, status: reasons.length ? 'cancelled' : 'waiting', reasons, eligible: false,
      eligibleAtConfirmation: false, plan: null, endedAt: reasons.length ? pairedAt : null, exitReasons: [], trailObservations: [] };
    setups.push(setup);
    events.push({ id: `${setup.id}:paired`, type: 'paired-confirmation', time: pairedAt, setupId: setup.id, direction });
  }

  const execution = new Map(frame(sensex, options.executionTimeframe).map(bar => [bar.endTime, bar]));
  const finish = (setup: TandemSetup, time: number, reason: string) => {
    setup.status = setup.plan ? 'exit-required' : 'cancelled'; setup.endedAt = time;
    if (setup.plan) setup.exitReasons.push(reason); else setup.reasons.push(reason);
    events.push({ id: `${setup.id}:${reason}:${time}`, type: setup.plan ? 'exit-observed' : 'cohort-cancelled', time, setupId: setup.id, reason });
  };
  for (const setup of setups) {
    if (setup.status === 'cancelled') continue;
    for (let time = setup.pairedAt + MINUTE; time <= Math.min(asOf, cutoff); time += MINUTE) {
      const n = minuteMaps.get(nifty.symbol)!.get(time), b = minuteMaps.get(bank.symbol)!.get(time), s = minuteMaps.get(sensex.symbol)!.get(time);
      if (!n || !b || !s || STOCKS.some(symbol => !minuteMaps.get(symbol)!.has(time))) { finish(setup, time, 'Missing post-confirmation 1M monitoring data.'); break; }
      if (!beyond(n.close, setup.confirmations.nifty.level.price, setup.direction) || !beyond(b.close, setup.confirmations.bank.level.price, setup.direction)) {
        finish(setup, time, 'Hard divergence: an NSE index lost its broken level on a closed 1M candle.'); break;
      }
      const stop = setup.plan?.stop ?? (setup.direction === 'bullish' ? setup.structuralStop! * (1 - options.stopBufferPercent / 100) : setup.structuralStop! * (1 + options.stopBufferPercent / 100));
      if (setup.direction === 'bullish' ? s.low <= stop : s.high >= stop) { finish(setup, time, 'Sensex structural stop touched; OHLC sequence/fill unknown.'); break; }
      const target = setup.plan?.targets[0] ?? setup.targetSnapshot[0];
      if (target && touched(s, target.price, setup.direction)) { finish(setup, time, setup.plan ? 'Sensex first structural target touched; no fill asserted.' : 'Sensex target touched before entry confirmation; cohort cannot revive.'); break; }
      if (setup.plan) continue;
      if (time >= setup.expiresAt || !inWindow(time, options)) { setup.status = 'expired'; setup.endedAt = time; setup.reasons.push('Cohort expired before a valid Sensex trigger.'); break; }
      const bar = execution.get(time);
      if (!bar || bar.time < setup.pairedAt || !strong(bar, setup.direction, options.minBodyRatio, options)) continue;
      const isBreak = beyond(bar.close, setup.executionLevel!, setup.direction);
      if (!isBreak) continue;
      if (setup.breakoutAt === null) {
        setup.breakoutAt = time;
        events.push({ id: `${setup.id}:sensex-break:${time}`, type: 'sensex-breakout', time, setupId: setup.id });
        if (options.triggerMode === 'retest') continue;
      }
      if (options.triggerMode === 'retest' && (bar.time < setup.breakoutAt || (setup.direction === 'bullish' ? bar.low > setup.executionLevel! : bar.high < setup.executionLevel!))) continue;
      const targets = setup.targetSnapshot.filter(item => beyond(item.price, bar.close, setup.direction));
      const risk = Math.abs(bar.close - stop), reward = targets.length ? Math.abs(targets[0].price - bar.close) : 0, rr = risk > 0 ? reward / risk : 0;
      if (!targets.length || risk <= 0 || rr < options.minRR) { finish(setup, time, 'Sensex trigger lacks a valid structural target or configured minimum RR.'); break; }
      setup.triggerTime = time;
      setup.plan = { time, direction: setup.direction, executionTimeframe: `${options.executionTimeframe}M`, triggerMode: options.triggerMode,
        entryReference: bar.close, stop, stopBuffer: Math.abs(stop - setup.structuralStop!), targets: targets.map(item => ({ ...item })), risk, reward, rr,
        freshUntil: Math.min(time + options.maxEntryAgeMinutes * MINUTE, setup.expiresAt), expiresAt: cutoff, analyticalOnly: true, executed: false };
      setup.status = 'confirmed'; setup.eligibleAtConfirmation = true;
      events.push({ id: `${setup.id}:trigger:${time}`, type: 'sensex-trigger', time, setupId: setup.id, direction: setup.direction });
    }
    if (setup.plan) {
      for (const level of sensex.levels) {
        if (!['3M', '5M'].includes(level.timeframe) || level.registeredAt <= setup.plan.time || level.pivotTime < setup.plan.time || level.registeredAt > (setup.endedAt ?? asOf)) continue;
        if (level.direction === setup.direction || !beyond(level.price, setup.plan.stop, setup.direction)) continue;
        setup.trailObservations.push({ timeframe: level.timeframe as '3M' | '5M', price: level.price, pivotTime: level.pivotTime, confirmedAt: level.registeredAt, advisoryOnly: true });
      }
    }
    if (!setup.endedAt && asOf >= cutoff) { setup.status = 'expired'; setup.endedAt = cutoff; setup.reasons.push('Original session cutoff; no overnight entry or revival.'); }
    if (!setup.plan && !setup.endedAt && asOf >= setup.expiresAt) { setup.status = 'expired'; setup.endedAt = setup.expiresAt; setup.reasons.push('No post-confirmation Sensex trigger before cohort expiry.'); }
  }
  const dataReasons = SYMBOLS.flatMap(symbol => markets[symbol].dataQuality.reasons.map(reason => `${symbol}: ${reason}`));
  const scheduleOpen = asOf >= start && asOf < cutoff;
  for (const setup of setups) setup.eligible = !!setup.plan && setup.status === 'confirmed' && asOf < setup.plan.freshUntil && scheduleOpen && inWindow(asOf, options) && !dataReasons.length;
  const selected = [...setups].sort((a, b) => Number(b.eligible) - Number(a.eligible) || Number(b.eligibleAtConfirmation) - Number(a.eligibleAtConfirmation) || b.pairedAt - a.pairedAt)[0];
  const reasons = [...dataReasons];
  if (!scheduleOpen) reasons.push('Outside the current regular 09:15-15:30 IST session.');
  if (!inWindow(asOf, options)) reasons.push('Outside configured IST execution windows.');
  if (selected) {
    reasons.push(...selected.reasons, ...selected.exitReasons);
    if (selected.plan && asOf >= selected.plan.freshUntil) reasons.push('Immutable entry reference has expired for a new entry.');
    if (selected.status === 'waiting') reasons.push('Awaiting a later closed Sensex execution candle; NSE bias alone is not a signal.');
  } else reasons.push(breaks.length ? 'No synchronized same-level-type Nifty/Bank Nifty 5M break cohort.' : 'No qualifying preknown-level synchronized NSE 5M breaks.');
  const action = selected?.eligible ? selected.direction === 'bullish' ? 'BUY' as const : 'SELL' as const : 'WAIT' as const;
  const stage = action !== 'WAIT' ? 'ENTRY_READY' : dataReasons.length ? 'DATA_BLOCKED' : selected?.status === 'exit-required' ? 'EXIT_REQUIRED' : selected?.status === 'waiting' ? 'AWAITING_SENSEX' : selected?.status === 'confirmed' ? 'MONITOR' : selected?.status === 'cancelled' ? 'CANCELLED' : selected?.status === 'expired' ? 'EXPIRED' : 'AWAITING_PAIRED_BREAK';
  if (!reasons.length) reasons.push('Both NSE 5M breaks, stock participation, and subsequent Sensex execution close confirmed.');
  events.sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
  return {
    schemaVersion: 1, asOf, timeZone: 'Asia/Kolkata', sourceTimeframe: '1M',
    session: { date, open: '09:15', close: '15:30', scheduleOpen, calendarVerified: false, isOpen: scheduleOpen ? null : false },
    defaults: normalizeTandemOptions(), options, markets,
    decision: { action, stage, setupId: selected?.id ?? null, reasons }, setups, plan: selected?.plan ?? null,
    banks: selected?.banks ?? [], events,
    candles: { '1M': frame(sensex, 1), '3M': frame(sensex, 3) },
    limitations: [
      'Analytical closed-candle replay only; BUY/SELL denotes an entry observation, never an order, fill, position, or performance promise.',
      'Execution windows and numeric strength/RR thresholds are configurable research defaults, not validated profitability claims.',
      'Only exact complete 1M constituent bars are aggregated, anchored 09:15 IST; no overnight or shortened tail candles.',
      'Daily levels use the latest supplied fully closed session, not calendar-day subtraction; exchange holiday calendar is not verified.',
      'Old swing targets with daily-proven touches and missing or contradictory minute chronology are not treated as clean.',
      'Strict causal swings require left/right contiguous bars within one session; registration occurs only at the rightmost close.',
      'Synchronization matches level type and direction, never equal numerical index points; default requires the same 5M close.',
      'HDFC and ICICI use their own price ranges and actual stock volume only; index volume is ignored and omitted.',
      options.requireStockVolume ? 'Actual rising stock volume is mandatory.' : 'Stock volume is optional when unavailable; when available it must rise. Missing volume is disclosed, not invented confirmation.',
      'Hard divergence is a closed 1M loss of either fixed NSE broken level; cohort cancellation is permanent even if prices recover.',
      'Stop/target touch ordering inside a candle is unknown; pre-trigger target/stop touches cancel conservatively, no intrabar execution inferred.',
      '3M/5M trail observations are confirmed causal pivots, advisory only, with no assumed stop modification.',
      'Options/OI/chain confluence are separate optional analysis; this engine does not claim gamma confirmation or require options data.',
    ],
  };
}

export type TandemAnalysis = ReturnType<typeof analyzeTandemMarkets>;
