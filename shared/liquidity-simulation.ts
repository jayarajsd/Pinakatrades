export const LIQUIDITY_SIMULATION_SCENARIOS = ['bullish', 'bearish', 'neutral', 'depleted'] as const;
export const LIQUIDITY_SIMULATION_MAX_STEP = 21;
type Scenario = typeof LIQUIDITY_SIMULATION_SCENARIOS[number];
type Candle = { time: number; open: number; high: number; low: number; close: number };

const DAY = 86400;
const OPEN = Date.parse('2026-12-18T03:45:00Z') / 1000;
const INSTRUMENTS = [
  ['NSE:NIFTY50-INDEX', 25], ['BSE:SENSEX-INDEX', 83], ['NSE:NIFTYBANK-INDEX', 60],
] as const;

/** Deterministic synthetic OHLC only. Signals must always come from the real engine. */
export function generateLiquiditySimulation(scenario: Scenario = 'bullish', step = 0) {
  if (!LIQUIDITY_SIMULATION_SCENARIOS.includes(scenario)) throw new RangeError('Unknown liquidity simulation scenario.');
  if (!Number.isInteger(step) || step < 0 || step > LIQUIDITY_SIMULATION_MAX_STEP) throw new RangeError(`Simulation step must be an integer from 0 to ${LIQUIDITY_SIMULATION_MAX_STEP}.`);
  const days: number[] = [];
  for (let day = OPEN - DAY; days.length < 12; day -= DAY) {
    const weekday = new Date(day * 1000).getUTCDay();
    if (weekday !== 0 && weekday !== 6) days.unshift(day);
  }
  const closes = [1000, 1002, 1001, 999, 994, 986, 989, 996, 1000, 1004, 1008, 1015, 1020, 1030, 1025, 1015, 1010, 1008, 1005, 1004, 1002, 1001, 1003, 1002, 1000];
  const current = [
    [1000, 1004, 990, 995], [995, 998, 965, 980], [980, 990, 975, 986], [986, 995, 980, 990],
    [990, 1000, 986, 996], [996, 1007, 992, 1002], [1002, 1012, 997, 1007], [1007, 1016, 1003, 1011],
    [1011, 1021, 1008, 1017], [1017, 1028, 1013, 1023], [1023, 1026, 1010, 1017],
    [1017, 1029, 1015, 1024], [1024, 1035, 1020, 1030], [1030, 1042, 1027, 1035],
  ];
  const count = 4 + step;
  const markets: Record<string, { daily: Candle[]; intraday: Candle[] }> = {};
  for (const [symbol, scale] of INSTRUMENTS) {
    const intraday: Candle[] = [];
    const daily: Candle[] = [];
    function add(time: number, values: number[]) {
      let [open, high, low, close] = values;
      if (scenario === 'neutral') [open, high, low, close] = [1000, 1006, 994, 1000];
      if (scenario === 'depleted' && time >= OPEN) [open, high, low, close] = [1000, 1050, 950, 1000];
      if (scenario === 'bearish') [open, high, low, close] = [2000 - open, 2000 - low, 2000 - high, 2000 - close];
      intraday.push({ time, open: open * scale, high: high * scale, low: low * scale, close: close * scale });
    }
    for (const day of days) {
      const start = intraday.length;
      closes.forEach((close, index) => {
        const open = index ? closes[index - 1] : 1000;
        const high = index === 13 ? 1040 : index === 22 && day === days.at(-1) ? 1015 : Math.max(open, close) + 6;
        const low = index === 5 ? 970 : Math.min(open, close) - 5;
        add(day + index * 900, [open, high, low, close]);
      });
      const parts = intraday.slice(start);
      daily.push({ time: day, open: parts[0].open, high: Math.max(...parts.map(bar => bar.high)),
        low: Math.min(...parts.map(bar => bar.low)), close: parts.at(-1)!.close });
    }
    for (let index = 0; index < count; index++) {
      const tail = 1035 + (index - current.length + 1) % 3;
      add(OPEN + index * 900, current[index] ?? [tail, tail + 5, tail - 5, tail + 1]);
    }
    markets[symbol] = { daily, intraday };
  }
  return { source: 'SIMULATED' as const, scenario, step, asOf: (OPEN + count * 900) * 1000, markets,
    label: 'Synthetic closed-candle replay; not exchange data, broker orders or guaranteed trading signals.' };
}
