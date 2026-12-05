# Landing work

When a requested change in this repo is finished, land it and deploy it when it affects the live site or worker. Do not wait to be asked to commit, push, open a pull request, merge, or deploy.

Open or reuse a GitHub issue when the change alters a locked model rule, JSON contract, stack choice, signal, vendor, deploy/security posture, or user-visible behavior. A minor wording fix that leaves behavior and contracts alone needs no new issue. Include `Fixes #N` in the pull request body when that issue should close on merge.

Before merging, run the checks and tests that cover the change (`sha256sum -c data/seed/SHA256SUMS`, `npm run typecheck`, `npm test`, `npm run build`, and Playwright E2E when applicable). Do not merge a failing suite.

Commit only finished work. Do not commit `.env` or any other secret, and do not put API keys, `.env` values, hostnames/IPs, holdings, or net worth in a commit, an issue, or a pull request.

Push the branch and open a pull request into `main`. If `gh pr create` / `gh pr merge` are unavailable or denied by token permissions, open and merge the pull request with the GitHub MCP tools `github__create_pull_request` and `github__merge_pull_request`. Then fast-forward local `main`.

Do not open a pull request for an unfinished attempt, a question, or a throwaway experiment. Do not force-push.

## Deploying after merge

After fast-forwarding `main`, if the change affects the frontend (`web/`, `public/`, `shared/`, build output) or background jobs (`worker/`, `shared/`, `data/seed/`), deploy from `main` without waiting to be asked:

1. Resolve the target SSH host from `DEPLOY_HOST` if set, or discover the running production VM via `ssh exe.dev ls` (connecting as the unprivileged deploy user documented in `docs/deploy.md`, never `root`). Never put hostnames, IPs, or secrets in git, issues, or pull requests.
2. Run `npm run build` on `main`.
3. Run `./scripts/deploy-site.sh "<deploy-user>@<host>"` for frontend/site changes, and `./scripts/deploy-job.sh "<deploy-user>@<host>"` when worker code or seed data changed.
4. Run `./scripts/verify-host.sh "<deploy-user>@<host>"` and confirm the updated routes/assets return HTTP 200 on `https://btcinsights.app`.

Skip deploying for doc-only, test-only, or CI-only changes that do not alter `dist/`, `job/`, or `data/seed/`.
