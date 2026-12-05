import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, test } from "vitest";
import { addDays } from "../shared/math.ts";
import type {
  HistoryDocument,
  LiveDocument,
  ModelsDocument,
  SummaryDocument,
} from "../shared/types.ts";
import {
  DAILY_SNAPSHOT_VERSION,
  mergeDailyRows,
  runDailyWorker,
  type PersistedDailyRows,
} from "../worker/daily.ts";
import { isValidDailySnapshot, runLiveWorker } from "../worker/live.ts";
import { loadSeedDataset } from "../worker/run.ts";
import {
  LockContentionError,
  fetchCoinMetricsDailySince,
  fetchLiveBtcSpot,
  fetchLiveGoldQuote,
  fetchYahooGoldDailySince,
  withLockfile,
} from "../worker/vendors.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("Resilient Node 24 Worker & Vendor Failover", () => {
  const noSleep = async () => {};

  test("Coinbase outage falls back cleanly to Kraken", async () => {
    const calledUrls: string[] = [];
    const fetchMock: typeof fetch = async (input) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes("coinbase.com")) {
        return jsonResponse({ message: "unavailable" }, 503);
      }
      if (url.includes("kraken.com")) {
        return jsonResponse({
          error: [],
          result: { XXBTZUSD: { c: ["43123.50", "0.1"], o: "44000.00" } },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const quote = await fetchLiveBtcSpot(
      {},
      { fetchImpl: fetchMock, sleepImpl: noSleep, maxRetries: 1 },
    );

    assert.equal(quote.source, "kraken");
    assert.equal(quote.priceUsd, 43_123.5);
    assert.ok(calledUrls.some((u) => u.includes("coinbase.com")));
    assert.ok(calledUrls.some((u) => u.includes("kraken.com")));
  });

  test("Coinbase + Kraken outage falls back to CoinGecko with optional API key", async () => {
    let sawCgKey = "";
    const fetchMock: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("coinbase.com") || url.includes("kraken.com")) {
        return new Response("down", { status: 502 });
      }
      if (url.includes("coingecko.com")) {
        const headers = new Headers(init?.headers);
        sawCgKey = headers.get("x-cg-demo-api-key") ?? "";
        return jsonResponse({
          bitcoin: { usd: 42_888, usd_24h_change: -4.2 },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const quote = await fetchLiveBtcSpot(
      { coinGeckoApiKey: "demo-test-key" },
      { fetchImpl: fetchMock, sleepImpl: noSleep, maxRetries: 0 },
    );

    assert.equal(quote.source, "coingecko");
    assert.equal(quote.priceUsd, 42_888);
    assert.equal(quote.change24hPct, -4.2);
    assert.equal(sawCgKey, "demo-test-key");
  });

  test("daily --seed-only produces validated JSON, .gz companions, llms.txt, and 0640 permissions", async () => {
    const root = makeTempDir("btc-worker-daily-");
    const dataDir = join(root, "data");
    const stateDir = join(root, "state");

    const res = await runDailyWorker(
      { mode: "daily", seedOnly: true, dataDir, stateDir },
      { siteDir: root, nowIso: "2026-12-05T12:00:00.000Z" },
    );

    assert.ok(res.rowCount >= 5980);
    assert.equal(res.appendedCount, 0);

    for (const file of [
      join(dataDir, "history.json"),
      join(dataDir, "models.json"),
      join(dataDir, "live.json"),
      join(dataDir, "summary.json"),
      join(root, "llms.txt"),
    ]) {
      assert.equal(existsSync(file), true, `Missing ${file}`);
      assert.equal(existsSync(`${file}.gz`), true, `Missing ${file}.gz`);

      const mode = statSync(file).mode & 0o777;
      assert.equal(mode, 0o640, `Expected 0640 on ${file}, got ${mode.toString(8)}`);

      const raw = readFileSync(file);
      const gunzipped = gunzipSync(readFileSync(`${file}.gz`));
      assert.deepEqual(gunzipped, raw);
    }

    const history = JSON.parse(
      readFileSync(join(dataDir, "history.json"), "utf8"),
    ) as HistoryDocument;
    const models = JSON.parse(
      readFileSync(join(dataDir, "models.json"), "utf8"),
    ) as ModelsDocument;
    const live = JSON.parse(
      readFileSync(join(dataDir, "live.json"), "utf8"),
    ) as LiveDocument;
    const summaryRaw = readFileSync(join(dataDir, "summary.json"), "utf8");
    const summary = JSON.parse(summaryRaw) as SummaryDocument;

    assert.equal(history.schemaVersion, 2);
    assert.equal(models.schemaVersion, 2);
    assert.equal(live.schemaVersion, 2);
    assert.equal(summary.schemaVersion, 2);
    assert.ok(summaryRaw.length < 2048, `Expected compact summary.json, got ${summaryRaw.length}B`);
    assert.equal(models.projections2027To2040.length, 168);
  });

  test("full live vendor failure exits cleanly without corrupting existing live.json & summary.json", async () => {
    const root = makeTempDir("btc-worker-outage-");
    const dataDir = join(root, "data");
    const stateDir = join(root, "state");

    await runDailyWorker(
      { mode: "daily", seedOnly: true, dataDir, stateDir },
      { siteDir: root, nowIso: "2026-12-05T12:00:00.000Z" },
    );

    const beforeLive = readFileSync(join(dataDir, "live.json"), "utf8");
    const beforeSummary = readFileSync(join(dataDir, "summary.json"), "utf8");

    const failingFetch: typeof fetch = async () => {
      throw new Error("simulated network outage");
    };

    const outageResult = await runLiveWorker(
      { mode: "live", seedOnly: false, dataDir, stateDir },
      {
        vendorDeps: { fetchImpl: failingFetch, sleepImpl: noSleep, maxRetries: 0 },
        env: { goldQuoteUrl: "https://example.invalid/gold" },
        nowIso: "2026-12-05T12:05:00.000Z",
      },
    );

    assert.equal(outageResult.status, "preserved-on-outage");
    assert.equal(readFileSync(join(dataDir, "live.json"), "utf8"), beforeLive);
    assert.equal(readFileSync(join(dataDir, "summary.json"), "utf8"), beforeSummary);
  });

  test("lockfile blocks concurrent runs and cleans up on completion", async () => {
    const stateDir = makeTempDir("btc-worker-lock-");
    writeFileSync(join(stateDir, "live.lock"), "999999 2026-12-05T12:00:00.000Z\n");

    await assert.rejects(
      () => withLockfile(stateDir, "live", async () => "ok"),
      LockContentionError,
    );
  });

  test("withLockfile reclaims stale dead-PID lock but refuses to steal stale live-PID lock", async () => {
    const stateDir = makeTempDir("btc-worker-stale-lock-");
    const lockPath = join(stateDir, "live.lock");
    const twentyMinsAgo = new Date(Date.now() - 20 * 60_000);

    // Stale lock owned by live process (current PID) must NOT be stolen.
    writeFileSync(lockPath, `${process.pid} live-token 2026-12-05T11:00:00.000Z\n`);
    utimesSync(lockPath, twentyMinsAgo, twentyMinsAgo);
    await assert.rejects(
      () => withLockfile(stateDir, "live", async () => "should-not-run"),
      LockContentionError,
    );

    // Stale lock owned by dead PID must be reclaimed cleanly and removed on exit.
    writeFileSync(lockPath, "999999 dead-token 2026-12-05T11:00:00.000Z\n");
    utimesSync(lockPath, twentyMinsAgo, twentyMinsAgo);
    const result = await withLockfile(stateDir, "live", async () => "reclaimed");
    assert.equal(result, "reclaimed");
    assert.equal(existsSync(lockPath), false);
  });

  test("HTTP 404 responses fail fast without retrying or sleeping (4 calls instead of 12)", async () => {
    let fetchCalls = 0;
    let sleepCalls = 0;
    const fetchMock: typeof fetch = async () => {
      fetchCalls += 1;
      return new Response("not found", { status: 404 });
    };
    const spySleep = async () => {
      sleepCalls += 1;
    };

    await assert.rejects(
      () =>
        fetchLiveBtcSpot(
          {},
          { fetchImpl: fetchMock, sleepImpl: spySleep, maxRetries: 2 },
        ),
      /All BTC spot vendors failed/,
    );

    // 4 endpoints total: Coinbase stats, Coinbase ticker, Kraken, CoinGecko.
    assert.equal(fetchCalls, 4);
    assert.equal(sleepCalls, 0);
  });

  test("fetchCoinMetricsDailySince skips malformed BlkCnt rows so blockHeight never becomes NaN", async () => {
    const fetchMock: typeof fetch = async () =>
      jsonResponse({
        data: [
          {
            time: "2026-12-05T00:00:00.000000000Z",
            PriceUSD: "46000.5",
            CapMVRVCur: "0.92",
            BlkCnt: "145",
          },
          {
            time: "2026-12-06T00:00:00.000000000Z",
            PriceUSD: "46500.0",
            CapMVRVCur: "0.93",
            BlkCnt: "NaN",
          },
          {
            time: "2026-12-07T00:00:00.000000000Z",
            PriceUSD: "47000.0",
            CapMVRVCur: "0.94",
            BlkCnt: null,
          },
          {
            time: "2026-12-08T00:00:00.000000000Z",
            PriceUSD: "47500.0",
            CapMVRVCur: "0.95",
            BlkCnt: -5,
          },
          {
            time: "2026-12-09T00:00:00.000000000Z",
            PriceUSD: "48000.0",
            CapMVRVCur: "0.96",
            BlkCnt: "142",
          },
        ],
      });

    const bars = await fetchCoinMetricsDailySince(
      "2026-12-05",
      {},
      { fetchImpl: fetchMock, sleepImpl: noSleep, maxRetries: 0 },
    );

    assert.equal(bars.length, 2);
    assert.equal(bars[0].date, "2026-12-05");
    assert.equal(bars[0].blkCnt, 145);
    assert.equal(bars[1].date, "2026-12-09");
    assert.equal(bars[1].blkCnt, 142);
    for (const bar of bars) {
      assert.ok(Number.isFinite(bar.blkCnt) && bar.blkCnt >= 0);
    }
  });

  test("fetchLiveGoldQuote rejects values >= 100_000 and respects nowIso", async () => {
    const bogusFetch: typeof fetch = async () =>
      jsonResponse({ price: 1_733_400_000 });
    await assert.rejects(
      () =>
        fetchLiveGoldQuote(
          { goldQuoteUrl: "https://example.invalid/gold" },
          { fetchImpl: bogusFetch, sleepImpl: noSleep, maxRetries: 0 },
        ),
      /Could not extract valid gold price/,
    );

    const okFetch: typeof fetch = async () =>
      jsonResponse({ data: { xauusd: 3825.75 } });
    const quote = await fetchLiveGoldQuote(
      { goldQuoteUrl: "https://example.invalid/gold" },
      {
        fetchImpl: okFetch,
        sleepImpl: noSleep,
        maxRetries: 0,
        nowIso: "2026-12-06T15:30:00.000Z",
      },
    );
    assert.ok(quote !== null);
    assert.equal(quote.priceUsd, 3825.75);
    assert.equal(quote.sourceDate, "2026-12-06");
    assert.equal(quote.asOf, "2026-12-06T15:30:00.000Z");
  });

  test("mergeDailyRows appends consecutive bars, excludes todayUtc, and enforces 10-day gold fill cap", () => {
    const base: PersistedDailyRows = {
      btc: [
        {
          date: "2026-12-04",
          priceUsd: 45_000,
          mvrv: 0.9,
          realizedPrice: 50_000,
          blkCnt: 144,
          blockHeight: 925_000,
        },
      ],
      gold: [
        {
          date: "2026-12-04",
          closeUsd: 3_780,
          filled: false,
          sourceDate: "2026-12-04",
        },
      ],
    };

    // 1. Incremental append with todayUtc filter excluding partial in-progress day.
    const twoDayBars = [
      { date: "2026-12-05", priceUsd: 46_000, mvrv: 0.92, realizedPrice: 50_000, blkCnt: 140 },
      { date: "2026-12-06", priceUsd: 46_500, mvrv: 0.93, realizedPrice: 50_000, blkCnt: 150 },
      { date: "2026-12-07", priceUsd: 47_000, mvrv: 0.94, realizedPrice: 50_000, blkCnt: 50 }, // todayUtc!
    ];
    const goldMap = new Map<string, number>([["2026-12-05", 3_812.5]]);

    const inc = mergeDailyRows(base, twoDayBars, goldMap, "2026-12-07");
    assert.equal(inc.appendedCount, 2);
    assert.equal(inc.merged.btc.length, 3);
    assert.equal(inc.merged.btc[1].blockHeight, 925_140);
    assert.equal(inc.merged.btc[2].blockHeight, 925_290);
    assert.equal(inc.merged.gold[1].filled, false);
    assert.equal(inc.merged.gold[1].closeUsd, 3_812.5);
    assert.equal(inc.merged.gold[2].filled, true);
    assert.equal(inc.merged.gold[2].sourceDate, "2026-12-05");

    // 2. 10-day gold forward-fill cap stops before day 11 without fresh gold.
    const twelveDays = Array.from({ length: 12 }, (_, idx) => ({
      date: addDays("2026-12-04", idx + 1),
      priceUsd: 45_000 + idx * 100,
      mvrv: 0.9,
      realizedPrice: 50_000,
      blkCnt: 144,
    }));
    const capped = mergeDailyRows(base, twelveDays, new Map(), "2026-12-20");
    assert.equal(capped.appendedCount, 10);
    assert.equal(capped.merged.btc[capped.merged.btc.length - 1].date, "2026-12-14");
    assert.equal(capped.merged.gold[capped.merged.gold.length - 1].filled, true);
    assert.equal(capped.merged.gold[capped.merged.gold.length - 1].sourceDate, "2026-12-04");
  });

  test("daily --seed-only ignores cached daily-rows.json and formats Gold in llms.txt cleanly", async () => {
    const root = makeTempDir("btc-worker-seedonly-");
    const dataDir = join(root, "data");
    const stateDir = join(root, "state");
    const seed = loadSeedDataset();

    // Seed a synthetic extra row into stateDir/daily-rows.json before running --seed-only.
    const extraDate = addDays(seed.btc[seed.btc.length - 1].date, 1);
    const cachedRows: PersistedDailyRows = {
      btc: [
        ...seed.btc,
        {
          date: extraDate,
          priceUsd: 99_999,
          mvrv: 1.5,
          realizedPrice: 66_666,
          blkCnt: 144,
          blockHeight: seed.btc[seed.btc.length - 1].blockHeight + 144,
        },
      ],
      gold: [
        ...seed.gold,
        {
          date: extraDate,
          closeUsd: 4_123.45,
          filled: false,
          sourceDate: extraDate,
        },
      ],
    };
    const rowsCachePath = join(stateDir, "daily-rows.json");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(rowsCachePath, JSON.stringify(cachedRows));

    const res = await runDailyWorker(
      { mode: "daily", seedOnly: true, dataDir, stateDir },
      { siteDir: root, nowIso: "2026-12-06T12:00:00.000Z" },
    );

    // Must match pure seed rowCount and endDate, ignoring daily-rows.json.
    assert.equal(res.rowCount, seed.btc.length);
    assert.equal(res.asOfDate, seed.btc[seed.btc.length - 1].date);

    // And must NOT overwrite existing daily-rows.json.
    const afterCache = JSON.parse(readFileSync(rowsCachePath, "utf8")) as PersistedDailyRows;
    assert.equal(afterCache.btc.length, seed.btc.length + 1);

    // Verify llms.txt Gold formatting includes thousands separator and 2 decimals.
    const llms = readFileSync(join(root, "llms.txt"), "utf8");
    assert.match(llms, /Gold: \$\d{1,3}(?:,\d{3})+\.\d{2}/);
  });

  test("multi-day daily -> live refreshes gold from snapshot when GOLD_QUOTE_URL is unset and --seed-only ignores existingLive", async () => {
    const root = makeTempDir("btc-worker-multiday-");
    const dataDir = join(root, "data");
    const stateDir = join(root, "state");
    const seed = loadSeedDataset();
    const seedLastDate = seed.btc[seed.btc.length - 1].date;
    const nextDay = addDays(seedLastDate, 1);
    const dayAfter = addDays(seedLastDate, 2);

    // Day 1: seed daily + live run with GOLD_QUOTE_URL unset.
    await runDailyWorker(
      { mode: "daily", seedOnly: true, dataDir, stateDir },
      { siteDir: root, nowIso: `${nextDay}T01:00:00.000Z` },
    );

    const liveDay1Fetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("coinbase.com")) {
        return jsonResponse({ last: "44100.00", open: "45000.00" });
      }
      if (url.includes("mempool.space")) {
        return new Response(String(seed.btc[seed.btc.length - 1].blockHeight + 20), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    await runLiveWorker(
      { mode: "live", seedOnly: false, dataDir, stateDir },
      {
        env: {}, // GOLD_QUOTE_URL unset
        vendorDeps: { fetchImpl: liveDay1Fetch, sleepImpl: noSleep, maxRetries: 0 },
        nowIso: `${nextDay}T12:00:00.000Z`,
      },
    );

    const liveDay1 = JSON.parse(readFileSync(join(dataDir, "live.json"), "utf8")) as LiveDocument;
    assert.equal(liveDay1.gold.sourceDate, seed.gold[seed.gold.length - 1].sourceDate);
    assert.equal(liveDay1.spot.priceUsd, 44_100);

    // Day 2: daily appends nextDay with a newer gold close ($3,912.40).
    const nextDayNoonSec = Math.floor(Date.parse(`${nextDay}T17:00:00Z`) / 1000);
    const dailyDay2Fetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("coinmetrics")) {
        return jsonResponse({
          data: [
            {
              time: `${nextDay}T00:00:00.000000000Z`,
              PriceUSD: "45800.0",
              CapMVRVCur: "0.91",
              BlkCnt: "144",
            },
          ],
        });
      }
      if (url.includes("yahoo.com")) {
        return jsonResponse({
          chart: {
            result: [
              {
                timestamp: [nextDayNoonSec],
                indicators: { quote: [{ close: [3912.4] }] },
              },
            ],
          },
        });
      }
      throw new Error(`Unexpected daily URL: ${url}`);
    };

    const dailyRes = await runDailyWorker(
      { mode: "daily", seedOnly: false, dataDir, stateDir },
      {
        siteDir: root,
        env: {},
        vendorDeps: { fetchImpl: dailyDay2Fetch, sleepImpl: noSleep, maxRetries: 0 },
        nowIso: `${dayAfter}T01:00:00.000Z`,
      },
    );
    assert.equal(dailyRes.appendedCount, 1);

    // Day 2 live run (GOLD_QUOTE_URL still unset): must pick up newer snapshot gold!
    const liveDay2Fetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("coinbase.com")) {
        return jsonResponse({ last: "46200.00", open: "45800.00" });
      }
      if (url.includes("mempool.space")) {
        return new Response(String(seed.btc[seed.btc.length - 1].blockHeight + 160), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    await runLiveWorker(
      { mode: "live", seedOnly: false, dataDir, stateDir },
      {
        env: {},
        vendorDeps: { fetchImpl: liveDay2Fetch, sleepImpl: noSleep, maxRetries: 0 },
        nowIso: `${dayAfter}T12:00:00.000Z`,
      },
    );

    const liveDay2 = JSON.parse(readFileSync(join(dataDir, "live.json"), "utf8")) as LiveDocument;
    assert.equal(liveDay2.gold.sourceDate, nextDay);
    assert.equal(liveDay2.gold.priceUsd, 3912.4);
    assert.equal(liveDay2.gold.filled, false);
    assert.equal(liveDay2.gold.source, "comex-gc-f");
    assert.equal(liveDay2.asOf.gold, `${nextDay}T21:00:00.000Z`);
    assert.equal(liveDay2.gold.stale, false);

    // live --seed-only must ignore existingLive (46200 / coinbase) and use snapshot directly (45800 / seed-daily).
    await runLiveWorker(
      { mode: "live", seedOnly: true, dataDir, stateDir },
      { nowIso: `${dayAfter}T13:00:00.000Z` },
    );
    const liveSeedOnly = JSON.parse(readFileSync(join(dataDir, "live.json"), "utf8")) as LiveDocument;
    assert.equal(liveSeedOnly.spot.priceUsd, 45_800);
    assert.equal(liveSeedOnly.spot.source, "seed-daily");
    assert.equal(liveSeedOnly.blockHeight.source, "seed-daily");
    assert.equal(liveSeedOnly.gold.priceUsd, 3912.4);
  });

  test("live worker flags goldStale > 10d, preserves monotonic blockHeight/newer spot on partial outage, and rebuilds bad snapshots", async () => {
    const root = makeTempDir("btc-worker-resilience-");
    const dataDir = join(root, "data");
    const stateDir = join(root, "state");
    const seed = loadSeedDataset();
    const seedLastDate = seed.btc[seed.btc.length - 1].date;
    const seedBlockHeight = seed.btc[seed.btc.length - 1].blockHeight;

    await runDailyWorker(
      { mode: "daily", seedOnly: true, dataDir, stateDir },
      { siteDir: root, nowIso: `${addDays(seedLastDate, 1)}T01:00:00.000Z` },
    );

    // 1. Corrupt snapshot version -> live worker must rebuild cleanly from seed.
    const snapshotPath = join(stateDir, "daily-snapshot.json");
    const snap = JSON.parse(readFileSync(snapshotPath, "utf8")) as Record<string, unknown>;
    snap.version = DAILY_SNAPSHOT_VERSION - 1;
    writeFileSync(snapshotPath, JSON.stringify(snap));

    // 2. Run live 15 days later with GOLD_QUOTE_URL unset -> goldStale must be true.
    const fifteenDaysLater = addDays(seedLastDate, 15);
    const okFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("coinbase.com")) {
        return jsonResponse({ last: "48000.00", open: "47000.00" });
      }
      if (url.includes("mempool.space")) {
        return new Response(String(seedBlockHeight + 2000), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    await runLiveWorker(
      { mode: "live", seedOnly: false, dataDir, stateDir },
      {
        env: {},
        vendorDeps: { fetchImpl: okFetch, sleepImpl: noSleep, maxRetries: 0 },
        nowIso: `${fifteenDaysLater}T12:00:00.000Z`,
      },
    );

    const rebuiltSnap = JSON.parse(readFileSync(snapshotPath, "utf8")) as { version: number };
    assert.equal(rebuiltSnap.version, DAILY_SNAPSHOT_VERSION);

    const staleGoldLive = JSON.parse(readFileSync(join(dataDir, "live.json"), "utf8")) as LiveDocument;
    assert.equal(staleGoldLive.gold.stale, true);
    assert.equal(staleGoldLive.blockHeight.height, seedBlockHeight + 2000);

    // 3. Partial outage: mempool fails while Coinbase succeeds -> monotonic blockHeight keeps higher existing height.
    const partialOutageFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("coinbase.com")) {
        return jsonResponse({ last: "49000.00", open: "48000.00" });
      }
      return new Response("down", { status: 503 });
    };

    await runLiveWorker(
      { mode: "live", seedOnly: false, dataDir, stateDir },
      {
        env: {},
        vendorDeps: { fetchImpl: partialOutageFetch, sleepImpl: noSleep, maxRetries: 0 },
        nowIso: `${fifteenDaysLater}T12:05:00.000Z`,
      },
    );

    const partialLive = JSON.parse(readFileSync(join(dataDir, "live.json"), "utf8")) as LiveDocument;
    assert.equal(partialLive.spot.priceUsd, 49_000);
    assert.equal(partialLive.spot.stale, false);
    assert.equal(partialLive.blockHeight.height, seedBlockHeight + 2000);
    assert.equal(partialLive.blockHeight.stale, true);
  });

  test("live failover uses default maxRetries: 1 even with explicit undefined overrides, and still retries HTTP 429", async () => {
    let callsDefault = 0;
    await assert.rejects(
      () =>
        fetchLiveBtcSpot(
          {},
          {
            fetchImpl: async () => {
              callsDefault += 1;
              return new Response("down", { status: 503 });
            },
            sleepImpl: noSleep,
          },
        ),
      /All BTC spot vendors failed/,
    );
    // 4 endpoints (Coinbase stats, Coinbase ticker, Kraken, CoinGecko) * (1 initial + 1 retry) = 8 calls.
    assert.equal(callsDefault, 8);

    let callsExplicitUndefined = 0;
    await assert.rejects(
      () =>
        fetchLiveBtcSpot(
          {},
          {
            fetchImpl: async () => {
              callsExplicitUndefined += 1;
              return new Response("down", { status: 503 });
            },
            sleepImpl: noSleep,
            maxRetries: undefined,
            timeoutMs: undefined,
          },
        ),
      /All BTC spot vendors failed/,
    );
    assert.equal(callsExplicitUndefined, 8);

    // HTTP 429 must still retry and succeed on the retry attempt.
    let attempts429 = 0;
    const quote = await fetchLiveBtcSpot(
      {},
      {
        fetchImpl: async () => {
          attempts429 += 1;
          if (attempts429 === 1) {
            return new Response("rate limited", { status: 429 });
          }
          return jsonResponse({ last: "44500.00", open: "44000.00" });
        },
        sleepImpl: noSleep,
      },
    );
    assert.equal(attempts429, 2);
    assert.equal(quote.source, "coinbase");
    assert.equal(quote.priceUsd, 44_500);
  });

  test("fetchCoinMetricsDailySince rejects whitespace/boolean coercion and fetchYahooGoldDailySince skips bad timestamps", async () => {
    const cmFetch: typeof fetch = async () =>
      jsonResponse({
        data: [
          { time: "2026-12-05T00:00:00Z", PriceUSD: "46000", CapMVRVCur: "0.9", BlkCnt: "   " },
          { time: "2026-12-06T00:00:00Z", PriceUSD: true, CapMVRVCur: true, BlkCnt: false },
          { time: "2026-12-07T00:00:00Z", PriceUSD: "46250", CapMVRVCur: "0.91", BlkCnt: " 144 " },
        ],
      });
    const bars = await fetchCoinMetricsDailySince(
      "2026-12-05",
      {},
      { fetchImpl: cmFetch, sleepImpl: noSleep, maxRetries: 0 },
    );
    assert.equal(bars.length, 1);
    assert.equal(bars[0].date, "2026-12-07");
    assert.equal(bars[0].blkCnt, 144);

    const validTs = Math.floor(Date.parse("2026-12-05T17:00:00Z") / 1000);
    const yahooFetch: typeof fetch = async () =>
      jsonResponse({
        chart: {
          result: [
            {
              timestamp: [null, "not-a-timestamp", validTs],
              indicators: { quote: [{ close: [3800, 3805, 3810.25] }] },
            },
          ],
        },
      });
    const goldMap = await fetchYahooGoldDailySince("2026-12-04", {
      fetchImpl: yahooFetch,
      sleepImpl: noSleep,
      maxRetries: 0,
      nowIso: "not-a-date",
    });
    assert.equal(goldMap.size, 1);
    assert.equal(goldMap.get("2026-12-05"), 3810.25);
  });

  test("withLockfile reclaims abandoned stale .recover inline, protects live-PID .recover, and survives concurrent child processes", async () => {
    const stateDir = makeTempDir("btc-worker-lock-race-");
    const lockPath = join(stateDir, "live.lock");
    const recoverPath = `${lockPath}.recover`;
    const twentyMinsAgo = new Date(Date.now() - 20 * 60_000);

    // 1. Live-PID stale .recover must NOT be stolen.
    writeFileSync(lockPath, "999999 dead-lock 2026-12-05T11:00:00.000Z\n");
    utimesSync(lockPath, twentyMinsAgo, twentyMinsAgo);
    writeFileSync(recoverPath, `${process.pid} live-recover 2026-12-05T11:00:00.000Z\n`);
    utimesSync(recoverPath, twentyMinsAgo, twentyMinsAgo);
    await assert.rejects(
      () => withLockfile(stateDir, "live", async () => "nope"),
      LockContentionError,
    );
    assert.equal(existsSync(recoverPath), true);

    // 2. Dead-PID stale .recover must be cleaned up and reclaimed inline without dropping the tick.
    writeFileSync(recoverPath, "999998 dead-recover 2026-12-05T11:00:00.000Z\n");
    utimesSync(recoverPath, twentyMinsAgo, twentyMinsAgo);
    const recovered = await withLockfile(stateDir, "live", async () => "inline-ok");
    assert.equal(recovered, "inline-ok");
    assert.equal(existsSync(lockPath), false);
    assert.equal(existsSync(recoverPath), false);

    // 3. True multi-process race: two child processes simultaneously reclaiming a stale dead-PID lock.
    writeFileSync(lockPath, "999999 dead-race 2026-12-05T11:00:00.000Z\n");
    utimesSync(lockPath, twentyMinsAgo, twentyMinsAgo);

    const vendorsUrl = new URL("../worker/vendors.ts", import.meta.url).href;
    const childScript = `
      import { withLockfile, LockContentionError } from ${JSON.stringify(vendorsUrl)};
      try {
        await withLockfile(${JSON.stringify(stateDir)}, "live", async () => {
          await new Promise((r) => setTimeout(r, 150));
        });
        console.log("WON");
      } catch (err) {
        if (err instanceof LockContentionError) {
          console.log("CONTENDED");
        } else {
          console.error(err);
          process.exit(2);
        }
      }
    `;

    const runChild = (): Promise<string> =>
      new Promise((res, rej) => {
        const proc = spawn(
          process.execPath,
          ["--experimental-strip-types", "--input-type=module", "-e", childScript],
          { cwd: resolve("."), stdio: ["ignore", "pipe", "pipe"] },
        );
        let stdout = "";
        let stderr = "";
        proc.stdout.on("data", (d) => { stdout += d.toString(); });
        proc.stderr.on("data", (d) => { stderr += d.toString(); });
        proc.on("close", (code) => {
          if (code !== 0) {
            rej(new Error(`Child exited ${code}: ${stderr}`));
          } else {
            res(stdout.trim());
          }
        });
      });

    const outcomes = await Promise.all([runChild(), runChild()]);
    assert.equal(outcomes.filter((o) => o === "WON").length, 1);
    assert.equal(outcomes.filter((o) => o === "CONTENDED").length, 1);
    assert.equal(existsSync(lockPath), false);
    assert.equal(existsSync(recoverPath), false);
  });

  test("isValidDailySnapshot rejects subtly corrupt nested fields and live worker handles same-day gold/spot tie-breaking", async () => {
    const root = makeTempDir("btc-worker-tiebreak-");
    const dataDir = join(root, "data");
    const stateDir = join(root, "state");
    const seed = loadSeedDataset();
    const seedLastDate = seed.btc[seed.btc.length - 1].date;
    const seedGoldDate = seed.gold[seed.gold.length - 1].sourceDate;
    const seedBlockHeight = seed.btc[seed.btc.length - 1].blockHeight;

    await runDailyWorker(
      { mode: "daily", seedOnly: true, dataDir, stateDir },
      { siteDir: root, nowIso: `${seedLastDate}T23:00:00.000Z` },
    );

    const snapshotPath = join(stateDir, "daily-snapshot.json");
    const validSnap = JSON.parse(readFileSync(snapshotPath, "utf8")) as Record<string, unknown>;
    assert.equal(isValidDailySnapshot(validSnap), true);

    const badMvrv = structuredClone(validSnap);
    (badMvrv.latestBtc as Record<string, unknown>).realizedPrice = "corrupt";
    assert.equal(isValidDailySnapshot(badMvrv), false);

    const badCross = structuredClone(validSnap);
    badCross.btcGoldLastDownCross = { date: "2026-11-01" };
    assert.equal(isValidDailySnapshot(badCross), false);

    const badTail = structuredClone(validSnap);
    badTail.tail200dPrices = [50_000, Number.NaN];
    assert.equal(isValidDailySnapshot(badTail), false);

    const badPrevClose = structuredClone(validSnap);
    badPrevClose.btcGoldPrevClose = { date: "2026-12-04", btcPrice: 45_000 };
    assert.equal(isValidDailySnapshot(badPrevClose), false);

    // Gold tie-breaking on same sourceDate: live quote after 21:00Z is kept on GOLD_QUOTE_URL outage (with goldStale=true).
    const postCloseGoldFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("coinbase.com")) {
        return jsonResponse({ last: "45100.00", open: "45000.00" });
      }
      if (url.includes("mempool.space")) {
        return new Response(String(seedBlockHeight + 5), { status: 200 });
      }
      if (url.includes("gold.invalid")) {
        return jsonResponse({ price: 3899.5 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    await runLiveWorker(
      { mode: "live", seedOnly: false, dataDir, stateDir },
      {
        env: { goldQuoteUrl: "https://gold.invalid/quote" },
        vendorDeps: { fetchImpl: postCloseGoldFetch, sleepImpl: noSleep, maxRetries: 0 },
        nowIso: `${seedGoldDate}T22:30:00.000Z`,
      },
    );
    const liveAfterPostClose = JSON.parse(readFileSync(join(dataDir, "live.json"), "utf8")) as LiveDocument;
    assert.equal(liveAfterPostClose.gold.priceUsd, 3899.5);
    assert.equal(liveAfterPostClose.gold.source, "gold-quote");
    assert.equal(liveAfterPostClose.gold.stale, false);

    // Next tick: GOLD_QUOTE_URL fails + all BTC spot vendors fail, mempool succeeds.
    // Must keep post-close 22:30Z gold (newer than 21:00Z snapshot) with goldStale=true,
    // and prefer snapshot spot (23:59:59Z) over older existingLive spot (22:30:00Z) with spotStale=true.
    const partialFailFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("mempool.space")) {
        return new Response(String(seedBlockHeight + 6), { status: 200 });
      }
      return new Response("down", { status: 503 });
    };

    await runLiveWorker(
      { mode: "live", seedOnly: false, dataDir, stateDir },
      {
        env: { goldQuoteUrl: "https://gold.invalid/quote" },
        vendorDeps: { fetchImpl: partialFailFetch, sleepImpl: noSleep, maxRetries: 0 },
        nowIso: `${seedGoldDate}T22:35:00.000Z`,
      },
    );
    const liveOnOutage = JSON.parse(readFileSync(join(dataDir, "live.json"), "utf8")) as LiveDocument;
    assert.equal(liveOnOutage.gold.priceUsd, 3899.5);
    assert.equal(liveOnOutage.gold.source, "gold-quote");
    assert.equal(liveOnOutage.gold.stale, true);
    assert.equal(liveOnOutage.spot.source, "seed-daily");
    assert.equal(liveOnOutage.spot.stale, true);
    assert.equal(liveOnOutage.blockHeight.height, seedBlockHeight + 6);
    assert.equal(liveOnOutage.blockHeight.stale, false);
  });

  test("fetchCoinMetricsDailySince rejects cross-origin next_page_url and bounds pagination", async () => {
    const crossOriginFetch: typeof fetch = async () =>
      jsonResponse({
        data: [
          {
            time: "2026-12-01T00:00:00.000000000Z",
            PriceUSD: "45000",
            CapMVRVCur: "0.9",
            BlkCnt: "144",
          },
        ],
        next_page_url: "https://evil.example/v4/timeseries?next=1",
      });

    await assert.rejects(
      () =>
        fetchCoinMetricsDailySince(
          "2026-12-01",
          {},
          { fetchImpl: crossOriginFetch, sleepImpl: noSleep, maxRetries: 0 },
        ),
      /cross-origin Coin Metrics next_page_url/,
    );

    let callCount = 0;
    const endlessPaginationFetch: typeof fetch = async () => {
      callCount += 1;
      return jsonResponse({
        data: [
          {
            time: "2026-12-01T00:00:00.000000000Z",
            PriceUSD: "45000",
            CapMVRVCur: "0.9",
            BlkCnt: "144",
          },
        ],
        next_page_url: `https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?page=${callCount + 1}`,
      });
    };

    await assert.rejects(
      () =>
        fetchCoinMetricsDailySince(
          "2026-12-01",
          {},
          { fetchImpl: endlessPaginationFetch, sleepImpl: noSleep, maxRetries: 0 },
        ),
      /pagination exceeded 50 pages/,
    );
    assert.equal(callCount, 50);
  });
});
