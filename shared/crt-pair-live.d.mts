export type CrtPairTick = { symbol: string; price: number; timestamp: number; receivedAt: number; update: boolean; generation: number };
export type CrtPairLiveState = {
  state: string; generation: number; ticks: Record<string, CrtPairTick>;
  observations: Record<string, unknown[]>; completed: Record<string, unknown>; requiredThrough: Record<string, number>;
};
export const CRT_PAIR_LIVE_SYMBOLS: string[];
export function createCrtPairLiveState(): CrtPairLiveState;
export function setCrtPairStreamState(previous: CrtPairLiveState, status: string, now: number): CrtPairLiveState;
export function observeCrtPairQuote(previous: CrtPairLiveState, quote: unknown, receivedAt: number, update?: boolean, base?: unknown): CrtPairLiveState;
export function reconcileCrtPairLive(previous: CrtPairLiveState, base: unknown): CrtPairLiveState;
export function projectCrtPairLive(base: unknown, state: CrtPairLiveState, now: number): unknown;
