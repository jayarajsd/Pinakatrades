export const MASTER_URL = 'https://public.fyers.in/sym_details/BSE_FO.csv';

// Column positions are defined in FYERS' official Symbol Master File documentation.
export function parseSensexContracts(text) {
  if (typeof text !== 'string' || text.length > 20_000_000) throw new Error('Invalid contract master');
  const rows = []; let row = [], field = '', quoted = false;
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i] ?? '\n';
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') { field += '"'; i++; } else quoted = !quoted;
    } else if (!quoted && (ch === ',' || ch === '\n')) {
      row.push(field.replace(/\r$/, '')); field = '';
      if (ch === '\n') { rows.push(row); row = []; }
    } else field += ch;
  }
  if (quoted) throw new Error('Malformed contract master');
  const contracts = new Map(), conflicts = new Set();
  for (const fields of rows) {
    if (fields.length < 17 || fields[13] !== 'SENSEX' || !['CE', 'PE'].includes(fields[16]) || !/^BSE:SENSEX[A-Z0-9]+(?:CE|PE)$/.test(fields[9])) continue;
    const lotSize = Number(fields[3]), tickSize = Number(fields[4]), expiry = Number(fields[8]) * 1000, strike = Number(fields[15]);
    if (!Number.isInteger(lotSize) || lotSize <= 0 || lotSize > 10000 || !Number.isFinite(tickSize) || tickSize <= 0 || tickSize > 100 ||
        !Number.isFinite(expiry) || expiry < 946684800000 || expiry > 4102444800000 || !Number.isFinite(strike) || strike <= 0 ||
        !/^\d{4}-\d{2}-\d{2}$/.test(fields[7])) continue;
    const contract = { symbol: fields[9], optionType: fields[16], strike, expiry, lotSize, tickSize, lastUpdate: fields[7] };
    const previous = contracts.get(contract.symbol);
    if (previous && JSON.stringify(previous) !== JSON.stringify(contract)) conflicts.add(contract.symbol);
    contracts.set(contract.symbol, contract);
  }
  for (const symbol of conflicts) contracts.delete(symbol);
  return [...contracts.values()];
}

export function createTandemContractStore({ fetch: fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  let cache, pending;
  return {
    async get() {
      if (cache && now() - cache.fetchedAt < (cache.status === 'available' ? 3600000 : 60000)) return cache;
      pending ||= (async () => {
        try {
          const response = await fetchImpl(MASTER_URL, { signal: AbortSignal.timeout(8000), redirect: 'error' });
          if (!response.ok || Number(response.headers?.get('content-length')) > 20_000_000) throw new Error();
          const contracts = parseSensexContracts(await response.text()).filter(contract => contract.expiry > now());
          if (!contracts.length) throw new Error();
          cache = { status: 'available', source: MASTER_URL, fetchedAt: now(), contracts };
        } catch {
          cache = { status: 'unavailable', source: MASTER_URL, fetchedAt: now(), contracts: [], reason: 'Current FYERS contract metadata could not be verified. Contract sizing is disabled.' };
        }
        return cache;
      })().finally(() => { pending = undefined; });
      return pending;
    },
  };
}
