import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { openVault } from './vault.mjs';
import { authorizationUrl, exchange, expiresAt, logout, verify } from './fyers.mjs';
import { createMarketWatch } from './market-watch.mjs';
import { createCrtService } from './crt-service.mjs';
import { crtDashboardResponse } from './crt-response.mjs';
import { createLiquidityService } from './liquidity-service.mjs';
import { createLiquidityJournal } from './liquidity-journal.mjs';
import { createTandemService } from './tandem-service.mjs';
import { createTandemContractStore } from './tandem-contracts.mjs';
import { summarizeTandemOptions } from '../shared/tandemOptions.ts';
import { openTandemFeed } from './fyers-market.mjs';
import { createCrtPairService } from './crt-pair-service.mjs';

const port = Number(process.env.PORT || 4173);
const { PINAKA_TLS_CERT: cert, PINAKA_TLS_KEY: tlsKey } = process.env;
if (Boolean(cert) !== Boolean(tlsKey)) throw new Error('Configure both PINAKA_TLS_CERT and PINAKA_TLS_KEY');
const scheme = cert ? 'https' : 'http';
const hostedRedirectUri = 'https://trade.fyers.in/api-login/redirect-uri/index.html';
const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
const dataDirectory = process.env.PINAKA_DATA_DIR || join(homedir(), '.pinaka-trades');
const vault = openVault(dataDirectory);
let record = vault.load();
const crt = createCrtService();
const tandem = createTandemService();
const liquidity = createLiquidityService(crt, { minuteHistory: tandem });
const crtPair = createCrtPairService(crt, tandem);
const contracts = createTandemContractStore();
const journal = createLiquidityJournal(dataDirectory);
const marketWatch = createMarketWatch(openTandemFeed, (session) => {
  if (record !== session) return;
  const { token, deadline, connectedAt, ...credentials } = record;
  try { save({ ...credentials, requiresAuth: true }); }
  catch { /* the browser has already been notified that the stream ended */ }
});
let pending;
let revision = 0;
let authorizationAttempt = 0;
let disconnecting = false;
const assets = new URL('../dist/', import.meta.url);

function save(next) {
  vault.save(next);
  if (record.token !== next.token || record.deadline !== next.deadline) marketWatch.disconnect();
  if (record.token !== next.token || record.appId !== next.appId || record.deadline !== next.deadline) crt.clear();
  if (record.token !== next.token || record.appId !== next.appId || record.deadline !== next.deadline) tandem.clear();
  if (record.token !== next.token || record.appId !== next.appId || record.deadline !== next.deadline) crtPair.clear();
  record = next;
  revision++;
}

function json(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

function status(origin, req) {
  const { appId, redirectUri, secret, token, deadline, requiresAuth, connectedAt } = record;
  const state = !appId ? 'unconfigured' : token && deadline > Date.now() ? 'connected'
    : token || requiresAuth ? 'reauthorize' : 'disconnected';
  return { state, appId: appId || '', redirectUri: redirectUri || hostedRedirectUri,
    defaultRedirectUri: hostedRedirectUri, hasSecret: Boolean(secret),
    awaitingHosted: redirectUri === hostedRedirectUri && Boolean(matchingAttempt(req, origin)),
    expiresAt: state === 'connected' ? deadline : null,
    connectedAt: state === 'connected' ? connectedAt ?? null : null };
}

async function readJson(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') return null;
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 8192) return null;
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks));
    return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

function callbackUrl(value, origin) {
  try {
    const url = new URL(value);
    if (url.origin === origin && !url.username && !url.password && !url.hash && !url.search &&
        /^\/auth\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\/?$/.test(url.pathname) && url.href === value) return url;
  } catch { /* handled by invalid URL response */ }
}

function clearCookie(res) {
  res.setHeader('set-cookie', `pinaka_oauth=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${cert ? '; Secure' : ''}`);
}

function matchingAttempt(req, origin) {
  const browserState = req?.headers.cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith('pinaka_oauth='))?.slice(13);
  if (pending && pending.origin === origin && pending.until > Date.now() &&
      pending.revision === revision && pending.state === browserState) return pending;
}

async function finishAuthorization(req, res, origin, params) {
  const attempt = matchingAttempt(req, origin);
  if (!attempt || attempt.state !== params.get('state')) return 'invalid';
  pending = undefined;
  clearCookie(res);
  const code = params.get('auth_code');
  if (!code || code.length > 8192 || params.get('s') === 'error') return 'failed';
  try {
    const token = await exchange(record, code);
    if (attempt.revision === revision && attempt.id === authorizationAttempt) {
      const connectedAt = Date.now();
      save({ ...record, token, connectedAt, deadline: expiresAt(connectedAt), requiresAuth: false });
      return 'connected';
    }
  } catch { /* avoid leaking broker payloads and credentials */ }
  return 'failed';
}

async function handle(req, res) {
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('content-security-policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  if (!hosts.has(req.headers.host)) return json(res, 403, { error: 'Use the local app URL.' });
  if (!req.url?.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) return json(res, 400, { error: 'Invalid request.' });
  const origin = `${scheme}://${req.headers.host}`;
  const url = new URL(req.url, origin);
  const { pathname } = url;
  const method = req.method;
  if (method !== 'GET' && req.headers.origin !== origin) return json(res, 403, { error: 'Request must come from the app.' });
  if (pathname.startsWith('/api/liquidity') && (req.headers['sec-fetch-site'] === 'cross-site' ||
      (req.headers.origin && req.headers.origin !== origin))) return json(res, 403, { error: 'Use Liquidity from the app.' });
  if (pathname === '/api/liquidity/journal') {
    try {
      if (method === 'GET') return json(res, 200, { entries: (await journal.list()).reverse(), maxEntries: 500 });
      if (method === 'POST') {
        const input = await readJson(req);
        const entry = await journal.append(input);
        return json(res, 201, { entry });
      }
    } catch (error) {
      return json(res, error.status === 400 ? 400 : 500, { error: error.status === 400
        ? 'Enter a valid analytical plan with a correctly placed stop and liquidity targets.'
        : 'The local Liquidity journal could not be read or updated. Existing records were not intentionally replaced.' });
    }
    return json(res, 405, { error: 'Use GET or POST for the journal.' });
  }
  if (method === 'GET' && pathname === '/api/liquidity') {
    if (status(origin).state !== 'connected') return json(res, 401, { error: 'Authorize FYERS before loading Liquidity analysis.' });
    const numeric = new Set(['pivotLeft', 'pivotRight', 'atrPeriod', 'displacementAtr', 'displacementPercent',
      'displacementMaxBars', 'equalityTolerancePercent', 'acceptancePercent', 'reclaimPercent', 'stopBufferAtr',
      'stopBufferPercent', 'maxFreshnessMinutes', 'maxEntryAgeMinutes']);
    const strings = new Set(['entryStart', 'entryEnd']);
    const options = {};
    for (const [key, value] of url.searchParams) {
      if ((!numeric.has(key) && !strings.has(key)) || url.searchParams.getAll(key).length !== 1 || !value.trim()) {
        return json(res, 400, { error: 'Unsupported or repeated Liquidity setting.' });
      }
      options[key] = numeric.has(key) ? Number(value) : value;
      if (numeric.has(key) && !Number.isFinite(options[key])) return json(res, 400, { error: 'Liquidity numeric settings must be finite.' });
    }
    const session = record;
    try {
      const result = await liquidity.get(session, options);
      if (record !== session || session.deadline <= Date.now()) return json(res, 409, { error: 'Connection changed. Reload Liquidity.' });
      return json(res, 200, result);
    } catch (error) {
      if (error instanceof TypeError || error instanceof RangeError || error.status === 400) {
        return json(res, 400, { error: 'Invalid Liquidity settings. Check the execution window and thresholds.' });
      }
      if (error.code === 'auth' && record === session) {
        const { token, deadline, connectedAt, ...credentials } = record;
        save({ ...credentials, requiresAuth: true });
      }
      return json(res, error.status === 401 ? 401 : error.status === 409 ? 409 : 502,
        { error: error.code === 'auth' ? 'FYERS authorization expired. Reauthorize to resume Liquidity.' : 'Liquidity history is unavailable. Retry shortly.' });
    }
  }
  if (method === 'GET' && pathname === '/api/connection') return json(res, 200, status(origin, req));
  if (pathname.startsWith('/api/crt-pair') && (req.headers['sec-fetch-site'] === 'cross-site' || (req.headers.origin && req.headers.origin !== origin))) return json(res, 403, { error: 'Use CRT Pair from this app.' });
  if (method === 'GET' && pathname === '/api/crt-pair/stream') return marketWatch.subscribe(res, record);
  if (method === 'GET' && pathname === '/api/crt-pair') {
    if (req.headers['sec-fetch-site'] === 'cross-site' || (req.headers.origin && req.headers.origin !== origin)) return json(res, 403, { error: 'Use CRT Pair from this app.' });
    if (status(origin).state !== 'connected') return json(res, 401, { error: 'Authorize FYERS before loading CRT Pair.' });
    const session = record;
    try {
      if ([...url.searchParams.keys()].some(key => key !== 'reconcile') || url.searchParams.getAll('reconcile').length > 1 ||
          (url.searchParams.has('reconcile') && url.searchParams.get('reconcile') !== '1')) return json(res, 400, { error: 'Unsupported CRT Pair refresh setting.' });
      const result = await crtPair.get(session, { reconcile: url.searchParams.get('reconcile') === '1' });
      if (record !== session || session.deadline <= Date.now()) return json(res, 409, { error: 'Connection changed. Reload CRT Pair.' });
      return json(res, 200, result);
    } catch (error) {
      if (error.code === 'auth' && record === session) {
        const { token, deadline, connectedAt, ...credentials } = record;
        save({ ...credentials, requiresAuth: true });
      }
      return json(res, error.status === 401 ? 401 : error.status === 409 ? 409 : 502, { error: 'CRT Pair history is unavailable. Check FYERS authorization and retry.' });
    }
  }
  if (pathname.startsWith('/api/tandem') && (req.headers['sec-fetch-site'] === 'cross-site' ||
      (req.headers.origin && req.headers.origin !== origin))) return json(res, 403, { error: 'Use Tandem Theory from this app.' });
  if (method === 'GET' && pathname === '/api/tandem/stream') return marketWatch.subscribe(res, record);
  if (method === 'GET' && pathname === '/api/tandem') {
    if (status(origin).state !== 'connected') return json(res, 401, { error: 'Authorize FYERS before loading Tandem Theory.' });
    let settings;
    try {
      if ([...url.searchParams.keys()].some(key => key !== 'settings') || url.searchParams.getAll('settings').length > 1) throw new Error();
      const raw = url.searchParams.get('settings');
      if (raw && raw.length > 4096) throw new Error();
      settings = raw ? JSON.parse(raw) : {};
    } catch { return json(res, 400, { error: 'Invalid Tandem settings.' }); }
    const session = record;
    try {
      const result = await tandem.get(session, settings);
      const metadata = settings.includeOptionsChain === false ? { status: 'disabled', source: '', fetchedAt: Date.now(), contracts: [] } : await contracts.get();
      if (record !== session || session.deadline <= Date.now()) return json(res, 409, { error: 'Authorization changed. Reload Tandem Theory.' });
      const optionSummary = summarizeTandemOptions({ envelope: result.optionsEnvelope, metadata,
        spot: result.markets['BSE:SENSEX-INDEX'].lastPrice, asOf: Date.now(),
        direction: result.decision.action === 'BUY' ? 'bullish' : result.decision.action === 'SELL' ? 'bearish' : null });
      return json(res, 200, { ...result, optionSummary });
    } catch (error) {
      if (error instanceof TypeError || error instanceof RangeError) return json(res, 400, { error: 'Check Tandem confirmation, entry-window and threshold settings.' });
      if (error.code === 'auth' && record === session) {
        const { token, deadline, connectedAt, ...credentials } = record;
        save({ ...credentials, requiresAuth: true });
      }
      return json(res, error.status === 401 ? 401 : error.status === 409 ? 409 : error.status === 429 ? 429 : 502,
        { error: error.code === 'auth' ? 'FYERS authorization expired. Reauthorize to resume Tandem Theory.' : 'Tandem data is temporarily unavailable. Retry shortly.' });
    }
  }
  if (method === 'GET' && pathname === '/api/crt') {
    if (req.headers['sec-fetch-site'] === 'cross-site' ||
        (req.headers.origin && req.headers.origin !== origin)) return json(res, 403, { error: 'Use CRT from the app.' });
    if (status(origin).state !== 'connected') return json(res, 401, { error: 'Authorize FYERS before loading CRT analysis.' });
    const session = record;
    try {
      const result = await crt.get(session);
      if (record !== session || session.deadline <= Date.now()) return json(res, 409, { error: 'Connection changed. Reload CRT.' });
      return json(res, 200, crtDashboardResponse(result));
    } catch (error) {
      if (error.code === 'auth' && record === session) {
        const { token, deadline, connectedAt, ...credentials } = record;
        save({ ...credentials, requiresAuth: true });
      }
      return json(res, error.status === 401 ? 401 : error.status === 409 ? 409 : 502,
        { error: error.code === 'auth' ? 'FYERS authorization expired. Reauthorize to resume CRT.' : 'CRT history is unavailable. Retry shortly.' });
    }
  }
  if (method === 'GET' && pathname === '/api/market-watch/stream') {
    if (req.headers['sec-fetch-site'] === 'cross-site' ||
        (req.headers.origin && req.headers.origin !== origin)) return json(res, 403, { error: 'Use Market Watch from the app.' });
    return marketWatch.subscribe(res, record);
  }

  if (method === 'PUT' && pathname === '/api/connection') {
    const input = await readJson(req);
    if (!input || typeof input.appId !== 'string' || typeof input.redirectUri !== 'string' ||
        (input.secret !== undefined && typeof input.secret !== 'string')) return json(res, 400, { error: 'Enter valid settings.' });
    const appId = input.appId.trim();
    const redirectUri = input.redirectUri.trim();
    const replacement = input.secret?.trim();
    const secret = replacement || (appId === record.appId ? record.secret : '');
    if (!/^[a-zA-Z0-9_-]{3,100}$/.test(appId) || !secret || secret.length > 256 || /[\x00-\x1f\x7f]/.test(secret)) {
      return json(res, 400, { error: 'Enter the App ID and App Secret. A new App ID requires its matching secret.' });
    }
    if (redirectUri !== hostedRedirectUri && !callbackUrl(redirectUri, origin)) {
      return json(res, 400, { error: 'Use the FYERS-hosted redirect or a local /auth/ URL for this app.' });
    }
    if (appId !== record.appId || redirectUri !== record.redirectUri || secret !== record.secret) {
      save({ appId, redirectUri, secret });
      pending = undefined;
    }
    return json(res, 200, status(origin));
  }

  if (method === 'POST' && pathname === '/api/connection/authorize') {
    if (disconnecting) return json(res, 409, { error: 'Wait for disconnect to finish.' });
    const hosted = record.redirectUri === hostedRedirectUri;
    if (!record.appId || (!hosted && !callbackUrl(record.redirectUri, origin))) {
      return json(res, 409, { error: 'Save credentials and a callback for this app URL first.' });
    }
    const state = randomBytes(32).toString('base64url');
    pending = { state, origin, until: Date.now() + 600000, revision, id: ++authorizationAttempt };
    res.setHeader('set-cookie', `pinaka_oauth=${state}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${cert ? '; Secure' : ''}`);
    return json(res, 200, { url: authorizationUrl(record, state), hosted });
  }

  if (method === 'POST' && pathname === '/api/connection/complete') {
    const input = await readJson(req);
    let resultUrl;
    try { resultUrl = new URL(input?.resultUrl); } catch { /* handled below */ }
    if (record.redirectUri !== hostedRedirectUri || !resultUrl || resultUrl.username || resultUrl.password ||
        `${resultUrl.origin}${resultUrl.pathname}` !== hostedRedirectUri) {
      return json(res, 400, { error: 'Paste the full result URL from the FYERS browser address bar, not just the code.' });
    }
    const result = await finishAuthorization(req, res, origin, resultUrl.searchParams);
    if (result !== 'connected') return json(res, 400, { error: result === 'invalid'
      ? 'The result does not match this login attempt, or the attempt expired. Check the URL or restart sign-in.'
      : 'FYERS authorization did not complete. Start a new sign-in and try again.' });
    return json(res, 200, status(origin));
  }

  if (method === 'GET' && pathname.startsWith('/auth/')) {
    const callback = callbackUrl(record.redirectUri, origin);
    if (!callback || callback.pathname !== pathname) return json(res, 404, { error: 'Callback URL not configured.' });
    const result = await finishAuthorization(req, res, origin, url.searchParams);
    res.writeHead(303, { location: `/?auth=${result}` });
    return res.end();
  }

  if (method === 'POST' && pathname === '/api/connection/disconnect') {
    if (disconnecting) return json(res, 409, { error: 'Disconnect is already in progress.' });
    const { token, deadline, requiresAuth, connectedAt, ...credentials } = record;
    save(credentials);
    pending = undefined;
    clearCookie(res);
    let warning;
    if (token && deadline > Date.now()) {
      disconnecting = true;
      try {
        if (!(await logout(credentials.appId, token))) throw new Error('Revocation not confirmed');
      } catch {
        warning = 'Disconnected locally. FYERS did not confirm token revocation.';
      } finally {
        disconnecting = false;
      }
    }
    return json(res, 200, { ...status(origin), warning });
  }

  if (method === 'POST' && pathname === '/api/connection/verify') {
    if (status(origin).state !== 'connected') return json(res, 409, { error: 'Authorize with FYERS first.' });
    const checkRevision = revision;
    let valid;
    try {
      valid = await verify(record.appId, record.token);
    } catch {
      return json(res, 502, { error: 'FYERS verification is unavailable. Saved settings were not changed.' });
    }
    if (revision !== checkRevision) return json(res, 409, { error: 'Connection changed while verifying.' });
    if (!valid) {
      const { token, deadline, connectedAt, ...credentials } = record;
      save({ ...credentials, requiresAuth: true });
      pending = undefined;
    }
    return json(res, 200, status(origin));
  }

  if (method === 'GET' && (pathname === '/' || pathname === '/market-watch' || pathname === '/crt' || pathname === '/liquidity' || pathname === '/tandem' || pathname === '/crt-pair' || pathname === '/crt-match')) {
    const index = readFileSync(new URL('index.html', assets));
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(index);
  }
  if (method === 'GET' && /^\/assets\/[\w-]+\.(js|css)$/.test(pathname)) {
    let data;
    try { data = readFileSync(new URL(`.${pathname}`, assets)); } catch { return json(res, 404, { error: 'Not found.' }); }
    res.writeHead(200, { 'content-type': pathname.endsWith('.js') ? 'text/javascript' : 'text/css', 'cache-control': 'public, max-age=31536000, immutable' });
    return res.end(data);
  }
  return json(res, 404, { error: 'Not found.' });
}

const listener = (req, res) => {
  handle(req, res).catch(() => {
    if (!res.headersSent) json(res, 500, { error: 'The local service could not complete the request.' });
    else res.end();
  });
};
const server = cert ? createHttpsServer({ cert: readFileSync(cert), key: readFileSync(tlsKey) }, listener) : createServer(listener);
server.listen(port, '127.0.0.1', () => console.log(`Pinaka Trades: ${scheme}://127.0.0.1:${port}`));
