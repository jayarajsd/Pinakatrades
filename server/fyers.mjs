import { createHash } from 'node:crypto';

const base = 'https://api-t1.fyers.in/api/v3';

export function expiresAt(now = Date.now()) {
  // 06:30 IST is 01:00 UTC, including on the day the token is issued.
  const boundary = new Date(now);
  boundary.setUTCHours(1, 0, 0, 0);
  if (+boundary <= now) boundary.setUTCDate(boundary.getUTCDate() + 1);
  return +boundary;
}

export function authorizationUrl({ appId, redirectUri }, state) {
  const url = new URL(`${base}/generate-authcode`);
  url.search = new URLSearchParams({ client_id: appId, redirect_uri: redirectUri, response_type: 'code', state });
  return url.href;
}

export async function exchange({ appId, secret }, code) {
  const appIdHash = createHash('sha256').update(`${appId}:${secret}`, 'utf8').digest('hex');
  const response = await fetch(`${base}/validate-authcode`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ grant_type: 'authorization_code', appIdHash, code }),
  });
  const body = await response.json();
  if (!response.ok || body?.s !== 'ok' || typeof body.access_token !== 'string' || !body.access_token) {
    throw new Error('FYERS rejected authorization');
  }
  return body.access_token;
}

export async function verify(appId, token) {
  const response = await fetch(`${base}/profile`, {
    redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { Authorization: `${appId}:${token}` },
  });
  if (response.status === 401) return false;
  const body = await response.json();
  if ([-8, -15, -16, -17].includes(body?.code)) return false;
  if (!response.ok || body?.s !== 'ok') throw new Error('Could not verify with FYERS');
  return true;
}

export async function logout(appId, token) {
  const response = await fetch(`${base}/logout`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
    headers: { Authorization: `${appId}:${token}` },
  });
  const body = await response.json();
  return response.ok && body?.s === 'ok';
}
