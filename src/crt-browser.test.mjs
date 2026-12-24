import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { spawn } from 'node:child_process';
import { CRT_PAIRS, classifyCrtPair } from '../shared/crt-pair-engine.mjs';
import { crtExpectedClosedBoundary } from '../shared/crt-engine.mjs';

test('CRT Chrome smoke: current priority, historical A+, switching, mobile, authorization', { timeout: 60000 }, async t => {
  let authorized = true;
  let requests = 0;
  let pairRequests = 0;
  let mode = 'ready';
  const pairClock = Date.parse('2026-12-22T08:00:00+05:30');
  const liveStart = Date.parse('2026-12-22T09:16:00+05:30');
  let liveClock = liveStart, liveClosedThrough = liveStart;
  const pairClients = new Set();
  const sendPair = (event, data) => { for (const response of pairClients) if (!response.writableEnded) response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
  const pairQuote = price => { for (const symbol of ['NSE:NIFTY50-INDEX', 'NSE:NIFTYBANK-INDEX', 'BSE:SENSEX-INDEX']) sendPair('quote', { symbol, price, timestamp: liveClock }); };
  const makeMarket = () => ({
    lastPrice: 110, lastBarTime: Date.now(), bias: { direction: 'bullish', score: 10 },
    activeRanges: [{ id: 'blocked', status: 'active' }, { id: 'current', status: 'active' }],
    timeframes: [
      { timeframe: 'W', confirmedBars: [{}], activeRanges: [{ id: 'current', direction: 'bullish' }], retiredRanges: [] },
      { timeframe: 'D', confirmedBars: [{}], activeRanges: [], retiredRanges: [{ status: 'invalidated' }] },
    ],
    signals: [
      ...Array.from({ length: 25 }, (_, i) => ({ setupId: `retired-${i}`, status: 'discarded', triggerTime: i, aPlus: { qualified: true } })),
      { setupId: 'blocked', status: 'waiting', eligible: false, triggerTime: 300, aPlus: { qualified: false } },
      { setupId: 'current', timeframe: '1H', direction: 'bullish', status: 'confirmed', eligible: true, triggerTime: 200, entryReference: 100, currentPrice: 110, stop: 95, rr: 2, checklist: [{ label: 'Aligned bias', passed: true }], aPlus: { qualified: false } },
    ],
    developing1H: { status: 'provisional', direction: 'bullish', eligible: false, reason: 'Partial sweep from completed constituents.' },
    exits: [{ setupId: 'current', status: 'monitor', policy: 'objective-based', objectiveBasedExit: { triggered: false, requiresClose: false }, originalTimeBasedExit: { triggered: true, threshold: 108, requiresClose: false, rule: 'New candle takes previous candle high.' }, management: { partial: { status: 'consider' }, breakeven: { status: 'waiting-for-structure' } } }],
  });
  const chartMarket = () => {
    const now = mode.startsWith('pair-') ? mode.startsWith('pair-live') ? liveClock : pairClock : Date.now(), short = mode === 'chart-short', conflicted = mode === 'chart-conflict';
    const durations = { MN: 30 * 86400000, W: 7 * 86400000, D: 86400000, '4H': 240 * 60000, '3H': 180 * 60000, '2H': 120 * 60000, '1H': 60 * 60000, '30M': 30 * 60000, '15M': 15 * 60000 };
    const timeframes = Object.entries(durations).map(([timeframe, duration]) => {
      const bars = Array.from({ length: 20 }, (_, index) => ({ time: now - 60000 - (20 - index) * duration, endTime: now - 60000 - (19 - index) * duration,
        open: 100, high: index === 16 ? 130 : index === 17 ? 108 : index === 18 ? 120 : index === 19 ? 125 : 110,
        low: index === 17 ? 85 : index === 18 ? 95 : index === 19 ? 97 : 90, close: index === 19 ? 105 : 100 }));
      if (short) for (const bar of bars) Object.assign(bar, { open: 300 - bar.open, high: 300 - bar.low, low: 300 - bar.high, close: 300 - bar.close });
      const range = { id: `chart-${timeframe}`, timeframe, status: 'active', direction: short ? 'bearish' : 'bullish',
        referenceTime: bars[16].time, referenceEndTime: bars[16].endTime, formationTime: bars[17].time, confirmedAt: bars[17].endTime,
        referenceHigh: bars[16].high, referenceLow: bars[16].low, sweepExtreme: short ? bars[17].high : bars[17].low, target: short ? bars[16].low : bars[16].high };
      const opposite = { id: 'weekly-bear', timeframe, status: 'active', direction: 'bearish', referenceTime: bars[18].time, referenceEndTime: bars[18].endTime,
        formationTime: bars[19].time, confirmedAt: bars[19].endTime, referenceHigh: bars[18].high, referenceLow: bars[18].low, sweepExtreme: bars[19].high, target: bars[18].low };
      return { timeframe, confirmedBars: bars.slice(-2), confirmedBarCount: bars.length, chartCandles: bars,
        activeRanges: conflicted && timeframe === 'W' ? [range, opposite] : [range], retiredRanges: [] };
    });
    const target = short ? 172 : 128;
    return { ...makeMarket(), lastPrice: short ? 195 : 105, activeRanges: timeframes.flatMap(frame => frame.activeRanges), timeframes,
      signals: [{ id: 'chart-plan', setupId: 'chart-1H', timeframe: '1H', direction: short ? 'bearish' : 'bullish', status: 'confirmed', eligible: !conflicted,
        triggerTime: now - 120000, entryReference: short ? 200 : 100, stop: short ? 216 : 84, risk: 16, rr: 1.75, expiresAt: now + 3600000,
        targets: [{ price: target, distance: 28, timeframe: '1H' }, { price: short ? 170 : 130, distance: 30, timeframe: 'W' }], checklist: [] }],
      exits: [{ setupId: 'chart-1H', status: 'monitor', reasons: [] }], developing1H: undefined };
  };
  const pairMarket = (symbol) => {
    const market = chartMarket();
    for (const timeframe of ['5M', '3M', '1M']) {
      const template = market.timeframes.find(frame => frame.timeframe === '15M');
      market.timeframes.push({ ...template, timeframe, activeRanges: template.activeRanges.map(range => ({ ...range, id: `pair-${timeframe}`, timeframe })) });
    }
    for (const frame of market.timeframes) {
      frame.available = !(mode === 'pair-small-missing' && ['1M', '3M', '5M'].includes(frame.timeframe));
      frame.lastConfirmedAt = frame.chartCandles.at(-1).endTime;
      if (['2H', '5M', '1M'].includes(frame.timeframe)) frame.activeRanges = [];
      if (mode === 'pair-bearish' && ['D', '4H'].includes(frame.timeframe)) {
        frame.chartCandles = frame.chartCandles.map(bar => ({ ...bar, open: 300 - bar.open, high: 300 - bar.low, low: 300 - bar.high, close: 300 - bar.close }));
        frame.confirmedBars = frame.chartCandles.slice(-2);
        frame.activeRanges = frame.activeRanges.map(range => ({ ...range, direction: 'bearish', referenceHigh: 300 - range.referenceLow, referenceLow: 300 - range.referenceHigh, sweepExtreme: 300 - range.sweepExtreme, target: 300 - range.target }));
      }
    }
    const weekly = market.timeframes.find(frame => frame.timeframe === 'W');
    const last = weekly.chartCandles.at(-1), prior = weekly.chartCandles.at(-2);
    weekly.activeRanges.push({ id: 'pair-W-bear', timeframe: 'W', status: 'active', direction: 'bearish', referenceTime: prior.time,
      formationTime: last.time, confirmedAt: last.endTime, referenceHigh: prior.high, referenceLow: prior.low, sweepExtreme: last.high, target: prior.low });
    const third = market.timeframes.find(frame => frame.timeframe === '3H');
    third.activeRanges = third.activeRanges.map(range => ({ ...range, direction: 'bearish', target: range.referenceLow, sweepExtreme: range.referenceHigh + 10 }));
    if (mode.startsWith('pair-live')) {
      const minute = market.timeframes.find(frame => frame.timeframe === '1M');
      const previousEnd = Date.parse('2026-12-21T15:30:00+05:30');
      const bars = Array.from({ length: 20 }, (_, index) => ({ time: previousEnd - (20 - index) * 60000, endTime: previousEnd - (19 - index) * 60000,
        open: 100, high: index === 17 ? 130 : index === 18 ? 108 : 125, low: index === 18 ? 85 : 97, close: 105 }));
      bars.push({ time: liveStart - 60000, endTime: liveStart, open: 100, high: 125, low: 97, close: 105 });
      minute.chartCandles = bars; minute.confirmedBars = bars.slice(-2);
      minute.activeRanges = [{ id: 'live-minute', timeframe: '1M', status: 'active', direction: 'bullish', referenceTime: bars[17].time,
        formationTime: bars[18].time, confirmedAt: bars[18].endTime, referenceHigh: 130, referenceLow: 90, sweepExtreme: 85, target: 130 }];
      for (const frame of market.timeframes) {
        frame.sourceAvailable = true;
        frame.lastConfirmedAt = Math.max(frame.lastConfirmedAt, crtExpectedClosedBoundary(frame.timeframe, liveClosedThrough));
      }
      minute.lastConfirmedAt = liveClosedThrough;
      if (liveClosedThrough > liveStart) {
        const closed = { time: liveStart, endTime: liveStart + 60000, open: 105, high: 105, low: 89, close: mode === 'pair-live-invalidated' ? 89 : 105 };
        minute.chartCandles.push(closed); minute.confirmedBars = minute.chartCandles.slice(-2);
        if (mode === 'pair-live-invalidated') {
          minute.retiredRanges = minute.activeRanges.map(range => ({ ...range, status: 'invalidated', retiredAt: closed.endTime, retirementObservedAt: closed.endTime }));
          minute.activeRanges = [];
        } else if (mode === 'pair-live-closed') minute.activeRanges.push({ id: 'live-new-minute', timeframe: '1M', status: 'active', direction: 'bullish',
          referenceTime: liveStart - 60000, formationTime: liveStart, confirmedAt: closed.endTime, referenceHigh: 125, referenceLow: 97, sweepExtreme: 89, target: 125 });
      }
    }
    for (const frame of market.timeframes) for (const range of frame.activeRanges) range.boundary = range.direction === 'bullish' ? range.referenceLow : range.referenceHigh;
    if (mode.includes('match')) {
      for (const frame of market.timeframes) {
        frame.activeRanges = frame.activeRanges.map(range => ({ ...range, id: `${symbol}:${range.id}` }));
        if (mode.startsWith('pair-match') && symbol === 'BSE:SENSEX-INDEX' && frame.timeframe === '15M') {
          frame.activeRanges = frame.activeRanges.map(range => ({ ...range, direction: 'bearish', target: 90, boundary: 130 }));
        }
        if (mode.startsWith('pair-match') && symbol === 'NSE:NIFTYBANK-INDEX' && frame.timeframe === '30M') frame.activeRanges = [];
        if (mode === 'pair-match-missing' && symbol === 'BSE:SENSEX-INDEX' && ['1M', '3M', '5M'].includes(frame.timeframe)) frame.available = false;
      }
    }
    market.pairs = CRT_PAIRS.map(pair => ({ ...pair, ...classifyCrtPair(market.timeframes.find(frame => frame.timeframe === pair.higher), market.timeframes.find(frame => frame.timeframe === pair.lower)) }));
    market.signals = []; market.exits = []; market.activeRanges = market.timeframes.flatMap(frame => frame.activeRanges);
    market.coverage = { higher: { status: 'ready' }, oneMinute: { status: mode === 'pair-small-missing' ? 'unavailable' : 'ready' } };
    return market;
  };
  const server = createServer(async (request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    if (request.url === '/api/connection') {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ state: authorized ? 'connected' : 'disconnected', expiresAt: Date.now() + 3600000, connectedAt: Date.now(), hasSecret: true }));
    } else if (request.url === '/api/crt') {
      requests++;
      response.setHeader('Content-Type', 'application/json');
      if (mode === 'error' || mode === 'revoked') {
        response.writeHead(mode === 'revoked' ? 401 : 502);
        response.end(JSON.stringify({ error: mode === 'revoked' ? 'FYERS authorization expired.' : 'History refresh failed.' }));
      } else {
        const symbols = ['NSE:NIFTY50-INDEX', 'BSE:SENSEX-INDEX', 'NSE:NIFTYBANK-INDEX'];
        response.end(JSON.stringify({ schemaVersion: 1, asOf: Date.now(),
          markets: Object.fromEntries(symbols.map(symbol => [symbol, mode === 'empty' ? { lastPrice: null, timeframes: [{ timeframe: '1H', confirmedBars: [], developing: null, activeRanges: [] }] } : mode.startsWith('chart-') ? chartMarket() : makeMarket()])),
          data: { instruments: Object.fromEntries(symbols.map(symbol => [symbol, { status: mode === 'stale' || mode === 'chart-stale' ? 'stale' : mode === 'empty' ? 'empty' : 'ready', errors: mode === 'stale' || mode === 'chart-stale' ? [{ message: 'History refresh failed.' }] : [] }])) },
        }));
      }
    } else if (path === '/api/crt-pair/stream') {
      response.writeHead(200, { 'content-type': 'text/event-stream' }); pairClients.add(response);
      response.write(`event: status\ndata: {"state":"live"}\n\n`);
      if (mode.startsWith('pair-live')) queueMicrotask(() => pairQuote(105));
      request.on('close', () => pairClients.delete(response));
    } else if (path === '/api/crt-pair') {
      pairRequests++;
      response.setHeader('Content-Type', 'application/json');
      if (mode === 'pair-401') { response.writeHead(401); return response.end(JSON.stringify({ error: 'Reauthorize FYERS.' })); }
      if (mode === 'pair-error') { response.writeHead(502); return response.end(JSON.stringify({ error: 'Pair request failed.' })); }
      const symbols = ['NSE:NIFTY50-INDEX', 'BSE:SENSEX-INDEX', 'NSE:NIFTYBANK-INDEX'];
      response.end(JSON.stringify({ asOf: mode.startsWith('pair-live') ? liveClock : pairClock, source: 'FYERS', pairs: CRT_PAIRS,
        markets: Object.fromEntries(symbols.map(symbol => [symbol, pairMarket(symbol)])), data: { source: 'FYERS' } }));
    } else {
      try {
        const path = request.url?.startsWith('/assets/') ? `../dist${request.url}` : '../dist/index.html';
        response.setHeader('Content-Type', extname(path) === '.js' ? 'text/javascript' : extname(path) === '.css' ? 'text/css' : 'text/html');
        response.end(await readFile(new URL(path, import.meta.url)));
      } catch { response.writeHead(404); response.end(); }
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const profile = await mkdtemp(join(tmpdir(), 'crt-chrome-'));
  const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless', '--no-first-run', '--no-default-browser-check', '--remote-debugging-pipe', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  let diagnostics = '';
  chrome.stderr.on('data', data => { diagnostics += data.toString(); });
  const pending = new Map();
  let sequence = 0;
  let buffer = '';
  chrome.stdio[4].on('data', data => {
    buffer += data.toString();
    let boundary;
    while ((boundary = buffer.indexOf('\0')) !== -1) {
      const message = JSON.parse(buffer.slice(0, boundary));
      buffer = buffer.slice(boundary + 1);
      if (message.id) { pending.get(message.id)?.(message); pending.delete(message.id); }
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
    await cdp('Page.enable', {}, sessionId);
    await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `const originalNow=Date.now;if(location.search.includes('live-test')){window.pairTestNow=${liveStart};Date.now=()=>window.pairTestNow;}const interval = window.setInterval; window.setInterval = (callback, ms, ...args) => { if (ms === 30000 || ms === 15000) window.refreshCRT = callback;if(ms===1000)window.appClockTick=callback;return interval(callback, ms, ...args); };` }, sessionId);
    const evaluate = async expression => {
      const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    };
    const ready = () => evaluate(`new Promise((resolve, reject) => { const end = Date.now()+5000; const poll = () => document.querySelector('[data-setup-id="current"]') ? resolve(true) : Date.now()>end ? reject(new Error('CRT not rendered')) : setTimeout(poll,25); poll(); })`);
    const waitFor = expression => evaluate(`new Promise((resolve, reject) => { const end = performance.now()+5000; const poll = () => (${expression}) ? resolve(true) : performance.now()>end ? reject(new Error('Expected CRT state not rendered: '+${JSON.stringify(expression)})) : setTimeout(poll,25); poll(); })`);
    const url = `http://127.0.0.1:${server.address().port}/crt`;
    await cdp('Page.navigate', { url }, sessionId);
    await ready();
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('[data-testid="current-signals"] [data-setup-id]'), e => e.dataset.setupId)`), ['current', 'blocked']);
    assert.equal(await evaluate(`document.querySelector('[data-testid="current-a-plus"]').textContent`), 'Current A+ not qualified');
    assert.equal(await evaluate(`document.querySelector('[data-setup-id="retired-0"]') === null`), true);
    assert.equal(await evaluate(`document.body.textContent.includes('Confirmation entry (immutable, not a fill)') && document.body.textContent.includes('Current reference price (separate)')`), true);
    assert.equal(await evaluate(`document.body.textContent.includes('Developing 1H context') && document.body.textContent.includes('Original Time-Based Exit (alternative)') && document.body.textContent.includes('waiting-for-structure')`), true);
    await t.test('active cards are highlighted and readable themes persist across reload and navigation', async () => {
      assert.equal(await evaluate(`document.querySelectorAll('.crt-frame.has-active').length`), 1);
      assert.equal(await evaluate(`document.querySelector('.crt-frame.has-active h3').textContent`), 'W');
      assert.match(await evaluate(`document.querySelector('.crt-frame.has-active').textContent`), /ACTIVE/);
      assert.equal(await evaluate(`document.querySelectorAll('.crt-instrument.has-active').length`), 3);
      for (const theme of ['dark', 'light', 'dark']) {
        await evaluate(`if (document.documentElement.dataset.theme !== '${theme}') document.querySelector('[role="switch"][aria-label="Dark mode"]').click()`);
        await waitFor(`document.documentElement.dataset.theme === '${theme}'`);
        assert.equal(await evaluate(`localStorage.getItem('pinaka-theme')`), theme);
        assert.equal(await evaluate(`document.querySelector('[role="switch"]').getAttribute('aria-checked')`), String(theme === 'dark'));
        const colors = await evaluate(`(() => {
          const root = getComputedStyle(document.documentElement), active = getComputedStyle(document.querySelector('.crt-frame.has-active'));
          const rgb = text => text.match(/[\\d.]+/g).slice(0,3).map(Number);
          const luminance = text => rgb(text).map(c => c / 255).map(c => c <= .04045 ? c/12.92 : ((c+.055)/1.055)**2.4).reduce((n,c,i) => n + c*[.2126,.7152,.0722][i],0);
          const contrast = (a,b) => (Math.max(luminance(a),luminance(b))+.05)/(Math.min(luminance(a),luminance(b))+.05);
          return { page: root.backgroundColor, active: active.backgroundColor, textContrast: contrast(root.color,root.backgroundColor), cardContrast: contrast(active.color,active.backgroundColor) };
        })()`);
        assert.notEqual(colors.page, colors.active);
        assert.ok(colors.textContrast >= 4.5 && colors.cardContrast >= 4.5, 'normal text meets AA contrast');
      }
      await cdp('Page.reload', {}, sessionId);
      await ready();
      assert.equal(await evaluate(`document.documentElement.dataset.theme`), 'dark');
      await evaluate(`document.querySelector('.rail-nav a[href="/"]').click()`);
      await waitFor(`document.querySelector('#app-id')`);
      assert.equal(await evaluate(`document.documentElement.dataset.theme`), 'dark');
      assert.notEqual(await evaluate(`getComputedStyle(document.querySelector('#app-id')).backgroundColor`), 'rgb(255, 255, 255)');
      await evaluate(`document.querySelector('.rail-nav a[href="/crt"]').click()`);
      await ready();
    });
    await t.test('all nine card charts render real OHLC, trade overlays and an expanded synchronized view', async () => {
      mode = 'chart-long'; await cdp('Page.navigate', { url }, sessionId);
      await waitFor(`document.querySelectorAll('[data-testid="crt-chart"] .chart-clock').length===9 && document.querySelector('[data-timeframe="1H"]').textContent.includes('LONG analytical candidate')`);
      assert.equal(await evaluate(`document.querySelectorAll('[data-testid="crt-chart"] canvas').length>=9`), true);
      await waitFor(`document.querySelector('[data-timeframe="1H"] .range-shade rect')`);
      const text = await evaluate(`document.querySelector('[data-timeframe="1H"] .legend').textContent`);
      assert.match(text, /LONG 15M confirmation/); assert.match(text, /100/); assert.match(text, /Stop/); assert.match(text, /84/); assert.match(text, /TP1/); assert.match(text, /128/);
      await evaluate(`document.querySelector('[aria-label="Expand 1H CRT chart"]').click()`);
      await waitFor(`document.querySelector('.crt-chart-dialog[open]')`);
      assert.equal(await evaluate(`document.querySelector('.crt-chart-dialog .chart-area').getBoundingClientRect().height`), 450);
      assert.match(await evaluate(`document.querySelector('.crt-chart-dialog').textContent`), /LONG analytical candidate/);
      await evaluate(`Array.from(document.querySelectorAll('.crt-chart-dialog button')).find(button=>button.textContent==='Close chart').click()`);
      mode = 'chart-short'; await cdp('Page.navigate', { url }, sessionId);
      await waitFor(`document.querySelector('[data-timeframe="1H"]')?.textContent.includes('SHORT analytical candidate')`);
      assert.match(await evaluate(`document.querySelector('[data-timeframe="1H"] .legend').textContent`), /SHORT 15M confirmation/);
      mode = 'chart-stale'; await cdp('Page.navigate', { url }, sessionId);
      await waitFor(`document.querySelector('[data-timeframe="1H"]')?.textContent.includes('Cached / unavailable evidence only')`);
      assert.equal(await evaluate(`document.querySelector('[data-timeframe="1H"] .legend').textContent.includes('LONG analytical candidate')`), false);
    });
    await t.test('opposing weekly ranges require selection, keep selection in expanded view and never invent entries', async () => {
      mode = 'chart-conflict'; await cdp('Page.navigate', { url }, sessionId);
      await waitFor(`document.querySelector('[data-timeframe="W"] select')`);
      assert.match(await evaluate(`document.querySelector('[data-timeframe="W"] .legend').textContent`), /Both bullish and bearish CRTs are active/);
      await evaluate(`{const select=document.querySelector('[data-timeframe="W"] select');select.value='weekly-bear';select.dispatchEvent(new Event('change',{bubbles:true}));}`);
      await waitFor(`document.querySelector('[data-timeframe="W"] .crt-chart').dataset.selectedRange==='weekly-bear'`);
      let text = await evaluate(`document.querySelector('[data-timeframe="W"] .legend').textContent`);
      assert.match(text, /Bearish CRT/); assert.match(text, /95/); assert.match(text, /No eligible confirmed entry/);
      await evaluate(`document.querySelector('[aria-label="Expand W CRT chart"]').click()`);
      await waitFor(`document.querySelector('.crt-chart-dialog[open] .crt-chart')?.dataset.selectedRange==='weekly-bear'`);
      await evaluate(`{const select=document.querySelector('.crt-chart-dialog select');select.value='chart-W';select.dispatchEvent(new Event('change',{bubbles:true}));}`);
      await evaluate(`Array.from(document.querySelectorAll('.crt-chart-dialog button')).find(button=>button.textContent==='Close chart').click()`);
      await waitFor(`document.querySelector('[data-timeframe="W"] .crt-chart').dataset.selectedRange==='chart-W'`);
      assert.equal(await evaluate(`document.querySelector('[data-timeframe="W"] .legend').textContent.includes('LONG analytical candidate')`), false);
      mode = 'ready'; await cdp('Page.navigate', { url }, sessionId); await ready();
    });
    await t.test('CRT Pair shows thirteen pairs, paired charts, filters, expansion and source-specific failures', async () => {
      mode = 'pair-ready';
      await evaluate(`Date.now=()=>${pairClock};window.appClockTick?.()`);
      await evaluate(`document.querySelector('a[href="/crt-pair"]').click()`);
      await waitFor(`document.querySelectorAll('.pair-card').length===13 && document.querySelector('.pair-frame-summary').textContent.includes('Bullish CRT')`);
      await evaluate(`document.querySelector('.pair-card').scrollIntoView({block:'start'})`);
      await waitFor(`document.querySelectorAll('.pair-card .crt-chart').length>=2`);
      assert.equal(await evaluate(`document.querySelectorAll('.pair-card[data-pair-id="15M-3M"]').length`), 1);
      assert.equal(await evaluate(`document.querySelector('.crt-pair-page').textContent.includes('LONG analytical candidate')`), false);
      assert.equal(await evaluate(`document.querySelectorAll('[data-testid="crt-pair-matrix"] tbody tr[data-matrix-pair]').length`), 13);
      assert.equal(await evaluate(`document.querySelector('.pair-matrix tbody tr').dataset.matrixPair`), 'D-4H', 'same-direction confirmed pairs sort first');
      assert.equal(await evaluate(`document.querySelector('[data-matrix-pair="D-4H"]').dataset.tone`), 'bullish');
      assert.equal(await evaluate(`document.querySelector('[data-matrix-pair="MN-W"]').dataset.tone`), 'conflict');
      assert.equal(await evaluate(`document.querySelector('[data-matrix-pair="MN-W"]').classList.contains('both-confirmed')`), true, 'both confirmed may still conflict');
      assert.match(await evaluate(`document.querySelector('[data-matrix-pair="D-2H"] .confirmation-count').textContent`), /1 \/ 2/);
      assert.match(await evaluate(`document.querySelector('[data-matrix-pair="D-4H"]').textContent`), /130.00/);
      await evaluate(`document.querySelector('.matrix-heading input').click()`);
      assert.equal(await evaluate(`document.querySelector('.pair-matrix tbody tr').dataset.matrixPair`), 'MN-W');
      await evaluate(`document.querySelector('.matrix-heading input').click()`);
      await evaluate(`document.querySelector('[data-matrix-pair="D-4H"] button').click()`);
      await waitFor(`document.activeElement?.dataset.pairId==='D-4H' && document.querySelectorAll('.pair-card[data-pair-id="D-4H"] .crt-chart').length===2`);
      await evaluate(`{const s=document.querySelector('.pair-controls select');s.value='WAITING';s.dispatchEvent(new Event('change',{bubbles:true}));}`);
      const waitingCount = pairMarket().pairs.filter(pair => pair.state === 'WAITING').length;
      await waitFor(`document.querySelectorAll('.pair-card').length===${waitingCount}`);
      assert.equal(await evaluate(`document.querySelectorAll('.pair-matrix tbody tr[data-matrix-pair]').length`), waitingCount);
      await evaluate(`{const s=document.querySelector('.pair-controls select');s.value='all';s.dispatchEvent(new Event('change',{bubbles:true}));}`);
      await waitFor(`document.querySelector('.pair-card[data-pair-id="MN-W"] select')`);
      await evaluate(`{const s=document.querySelector('.pair-card[data-pair-id="MN-W"] select');s.value='pair-W-bear';s.dispatchEvent(new Event('change',{bubbles:true}));}`);
      await evaluate(`document.querySelector('.pair-card[data-pair-id="MN-W"] .pair-charts section:nth-child(2) button').click()`);
      await waitFor(`document.querySelector('.pair-dialog[open] .crt-chart')?.dataset.selectedRange==='pair-W-bear'`);
      await evaluate(`Array.from(document.querySelectorAll('.pair-dialog button')).find(button=>button.textContent==='Close chart').click()`);
      await evaluate(`document.querySelectorAll('.pair-instruments button')[2].click()`);
      await waitFor(`document.querySelectorAll('.pair-instruments button')[2].getAttribute('aria-pressed')==='true'`);
      await evaluate(`document.querySelector('.pair-controls input').click()`);
      assert.equal(await evaluate(`document.querySelectorAll('.pair-charts').length`), 0);
      assert.equal(await evaluate(`document.querySelectorAll('.pair-matrix tbody tr[data-matrix-pair]').length`), 13, 'status-only keeps the matrix available');
      await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sessionId);
      assert.equal(await evaluate(`document.documentElement.scrollWidth>innerWidth`), false);
      await evaluate(`document.querySelector('.matrix-scroll').focus()`);
      await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 }, sessionId);
      await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 }, sessionId);
      await waitFor(`document.querySelector('.matrix-scroll').scrollLeft>0`);
      await evaluate(`document.querySelector('.matrix-scroll').scrollLeft=200`);
      assert.equal(await evaluate(`Math.abs(document.querySelector('.pair-matrix tbody th').getBoundingClientRect().left-document.querySelector('.matrix-scroll').getBoundingClientRect().left)<2`), true, 'pair column remains visible when swiping the matrix');
      await evaluate(`document.querySelector('.pair-controls input').click()`);
      mode = 'pair-bearish'; await evaluate(`window.refreshCRT()`);
      await waitFor(`document.querySelector('[data-matrix-pair="D-4H"]').dataset.tone==='bearish'`);
      assert.match(await evaluate(`document.querySelector('[data-matrix-pair="D-4H"] .status-label').textContent`), /BEARISH ALIGNED/);
      mode = 'pair-small-missing'; await evaluate(`window.refreshCRT()`);
      await waitFor(`document.querySelector('.pair-card[data-pair-id="3M-1M"]').textContent.includes('Data unavailable')`);
      assert.equal(await evaluate(`document.querySelector('.pair-card[data-pair-id="D-4H"]').textContent.includes('Bullish CRT alignment')`), true);
      assert.equal(await evaluate(`document.querySelector('[data-matrix-pair="15M-3M"] .confirmation-count').textContent`), 'Not verified');
      mode = 'pair-error'; await evaluate(`window.refreshCRT()`);
      await waitFor(`document.querySelector('[role="alert"]')`);
      assert.equal(await evaluate(`document.querySelectorAll('.pair-card.aligned').length`), 0);
      assert.equal(await evaluate(`document.querySelectorAll('.pair-matrix tr.both-confirmed').length`), 0, 'cached evidence cannot keep current confirmation highlights');
      mode = 'pair-401'; await evaluate(`window.refreshCRT()`);
      await waitFor(`document.querySelector('[data-testid="pair-data-status"]').textContent==='Not authorized'`);
      const count = pairRequests; await evaluate(`window.refreshCRT()`); assert.equal(pairRequests, count);
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
      mode = 'ready'; await cdp('Page.navigate', { url }, sessionId); await ready();
    });
    await t.test('CRT Pair matrix and cards stream tick updates, latch objectives, and wait for verified closes after gaps', async () => {
      const liveUrl = url.replace('/crt', '/crt-pair?live-test=1');
      mode = 'pair-live'; liveClock = liveStart; liveClosedThrough = liveStart;
      await cdp('Page.navigate', { url: liveUrl }, sessionId);
      await waitFor(`document.querySelector('[data-testid="pair-data-status"]')?.textContent.includes('FYERS LIVE quotes')`);
      assert.equal(await evaluate(`document.querySelector('[data-matrix-pair="3M-1M"]').dataset.tone`), 'bullish');
      pairQuote(131);
      await waitFor(`document.querySelector('.pair-live-price').textContent==='131'`);
      await waitFor(`document.querySelectorAll('.pair-matrix tr.both-confirmed').length===0`);
      pairQuote(105);
      await waitFor(`document.querySelector('.pair-live-price').textContent==='105'`);
      await evaluate(`window.refreshCRT()`);
      assert.equal(await evaluate(`document.querySelectorAll('.pair-matrix tr.both-confirmed').length`), 0, 'history refresh and pullback cannot resurrect touched objectives');

      await cdp('Page.navigate', { url: liveUrl }, sessionId);
      await waitFor(`document.querySelector('[data-matrix-pair="D-4H"]')?.dataset.tone==='bullish'`);
      pairQuote(89);
      await waitFor(`document.querySelector('[data-matrix-pair="D-4H"]').dataset.tone==='risk'`);
      assert.match(await evaluate(`document.querySelector('[data-matrix-pair="D-4H"] .status-label').textContent`), /CLOSE PENDING/);
      pairQuote(105);
      await waitFor(`document.querySelector('[data-matrix-pair="3M-1M"]').textContent.includes('Live bullish candidate')`);
      assert.match(await evaluate(`document.querySelector('[data-matrix-pair="3M-1M"]').textContent`), /1 active confirmed CRT/);
      liveClock = liveStart + 60000;
      await evaluate(`window.pairTestNow=${liveStart + 60000};window.appClockTick?.()`);
      await waitFor(`document.querySelector('[data-matrix-pair="3M-1M"]').dataset.tone==='muted'`);
      liveClosedThrough = liveClock; mode = 'pair-live-closed'; pairQuote(105);
      await evaluate(`window.refreshCRT()`);
      await waitFor(`document.querySelector('[data-matrix-pair="3M-1M"]').textContent.includes('2 active confirmed CRTs')`);
      mode = 'pair-live-invalidated'; await evaluate(`window.refreshCRT()`);
      await waitFor(`document.querySelector('.pair-card[data-pair-id="3M-1M"]').textContent.includes('waiting for 1M')`);

      mode = 'pair-live'; liveClock = liveStart; liveClosedThrough = liveStart;
      await cdp('Page.navigate', { url: liveUrl }, sessionId);
      await waitFor(`document.querySelector('[data-matrix-pair="3M-1M"]')?.dataset.tone==='bullish'`);
      liveClock = liveStart + 65000;
      await evaluate(`window.pairTestNow=${liveStart + 65000};window.appClockTick?.()`);
      sendPair('status', { state: 'reconnecting' }); sendPair('status', { state: 'live' }); pairQuote(105);
      await waitFor(`document.querySelector('[data-testid="pair-data-status"]').textContent.includes('reconciling')`);
      assert.equal(await evaluate(`document.querySelectorAll('.pair-matrix tr.both-confirmed').length`), 0);
      liveClock = liveStart + 120000; liveClosedThrough = liveClock;
      await evaluate(`window.pairTestNow=${liveStart + 120000};window.appClockTick?.()`); pairQuote(105);
      await evaluate(`window.refreshCRT()`);
      await waitFor(`document.querySelector('[data-matrix-pair="3M-1M"]').dataset.tone==='bullish'`);
      mode = 'ready'; await cdp('Page.navigate', { url }, sessionId); await ready();
    });
    await t.test('CRT Match compares all twelve frames, opens the correct index chart, filters, and handles mobile and failed refreshes', async () => {
      mode = 'pair-match';
      await evaluate(`Date.now=()=>${pairClock};window.appClockTick?.();document.querySelector('a[href="/crt-match"]').click()`);
      await waitFor(`document.querySelectorAll('[data-match-timeframe]').length===12 && document.querySelector('[data-match-timeframe="15M"] [data-match-state="MATCH"]')`);
      assert.equal(await evaluate(`document.title`), 'CRT Match | Pinaka Trades');
      assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.rail-nav [aria-current="page"]'),e=>e.getAttribute('href'))`), ['/crt-match']);
      assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('[data-match-timeframe="15M"] [data-match-state]'),e=>e.dataset.matchState)`), ['MATCH', 'MISMATCH', 'MISMATCH', 'MISMATCH']);
      assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('[data-match-timeframe="30M"] [data-match-state]'),e=>e.dataset.matchState)`), ['WAITING', 'MATCH', 'WAITING', 'WAITING']);
      await evaluate(`document.querySelector('[aria-label="Open Bank Nifty 30 min CRT chart"]').click()`);
      await waitFor(`document.querySelector('.pair-dialog[open] .crt-chart')?.dataset.chartKey==='NSE:NIFTYBANK-INDEX:30M'`);
      assert.match(await evaluate(`document.querySelector('#pair-expanded-title').textContent`), /Bank Nifty \/ 30M/);
      assert.match(await evaluate(`document.querySelector('.pair-dialog .legend').textContent`), /No active confirmed CRT/);
      await evaluate(`document.querySelector('.pair-dialog .secondary').click()`);
      await evaluate(`{const s=document.querySelector('[aria-label="CRT Match filter"]');s.value='MISMATCH';s.dispatchEvent(new Event('change',{bubbles:true}));}`);
      await waitFor(`document.querySelectorAll('[data-match-timeframe]').length===1`);
      assert.equal(await evaluate(`document.querySelector('[data-match-timeframe]').dataset.matchTimeframe`), '15M');
      await evaluate(`{const s=document.querySelector('[aria-label="CRT Match filter"]');s.value='all';s.dispatchEvent(new Event('change',{bubbles:true}));}`);
      await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sessionId);
      assert.equal(await evaluate(`document.documentElement.scrollWidth>innerWidth`), false);
      await evaluate(`document.querySelector('.match-scroll').focus()`);
      await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 }, sessionId);
      await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 }, sessionId);
      await waitFor(`document.querySelector('.match-scroll').scrollLeft>0`);
      mode = 'pair-match-missing'; await evaluate(`window.refreshCRT()`);
      await waitFor(`document.querySelectorAll('[data-match-timeframe="3M"] [data-match-state="UNAVAILABLE"]').length===3`);
      assert.equal(await evaluate(`document.querySelector('[data-match-timeframe="3M"] [data-match-state]').dataset.matchState`), 'MATCH');
      mode = 'pair-error'; await evaluate(`window.refreshCRT()`);
      await waitFor(`document.querySelector('[role="alert"]') && document.querySelectorAll('[data-match-state="MATCH"]').length===0`);
      assert.equal(await evaluate(`document.querySelectorAll('[data-match-state="UNAVAILABLE"]').length`), 48);
      mode = 'pair-401'; await evaluate(`window.refreshCRT()`);
      await waitFor(`document.querySelector('[data-testid="pair-data-status"]').textContent==='Not authorized'`);
      assert.equal(await evaluate(`document.querySelectorAll('.match-cell:not(:disabled)').length`), 0);
      const count = pairRequests; await evaluate(`window.refreshCRT()`); assert.equal(pairRequests, count);
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
      mode = 'ready'; await cdp('Page.navigate', { url }, sessionId); await ready();
    });
    await t.test('CRT Match shares live projection but objective completion only changes comparisons involving the touched index', async () => {
      mode = 'pair-live-match'; liveClock = liveStart; liveClosedThrough = liveStart;
      await cdp('Page.navigate', { url: url.replace('/crt', '/crt-match?live-test=1') }, sessionId);
      await waitFor(`document.querySelectorAll('[data-match-timeframe="15M"] [data-match-state="MATCH"]').length===4`);
      sendPair('quote', { symbol: 'NSE:NIFTY50-INDEX', price: 131, timestamp: liveClock });
      await waitFor(`document.querySelector('.match-quotes b').textContent==='131'`);
      assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('[data-match-timeframe="15M"] [data-match-state]'),e=>e.dataset.matchState)`), ['WAITING', 'WAITING', 'MATCH', 'WAITING']);
      sendPair('quote', { symbol: 'NSE:NIFTY50-INDEX', price: 105, timestamp: liveClock });
      await waitFor(`document.querySelector('.match-quotes b').textContent==='105'`);
      assert.equal(await evaluate(`document.querySelector('[data-match-timeframe="15M"] [data-match-state]').dataset.matchState`), 'WAITING');
      sendPair('status', { state: 'reconnecting' });
      await waitFor(`document.querySelectorAll('[data-match-state="MATCH"]').length===0`);
      mode = 'ready'; await cdp('Page.navigate', { url }, sessionId); await ready();
    });
    await evaluate(`Array.from(document.querySelectorAll('summary')).find(e => e.textContent.includes('Historical / retired / exited')).parentElement.open = true`);
    await evaluate(`new Promise(resolve => setTimeout(resolve,50))`);
    assert.equal(await evaluate(`document.querySelectorAll('[data-setup-id^="retired-"]').length`), 20);
    assert.equal(await evaluate(`document.querySelector('[data-testid="current-a-plus"]').textContent`), 'Current A+ not qualified');
    await evaluate(`document.querySelectorAll('.crt-instrument')[1].click()`);
    assert.equal(await evaluate(`document.querySelectorAll('.crt-instrument')[1].getAttribute('aria-pressed')`), 'true');
    await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sessionId);
    assert.equal(await evaluate(`document.documentElement.scrollWidth <= window.innerWidth`), true, 'mobile page must not overflow horizontally');
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('a[href="/crt"]')).display !== 'none'`), true);
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('[role="switch"]')).display`), 'flex');
    await evaluate(`document.querySelector('[role="switch"]').focus()`);
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 }, sessionId);
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 }, sessionId);
    await waitFor(`document.documentElement.dataset.theme === 'light'`);
    assert.equal(await evaluate(`document.documentElement.scrollWidth > innerWidth`), false);
    authorized = false;
    const before = requests;
    await cdp('Page.navigate', { url }, sessionId);
    await evaluate(`new Promise((resolve, reject) => { const end = Date.now()+5000; const poll = () => document.body.textContent.includes('Authorize FYERS in Broker connection to load CRT analysis.') ? resolve(true) : Date.now()>end ? reject(new Error('No authorization notice')) : setTimeout(poll,25); poll(); })`);
    assert.equal(requests, before, 'unauthorized page must not request CRT');
    assert.equal(await evaluate(`document.querySelector('[data-setup-id="current"]') === null`), true);
    authorized = true;
    await t.test('HTTP 200 stale history is not available or an eligible current candidate', async () => {
      mode = 'stale';
      await cdp('Page.navigate', { url }, sessionId);
      await ready();
      assert.match(await evaluate(`document.querySelector('.crt-status [role="status"]').textContent`), /stale/i);
      assert.equal(await evaluate(`document.body.textContent.includes('Eligible analytical candidate')`), false);
      assert.match(await evaluate(`document.querySelector('[data-testid="current-a-plus"]').textContent`), /not current/i);
    });
    await t.test('empty candle history is explicit, not analysis available or zero active proof', async () => {
      mode = 'empty';
      await cdp('Page.navigate', { url }, sessionId);
      await waitFor(`document.querySelector('.crt-instrument .crt-price')?.textContent === 'Unavailable' && document.querySelector('.crt-status [role="status"]')?.textContent === 'No candle data'`);
      assert.match(await evaluate(`document.querySelector('.crt-status [role="status"]').textContent`), /no candle data/i);
      assert.match(await evaluate(`Array.from(document.querySelectorAll('.crt-frame')).find(e => e.querySelector('h3').textContent === '1H').textContent`), /no confirmed candles/i);
    });
    await t.test('failed manual retry retains the last successful snapshot as cached evidence', async () => {
      mode = 'ready';
      await cdp('Page.navigate', { url }, sessionId);
      await ready();
      mode = 'error';
      await evaluate(`document.querySelector('.crt-status button').click()`);
      await waitFor(`document.querySelector('[role="alert"]')?.textContent.includes('History refresh failed.')`);
      assert.equal(await evaluate(`document.querySelectorAll('[data-setup-id="current"]').length`), 1);
      assert.equal(await evaluate(`document.body.textContent.includes('Eligible analytical candidate')`), false);
      assert.match(await evaluate(`document.querySelector('.crt-status [role="status"]').textContent`), /stale/i);
    });
    await t.test('HTTP 401 clears cached setups, stops polling, and invalidates parent authorization', async () => {
      mode = 'ready';
      await cdp('Page.navigate', { url }, sessionId);
      await ready();
      mode = 'revoked';
      await evaluate(`window.refreshCRT()`);
      await waitFor(`document.querySelector('.crt-status [role="status"]')?.textContent === 'Not authorized'`);
      assert.equal(await evaluate(`document.querySelector('[data-setup-id="current"]') === null`), true);
      const beforeRevokedRetry = requests;
      await evaluate(`window.refreshCRT()`);
      assert.equal(requests, beforeRevokedRetry, 'revoked sessions stop polling');
      await evaluate(`document.querySelector('a[href="/"]').click()`);
      assert.equal(await evaluate(`document.body.textContent.includes('Reauthorization needed')`), true);
    });
  } finally {
    chrome.kill();
    await new Promise(resolve => chrome.once('exit', resolve));
    await new Promise(resolve => server.close(resolve));
    await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
