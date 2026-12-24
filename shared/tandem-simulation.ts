import { TANDEM_SYMBOLS, type TandemCandleInput, type TandemMarketsInput } from './tandemEngine.ts';

export const TANDEM_SIMULATION_SCENARIOS = ['aligned-bullish', 'aligned-bearish', 'lagging', 'divergence'] as const;
export const TANDEM_SIMULATION_MAX_STEP = 20;
export type TandemSimulationScenario = typeof TANDEM_SIMULATION_SCENARIOS[number];

const MINUTE = 60_000;
const OPEN = Date.parse('2026-12-18T09:15:00+05:30');
const BASES = { nifty: 25_000, bank: 50_000, sensex: 80_000, hdfc: 1_000, icici: 1_400 };

// These are deliberately synthetic candles, not broker history or fabricated engine decisions.
export function generateTandemSimulation(scenario: TandemSimulationScenario = 'aligned-bullish', step = 0) {
  if (!TANDEM_SIMULATION_SCENARIOS.includes(scenario)) throw new RangeError('Unknown Tandem simulation scenario.');
  if (!Number.isInteger(step) || step < 0 || step > TANDEM_SIMULATION_MAX_STEP) throw new RangeError(`Simulation step must be 0-${TANDEM_SIMULATION_MAX_STEP}.`);
  const asOf = OPEN + (21 + step) * MINUTE;
  const bearish = scenario === 'aligned-bearish';
  const markets: TandemMarketsInput = {};
  for (const name of Object.keys(TANDEM_SYMBOLS) as (keyof typeof TANDEM_SYMBOLS)[]) {
    const stock = name === 'hdfc' || name === 'icici', sensex = name === 'sensex';
    const scale = BASES[name] / 1_000;
    const price = (value: number) => Number(((bearish ? 2_000 - value : value) * scale).toFixed(6));
    const candle = (time: number, open: number, high: number, low: number, close: number, volume?: number): TandemCandleInput => ({
      time: time / 1_000, open: price(open), high: price(bearish ? low : high), low: price(bearish ? high : low), close: price(close),
      ...(volume === undefined ? {} : { volume }),
    });
    const intraday: TandemCandleInput[] = [];
    for (let minute = 0; minute < 21 + step; minute++) {
      let open = 1_000, close = 1_000, high = 1_005, low = 995;
      let volume = 100;
      const breakStart = name === 'bank' && scenario === 'lagging' ? 20 : 15;
      if (stock) {
        high = 1_002; low = 998;
        if (minute >= 15 && minute < 20) {
          open = 1_000 + (minute - 15) * 3; close = open + 3; high = close + 1; low = open - 1; volume = 200;
        } else if (minute >= 20) {
          open = 1_015; close = 1_015; high = 1_016; low = 1_014; volume = 220;
        }
      } else if (sensex) {
        if (minute >= 15 && minute < 20) {
          open = 1_000 + (minute - 15) * 0.8; close = open + 0.8; high = close + 1; low = open - 1;
        } else if (minute === 20) {
          open = 1_004; close = 1_010; high = 1_011; low = 1_003;
        } else if (minute > 20) {
          open = 1_010 + (minute - 21) * 0.2; close = open + 0.2; high = close + 1; low = open - 1;
        }
      } else if (minute >= breakStart && minute < breakStart + 5) {
        open = 1_000 + (minute - breakStart) * 3; close = open + 3; high = close + 1; low = open - 1;
      } else if (minute >= breakStart + 5) {
        open = 1_015; close = 1_015; high = 1_016; low = 1_014;
      }
      if (scenario === 'divergence' && name === 'nifty' && minute === 20) {
        open = 1_015; close = 1_004; high = 1_016; low = 1_003;
      }
      intraday.push(candle(OPEN + minute * MINUTE, open, high, low, close, stock ? volume : undefined));
    }
    markets[TANDEM_SYMBOLS[name]] = {
      status: 'ready',
      daily: [candle(Date.parse('2026-12-17T09:15:00+05:30'), 1_000, 1_100, 900, 1_000, stock ? 100_000 : undefined)],
      intraday,
    };
  }
  return { scenario, step, asOf, markets, source: 'SIMULATED' as const, label: `Synthetic Tandem ${scenario}; closed 1M replay, no orders or fills.` };
}
