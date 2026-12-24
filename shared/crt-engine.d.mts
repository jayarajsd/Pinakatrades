interface OHLC {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

interface ClosedCandle extends OHLC {
  endTime: number;
  source: string;
  complete: boolean;
  constituentCount: number | null;
  coverage?: { calendarVerified: false; observedSessions: number; missingWeekdays: string[] };
}

export function buildCandleFrames(market?: { daily?: OHLC[]; intraday?: OHLC[] }, asOf?: number): {
  frames: Record<string, { timeframe: string; confirmedBars: ClosedCandle[]; developing: ClosedCandle | null }>;
  daily: ClosedCandle[];
  intraday: ClosedCandle[];
  limitations: string[];
};

export function buildMinuteCandleFrames(market?: { daily?: OHLC[]; intraday?: OHLC[]; oneMinute?: OHLC[] }, asOf?: number): ReturnType<typeof buildCandleFrames> & {
  minute: ClosedCandle[]; minuteCount: number; minuteCoverageComplete: boolean; recentFifteenComplete: boolean; asOf: number;
};
export function crtExpectedClosedBoundary(timeframe: string, asOf: number): number;
