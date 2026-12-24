export const CRT_PAIRS: { id: string; higher: string; lower: string }[];
export function classifyCrtPair(higher: unknown, lower: unknown): { state: string; direction: string | null; label: string; reason: string };
export function analyzeCrtPairs(markets: Record<string, unknown>, asOf?: number): Record<string, unknown>;
