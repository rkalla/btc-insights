#!/bin/sh
set -eu

HOST="${1:-${DEPLOY_HOST:-}}"
DEPLOY_USER="${DEPLOY_USER:-exedev}"

if [ -z "$HOST" ]; then
  echo "Usage: $0 <ssh-host> (or set DEPLOY_HOST)" >&2
  exit 1
fi

ssh "$HOST" "set -eu
echo '--- host & user ---'
whoami
node -v | grep -q '^v24\.'
echo 'Node 24 LTS: ok'

echo '--- services & timers ---'
systemctl is-active --quiet nginx
sudo nginx -t
echo 'nginx: active & syntax ok'
systemctl is-enabled --quiet apt-daily.timer
systemctl is-enabled --quiet apt-daily-upgrade.timer
test -f /etc/apt/apt.conf.d/20auto-upgrades
test -f /etc/apt/apt.conf.d/50unattended-upgrades
echo 'unattended-upgrades timers & config: ok'
for timer in btc-insights-live.timer btc-insights-daily.timer btc-insights-traffic.timer; do
  systemctl is-enabled --quiet \"\$timer\"
  systemctl is-active --quiet \"\$timer\"
done
echo 'btc-insights timers (live/daily/traffic): enabled & active'
! systemctl is-active --quiet docker.service
! systemctl is-active --quiet docker.socket
! systemctl is-active --quiet containerd.service
echo 'docker & containerd: inactive'

echo '--- permissions & data files ---'
stat -c '%a %U:%G' /var/www/html | grep -qx '2750 ${DEPLOY_USER}:www-data'
stat -c '%a %U:%G' /var/www/html/data | grep -qx '2750 ${DEPLOY_USER}:www-data'
test -z \"\$(find /var/www/html -name '.*')\"
for f in \
  /var/www/html/index.html \
  /var/www/html/index.html.gz \
  /var/www/html/simulator/index.html \
  /var/www/html/simulator/index.html.gz \
  /var/www/html/insights/index.html \
  /var/www/html/insights/index.html.gz \
  /var/www/html/llms.txt \
  /var/www/html/llms.txt.gz \
  /var/www/html/data/history.json \
  /var/www/html/data/history.json.gz \
  /var/www/html/data/models.json \
  /var/www/html/data/models.json.gz \
  /var/www/html/data/live.json \
  /var/www/html/data/live.json.gz \
  /var/www/html/data/summary.json \
  /var/www/html/data/summary.json.gz \
  /var/www/html/data/traffic.json \
  /var/www/html/data/traffic.json.gz; do
  stat -c '%a %U:%G' \"\$f\" | grep -qx '640 ${DEPLOY_USER}:www-data'
  sudo -u www-data test -r \"\$f\"
done
sudo -u www-data test ! -w /var/www/html
sudo -u www-data test ! -w /var/www/html/index.html
sudo -u www-data test ! -w /var/www/html/simulator/index.html
sudo -u www-data test ! -w /var/www/html/insights/index.html
sudo -u www-data test ! -w /var/www/html/data
echo 'locked'

stat -c '%a %U:%G' '/home/${DEPLOY_USER}/btc-insights' | grep -qx '700 ${DEPLOY_USER}:${DEPLOY_USER}'
! test -e '/home/${DEPLOY_USER}/btc-insights/.env'
echo 'zero-.env & job dirs: ok'

echo '--- origin http caching, gzip & security headers ---'
check_route() {
  route=\"\$1\"
  expected_cc=\"\$2\"
  expect_gzip=\"\${3:-yes}\"
  headers=\$(curl -sSI -H 'Accept-Encoding: gzip' \"http://localhost:8000\${route}\" | tr -d '\r')
  printf '%s\n' \"\$headers\" | grep -qi '^HTTP/1\.[01] 200'
  if [ \"\$expect_gzip\" = 'yes' ]; then
    printf '%s\n' \"\$headers\" | grep -qi '^Content-Encoding: gzip'
    printf '%s\n' \"\$headers\" | grep -qi '^Vary: Accept-Encoding'
  fi
  printf '%s\n' \"\$headers\" | grep -qi \"^Cache-Control: \${expected_cc}\$\"
  printf '%s\n' \"\$headers\" | grep -qi '^Content-Security-Policy:'
  printf '%s\n' \"\$headers\" | grep -qi '^X-Content-Type-Options: nosniff'
  printf '%s\n' \"\$headers\" | grep -qi '^X-Frame-Options: DENY'
  printf '%s\n' \"\$headers\" | grep -qi '^Referrer-Policy: strict-origin-when-cross-origin'
  printf '%s\n' \"\$headers\" | grep -qi '^Permissions-Policy:'
}

check_route '/' 'public, max-age=60, stale-while-revalidate=300'
check_route '/simulator' 'public, max-age=60, stale-while-revalidate=300'
check_route '/simulator/' 'public, max-age=60, stale-while-revalidate=300'
check_route '/insights' 'public, max-age=60, stale-while-revalidate=300'
check_route '/insights/' 'public, max-age=60, stale-while-revalidate=300'
check_route '/data/summary.json' 'public, max-age=30, stale-while-revalidate=120'
check_route '/data/live.json' 'public, max-age=30, stale-while-revalidate=120'
check_route '/data/history.json' 'public, max-age=3600, stale-while-revalidate=86400'
check_route '/data/models.json' 'public, max-age=3600, stale-while-revalidate=86400'
check_route '/data/traffic.json' 'public, max-age=60, stale-while-revalidate=300'
check_route '/llms.txt' 'public, max-age=300'
first_asset=\$(find /var/www/html/assets -maxdepth 1 -type f -name '*.js' | head -n 1 | xargs basename)
test -n \"\$first_asset\"
check_route \"/assets/\${first_asset}\" 'public, max-age=31536000, immutable'
check_route '/fonts/geist-latin-400-normal.woff2' 'public, max-age=31536000, immutable' 'no'

for vpath in /visitors /visitors/; do
  visitors_headers=\$(curl -sSI \"http://localhost:8000\${vpath}\" | tr -d '\r')
  printf '%s\n' \"\$visitors_headers\" | grep -qi '^HTTP/1\.[01] 301'
  printf '%s\n' \"\$visitors_headers\" | grep -qi '^Location: /insights\$'
done

www_headers=\$(curl -sSI -H 'Host: www.btcinsights.app' 'http://localhost:8000/simulator/' | tr -d '\r')
printf '%s\n' \"\$www_headers\" | grep -qi '^HTTP/1\.[01] 301'
printf '%s\n' \"\$www_headers\" | grep -qi '^Location: https://btcinsights.app/simulator/\$'

for errpath in /.env /.git /assets/nonexistent-audit-check.js; do
  err_headers=\$(curl -sSI \"http://localhost:8000\${errpath}\" | tr -d '\r')
  printf '%s\n' \"\$err_headers\" | grep -qiE '^HTTP/1\.[01] (403|404)'
  printf '%s\n' \"\$err_headers\" | grep -qi '^X-Content-Type-Options: nosniff'
  printf '%s\n' \"\$err_headers\" | grep -qi '^X-Frame-Options: DENY'
  ! printf '%s\n' \"\$err_headers\" | grep -qi '^Cache-Control:.*public'
done
echo 'origin http audit: ok'
"
