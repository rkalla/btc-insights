import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";

function read(path: string): string {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

const nginxConf = read("../deploy/nginx/btc-insights.conf");
const logFormatConf = read("../deploy/nginx/log-format.conf");
const autoUpgrades = read("../deploy/apt/20auto-upgrades");
const unattendedUpgrades = read("../deploy/apt/50unattended-upgrades");
const aptDailyOverride = read(
  "../deploy/systemd/apt-daily.timer.d-override.conf",
);
const aptDailyUpgradeOverride = read(
  "../deploy/systemd/apt-daily-upgrade.timer.d-override.conf",
);
const dailyService = read("../deploy/btc-insights-daily.service");
const dailyTimer = read("../deploy/btc-insights-daily.timer");
const liveService = read("../deploy/btc-insights-live.service");
const liveTimer = read("../deploy/btc-insights-live.timer");
const trafficService = read("../deploy/btc-insights-traffic.service");
const trafficTimer = read("../deploy/btc-insights-traffic.timer");
const deploySiteSh = read("../scripts/deploy-site.sh");
const deployJobSh = read("../scripts/deploy-job.sh");
const verifyHostSh = read("../scripts/verify-host.sh");
const deployDoc = read("../docs/deploy.md");

const templates = [
  nginxConf,
  logFormatConf,
  autoUpgrades,
  unattendedUpgrades,
  aptDailyOverride,
  aptDailyUpgradeOverride,
  dailyService,
  dailyTimer,
  liveService,
  liveTimer,
  trafficService,
  trafficTimer,
  deploySiteSh,
  deployJobSh,
  verifyHostSh,
];

test("Slice 0 and v2 deploy templates contain no hostnames, IPs, or secrets", () => {
  for (const source of templates) {
    assert.equal(/\.exe\.xyz\b/i.test(source), false);
    assert.equal(/\b\d{1,3}(?:\.\d{1,3}){3}\b/.test(source), false);
    assert.equal(/\$apr1\$|[A-Za-z0-9+/]{16,}==/.test(source), false);
    assert.equal(/(API_KEY|SECRET|PASSWORD|TOKEN)\s*=/.test(source), false);
  }
});

test("Slice 0 test does not invoke ssh or child_process", () => {
  const source = read("./deploy-v2.test.ts");
  assert.equal(source.includes("node:" + "child_process"), false);
  assert.equal(
    /\b(exec|execSync|spawn|spawnSync|execFile|execFileSync)\(/.test(source),
    false,
  );
});

test("nginx Slice 0 origin config hardens port 8000 static serving", () => {
  assert.equal(nginxConf.includes("listen 8000 default_server;"), true);
  assert.equal(nginxConf.includes("listen [::]:8000 default_server;"), true);
  assert.equal(nginxConf.includes("root /var/www/html;"), true);
  assert.equal(nginxConf.includes("sendfile on;"), true);
  assert.equal(nginxConf.includes("tcp_nopush on;"), true);
  assert.equal(
    nginxConf.includes("open_file_cache max=2000 inactive=60s;"),
    true,
  );
  assert.equal(nginxConf.includes("gzip_static on;"), true);
  assert.equal(nginxConf.includes("limit_req_zone"), true);
  assert.equal(
    nginxConf.includes(
      "limit_req_zone $btc_client_key zone=btc_data_req:10m rate=3r/s;",
    ),
    true,
  );
  assert.equal(nginxConf.includes("location /data/ {"), true);
  assert.equal(nginxConf.includes("location = /llms.txt {"), true);
  assert.equal(
    nginxConf.includes("limit_req zone=btc_data_req burst=5 nodelay;"),
    true,
  );
  assert.equal(nginxConf.includes("location ^~ /data/"), false);
  assert.equal(nginxConf.includes("limit_conn_zone"), true);
  assert.equal(nginxConf.includes("server_tokens off;"), true);
  assert.equal(nginxConf.includes("autoindex off;"), true);
  assert.equal(nginxConf.includes("location ~ /\\. {"), true);
  assert.equal(nginxConf.includes("deny all;"), true);
  assert.equal(
    nginxConf.includes("access_log /var/log/nginx/access.log btc_insights;"),
    true,
  );
  assert.equal(
    nginxConf.includes(
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'",
    ),
    true,
  );
  assert.equal(nginxConf.includes('X-Content-Type-Options "nosniff"'), true);
  assert.equal(nginxConf.includes('X-Frame-Options "DENY"'), true);
  assert.equal(
    nginxConf.includes('Referrer-Policy "strict-origin-when-cross-origin"'),
    true,
  );
  assert.equal(nginxConf.includes("Permissions-Policy"), true);
  assert.equal(nginxConf.includes("absolute_redirect off;"), true);
  assert.equal(nginxConf.includes("auth_basic"), false);
  assert.equal(nginxConf.includes("htpasswd"), false);
  assert.equal(nginxConf.includes("location = /visitors {"), true);
  assert.equal(nginxConf.includes("location ^~ /visitors/ {"), true);
  assert.equal(nginxConf.includes("return 301 /insights;"), true);
  assert.equal(nginxConf.includes("location = /simulator {"), true);
  assert.equal(
    nginxConf.includes("try_files /simulator/index.html =404;"),
    true,
  );
  assert.equal(nginxConf.includes("location = /insights {"), true);
  assert.equal(
    nginxConf.includes("/data/traffic.json") &&
      nginxConf.includes("public, max-age=60"),
    true,
  );
  assert.equal(
    nginxConf.includes("add_header Cache-Control $btc_cache_control;"),
    true,
  );
  assert.equal(
    nginxConf.includes("add_header Cache-Control $btc_cache_control always;"),
    false,
  );
  assert.equal(nginxConf.includes("server_name www.btcinsights.app;"), true);
  assert.equal(
    nginxConf.includes("return 301 https://btcinsights.app$request_uri;"),
    true,
  );
});

test("apt unattended-upgrades templates configure daily patching and 02:00 auto-reboot", () => {
  assert.equal(autoUpgrades.includes('APT::Periodic::Enable "1";'), true);
  assert.equal(
    autoUpgrades.includes('APT::Periodic::Update-Package-Lists "1";'),
    true,
  );
  assert.equal(
    autoUpgrades.includes('APT::Periodic::Unattended-Upgrade "1";'),
    true,
  );
  assert.equal(
    autoUpgrades.includes('APT::Periodic::AutocleanInterval "7";'),
    true,
  );

  assert.equal(
    unattendedUpgrades.includes('"${distro_id}:${distro_codename}";'),
    true,
  );
  assert.equal(
    unattendedUpgrades.includes('"${distro_id}:${distro_codename}-security";'),
    true,
  );
  assert.equal(
    unattendedUpgrades.includes('"${distro_id}:${distro_codename}-updates";'),
    true,
  );
  assert.equal(unattendedUpgrades.includes("deb.nodesource.com"), true);
  assert.equal(unattendedUpgrades.includes("nodistro"), true);
  assert.equal(
    unattendedUpgrades.includes(
      'Unattended-Upgrade::Remove-Unused-Dependencies "true";',
    ),
    true,
  );
  assert.equal(
    unattendedUpgrades.includes('Unattended-Upgrade::Automatic-Reboot "true";'),
    true,
  );
  assert.equal(
    unattendedUpgrades.includes(
      'Unattended-Upgrade::Automatic-Reboot-WithUsers "true";',
    ),
    true,
  );
  assert.equal(
    unattendedUpgrades.includes(
      'Unattended-Upgrade::Automatic-Reboot-Time "02:00";',
    ),
    true,
  );
});

test("systemd apt timer overrides schedule 01:30 and 01:45 before the 02:00 reboot window", () => {
  assert.equal(/^OnCalendar=$/m.test(aptDailyOverride), true);
  assert.equal(aptDailyOverride.includes("OnCalendar=*-*-* 01:30:00"), true);
  assert.equal(aptDailyOverride.includes("RandomizedDelaySec=10m"), true);

  assert.equal(/^OnCalendar=$/m.test(aptDailyUpgradeOverride), true);
  assert.equal(
    aptDailyUpgradeOverride.includes("OnCalendar=*-*-* 01:45:00"),
    true,
  );
  assert.equal(aptDailyUpgradeOverride.includes("RandomizedDelaySec=5m"), true);
});

test("v2 systemd service and timer units configure hardened unprivileged execution", () => {
  for (const svc of [dailyService, liveService, trafficService]) {
    assert.equal(svc.includes("User=exedev"), true);
    assert.equal(svc.includes("UMask=0027"), true);
    assert.equal(svc.includes("Restart=on-failure"), true);
    assert.equal(svc.includes("StartLimitBurst=2"), true);
    assert.equal(svc.includes("NoNewPrivileges=yes"), true);
    assert.equal(svc.includes("PrivateTmp=yes"), true);
    assert.equal(svc.includes("ProtectSystem=strict"), true);
    assert.equal(svc.includes("ReadWritePaths="), true);
    assert.equal(svc.includes("EnvironmentFile="), false);
  }
  assert.equal(dailyTimer.includes("OnCalendar=*-*-* 03:30:00 UTC"), true);
  assert.equal(dailyTimer.includes("OnCalendar=*-*-* 06:30:00 UTC"), true);
  assert.equal(dailyTimer.includes("OnCalendar=*-*-* 12:30:00 UTC"), true);
  assert.equal(dailyTimer.includes("OnCalendar=*-*-* 18:30:00 UTC"), true);
  assert.equal(dailyTimer.includes("00:15:00 UTC"), false);
  assert.equal(liveTimer.includes("OnUnitActiveSec=3min"), true);
  assert.equal(trafficTimer.includes("OnUnitActiveSec=5min"), true);
});

test("docs/deploy.md documents the Slice 0 v2 host baseline", () => {
  assert.equal(
    deployDoc.includes("## v2 Pre-Stage Host Baseline (Slice 0)"),
    true,
  );
  assert.equal(deployDoc.includes("deploy/nginx/btc-insights.conf"), true);
  assert.equal(deployDoc.includes("deploy/apt/20auto-upgrades"), true);
  assert.equal(deployDoc.includes("deploy/apt/50unattended-upgrades"), true);
  assert.equal(
    deployDoc.includes("deploy/systemd/apt-daily.timer.d-override.conf"),
    true,
  );
  assert.equal(
    deployDoc.includes("deploy/systemd/apt-daily-upgrade.timer.d-override.conf"),
    true,
  );
});

test("deploy and host verification scripts enforce read-only permissions, timers, caching, and dotfile denial", () => {
  assert.equal(deploySiteSh.includes("--delay-updates --delete-after"), true);
  assert.equal(deploySiteSh.includes("--exclude data/"), true);
  assert.equal(deploySiteSh.includes("--chmod=D2750,F640"), true);
  assert.equal(deploySiteSh.includes("chmod 2750"), true);
  assert.equal(deploySiteSh.includes("chmod 640"), true);
  assert.equal(deploySiteSh.includes("systemctl reload nginx"), true);
  assert.equal(deploySiteSh.includes("dist/simulator/index.html"), true);
  assert.equal(deploySiteSh.includes("/var/www/html/simulator/index.html"), true);
  assert.equal(deploySiteSh.includes("echo locked"), true);

  assert.equal(deployJobSh.includes("--exclude .env"), true);
  assert.equal(deployJobSh.includes("rm -f"), true);
  assert.equal(deployJobSh.includes("job/run.mjs"), true);
  assert.equal(deployJobSh.includes("job/traffic.mjs"), true);
  assert.equal(deployJobSh.includes("sha256sum -c data/seed/SHA256SUMS"), true);

  assert.equal(verifyHostSh.includes("/var/www/html/simulator/index.html"), true);
  assert.equal(verifyHostSh.includes("check_route '/simulator'"), true);
  assert.equal(verifyHostSh.includes("check_route '/simulator/'"), true);
  assert.equal(verifyHostSh.includes("btc-insights-live.timer"), true);
  assert.equal(verifyHostSh.includes("btc-insights-daily.timer"), true);
  assert.equal(verifyHostSh.includes("btc-insights-traffic.timer"), true);
  assert.equal(verifyHostSh.includes("sudo nginx -t"), true);
  assert.equal(verifyHostSh.includes("Content-Encoding: gzip"), true);
  assert.equal(
    verifyHostSh.includes("public, max-age=31536000, immutable"),
    true,
  );
  assert.equal(verifyHostSh.includes("/.env /.git"), true);
  assert.equal(verifyHostSh.includes("! test -e"), true);
  assert.equal(verifyHostSh.includes("containerd.service"), true);
  assert.equal(verifyHostSh.includes("Host: www.btcinsights.app"), true);
  assert.equal(verifyHostSh.includes("Cache-Control:.*public"), true);
});
