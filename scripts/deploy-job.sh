#!/bin/sh
set -eu
cd "$(dirname "$0")/.."

HOST="${1:-${DEPLOY_HOST:-}}"
DEPLOY_USER="${DEPLOY_USER:-exedev}"

if [ -z "$HOST" ]; then
  echo "Usage: $0 <ssh-host> (or set DEPLOY_HOST)" >&2
  exit 1
fi

if [ ! -f job/run.mjs ] || [ ! -f job/traffic.mjs ]; then
  echo "Missing bundled job/*.mjs artifacts. Run 'npm run build' before deploying." >&2
  exit 1
fi

sha256sum -c data/seed/SHA256SUMS >/dev/null

ssh "$HOST" "mkdir -p /home/${DEPLOY_USER}/btc-insights/job /home/${DEPLOY_USER}/btc-insights/data/seed /home/${DEPLOY_USER}/btc-insights/state && chmod 700 /home/${DEPLOY_USER}/btc-insights /home/${DEPLOY_USER}/btc-insights/job /home/${DEPLOY_USER}/btc-insights/state && rm -f /home/${DEPLOY_USER}/btc-insights/.env"

rsync -a --exclude .env \
  job/run.mjs job/traffic.mjs \
  "${HOST}:/home/${DEPLOY_USER}/btc-insights/job/"

rsync -a \
  data/seed/ \
  "${HOST}:/home/${DEPLOY_USER}/btc-insights/data/seed/"

ssh "$HOST" "cd /home/${DEPLOY_USER}/btc-insights && sha256sum -c data/seed/SHA256SUMS"
