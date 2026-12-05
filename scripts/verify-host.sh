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

echo '--- services ---'
systemctl is-active --quiet nginx
echo 'nginx: active'
systemctl is-enabled --quiet apt-daily.timer
systemctl is-enabled --quiet apt-daily-upgrade.timer
test -f /etc/apt/apt.conf.d/20auto-upgrades
test -f /etc/apt/apt.conf.d/50unattended-upgrades
echo 'unattended-upgrades timers & config: ok'
! systemctl is-active --quiet docker.service
! systemctl is-active --quiet docker.socket
echo 'docker: inactive'

echo '--- permissions ---'
stat -c '%a %U:%G' /var/www/html | grep -qx '2750 ${DEPLOY_USER}:www-data'
stat -c '%a %U:%G' /var/www/html/data | grep -qx '2750 ${DEPLOY_USER}:www-data'
sudo -u www-data test -r /var/www/html/index.html
sudo -u www-data test ! -w /var/www/html
sudo -u www-data test ! -w /var/www/html/index.html
echo 'locked'

stat -c '%a %U:%G' '/home/${DEPLOY_USER}/btc-insights' | grep -qx '700 ${DEPLOY_USER}:${DEPLOY_USER}'
stat -c '%a %U:%G' '/home/${DEPLOY_USER}/btc-insights/.env' | grep -qx '600 ${DEPLOY_USER}:${DEPLOY_USER}'
echo 'secrets & job dirs: ok'
"
