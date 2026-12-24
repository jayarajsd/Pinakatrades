import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('Liquidity HTTP boundary protects analysis and local journal without touching a real FYERS session', { timeout: 20000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'liquidity-http-'));
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const child = spawn(process.execPath, ['server/index.mjs'], {
    cwd: new URL('../', import.meta.url),
    env: { ...process.env, PORT: String(port), PINAKA_DATA_DIR: directory },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = new Promise(resolve => child.once('exit', resolve));
  t.after(async () => { child.kill(); await exited; await rm(directory, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    child.stdout.on('data', chunk => { if (chunk.toString().includes('Pinaka Trades:')) resolve(); });
    child.once('exit', () => reject(new Error('Isolated app failed to start.')));
  });
  const origin = `http://127.0.0.1:${port}`;
  const call = (path, method = 'GET', input, requestOrigin = origin) => fetch(origin + path, {
    method, headers: { Origin: requestOrigin, ...(input ? { 'content-type': 'application/json' } : {}) },
    body: input ? JSON.stringify(input) : undefined,
  });
  const page = await call('/liquidity');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal((await call('/api/liquidity')).status, 401);
  assert.equal((await call('/api/liquidity', 'GET', undefined, 'https://example.com')).status, 403);
  assert.equal((await call('/api/liquidity/journal', 'GET', undefined, 'https://example.com')).status, 403);
  const plan = { source: 'SIMULATED', symbol: 'BSE:SENSEX-INDEX', setupId: 'sim:SSL:123', direction: 'long', entry: 83000, stop: 82950, tp1: 83100, tp2: 83200 };
  assert.equal((await call('/api/liquidity/journal', 'POST', plan, 'https://example.com')).status, 403);
  assert.equal((await call('/api/liquidity/journal', 'POST', { ...plan, secret: 'not-persisted' })).status, 400);
  assert.deepEqual((await (await call('/api/liquidity/journal')).json()).entries, []);
  const added = await call('/api/liquidity/journal', 'POST', plan);
  assert.equal(added.status, 201);
  const entry = (await added.json()).entry;
  assert.equal(entry.kind, 'analytical-plan');
  assert.equal(entry.source, 'SIMULATED');
  const journal = await (await call('/api/liquidity/journal')).json();
  assert.deepEqual(journal.entries, [entry]);
  assert.equal((await call('/api/liquidity/journal', 'DELETE')).status, 405);
});
