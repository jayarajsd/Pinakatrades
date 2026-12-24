import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLiquidityJournal } from '../server/liquidity-journal.mjs';

const plan = { source: 'SIMULATED', symbol: 'NSE:NIFTY50-INDEX', setupId: 'demo:SSL:123', direction: 'bullish', entry: 25000, stop: 24980, tp1: 25030, tp2: 25080, notes: 'Analytical plan only' };

test('journal persists a labelled analytical plan, assigns identity and preserves source isolation', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'liquidity-journal-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const journal = createLiquidityJournal(directory);
  assert.deepEqual(await journal.list(), []);
  const entry = await journal.append({ ...plan, recordedAt: 1 });
  assert.equal(entry.kind, 'analytical-plan');
  assert.equal(entry.source, 'SIMULATED');
  assert.ok(entry.id);
  assert.ok(entry.recordedAt > 1);
  const stored = await createLiquidityJournal(directory).list();
  assert.deepEqual(stored, [entry]);
  assert.equal((await stat(join(directory, 'liquidity-journal.json'))).mode & 0o777, 0o600);
});

test('rejects malformed prices, unsupported instruments, ambiguous direction, secret fields and wrong-side levels', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'liquidity-journal-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const journal = createLiquidityJournal(directory);
  for (const input of [{ ...plan, entry: null }, { ...plan, stop: 25001 }, { ...plan, tp1: 24999 }, { ...plan, tp2: 25020 }, { ...plan, symbol: 'OTHER' }, { ...plan, direction: 'maybe' }, { ...plan, access_token: 'do-not-store' }, { ...plan, notes: 'x'.repeat(501) }, { ...plan, source: 'LIVE' }]) {
    await assert.rejects(async () => journal.append(input), error => error.status === 400);
  }
  assert.deepEqual(await journal.list(), []);
});

test('serializes concurrent writes without dropping records and validates short plans', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'liquidity-journal-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const journal = createLiquidityJournal(directory);
  await Promise.all(Array.from({ length: 10 }, (_, i) => journal.append({ ...plan, setupId: `plan-${i}` })));
  const short = await journal.append({ ...plan, direction: 'short', stop: 25020, tp1: 24950, tp2: null, source: 'MANUAL' });
  assert.equal(short.direction, 'bearish');
  const result = await journal.list();
  assert.equal(result.length, 11);
  assert.equal(new Set(result.map(item => item.id)).size, 11);
});

test('does not silently overwrite a damaged journal', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'liquidity-journal-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'liquidity-journal.json');
  await writeFile(path, 'damaged', { mode: 0o600 });
  const journal = createLiquidityJournal(directory);
  await assert.rejects(journal.append(plan), /journal/i);
  assert.equal(await readFile(path, 'utf8'), 'damaged');
});
