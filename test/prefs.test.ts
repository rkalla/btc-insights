import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  CHART_PRESETS,
  DEFAULT_PREFS,
  DEFAULT_SIGNAL_WEIGHTS,
  OVERLAY_KEYS,
  PREFS_STORAGE_KEY,
  applyPreset,
  buildShareableUrl,
  clearPrefsStorage,
  hasCustomSignalWeights,
  isCustomized,
  isOverlaySoloed,
  loadPrefsFromStorage,
  parsePrefsFromHash,
  resolveInitialPrefs,
  resolveTimeRangeDates,
  sanitizePrefs,
  sanitizeSignalWeights,
  savePrefsPatchToStorage,
  savePrefsToStorage,
  serializePrefsToHash,
  soloOverlay,
  syncDynamicTimeRange,
  toggleOverlay,
  updatePrefs,
  type StorageLike,
} from "../web/lib/prefs.ts";
import { HISTORY_COLUMN_KEYS } from "../shared/history.ts";
import { normalizeSignalWeights } from "../shared/composite.ts";
import {
  HISTORY_FEED_URL,
  LIVE_FEED_URL,
  MARKET_FEED_SCHEMA_VERSION,
  MODELS_FEED_URL,
  fetchValidatedJson,
  isValidHistoryDocument,
  isValidLiveDocument,
  isValidModelsDocument,
  shouldRefreshDailyFeeds,
} from "../web/lib/useMarketData.ts";
import {
  formatMonthsPostPeak,
  formatSignedPct,
  formatUsd,
  isFeedStale,
} from "../web/lib/format.ts";

function createMemoryStorage(initial: Record<string, string> = {}): StorageLike {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

describe("web/lib/prefs.ts persistence, presets & URL hash serialization", () => {
  test("DEFAULT_PREFS matches Full Atlas dark-first configuration", () => {
    assert.equal(PREFS_STORAGE_KEY, "btc-insights:prefs:v1");
    assert.equal(DEFAULT_PREFS.theme, "dark");
    assert.equal(DEFAULT_PREFS.preset, "full-atlas");
    assert.equal(DEFAULT_PREFS.yAxis, "log");
    assert.equal(DEFAULT_PREFS.xAxis, "time");
    assert.equal(DEFAULT_PREFS.dateFrom, "2010-07-18");
    assert.equal(DEFAULT_PREFS.dateTo, "2038-12-31");
    assert.equal(DEFAULT_PREFS.futureHorizon, true);
    assert.equal(DEFAULT_PREFS.subPanel, "composite");
    assert.equal(isCustomized(DEFAULT_PREFS), false);
  });

  test("all 6 chart presets apply exact expected axes, date windows, and overlays", () => {
    assert.equal(CHART_PRESETS.length, 6);

    const lightBase = updatePrefs(DEFAULT_PREFS, { theme: "light" });

    const bearFloor = applyPreset(lightBase, "bear-floor-hunter");
    assert.equal(bearFloor.theme, "light");
    assert.equal(bearFloor.preset, "bear-floor-hunter");
    assert.equal(bearFloor.dateFrom, "2014-01-01");
    assert.equal(bearFloor.dateTo, "2027-12-31");
    assert.equal(bearFloor.visibleOverlays.deepCapitulation, true);
    assert.equal(bearFloor.visibleOverlays.cycleLows, true);
    assert.equal(bearFloor.visibleOverlays.realizedPrice, true);
    assert.equal(bearFloor.visibleOverlays.sma200w, true);
    assert.equal(bearFloor.visibleOverlays.minerFloor, true);
    assert.equal(DEFAULT_PREFS.visibleOverlays.minerFloor, false);
    assert.equal(isCustomized(bearFloor), true);

    const krueger = applyPreset(DEFAULT_PREFS, "cycle-lows-log-log");
    assert.equal(krueger.xAxis, "log-block-height");
    assert.equal(krueger.yAxis, "log");
    assert.equal(krueger.visibleOverlays.cycleLows, true);

    const martis = applyPreset(DEFAULT_PREFS, "linear-channel");
    assert.equal(martis.yAxis, "linear");
    assert.equal(martis.xAxis, "time");
    assert.equal(martis.dateFrom, "2017-01-01");
    assert.equal(martis.dateTo, "2031-12-31");
    assert.equal(martis.visibleOverlays.linearChannel, true);

    const projVol = applyPreset(DEFAULT_PREFS, "projections-vol");
    assert.equal(projVol.dateFrom, "2017-01-01");
    assert.equal(projVol.dateTo, "2040-12-31");
    assert.equal(projVol.subPanel, "volatility");
    assert.equal(projVol.visibleOverlays.semiLogCagr, true);
    assert.equal(projVol.visibleOverlays.volCorridor, true);

    const cowen = applyPreset(DEFAULT_PREFS, "cowen-roadmap");
    assert.equal(cowen.dateFrom, "2018-01-01");
    assert.equal(cowen.dateTo, "2042-12-31");
    assert.equal(cowen.cyclePhaseShading, true);
    assert.equal(cowen.visibleOverlays.cowenMilestones, true);
  });

  test("sanitizePrefs safely recovers from corrupt, partial, or invalid schemas", () => {
    assert.deepEqual(sanitizePrefs(null), DEFAULT_PREFS);
    assert.deepEqual(sanitizePrefs("corrupt"), DEFAULT_PREFS);
    assert.deepEqual(sanitizePrefs([1, 2, 3]), DEFAULT_PREFS);

    const recovered = sanitizePrefs({
      version: 99,
      theme: "light",
      yAxis: "invalid-scale",
      xAxis: "log-block-height",
      dateFrom: "2035-01-01",
      dateTo: "2020-01-01", // inverted window -> fallback
      subPanel: "btc-gold",
      visibleOverlays: {
        powerLaw: false,
        cycleLows: "yes-please", // invalid type -> fallback
        unknownOverlay: true,
      },
    });

    assert.equal(recovered.version, 1);
    assert.equal(recovered.theme, "light");
    assert.equal(recovered.yAxis, "log");
    assert.equal(recovered.xAxis, "log-block-height");
    assert.equal(recovered.dateFrom, DEFAULT_PREFS.dateFrom);
    assert.equal(recovered.dateTo, DEFAULT_PREFS.dateTo);
    assert.equal(recovered.subPanel, "btc-gold");
    assert.equal(recovered.visibleOverlays.powerLaw, false);
    assert.equal(recovered.visibleOverlays.cycleLows, true);

    // Out-of-range valid dates clamp safely
    const clamped = sanitizePrefs({
      dateFrom: "2005-01-01",
      dateTo: "2099-01-01",
    });
    assert.equal(clamped.dateFrom, "2010-07-18");
    assert.equal(clamped.dateTo, "2045-12-31");

    // Non-existent calendar date rejected
    const badDate = sanitizePrefs({
      dateFrom: "2024-02-30",
      dateTo: "2030-01-01",
    });
    assert.equal(badDate.dateFrom, DEFAULT_PREFS.dateFrom);
    assert.equal(badDate.dateTo, "2030-01-01");
  });

  test("localStorage persistence saves, reloads, and handles corrupt or throwing storage", () => {
    const storage = createMemoryStorage();
    const custom = updatePrefs(applyPreset(DEFAULT_PREFS, "linear-channel"), {
      theme: "light",
      subPanel: "mvrv",
    });

    assert.equal(savePrefsToStorage(custom, storage), true);
    const loaded = loadPrefsFromStorage(storage);
    assert.deepEqual(loaded, custom);

    clearPrefsStorage(storage);
    assert.deepEqual(loadPrefsFromStorage(storage), DEFAULT_PREFS);

    const corruptStorage = createMemoryStorage({
      [PREFS_STORAGE_KEY]: "{broken json",
    });
    assert.deepEqual(loadPrefsFromStorage(corruptStorage), DEFAULT_PREFS);

    const throwingStorage: StorageLike = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {
        throw new Error("SecurityError");
      },
    };
    assert.equal(savePrefsToStorage(custom, throwingStorage), false);
    assert.deepEqual(loadPrefsFromStorage(throwingStorage), DEFAULT_PREFS);
  });

  test("URL hash serialization round-trips exact chart configs including empty overlays", () => {
    for (const preset of CHART_PRESETS) {
      const configured = applyPreset(DEFAULT_PREFS, preset.id);
      const hash = serializePrefsToHash(configured);
      const parsed = parsePrefsFromHash(hash, DEFAULT_PREFS);
      assert.equal(parsed.hasChartConfig, true);
      assert.deepEqual(parsed.prefs, configured);
    }

    // All overlays turned off must round-trip as all false via ov=none
    const allOff = OVERLAY_KEYS.reduce(
      (acc, key) =>
        acc.visibleOverlays[key] ? toggleOverlay(acc, key) : acc,
      updatePrefs(DEFAULT_PREFS, {
        yAxis: "linear",
        xAxis: "log-block-height",
        futureHorizon: false,
        cyclePhaseShading: true,
        extremeMarkers: false,
        subPanel: "hidden",
        dateFrom: "2018-06-01",
        dateTo: "2026-10-01",
      }),
    );
    const hash = serializePrefsToHash(allOff);
    assert.ok(hash.includes("ov=none"));
    const parsed = parsePrefsFromHash(hash, DEFAULT_PREFS);
    assert.equal(parsed.hasChartConfig, true);
    assert.deepEqual(parsed.prefs, allOff);
  });

  test("URL hash overrides localStorage on open, while unrelated hashes fall back to localStorage", () => {
    const stored = applyPreset(DEFAULT_PREFS, "bear-floor-hunter");
    const storage = createMemoryStorage({
      [PREFS_STORAGE_KEY]: JSON.stringify(stored),
    });

    // Empty or unrelated hash uses stored prefs
    const fromStorage = resolveInitialPrefs("", storage);
    assert.equal(fromStorage.fromHash, false);
    assert.deepEqual(fromStorage.prefs, stored);

    const unrelated = resolveInitialPrefs("#some-anchor", storage);
    assert.equal(unrelated.fromHash, false);
    assert.deepEqual(unrelated.prefs, stored);

    // Valid shareable hash overrides localStorage
    const shared = applyPreset(DEFAULT_PREFS, "cowen-roadmap");
    const shareUrl = buildShareableUrl(shared, "https://example.test/#old");
    const shareHash = shareUrl.slice(shareUrl.indexOf("#"));
    const fromHash = resolveInitialPrefs(shareHash, storage);
    assert.equal(fromHash.fromHash, true);
    assert.equal(fromHash.prefs.preset, "cowen-roadmap");
    assert.equal(fromHash.prefs.cyclePhaseShading, true);
    assert.equal(fromHash.prefs.dateTo, "2042-12-31");

    // Pre-minerFloor localStorage migration: saved Bear Floor Hunter migrates cleanly with minerFloor=true
    const legacyBearFloorRaw = {
      ...applyPreset(DEFAULT_PREFS, "bear-floor-hunter"),
      visibleOverlays: {
        powerLaw: false,
        cycleLows: true,
        logLogPeaks: false,
        realizedPrice: true,
        deepCapitulation: true,
        sma200w: true,
        sma200d: false,
        linearChannel: false,
        semiLogCagr: false,
        volCorridor: false,
        cowenMilestones: false,
      },
    };
    const migratedBearFloor = sanitizePrefs(legacyBearFloorRaw, DEFAULT_PREFS);
    assert.equal(migratedBearFloor.preset, "bear-floor-hunter");
    assert.equal(migratedBearFloor.visibleOverlays.minerFloor, true);

    // Pre-minerFloor custom localStorage preserves user overlays with minerFloor=false
    const legacyCustomRaw = {
      ...DEFAULT_PREFS,
      preset: "custom",
      visibleOverlays: {
        powerLaw: true,
        cycleLows: false,
        logLogPeaks: false,
        realizedPrice: false,
        deepCapitulation: false,
        sma200w: true,
        sma200d: false,
        linearChannel: false,
        semiLogCagr: false,
        volCorridor: false,
        cowenMilestones: false,
      },
    };
    const migratedCustom = sanitizePrefs(legacyCustomRaw, DEFAULT_PREFS);
    assert.equal(migratedCustom.visibleOverlays.powerLaw, true);
    assert.equal(migratedCustom.visibleOverlays.sma200w, true);
    assert.equal(migratedCustom.visibleOverlays.minerFloor, false);

    // Shared custom window without `tr` must NOT inherit recipient's `timeRangePreset`
    const storedWith1Y = updatePrefs(DEFAULT_PREFS, {
      timeRangePreset: "1Y",
      dateFrom: "2025-12-05",
      dateTo: "2026-12-05",
    });
    const storageWith1Y = createMemoryStorage({
      [PREFS_STORAGE_KEY]: JSON.stringify(storedWith1Y),
    });
    const customShared = updatePrefs(DEFAULT_PREFS, {
      timeRangePreset: "custom",
      dateFrom: "2018-01-01",
      dateTo: "2035-01-01",
      subPanel: "mvrv",
    });
    const customHash = serializePrefsToHash(customShared);
    const resolvedCustom = resolveInitialPrefs(customHash, storageWith1Y);
    assert.equal(resolvedCustom.fromHash, true);
    assert.equal(resolvedCustom.prefs.timeRangePreset, "custom");
    assert.equal(resolvedCustom.prefs.dateFrom, "2018-01-01");
    assert.equal(resolvedCustom.prefs.dateTo, "2035-01-01");
  });

  test("soloOverlay solos one overlay and un-soloing restores prior mask", () => {
    const start = DEFAULT_PREFS;
    const soloed = soloOverlay(start, "sma200w");
    assert.equal(isOverlaySoloed(soloed.visibleOverlays, "sma200w"), true);
    assert.equal(soloed.visibleOverlays.powerLaw, false);
    assert.equal(soloed.visibleOverlays.sma200w, true);

    const restored = soloOverlay(soloed, "sma200w", start.visibleOverlays);
    assert.equal(isOverlaySoloed(restored.visibleOverlays, "sma200w"), false);
    assert.deepEqual(restored.visibleOverlays, start.visibleOverlays);
  });

  test("resolveTimeRangeDates handles all 5 quick range presets", () => {
    const r1y = resolveTimeRangeDates("1Y", "2026-12-04");
    assert.equal(r1y.dateFrom, "2025-12-04");
    assert.equal(r1y.dateTo, "2026-12-04");
    assert.equal(r1y.futureHorizon, false);

    const rAll = resolveTimeRangeDates("all", "2026-12-04");
    assert.equal(rAll.dateFrom, "2010-07-18");
    assert.equal(rAll.dateTo, "2026-12-04");
    assert.equal(rAll.futureHorizon, false);

    const rAll2040 = resolveTimeRangeDates("all-2040", "2026-12-04");
    assert.equal(rAll2040.dateFrom, "2010-07-18");
    assert.equal(rAll2040.dateTo, "2040-12-31");
    assert.equal(rAll2040.futureHorizon, true);

    const rMid = resolveTimeRangeDates("2017-2035", "2026-12-04");
    assert.equal(rMid.dateFrom, "2017-01-01");
    assert.equal(rMid.dateTo, "2035-12-31");
  });

  test("W8: hasCustomSignalWeights & normalizeSignalWeights treat proportional scaling as default and zero/custom weights as custom", () => {
    assert.equal(hasCustomSignalWeights(DEFAULT_SIGNAL_WEIGHTS), false);
    assert.equal(
      hasCustomSignalWeights({
        "power-law": 0.4,
        "onchain-mvrv": 0.4,
        "technical-sma": 0.4,
        "macro-liquidity": 0.4,
        "derivatives-funding": 0.4,
      }),
      false,
    );
    assert.equal(
      hasCustomSignalWeights({
        "power-law": 1,
        "onchain-mvrv": 1,
        "technical-sma": 1,
        "macro-liquidity": 1,
        "derivatives-funding": 1,
      }),
      false,
    );

    // All-zero weights must be treated as custom (not silently default)
    const allZero = {
      "power-law": 0,
      "onchain-mvrv": 0,
      "technical-sma": 0,
      "macro-liquidity": 0,
      "derivatives-funding": 0,
    };
    assert.equal(normalizeSignalWeights(allZero), null);
    assert.equal(hasCustomSignalWeights(allZero), true);

    // Genuinely custom and invalid weights return true
    assert.equal(
      hasCustomSignalWeights({
        "power-law": 0.3,
        "onchain-mvrv": 0.5,
        "technical-sma": 0.1,
        "macro-liquidity": 0.05,
        "derivatives-funding": 0.05,
      }),
      true,
    );
    assert.equal(
      hasCustomSignalWeights({
        "power-law": -0.2,
        "onchain-mvrv": 0.2,
        "technical-sma": 0.2,
        "macro-liquidity": 0.2,
        "derivatives-funding": 0.2,
      }),
      true,
    );
    assert.equal(
      hasCustomSignalWeights({
        "power-law": Number.NaN,
        "onchain-mvrv": 0.2,
        "technical-sma": 0.2,
        "macro-liquidity": 0.2,
        "derivatives-funding": 0.2,
      }),
      true,
    );

    const normalized = normalizeSignalWeights({
      "power-law": 0.3,
      "onchain-mvrv": 0.5,
      "technical-sma": 0.1,
      "macro-liquidity": 0.05,
      "derivatives-funding": 0.05,
    });
    assert.deepEqual(normalized, {
      "power-law": 0.3,
      "onchain-mvrv": 0.5,
      "technical-sma": 0.1,
      "macro-liquidity": 0.05,
      "derivatives-funding": 0.05,
    });

    // Legacy v2 signal weights safely fall back to v3 defaults
    assert.deepEqual(
      sanitizeSignalWeights({ "power-law": 0.5, "btc-gold": 0.5 }),
      DEFAULT_SIGNAL_WEIGHTS,
    );
  });
});

describe("web/lib/useMarketData.ts & format.ts helpers", () => {
  test("shouldRefreshDailyFeeds detects newer onchainDaily timestamps and day rollover", () => {
    assert.equal(
      shouldRefreshDailyFeeds(
        "2026-12-04T00:00:00.000Z",
        "2026-12-04T00:00:00.000Z",
        "2026-12-04",
      ),
      false,
    );
    assert.equal(
      shouldRefreshDailyFeeds(
        "2026-12-04T00:00:00.000Z",
        "2026-12-05T00:15:00.000Z",
        "2026-12-04",
      ),
      true,
    );
    assert.equal(
      shouldRefreshDailyFeeds(null, "2026-12-05T00:15:00.000Z", "2026-12-04"),
      true,
    );
    assert.equal(shouldRefreshDailyFeeds(null, "invalid", "2026-12-04"), false);
  });

  test("document schema validators reject malformed payloads and URLs carry schema version", () => {
    assert.equal(isValidHistoryDocument(null), false);
    assert.equal(isValidHistoryDocument({ schemaVersion: 1, rows: [{}] }), false);
    const validColumnar = {
      schemaVersion: 3,
      encoding: "columnar",
      generatedAt: "2026-12-14T00:00:00.000Z",
      startDate: "2026-12-13",
      endDate: "2026-12-13",
      rowCount: 1,
      columns: Object.fromEntries(HISTORY_COLUMN_KEYS.map((k) => [k, [0]])),
    };
    assert.equal(isValidHistoryDocument(validColumnar), true);
    assert.equal(
      isValidHistoryDocument({
        ...validColumnar,
        columns: { ...validColumnar.columns, price: [] },
      }),
      false,
    );
    const missingColumn = { ...validColumnar, columns: { ...validColumnar.columns } };
    delete (missingColumn.columns as Record<string, unknown>).price;
    assert.equal(isValidHistoryDocument(missingColumn), false);
    assert.equal(isValidModelsDocument({ schemaVersion: 2 }), false);
    assert.equal(
      isValidModelsDocument({
        schemaVersion: 3,
        projections2027To2040: [],
        cowenRoadmap: [],
      }),
      false,
    );
    // Pre-#123 models.json missing puellStats is rejected so fetchValidatedJson retries with cache: "reload"
    assert.equal(
      isValidModelsDocument({
        schemaVersion: 3,
        projections2027To2040: [],
        cowenRoadmap: [],
        minerFloor: {
          assumptions: {},
          latest: {},
          floorStats: {},
        },
      }),
      false,
    );
    assert.equal(
      isValidModelsDocument({
        schemaVersion: 3,
        projections2027To2040: [],
        cowenRoadmap: [],
        minerFloor: {
          assumptions: {},
          latest: {},
          floorStats: {},
          puellStats: {
            smaWindowDays: 365,
            below050x: {},
          },
        },
      }),
      true,
    );
    assert.equal(isValidLiveDocument({ schemaVersion: 2 }), false);
    assert.equal(HISTORY_FEED_URL, `/data/history.json?v=${MARKET_FEED_SCHEMA_VERSION}`);
    assert.equal(MODELS_FEED_URL, `/data/models.json?v=${MARKET_FEED_SCHEMA_VERSION}`);
    assert.equal(LIVE_FEED_URL, `/data/live.json?v=${MARKET_FEED_SCHEMA_VERSION}`);
  });

  test("fetchValidatedJson succeeds on valid first response with cache: default", async () => {
    const originalFetch = globalThis.fetch;
    const calls: Array<{ url: string; cache: RequestCache | undefined }> = [];
    globalThis.fetch = (async (input, init) => {
      calls.push({ url: String(input), cache: init?.cache });
      return new Response(JSON.stringify({ schemaVersion: 3, rows: [{ date: "2026-12-13" }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    try {
      const result = await fetchValidatedJson(
        HISTORY_FEED_URL,
        isValidHistoryDocument,
        "Malformed /data/history.json",
      );
      assert.equal(result.schemaVersion, 3);
      assert.deepEqual(calls, [{ url: HISTORY_FEED_URL, cache: "default" }]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("fetchValidatedJson retries once with cache: reload when stale v2 payload is cached", async () => {
    const originalFetch = globalThis.fetch;
    const calls: Array<{ url: string; cache: RequestCache | undefined }> = [];
    globalThis.fetch = (async (input, init) => {
      calls.push({ url: String(input), cache: init?.cache });
      const body =
        calls.length === 1
          ? { schemaVersion: 2, rows: [{ date: "2026-12-01" }] }
          : { schemaVersion: 3, rows: [{ date: "2026-12-13" }] };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    try {
      const result = await fetchValidatedJson(
        HISTORY_FEED_URL,
        isValidHistoryDocument,
        "Malformed /data/history.json",
      );
      assert.equal(result.schemaVersion, 3);
      assert.deepEqual(calls, [
        { url: HISTORY_FEED_URL, cache: "default" },
        { url: HISTORY_FEED_URL, cache: "reload" },
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("fetchValidatedJson retries once with cache: reload on SyntaxError from corrupt cached JSON", async () => {
    const originalFetch = globalThis.fetch;
    const calls: Array<{ url: string; cache: RequestCache | undefined }> = [];
    globalThis.fetch = (async (input, init) => {
      calls.push({ url: String(input), cache: init?.cache });
      const text =
        calls.length === 1
          ? "{truncated-json"
          : JSON.stringify({ schemaVersion: 3, rows: [{ date: "2026-12-13" }] });
      return new Response(text, {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    try {
      const result = await fetchValidatedJson(
        HISTORY_FEED_URL,
        isValidHistoryDocument,
        "Malformed /data/history.json",
      );
      assert.equal(result.schemaVersion, 3);
      assert.deepEqual(calls, [
        { url: HISTORY_FEED_URL, cache: "default" },
        { url: HISTORY_FEED_URL, cache: "reload" },
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("fetchValidatedJson does not retry when initial cache is already reload", async () => {
    const originalFetch = globalThis.fetch;
    let callCount = 0;
    globalThis.fetch = (async () => {
      callCount += 1;
      return new Response(JSON.stringify({ schemaVersion: 2, rows: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    try {
      await assert.rejects(
        () =>
          fetchValidatedJson(
            HISTORY_FEED_URL,
            isValidHistoryDocument,
            "Malformed /data/history.json",
            { cache: "reload" },
          ),
        /Malformed \/data\/history\.json/,
      );
      assert.equal(callCount, 1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("fetchValidatedJson throws errorMessage when both default and reload payloads fail validation", async () => {
    const originalFetch = globalThis.fetch;
    let callCount = 0;
    globalThis.fetch = (async () => {
      callCount += 1;
      return new Response(JSON.stringify({ schemaVersion: 2, rows: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    try {
      await assert.rejects(
        () =>
          fetchValidatedJson(
            HISTORY_FEED_URL,
            isValidHistoryDocument,
            "Malformed /data/history.json",
          ),
        /Malformed \/data\/history\.json/,
      );
      assert.equal(callCount, 2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("fetchValidatedJson propagates HTTP errors immediately without retrying", async () => {
    const originalFetch = globalThis.fetch;
    let callCount = 0;
    globalThis.fetch = (async () => {
      callCount += 1;
      return new Response("Server Error", { status: 500 });
    }) as typeof fetch;

    try {
      await assert.rejects(
        () =>
          fetchValidatedJson(
            HISTORY_FEED_URL,
            isValidHistoryDocument,
            "Malformed /data/history.json",
          ),
        /HTTP 500/,
      );
      assert.equal(callCount, 1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("format utilities handle staleness threshold (>30m), sub-dollar prices, and signed percentages", () => {
    const now = Date.parse("2026-12-05T14:00:00.000Z");
    assert.equal(isFeedStale("2026-12-05T13:30:01.000Z", now), false);
    assert.equal(isFeedStale("2026-12-05T13:30:00.000Z", now), false);
    assert.equal(isFeedStale("2026-12-05T13:29:59.000Z", now), true);
    assert.equal(isFeedStale("not-a-timestamp", now), true);

    assert.equal(formatUsd(0), "$0");
    assert.equal(formatUsd(-0), "$0");
    assert.equal(formatUsd(0, { compact: true }), "$0");
    assert.equal(formatUsd(-0, { compact: true }), "$0");
    assert.equal(formatUsd(0, { decimals: 2 }), "$0.00");
    assert.equal(formatUsd(0.08), "$0.08");
    assert.equal(formatUsd(126_200, { compact: true }), "$126.2k");
    assert.equal(formatUsd(999_949, { compact: true }), "$999.9k");
    assert.equal(formatUsd(999_950, { compact: true }), "$1.00M");
    assert.equal(formatUsd(999_990, { compact: true }), "$1.00M");
    assert.equal(formatUsd(-999_990, { compact: true }), "-$1.00M");
    assert.equal(formatUsd(999.6, { compact: true }), "$1.00k");
    assert.equal(formatUsd(9_999_900, { compact: true }), "$10.0M");
    assert.equal(formatUsd(1_250_000, { compact: true }), "$1.25M");
    assert.equal(formatSignedPct(-0.001, 1), "0.0%");
    assert.equal(formatSignedPct(4.25, 1), "+4.3%");
    assert.equal(formatMonthsPostPeak(0), "At ATH");
    assert.equal(formatMonthsPostPeak(365), "12.0 mo post-peak");
  });

  test("syncDynamicTimeRange rolls 1Y, cycle, and all forward while savePrefsPatchToStorage prevents cross-tab clobbering", () => {
    const stale1Y = updatePrefs(DEFAULT_PREFS, {
      dateFrom: "2025-12-01",
      dateTo: "2026-12-01",
      futureHorizon: false,
      timeRangePreset: "1Y",
    });
    const synced1Y = syncDynamicTimeRange(stale1Y, "2026-12-18");
    assert.equal(synced1Y.dateTo, "2026-12-18");
    assert.equal(synced1Y.dateFrom, "2025-12-18");
    assert.equal(synced1Y.timeRangePreset, "1Y");

    const customPrefs = updatePrefs(DEFAULT_PREFS, {
      dateFrom: "2020-01-01",
      dateTo: "2024-01-01",
      timeRangePreset: "custom",
    });
    assert.equal(syncDynamicTimeRange(customPrefs, "2026-12-18"), customPrefs);

    const store = new Map<string, string>();
    const mockStorage: StorageLike = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => {
        store.set(k, v);
      },
      removeItem: (k) => {
        store.delete(k);
      },
    };

    // Tab A sets Linear Channel preset
    savePrefsToStorage(applyPreset(DEFAULT_PREFS, "linear-channel"), mockStorage);
    // Tab B (/simulator/) updates customSignalWeights via patch
    savePrefsPatchToStorage(
      {
        customSignalWeights: {
          "power-law": 0.6,
          "onchain-mvrv": 0.1,
          "technical-sma": 0.1,
          "macro-liquidity": 0.1,
          "derivatives-funding": 0.1,
        },
      },
      mockStorage,
    );
    // Tab C (/insights/) toggles theme via patch
    savePrefsPatchToStorage({ theme: "light" }, mockStorage);

    const finalPrefs = loadPrefsFromStorage(mockStorage);
    assert.equal(finalPrefs.preset, "linear-channel");
    assert.equal(finalPrefs.theme, "light");
    assert.equal(finalPrefs.customSignalWeights["power-law"], 0.6);
  });
});
