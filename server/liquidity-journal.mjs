import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const symbols = new Set(['NSE:NIFTY50-INDEX', 'NSE:NIFTYBANK-INDEX', 'BSE:SENSEX-INDEX']);
const sources = new Set(['FYERS', 'SIMULATED', 'MANUAL']);
const fields = new Set(['source', 'symbol', 'setupId', 'direction', 'entry', 'stop', 'tp1', 'tp2', 'notes', 'kind', 'recordedAt']);

function invalid() {
  return Object.assign(new Error('Enter a valid analytical plan with matching stop and target directions.'), { status: 400 });
}

function validate(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !fields.has(key)) ||
      !symbols.has(input.symbol) || !sources.has(input.source) ||
      typeof input.setupId !== 'string' || !/^[a-zA-Z0-9:._|/,-]{1,300}$/.test(input.setupId) ||
      (input.kind !== undefined && input.kind !== 'analytical-plan') ||
      (input.notes !== undefined && (typeof input.notes !== 'string' || input.notes.length > 500))) throw invalid();
  const direction = ['bullish', 'long'].includes(input.direction) ? 'bullish'
    : ['bearish', 'short'].includes(input.direction) ? 'bearish' : null;
  const price = value => typeof value === 'number' && Number.isFinite(value) && value > 0 && value < 1e9;
  if (!direction || !['entry', 'stop', 'tp1'].every(key => price(input[key])) ||
      (input.tp2 !== undefined && input.tp2 !== null && !price(input.tp2))) throw invalid();
  const sign = direction === 'bullish' ? 1 : -1;
  if ((input.entry - input.stop) * sign <= 0 || (input.tp1 - input.entry) * sign <= 0 ||
      (input.tp2 != null && (input.tp2 - input.tp1) * sign <= 0)) throw invalid();
  return { kind: 'analytical-plan', source: input.source, symbol: input.symbol, setupId: input.setupId,
    direction, entry: input.entry, stop: input.stop, tp1: input.tp1, tp2: input.tp2 ?? null, notes: input.notes ?? '' };
}

export function createLiquidityJournal(directory) {
  const path = join(directory, 'liquidity-journal.json');
  let queue = Promise.resolve();
  async function load() {
    let contents;
    try { contents = await readFile(path, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return []; throw new Error('Cannot read local Liquidity journal.'); }
    try {
      const record = JSON.parse(contents);
      if (record.version !== 1 || !Array.isArray(record.entries) || record.entries.length > 500) throw invalid();
      return record.entries.map(entry => {
        const { id, recordedAt, ...input } = entry;
        if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id) || !Number.isFinite(recordedAt)) throw invalid();
        return { ...validate(input), id, recordedAt };
      });
    } catch { throw new Error('Local Liquidity journal is damaged; existing records were not changed.'); }
  }

  return {
    async list() { await queue; return load(); },
    append(input) {
      const plan = validate(input);
      const operation = queue.then(async () => {
        const entries = await load();
        const entry = { ...plan, id: randomUUID(), recordedAt: Date.now() };
        const next = [...entries, entry].slice(-500);
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const temporary = `${path}.${randomUUID()}.pending`;
        try {
          await writeFile(temporary, JSON.stringify({ version: 1, entries: next }), { mode: 0o600, flag: 'wx' });
          await rename(temporary, path);
        } finally { await rm(temporary, { force: true }); }
        return entry;
      });
      queue = operation.then(() => {}, () => {});
      return operation;
    },
  };
}
