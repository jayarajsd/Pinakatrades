<script lang="ts">
  import { onMount } from 'svelte';
  import MarketWatch from './MarketWatch.svelte';
  import CRT from './CRT.svelte';
  import Liquidity from './Liquidity.svelte';

  type Connection = {
    state: 'unconfigured' | 'disconnected' | 'connected' | 'reauthorize';
    appId: string;
    redirectUri: string;
    defaultRedirectUri: string;
    hasSecret: boolean;
    awaitingHosted: boolean;
    expiresAt: number | null;
    connectedAt: number | null;
    warning?: string;
  };

  let connection = $state<Connection>();
  let appId = $state('');
  let secret = $state('');
  let redirectUri = $state('');
  let editing = $state(false);
  let busy = $state('loading');
  let message = $state('');
  let error = $state('');
  let now = $state(Date.now());
  let hostedSignInUrl = $state('');
  let hostedPending = $state(false);
  let hostedResult = $state('');
  const marketPath = '/market-watch';
  let marketWatch = $state(location.pathname === marketPath);
  let crt = $state(location.pathname === '/crt');
  let liquidity = $state(location.pathname === '/liquidity');
  let tandem = $state(location.pathname === '/tandem');
  let crtPair = $state(location.pathname === '/crt-pair');
  let crtMatch = $state(location.pathname === '/crt-match');
  const loadCrtPair = () => import('./CRTPair.svelte');
  const loadTandem = () => import('./TandemTheory.svelte');
  let theme = $state(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
  $effect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#0c1512' : '#f4f4ef');
    try { localStorage.setItem('pinaka-theme', theme); }
    catch { /* A disabled preference store must not prevent switching themes. */ }
  });
  let sessionState = $derived(connection?.state === 'connected' && (connection.expiresAt ?? 0) <= now
    ? 'reauthorize' : connection?.state);
  let status = $derived(sessionState === 'connected' ? 'Connected' : sessionState === 'reauthorize' ? 'Reauthorization needed'
    : sessionState === 'disconnected' ? 'Disconnected' : connection ? 'Not configured' : busy ? 'Loading' : 'Unavailable');
  const dashboard = 'https://fyers.in/web/api-dashboard/user-apps';

  function navigate(event: MouseEvent) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const { pathname } = event.currentTarget as HTMLAnchorElement;
    event.preventDefault();
    if (location.pathname !== pathname) {
      history.pushState(null, '', pathname);
      marketWatch = pathname === marketPath;
      crt = pathname === '/crt';
      liquidity = pathname === '/liquidity';
      tandem = pathname === '/tandem';
      crtPair = pathname === '/crt-pair';
      crtMatch = pathname === '/crt-match';
      window.scrollTo(0, 0);
    }
  }

  async function request<T>(path = '', method = 'GET', body?: object): Promise<T> {
    const response = await fetch(`/api/connection${path}`, {
      method, cache: 'no-store', headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'The request failed.');
    return data;
  }

  function fill(saved: Connection) {
    connection = saved;
    appId = saved.appId;
    redirectUri = saved.redirectUri;
    secret = '';
    hostedPending = saved.awaitingHosted;
    hostedSignInUrl = '';
    hostedResult = '';
  }

  async function run(action: string, work: () => Promise<void>) {
    busy = action;
    message = '';
    error = '';
    try { await work(); }
    catch (cause) { error = cause instanceof Error ? cause.message : 'Something went wrong.'; }
    finally { busy = ''; }
  }

  async function load() {
    await run('loading', async () => {
      const result = location.pathname === '/' ? new URL(location.href).searchParams.get('auth') : null;
      if (result) history.replaceState(null, '', '/');
      const saved = await request<Connection>();
      fill(saved);
      editing = !saved.hasSecret;
      if (result === 'connected' && saved.state === 'connected') message = 'FYERS authorization completed.';
      if (result === 'invalid') error = 'The login attempt expired or did not match this browser. Start authorization again.';
      if (result === 'failed') error = 'FYERS authorization did not complete. Check the registered URL and credentials, then retry.';
    });
  }

  onMount(() => {
    void load();
    const syncRoute = () => { marketWatch = location.pathname === marketPath; crt = location.pathname === '/crt'; liquidity = location.pathname === '/liquidity'; tandem = location.pathname === '/tandem'; crtPair = location.pathname === '/crt-pair'; crtMatch = location.pathname === '/crt-match'; };
    window.addEventListener('popstate', syncRoute);
    const clock = window.setInterval(() => { now = Date.now(); }, 1000);
    return () => {
      window.removeEventListener('popstate', syncRoute);
      window.clearInterval(clock);
    };
  });

  function save(event: SubmitEvent) {
    event.preventDefault();
    void run('saving', async () => {
      fill(await request<Connection>('', 'PUT', { appId, secret, redirectUri }));
      editing = false;
      message = 'Connection settings saved.';
    });
  }

  function authorize() {
    void run('authorizing', async () => {
      const { url, hosted } = await request<{ url: string; hosted: boolean }>('/authorize', 'POST');
      if (!hosted) return location.assign(url);
      hostedPending = true;
      hostedResult = '';
      hostedSignInUrl = url;
    });
  }

  function completeHosted(event: SubmitEvent) {
    event.preventDefault();
    const resultUrl = hostedResult.trim();
    hostedResult = '';
    void run('completing', async () => {
      fill(await request<Connection>('/complete', 'POST', { resultUrl }));
      message = 'FYERS authorization completed.';
    });
  }

  function verify() {
    void run('verifying', async () => {
      fill(await request<Connection>('/verify', 'POST'));
      message = connection?.state === 'connected' ? 'FYERS confirmed the connection.' : 'FYERS requires a new authorization.';
    });
  }

  function disconnect() {
    void run('disconnecting', async () => {
      const saved = await request<Connection>('/disconnect', 'POST');
      fill(saved);
      message = saved.warning || 'Disconnected. Your API credentials are still saved.';
    });
  }

  async function copyUrl() {
    try {
      await navigator.clipboard.writeText(redirectUri);
      error = '';
      message = 'Redirect URL copied.';
    } catch { error = 'Clipboard unavailable. Select the redirect URL to copy it.'; }
  }

  const expiryFormat = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short',
  });
</script>

<svelte:head><title>{crtMatch ? 'CRT Match' : crtPair ? 'CRT Pair' : tandem ? 'Tandem Theory' : liquidity ? 'Liquidity' : crt ? 'CRT Monitor' : marketWatch ? 'Market Watch' : 'Broker connection'} | Pinaka Trades</title></svelte:head>

<div class="shell">
  <aside class="rail">
    <a class="brand" href="/" onclick={navigate} aria-label="Pinaka Trades home"><span class="mark" aria-hidden="true">P</span> Pinaka<span class="brand-light">Trades</span></a>
    <div class="rail-caption">WORKSPACE</div>
    <nav class="rail-nav" aria-label="Workspace">
      <a class="nav-link" class:active-nav={!marketWatch && !crt && !liquidity && !tandem && !crtPair && !crtMatch} href="/" onclick={navigate} aria-current={!marketWatch && !crt && !liquidity && !tandem && !crtPair && !crtMatch ? 'page' : undefined}><span aria-hidden="true">&#8644;</span> Broker connection</a>
      <a class="nav-link" class:active-nav={marketWatch} href={marketPath} onclick={navigate} aria-current={marketWatch ? 'page' : undefined}><span aria-hidden="true">&#8599;</span> Market Watch</a>
      <a class="nav-link" class:active-nav={crt} href="/crt" onclick={navigate} aria-current={crt ? 'page' : undefined}><span aria-hidden="true">&#9638;</span> CRT Monitor</a>
      <a class="nav-link" class:active-nav={crtPair} href="/crt-pair" onclick={navigate} aria-current={crtPair ? 'page' : undefined}><span aria-hidden="true">&#8646;</span> CRT Pair</a>
      <a class="nav-link" class:active-nav={crtMatch} href="/crt-match" onclick={navigate} aria-current={crtMatch ? 'page' : undefined}><span aria-hidden="true">&#8801;</span> CRT Match</a>
      <a class="nav-link" class:active-nav={liquidity} href="/liquidity" onclick={navigate} aria-current={liquidity ? 'page' : undefined}><span aria-hidden="true">&#8767;</span> Liquidity</a>
      <a class="nav-link" class:active-nav={tandem} href="/tandem" onclick={navigate} aria-current={tandem ? 'page' : undefined}><span aria-hidden="true">&#8649;</span> Tandem Theory</a>
    </nav>
    <div class="rail-tools">
      <button class="theme-toggle" type="button" role="switch" aria-checked={theme === 'dark'} aria-label="Dark mode" onclick={() => theme = theme === 'dark' ? 'light' : 'dark'}>
        <span>Dark mode</span><span class="theme-track" aria-hidden="true"><span class="theme-thumb"></span></span>
      </button>
      <div class="rail-foot"><i></i> LOCAL WORKSPACE</div>
    </div>
  </aside>

  <main>
    {#if crtPair || crtMatch}
      {#key crtMatch}
      {#await loadCrtPair()}<p role="status">Loading CRT {crtMatch ? 'Match' : 'Pair'}...</p>
      {:then module}<module.default matchMode={crtMatch} authorized={sessionState === 'connected'} connectedAt={connection?.connectedAt ?? null}
        connectionState={connection ? 'loaded' : busy ? 'loading' : 'unavailable'} {now} {navigate}
        onUnauthorized={() => { if (connection) connection = { ...connection, state: 'reauthorize', expiresAt: null }; }} />
      {:catch}<p role="alert">CRT {crtMatch ? 'Match' : 'Pair'} could not load. Reload this page to retry.</p>{/await}
      {/key}
    {:else if tandem}
      {#await loadTandem()}
        <p role="status">Loading Tandem Theory...</p>
      {:then module}
        <module.default authorized={sessionState === 'connected'} connectedAt={connection?.connectedAt ?? null}
          connectionState={connection ? 'loaded' : busy ? 'loading' : 'unavailable'} {now} {navigate}
          onUnauthorized={() => { if (connection) connection = { ...connection, state: 'reauthorize', expiresAt: null }; }} />
      {:catch}
        <p role="alert">Tandem Theory could not load. Reload this page to retry.</p>
      {/await}
    {:else if liquidity}
      <Liquidity authorized={sessionState === 'connected'} connectedAt={connection?.connectedAt ?? null}
        connectionState={connection ? 'loaded' : busy ? 'loading' : 'unavailable'} {now} {navigate}
        onUnauthorized={() => { if (connection) connection = { ...connection, state: 'reauthorize', expiresAt: null }; }} />
    {:else if crt}
      <CRT authorized={sessionState === 'connected'} connectedAt={connection?.connectedAt ?? null}
        connectionState={connection ? 'loaded' : busy ? 'loading' : 'unavailable'} {now} {navigate}
        onUnauthorized={() => { if (connection) connection = { ...connection, state: 'reauthorize', expiresAt: null }; }} />
    {:else if marketWatch}
      <MarketWatch authorized={sessionState === 'connected'} connectedAt={connection?.connectedAt ?? null}
        connectionState={connection ? 'loaded' : busy ? 'loading' : 'unavailable'} {now} {navigate} />
    {:else}
    <div class="topline"><span>SETTINGS <b>/</b> INTEGRATIONS</span><a href={dashboard} target="_blank" rel="noreferrer">FYERS dashboard &#8599;</a></div>
    <header><p class="eyebrow">BROKER SETTINGS</p><h1>Broker connection</h1><p>Connect your FYERS app and manage its credentials in one place.</p></header>

    <div class="layout">
      <section class="panel" aria-labelledby="integration-title">
        <div class="panel-head"><div class="provider"><span class="provider-mark" aria-hidden="true">F</span><div><h2 id="integration-title">FYERS</h2><p>Individual app &middot; Trading API v3</p></div></div><span class:live={sessionState === 'connected'} class:waiting={sessionState === 'reauthorize'} class="badge"><i></i>{status}</span></div>
        {#if connection}
          <form onsubmit={save}>
            <label for="app-id">App ID</label>
            <input id="app-id" bind:value={appId} readonly={!editing} required maxlength="100" autocomplete="off" placeholder="Your FYERS App ID" spellcheck="false" />
            <label for="app-secret">App Secret</label>
            <input id="app-secret" type="password" bind:value={secret} readonly={!editing} required={!connection.hasSecret} maxlength="256" autocomplete="new-password" placeholder={connection.hasSecret ? 'Stored securely' : 'Your FYERS App Secret'} />
            {#if editing && connection.hasSecret}<small>Leave blank to keep the current secret. A different App ID requires its matching secret.</small>{/if}
            <label for="redirect">Redirect URL</label>
            <div class="url-row"><input id="redirect" type="url" bind:value={redirectUri} readonly={!editing} required maxlength="512" spellcheck="false" /><button class="secondary" type="button" onclick={copyUrl}>Copy</button></div>
            {#if editing}<small>Use the FYERS-hosted default or a registered <code>/auth/</code> URL on this app's origin.</small>{/if}
            {#if editing && redirectUri !== connection.defaultRedirectUri}<button class="text-button" type="button" onclick={() => { if (connection) redirectUri = connection.defaultRedirectUri; }}>Use default URL</button>{/if}
            <div class="actions">
              {#if editing}
                <button class="primary" type="submit" disabled={!!busy}>{busy === 'saving' ? 'Saving...' : 'Save settings'}</button>
                {#if connection.hasSecret}<button class="secondary" type="button" disabled={!!busy} onclick={() => { if (connection) fill(connection); editing = false; }}>Cancel</button>{/if}
              {:else}
                {#if sessionState === 'connected'}
                  <button class="primary" type="button" disabled={!!busy} onclick={verify}>{busy === 'verifying' ? 'Verifying...' : 'Verify connection'}</button>
                {:else}
                  <button class="primary" type="button" disabled={!!busy} onclick={authorize}>{busy === 'authorizing' ? 'Preparing sign-in...' : hostedPending ? 'Restart sign-in' : sessionState === 'reauthorize' ? 'Reauthorize with FYERS' : 'Connect FYERS'}</button>
                {/if}
                <button class="secondary" type="button" disabled={!!busy} onclick={() => { editing = true; message = ''; error = ''; }}>Edit settings</button>
                {#if sessionState === 'connected' || sessionState === 'reauthorize'}<button class="text-button disconnect" type="button" disabled={!!busy} onclick={disconnect}>Disconnect</button>{/if}
              {/if}
            </div>
          </form>
          {#if hostedPending && !editing}
            <form class="hosted-form" onsubmit={completeHosted}>
              {#if hostedSignInUrl}<a class="secondary sign-in-link" href={hostedSignInUrl} target="_blank" rel="noopener noreferrer">Open FYERS sign-in &#8599;</a>{/if}
              <label for="hosted-result">FYERS result URL</label>
              <input id="hosted-result" type="url" bind:value={hostedResult} required maxlength="6000" autocomplete="off" spellcheck="false" aria-describedby="hosted-help" />
              <small id="hosted-help">After FYERS sign-in, paste the full address from the FYERS result tab here. Do not share it in chat.</small>
              <div class="actions"><button class="primary" type="submit" disabled={!!busy}>{busy === 'completing' ? 'Connecting...' : 'Complete connection'}</button></div>
            </form>
          {/if}
        {:else}
          <div class="fallback">{#if busy}Loading connection settings...{:else}<button class="secondary" onclick={load}>Retry</button>{/if}</div>
        {/if}
        {#if error}<p class="notice error" role="alert">{error}</p>{:else if message}<p class="notice" role="status">{message}</p>{/if}
      </section>

      <aside class="guide" aria-labelledby="guide-title">
        <p class="eyebrow">SETUP GUIDE</p><h2 id="guide-title">Connect in three steps</h2>
        <ol><li><div><strong>Check the redirect</strong><p>The default is the FYERS-hosted result page. The URL must match the one registered in FYERS.</p></div></li><li><div><strong>Save credentials once</strong><p>Your App Secret stays encrypted on this machine, not in browser storage.</p></div></li><li><div><strong>Authorize on FYERS</strong><p>Sign in on FYERS. With the hosted redirect, return here and paste the full result URL to finish.</p></div></li></ol>
        <div class="session"><strong>Session renewal</strong><p>FYERS access expires daily at 6:30 AM IST. Reauthorize without re-entering your App ID or App Secret.</p>
          {#if sessionState === 'connected' && connection?.expiresAt}<p class="expiry">Active until {expiryFormat.format(connection.expiresAt)} IST</p>{/if}
        </div>
      </aside>
    </div>
    <footer>PINAKA TRADES <span>LOCAL CONNECTION &middot; NO ORDER EXECUTION</span></footer>
    {/if}
  </main>
</div>
