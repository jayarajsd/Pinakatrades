import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('CRT Pair route requires authorization and rejects cross-origin analysis requests', { timeout: 20000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'crt-pair-http-'));
  const probe = createServer(); await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const child = spawn(process.execPath, ['server/index.mjs'], { cwd: new URL('../', import.meta.url),
    env: { ...process.env, PORT: String(port), PINAKA_DATA_DIR: directory }, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise(resolve => child.once('exit', resolve));
  t.after(async () => { child.kill(); await exited; await rm(directory, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => { child.stdout.on('data', bytes => { if (bytes.toString().includes('Pinaka Trades:')) resolve(); }); child.once('exit', () => reject(Error('Isolated server failed'))); });
  const base = `http://127.0.0.1:${port}`;
  assert.equal((await fetch(base + '/crt-pair')).status, 200);
  assert.equal((await fetch(base + '/crt-match')).status, 200);
  assert.equal((await fetch(base + '/api/crt-pair')).status, 401);
  for (const path of ['/api/crt-pair', '/api/crt-pair/stream']) {
    assert.equal((await fetch(base + path, { headers: { Origin: 'https://example.com' } })).status, 403);
    assert.equal((await fetch(base + path, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  }
  assert.match(await (await fetch(base + '/api/crt-pair/stream')).text(), /disconnected/);
});
