<div align="center">

<a href="https://btcinsights.app">
  <img src="public/icon-192.png" alt="BTC Insights logo" width="76" height="76" />
</a>

# BTC Insights

**Open-source Bitcoin market intelligence dashboard & multi-signal quantitative research engine.**

[![Live App](https://img.shields.io/badge/Live_App-btcinsights.app-f59e0b?style=flat-square&logo=bitcoin&logoColor=white)](https://btcinsights.app)
[![CI](https://img.shields.io/github/actions/workflow/status/rkalla/btc-insights/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/rkalla/btc-insights/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/badge/Node.js-24_LTS-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![License](https://img.shields.io/badge/License-Apache_2.0-3b82f6?style=flat-square)](LICENSE)
[![Privacy](https://img.shields.io/badge/Privacy-Zero_Cookies_%C2%B7_Zero_Trackers-10b981?style=flat-square)](https://btcinsights.app/insights/)

[**Launch btcinsights.app ↗**](https://btcinsights.app) · [**Live JSON API**](https://btcinsights.app/data/summary.json) · [**Agent Guide (`llms.txt`)**](https://btcinsights.app/llms.txt) · [**Public Traffic**](https://btcinsights.app/insights/)

</div>

---

<div align="center">
  <a href="https://btcinsights.app">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/dashboard-dark.png" />
      <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/dashboard-light.png" />
      <img alt="BTC Insights live dashboard — 0 to 100 Composite Score, Regime-Break structural floor monitor, and interactive multi-model Master Chart through 2040" src="docs/screenshots/dashboard-dark.png" width="100%" />
    </picture>
  </a>
  <p><em>Live 0–100 Multi-Factor Composite Score, Regime-Break structural guard, New Cash / Held Coins posture, and interactive ECharts Master Chart projecting through 2040 — automatically adapts to your GitHub dark or light theme.</em></p>
</div>

---

## Why BTC Insights?

Most Bitcoin dashboards either drown you in disconnected charts or oversell a single back-fitted indicator without ever showing where it breaks. **BTC Insights** is built for investors, quantitative researchers, and AI agents who want transparent, falsifiable market structure in one fast, privacy-first interface:

- **One Honest 0–100 Composite Signal** — Combines **5 equal-weight Core Voting Pillars** (60% Valuation, 20% Macro Liquidity, 20% Perpetual Derivatives) normalized with causal, look-ahead-free EWMA empirical percentiles.
- **Clear Posture & Regime-Break Protection** — Maps every market state into symmetric quintiles (`Deep Value` → `Overheated`) with separate **New Cash (DCA)** and **Held Coins** guidance, plus an explicit **Regime-Break Caution** banner whenever spot breaches structural floors by >20%.
- **Radical Quantitative Transparency** — Every signal card discloses its window-matched unconditional BTC base rate, anchor-locked independent episode counts (`epN`), Wilson 90% confidence floors, PCA/Meucci factor-independence metrics, and a dedicated **"Where This Model Breaks"** disclosure.
- **Zero Backend, Zero Cookies, Zero Trackers** — Pre-rendered static JSON feeds paired with a fast React 19 + Apache ECharts Canvas client. Optional personal DCA sizing preferences stay strictly in your browser (`localStorage`) and never touch a server.

> **Try it live now at [btcinsights.app](https://btcinsights.app)** — no account, no paywall, no tracking scripts.

---

## Feature Tour

### Interactive Master Chart & Shareable Views
Explore **16+ years of daily Bitcoin history (`2010-07-18` → today)** plus **monthly forward trajectories through 2040** with 6 one-click chart presets (*Full Atlas*, *Bear Floor*, *Krueger Log-Log*, *Linear Channel*, *2030s & Vol*, *Cowen Roadmap*), log/linear price scales, calendar vs. log block-height axes, 4 synchronized sub-panels (*Composite Score*, *Volatility*, *MVRV*, *BTC/Gold*), keyboard focus mode (`F` / `R`), and shareable URL-hash view links.

### Multi-Factor Signal Scorecard
Inspect all **5 Core Voting Pillars** and **6 Non-Voting Context Overlays** side by side. Click any card to spotlight its curve directly on the Master Chart, or expand its full mathematical thesis and historical win-rate table.

<p align="center">
  <a href="https://btcinsights.app/#signal-scorecard">
    <img src="docs/screenshots/signal-scorecard.png" alt="Multi-Factor Signal Scorecard showing the 5 Core Voting Pillars with EWMA percentile scores, matched backtests, and failure-mode disclosures" width="100%" />
  </a>
</p>

### 100% Client-Side Strategy Simulator & Custom Weights
Compare **Dynamic Score-Weighted DCA** against **Steady Weekly Buying** across any historical starting window (`2012` → present) using the **exact same zero-dependency TypeScript model engine** (`shared/`) that powers the production worker. Tune individual pillar weights in real time and sync your custom score directly into the local-only Personal Sizing Calculator.

<p align="center">
  <a href="https://btcinsights.app/#backtest-lab">
    <img src="docs/screenshots/strategy-simulator.png" alt="Client-side Strategy Simulator comparing Dynamic DCA vs Steady Weekly Buying with custom signal weight sliders and 5-quintile forward return tables" width="100%" />
  </a>
</p>

### 2030s Projections & Volatility Compression Lab
Stress-test long-horizon structural models (*Linear Channel*, *Log-Log diminishing peaks*, *Semi-Log CAGR*, and *Volatility-Compressed Bear Floors*) across Cycles 5–7 (`2029–2038`), and compare Bitcoin's annualized 365-day realized volatility decay against institutional asset-class analogues (`NVDA/TSLA` → `QQQ` → `S&P 500 / Gold`).

<p align="center">
  <a href="https://btcinsights.app/#volatility-lab">
    <img src="docs/screenshots/volatility-lab.png" alt="2030s Projections and Volatility Compression Lab comparing Bitcoin volatility decay against NVDA/TSLA, QQQ, and S&P 500 / Gold analogues" width="100%" />
  </a>
</p>

---

## Quantitative Model Framework

### 5 Core Voting Pillars (`0–100` Composite Score)

| Pillar | Weight | Primary Data Sources | What It Measures |
| :--- | :---: | :--- | :--- |
| **Start-Year-Blended Power Law** | `20%` | Coin Metrics Community API, Coinbase / Kraken | Log-time adoption fair value (`2010+` & `2013+` blended slopes) vs. spot |
| **Realized Price & MVRV Ratio** | `20%` | Coin Metrics (`CapMVRVCur`) | Market cap vs. aggregate on-chain cost basis (`3Y` causal EWMA percentile) |
| **200-Week SMA Macro Floor** | `20%` | Verified daily BTC series (`2010-07-18` → present) | Distance vs. 200-week moving average (with 200-day Mayer Multiple context) |
| **Macro Liquidity (`Fed Net Liq + NFCI`)** | `20%` | FRED (`WALCL`, `WTREGEN`, `RRPONTSYD`, `NFCI`) | US dollar net liquidity YoY growth & inverted financial conditions (publication-lag adjusted) |
| **Perp Funding Rate (30d Annualized)** | `20%` | Deribit, Kraken Futures | Perpetual swap leverage positioning and crowdedness (`2.5Y` causal EWMA) |

### 6 Non-Voting Context Overlays (`0%` Composite Weight)

Kept strictly out of composite voting to avoid collinear double-counting or small-sample overfitting, while remaining available as interactive chart & scorecard context:

1. **Power Law of Cycle Lows** — Block-height OLS floor across historical bear bottoms (also powers the `>20%` Regime-Break structural floor monitor).
2. **Post-2017 Diminishing-Return Log-Log** — Cycle peak/trough envelope fitted to post-2017 institutional tops.
3. **BTC / Gold 4-Year Trend-Adjusted Valuation** — 1,460-day log-ratio Z-score vs. COMEX Gold (`GC=F`) with symmetric gold-move guard.
4. **4-Year Cycle Phase & Cowen Roadmap** — Halving clock + unmodified April 2020 macro cycle milestone comparison.
5. **Linear Cycle Channel** — Arithmetic ceiling/floor channel contrasting constant dollar increments against log scaling.
6. **Volatility Compression & 2027–2040 Corridor** — Parametric realized-volatility decay curves mapping institutional drawdown compression.

### 5 Symmetric Quintile Zones

| Score | Zone | New Cash Posture (Fresh Capital & DCA) | Held Coins Posture (Existing Allocation) |
| :---: | :--- | :--- | :--- |
| `0 – 20` | **Deep Value** | Historically depressed regime; accelerated accumulation favored | Hold — deep structural discount & favorable long-term risk-reward |
| `20 – 40` | **Value** | Below long-term equilibrium; leaning above baseline DCA cadence | Hold — constructive multi-factor valuation backdrop |
| `40 – 60` | **Neutral** | Mid-cycle equilibrium; steady baseline DCA cadence | Hold — balanced multi-factor risk-reward |
| `60 – 80` | **Elevated** | Above historical trend; consider tapering fresh cash deployment | Hold / Review — monitor cycle stretch and target portfolio weight |
| `80 – 100` | **Overheated** | Stretched across factors; consider pausing new cash & building dry powder | Risk Management — asymmetric downside risk; consider rebalancing |

---

## Open Data & AI-Agent API

Every dataset powering [btcinsights.app](https://btcinsights.app) is published as a free, unauthenticated, static JSON feed with honest per-feed `asOf` timestamps and pre-compressed `.gz` companions — ready for scripts, dashboards, or LLM agents:

| Endpoint | Description |
| :--- | :--- |
| [`/data/summary.json`](https://btcinsights.app/data/summary.json) | Compact ~1.5 KB agent-friendly live snapshot (spot, composite score, zone, postures, signals, `asOf` timestamps) |
| [`/llms.txt`](https://btcinsights.app/llms.txt) | Plain-text machine-readable guide for AI assistants and agents |
| [`/data/live.json`](https://btcinsights.app/data/live.json) | Full live snapshot with 24h change, ATH drawdown, Regime-Break status, consensus, and pillar breakdowns |
| [`/data/history.json`](https://btcinsights.app/data/history.json) | Full daily historical series (`2010-07-18` → latest close) with price, MVRV, realized price, block height, gold, SMAs, vol, and daily model scores |
| [`/data/models.json`](https://btcinsights.app/data/models.json) | OLS parameters, block-height cycle-low regressions, `2027–2040` projections, volatility decay curves, and walk-forward backtest tables |
| [`/data/traffic.json`](https://btcinsights.app/data/traffic.json) | Public zero-PII traffic analytics powering [`btcinsights.app/insights/`](https://btcinsights.app/insights/) |

```bash
curl -s https://btcinsights.app/data/summary.json | jq '{btcSpotUsd, compositeScore, zoneLabel, consensusSummary}'
```

---

## Architecture

BTC Insights is a **zero-runtime-backend static application** paired with a hardened **Node 24 LTS** background pipeline. Both the background worker and the in-browser strategy simulator import the **exact same zero-dependency TypeScript quantitative engine (`shared/`)**, guaranteeing identical math end to end.

```mermaid
flowchart LR
    Vendors["Upstream Market & Macro Feeds"]
    Seed["Verified Seed Data (SHA256SUMS)"]
    Shared["shared/ Pure TS Quant Engine"]
    Worker["Node 24 LTS Worker (job/*.mjs)"]
    Static["Hardened Nginx Origin (/data/*.json)"]
    Web["React 19 + ECharts Browser SPA"]
    Agents["Scripts & AI Agents (/llms.txt)"]

    Vendors --> Worker
    Seed --> Worker
    Shared --> Worker
    Shared --> Web
    Worker --> Static
    Static --> Web
    Static --> Agents
```

### Repository Layout

| Directory | Purpose |
| :--- | :--- |
| `shared/` | Zero-dependency pure TypeScript quantitative models, composite scoring, backtesting engine, and canonical JSON contracts (`shared/types.ts`) |
| `worker/` | Node 24 LTS background data & zero-PII traffic pipelines bundled via `esbuild` into standalone `job/run.mjs` and `job/traffic.mjs` (no `node_modules` needed in production) |
| `web/` | Vite + React 19 + TypeScript + Tailwind CSS v4 + tree-shaken Apache ECharts Canvas frontend compiled to `dist/` with self-hosted Geist & Geist Mono `.woff2` fonts |
| `data/seed/` | Verified historical daily BTC (`PriceUSD`, `CapMVRVCur`, `BlkCnt` → `blockHeight`), COMEX gold (`GC=F`), FRED macro, and perp funding datasets (`2010-07-18` → present), verified by `data/seed/SHA256SUMS` |
| `deploy/` | Hardened nginx origin configs (CSP, `gzip_static`, security headers), `unattended-upgrades` templates, and systemd service/timer units |
| `scripts/` | Build, seed-fetch, deploy, and host-verification scripts |
| `test/` | Vitest unit/integration suites and Playwright E2E + `@axe-core/playwright` accessibility tests |
| `docs/` | Deployment architecture ([`docs/deploy.md`](docs/deploy.md)) and README visual assets |

---

## Local Development

Requires **Node.js 24 LTS** (`>=24`):

```bash
git clone https://github.com/rkalla/btc-insights.git
cd btc-insights
npm ci
```

### Verify, Test & Build

```bash
sha256sum -c data/seed/SHA256SUMS   # Verify historical seed integrity
npm run typecheck                   # Strict TypeScript check
npm test                            # Run Vitest unit & integration suites
npm run build                       # Build dist/ (.gz pre-compressed) + job/*.mjs
```

### Run Locally & E2E Tests

```bash
npm run dev                         # Start Vite dev server
npm run test:e2e                    # Run Playwright E2E & accessibility suite
```

### Refresh Historical Seed Dataset

```bash
npm run seed:fetch                  # Refresh Coin Metrics, FRED, Yahoo Finance GC=F & funding seeds
```

### Self-Hosting & Production Deployment

See [**`docs/deploy.md`**](docs/deploy.md) for the hardened Ubuntu VM layout, nginx configuration, systemd timers, and zero-downtime deploy scripts.

---

## Privacy & Disclaimer

- **Privacy:** BTC Insights sets **zero cookies** and loads **zero third-party scripts or fonts**. Any optional personal portfolio sizing inputs are stored exclusively in browser `localStorage` and are never transmitted off-device.
- **Disclaimer:** BTC Insights is independent, open-source quantitative market research — **not** personalized financial, investment, or tax advice. All historical models can break during structural regime shifts.

## License

Licensed under the [Apache License 2.0](LICENSE).
