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
echo 'docker: inactive'

echo '--- permissions & data files ---'
stat -c '%a %U:%G' /var/www/html | grep -qx '2750 ${DEPLOY_USER}:www-data'
stat -c '%a %U:%G' /var/www/html/data | grep -qx '2750 ${DEPLOY_USER}:www-data'
test -z \"\$(find /var/www/html -name '.*')\"
for f in \
  /var/www/html/index.html \
  /var/www/html/index.html.gz \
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
sudo -u www-data test ! -w /var/www/html/data
echo 'locked'

stat -c '%a %U:%G' '/home/${DEPLOY_USER}/btc-insights' | grep -qx '700 ${DEPLOY_USER}:${DEPLOY_USER}'
stat -c '%a %U:%G' '/home/${DEPLOY_USER}/btc-insights/.env' | grep -qx '600 ${DEPLOY_USER}:${DEPLOY_USER}'
echo 'secrets & job dirs: ok'

echo '--- origin http caching, gzip & security headers ---'
check_route() {
  route=\"\$1\"
  expected_cc=\"\$2\"
  headers=\$(curl -sSI -H 'Accept-Encoding: gzip' \"http://localhost:8000\${route}\" | tr -d '\r')
  printf '%s\n' \"\$headers\" | grep -qi '^HTTP/1\.[01] 200'
  printf '%s\n' \"\$headers\" | grep -qi '^Content-Encoding: gzip'
  printf '%s\n' \"\$headers\" | grep -qi \"^Cache-Control: \${expected_cc}\$\"
  printf '%s\n' \"\$headers\" | grep -qi '^Content-Security-Policy:'
  printf '%s\n' \"\$headers\" | grep -qi '^X-Content-Type-Options: nosniff'
  printf '%s\n' \"\$headers\" | grep -qi '^X-Frame-Options: DENY'
}

check_route '/' 'public, max-age=60, stale-while-revalidate=300'
check_route '/insights' 'public, max-age=60, stale-while-revalidate=300'
check_route '/data/summary.json' 'public, max-age=30, stale-while-revalidate=120'
check_route '/data/live.json' 'public, max-age=30, stale-while-revalidate=120'
check_route '/data/history.json' 'public, max-age=3600, stale-while-revalidate=86400'
check_route '/data/models.json' 'public, max-age=3600, stale-while-revalidate=86400'
check_route '/data/traffic.json' 'public, max-age=60, stale-while-revalidate=300'
check_route '/llms.txt' 'public, max-age=300'
first_asset=\$(find /var/www/html/assets -maxdepth 1 -type f -name '*.js' | head -n 1 | xargs basename)
test -n \"\$first_asset\"
check_route \"/assets/\${first_asset}\" 'public, max-age=31536000, immutable'

visitors_headers=\$(curl -sSI 'http://localhost:8000/visitors/' | tr -d '\r')
printf '%s\n' \"\$visitors_headers\" | grep -qi '^HTTP/1\.[01] 301'
printf '%s\n' \"\$visitors_headers\" | grep -qi '^Location: /insights\$'

for dotpath in /.env /.git; do
  code=\$(curl -s -o /dev/null -w '%{http_code}' \"http://localhost:8000\${dotpath}\")
  test \"\$code\" = '403' -o \"\$code\" = '404'
done
echo 'origin http audit: ok'
"
