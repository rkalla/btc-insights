import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = fileURLToPath(new URL("..", import.meta.url));
const seedDir = join(rootDir, "data", "seed");
const COINMETRICS_BASE = (
  process.env.COINMETRICS_BASE_URL || "https://community-api.coinmetrics.io"
).replace(/\/+$/, "");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchJson(url, headers = {}) {
  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      ...headers,
    },
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} fetching ${url}`);
  }
  return response.json();
}

async function fetchCoinMetricsSeries(metrics, startTime, endTime) {
  const rows = [];
  const params = new URLSearchParams({
    assets: "btc",
    metrics,
    start_time: startTime,
    page_size: "10000",
  });
  if (endTime) params.set("end_time", endTime);

  let nextUrl = `${COINMETRICS_BASE}/v4/timeseries/asset-metrics?${params.toString()}`;
  let page = 0;

  while (nextUrl) {
    if (page > 0) await sleep(650);
    const payload = await fetchJson(nextUrl);
    if (!Array.isArray(payload.data)) {
      throw new Error(`Unexpected Coin Metrics response shape for ${metrics}`);
    }
    rows.push(...payload.data);
    nextUrl = payload.next_page_url || null;
    page += 1;
  }

  return rows;
}

function toUtcDate(timeStr) {
  return String(timeStr).slice(0, 10);
}

function diffDays(laterDate, earlierDate) {
  const a = Date.parse(`${laterDate}T00:00:00Z`);
  const b = Date.parse(`${earlierDate}T00:00:00Z`);
  return Math.round((a - b) / 86_400_000);
}

async function fetchGoldMap() {
  const period1 = Math.floor(Date.parse("2010-07-01T00:00:00Z") / 1000);
  const period2 = Math.floor(Date.now() / 1000) + 86_400;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/GC=F?period1=${period1}&period2=${period2}&interval=1d`;
  const payload = await fetchJson(url, { "User-Agent": "Mozilla/5.0" });
  const result = payload?.chart?.result?.[0];
  const timestamps = result?.timestamp;
  const closes = result?.indicators?.quote?.[0]?.close;
  if (!Array.isArray(timestamps) || !Array.isArray(closes)) {
    throw new Error("Unexpected Yahoo Finance GC=F response shape");
  }

  const nyFormatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
  });

  const goldByDate = new Map();
  for (let i = 0; i < timestamps.length; i += 1) {
    const close = closes[i];
    if (typeof close !== "number" || !Number.isFinite(close) || close <= 0) {
      continue;
    }
    const date = nyFormatter.format(new Date(timestamps[i] * 1000));
    goldByDate.set(date, Number(close.toFixed(4)));
  }
  return goldByDate;
}

async function main() {
  mkdirSync(seedDir, { recursive: true });

  console.log("Fetching pre-seed Coin Metrics BlkCnt (2009-01-03..2010-07-17)...");
  const preSeedRows = await fetchCoinMetricsSeries(
    "BlkCnt",
    "2009-01-03",
    "2010-07-17",
  );
  let cumulativeHeight = 0;
  for (const row of preSeedRows) {
    const blkCnt = Number(row.BlkCnt ?? 0);
    if (!Number.isFinite(blkCnt) || blkCnt < 0) {
      throw new Error(`Invalid pre-seed BlkCnt on ${row.time}: ${row.BlkCnt}`);
    }
    cumulativeHeight += Math.round(blkCnt);
  }
  console.log(
    `Pre-seed blocks (through 2010-07-17): ${cumulativeHeight} across ${preSeedRows.length} days`,
  );

  await sleep(650);
  console.log(
    "Fetching Coin Metrics PriceUSD,CapMVRVCur,BlkCnt (2010-07-18..present)...",
  );
  const rawDaily = await fetchCoinMetricsSeries(
    "PriceUSD,CapMVRVCur,BlkCnt",
    "2010-07-18",
  );

  rawDaily.sort((a, b) => toUtcDate(a.time).localeCompare(toUtcDate(b.time)));

  const btcSeed = [];
  let prevDate = null;
  for (const row of rawDaily) {
    const date = toUtcDate(row.time);
    if (date === prevDate) continue;
    if (prevDate && diffDays(date, prevDate) !== 1) {
      throw new Error(`Non-consecutive BTC date: ${prevDate} -> ${date}`);
    }

    const priceUsd = Number(row.PriceUSD);
    if (!Number.isFinite(priceUsd) || priceUsd <= 0) {
      throw new Error(`Invalid PriceUSD on ${date}: ${row.PriceUSD}`);
    }

    const rawMvrv = row.CapMVRVCur != null ? Number(row.CapMVRVCur) : null;
    const mvrv =
      rawMvrv !== null && Number.isFinite(rawMvrv) && rawMvrv > 0
        ? rawMvrv
        : null;
    const realizedPrice = mvrv !== null ? priceUsd / mvrv : null;

    const blkCnt = Math.round(Number(row.BlkCnt ?? 0));
    if (!Number.isFinite(blkCnt) || blkCnt < 0) {
      throw new Error(`Invalid BlkCnt on ${date}: ${row.BlkCnt}`);
    }
    cumulativeHeight += blkCnt;

    btcSeed.push({
      date,
      priceUsd,
      mvrv,
      realizedPrice,
      blkCnt,
      blockHeight: cumulativeHeight,
    });
    prevDate = date;
  }

  if (btcSeed.length < 5900) {
    throw new Error(`Unexpectedly short BTC seed length: ${btcSeed.length}`);
  }

  const halving4Row = btcSeed.find((r) => r.date === "2024-04-20");
  if (!halving4Row || halving4Row.blockHeight < 840_000) {
    throw new Error(
      `Halving 4 sanity check failed: ${JSON.stringify(halving4Row)}`,
    );
  }

  try {
    const tipText = await (
      await fetch("https://mempool.space/api/blocks/tip/height")
    ).text();
    const liveTip = Number(tipText.trim());
    const lastSeed = btcSeed[btcSeed.length - 1];
    const delta = liveTip - lastSeed.blockHeight;
    console.log(
      `Latest seed row ${lastSeed.date}: blockHeight=${lastSeed.blockHeight}, mempool tip=${liveTip} (delta=${delta})`,
    );
    if (delta < -50 || delta > 1000) {
      throw new Error(
        `Cumulative blockHeight (${lastSeed.blockHeight}) diverged unexpectedly from mempool tip (${liveTip})`,
      );
    }
  } catch (err) {
    console.warn(`Warning during mempool.space tip cross-check: ${err.message}`);
  }

  console.log("Fetching Yahoo Finance COMEX GC=F daily gold closes...");
  const goldByDate = await fetchGoldMap();

  // Seed initial gold close on or before 2010-07-18
  const seedStart = btcSeed[0].date;
  let lastGoldClose = null;
  let lastGoldDate = null;
  const sortedGoldDates = [...goldByDate.keys()].sort();
  for (const gd of sortedGoldDates) {
    if (gd <= seedStart) {
      lastGoldClose = goldByDate.get(gd);
      lastGoldDate = gd;
    } else {
      break;
    }
  }
  if (lastGoldClose === null || lastGoldDate === null) {
    throw new Error(`No COMEX gold close available on or before ${seedStart}`);
  }

  const goldSeed = [];
  let maxFillDays = 0;
  for (const btcRow of btcSeed) {
    const date = btcRow.date;
    const direct = goldByDate.get(date);
    let filled = false;
    if (direct !== undefined) {
      lastGoldClose = direct;
      lastGoldDate = date;
    } else {
      filled = true;
    }
    const lag = diffDays(date, lastGoldDate);
    if (lag > 10) {
      throw new Error(
        `Gold forward-fill exceeded 10 days on ${date} (last close ${lastGoldDate}, lag=${lag})`,
      );
    }
    if (lag > maxFillDays) maxFillDays = lag;
    goldSeed.push({
      date,
      closeUsd: lastGoldClose,
      filled,
      sourceDate: lastGoldDate,
    });
  }

  const btcPath = join(seedDir, "btc-daily.json");
  const goldPath = join(seedDir, "gold-daily.json");
  writeFileSync(btcPath, `${JSON.stringify(btcSeed)}\n`);
  writeFileSync(goldPath, `${JSON.stringify(goldSeed)}\n`);

  const btcSha = createHash("sha256")
    .update(readFileSync(btcPath))
    .digest("hex");
  const goldSha = createHash("sha256")
    .update(readFileSync(goldPath))
    .digest("hex");
  writeFileSync(
    join(seedDir, "SHA256SUMS"),
    `${btcSha}  data/seed/btc-daily.json\n${goldSha}  data/seed/gold-daily.json\n`,
  );

  console.log(
    `Wrote ${btcSeed.length} BTC rows (${btcSeed[0].date}..${btcSeed[btcSeed.length - 1].date}) and ${goldSeed.length} Gold rows (max fill=${maxFillDays}d).`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
