import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = fileURLToPath(new URL("..", import.meta.url));
const seedDir = join(rootDir, "data", "seed");
const COINMETRICS_BASE = (
  process.env.COINMETRICS_BASE_URL || "https://community-api.coinmetrics.io"
).replace(/\/+$/, "");

const PRE_SEED_VERIFIED_EOD_DATE = "2010-07-17";
// Verified Bitcoin mainnet chain height at 2010-07-17T23:59:59Z via mempool.space:
// block 68779 = 2010-07-17T23:39:30Z, block 68780 = 2010-07-18T00:30:48Z.
// Coin Metrics Jan 2009 BlkCnt sums 5 blocks too high (+5 offset on 2009-01-09),
// while daily BlkCnt from 2010-07-18 onward matches exact chain height with 0 drift.
const PRE_SEED_VERIFIED_EOD_HEIGHT = 68_779;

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

async function fetchGoldMap(nowMs = Date.now()) {
  const period1 = Math.floor(Date.parse("2010-07-01T00:00:00Z") / 1000);
  const period2 = Math.floor(nowMs / 1000) + 86_400;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/GC=F?period1=${period1}&period2=${period2}&interval=1d`;
  const payload = await fetchJson(url, { "User-Agent": "Mozilla/5.0" });
  const result = payload?.chart?.result?.[0];
  const timestamps = result?.timestamp;
  const closes = result?.indicators?.quote?.[0]?.close;
  const regularMarketTime = result?.meta?.regularMarketTime;
  if (!Array.isArray(timestamps) || !Array.isArray(closes)) {
    throw new Error("Unexpected Yahoo Finance GC=F response shape");
  }

  const nyDateFormatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
  });
  const nyWeekdayFormatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
  });
  const currentNyDate = nyDateFormatter.format(new Date(nowMs));

  const goldByDate = new Map();
  for (let i = 0; i < timestamps.length; i += 1) {
    const ts = timestamps[i];
    const close = closes[i];
    if (
      typeof ts !== "number" ||
      !Number.isFinite(ts) ||
      typeof close !== "number" ||
      !Number.isFinite(close) ||
      close <= 0
    ) {
      continue;
    }
    const barDateObj = new Date(ts * 1000);
    const date = nyDateFormatter.format(barDateObj);
    const weekday = nyWeekdayFormatter.format(barDateObj);
    // Exclude weekend Globex opens, today's unclosed NY intraday bar, and live regularMarketTime quotes < 6h old.
    if (weekday === "Sat" || weekday === "Sun") continue;
    if (date >= currentNyDate) continue;
    if (
      typeof regularMarketTime === "number" &&
      ts === regularMarketTime &&
      nowMs - ts * 1000 < 6 * 3_600_000
    ) {
      continue;
    }
    goldByDate.set(date, Number(close.toFixed(4)));
  }
  return goldByDate;
}

async function main() {
  mkdirSync(seedDir, { recursive: true });
  const nowMs = Date.now();
  const todayUtc = new Date(nowMs).toISOString().slice(0, 10);

  let cumulativeHeight = PRE_SEED_VERIFIED_EOD_HEIGHT;
  console.log(
    `Anchored pre-seed block height through ${PRE_SEED_VERIFIED_EOD_DATE}: ${cumulativeHeight}`,
  );

  console.log(
    "Fetching Coin Metrics PriceUSD,CapMVRVCur,BlkCnt,HashRate (2010-07-18..present)...",
  );
  const rawDaily = await fetchCoinMetricsSeries(
    "PriceUSD,CapMVRVCur,BlkCnt,HashRate",
    "2010-07-18",
  );

  rawDaily.sort((a, b) => toUtcDate(a.time).localeCompare(toUtcDate(b.time)));

  const btcSeed = [];
  let prevDate = null;
  for (const row of rawDaily) {
    const date = toUtcDate(row.time);
    if (date >= todayUtc) continue;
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

    const rawHashRate =
      row.HashRate != null && String(row.HashRate).trim() !== ""
        ? Number(row.HashRate)
        : null;
    const hashRate =
      rawHashRate !== null && Number.isFinite(rawHashRate) && rawHashRate > 0
        ? rawHashRate
        : null;

    btcSeed.push({
      date,
      priceUsd,
      mvrv,
      realizedPrice,
      blkCnt,
      blockHeight: cumulativeHeight,
      hashRate,
    });
    prevDate = date;
  }

  if (btcSeed.length < 5900) {
    throw new Error(`Unexpectedly short BTC seed length: ${btcSeed.length}`);
  }

  const preHalving4Row = btcSeed.find((r) => r.date === "2024-04-19");
  const halving4Row = btcSeed.find((r) => r.date === "2024-04-20");
  if (
    !preHalving4Row ||
    preHalving4Row.blockHeight >= 840_000 ||
    !halving4Row ||
    halving4Row.blockHeight < 840_000
  ) {
    throw new Error(
      `Halving 4 sanity check failed: 2024-04-19=${JSON.stringify(preHalving4Row)}, 2024-04-20=${JSON.stringify(halving4Row)}`,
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
  const goldByDate = await fetchGoldMap(nowMs);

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

function addDaysIso(isoDate, deltaDays) {
  const ms = Date.parse(`${isoDate}T00:00:00Z`) + deltaDays * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

function parseFredCsv(csv, lagDays) {
  const map = new Map();
  const lines = csv.trim().split(/\r?\n/);
  for (let i = 1; i < lines.length; i += 1) {
    const parts = lines[i].split(",");
    if (parts.length < 2) continue;
    const obsDate = parts[0].trim();
    const rawVal = parts[1].trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(obsDate)) continue;
    if (rawVal === "" || rawVal === ".") continue;
    const val = Number(rawVal);
    if (!Number.isFinite(val)) continue;
    map.set(addDaysIso(obsDate, lagDays), { obsDate, val });
  }
  return map;
}

async function fetchMacroSeed(btcSeed) {
  console.log("Fetching FRED WALCL, WTREGEN, RRPONTSYD, NFCI public CSVs...");
  const [walclCsv, wtregenCsv, rrpCsv, nfciCsv] = await Promise.all(
    ["WALCL", "WTREGEN", "RRPONTSYD", "NFCI"].map(async (id) => {
      const res = await fetch(
        `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}`,
      );
      if (!res.ok) throw new Error(`HTTP ${res.status} fetching FRED ${id}`);
      return res.text();
    }),
  );

  // Publication-lag shifts: WALCL/WTREGEN/RRPONTSYD (+1d), NFCI (+5d).
  const walcl = parseFredCsv(walclCsv, 1);
  const wtregen = parseFredCsv(wtregenCsv, 1);
  const rrp = parseFredCsv(rrpCsv, 1);
  const nfci = parseFredCsv(nfciCsv, 5);

  const latestAtOrBefore = (map, target) => {
    let bestD = null;
    let best = null;
    for (const [d, v] of map.entries()) {
      if (d <= target && (bestD === null || d > bestD)) {
        bestD = d;
        best = v;
      }
    }
    return best;
  };

  const endDate = btcSeed[btcSeed.length - 1].date;
  let curWalcl = latestAtOrBefore(walcl, "2009-07-01");
  let curWtregen = latestAtOrBefore(wtregen, "2009-07-01");
  let curRrp = { obsDate: "2009-07-01", val: 0 };
  let curNfci = latestAtOrBefore(nfci, "2009-07-01");
  if (!curWalcl || !curWtregen || !curNfci) {
    throw new Error("Missing baseline FRED observations on or before 2009-07-01");
  }

  const netLiqByDate = new Map();
  const fullByDate = new Map();
  let cur = "2009-07-01";
  while (cur <= endDate) {
    if (walcl.has(cur)) curWalcl = walcl.get(cur);
    if (wtregen.has(cur)) curWtregen = wtregen.get(cur);
    if (cur >= "2013-09-23" && rrp.has(cur)) curRrp = rrp.get(cur);
    if (nfci.has(cur)) curNfci = nfci.get(cur);

    const rrpBillions = cur < "2013-09-23" ? 0 : curRrp.val;
    const netLiqMillions = curWalcl.val - curWtregen.val - rrpBillions * 1000;
    netLiqByDate.set(cur, netLiqMillions);

    const priorNetLiq = netLiqByDate.get(addDaysIso(cur, -365));
    const netLiqYoYPct =
      priorNetLiq && priorNetLiq > 0
        ? ((netLiqMillions / priorNetLiq) - 1) * 100
        : null;

    fullByDate.set(cur, {
      date: cur,
      walclMillions: Number(curWalcl.val.toFixed(2)),
      wtregenMillions: Number(curWtregen.val.toFixed(2)),
      rrpBillions: Number(rrpBillions.toFixed(4)),
      netLiquidityMillions: Number(netLiqMillions.toFixed(2)),
      netLiquidityYoYPct:
        netLiqYoYPct !== null ? Number(netLiqYoYPct.toFixed(4)) : null,
      nfci: Number(curNfci.val.toFixed(4)),
      walclDate: curWalcl.obsDate,
      nfciDate: curNfci.obsDate,
    });
    cur = addDaysIso(cur, 1);
  }

  return btcSeed.map((r) => {
    const row = fullByDate.get(r.date);
    if (!row) throw new Error(`Missing aligned macro row for ${r.date}`);
    return row;
  });
}

async function fetchFundingSeed(btcSeed) {
  console.log("Fetching Deribit BTC-PERPETUAL hourly funding rate history (2019-present)...");
  const endYear = Number(btcSeed[btcSeed.length - 1].date.slice(0, 4));
  const tasks = [];
  for (let y = 2019; y <= endYear; y += 1) {
    const mStart = y === 2019 ? 4 : 1;
    for (let m = mStart; m <= 12; m += 1) {
      tasks.push([y, m]);
    }
  }

  const byDay = new Map();
  for (let i = 0; i < tasks.length; i += 4) {
    const batch = tasks.slice(i, i + 4);
    const results = await Promise.all(
      batch.map(async ([year, month]) => {
        const startStr = `${year}-${String(month).padStart(2, "0")}-01T00:00:00Z`;
        const nextYear = month === 12 ? year + 1 : year;
        const nextMonth = month === 12 ? 1 : month + 1;
        const endStr = `${nextYear}-${String(nextMonth).padStart(2, "0")}-01T00:00:00Z`;
        const url = `https://www.deribit.com/api/v2/public/get_funding_rate_history?instrument_name=BTC-PERPETUAL&start_timestamp=${Date.parse(startStr)}&end_timestamp=${Date.parse(endStr) - 1}`;
        const payload = await fetchJson(url);
        return Array.isArray(payload.result) ? payload.result : [];
      }),
    );
    for (const rows of results) {
      for (const r of rows) {
        if (
          typeof r.timestamp !== "number" ||
          typeof r.interest_1h !== "number" ||
          !Number.isFinite(r.interest_1h)
        ) {
          continue;
        }
        const day = new Date(r.timestamp).toISOString().slice(0, 10);
        const clamped1h = Math.max(-0.000625, Math.min(0.000625, r.interest_1h));
        let bucket = byDay.get(day);
        if (!bucket) {
          bucket = { sum1h: 0, count: 0 };
          byDay.set(day, bucket);
        }
        bucket.sum1h += clamped1h;
        bucket.count += 1;
      }
    }
    await sleep(150);
  }

  return btcSeed.map((r) => {
    const b = byDay.get(r.date);
    if (b && b.count >= 12) {
      const annPct = (b.sum1h / b.count) * 24 * 365 * 100;
      return {
        date: r.date,
        annualizedPct: Number(annPct.toFixed(4)),
        sampleHours: b.count,
        source: "deribit",
      };
    }
    return {
      date: r.date,
      annualizedPct: null,
      sampleHours: b ? b.count : 0,
      source: null,
    };
  });
}

  const macroSeed = await fetchMacroSeed(btcSeed);
  const fundingSeed = await fetchFundingSeed(btcSeed);

  const btcPath = join(seedDir, "btc-daily.json");
  const goldPath = join(seedDir, "gold-daily.json");
  const macroPath = join(seedDir, "macro-daily.json");
  const fundingPath = join(seedDir, "funding-daily.json");
  writeFileSync(btcPath, `${JSON.stringify(btcSeed)}\n`);
  writeFileSync(goldPath, `${JSON.stringify(goldSeed)}\n`);
  writeFileSync(macroPath, `${JSON.stringify(macroSeed)}\n`);
  writeFileSync(fundingPath, `${JSON.stringify(fundingSeed)}\n`);

  const hashFile = (p) =>
    createHash("sha256").update(readFileSync(p)).digest("hex");
  writeFileSync(
    join(seedDir, "SHA256SUMS"),
    [
      `${hashFile(btcPath)}  data/seed/btc-daily.json`,
      `${hashFile(goldPath)}  data/seed/gold-daily.json`,
      `${hashFile(macroPath)}  data/seed/macro-daily.json`,
      `${hashFile(fundingPath)}  data/seed/funding-daily.json`,
    ].join("\n") + "\n",
  );

  console.log(
    `Wrote ${btcSeed.length} BTC rows (${btcSeed[0].date}..${btcSeed[btcSeed.length - 1].date}), ${goldSeed.length} Gold rows (max fill=${maxFillDays}d), ${macroSeed.length} Macro rows, and ${fundingSeed.length} Funding rows.`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
