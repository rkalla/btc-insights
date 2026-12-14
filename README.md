# BTC Insights

Market intelligence dashboard and multi-signal quantitative research engine for Bitcoin at [btcinsights.app](https://btcinsights.app).

## Architecture

BTC Insights is a zero-runtime-backend static application paired with a hardened Node 24 LTS background worker:

- `shared/` — Zero-dependency pure TypeScript quantitative models and canonical JSON contracts (`shared/types.ts`) shared identically by the background worker and the browser simulator.
- `worker/` — Node 24 LTS background data pipelines bundled via `esbuild` into standalone `job/run.mjs` and `job/traffic.mjs` (no `node_modules` required on the production VM).
- `web/` — Vite + React 19 + TypeScript + Tailwind CSS v4 + tree-shaken Apache ECharts Canvas frontend compiled into `dist/` with pre-compressed `.gz` companion assets and self-hosted Geist & Geist Mono `.woff2` fonts.
- `data/seed/` — Verified historical daily BTC (`PriceUSD`, `CapMVRVCur`, `BlkCnt` -> cumulative `blockHeight`) and COMEX gold (`GC=F`) dataset from `2010-07-18` to present, protected by `data/seed/SHA256SUMS`.
- `deploy/` — Hardened nginx origin configs, `unattended-upgrades` templates, and systemd service/timer units.
- `scripts/` — Build, seed-fetch, deploy, and host-verification scripts.
- `test/` — Vitest unit/integration suites and Playwright E2E/accessibility tests.

## Canonical JSON Feeds

The static frontend and external agents consume static JSON files served from `/data/`:

- `/data/history.json` — Daily historical series (`2010-07-18` through latest close) with price, MVRV, realized price, block height, gold, moving averages, volatility, and daily model readings.
- `/data/models.json` — OLS parameters, cycle-low block-height regressions, 2027–2040 forward trajectories, volatility decay curves, Cowen macro roadmap milestones, and walk-forward backtest tables with Wilson 90% confidence floors.
- `/data/live.json` — Live BTC spot, 24h change, ATH drawdown, 0–100 Composite Score, 5-quintile classification, Regime-Break status, New Cash / Held Coins posture, model consensus, and honest per-feed `asOf` timestamps.
- `/data/summary.json` — Compact ~1.5 KB agent-friendly live snapshot paired with `/llms.txt`.
- `/data/traffic.json` — Public zero-PII traffic analytics powering `/insights`.

## Development Commands

Requires Node 24 LTS (`>=24`):

```bash
sha256sum -c data/seed/SHA256SUMS
npm run typecheck
npm test
npm run build
```

To refresh the historical seed dataset from Coin Metrics Community API and Yahoo Finance COMEX `GC=F`:

```bash
npm run seed:fetch
```

## Disclaimer

BTC Insights is independent market research, not personalized financial advice. It stores any optional portfolio sizing preferences strictly in the browser (`localStorage`) and never transmits personal holdings or net worth off-device.

## Deployment

See [docs/deploy.md](docs/deploy.md) for the hardened Ubuntu VM layout, nginx configuration, systemd timers, and deploy commands.
