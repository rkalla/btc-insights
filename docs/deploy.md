# Deploy

The production site for `btcinsights.app` runs on a hardened Ubuntu VM behind TLS termination, with nginx serving static files from `/var/www/html` on port `8000` and Node 24 LTS background timers publishing `/var/www/html/data/*.json` (and `.gz` companions).

## Who connects

Deployments and scheduled jobs run as an unprivileged `<deploy-user>` (default `exedev`) with `sudo` where system paths require it.

Do not deploy as `root`. Do not run scheduled jobs as `root` or `www-data`.

## Host packages

- **Node.js 24 LTS** from the NodeSource `node_24.x` apt repository, pinned at priority `600` in `/etc/apt/preferences.d/nodejs`. The worker runs via `/usr/bin/node` using Node's built-in `fetch` and `zlib`, requiring zero `node_modules` on the VM.
- **Required packages:** `nginx`, `rsync`, `curl`, `ca-certificates`, `unattended-upgrades`, and `update-notifier-common`.
- **Zero bloat:** Do not install compiler toolchains (`build-essential`, `gcc`, `g++`, `make`), and leave `docker.socket`, `docker.service`, and `containerd.service` stopped, disabled, and masked.

## Layout & Permissions

| Path | Purpose | Mode & Owner |
|---|---|---|
| `/var/www/html` | Static frontend (`dist/`) | `2750`, `exedev:www-data` |
| `/var/www/html/data` | Worker JSON feeds (`*.json`, `*.json.gz`) | `2750`, `exedev:www-data` |
| `/home/exedev/btc-insights` | Worker scripts, seed data, state (zero `.env` on VM) | `700`, `exedev:exedev` |

The setgid bit (`2750`) ensures files created by `exedev` under `/var/www/html` inherit group `www-data`. With `UMask=0027`, files land as mode `640` so `www-data` can read them and cannot create, modify, or delete anything.

## Deploy Commands

Supply the target SSH host via argument or `DEPLOY_HOST` environment variable (no hostnames or IPs are committed in git):

```bash
npm run build
./scripts/deploy-site.sh "$DEPLOY_HOST"
./scripts/deploy-job.sh "$DEPLOY_HOST"
./scripts/verify-host.sh "$DEPLOY_HOST"
```

- `scripts/deploy-site.sh` verifies built `dist/` artifacts exist, runs `rsync -a --delete --delay-updates --delete-after --no-perms --no-group --chmod=D2750,F640 --exclude data/ dist/ ...`, restores `<deploy-user>:www-data` ownership and `2750`/`640` permissions, gracefully reloads `nginx` to flush `open_file_cache`, and verifies the `locked` read-only invariant as `www-data`.
- `scripts/deploy-job.sh` verifies `job/*.mjs` and `data/seed/SHA256SUMS`, removes any unused `.env` file on the VM (`rm -f .../btc-insights/.env`), and syncs bundled `job/run.mjs`, `job/traffic.mjs`, and `data/seed/`.
- `scripts/verify-host.sh` performs a read-only audit of Node 24 LTS, `nginx` syntax & status, `unattended-upgrades`, all three `btc-insights-{live,daily,traffic}.timer` units, inactive Docker/containerd, `locked` filesystem permissions, zero `.env` on the VM, zero hidden files under `/var/www/html`, and origin HTTP caching, gzip, security headers, `www.btcinsights.app` → `https://btcinsights.app` `301` redirect, `/visitors/` redirect, dotfile denial, and non-cacheable 403/404 responses.

## Systemd Units

- `deploy/btc-insights-daily.service` & `deploy/btc-insights-daily.timer` — Runs `job/run.mjs daily` at `03:30:00 UTC`, `06:30:00 UTC`, `12:30:00 UTC`, and `18:30:00 UTC` (`Persistent=true`). The first run waits until Coin Metrics finalizes the prior UTC day; the `06:30`, `12:30`, and `18:30` runs are idempotent catch-up retries that also backfill any COMEX `GC=F` weekday close finalized after NY midnight.
- `deploy/btc-insights-live.service` & `deploy/btc-insights-live.timer` — Runs `job/run.mjs live` every `3min` (refreshing `/data/live.json`, `/data/summary.json`, and `/llms.txt`).
- `deploy/btc-insights-traffic.service` & `deploy/btc-insights-traffic.timer` — Runs `job/traffic.mjs` every `5min`.

All three services run zero-key (no `EnvironmentFile` or `.env` on the VM) with `User=exedev`, `UMask=0027`, systemd sandboxing (`NoNewPrivileges=yes`, `PrivateTmp=yes`, `ProtectSystem=strict`, `ReadWritePaths=`), and `Restart=on-failure` bounded by `StartLimitIntervalSec=180` / `StartLimitBurst=2` so sustained upstream outages surface in `systemctl --failed` without tight restart loops.

### Feed Timestamp Conventions

- `asOf.onchainDaily`: `<asOfDate>T23:59:59.000Z` (end of the latest finalized UTC Coin Metrics bar).
- `asOf.gold`: For daily COMEX `GC=F` settlements (when `GOLD_QUOTE_URL` is unset), uses the canonical `<sourceDate>T21:00:00.000Z` convention representing the COMEX daily session close (17:00 EDT / 16:00 EST). When `GOLD_QUOTE_URL` is set, uses the live quote fetch UTC timestamp. `gold.filled` in `live.json` is `true` whenever `gold.sourceDate !== liveDate` (weekends, holidays, or prior-day settlements).

## v2 Pre-Stage Host Baseline (Slice 0)

The v2 production Ubuntu VM for `btcinsights.app` is provisioned and hardened from the checked-in templates under `deploy/` (with no hostnames, IPs, or secrets in git):

- **Checked-in templates:**
  - `deploy/nginx/log-format.conf` → `/etc/nginx/conf.d/btc-insights-log.conf` (defines the `btc_insights` access log format before site configs load).
  - `deploy/nginx/btc-insights.conf` → `/etc/nginx/sites-available/btc-insights.conf` (symlinked in `/etc/nginx/sites-enabled/btc-insights.conf`, replacing `default`). Serves `/var/www/html` on port `8000` with `sendfile on`, `tcp_nopush on`, `open_file_cache max=2000 inactive=60s`, `gzip_static on`, `server_tokens off`, `autoindex off`, dotfile denial (`location ~ /\. { deny all; }`), origin rate/connection limits (`btc_origin_req` at `20r/s`, `burst=60 nodelay` for general assets, tighter `btc_data_req` at `3r/s`, `burst=5 nodelay` on `/data/` and `/llms.txt`, plus `limit_conn_zone`, all keyed on forwarded client hop), and strict security headers (`Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`).
  - `deploy/apt/20auto-upgrades` → `/etc/apt/apt.conf.d/20auto-upgrades` (enables daily package list updates, unattended upgrades, and 7-day autoclean; remove any `/etc/apt/apt.conf.d/docker-disable-periodic-update` override).
  - `deploy/apt/50unattended-upgrades` → `/etc/apt/apt.conf.d/50unattended-upgrades` (enables Ubuntu release/security/updates + NodeSource `node_24.x` `nodistro` patches, unused dependency removal, and automatic reboot at `02:00` local time).
  - `deploy/systemd/apt-daily.timer.d-override.conf` → `/etc/systemd/system/apt-daily.timer.d/override.conf` (`01:30` + `10m` randomized delay).
  - `deploy/systemd/apt-daily-upgrade.timer.d-override.conf` → `/etc/systemd/system/apt-daily-upgrade.timer.d/override.conf` (`01:45` + `5m` randomized delay).
- **Timezone & Patching Window:** System timezone is Mountain Time (`America/Phoenix`, fixed UTC-7 MST year-round). Both `apt-daily.timer` and `apt-daily-upgrade.timer` are unmasked and enabled so OS/Node 24 updates apply between `01:30` and `01:55` local time ahead of the `02:00` unattended reboot window. `nginx` and scheduled `btc-insights-*.timer` units are enabled for hands-free boot recovery.
- **Zero-Bloat Package Policy:** Node.js 24 LTS is installed from NodeSource `node_24.x` with `/etc/apt/preferences.d/nodejs` pinning `Pin-Priority: 600`. Required host packages are `nginx`, `rsync`, `curl`, `ca-certificates`, `unattended-upgrades`, and `update-notifier-common`. Compiler toolchains (`build-essential`, `gcc`, `g++`, `make`) are purged, and `docker.socket`, `docker.service`, and `containerd.service` remain stopped, disabled, and masked.
- **Privilege-Separated Filesystem Layout (Zero `.env` on VM):**
  - `/var/www/html` and `/var/www/html/data`: owner `<deploy-user>`, group `www-data`, directories `2750`, files `640`.
  - `/home/<deploy-user>/btc-insights/{job,state}`: mode `700`, owner `<deploy-user>:<deploy-user>`, with zero `.env` or API key files on the production VM.
