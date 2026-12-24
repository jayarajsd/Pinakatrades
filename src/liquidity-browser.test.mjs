import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { spawn } from 'node:child_process';
import { generateLiquiditySimulation } from '../shared/liquidity-simulation.ts';
import { crtExpectedClosedBoundary } from '../shared/crt-engine.mjs';

test('Liquidity Chrome: chart, source isolation, manual engine, journal, stale safety, themes and mobile', { timeout: 90000 }, async t => {
  let authorized = true;
  let mode = 'ready';
  let historyRequests = 0, streamRequests = 0;
  const clients = new Set();
  const entries = [], posts = [], queries = [];
  const realStart = Date.now();
  const reference = Date.parse('2026-12-18T10:15:00+05:30');
  const clock = () => reference + Date.now() - realStart;
  const symbols = ['NSE:NIFTY50-INDEX', 'BSE:SENSEX-INDEX', 'NSE:NIFTYBANK-INDEX'];
  const frames = ['MN', 'W', 'D', '4H', '3H', '2H', '1H', '30M', '15M'];
  function makeMarket(symbol) {
    const now = clock();
    const candles = Array.from({ length: 30 }, (_, i) => ({ time: Math.floor((now - (31 - i) * 900000) / 900000) * 900000, open: 100, high: 104, low: 97, close: 101 + i % 2 }));
    const levels = [{ id: 'bsl', timeframe: '1H', side: 'BSL', kind: 'EQH', price: 110, zoneLow: 109.9, zoneHigh: 110.1, state: 'RESTING' },
      { id: 'ssl', timeframe: '1H', side: 'SSL', kind: 'EQL', price: 95, zoneLow: 94.9, zoneHigh: 95.1, state: 'TRAP_CONFIRMED', sweptAt: candles[20].time, confirmedAt: candles[20].time }];
    const offset = symbols.indexOf(symbol) * 100;
    const zone = (id, price) => ({ id, price: price + offset, zoneLow: price + offset - 0.05, zoneHigh: price + offset + 0.05,
      pivotCount: 2, formedAt: now - 600000, updatedAt: now - 600000 });
    const equalLiquidity = [...frames, '5M', '3M', '1M'].map(timeframe => ({ timeframe,
      available: mode !== 'stale' && !(mode === 'equality-small-unavailable' && ['5M', '3M', '1M'].includes(timeframe)),
      reason: 'Closed-candle equality evidence.', confirmedBarCount: 30,
      lastConfirmedAt: crtExpectedClosedBoundary(timeframe, now), expectedClosedThrough: crtExpectedClosedBoundary(timeframe, now),
      equalHighs: ['1H', '5M'].includes(timeframe) ? [zone(`${symbol}:${timeframe}:high`, timeframe === '5M' ? 111 : 110)] : [],
      equalLows: ['30M', '3M'].includes(timeframe) ? [zone(`${symbol}:${timeframe}:low`, 95)] : [],
      retiredHighCount: timeframe === '15M' ? 1 : 0, retiredLowCount: timeframe === '1H' ? 1 : 0 }));
    return { symbol, lastPrice: 102, lastBarTime: now, candles, levels, frames: frames.map(timeframe => ({ timeframe, state: timeframe === '1H' ? 'ACTIVE' : 'NO_LIQUIDITY', confirmedBars: candles, developing: timeframe === '15M' ? { open: 102, high: 103, low: 101, close: 102 } : null })),
      equalLiquidity,
      bias: { direction: mode === 'conflicted' ? 'conflicted' : 'bullish', timeframe: '1H', reason: mode === 'conflicted' ? 'Opposing held traps.' : 'Held low sweep with a clean opposite pool.' },
      setups: [{ id: 'current', levelId: 'ssl', timeframe: '1H', direction: 'bullish', label: 'BUY_BELOW_LOW', status: 'confirmed', confirmedAt: now, freshUntil: now + (mode === 'ttl' ? 2000 : 600000), expiresAt: now + 600000, entryReference: 100, stop: 90, eligible: mode !== 'conflicted', blockers: mode === 'conflicted' ? ['bias'] : [], targets: [{ role: 'TP1', price: 110, timeframe: '30M' }, { role: 'TP2', price: 120, timeframe: '2H' }], checklist: [{ label: 'Held sweep and confirmed reclaim', passed: true }] }],
      decision: { action: mode === 'conflicted' ? 'WAIT' : 'BUY', setupId: 'current', reasons: ['Confirmed trap.'] }, management: [{ setupId: 'current', breakeven: { status: 'locked', stop: null }, trailing: { status: 'locked' } }],
    };
  }
  const send = (response, event, data) => response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const server = createServer(async (request, response) => {
    response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    if (request.url === '/api/connection') {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ state: authorized ? 'connected' : 'disconnected', expiresAt: clock() + 3600000, connectedAt: clock(), hasSecret: true }));
    } else if (request.url?.startsWith('/api/liquidity?')) {
      historyRequests++; queries.push(new URL(request.url, 'http://localhost').searchParams);
      response.setHeader('Content-Type', 'application/json');
      if (mode === 'revoked' || mode === 'error') {
        response.writeHead(mode === 'revoked' ? 401 : 502); response.end(JSON.stringify({ error: mode === 'revoked' ? 'Authorization expired.' : 'History refresh failed.' }));
      } else response.end(JSON.stringify({ schemaVersion: 1, asOf: clock(), markets: Object.fromEntries(symbols.map(symbol => [symbol, makeMarket(symbol)])), data: { instruments: Object.fromEntries(symbols.map(symbol => [symbol, { status: mode === 'stale' ? 'stale' : 'ready' }])) }, limitations: ['OHLC cannot establish intrabar order.'] }));
    } else if (request.url === '/api/market-watch/stream') {
      streamRequests++; response.setHeader('Content-Type', 'text/event-stream'); response.setHeader('Cache-Control', 'no-cache'); response.flushHeaders();
      clients.add(response); request.on('close', () => clients.delete(response));
      send(response, 'status', { state: 'live' });
      if (mode === 'snapshot') send(response, 'snapshot', symbols.map(symbol => ({ symbol, price: 102, timestamp: clock() })));
      else for (const symbol of symbols) send(response, 'quote', { symbol, price: 102, timestamp: mode === 'oldquote' ? clock() - 60000 : clock() });
    } else if (request.url === '/api/liquidity/journal') {
      response.setHeader('Content-Type', 'application/json');
      if (request.method === 'POST') {
        let body = ''; for await (const chunk of request) body += chunk;
        const data = JSON.parse(body); posts.push(data); const entry = { ...data, id: `local-${entries.length}`, recordedAt: clock() }; entries.unshift(entry);
        response.writeHead(201); response.end(JSON.stringify({ entry }));
      } else response.end(JSON.stringify({ entries }));
    } else {
      try {
        const path = request.url?.startsWith('/assets/') ? `../dist${request.url}` : '../dist/index.html';
        response.setHeader('Content-Type', extname(path) === '.js' ? 'text/javascript' : extname(path) === '.css' ? 'text/css' : 'text/html');
        response.end(await readFile(new URL(path, import.meta.url)));
      } catch { response.writeHead(404); response.end(); }
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const profile = await mkdtemp(join(tmpdir(), 'liquidity-chrome-'));
  const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless', '--no-first-run', '--no-default-browser-check', '--remote-debugging-pipe', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  const pending = new Map(), exceptions = [];
  let diagnostics = '', buffer = '', sequence = 0;
  chrome.stderr.on('data', data => { diagnostics += data.toString(); });
  chrome.stdio[4].on('data', data => {
    buffer += data.toString(); let boundary;
    while ((boundary = buffer.indexOf('\0')) !== -1) {
      const message = JSON.parse(buffer.slice(0, boundary)); buffer = buffer.slice(boundary + 1);
      if (message.id) { pending.get(message.id)?.(message); pending.delete(message.id); }
      else if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    }
  });
  function cdp(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Chrome timeout: ${method}: ${diagnostics}`)); }, 15000);
      pending.set(id, message => { clearTimeout(timer); message.error ? reject(new Error(message.error.message)) : resolve(message.result); });
      chrome.stdio[3].write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    });
  }
  try {
    const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
    await cdp('Page.enable', {}, sessionId); await cdp('Runtime.enable', {}, sessionId);
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false }, sessionId);
    await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `const realNow=Date.now;window.liquidityClockOffset=0;Date.now=()=>${reference}+realNow()-${realStart}+window.liquidityClockOffset;const interval=window.setInterval;window.setInterval=(callback,ms,...args)=>{if(ms===30000)window.refreshLiquidity=callback;return interval(callback,ms,...args)};` }, sessionId);
    const evaluate = async expression => {
      const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    };
    const waitFor = expression => evaluate(`new Promise((resolve,reject)=>{const end=Date.now()+7000;const poll=()=>(${expression})?resolve(true):Date.now()>end?reject(new Error('Liquidity state timeout: '+${JSON.stringify(expression)})):setTimeout(poll,25);poll()})`);
    const clickText = text => evaluate(`Array.from(document.querySelectorAll('button')).find(e=>e.textContent.trim()===${JSON.stringify(text)}).click()`);
    const action = () => evaluate(`document.querySelector('[data-testid="liquidity-action"]').textContent`);
    const url = `http://127.0.0.1:${server.address().port}/liquidity`;
    await cdp('Page.navigate', { url }, sessionId);
    await waitFor(`document.querySelector('[data-testid="liquidity-action"]')?.textContent==='BUY'`);
    await t.test('desktop chart, all monitored indices, nine clickable matrix rows and theme variables', async () => {
      assert.equal(await evaluate(`document.querySelectorAll('.liq-indices button').length`), 3);
      assert.equal(await evaluate(`document.querySelectorAll('.liq-frame').length`), 9);
      assert.equal(await evaluate(`document.querySelectorAll('.liq-frame.highlighted').length`), 1);
      assert.ok(await evaluate(`document.querySelectorAll('[data-testid="liquidity-chart"] canvas').length`) >= 2);
      const desktopBottom = await evaluate(`document.querySelector('.liq-bottom').getBoundingClientRect().bottom`);
      const geometry = await evaluate(`Object.fromEntries(['.liq-heading','.liq-toolbar','.liq-feed','.liq-hero','.liq-workbench','.liq-bottom'].map(s=>[s,Math.round(document.querySelector(s).getBoundingClientRect().height)]))`);
      assert.ok(desktopBottom <= 768, `primary desktop actions fit one viewport (bottom ${desktopBottom}; ${JSON.stringify(geometry)})`);
      assert.equal(await evaluate(`document.querySelector('[data-testid="liquidity-equality-table"]').getBoundingClientRect().top>=document.querySelector('.liq-bottom').getBoundingClientRect().bottom`), true, 'equality table follows the action-first workspace');
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
      assert.equal(await evaluate(`document.querySelector('.liq-bottom').getBoundingClientRect().bottom<=innerHeight`), true);
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false }, sessionId);
      await evaluate(`document.querySelectorAll('.liq-frame')[6].click()`);
      assert.match(await evaluate(`document.querySelector('#chart-title').textContent`), /1H/);
      assert.equal(await evaluate(`document.querySelectorAll('.zone').length`), 1, 'EQH zone rendered under strict CSP');
      await evaluate(`document.querySelectorAll('.liq-chart-toggles input')[1].click()`);
      await waitFor(`document.querySelectorAll('.zone').length===0`);
      await evaluate(`document.querySelectorAll('.liq-chart-toggles input')[1].click()`);
      await evaluate(`document.querySelectorAll('.liq-indices button')[1].click()`);
      assert.match(await evaluate(`document.querySelector('.liq-decision .liq-kicker').textContent`), /SENSEX/);
      for (const theme of ['dark', 'light']) {
        await evaluate(`if(document.documentElement.dataset.theme!=='${theme}')document.querySelector('[aria-label="Dark mode"]').click()`);
        await waitFor(`document.documentElement.dataset.theme==='${theme}'`);
        const colors = await evaluate(`(()=>{const r=getComputedStyle(document.documentElement),c=getComputedStyle(document.querySelector('.liq-frame.highlighted'));return {page:r.backgroundColor,card:c.backgroundColor,text:r.color}})()`);
        assert.notEqual(colors.page, colors.card); assert.notEqual(colors.text, colors.page);
      }
      await clickText('Window 09:15 - 15:30 IST Edit');
      await evaluate(`(()=>{const e=document.querySelector('.liq-settings input');e.value='10:00';e.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.liq-settings').requestSubmit()})()`);
      await waitFor(`document.querySelector('.liq-window').textContent.includes('10:00')`);
      await waitFor(`document.querySelector('[data-testid="liquidity-action"]').textContent==='BUY'`);
      assert.equal(queries.at(-1).get('entryStart'), '10:00');
    });
    await t.test('equal-high/equal-low table covers twelve frames, follows the index selector, and separates missing minute sources', async () => {
      assert.equal(await evaluate(`document.querySelectorAll('[data-equality-timeframe]').length`), 12);
      assert.equal(await evaluate(`document.querySelectorAll('[data-equality-state="verified"]').length`), 12);
      assert.match(await evaluate(`document.querySelector('[data-equality-timeframe="5M"] .eq-high').textContent`), /210\.95/);
      assert.match(await evaluate(`document.querySelector('[data-equality-timeframe="3M"] .eq-low').textContent`), /194\.95/);
      await evaluate(`document.querySelectorAll('.liq-indices button')[0].click()`);
      await waitFor(`document.querySelector('[data-equality-timeframe="5M"] .eq-high').textContent.includes('110.95')`);
      assert.match(await evaluate(`document.querySelector('[data-testid="liquidity-equality-table"]').textContent`), /Nifty 50/);
      assert.match(await evaluate(`document.querySelector('[data-equality-timeframe="1M"]').textContent`), /No|None|Not detected/i);
      await evaluate(`document.querySelector('.liq-checkbox input').click()`);
      assert.equal(await evaluate(`document.querySelectorAll('[data-equality-timeframe]').length`), 12, 'valid-entry filter does not hide diagnostic pools');
      await evaluate(`document.querySelector('.liq-checkbox input').click()`);
      mode = 'equality-small-unavailable'; await clickText('Refresh');
      await waitFor(`document.querySelector('[data-equality-timeframe="5M"]').dataset.equalityState==='unverified'`);
      assert.equal(await evaluate(`document.querySelector('[data-equality-timeframe="1H"]').dataset.equalityState`), 'verified');
      mode = 'ready'; await clickText('Refresh');
      await waitFor(`document.querySelector('[data-equality-timeframe="5M"]').dataset.equalityState==='verified'`);
    });
    await t.test('snapshot and stale history cannot activate BUY, reconnect requires a new quote', async () => {
      for (const badMode of ['snapshot', 'oldquote', 'stale']) {
        mode = badMode; await cdp('Page.navigate', { url }, sessionId);
        await waitFor(`document.querySelectorAll('.liq-frame').length===9&&document.querySelector('.liq-plan strong')?.textContent==='100.00'`);
        assert.equal(await action(), 'WAIT', badMode);
        assert.equal(await evaluate(`Array.from(document.querySelectorAll('button')).find(e=>e.textContent==='LOG TRADE').disabled`), true);
      }
      mode = 'ready'; await cdp('Page.navigate', { url }, sessionId);
      await waitFor(`document.querySelector('[data-testid="liquidity-action"]')?.textContent==='BUY'`);
      for (const client of clients) send(client, 'status', { state: 'reconnecting' });
      await waitFor(`document.querySelector('[data-testid="liquidity-action"]').textContent==='WAIT'`);
      for (const client of clients) send(client, 'status', { state: 'live' });
      assert.equal(await action(), 'WAIT');
      for (const client of clients) for (const symbol of symbols) send(client, 'quote', { symbol, price: 103, timestamp: clock() });
      await waitFor(`document.querySelector('[data-testid="liquidity-action"]').textContent==='BUY'`);
      mode = 'error'; await clickText('Refresh');
      await waitFor(`document.querySelector('[role="alert"]')?.textContent.includes('History refresh failed')`);
      assert.equal(await action(), 'WAIT');
      assert.equal(await evaluate(`document.querySelector('.liq-plan strong').textContent`), '100.00', 'failed refresh retains evidence');
      assert.equal(await evaluate(`document.querySelectorAll('[data-equality-state="unverified"]').length`), 12, 'failed refresh cannot label cached equal zones verified');
    });
    await t.test('trader guide explains trap direction, exact plan, exits and conflicted WAIT without enabling an entry', async () => {
      mode = 'ready'; await cdp('Page.navigate', { url }, sessionId);
      await waitFor(`document.querySelector('[data-testid="liquidity-action"]')?.textContent==='BUY'`);
      await clickText('How to trade');
      await waitFor(`document.querySelector('.trader-guide[open]')`);
      let text = await evaluate(`document.querySelector('.trader-guide').textContent`);
      assert.match(text, /Confirmed long candidate/);
      assert.match(text, /SSL TRAP: bullish context/);
      assert.match(text, /BSL TRAP: bearish context/);
      assert.match(text, /TRAP is a context badge, not an entry signal/);
      assert.match(text, /LONG checklist/); assert.match(text, /SHORT checklist/);
      assert.match(text, /Confirm your partial was actually taken/);
      assert.equal(await evaluate(`document.querySelector('.trader-guide .plan-levels dd').textContent`), '100.00');
      await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, sessionId);
      await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, sessionId);
      await waitFor(`!document.querySelector('.trader-guide')`);
      mode = 'conflicted'; await cdp('Page.navigate', { url }, sessionId);
      await waitFor(`document.querySelector('.liq-decision p')?.textContent.includes('higher-timeframe conflict')`);
      await clickText('How to trade'); await waitFor(`document.querySelector('.trader-guide[open]')`);
      text = await evaluate(`document.querySelector('.trader-guide').textContent`);
      assert.match(text, /WAIT: higher-timeframe conflict/);
      assert.match(text, /CONTEXT ONLY, NOT A NEW ENTRY/);
      await clickText('Close guide');
      assert.equal(await action(), 'WAIT');
      assert.equal(await evaluate(`Array.from(document.querySelectorAll('button')).find(e=>e.textContent==='LOG TRADE').disabled`), true);
    });
    await t.test('fresh quote updates the partial chart and a live objective touch cannot revive after retracement', async () => {
      mode = 'ready'; await cdp('Page.navigate', { url }, sessionId);
      await waitFor(`document.querySelector('[data-testid="liquidity-action"]')?.textContent==='BUY'`);
      await evaluate(`window.liquidityCanvasBefore=[...document.querySelectorAll('[data-testid="liquidity-chart"] canvas')].map(c=>c.toDataURL()).join('|')`);
      for (const client of clients) for (const symbol of symbols) send(client, 'quote', { symbol, price: 104, timestamp: clock() });
      await waitFor(`document.querySelector('.liq-chart-context').textContent.includes('C 104.00')`);
      await waitFor(`[...document.querySelectorAll('[data-testid="liquidity-chart"] canvas')].map(c=>c.toDataURL()).join('|')!==window.liquidityCanvasBefore`);
      assert.equal(await evaluate(`document.querySelector('.liq-plan strong').textContent`), '100.00', 'live context does not rewrite confirmation entry');
      const before = historyRequests;
      for (const client of clients) for (const symbol of symbols) send(client, 'quote', { symbol, price: 110, timestamp: clock() });
      await waitFor(`document.querySelector('[data-testid="liquidity-action"]').textContent==='WAIT'`);
      for (const client of clients) for (const symbol of symbols) send(client, 'quote', { symbol, price: 103, timestamp: clock() });
      await waitFor(`document.querySelector('.liq-indices button strong').textContent==='103.00'`);
      assert.equal(await action(), 'WAIT');
      assert.equal(historyRequests, before, 'quote safety is enforced before the next history poll');
      assert.equal(await evaluate(`Array.from(document.querySelectorAll('button')).find(e=>e.textContent==='LOG TRADE').disabled`), true);
    });
    await t.test('entry TTL expires on the UI clock before the next history poll', async () => {
      mode = 'ttl'; await cdp('Page.navigate', { url }, sessionId);
      await waitFor(`document.querySelector('[data-testid="liquidity-action"]')?.textContent==='BUY'`);
      const before = historyRequests;
      await evaluate(`window.liquidityClockOffset=3000`);
      await waitFor(`document.querySelector('[data-testid="liquidity-action"]').textContent==='WAIT'`);
      assert.equal(historyRequests, before);
      assert.match(await evaluate(`document.querySelector('.liq-decision p').textContent`), /aged out/);
      mode = 'ready'; await cdp('Page.navigate', { url }, sessionId);
      await waitFor(`document.querySelector('[data-testid="liquidity-action"]')?.textContent==='BUY'`);
    });
    await t.test('SIMULATED uses real engine locally with no history or SSE requests, and journal retains source', async () => {
      await clickText('SIMULATED');
      await waitFor(`document.querySelector('[data-testid="liquidity-action"]').textContent==='BUY'&&document.querySelector('.liq-feed-badge').textContent.includes('SIMULATED')`);
      assert.equal(await evaluate(`document.querySelector('.liq-bottom').getBoundingClientRect().bottom<=innerHeight`), true, 'full engine checklist and simulation controls fit desktop');
      assert.equal(await evaluate(`document.querySelectorAll('[data-equality-timeframe]').length`), 12);
      assert.equal(await evaluate(`document.querySelector('[data-equality-timeframe="1M"]').dataset.equalityState`), 'unverified', '15M simulation fixtures cannot manufacture 1M equality');
      const before = { historyRequests, streamRequests };
      await evaluate(`window.refreshLiquidity?.()`);
      await clickText('Advance 15m'); await clickText('Reset');
      await waitFor(`document.querySelector('[data-testid="liquidity-action"]').textContent==='BUY'`);
      assert.match(await evaluate(`document.querySelector('.liq-management strong').textContent`), /LOCKED/);
      await evaluate(`(()=>{const b=Array.from(document.querySelectorAll('button')).find(e=>e.textContent==='Advance 15m');for(let i=0;i<8;i++)b.click()})()`);
      await waitFor(`document.querySelector('.liq-management strong').textContent==='BE AVAILABLE'`);
      await clickText('How to trade'); await waitFor(`document.querySelector('.trader-guide[open]')`);
      assert.match(await evaluate(`document.querySelector('.trader-guide').textContent`), /Current advisory BE:\s*AVAILABLE/);
      await clickText('Close guide');
      await clickText('Reset');
      await waitFor(`document.querySelector('[data-testid="liquidity-action"]').textContent==='BUY'`);
      assert.deepEqual({ historyRequests, streamRequests }, before);
      await clickText('LOG TRADE'); await waitFor(`document.querySelector('.liq-journal[open]')`);
      await evaluate(`document.querySelector('.liq-journal form').requestSubmit()`);
      await waitFor(`document.querySelector('.liq-journal-entries article')`);
      assert.equal(posts.at(-1).source, 'SIMULATED'); assert.equal(posts.at(-1).kind, 'analytical-plan');
      assert.equal('recordedAt' in posts.at(-1), false);
      await clickText('Close');
      await evaluate(`(()=>{const e=document.querySelector('.liq-simulation select');e.value='bearish';e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
      await waitFor(`document.querySelector('[data-testid="liquidity-action"]').textContent==='SELL'`);
      await evaluate(`(()=>{const e=document.querySelector('.liq-simulation select');e.value='neutral';e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
      await waitFor(`document.querySelector('[data-testid="liquidity-action"]').textContent==='WAIT'`);
      await evaluate(`document.querySelector('.liq-checkbox input').click()`);
      assert.equal(await evaluate(`document.querySelector('.liq-filter-note strong').textContent`), 'No valid setup.');
      assert.equal(await evaluate(`document.querySelector('.liq-plan strong').textContent`), 'Unavailable');
      assert.ok(await evaluate(`document.querySelectorAll('[data-testid="liquidity-chart"] canvas').length`) >= 2, 'valid-only retains candle context');
      await evaluate(`document.querySelector('.liq-checkbox input').click()`);
    });
    await t.test('manual OHLC validates input and calls the shared engine, preserving manual provenance', async () => {
      await clickText('MANUAL OHLC'); await waitFor(`document.querySelector('#manual-title')`);
      await evaluate(`document.querySelector('dialog:not(.liq-journal) form').requestSubmit()`);
      await waitFor(`document.querySelector('.manual-error')`);
      const fixture = generateLiquiditySimulation('bullish', 0);
      const csv = bars => bars.map(bar => [bar.time, bar.open, bar.high, bar.low, bar.close].join(',')).join('\n');
      const manual = fixture.markets['NSE:NIFTY50-INDEX'];
      await evaluate(`(()=>{for(const [id,value]of Object.entries(${JSON.stringify({ 'manual-daily': csv(manual.daily), 'manual-intraday': csv(manual.intraday), 'manual-asof': new Date(fixture.asOf).toISOString() })})){const e=document.getElementById(id);e.value=value;e.dispatchEvent(new Event('input',{bubbles:true}))}document.querySelector('dialog:not(.liq-journal) form').requestSubmit()})()`);
      await waitFor(`document.querySelector('.liq-feed-badge').textContent.includes('MANUAL')`);
      assert.equal(await action(), 'BUY');
      assert.match(await evaluate(`document.querySelector('.liq-feed').textContent`), /NO FYERS REQUESTS/);
    });
    await t.test('390px mobile has readable scroll fallback and preserves existing navigation', async () => {
      await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sessionId);
      await evaluate(`new Promise(resolve=>setTimeout(resolve,100))`);
      assert.equal(await evaluate(`document.documentElement.scrollWidth<=innerWidth`), true);
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('a[href="/liquidity"]')).display!=='none'`), true);
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('.liq-actions')).display`), 'grid');
      await evaluate(`document.querySelector('[data-testid="liquidity-equality-table"]').scrollIntoView()`);
      const region = `[data-testid="liquidity-equality-table"] [role="region"]`;
      assert.equal(await evaluate(`document.querySelector('${region}').scrollWidth>document.querySelector('${region}').clientWidth`), true);
      await evaluate(`document.querySelector('${region}').focus()`);
      await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 }, sessionId);
      await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 }, sessionId);
      await waitFor(`document.querySelector('${region}').scrollLeft>0`);
      await evaluate(`document.querySelector('.rail-nav a[href="/crt"]').click()`);
      await waitFor(`document.title.startsWith('CRT Monitor')`);
      await evaluate(`document.querySelector('.rail-nav a[href="/"]').click()`);
      await waitFor(`document.querySelector('#app-id')`);
    });
    await t.test('unauthorized mode issues no market requests; a 401 clears evidence and parent authorization', async () => {
      authorized = false; const before = { historyRequests, streamRequests };
      await cdp('Page.navigate', { url }, sessionId);
      await waitFor(`document.querySelector('.liq-feed-badge')?.textContent.includes('NOT AUTHORIZED')`);
      assert.equal(await action(), 'WAIT'); assert.deepEqual({ historyRequests, streamRequests }, before);
      assert.equal(await evaluate(`document.querySelectorAll('[data-equality-state="unverified"]').length`), 12);
      authorized = true; mode = 'ready'; await cdp('Page.navigate', { url }, sessionId);
      await waitFor(`document.querySelector('[data-testid="liquidity-action"]')?.textContent==='BUY'`);
      mode = 'revoked'; await evaluate(`window.refreshLiquidity()`);
      await waitFor(`document.querySelector('.liq-feed-badge').textContent.includes('NOT AUTHORIZED')`);
      assert.equal(await action(), 'WAIT'); assert.equal(await evaluate(`document.querySelector('.liq-plan strong').textContent`), 'Unavailable');
      const after = historyRequests; await evaluate(`window.refreshLiquidity()`); assert.equal(historyRequests, after);
    });
    assert.deepEqual(exceptions, [], 'no runtime errors');
  } finally {
    chrome.kill(); await new Promise(resolve => chrome.once('exit', resolve));
    for (const client of clients) client.end();
    await new Promise(resolve => server.close(resolve));
    await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
