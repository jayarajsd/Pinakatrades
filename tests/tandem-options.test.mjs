import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSensexContracts, createTandemContractStore, MASTER_URL } from '../server/tandem-contracts.mjs';
import { summarizeTandemOptions } from '../shared/tandemOptions.ts';

const now = Date.parse('2026-12-21T10:00:00+05:30');
const expiry = Date.parse('2026-12-24T15:30:00+05:30');
const row = (strike, type = 'CE', lot = 20) => ['token', '"SENSEX, option"', 14, lot, .05, '', '0915-1530', '2026-12-21', expiry / 1000, `BSE:SENSEX26D24${strike}${type}`, 12, 11, 123, 'SENSEX', 1, strike, type, 'underlying', '', 0, 0].join(',');
function fixture() {
  const contracts = parseSensexContracts([83100, 83300, 83400, 83500, 83600, 83700, 83900].flatMap(strike => ['CE', 'PE'].map(type => row(strike, type))).join('\n'));
  const optionsChain = contracts.map(contract => ({ symbol: contract.symbol, option_type: contract.optionType, strike_price: contract.strike,
    bid: 50, ask: 55, ltp: 52, oi: 1000, oich: -100, greeks: { delta: contract.optionType === 'CE' ? .6 : -.6 } }));
  return { asOf: now, spot: 83550, direction: 'bullish', metadata: { status: 'available', source: MASTER_URL, fetchedAt: now, contracts },
    envelope: { status: 'partial', source: 'FYERS', receivedAt: now, quoteTimestamp: null, freshnessKnown: false,
      providerData: { optionsChain, expiryData: [{ date: '01-01-2024', expiry: '1704067200' }] } } };
}

test('official contract master parses quotes and contract-specific metadata without fixed expiry or lot assumptions', () => {
  const result = parseSensexContracts([row(83500), row(83500, 'PE', 25)].join('\n'));
  assert.deepEqual(result.map(item => [item.lotSize, item.tickSize, item.expiry]), [[20, .05, expiry], [25, .05, expiry]]);
  assert.equal(result[0].symbol, 'BSE:SENSEX26D2483500CE');
  assert.equal(JSON.stringify(result).includes('token'), false);
  assert.equal(parseSensexContracts(`${row(83500)}\n${row(83500, 'CE', 25)}`).length, 0, 'conflicting duplicate symbols cannot drive sizing');
  assert.equal(parseSensexContracts(row(83500, 'CE', 0)).length, 0);
});
test('metadata cache deduplicates requests and fails closed after refresh failure', async () => {
  let time = now, calls = 0, broken = false;
  const store = createTandemContractStore({ now: () => time, fetch: async url => { assert.equal(url, MASTER_URL); calls++; if (broken) throw new Error('private'); return new Response(row(83500)); } });
  const [one, two] = await Promise.all([store.get(), store.get()]);
  assert.equal(calls, 1); assert.equal(one.status, 'available'); assert.deepEqual(one, two);
  time += 3600001; broken = true;
  const unavailable = await store.get();
  assert.equal(unavailable.status, 'unavailable'); assert.deepEqual(unavailable.contracts, []);
  assert.equal(JSON.stringify(unavailable).includes('private'), false);
});
test('ATM and one/two ITM references join exact unexpired metadata and do not infer quote freshness', () => {
  const result = summarizeTandemOptions(fixture());
  assert.deepEqual(result.calls.map(item => item.strike), [83500, 83400, 83300]);
  assert.deepEqual(result.puts.map(item => item.strike), [83500, 83600, 83700]);
  assert.equal(result.expiry, expiry); assert.equal(result.status, 'reference-only');
  assert.equal(result.calls[0].premiumAtAskPerLot, 1100);
  assert(result.calls.every(item => !item.executionReady));
  assert.equal(result.oi.gammaSqueeze, 'UNVERIFIED');
});
test('missing/expired metadata disables contract sizing instead of assuming 20 or 25', () => {
  const input = fixture();
  for (const metadata of [undefined, { ...input.metadata, status: 'unavailable' }, { ...input.metadata, fetchedAt: now - 86400001 }, { ...input.metadata, contracts: input.metadata.contracts.map(contract => ({ ...contract, expiry: now - 1 })) }]) {
    const result = summarizeTandemOptions({ ...input, metadata });
    assert.equal(result.calls.length, 0); assert.equal(result.puts.length, 0); assert.equal(result.spread, null);
  }
});
test('invalid positive put delta, crossed quotes and underlying chain entries are not silently repaired', () => {
  const input = fixture();
  input.envelope.providerData.optionsChain.forEach(contract => { if (contract.option_type === 'PE') contract.greeks.delta = .49; });
  input.envelope.providerData.optionsChain[0].bid = 100;
  input.envelope.providerData.optionsChain.push({ symbol: 'BSE:SENSEX-INDEX', option_type: '', strike_price: -1, oi: 9999999 });
  const result = summarizeTandemOptions(input);
  assert(result.puts.every(item => item.delta === null));
  assert(result.calls.every(item => item.deltaBand));
  assert.equal(result.oi.calls.some(item => item.strike === -1), false);
});
test('spread illustration uses actual same-expiry legs and ask-minus-bid payoff math', () => {
  const input = fixture();
  const result = summarizeTandemOptions(input);
  assert.equal(result.spread.type, 'Bull call spread'); assert.equal(result.spread.width, 400);
  assert.equal(result.spread.indicativeDebit, 5); assert.equal(result.spread.indicativeMaxLossPerLot, 100);
  assert.equal(result.spread.indicativeMaxProfitPerLot, 7900); assert.equal(result.spread.executionReady, false);
  const put = summarizeTandemOptions({ ...input, direction: 'bearish' });
  assert.equal(put.spread.type, 'Bear put spread'); assert.equal(put.spread.width, 400); assert.equal(put.spread.breakEven, 83495);
  assert.equal(summarizeTandemOptions({ ...input, direction: null }).spread, null);
});
