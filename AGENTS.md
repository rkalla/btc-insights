# AGENTS.md — BTC Insights

Guidance for coding agents working in this repository.

## Codebase Ownership & Design

- **Act as a long-term maintainer, not a one-off patch writer.** Prefer clean, unified designs over bolting onto awkward structure or duplicating logic.
- **Refactor in path:** Consolidate duplicated helpers or tangled abstractions when touching an area rather than adding parallel branches.
- **Preserve quantitative & contract integrity:** Never silently alter locked model rules, causal EWMA/percentile math, JSON feed contracts, security headers, or privacy boundaries. Propose design changes first when they affect user-visible behavior or contracts.
- **Match scope to the task:** Reshape module boundaries freely for broad refactors; keep bug-fix cleanup local and call out larger follow-ups separately.

## Architecture & Non-Negotiable Invariants

- **Single zero-dependency math engine (`shared/`):** All quantitative indicators, causal EWMA percentiles, composite voting (`5` Core Pillars + `7` Non-Voting Overlays), and DCA backtests live once in `shared/` and run identically in both the Node 24 feed worker (`worker/` → bundled `job/*.mjs`) and the client-side Strategy Simulator (`web/`). Never duplicate or diverge model formulas between `worker/` and `web/`, and preserve prefix-invariance (zero look-ahead leakage).
- **Static feeds, zero backend, strict privacy:** Production (`https://btcinsights.app`) serves pre-rendered static assets and JSON/`.gz` feeds from nginx (`deploy/`) refreshed by unprivileged systemd timers (`docs/deploy.md`). Keep zero cookies, zero trackers, and zero user accounts; personal DCA sizing and holdings stay strictly in browser `localStorage`.
- **Zero secrets, hostnames, or `.env` leaks:** Never commit `.env` or put API keys, `.env` values, hostnames/IPs, holdings, or net worth in git, issues, or pull requests (`test/deploy-v2.test.ts` enforces clean templates). Production runs zero-key with **zero `.env` on the VM**.

## Verification

Before merging, run the checks covering the change (do not merge a failing suite):

```bash
sha256sum -c data/seed/SHA256SUMS  # verify historical BTC/Gold/Macro/Funding seed integrity
npm run typecheck                  # tsc --noEmit across shared/, worker/, web/, and test/
npm test                           # Vitest model, contract, worker, traffic, and UI unit tests
npm run build                      # bundle static SPA (dist/) and Node 24 jobs (job/*.mjs)
npm run test:e2e                   # Playwright + axe-core E2E audit when UI or routes change
```

## Landing Work & Deploying (`deploy-prod` skill)

When a requested change is finished, land it (and deploy it if it affects the live site or worker) without waiting to be asked:

1. **Issues:** Open or reuse a GitHub issue when changing a locked model rule, JSON contract, stack choice, signal, vendor, deploy/security posture, or user-visible behavior (minor non-behavioral wording fixes need no issue). Include `Fixes #N` in the PR body when closing.
2. **Pull request & merge:** Commit only finished work on a branch, push, open a PR into `main` with `gh pr create`, confirm CI passes (`gh pr checks --watch`), merge with `gh pr merge`, and fast-forward local `main`. Never open PRs for unfinished experiments and never force-push.
3. **Post-merge deploy:** After fast-forwarding `main`, if the change alters `web/`, `public/`, `shared/`, `worker/`, `data/seed/`, or built `dist/` / `job/` outputs, deploy and verify `https://btcinsights.app` per `.agents/skills/deploy-prod/SKILL.md` and `docs/deploy.md`. Skip deploying for doc-only, test-only, or CI-only changes.
