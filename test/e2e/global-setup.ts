import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDailyArtifacts } from "../../worker/daily.ts";
import { loadSeedDataset } from "../../worker/run.ts";
import { rollupNginxLogs } from "../../worker/traffic.ts";

const rootDir = fileURLToPath(new URL("../..", import.meta.url));
const distDir = resolve(rootDir, "dist");
const dataDir = resolve(distDir, "data");

function buildFixtureTrafficLogs(now: Date): string {
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const formatStamp = (d: Date): string => {
    const dd = String(d.getUTCDate()).padStart(2, "0");
    const mon = months[d.getUTCMonth()];
    const yyyy = d.getUTCFullYear();
    const hh = String(d.getUTCHours()).padStart(2, "0");
    const mm = String(d.getUTCMinutes()).padStart(2, "0");
    const ss = String(d.getUTCSeconds()).padStart(2, "0");
    return `${dd}/${mon}/${yyyy}:${hh}:${mm}:${ss} +0000`;
  };

  const lines: string[] = [];
  const humanUa =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";

  // 35 days of daily history + last 24h hourly detail
  for (let dayOffset = 35; dayOffset >= 1; dayOffset -= 1) {
    const dayDate = new Date(now.getTime() - dayOffset * 86_400_000);
    const stamp = formatStamp(dayDate);
    lines.push(
      `127.0.0.1 - - [${stamp}] "GET / HTTP/1.1" 200 4096 "https://x.com/bitcoin/status/${dayOffset}" "${humanUa}" "203.0.113.${10 + (dayOffset % 40)}" "btcinsights.app"`,
    );
    lines.push(
      `127.0.0.1 - - [${stamp}] "GET /data/live.json HTTP/1.1" 200 1800 "-" "${humanUa}" "203.0.113.${10 + (dayOffset % 40)}" "btcinsights.app"`,
    );
    lines.push(
      `127.0.0.1 - - [${stamp}] "GET / HTTP/1.1" 200 4096 "-" "Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)" "192.0.2.10" "btcinsights.app"`,
    );
    lines.push(
      `127.0.0.1 - - [${stamp}] "GET /.env HTTP/1.1" 403 162 "-" "curl/8.5.0" "192.0.2.99" "btcinsights.app"`,
    );
  }

  for (let hourOffset = 23; hourOffset >= 0; hourOffset -= 1) {
    const hDate = new Date(now.getTime() - hourOffset * 3_600_000);
    const stamp = formatStamp(hDate);
    const ipOctet = 100 + (hourOffset % 12);
    const ref =
      hourOffset % 3 === 0
        ? "https://github.com/rkalla/btc-insights"
        : hourOffset % 3 === 1
          ? "https://www.google.com/search?q=btc+insights"
          : "-";
    lines.push(
      `127.0.0.1 - - [${stamp}] "GET / HTTP/1.1" 200 4096 "${ref}" "${humanUa}" "203.0.113.${ipOctet}" "btcinsights.app"`,
    );
    lines.push(
      `127.0.0.1 - - [${stamp}] "GET /insights/ HTTP/1.1" 200 3200 "https://btcinsights.app/" "${humanUa}" "203.0.113.${ipOctet}" "btcinsights.app"`,
    );
    lines.push(
      `127.0.0.1 - - [${stamp}] "GET /simulator/ HTTP/1.1" 200 3400 "https://btcinsights.app/" "${humanUa}" "203.0.113.${ipOctet}" "btcinsights.app"`,
    );
    lines.push(
      `127.0.0.1 - - [${stamp}] "GET /data/live.json HTTP/1.1" 200 1800 "-" "${humanUa}" "203.0.113.${ipOctet}" "btcinsights.app"`,
    );
    lines.push(
      `127.0.0.1 - - [${stamp}] "GET /data/summary.json HTTP/1.1" 200 900 "-" "curl/8.5.0" "198.51.100.20" "btcinsights.app"`,
    );
    if (hourOffset % 2 === 0) {
      lines.push(
        `127.0.0.1 - - [${stamp}] "GET /llms.txt HTTP/1.1" 200 1500 "-" "ClaudeBot/1.0" "198.51.100.21" "btcinsights.app"`,
      );
      lines.push(
        `127.0.0.1 - - [${stamp}] "GET / HTTP/1.1" 200 4096 "-" "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" "198.51.100.22" "btcinsights.app"`,
      );
    }
    if (hourOffset % 4 === 0) {
      lines.push(
        `127.0.0.1 - - [${stamp}] "GET /wp-login.php HTTP/1.1" 404 162 "-" "Mozilla/5.0" "192.0.2.77" "btcinsights.app"`,
      );
      lines.push(
        `127.0.0.1 - - [${stamp}] "GET /visitors/ HTTP/1.1" 301 162 "-" "${humanUa}" "203.0.113.${ipOctet}" "btcinsights.app"`,
      );
    }
  }

  return lines.join("\n");
}

export default async function globalSetup(): Promise<void> {
  if (
    !existsSync(resolve(distDir, "index.html")) ||
    !existsSync(resolve(distDir, "simulator", "index.html")) ||
    !existsSync(resolve(distDir, "insights", "index.html"))
  ) {
    throw new Error(
      "Missing dist/ HTML entrypoints. Run `npm run build` before `npm run test:e2e`.",
    );
  }

  const seed = loadSeedDataset();
  const now = new Date();
  const nowIso = now.toISOString();
  const built = buildDailyArtifacts(
    seed.btc,
    seed.gold,
    seed.macro,
    seed.funding,
    nowIso,
  );

  const live = {
    ...built.initialLive,
    generatedAt: nowIso,
    asOf: {
      ...built.initialLive.asOf,
      btcSpot: nowIso,
      blockHeight: nowIso,
    },
    spot: {
      ...built.initialLive.spot,
      stale: false,
    },
  };

  const traffic = rollupNginxLogs(buildFixtureTrafficLogs(now), now);

  mkdirSync(dataDir, { recursive: true });
  writeFileSync(
    resolve(dataDir, "history.json"),
    JSON.stringify(built.history),
  );
  writeFileSync(resolve(dataDir, "models.json"), JSON.stringify(built.models));
  writeFileSync(resolve(dataDir, "live.json"), JSON.stringify(live));
  writeFileSync(
    resolve(dataDir, "summary.json"),
    JSON.stringify(built.initialSummary),
  );
  writeFileSync(resolve(dataDir, "traffic.json"), JSON.stringify(traffic));
}
