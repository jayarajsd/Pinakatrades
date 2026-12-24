# Pinaka Trades

Local trading analysis workspace for Indian indices — **Nifty 50**, **Bank Nifty**, and **Sensex** — connected to FYERS Trading API v3. Closed-candle signal detection, Equal Highs/Equal Lows liquidity mapping, and CRT (Candle Range Trading) match detection across 12 timeframes.

**Analytical only.** No order execution. No broker trade fills are assumed. Records stored in the local journal are analytical plans, not executed trades.

## What it does

| Tab | Purpose |
|-----|---------|
| **Broker connection** | Save FYERS App ID/Secret, authorize via FYERS OAuth, verify, disconnect. Access expires daily at 06:30 IST and needs reauthorization. |
| **Market Watch** | Live quote stream from FYERS; observing-only price feed for monitored instruments. |
| **CRT Monitor** | Candle Range Trading detection: sweeps, confirmations, targets, invalidation across timeframes for a single index. |
| **CRT Pair** | Two-index CRT correlation on a shared timeframe. |
| **CRT Match** | Cross-index CRT matrix: Nifty, Bank Nifty, Sensex across all 12 timeframes with MATCH / MISMATCH / WAITING / CONFLICTED / NO_CRT / UNAVAILABLE states per index pair. |
| **Liquidity** | Equal Highs / Equal Lows pool detection across all 12 timeframes (MN, W, D, 4H, 3H, 2H, 1H, 30M, 15M, 5M, 3M, 1M) with candlestick charts, shaded zone bands, and per-timeframe verification status. |

## Key behaviors

- **12 timeframes:** Monthly, Weekly, Daily, 4H, 3H, 2H, 1H, 30M, 15M, 5M, 3M, 1M. Intraday bars are anchored at 09:15 IST; truncated bars are excluded from level formation on their labeled timeframe.
- **Genuine FYERS data:** Liquidity and CRT history comes from FYERS. SIMULATED and MANUAL sources are isolated — no synthetic fallback in FYERS mode.
- **Verification gating:** Higher-timeframe EQH/EQL rows require complete closed-candle observations with no gaps; missing sweep observations mark a row unverified rather than certifying absence.
- **FYERS authorization:** Expires daily at 06:30 IST. Reuse saved App ID/Secret to reauthorize without re-entering credentials.
- **Local-only:** Data is cached in `~/.pinaka-trades` (or `PINAKA_DATA_DIR`). The app binds to `127.0.0.1:4173` by default.

## Tech stack

- **Frontend:** Svelte 5 (runes), TypeScript, Vite
- **Charts:** lightweight-charts 5.4.0 (candlestick series, price lines, zone overlays)
- **Broker:** fyers-api-v3 2.5.0
- **Backend:** native Node.js HTTP server (`server/index.mjs`) on port 4173
- **Tests:** Node `node:test` runner; `npm test` / `npm run test:browser`
- **Type check:** `svelte-check` + `node --check`

## Getting started

```bash
# Install dependencies
npm install

# Type check
npm run check

# Build for production
npm run build

# Start the local server (serves the Vite build at http://127.0.0.1:4173)
npm start

# Run the full test suite
npm test

# Run browser tests
npm run test:browser
```

### First run

1. `npm install && npm run build && npm start`
2. Open `http://127.0.0.1:4173`
3. On the Broker connection page, enter your FYERS App ID and App Secret
4. Save settings, then click **Connect FYERS** to authorize (or paste a FYERS result URL if using the hosted redirect)
5. After authorization, open the **Liquidity** or **CRT Match** tab to view analysis

### FYERS app setup

Register your app in the [FYERS developer dashboard](https://fyers.in/web/api-dashboard/user-apps). The redirect URL must match what you save in the app (default is the FYERS-hosted result page `https://trade.fyers.in/api-login/redirect-uri/index.html`, or a local `/auth/` path on this app's origin).

## Project structure

```
pinaka-trades/
├── index.html              # Vite entry HTML
├── package.json            # Scripts and dependencies
├── tsconfig.json           # TypeScript config
├── vite.config.js          # Vite + Svelte plugin config
├── .gitignore
├── CRT-India-Playbook.md   # Candle Range Trading playbook
├── Liquidity-India-Playbook.md  # Sweep and rejection playbook
├── server/                 # Node HTTP backend
│   ├── index.mjs           # App server, routes, FYERS OAuth
│   ├── fyers.mjs           # FYERS OAuth token exchange / verify / logout
│   ├── fyers-market.mjs    # FYERS market data feed
│   ├── liquidity-service.mjs   # Liquidity analysis service
│   ├── crt-service.mjs     # CRT detection service
│   ├── crt-pair-service.mj   # Two-index CRT service
│   ├── tandem-service.mjs    # Tandem Theory service
│   ├── market-watch.mjs    # Live quote stream
│   ├── vault.mjs           # Encrypted local credential store
│   └── ...
├── shared/                 # Shared engine logic (frontend + backend)
│   ├── liquidityEngine.ts  # Liquidity / EQH-EQL detection engine
│   ├── crt-engine.mjs      # CRT candle-frame building
│   ├── crt-pair-engine.mjs # Pair CRT engine
│   └── ...
├── src/                    # Svelte frontend
│   ├── App.svelte          # Router, broker settings, navigation
│   ├── Liquidity.svelte    # Liquidity tab (levels, setups, EQH/EQL)
│   ├── LiquidityEqualTable.svelte   # 12-TF EQH/EQL data table
│   ├── LiquidityEqualChart.svelte   # Per-TF candlestick zone charts
│   ├── CRTMatch.svelte     # Cross-index CRT match matrix
│   ├── CRT.svelte          # Single-index CRT monitor
│   ├── MarketWatch.svelte  # Live quote stream
│   └── ...
└── tests/                  # Automated and browser tests
```

## Important notes

- **No order execution.** This is an analytical workspace. Levels, entries, stops, and targets are context only — never an assumed fill or a broker order.
- **FYERS access token expires daily at 06:30 IST.** Reauthorize on the Broker connection page; your saved App ID and Secret are reused.
- **Unverified is not "absent."** Missing history, stale ticks, pending closes, or reconnection catch-up mark evidence unverified — they do not prove a level or CRT has not formed.
- **Closed-candle history only.** Forming candles and quote wicks never confirm a pool, level, or entry.
- **Local credentials.** App Secret is stored in an encrypted vault on this machine (`~/.pinaka-trades`), not in browser storage.

## Scripts

| Script | Action |
|--------|--------|
| `npm start` | Start the local Node server on `127.0.0.1:4173` |
| `npm run build` | Production Vite build to `dist/` |
| `npm test` | Run all Node test suites |
| `npm run test:browser` | Run Playwright-style browser tests |
| `npm run check` | Svelte type check + server syntax check |

## Contributors

- Jayaraj Sabarad

## License

This project is private/internal. See the repository for usage terms.
