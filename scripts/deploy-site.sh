#!/bin/sh
set -eu
cd "$(dirname "$0")/.."

HOST="${1:-${DEPLOY_HOST:-}}"
DEPLOY_USER="${DEPLOY_USER:-exedev}"

if [ -z "$HOST" ]; then
  echo "Usage: $0 <ssh-host> (or set DEPLOY_HOST)" >&2
  exit 1
fi

if [ ! -f dist/index.html ] || [ ! -f dist/index.html.gz ] || [ ! -f dist/simulator/index.html ] || [ ! -f dist/simulator/index.html.gz ] || [ ! -f dist/insights/index.html ] || [ ! -f dist/insights/index.html.gz ]; then
  echo "Missing built dist/ artifacts. Run 'npm run build' before deploying." >&2
  exit 1
fi

rsync -a --delete --delay-updates --delete-after --no-perms --no-group --chmod=D2750,F640 \
  --exclude data/ \
  --exclude llms.txt \
  --exclude llms.txt.gz \
  dist/ "${HOST}:/var/www/html/"

ssh "$HOST" "sudo chown -R '${DEPLOY_USER}:www-data' /var/www/html && sudo find /var/www/html -type d -exec chmod 2750 {} + && sudo find /var/www/html -type f ! -name '*.tmp.*' -exec chmod 640 {} + && sudo nginx -t && sudo systemctl reload nginx"

ssh "$HOST" "stat -c '%a %U:%G' /var/www/html | grep -qx '2750 ${DEPLOY_USER}:www-data' && sudo -u www-data test -r /var/www/html/index.html && sudo -u www-data test -r /var/www/html/simulator/index.html && sudo -u www-data test -r /var/www/html/insights/index.html && sudo -u www-data test ! -w /var/www/html && sudo -u www-data test ! -w /var/www/html/index.html && sudo -u www-data test ! -w /var/www/html/simulator/index.html && sudo -u www-data test ! -w /var/www/html/insights/index.html && (! test -d /var/www/html/data || sudo -u www-data test ! -w /var/www/html/data) && echo locked"
