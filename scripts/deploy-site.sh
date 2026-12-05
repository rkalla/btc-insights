#!/bin/sh
set -eu
cd "$(dirname "$0")/.."

HOST="${1:-${DEPLOY_HOST:-}}"
DEPLOY_USER="${DEPLOY_USER:-exedev}"

if [ -z "$HOST" ]; then
  echo "Usage: $0 <ssh-host> (or set DEPLOY_HOST)" >&2
  exit 1
fi

rsync -a --delete --no-perms --no-group \
  --exclude data/ \
  --exclude llms.txt \
  --exclude llms.txt.gz \
  dist/ "${HOST}:/var/www/html/"

ssh "$HOST" "sudo chgrp -R www-data /var/www/html && sudo find /var/www/html -type d -exec chmod 2750 {} + && sudo find /var/www/html -type f -exec chmod 640 {} +"

ssh "$HOST" "stat -c '%a %U:%G' /var/www/html | grep -qx '2750 ${DEPLOY_USER}:www-data' && sudo -u www-data test -r /var/www/html/index.html && sudo -u www-data test ! -w /var/www/html && sudo -u www-data test ! -w /var/www/html/index.html && echo locked"
