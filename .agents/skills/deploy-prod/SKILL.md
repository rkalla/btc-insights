---
name: deploy-prod
description: >-
  Deploy merged main changes for BTC Insights to https://btcinsights.app using
  the unprivileged deploy user, zero-key host scripts (deploy-site.sh,
  deploy-job.sh), and read-only verify-host.sh checks.
---

# Post-Merge Production Deploy (`btcinsights.app`)

Use this runbook after merging to `main` and fast-forwarding local `main` whenever
a change affects the static frontend (`web/`, `public/`, `shared/`, `dist/`) or
background feed/traffic workers (`worker/`, `shared/`, `data/seed/`, `job/`).
Full host hardening and systemd/nginx details live in
[`docs/deploy.md`](../../../docs/deploy.md).

## 1. When to Skip Deploy

Skip deploying for doc-only, test-only, or CI-only changes that do not alter
built `dist/`, `job/*.mjs`, `data/seed/`, or `deploy/` host templates.

## 2. Resolve Target Host Safely (Never Leak Hostnames/IPs)

1. Read `DEPLOY_HOST` from the local environment (or untracked local `.env`) if set; otherwise discover the running production VM via `ssh exe.dev ls`.
2. Always connect as the unprivileged deploy user documented in `docs/deploy.md` (default `exedev`), **never `root` or `www-data`**.
3. **Never** echo or record hostnames, IPs, or secrets in commits, GitHub issues, or pull requests.

## 3. Build, Deploy & Verify from `main`

1. Build fresh production bundles on fast-forwarded `main`:
   ```bash
   npm run build
   ```
2. Deploy affected artifacts:
   ```bash
   # Frontend / static site changes (web/, public/, shared/, dist/):
   ./scripts/deploy-site.sh "<deploy-user>@<host>"

   # Worker or seed data changes (worker/, shared/, data/seed/, job/):
   ./scripts/deploy-job.sh "<deploy-user>@<host>"
   ```
   *(Note: `deploy-job.sh` enforces the zero-`.env` VM invariant by deleting any stray `.env` on the host.)*
3. Run the read-only host & origin verification audit and confirm `https://btcinsights.app` routes/assets return HTTP `200`:
   ```bash
   ./scripts/verify-host.sh "<deploy-user>@<host>"
   ```
