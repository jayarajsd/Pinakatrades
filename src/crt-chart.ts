import { list, record, targetLevels, type Fields, type Value } from './crt-view.ts';

export type ChartCandle = { time: number; endTime?: number; open: number; high: number; low: number; close: number };
export type ChartLevel = { kind: 'reference' | 'objective' | 'entry' | 'stop' | 'tp' | 'quote'; label: string; price: number; tone: 'bullish' | 'bearish' | 'neutral' };
export type ChartMarker = { time: number; price: number; position: 'atPriceTop' | 'atPriceBottom' | 'atPriceMiddle'; shape: 'circle' | 'arrowUp' | 'arrowDown'; label: string; tone: 'bullish' | 'bearish' | 'neutral' };

export function crtFollowViewport(visible: { from: number; to: number } | null, previousCount: number, nextCount: number) {
  if (!visible || previousCount < 1 || nextCount < 1 || visible.to < previousCount - 1.5) return null;
  const delta = nextCount - previousCount;
  return { from: visible.from + delta, to: visible.to + delta };
}

const price = (value: Value | undefined): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
const epoch = (value: Value | undefined): value is number => price(value) && value >= 100_000_000_000 && value <= 8.64e15;
const date = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
const month = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', month: 'short', year: 'numeric' });
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });

export function formatChartTime(time: number, timeframe: string, full = false): string {
  if (!epoch(time)) return 'Unavailable';
  if (full) return `${date.format(time)} ${clock.format(time)} IST`;
  if (timeframe === 'MN') return month.format(time);
  if (timeframe === 'W') return `W ${date.format(time)}`;
  return timeframe === 'D' ? date.format(time) : `${date.format(time)} ${clock.format(time)} IST`;
}

export function normalizeChartCandles(value: Value | undefined, developing = false): ChartCandle[] {
  const unique = new Map<number, ChartCandle>();
  for (const raw of list(value).map(record)) {
    if (!epoch(raw.time) || ![raw.open, raw.high, raw.low, raw.close].every(price) || (!developing && raw.complete === false)) continue;
    const { open, high, low, close } = raw as Fields & { open: number; high: number; low: number; close: number };
    if (low > Math.min(open, close) || high < Math.max(open, close) || low > high) continue;
    const time = Math.floor(raw.time / 1000) * 1000;
    if (raw.endTime != null && (!epoch(raw.endTime) || raw.endTime <= time)) continue;
    unique.set(time, { time, open, high, low, close, ...(epoch(raw.endTime) ? { endTime: raw.endTime } : {}) });
  }
  return [...unique.values()].sort((a, b) => a.time - b.time);
}

/** Close observations belong to the bar ending at that instant, not the next bar. */
export function candleForEvent(bars: ChartCandle[], at: Value | undefined, timeframe: string, atOpen = false): ChartCandle | undefined {
  if (!epoch(at)) return;
  if (atOpen) return bars.find(bar => bar.time === Math.floor(at / 1000) * 1000);
  const duration = ({ '4H': 240, '3H': 180, '2H': 120, '1H': 60, '30M': 30, '15M': 15, '5M': 5, '3M': 3, '1M': 1 } as Record<string, number>)[timeframe];
  return bars.find(bar => {
    let end = bar.endTime;
    if (end === undefined) {
      if (duration) end = bar.time + duration * 60_000;
      else {
        const local = new Date(bar.time + 330 * 60_000);
        if (timeframe === 'MN') end = Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 1) - 330 * 60_000;
        else if (timeframe === 'W') end = bar.time + 7 * 86_400_000;
        else if (timeframe === 'D') end = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), 15, 30) - 330 * 60_000;
        else return false;
      }
    }
    return bar.time < at && at <= end;
  });
}

export function activeChartRanges(frame: Fields | undefined): Fields[] {
  const unique = new Map<string, Fields>();
  for (const range of list(frame?.activeRanges).map(record)) {
    if (typeof range.id === 'string' && range.status === 'active' && range.confirmed !== false && ['bullish', 'bearish'].includes(String(range.direction))) unique.set(range.id, range);
  }
  return [...unique.values()];
}

export function eligibleChartSignal(range: Fields | undefined, signals: Fields[], exits: Fields[], evidenceOnly: boolean, now = Date.now()): Fields | undefined {
  if (!range || range.status !== 'active' || range.confirmed === false || !epoch(range.confirmedAt) || range.confirmedAt > now || evidenceOnly || exits.some(exit => exit.setupId === range.id && exit.status === 'exit-required')) return;
  return signals.filter(signal => signal.setupId === range.id && signal.direction === range.direction && signal.eligible === true && signal.status === 'confirmed'
    && signal.discardedAt == null && signal.expired !== true && signal.requiresFreshConfirmation !== true
    && epoch(signal.triggerTime) && signal.triggerTime <= now
    && (signal.expiresAt == null || (epoch(signal.expiresAt) && signal.expiresAt > now))
    && (signal.freshUntil == null || (epoch(signal.freshUntil) && signal.freshUntil > now))
    && price(signal.entryReference) && price(signal.stop)
    && price(signal.risk) && targetLevels(signal.targets, signal.risk).some(target => price(target.price)
      && (range.direction === 'bullish' ? target.price > Number(signal.entryReference) : target.price < Number(signal.entryReference)))
    && (range.direction === 'bullish' ? signal.stop < signal.entryReference : signal.stop > signal.entryReference))
    .sort((a, b) => Number(b.triggerTime) - Number(a.triggerTime))[0];
}

export function crtChartModel(frame: Fields | undefined, signals: Fields[], exits: Fields[], selectedId: string, timeframe: string, evidenceOnly: boolean, now = Date.now()) {
  const candles = normalizeChartCandles(frame?.chartCandles ?? frame?.confirmedBars);
  const pendingCandles = normalizeChartCandles([...list(frame?.observedCandles), ...(frame?.developing ? [frame.developing] : [])], true)
    .filter(pending => pending.time > (candles.at(-1)?.time ?? -Infinity));
  const developing = pendingCandles.at(-1);
  const bars = [...candles, ...pendingCandles];
  const livePartial = list(frame?.observedCandles).length > 0 || record(frame?.developing).livePartial === true;
  const ranges = activeChartRanges(frame);
  const selected = selectedId ? ranges.find(range => range.id === selectedId) : ranges.length === 1 ? ranges[0] : undefined;
  const signal = eligibleChartSignal(selected, signals, exits, evidenceOnly, now);
  const exit = selected ? exits.find(item => item.setupId === selected.id) : undefined;
  const levels: ChartLevel[] = [];
  const markers: ChartMarker[] = [];
  const tone = selected?.direction === 'bullish' ? 'bullish' : 'bearish';
  const addLevel = (value: Value | undefined, label: string, kind: ChartLevel['kind'], color: ChartLevel['tone'] = tone) => {
    if (price(value)) levels.push({ price: value, label, kind, tone: color });
  };
  const addMarker = (bar: ChartCandle | undefined, value: Value | undefined, label: string, position: ChartMarker['position'], shape: ChartMarker['shape'], color: ChartMarker['tone'] = tone) => {
    if (bar && price(value)) markers.push({ time: bar.time, price: value, label, position, shape, tone: color });
  };
  if (selected) {
    addLevel(selected.referenceHigh, 'Reference high', 'reference');
    addLevel(selected.referenceLow, 'Reference low', 'reference');
    addLevel(tone === 'bullish' ? selected.referenceHigh : selected.referenceLow, 'CRT objective', 'objective');
    const reference = candleForEvent(candles, selected.referenceTime ?? selected.refTime, timeframe, true);
    addMarker(reference, tone === 'bullish' ? selected.referenceLow : selected.referenceHigh, 'Reference', tone === 'bullish' ? 'atPriceBottom' : 'atPriceTop', 'circle');
    const formation = epoch(selected.formationTime)
      ? candleForEvent(candles, selected.formationTime, timeframe, true)
      : candleForEvent(candles, selected.confirmedAt, timeframe);
    addMarker(formation, selected.sweepExtreme, tone === 'bullish' ? 'Bull CRT sweep' : 'Bear CRT sweep', tone === 'bullish' ? 'atPriceBottom' : 'atPriceTop', tone === 'bullish' ? 'arrowUp' : 'arrowDown');
  }
  if (signal) {
    const long = signal.direction === 'bullish';
    addLevel(signal.entryReference, long ? 'LONG 15M confirmation' : 'SHORT 15M confirmation', 'entry');
    addLevel(signal.stop, 'Stop', 'stop', 'bearish');
    for (const target of targetLevels(signal.targets, signal.risk)) {
      if (price(target.price) && (long ? target.price > Number(signal.entryReference) : target.price < Number(signal.entryReference))) addLevel(target.price, `${target.label} ${target.timeframes.join('/')}`, 'tp');
    }
    addMarker(candleForEvent(bars, signal.triggerTime, timeframe), signal.entryReference, long ? 'LONG 15M' : 'SHORT 15M', 'atPriceMiddle', long ? 'arrowUp' : 'arrowDown');
  }
  const liveQuote = record(frame?.live);
  if (liveQuote.fresh === true) addLevel(liveQuote.price, 'Live quote / context only', 'quote', 'neutral');
  const objectiveExit = record(exit?.objectiveBasedExit);
  if (exit?.policy === 'objective-based' && objectiveExit.triggered === true) {
    addMarker(candleForEvent(bars, objectiveExit.observedAt, timeframe), objectiveExit.threshold, 'Objective exit observed', 'atPriceMiddle', 'circle', 'neutral');
  }
  for (const observation of list(record(frame?.live).completedObservations).map(record)) {
    const observedAt = observation.observedAt;
    if (!epoch(observedAt)) continue;
    const candle = bars.find(bar => bar.time <= observedAt && bar.endTime != null && observedAt < bar.endTime);
    addMarker(candle, observation.threshold, 'Live objective observed / not fill', 'atPriceMiddle', 'circle', 'neutral');
  }
  markers.sort((a, b) => a.time - b.time);
  return { candles, developing, pendingCandles, livePartial, bars, ranges, selected, signal, exit, levels, markers };
}
