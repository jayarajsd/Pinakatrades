import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyzeTandemMarkets, TANDEM_SYMBOLS } from '../shared/tandemEngine.ts';
import { generateTandemSimulation } from '../shared/tandem-simulation.ts';
import { summarizeTandemOptions } from '../shared/tandemOptions.ts';

test('Tandem desktop/mobile and live safety workflows', { timeout: 60000 }, async t => {
  const fixture = generateTandemSimulation();
  let now = fixture.asOf, mode = 'ready', historyRequests = 0, streamRequests = 0;
  const symbols = Object.values(TANDEM_SYMBOLS), clients = new Set(), held = new Set();
  function response(settings = {}) {
    const { includeOptionsChain, ...options } = settings;
    const asOf = mode === 'waiting' ? fixture.asOf - 60000 : mode === 'old' ? fixture.asOf : mode === 'future' ? now + 60000 : now;
    const analysis = analyzeTandemMarkets(fixture.markets, asOf, options);
    return { ...analysis, data: { ready: mode !== 'stale', instruments: Object.fromEntries(symbols.map(symbol => [symbol, { status: mode === 'stale' ? 'stale' : 'ready', errors: [], gaps: [], oneMinute: { count: 21 } }])) },
      optionSummary: summarizeTandemOptions({ spot: analysis.markets[TANDEM_SYMBOLS.sensex].lastPrice, asOf }) };
  }
  const send = (res, event, data) => { if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
  const tick = (symbol, value) => { for (const res of clients) send(res, 'quote', { symbol, price: value, timestamp: now }); };
  const quoteAll = () => { const prices = analyzeTandemMarkets(fixture.markets, fixture.asOf).markets; for (const symbol of symbols) tick(symbol, prices[symbol].lastPrice); };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/connection') return res.end(JSON.stringify({ state: mode === 'unauthorized' ? 'disconnected' : 'connected', connectedAt: fixture.asOf - 60000, expiresAt: fixture.asOf + 86400000, appId: '', redirectUri: '', hasSecret: true }));
    if (url.pathname === '/api/tandem') {
      historyRequests++;
      if (mode === 'error') { res.writeHead(502); return res.end(JSON.stringify({ error: 'History unavailable.' })); }
      if (mode === 'hold') { held.add({ res, settings: JSON.parse(url.searchParams.get('settings') || '{}') }); req.on('close', () => {}); return; }
      return res.end(JSON.stringify(response(JSON.parse(url.searchParams.get('settings') || '{}'))));
    }
    if (url.pathname === '/api/tandem/stream') {
      streamRequests++; res.writeHead(200, { 'content-type': 'text/event-stream' }); clients.add(res);
      send(res, 'status', { state: 'live' });
      send(res, 'snapshot', symbols.map(symbol => ({ symbol, price: analyzeTandemMarkets(fixture.markets, fixture.asOf).markets[symbol].lastPrice + (mode === 'snapshot' ? 123 : 0), timestamp: now })));
      if (mode !== 'snapshot') queueMicrotask(quoteAll);
      req.on('close', () => clients.delete(res)); return;
    }
    try {
      const asset = url.pathname.startsWith('/assets/');
      const file = new URL(asset ? `../dist${url.pathname}` : '../dist/index.html', import.meta.url);
      const body = await readFile(file);
      res.setHeader('content-type', asset ? url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript' : 'text/html');
      res.end(body);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/tandem`;
  const directory = await mkdtemp(join(tmpdir(), 'tandem-browser-'));
  const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-pipe', `--user-data-dir=${directory}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  let next = 0, buffer = ''; const pending = new Map(), exceptions = [];
  chrome.stdio[4].on('data', chunk => { buffer += chunk; let end; while ((end = buffer.indexOf('\0')) >= 0) { const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1); if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails.text); if (message.id) { pending.get(message.id)?.(message); pending.delete(message.id); } } });
  const cdp = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++next, timeout = setTimeout(() => reject(Error(`CDP timeout: ${method}`)), 10000);
    pending.set(id, message => { clearTimeout(timeout); message.error ? reject(Error(message.error.message)) : resolve(message.result); });
    chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });
  try {
    const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
    await cdp('Page.enable', {}, sessionId); await cdp('Runtime.enable', {}, sessionId);
    await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `const RealDate=Date;let offset=0;window.Date=class extends RealDate{constructor(...args){super(...(args.length?args:[${fixture.asOf}+offset]));}static now(){return ${fixture.asOf}+offset;}};const interval=window.setInterval;window.setInterval=(fn,ms,...args)=>{if(ms===15000)window.tandemClockTick=fn;return interval(fn,ms,...args)};window.advanceTandem=ms=>{offset=ms;window.tandemClockTick?.()};` }, sessionId);
    const evaluate = async expression => { const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId); if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result.value; };
    const wait = expression => evaluate(`new Promise((resolve,reject)=>{const end=Date.now()+5000;let attempts=0;function poll(){if(${expression})resolve(true);else if(++attempts>200)reject(Error('Expected Tandem state missing'));else setTimeout(poll,25)}poll()})`);
    const action = () => evaluate(`document.querySelector('[data-testid="tandem-action"]')?.textContent`);
    const click = text => evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===${JSON.stringify(text)}).click()`);
    const load = async nextMode => { mode = nextMode; now = fixture.asOf; await cdp('Page.navigate', { url }, sessionId); await wait(`document.querySelector('[data-testid="tandem-action"]')`); };
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
    await t.test('all five symbols, chart panels and source-isolated bullish/bearish/lagging replay', async () => {
      await load('ready'); await wait(`document.querySelector('[data-testid="tandem-action"]').textContent==='BUY'`);
      assert.equal(await evaluate(`document.querySelectorAll('.index-grid article').length`), 3);
      assert.equal(await evaluate(`document.querySelectorAll('.bank-panel article').length`), 2);
      assert.ok(await evaluate(`document.querySelectorAll('canvas').length>=4`));
      assert.match(await evaluate(`document.querySelector('.option-panel').textContent`), /No verified, non-expired contracts/);
      await click('Strategy guide'); await wait(`document.querySelector('dialog[open]')`);
      assert.match(await evaluate(`document.querySelector('dialog').textContent`), /correlated signals are not independent confirmation/);
      await click('Close guide'); await click('SIMULATED');
      await wait(`document.querySelector('.simulation') && document.querySelector('[data-testid="tandem-action"]').textContent==='BUY'`);
      const count = historyRequests, streams = streamRequests;
      await evaluate(`{const s=document.querySelector('.simulation select');s.value='aligned-bearish';s.dispatchEvent(new Event('change',{bubbles:true}))}`);
      await wait(`document.querySelector('[data-testid="tandem-action"]').textContent==='SELL'`);
      await evaluate(`{const s=document.querySelector('.simulation select');s.value='lagging';s.dispatchEvent(new Event('change',{bubbles:true}))}`);
      await wait(`document.querySelector('[data-testid="tandem-action"]').textContent==='WAIT'`);
      assert.equal(historyRequests, count); assert.equal(streamRequests, streams);
    });
    await t.test('snapshots, stale history and errors never become fresh BUY', async () => {
      for (const variant of ['snapshot', 'stale', 'error', 'future']) {
        await load(variant); await wait(`document.querySelector('.index-head strong')?.textContent!=='Unavailable' || document.querySelector('[role="alert"]')`);
        assert.equal(await action(), 'WAIT', variant);
        if (variant === 'snapshot') {
          const text = await evaluate(`document.querySelector('.bank-panel').textContent`);
          assert.match(text, /FYERS last closed 1M candle, NOT live/);
          const expected = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(response().markets[TANDEM_SYMBOLS.hdfc].lastPrice);
          assert.ok(text.includes(expected), 'a cached snapshot must not silently replace the explicitly displayed closed-candle price');
        }
      }
    });
    await t.test('transient divergence survives frame changes, recovery and source roundtrips', async () => {
      await load('ready'); await wait(`document.querySelector('[data-testid="tandem-action"]').textContent==='BUY'`);
      const original = response().setups.find(item => item.eligible);
      tick(TANDEM_SYMBOLS.nifty, original.confirmations.nifty.level.price - 1); quoteAll();
      await wait(`document.querySelector('.stage').textContent.includes('DIVERGENCE')`);
      await evaluate(`{const s=document.querySelector('.tandem-controls select');s.value='3';s.dispatchEvent(new Event('change',{bubbles:true}))}`);
      await wait(`document.querySelector('.section-head h2')?.textContent.includes('3M')`);
      await evaluate(`{const s=document.querySelector('.tandem-controls select');s.value='1';s.dispatchEvent(new Event('change',{bubbles:true}))}`);
      await wait(`document.querySelector('.stage').textContent.includes('DIVERGENCE')`);
      await click('SIMULATED'); await wait(`document.querySelector('[data-testid="tandem-action"]').textContent==='BUY'`);
      await click('FYERS'); await wait(`document.querySelector('.stage').textContent.includes('DIVERGENCE')`);
      assert.equal(await action(), 'WAIT');
    });
    await t.test('waiting cohorts and transient quotes during history loading are reconciled', async () => {
      await load('waiting'); await wait(`document.querySelector('.stage').textContent==='AWAITING_SENSEX'`);
      const broken = response().setups[0].confirmations.nifty.level.price;
      tick(TANDEM_SYMBOLS.nifty, broken - 1); quoteAll();
      mode = 'ready'; await click('Refresh'); await wait(`document.querySelector('.stage').textContent.includes('DIVERGENCE')`);
      assert.equal(await action(), 'WAIT');
      await load('hold'); await wait(`document.querySelector('.decision .eyebrow').textContent.includes('FRESH QUOTES')`);
      tick(TANDEM_SYMBOLS.nifty, broken - 1); quoteAll();
      mode = 'ready'; for (const job of held) if (!job.res.writableEnded) job.res.end(JSON.stringify(response(job.settings))); held.clear();
      await wait(`document.querySelector('.stage').textContent.includes('DIVERGENCE')`);
      assert.equal(await action(), 'WAIT');
    });
    await t.test('reconnected quotes cannot reuse history that predates the outage', async () => {
      await load('ready'); await wait(`document.querySelector('[data-testid="tandem-action"]').textContent==='BUY'`);
      now += 61000; await evaluate(`window.advanceTandem(61000)`);
      mode = 'old';
      for (const client of clients) send(client, 'status', { state: 'reconnecting' });
      for (const client of clients) send(client, 'status', { state: 'live' }); quoteAll();
      await wait(`document.querySelector('.decision .eyebrow').textContent.includes('FRESH QUOTES')`);
      assert.equal(await action(), 'WAIT', 'last closed bar is before the recovered connection minute');
    });
    await t.test('mobile, dark theme and unauthorized behavior remain usable', async () => {
      await load('unauthorized');
      const count = historyRequests;
      await click('SIMULATED'); await wait(`document.querySelector('[data-testid="tandem-action"]').textContent==='BUY'`);
      assert.equal(historyRequests, count);
      await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sessionId);
      await evaluate(`document.querySelector('[role="switch"]').click()`);
      assert.equal(await evaluate(`document.documentElement.scrollWidth>innerWidth`), false);
      await click('Strategy guide'); await wait(`document.querySelector('dialog[open]')`);
      assert.equal(await evaluate(`document.querySelector('dialog').scrollWidth>document.querySelector('dialog').clientWidth`), false);
      await click('Close guide'); assert.equal(exceptions.length, 0);
    });
  } finally {
    for (const client of clients) client.end(); for (const job of held) job.res.end();
    chrome.kill(); await new Promise(resolve => chrome.once('exit', resolve));
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
