import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('Tandem page and analysis/feed boundaries preserve local origin and authorization', { timeout: 20000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tandem-http-'));
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const child = spawn(process.execPath, ['server/index.mjs'], { cwd: new URL('../', import.meta.url),
    env: { ...process.env, PORT: String(port), PINAKA_DATA_DIR: directory }, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise(resolve => child.once('exit', resolve));
  t.after(async () => { child.kill(); await exited; await rm(directory, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    child.stdout.on('data', data => { if (data.toString().includes('Pinaka Trades:')) resolve(); });
    child.once('exit', () => reject(Error('Isolated server did not start')));
  });
  const base = `http://127.0.0.1:${port}`;
  const page = await fetch(base + '/tandem');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  for (const path of ['/api/tandem', '/api/tandem/stream']) {
    assert.equal((await fetch(base + path, { headers: { Origin: 'https://example.com' } })).status, 403);
    assert.equal((await fetch(base + path, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  }
  assert.equal((await fetch(base + '/api/tandem')).status, 401);
  const stream = await fetch(base + '/api/tandem/stream');
  assert.match(await stream.text(), /disconnected/);
});
