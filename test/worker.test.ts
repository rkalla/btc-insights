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
import {
  decodeHistoryDocument,
  encodeHistoryDocument,
  type ColumnarHistoryDocument,
  type HistoryDocument,
  type LiveDocument,
  type ModelsDocument,
  type SummaryDocument,
} from "../shared/index.ts";
import {
  DAILY_SNAPSHOT_VERSION,
  backfillFilledGoldRows,
  backfillNullFundingRows,
  backfillNullMvrvRows,
  buildDailyArtifacts,
  mergeDailyRows,
  runDailyWorker,
  type PersistedDailyRows,
} from "../worker/daily.ts";
import {
  computeLiveDocuments,
  isValidDailySnapshot,
  runLiveWorker,
} from "../worker/live.ts";
import { loadSeedDataset } from "../worker/run.ts";
import {
  LockContentionError,
  computeRolling24hChangeFromCandles,
  fetchCoinMetricsDailySince,
  fetchCoinbaseSpot,
  fetchDailyFundingSince,
  fetchDeribitDailyFundingSince,
  fetchFredMacroMaps,
  fetchKrakenSpot,
  fetchLiveBtcSpot,
  fetchLiveFundingRate,
  fetchLiveGoldQuote,
  fetchYahooGoldDailySince,
  isFinalizedYahooGoldBar,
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

    const historyRaw = readFileSync(join(dataDir, "history.json"), "utf8");
    const historyWire = JSON.parse(historyRaw) as ColumnarHistoryDocument;
    const history = decodeHistoryDocument(historyWire);
    const models = JSON.parse(
      readFileSync(join(dataDir, "models.json"), "utf8"),
    ) as ModelsDocument;
    const live = JSON.parse(
      readFileSync(join(dataDir, "live.json"), "utf8"),
    ) as LiveDocument;
    const summaryRaw = readFileSync(join(dataDir, "summary.json"), "utf8");
    const summary = JSON.parse(summaryRaw) as SummaryDocument;

    assert.equal(historyWire.schemaVersion, 3);
    assert.equal(historyWire.encoding, "columnar");
    assert.ok(
      historyRaw.length < 2_000_000,
      `Expected columnar history.json < 2MB, got ${historyRaw.length}B`,
    );
    assert.ok(history !== null);
    assert.equal(history.rowCount, res.rowCount);
    assert.equal(history.rows.length, res.rowCount);
    assert.equal(history.schemaVersion, 3);
    assert.equal(models.schemaVersion, 3);
    assert.equal(live.schemaVersion, 3);
    assert.equal(summary.schemaVersion, 3);
    assert.ok(summaryRaw.length < 3072, `Expected compact summary.json, got ${summaryRaw.length}B`);
    assert.equal(models.projections2027To2040.length, 168);
    assert.equal(live.signals.length, 5);
    assert.equal(live.overlays.length, 4);
    assert.equal(models.metadata.length, 12);
    assert.ok(models.minerFloor);
    assert.equal(models.minerFloor.assumptions.electricityRateUsdPerKwh, 0.05);
    assert.equal(models.minerFloor.assumptions.pue, 1.1);
    assert.equal(models.minerFloor.assumptions.elecToTotalCostRatio, 0.6);
    assert.ok(
      models.minerFloor.latest.minerElecFloor !== null &&
        models.minerFloor.latest.minerElecFloor > 0,
    );
    assert.ok(
      models.minerFloor.latest.minerProdCost !== null &&
        models.minerFloor.latest.minerProdCost > models.minerFloor.latest.minerElecFloor!,
    );
    assert.ok(
      models.minerFloor.floorStats.below125x.totalEpisodes >= 4 &&
        models.minerFloor.floorStats.below125x.forward1y.episodeCount >= 4,
    );
    assert.ok(
      models.minerFloor.latest.puellMultiple !== null &&
        models.minerFloor.latest.puellMultiple > 0,
    );
    assert.ok(
      models.minerFloor.latest.puell50Price !== null &&
        models.minerFloor.latest.puell50Price > 0,
    );
    assert.equal(models.minerFloor.puellStats.smaWindowDays, 365);
    assert.ok(
      models.minerFloor.puellStats.below050x.totalEpisodes >= 4 &&
        models.minerFloor.puellStats.below050x.totalDays > 50,
    );
    const minerLiveOverlay = live.overlays.find((o) => o.id === "miner-floor");
    assert.ok(minerLiveOverlay);
    assert.equal(minerLiveOverlay.score, null);
    assert.ok(minerLiveOverlay.modelValue !== null && minerLiveOverlay.modelValue > 0);
    assert.ok(
      minerLiveOverlay.secondaryModelValue !== undefined &&
        minerLiveOverlay.secondaryModelValue !== null &&
        minerLiveOverlay.secondaryModelValue > minerLiveOverlay.modelValue!,
    );
    assert.ok(
      minerLiveOverlay.puellMultiple !== undefined &&
        minerLiveOverlay.puellMultiple !== null &&
        minerLiveOverlay.puellMultiple > 0,
    );
    assert.ok(
      minerLiveOverlay.puell50Price !== undefined &&
        minerLiveOverlay.puell50Price !== null &&
        minerLiveOverlay.puell50Price > 0,
    );
    assert.ok(minerLiveOverlay.displayReading.includes("Puell "));
    const llmsTxt = readFileSync(join(root, "llms.txt"), "utf8");
    assert.ok(llmsTxt.includes("Schema Version: 3"));
    assert.ok(llmsTxt.includes("5 Core Voting Pillars"));
    assert.ok(llmsTxt.includes("Miner Electrical Production Cost"));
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

  test("mergeDailyRows appends consecutive bars, excludes todayUtc, merges FRED/funding, and enforces 10-day gold fill cap", () => {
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
      macro: [
        {
          date: "2026-12-04",
          walclMillions: 6_800_000,
          wtregenMillions: 750_000,
          rrpBillions: 100,
          netLiquidityMillions: 5_950_000,
          netLiquidityYoYPct: -1.5,
          nfci: -0.45,
          walclDate: "2026-12-03",
          nfciDate: "2026-12-03",
        },
      ],
      funding: [
        {
          date: "2026-12-04",
          annualizedPct: 5.5,
          sampleHours: 24,
          source: "deribit",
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
    const fredMaps = {
      walclByRelease: new Map([["2026-12-05", { obsDate: "2026-12-04", releaseDate: "2026-12-05", value: 6_850_000 }]]),
      wtregenByRelease: new Map(),
      rrpByRelease: new Map(),
      nfciByRelease: new Map([["2026-12-06", { obsDate: "2026-12-01", releaseDate: "2026-12-06", value: -0.40 }]]),
    };
    const fundingMap = new Map([
      ["2026-12-05", { date: "2026-12-05", annualizedPct: 8.2, sampleHours: 24, source: "deribit" as const }],
      ["2026-12-06", { date: "2026-12-06", annualizedPct: 7.1, sampleHours: 24, source: "kraken-futures" as const }],
    ]);

    const inc = mergeDailyRows(base, twoDayBars, goldMap, "2026-12-07", { fredMaps, fundingMap });
    assert.equal(inc.appendedCount, 2);
    assert.equal(inc.merged.btc.length, 3);
    assert.equal(inc.merged.macro.length, 3);
    assert.equal(inc.merged.funding.length, 3);
    assert.equal(inc.merged.btc[1].blockHeight, 925_140);
    assert.equal(inc.merged.btc[2].blockHeight, 925_290);
    assert.equal(inc.merged.gold[1].filled, false);
    assert.equal(inc.merged.gold[1].closeUsd, 3_812.5);
    assert.equal(inc.merged.gold[2].filled, true);
    assert.equal(inc.merged.gold[2].sourceDate, "2026-12-05");
    assert.equal(inc.merged.macro[1].walclMillions, 6_850_000);
    assert.equal(inc.merged.macro[2].nfci, -0.4);
    assert.equal(inc.merged.funding[1].source, "deribit");
    assert.equal(inc.merged.funding[2].source, "kraken-futures");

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
      macro: [
        ...seed.macro,
        {
          ...seed.macro[seed.macro.length - 1],
          date: extraDate,
        },
      ],
      funding: [
        ...seed.funding,
        {
          date: extraDate,
          annualizedPct: 4.5,
          sampleHours: 24,
          source: "deribit",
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
    // Advance consecutively through the next weekday (Mon-Fri) so COMEX has a real trading close.
    const pendingDays: string[] = [];
    let cursor = addDays(seedLastDate, 1);
    while (true) {
      pendingDays.push(cursor);
      const wd = new Date(`${cursor}T12:00:00Z`).getUTCDay();
      if (wd >= 1 && wd <= 5) break;
      cursor = addDays(cursor, 1);
    }
    const tradingDay = pendingDays[pendingDays.length - 1];
    const dayAfterTrading = addDays(tradingDay, 1);

    // Day 1: seed daily + live run with GOLD_QUOTE_URL unset.
    await runDailyWorker(
      { mode: "daily", seedOnly: true, dataDir, stateDir },
      { siteDir: root, nowIso: `${pendingDays[0]}T01:00:00.000Z` },
    );

    const liveDay1Fetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("coinbase.com")) {
        return jsonResponse({ price: "44100.00", price_percentage_change_24h: "-2.0" });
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
        siteDir: root,
        vendorDeps: { fetchImpl: liveDay1Fetch, sleepImpl: noSleep, maxRetries: 0 },
        nowIso: `${pendingDays[0]}T12:00:00.000Z`,
      },
    );

    const liveDay1 = JSON.parse(readFileSync(join(dataDir, "live.json"), "utf8")) as LiveDocument;
    assert.equal(liveDay1.gold.sourceDate, seed.gold[seed.gold.length - 1].sourceDate);
    assert.equal(liveDay1.spot.priceUsd, 44_100);

    // Day 2: daily appends through tradingDay with a newer finalized weekday gold close ($3,912.40).
    const tradingDayNoonSec = Math.floor(Date.parse(`${tradingDay}T17:00:00Z`) / 1000);
    const dailyDay2Fetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("coinmetrics")) {
        return jsonResponse({
          data: pendingDays.map((d, idx) => ({
            time: `${d}T00:00:00.000000000Z`,
            PriceUSD: String(45_600 + idx * 100),
            CapMVRVCur: "0.91",
            BlkCnt: "144",
          })),
        });
      }
      if (url.includes("yahoo.com")) {
        return jsonResponse({
          chart: {
            result: [
              {
                timestamp: [tradingDayNoonSec],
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
        nowIso: `${dayAfterTrading}T06:30:00.000Z`,
      },
    );
    assert.equal(dailyRes.appendedCount, pendingDays.length);

    // Day 2 live run (GOLD_QUOTE_URL still unset): must pick up newer snapshot gold!
    const liveDay2Fetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("coinbase.com")) {
        return jsonResponse({ price: "46200.00", price_percentage_change_24h: "0.87" });
      }
      if (url.includes("mempool.space")) {
        return new Response(String(seed.btc[seed.btc.length - 1].blockHeight + pendingDays.length * 144 + 16), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    await runLiveWorker(
      { mode: "live", seedOnly: false, dataDir, stateDir },
      {
        env: {},
        siteDir: root,
        vendorDeps: { fetchImpl: liveDay2Fetch, sleepImpl: noSleep, maxRetries: 0 },
        nowIso: `${dayAfterTrading}T12:00:00.000Z`,
      },
    );

    const liveDay2 = JSON.parse(readFileSync(join(dataDir, "live.json"), "utf8")) as LiveDocument;
    assert.equal(liveDay2.gold.sourceDate, tradingDay);
    assert.equal(liveDay2.gold.priceUsd, 3912.4);
    // Honest carry-forward flag: goldSourceDate (tradingDay) !== liveDate (dayAfterTrading) -> filled=true.
    assert.equal(liveDay2.gold.filled, true);
    assert.equal(liveDay2.gold.source, "comex-gc-f");
    assert.equal(liveDay2.asOf.gold, `${tradingDay}T21:00:00.000Z`);
    assert.equal(liveDay2.gold.stale, false);

    // live --seed-only must ignore existingLive (46200 / coinbase) and use snapshot directly (seed-daily).
    await runLiveWorker(
      { mode: "live", seedOnly: true, dataDir, stateDir },
      { siteDir: root, nowIso: `${dayAfterTrading}T13:00:00.000Z` },
    );
    const liveSeedOnly = JSON.parse(readFileSync(join(dataDir, "live.json"), "utf8")) as LiveDocument;
    assert.equal(liveSeedOnly.spot.priceUsd, 45_600 + (pendingDays.length - 1) * 100);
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
        return jsonResponse({ price: "48000.00", price_percentage_change_24h: "2.13" });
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
        siteDir: root,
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
        return jsonResponse({ price: "49000.00", price_percentage_change_24h: "2.08" });
      }
      return new Response("down", { status: 503 });
    };

    await runLiveWorker(
      { mode: "live", seedOnly: false, dataDir, stateDir },
      {
        env: {},
        siteDir: root,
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
    // 4 endpoints (Coinbase v3, Coinbase ticker, Kraken, CoinGecko) * (1 initial + 1 retry) = 8 calls.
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
          return jsonResponse({ price: "44500.00", price_percentage_change_24h: "1.14" });
        },
        sleepImpl: noSleep,
      },
    );
    assert.equal(attempts429, 2);
    assert.equal(quote.source, "coinbase");
    assert.equal(quote.priceUsd, 44_500);
    assert.equal(quote.change24hPct, 1.14);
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

    // Use a finalized Friday trading day (2026-12-04) so weekend filtering doesn't drop it.
    const validTs = Math.floor(Date.parse("2026-12-04T17:00:00Z") / 1000);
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
    const goldMap = await fetchYahooGoldDailySince("2026-12-03", {
      fetchImpl: yahooFetch,
      sleepImpl: noSleep,
      maxRetries: 0,
      nowIso: "not-a-date",
    });
    assert.equal(goldMap.size, 1);
    assert.equal(goldMap.get("2026-12-04"), 3810.25);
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
    badCross.btcGoldLastCross = { date: "2026-11-01" };
    assert.equal(isValidDailySnapshot(badCross), false);

    const badTail = structuredClone(validSnap);
    badTail.tail200dPrices = [50_000, Number.NaN];
    assert.equal(isValidDailySnapshot(badTail), false);

    const badPrevClose = structuredClone(validSnap);
    badPrevClose.btcGoldPrevClose = { date: "2026-12-04", btcPrice: 45_000 };
    assert.equal(isValidDailySnapshot(badPrevClose), false);

    const badPriorCross = structuredClone(validSnap);
    badPriorCross.btcGoldPriorLastCross = { date: "2026-11-01" };
    assert.equal(isValidDailySnapshot(badPriorCross), false);

    const badPriorPrevClose = structuredClone(validSnap);
    badPriorPrevClose.btcGoldPriorPrevClose = { date: "2026-12-03", btcPrice: 45_000 };
    assert.equal(isValidDailySnapshot(badPriorPrevClose), false);

    const badResidualHist = structuredClone(validSnap);
    badResidualHist.powerLawResidualHistory = { values: "corrupt", halfLifeDays: 1096 };
    assert.equal(isValidDailySnapshot(badResidualHist), false);

    const badLatestMacro = structuredClone(validSnap);
    (badLatestMacro.latestMacro as Record<string, unknown>).nfci = "corrupt";
    assert.equal(isValidDailySnapshot(badLatestMacro), false);

    // Gold tie-breaking on same sourceDate: live quote after 21:00Z is kept on GOLD_QUOTE_URL outage (with goldStale=true).
    const postCloseGoldFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("coinbase.com")) {
        return jsonResponse({ price: "45100.00", price_percentage_change_24h: "0.22" });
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

  test("Yahoo GC=F filter excludes Sunday Globex, Saturday, same-NY-day intraday, and live regularMarketTime bars while keeping weekday half-day closes", async () => {
    // Sunday evening 2026-12-13 18:30 EST (23:30 UTC): Globex just opened for Monday's session.
    const sunEveningIso = "2026-12-13T23:30:00.000Z";
    const friHalfDayTs = Math.floor(Date.parse("2026-11-27T14:30:00Z") / 1000); // Fri 09:30 EST (day after Thanksgiving)
    const friNormalTs = Math.floor(Date.parse("2026-12-11T05:00:00Z") / 1000); // Fri 00:00 EST
    const satBogusTs = Math.floor(Date.parse("2026-12-12T17:00:00Z") / 1000); // Sat 12:00 EST
    const sunGlobexTs = Math.floor(Date.parse("2026-12-13T23:26:32Z") / 1000); // Sun 18:26 EST

    const yahooSunFetch: typeof fetch = async () =>
      jsonResponse({
        chart: {
          result: [
            {
              meta: { regularMarketTime: sunGlobexTs },
              timestamp: [friHalfDayTs, friNormalTs, satBogusTs, sunGlobexTs],
              indicators: { quote: [{ close: [3639.6, 3743.7, 3750.0, 3756.9] }] },
            },
          ],
        },
      });

    const sunMap = await fetchYahooGoldDailySince("2026-11-25", {
      fetchImpl: yahooSunFetch,
      sleepImpl: noSleep,
      maxRetries: 0,
      nowIso: sunEveningIso,
    });
    assert.equal(sunMap.get("2026-11-27"), 3639.6);
    assert.equal(sunMap.get("2026-12-11"), 3743.7);
    assert.equal(sunMap.has("2026-12-12"), false);
    assert.equal(sunMap.has("2026-12-13"), false);

    // Same-NY-day intraday bar on Monday afternoon (2026-12-14 14:00 EST = 19:00 UTC) must be excluded.
    const monIntradayNow = Date.parse("2026-12-14T19:00:00.000Z");
    const monIntradayBar = Math.floor(Date.parse("2026-12-14T18:55:00.000Z") / 1000);
    assert.equal(isFinalizedYahooGoldBar(monIntradayBar, monIntradayNow, monIntradayBar).finalized, false);
    assert.equal(isFinalizedYahooGoldBar(friNormalTs, monIntradayNow, monIntradayBar).finalized, true);

    // Right after NY midnight Tuesday (00:02 EST = 05:02 UTC): a 3-minute-old regularMarketTime bar
    // stamped 23:59 EST Monday must still be excluded by the <6h recency guard.
    const tueJustAfterNyMidnight = Date.parse("2026-12-15T05:02:00.000Z");
    const monLateGlobexTs = Math.floor(Date.parse("2026-12-15T04:59:00.000Z") / 1000);
    assert.equal(
      isFinalizedYahooGoldBar(monLateGlobexTs, tueJustAfterNyMidnight, monLateGlobexTs).finalized,
      false,
    );
  });

  test("rolling 24h change stays accurate across 00:05 UTC midnight rollover for Coinbase v3, Coinbase fallback candles, and Kraken OHLC", async () => {
    const nowIso = "2026-12-14T00:05:00.000Z";
    const target24hSec = Math.floor(Date.parse("2026-12-13T00:05:00.000Z") / 1000);
    const bar24hStartSec = Math.floor(Date.parse("2026-12-13T00:00:00.000Z") / 1000);
    const midnightTodaySec = Math.floor(Date.parse("2026-12-14T00:00:00.000Z") / 1000);

    // Price 24h ago = $46,000; price at 00:00 UTC today = $47,990; live price at 00:05 UTC = $48,000.
    // True rolling 24h change = (48000 / 46000 - 1) * 100 = +4.3478%, NOT +0.02% (UTC midnight)!
    const expectedPct = ((48_000 / 46_000) - 1) * 100;

    // 1. Coinbase v3 primary
    const cbV3Quote = await fetchCoinbaseSpot({
      nowIso,
      sleepImpl: noSleep,
      maxRetries: 0,
      fetchImpl: async (input) => {
        const url = String(input);
        assert.ok(url.includes("/api/v3/brokerage/market/products/BTC-USD"));
        return jsonResponse({
          price: "48000.00",
          price_percentage_change_24h: expectedPct.toFixed(6),
        });
      },
    });
    assert.equal(cbV3Quote.source, "coinbase");
    assert.equal(cbV3Quote.priceUsd, 48_000);
    assert.ok(cbV3Quote.change24hPct !== null && Math.abs(cbV3Quote.change24hPct - expectedPct) < 1e-4);

    // 2. Coinbase fallback (/ticker + /candles when v3 returns 503)
    const cbFallbackQuote = await fetchCoinbaseSpot({
      nowIso,
      sleepImpl: noSleep,
      maxRetries: 0,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes("/api/v3/")) {
          return new Response("down", { status: 503 });
        }
        if (url.includes("/products/BTC-USD/ticker")) {
          return jsonResponse({ price: "48000.00", time: nowIso });
        }
        if (url.includes("/products/BTC-USD/candles")) {
          // [time, low, high, open, close, volume]
          return jsonResponse([
            [midnightTodaySec, 47_950, 48_020, 47_990, 48_000, 10],
            [bar24hStartSec, 45_950, 46_100, 46_000, 46_050, 12],
          ]);
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    });
    assert.equal(cbFallbackQuote.source, "coinbase");
    assert.equal(cbFallbackQuote.priceUsd, 48_000);
    assert.ok(
      cbFallbackQuote.change24hPct !== null &&
        Math.abs(cbFallbackQuote.change24hPct - expectedPct) < 1e-4,
      `Expected ~${expectedPct.toFixed(2)}%, got ${cbFallbackQuote.change24hPct}`,
    );

    // 3. Kraken (/Ticker + /OHLC — must ignore UTC-midnight Ticker `o` = 47990!)
    const krakenQuote = await fetchKrakenSpot({
      nowIso,
      sleepImpl: noSleep,
      maxRetries: 0,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes("/0/public/Ticker")) {
          return jsonResponse({
            error: [],
            result: { XXBTZUSD: { c: ["48000.00", "0.1"], o: "47990.00" } },
          });
        }
        if (url.includes("/0/public/OHLC")) {
          return jsonResponse({
            error: [],
            result: {
              XXBTZUSD: [
                [bar24hStartSec, "46000.0", "46100.0", "45950.0", "46050.0", "46020.0", "12.0", 50],
                [midnightTodaySec, "47990.0", "48010.0", "47980.0", "48000.0", "47995.0", "5.0", 20],
              ],
              last: midnightTodaySec,
            },
          });
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    });
    assert.equal(krakenQuote.source, "kraken");
    assert.equal(krakenQuote.priceUsd, 48_000);
    assert.ok(
      krakenQuote.change24hPct !== null &&
        Math.abs(krakenQuote.change24hPct - expectedPct) < 1e-4,
      `Expected ~${expectedPct.toFixed(2)}% (ignoring UTC midnight o=47990), got ${krakenQuote.change24hPct}`,
    );

    // Pure helper rejects candles >1h away from targetSec.
    assert.equal(
      computeRolling24hChangeFromCandles(48_000, target24hSec, [{ timeSec: target24hSec - 7200, open: 46_000, close: 46_000 }], 900),
      null,
    );
  });

  test("live worker sets gold.filled=true on weekends, keeps /llms.txt synced with live.json across live & daily runs, and rebuilds corrupt snapshots from daily-rows.json", async () => {
    const root = makeTempDir("btc-worker-llms-weekend-");
    const dataDir = join(root, "data");
    const stateDir = join(root, "state");
    const seed = loadSeedDataset();
    const seedLastDate = seed.btc[seed.btc.length - 1].date;
    const seedLastHeight = seed.btc[seed.btc.length - 1].blockHeight;

    // 1. Seed daily initially
    await runDailyWorker(
      { mode: "daily", seedOnly: true, dataDir, stateDir },
      { siteDir: root, nowIso: "2026-12-13T03:30:00.000Z" },
    );

    // 2. Write a fresher state/daily-rows.json (+1 extra row beyond seed) and corrupt daily-snapshot.json
    const extraDate = addDays(seedLastDate, 1); // 2026-12-13 (Sunday)
    const freshRows: PersistedDailyRows = {
      btc: [
        ...seed.btc,
        {
          date: extraDate,
          priceUsd: 48_123.45,
          mvrv: 0.945,
          realizedPrice: 48_123.45 / 0.945,
          blkCnt: 148,
          blockHeight: seedLastHeight + 148,
        },
      ],
      gold: [
        ...seed.gold,
        {
          date: extraDate,
          closeUsd: seed.gold[seed.gold.length - 1].closeUsd,
          filled: true,
          sourceDate: seed.gold[seed.gold.length - 1].sourceDate, // Friday 2026-12-11
        },
      ],
      macro: [
        ...seed.macro,
        {
          ...seed.macro[seed.macro.length - 1],
          date: extraDate,
        },
      ],
      funding: [
        ...seed.funding,
        {
          date: extraDate,
          annualizedPct: 3.25,
          sampleHours: 24,
          source: "deribit",
        },
      ],
    };
    writeFileSync(join(stateDir, "daily-rows.json"), JSON.stringify(freshRows));
    writeFileSync(join(stateDir, "daily-snapshot.json"), JSON.stringify({ version: 1, broken: true }));

    // 3. Run live on Sunday 2026-12-13T23:15:00Z with no GOLD_QUOTE_URL
    const liveSpot = 49_234.56;
    const liveHeight = seedLastHeight + 250;
    const liveFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("coinbase.com")) {
        return jsonResponse({ price: String(liveSpot), price_percentage_change_24h: "1.45" });
      }
      if (url.includes("mempool.space")) {
        return new Response(String(liveHeight), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    await runLiveWorker(
      { mode: "live", seedOnly: false, dataDir, stateDir },
      {
        env: {},
        siteDir: root,
        vendorDeps: { fetchImpl: liveFetch, sleepImpl: noSleep, maxRetries: 0 },
        nowIso: "2026-12-13T23:15:00.000Z",
      },
    );

    // Snapshot must have rebuilt from state/daily-rows.json (extraDate), NOT stale seedLastDate!
    const rebuiltSnap = JSON.parse(readFileSync(join(stateDir, "daily-snapshot.json"), "utf8")) as {
      version: number;
      asOfDate: string;
    };
    assert.equal(rebuiltSnap.version, DAILY_SNAPSHOT_VERSION);
    assert.equal(rebuiltSnap.asOfDate, extraDate);

    // live.json on Sunday must honestly report gold.filled === true (sourceDate 2026-12-11 !== 2026-12-13)
    const liveDoc = JSON.parse(readFileSync(join(dataDir, "live.json"), "utf8")) as LiveDocument;
    assert.equal(liveDoc.gold.filled, true);
    assert.equal(liveDoc.gold.sourceDate, "2026-12-11");
    assert.equal(liveDoc.asOf.onchainDaily, `${extraDate}T23:59:59.000Z`);

    // /llms.txt & .gz must match live.json spot, block height, composite score, and generatedAt!
    const llmsLive = readFileSync(join(root, "llms.txt"), "utf8");
    const llmsGz = gunzipSync(readFileSync(join(root, "llms.txt.gz"))).toString("utf8");
    assert.equal(llmsLive, llmsGz);
    assert.ok(llmsLive.includes("$49,234.56"), `Expected live spot in llms.txt: ${llmsLive}`);
    assert.ok(llmsLive.includes(`Block height: ${liveHeight}`));
    assert.ok(llmsLive.includes(`Composite Score: ${liveDoc.composite.score}/100`));
    assert.ok(llmsLive.includes("2026-12-13T23:15:00.000Z"));

    // 4. Subsequent idempotent daily run must NOT regress /llms.txt back to daily close!
    await runDailyWorker(
      { mode: "daily", seedOnly: false, dataDir, stateDir },
      {
        siteDir: root,
        env: {},
        vendorDeps: { fetchImpl: async () => { throw new Error("unexpected fetch"); }, sleepImpl: noSleep, maxRetries: 0 },
        nowIso: `${addDays(extraDate, 1)}T06:30:00.000Z`,
      },
    );
    const llmsAfterDaily = readFileSync(join(root, "llms.txt"), "utf8");
    assert.ok(llmsAfterDaily.includes("$49,234.56"));
    assert.ok(llmsAfterDaily.includes(`Block height: ${liveHeight}`));
  });

  test("backfillFilledGoldRows backfills Monday filled gold at 06:30 UTC after 03:30 UTC NY-midnight cutoff, and workers escalate sustained outages", async () => {
    const goldBefore = [
      { date: "2026-12-11", closeUsd: 3743.7, filled: false, sourceDate: "2026-12-11" },
      { date: "2026-12-12", closeUsd: 3743.7, filled: true, sourceDate: "2026-12-11" },
      { date: "2026-12-13", closeUsd: 3743.7, filled: true, sourceDate: "2026-12-11" },
      { date: "2026-12-14", closeUsd: 3743.7, filled: true, sourceDate: "2026-12-11" },
      { date: "2026-12-15", closeUsd: 3743.7, filled: true, sourceDate: "2026-12-11" },
    ];
    const bf = backfillFilledGoldRows(goldBefore, new Map([["2026-12-14", 3788.5]]));
    assert.equal(bf.backfilledCount, 1);
    assert.deepEqual(bf.gold[3], {
      date: "2026-12-14",
      closeUsd: 3788.5,
      filled: false,
      sourceDate: "2026-12-14",
    });
    // Subsequent filled row (Dec 15) must re-propagate from backfilled Dec 14!
    assert.deepEqual(bf.gold[4], {
      date: "2026-12-15",
      closeUsd: 3788.5,
      filled: true,
      sourceDate: "2026-12-14",
    });

    // Sustained live outage escalation: 1st & 2nd preserve untouched, 3rd marks stale=true & returns sustained-outage.
    const root = makeTempDir("btc-worker-sustained-outage-");
    const dataDir = join(root, "data");
    const stateDir = join(root, "state");
    await runDailyWorker(
      { mode: "daily", seedOnly: true, dataDir, stateDir },
      { siteDir: root, nowIso: "2026-12-13T12:00:00.000Z" },
    );

    const failFetch: typeof fetch = async () => {
      throw new Error("simulated sustained outage");
    };
    const r1 = await runLiveWorker(
      { mode: "live", seedOnly: false, dataDir, stateDir },
      { siteDir: root, vendorDeps: { fetchImpl: failFetch, sleepImpl: noSleep, maxRetries: 0 }, nowIso: "2026-12-13T12:03:00.000Z" },
    );
    const r2 = await runLiveWorker(
      { mode: "live", seedOnly: false, dataDir, stateDir },
      { siteDir: root, vendorDeps: { fetchImpl: failFetch, sleepImpl: noSleep, maxRetries: 0 }, nowIso: "2026-12-13T12:06:00.000Z" },
    );
    const r3 = await runLiveWorker(
      { mode: "live", seedOnly: false, dataDir, stateDir },
      { siteDir: root, vendorDeps: { fetchImpl: failFetch, sleepImpl: noSleep, maxRetries: 0 }, nowIso: "2026-12-13T12:09:00.000Z" },
    );
    assert.equal(r1.status, "preserved-on-outage");
    assert.equal(r2.status, "preserved-on-outage");
    assert.equal(r3.status, "sustained-outage");
    assert.equal(r3.degraded, true);

    const staleAfter3 = JSON.parse(readFileSync(join(dataDir, "live.json"), "utf8")) as LiveDocument;
    assert.equal(staleAfter3.spot.stale, true);
    assert.equal(staleAfter3.blockHeight.stale, true);
    // summary.json & /llms.txt must stay synced with live.json on sustained-outage!
    const summaryAfter3 = JSON.parse(readFileSync(join(dataDir, "summary.json"), "utf8")) as SummaryDocument;
    assert.equal(summaryAfter3.generatedAt, "2026-12-13T12:09:00.000Z");
    const llmsAfter3 = readFileSync(join(root, "llms.txt"), "utf8");
    assert.ok(llmsAfter3.includes("2026-12-13T12:09:00.000Z"));
    assert.ok(llmsAfter3.includes("Feed status: STALE (spot, blockHeight)"));

    // Sustained daily failure reports degraded=true instead of silent success.
    const d1 = await runDailyWorker(
      { mode: "daily", seedOnly: false, dataDir, stateDir },
      { siteDir: root, vendorDeps: { fetchImpl: failFetch, sleepImpl: noSleep, maxRetries: 0 }, nowIso: "2026-12-14T03:30:00.000Z" },
    );
    const d2 = await runDailyWorker(
      { mode: "daily", seedOnly: false, dataDir, stateDir },
      { siteDir: root, vendorDeps: { fetchImpl: failFetch, sleepImpl: noSleep, maxRetries: 0 }, nowIso: "2026-12-14T06:30:00.000Z" },
    );
    assert.equal(d1.degraded, false);
    assert.equal(d2.degraded, true);
    assert.ok(d2.degradedReason);
  });

  test("Coinbase v3 missing 24h pct falls back to 15m rolling candles; live worker refreshes llms.txt when models.json is corrupt and escalates sustained partial outages", async () => {
    const nowIso = "2026-12-14T00:05:00.000Z";
    const bar24hStartSec = Math.floor(Date.parse("2026-12-13T00:00:00.000Z") / 1000);
    const cbMissingPctQuote = await fetchCoinbaseSpot({
      nowIso,
      sleepImpl: noSleep,
      maxRetries: 0,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes("/api/v3/brokerage/market/products/BTC-USD")) {
          return jsonResponse({ price: "48000.00", price_percentage_change_24h: "" });
        }
        if (url.includes("/products/BTC-USD/candles")) {
          return jsonResponse([[bar24hStartSec, 45_900, 46_100, 46_000, 46_050, 10]]);
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    });
    const expectedPct = ((48_000 / 46_000) - 1) * 100;
    assert.ok(
      cbMissingPctQuote.change24hPct !== null &&
        Math.abs(cbMissingPctQuote.change24hPct - expectedPct) < 1e-4,
    );

    // Sustained partial outage (all BTC spot vendors fail 3x while mempool succeeds) + corrupt models.json.
    const root = makeTempDir("btc-worker-partial-outage-");
    const dataDir = join(root, "data");
    const stateDir = join(root, "state");
    const seed = loadSeedDataset();
    const baseHeight = seed.btc[seed.btc.length - 1].blockHeight;

    await runDailyWorker(
      { mode: "daily", seedOnly: true, dataDir, stateDir },
      { siteDir: root, nowIso: "2026-12-13T12:00:00.000Z" },
    );
    // Corrupt models.json while keeping valid daily-snapshot.json: /llms.txt must still refresh!
    writeFileSync(join(dataDir, "models.json"), "{corrupt-json");

    let heightTick = baseHeight + 100;
    const spotOnlyOutageFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("mempool.space")) {
        heightTick += 1;
        return new Response(String(heightTick), { status: 200 });
      }
      return new Response("down", { status: 503 });
    };

    const p1 = await runLiveWorker(
      { mode: "live", seedOnly: false, dataDir, stateDir },
      { siteDir: root, vendorDeps: { fetchImpl: spotOnlyOutageFetch, sleepImpl: noSleep, maxRetries: 0 }, nowIso: "2026-12-13T12:03:00.000Z" },
    );
    const p2 = await runLiveWorker(
      { mode: "live", seedOnly: false, dataDir, stateDir },
      { siteDir: root, vendorDeps: { fetchImpl: spotOnlyOutageFetch, sleepImpl: noSleep, maxRetries: 0 }, nowIso: "2026-12-13T12:06:00.000Z" },
    );
    const p3 = await runLiveWorker(
      { mode: "live", seedOnly: false, dataDir, stateDir },
      { siteDir: root, vendorDeps: { fetchImpl: spotOnlyOutageFetch, sleepImpl: noSleep, maxRetries: 0 }, nowIso: "2026-12-13T12:09:00.000Z" },
    );

    assert.equal(p1.status, "updated");
    assert.equal(p1.degraded, false);
    assert.equal(p2.degraded, false);
    assert.equal(p3.status, "updated");
    assert.equal(p3.degraded, true);
    assert.ok(p3.degradedReason?.includes("spot"));

    const llmsPartial = readFileSync(join(root, "llms.txt"), "utf8");
    assert.ok(llmsPartial.includes(`Block height: ${heightTick}`));
    assert.ok(llmsPartial.includes("2026-12-13T12:09:00.000Z"));
    assert.ok(llmsPartial.includes("Feed status: STALE (spot)"));

    // Recovery resets degraded back to false and clears STALE status in llms.txt.
    const recovered = await runLiveWorker(
      { mode: "live", seedOnly: false, dataDir, stateDir },
      {
        siteDir: root,
        vendorDeps: {
          fetchImpl: async (input) => {
            const url = String(input);
            if (url.includes("coinbase.com")) {
              return jsonResponse({ price: "48500.00", price_percentage_change_24h: "1.10" });
            }
            if (url.includes("mempool.space")) {
              return new Response(String(heightTick + 1), { status: 200 });
            }
            throw new Error(`Unexpected URL: ${url}`);
          },
          sleepImpl: noSleep,
          maxRetries: 0,
        },
        nowIso: "2026-12-13T12:12:00.000Z",
      },
    );
    assert.equal(recovered.degraded, false);
    const llmsRecovered = readFileSync(join(root, "llms.txt"), "utf8");
    assert.ok(llmsRecovered.includes("$48,500.00"));
    assert.equal(llmsRecovered.includes("Feed status: STALE"), false);
  });

  test("runDailyWorker 03:30 UTC -> 06:30 UTC end-to-end backfills Monday gold close after NY midnight and live worker picks it up", async () => {
    const root = makeTempDir("btc-worker-daily-0330-0630-");
    const dataDir = join(root, "data");
    const stateDir = join(root, "state");
    const seed = loadSeedDataset();
    // Seed ends 2026-12-12 (Sat). Advance Sunday 2026-12-13 + Monday 2026-12-14.
    assert.equal(seed.btc[seed.btc.length - 1].date, "2026-12-12");

    await runDailyWorker(
      { mode: "daily", seedOnly: true, dataDir, stateDir },
      { siteDir: root, nowIso: "2026-12-13T12:00:00.000Z" },
    );

    const monGoldBarSec = Math.floor(Date.parse("2026-12-14T05:00:00Z") / 1000); // Mon 00:00 EST
    const dailyFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("coinmetrics")) {
        return jsonResponse({
          data: [
            { time: "2026-12-13T00:00:00.000000000Z", PriceUSD: "47600.0", CapMVRVCur: "0.93", BlkCnt: "144" },
            { time: "2026-12-14T00:00:00.000000000Z", PriceUSD: "48100.0", CapMVRVCur: "0.94", BlkCnt: "145" },
          ],
        });
      }
      if (url.includes("yahoo.com")) {
        return jsonResponse({
          chart: {
            result: [
              {
                meta: { regularMarketTime: monGoldBarSec },
                timestamp: [monGoldBarSec],
                indicators: { quote: [{ close: [3799.25] }] },
              },
            ],
          },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    // 1. Tuesday 03:30 UTC = Monday 22:30 EST -> currentNyDate is still 2026-12-14, so Monday's Yahoo bar is excluded!
    const run0330 = await runDailyWorker(
      { mode: "daily", seedOnly: false, dataDir, stateDir },
      { siteDir: root, env: {}, vendorDeps: { fetchImpl: dailyFetch, sleepImpl: noSleep, maxRetries: 0 }, nowIso: "2026-12-15T03:30:00.000Z" },
    );
    assert.equal(run0330.asOfDate, "2026-12-14");
    assert.equal(run0330.appendedCount, 2);
    assert.equal(run0330.backfilledGoldCount, 0);
    const history0330 = decodeHistoryDocument(
      JSON.parse(readFileSync(join(dataDir, "history.json"), "utf8")),
    )!;
    assert.ok(history0330 !== null);
    assert.equal(history0330.rows[history0330.rows.length - 1].goldFilled, true);
    assert.equal(history0330.rows[history0330.rows.length - 1].gold, 3743.7);

    // Live worker runs between 03:30 and 06:30 UTC (still sees Friday 2026-12-11 gold).
    const liveFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("coinbase.com")) {
        return jsonResponse({ price: "48250.00", price_percentage_change_24h: "0.50" });
      }
      if (url.includes("mempool.space")) {
        return new Response(String(seed.btc[seed.btc.length - 1].blockHeight + 300), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };
    await runLiveWorker(
      { mode: "live", seedOnly: false, dataDir, stateDir },
      { siteDir: root, env: {}, vendorDeps: { fetchImpl: liveFetch, sleepImpl: noSleep, maxRetries: 0 }, nowIso: "2026-12-15T04:00:00.000Z" },
    );
    const liveBeforeBackfill = JSON.parse(readFileSync(join(dataDir, "live.json"), "utf8")) as LiveDocument;
    assert.equal(liveBeforeBackfill.gold.sourceDate, "2026-12-11");

    // 2. Tuesday 06:30 UTC = Tuesday 01:30 EST -> currentNyDate is now 2026-12-15, so Monday's Yahoo bar is accepted & backfilled!
    const run0630 = await runDailyWorker(
      { mode: "daily", seedOnly: false, dataDir, stateDir },
      { siteDir: root, env: {}, vendorDeps: { fetchImpl: dailyFetch, sleepImpl: noSleep, maxRetries: 0 }, nowIso: "2026-12-15T06:30:00.000Z" },
    );
    assert.equal(run0630.asOfDate, "2026-12-14");
    assert.equal(run0630.appendedCount, 0);
    assert.equal(run0630.backfilledGoldCount, 1);
    const history0630 = decodeHistoryDocument(
      JSON.parse(readFileSync(join(dataDir, "history.json"), "utf8")),
    )!;
    assert.ok(history0630 !== null);
    assert.equal(history0630.rows[history0630.rows.length - 1].goldFilled, false);
    assert.equal(history0630.rows[history0630.rows.length - 1].gold, 3799.25);

    // 3. Next live worker tick at 06:33 UTC automatically upgrades gold from Friday to backfilled Monday!
    await runLiveWorker(
      { mode: "live", seedOnly: false, dataDir, stateDir },
      { siteDir: root, env: {}, vendorDeps: { fetchImpl: liveFetch, sleepImpl: noSleep, maxRetries: 0 }, nowIso: "2026-12-15T06:33:00.000Z" },
    );
    const liveAfterBackfill = JSON.parse(readFileSync(join(dataDir, "live.json"), "utf8")) as LiveDocument;
    assert.equal(liveAfterBackfill.gold.sourceDate, "2026-12-14");
    assert.equal(liveAfterBackfill.gold.priceUsd, 3799.25);
    assert.equal(liveAfterBackfill.gold.filled, true); // 2026-12-14 !== 2026-12-15
  });

  test("Deribit funding outage fails over cleanly to Kraken Futures PF_XBTUSD with identical annualized clamping", async () => {
    const calledUrls: string[] = [];
    const fetchMock: typeof fetch = async (input) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes("deribit.com")) {
        return new Response("deribit unavailable", { status: 503 });
      }
      if (url.includes("futures.kraken.com/derivatives/api/v4/historicalfundingrates")) {
        const rates = Array.from({ length: 11 }, (_, h) => ({
          timestamp: `2026-12-13T${String(h).padStart(2, "0")}:00:00.000Z`,
          relativeFundingRate: 0.00001,
        }));
        // Extreme 12th-hour spike must clamp to +0.000625/hr (547.5%/yr)
        rates.push({
          timestamp: "2026-12-13T11:00:00.000Z",
          relativeFundingRate: 0.05,
        });
        return jsonResponse({ rates });
      }
      if (url.includes("futures.kraken.com/derivatives/api/v3/tickers")) {
        return jsonResponse({
          tickers: [
            {
              symbol: "PF_XBTUSD",
              fundingRate: 0.00001 * 50_000,
              markPrice: 50_000,
            },
          ],
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const dailyMap = await fetchDailyFundingSince("2026-12-13", "2026-12-13", {
      fetchImpl: fetchMock,
      sleepImpl: noSleep,
      maxRetries: 0,
    });
    const bar = dailyMap.get("2026-12-13");
    assert.ok(bar);
    assert.equal(bar.source, "kraken-futures");
    assert.equal(bar.sampleHours, 12);
    const expectedAnnualized = ((11 * 0.00001 + 0.000625) / 12) * 24 * 365 * 100;
    assert.ok(Math.abs(bar.annualizedPct - expectedAnnualized) < 1e-2);

    const liveRate = await fetchLiveFundingRate({
      fetchImpl: fetchMock,
      sleepImpl: noSleep,
      maxRetries: 0,
      nowIso: "2026-12-14T12:00:00.000Z",
    });
    assert.ok(liveRate);
    assert.equal(liveRate.source, "kraken-futures");
    assert.ok(Math.abs(liveRate.annualizedPct - 8.76) < 1e-2);
    assert.ok(calledUrls.some((u) => u.includes("deribit.com")));
    assert.ok(calledUrls.some((u) => u.includes("futures.kraken.com")));
  });

  test("backfillNullMvrvRows repairs delayed Coin Metrics CapMVRVCur and live worker falls back to lastKnownRealizedPrice", () => {
    const seed = loadSeedDataset();
    const lastBtc = seed.btc[seed.btc.length - 1];
    const nextDate = addDays(lastBtc.date, 1);

    const btcWithNullMvrv = [
      ...seed.btc,
      {
        date: nextDate,
        priceUsd: 47_662,
        mvrv: null,
        realizedPrice: null,
        blkCnt: 168,
        blockHeight: lastBtc.blockHeight + 168,
      },
    ];
    const goldExt = [
      ...seed.gold,
      { ...seed.gold[seed.gold.length - 1], date: nextDate, filled: true },
    ];
    const macroExt = [
      ...seed.macro,
      { ...seed.macro[seed.macro.length - 1], date: nextDate },
    ];
    const fundingExt = [
      ...seed.funding,
      { date: nextDate, annualizedPct: -5, sampleHours: 24, source: "deribit" as const },
    ];

    // Before Coin Metrics finalizes CapMVRVCur: live worker still scores all 5 pillars via lastKnownRealizedPrice!
    const built = buildDailyArtifacts(btcWithNullMvrv, goldExt, macroExt, fundingExt, `${nextDate}T23:59:59.000Z`);
    assert.equal(built.snapshot.latestBtc.realizedPrice, null);
    assert.equal(built.snapshot.lastKnownRealizedPrice, lastBtc.realizedPrice);

    const { live } = computeLiveDocuments(
      built.snapshot,
      {
        spotPriceUsd: 47_200,
        change24hPct: -1.2,
        spotSource: "coinbase",
        spotStale: false,
        spotAsOf: `${addDays(nextDate, 1)}T02:15:00.000Z`,
        blockHeight: lastBtc.blockHeight + 200,
        blockHeightSource: "mempool.space",
        blockHeightStale: false,
        blockHeightAsOf: `${addDays(nextDate, 1)}T02:15:00.000Z`,
        goldPriceUsd: goldExt[goldExt.length - 1].closeUsd,
        goldFilled: true,
        goldSourceDate: goldExt[goldExt.length - 1].sourceDate,
        goldSource: "comex-gc-f",
        goldStale: false,
        goldAsOf: `${goldExt[goldExt.length - 1].sourceDate}T21:00:00.000Z`,
      },
      `${addDays(nextDate, 1)}T02:15:00.000Z`,
    );
    const mvrvSig = live.signals.find((s) => s.id === "onchain-mvrv");
    assert.ok(mvrvSig && mvrvSig.effectiveWeight === 0.2);
    assert.ok(mvrvSig.displayReading !== "Unavailable");

    // Once Coin Metrics publishes CapMVRVCur, backfillNullMvrvRows repairs the row cleanly.
    const bf = backfillNullMvrvRows(btcWithNullMvrv, [
      {
        date: nextDate,
        priceUsd: 47_662,
        mvrv: 0.935,
        realizedPrice: 47_662 / 0.935,
        blkCnt: 168,
      },
    ]);
    assert.equal(bf.backfilledCount, 1);
    assert.equal(bf.btc[bf.btc.length - 1].mvrv, 0.935);
    assert.ok(Math.abs(bf.btc[bf.btc.length - 1].realizedPrice! - 47_662 / 0.935) < 1e-6);

    // backfillNullFundingRows repairs transiently missing recent funding bars cleanly.
    const fundingWithNull = [
      ...seed.funding,
      { date: nextDate, annualizedPct: null, sampleHours: 0, source: null },
    ];
    const fundBf = backfillNullFundingRows(
      fundingWithNull,
      new Map([[nextDate, { annualizedPct: -4.25, sampleHours: 24, source: "deribit" as const }]]),
    );
    assert.equal(fundBf.backfilledCount, 1);
    assert.deepEqual(fundBf.funding[fundBf.funding.length - 1], {
      date: nextDate,
      annualizedPct: -4.25,
      sampleHours: 24,
      source: "deribit",
    });
  });

  test("fetchCoinMetricsDailySince requests HashRate, handles null HashRate gracefully, and live worker computes live miner-floor spot ratio", async () => {
    let requestedUrl = "";
    const mockFetch: typeof fetch = async (input) => {
      requestedUrl = String(input);
      return new Response(
        JSON.stringify({
          data: [
            {
              time: "2026-12-13T00:00:00.000000000Z",
              PriceUSD: "47662.06",
              CapMVRVCur: "0.94",
              BlkCnt: "144",
              HashRate: "1050000000.5",
            },
            {
              time: "2026-12-14T00:00:00.000000000Z",
              PriceUSD: "46500.00",
              CapMVRVCur: "0.92",
              BlkCnt: "140",
              HashRate: null,
            },
          ],
          next_page_url: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const bars = await fetchCoinMetricsDailySince(
      "2026-12-13",
      {},
      { fetchImpl: mockFetch, sleepImpl: noSleep, maxRetries: 0 },
    );
    assert.ok(requestedUrl.includes("HashRate"));
    assert.equal(bars.length, 2);
    assert.equal(bars[0]!.hashRate, 1_050_000_000.5);
    assert.equal(bars[1]!.hashRate, null);

    // Live worker updates miner-floor ratio using live spot vs latest daily elecFloor, carrying daily asOfDate honestly
    const seed = loadSeedDataset();
    const built = buildDailyArtifacts(
      seed.btc,
      seed.gold,
      seed.macro,
      seed.funding,
      "2026-12-12T23:59:59.000Z",
    );
    const elecFloor = built.snapshot.latestMinerFloor!.elecFloor!;
    assert.ok(elecFloor > 40_000);
    const liveSpot = Math.round(elecFloor * 1.5);
    const { live } = computeLiveDocuments(
      built.snapshot,
      {
        spotPriceUsd: liveSpot,
        change24hPct: 5.0,
        spotSource: "coinbase",
        spotStale: false,
        spotAsOf: "2026-12-13T12:00:00.000Z",
        blockHeight: built.snapshot.latestBtc.blockHeight + 72,
        blockHeightSource: "mempool.space",
        blockHeightStale: false,
        blockHeightAsOf: "2026-12-13T12:00:00.000Z",
        goldPriceUsd: built.snapshot.latestGold.closeUsd,
        goldFilled: false,
        goldSourceDate: built.snapshot.latestGold.sourceDate,
        goldSource: "comex-gc-f",
        goldStale: false,
        goldAsOf: `${built.snapshot.latestGold.sourceDate}T21:00:00.000Z`,
      },
      "2026-12-13T12:00:00.000Z",
    );
    const mf = live.overlays.find((o) => o.id === "miner-floor");
    assert.ok(mf);
    assert.equal(mf.asOfDate, "2026-12-12");
    assert.equal(mf.modelValue, elecFloor);
    assert.ok(mf.ratio !== undefined && mf.ratio !== null && Math.abs(mf.ratio - liveSpot / elecFloor) < 0.002);
    assert.ok(
      mf.puellMultiple !== undefined &&
        mf.puellMultiple !== null &&
        mf.puellMultiple > built.models.minerFloor.latest.puellMultiple!,
      "Expected higher live spot to raise live Puell Multiple",
    );
    assert.ok(
      mf.puell50Price !== undefined &&
        mf.puell50Price !== null &&
        mf.puell50Price > 0,
    );

    // v8 snapshot missing latestMinerFloor or puellTail365IssuanceUsd is rejected so live worker rebuilds it cleanly
    const brokenSnap = structuredClone(built.snapshot) as unknown as Record<string, unknown>;
    delete brokenSnap.latestMinerFloor;
    assert.equal(isValidDailySnapshot(brokenSnap), false);
    const missingPuellSnap = structuredClone(built.snapshot) as unknown as Record<string, unknown>;
    delete missingPuellSnap.puellTail365IssuanceUsd;
    assert.equal(isValidDailySnapshot(missingPuellSnap), false);
    const zeroPuellSnap = structuredClone(built.snapshot) as unknown as Record<string, unknown>;
    zeroPuellSnap.puellTail365IssuanceUsd = [0];
    assert.equal(isValidDailySnapshot(zeroPuellSnap), false);
    const negPuellSnap = structuredClone(built.snapshot) as unknown as Record<string, unknown>;
    negPuellSnap.puellTail365IssuanceUsd = [-10];
    assert.equal(isValidDailySnapshot(negPuellSnap), false);
    const emptyPuellSnap = structuredClone(built.snapshot) as unknown as Record<string, unknown>;
    emptyPuellSnap.puellTail365IssuanceUsd = [];
    assert.equal(isValidDailySnapshot(emptyPuellSnap), false);
    const positionalNullSnap = structuredClone(built.snapshot) as unknown as Record<string, unknown>;
    positionalNullSnap.puellTail365IssuanceUsd = [
      ...built.snapshot.puellTail365IssuanceUsd.slice(0, -1),
      null,
    ];
    assert.equal(isValidDailySnapshot(positionalNullSnap), true);
    assert.equal(isValidDailySnapshot(built.snapshot), true);
  });

  test("QA audit regressions: zero BlkCnt guard, non-empty FRED CSV guard, Deribit 24h boundary inclusion, and live blockHeight clamp", async () => {
    // 1. Coin Metrics skips preliminary BlkCnt=0 rows
    const cmRows = await fetchCoinMetricsDailySince("2026-12-13", {}, {
      maxRetries: 0,
      sleepImpl: noSleep,
      fetchImpl: async () =>
        jsonResponse({
          data: [
            { time: "2026-12-13T00:00:00Z", PriceUSD: "47000", CapMVRVCur: "0.92", BlkCnt: "0" },
            { time: "2026-12-14T00:00:00Z", PriceUSD: "47500", CapMVRVCur: "0.93", BlkCnt: "144" },
          ],
        }),
    });
    assert.equal(cmRows.length, 1);
    assert.equal(cmRows[0]!.date, "2026-12-14");

    // 2. FRED throws when HTTP 200 returns an HTML maintenance page (0 valid observations)
    await assert.rejects(
      () =>
        fetchFredMacroMaps({
          maxRetries: 0,
          sleepImpl: noSleep,
          fetchImpl: async () =>
            new Response("<html><body>Maintenance</body></html>", { status: 200 }),
        }),
      /FRED CSV parsed 0 observations/,
    );

    // 3. Deribit funding query subtracts 1ms so exclusive start_timestamp captures all 24 hours including 00:00Z
    const start00Ms = Date.parse("2026-12-15T00:00:00Z");
    const deribitBars = await fetchDeribitDailyFundingSince(
      "2026-12-15",
      "2026-12-15",
      {
        maxRetries: 0,
        sleepImpl: noSleep,
        fetchImpl: async (input) => {
          const url = new URL(String(input));
          const reqStart = Number(url.searchParams.get("start_timestamp"));
          const result = Array.from({ length: 24 }, (_, h) => ({
            timestamp: start00Ms + h * 3_600_000,
            interest_1h: 0.00001,
          })).filter((r) => r.timestamp > reqStart); // simulate Deribit strict `>` filter
          return jsonResponse({ result });
        },
      },
    );
    assert.equal(deribitBars.get("2026-12-15")?.sampleHours, 24);
  });
});
