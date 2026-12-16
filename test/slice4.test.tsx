import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, test } from "vitest";
import {
  computeSignalBacktests,
  computeSignalDetailedBacktests,
  simulateDcaComparison,
  simulateDcaEquityCurve,
} from "../shared/backtest.ts";
import { CORE_SIGNAL_IDS } from "../shared/composite.ts";
import {
  CORE_SIGNAL_WEIGHTS,
  type HistoryDocument,
  type LiveDocument,
  type ModelsDocument,
} from "../shared/types.ts";
import { buildDailyArtifacts } from "../worker/daily.ts";
import { loadSeedDataset } from "../worker/run.ts";
import {
  BacktestLab,
  buildBacktestChartOption,
  computeLiveCustomComposite,
} from "../web/components/BacktestLab.tsx";
import {
  buildMasterChartOption,
  prepareChartDataset,
} from "../web/lib/chartData.ts";
import {
  PersonalDrawer,
  computeSizingPreview,
  formatZoneStripAmounts,
} from "../web/components/PersonalDrawer.tsx";
import { SignalGrid } from "../web/components/SignalGrid.tsx";
import {
  VolatilityLab,
  buildCycleRoadmapRows,
  buildVolatilityExplorerOption,
} from "../web/components/VolatilityLab.tsx";
import {
  DEFAULT_LOCAL_SIZING,
  DEFAULT_PREFS,
  DEFAULT_SIGNAL_WEIGHTS,
  PREFS_STORAGE_KEY,
  SIZING_STORAGE_KEY,
  applyPreset,
  clearLocalSizingStorage,
  hasCustomSignalWeights,
  loadLocalSizingFromStorage,
  loadPrefsFromStorage,
  sanitizeLocalSizing,
  sanitizePrefs,
  saveLocalSizingToStorage,
  savePrefsToStorage,
  serializePrefsToHash,
  updatePrefs,
  type SignalWeightsMap,
  type StorageLike,
} from "../web/lib/prefs.ts";

function createMemoryStorage(
  initial: Record<string, string> = {},
): StorageLike {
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

let history: HistoryDocument;
let models: ModelsDocument;
let live: LiveDocument;

beforeAll(() => {
  const seed = loadSeedDataset();
  const built = buildDailyArtifacts(
    seed.btc,
    seed.gold,
    seed.macro,
    seed.funding,
    "2026-12-12T13:00:00.000Z",
  );
  history = built.history;
  models = built.models;
  live = built.initialLive;
});

describe("Slice 4: Client-side backtest math matches worker outputs 1:1", () => {
  test("simulateDcaEquityCurve under default weights matches worker models.backtest.dcaComparison 1:1", () => {
    const workerDca = models.backtest.dcaComparison;
    const directWorker = simulateDcaComparison(history.rows);
    const clientSim = simulateDcaEquityCurve(history.rows);

    assert.deepEqual(clientSim.summary, directWorker);
    assert.deepEqual(clientSim.summary, workerDca);
    assert.ok(
      clientSim.points.length === workerDca.weeks ||
        clientSim.points.length === workerDca.weeks + 1,
    );

    const lastPt = clientSim.points[clientSim.points.length - 1];
    assert.equal(lastPt.date, workerDca.endDate);
    assert.ok(
      Math.abs(lastPt.dynamicEffectiveBtc - workerDca.dynamicDcaBtc) < 1e-12,
    );
    assert.ok(Math.abs(lastPt.steadyBtc - workerDca.steadyDcaBtc) < 1e-12);
    assert.ok(
      Math.abs(
        clientSim.dynamicFinalValueUsd - workerDca.dynamicDcaBtc * lastPt.price,
      ) < 1e-6,
    );
    assert.ok(
      Math.abs(
        clientSim.dynamicFinalValueUsd -
          (clientSim.actualDynamicBtc * lastPt.price + clientSim.unspentCashUsd),
      ) < 1e-6,
    );
    assert.ok(clientSim.steadyMaxDrawdownPct <= 0);
    assert.ok(clientSim.steadyMaxDrawdownPct >= -100);
    assert.ok(clientSim.dynamicMaxDrawdownPct <= 0);
    assert.ok(clientSim.dynamicMaxDrawdownPct >= -100);
  });

  test("computeSignalDetailedBacktests 2012-Present and full-history Value horizons match worker models.backtest.signals 1:1", () => {
    // Default (2012-01-01) matches models.backtest.signals and SignalGrid 1:1
    const detailed2012 = computeSignalDetailedBacktests(history.rows, {
      startDate: "2012-01-01",
      valueThresholdScore: 30,
      overheatedThresholdScore: 70,
    });
    const workerSignals2012 = computeSignalBacktests(history.rows, 30);

    assert.equal(detailed2012.length, 5);
    assert.equal(workerSignals2012.length, 5);

    for (let i = 0; i < 5; i += 1) {
      assert.equal(detailed2012[i].signalId, workerSignals2012[i].signalId);
      assert.equal(detailed2012[i].startDate, models.backtest.signals[i].startDate);
      assert.deepEqual(
        detailed2012[i].valueHorizons,
        models.backtest.signals[i].horizons,
      );
      assert.deepEqual(
        detailed2012[i].valueHorizons,
        workerSignals2012[i].horizons,
      );
    }

    // Explicit full-history (startDate: null) still matches 1:1 between detailed and summary builders
    const fullDetailed = computeSignalDetailedBacktests(history.rows, {
      startDate: null,
      valueThresholdScore: 30,
      overheatedThresholdScore: 70,
    });
    const workerSignalsFull = computeSignalBacktests(history.rows, 30, {
      startDate: null,
    });
    for (let i = 0; i < 5; i += 1) {
      assert.deepEqual(
        fullDetailed[i].valueHorizons,
        workerSignalsFull[i].horizons,
      );
    }

    // 2012–Present detailed backtest check (Value & Overheated)
    for (const s of detailed2012) {
      assert.equal(s.valueHorizons.length, 3);
      assert.equal(s.overheatedHorizons.length, 3);
      assert.equal(s.baseRateHorizons.length, 3);
      for (const h of [...s.valueHorizons, ...s.overheatedHorizons]) {
        assert.ok(h.wilson90Lower <= h.episodeWinRate + 1e-3);
        assert.ok(h.p25ReturnPct <= h.medianReturnPct + 1e-9);
        assert.ok(h.medianReturnPct <= h.p75ReturnPct + 1e-9);
      }
    }
  });

  test("client-side custom-weight backtest runs in <20ms and handles edge cases cleanly", () => {
    const customWeights: SignalWeightsMap = {
      "power-law": 0.0,
      "onchain-mvrv": 0.5,
      "technical-sma": 0.0,
      "macro-liquidity": 0.5,
      "derivatives-funding": 0.0,
    };

    const t0 = performance.now();
    const customSim = simulateDcaEquityCurve(history.rows, {
      startDate: "2012-01-01",
      weeklyUsd: 100,
      weights: customWeights,
    });
    const elapsedMs = performance.now() - t0;

    assert.ok(
      elapsedMs < 20,
      `Expected client-side backtest recompute < 20ms, took ${elapsedMs.toFixed(2)}ms`,
    );
    assert.ok(customSim.summary.weeks > 700);
    assert.ok(Number.isFinite(customSim.summary.btcAlphaPct));

    // All-zero weights edge case -> neutral 50 score -> behaves like 1.0x steady DCA
    const zeroWeights: SignalWeightsMap = {
      "power-law": 0,
      "onchain-mvrv": 0,
      "technical-sma": 0,
      "macro-liquidity": 0,
      "derivatives-funding": 0,
    };
    const zeroSim = simulateDcaEquityCurve(history.rows, {
      startDate: "2018-01-01",
      weeklyUsd: 100,
      weights: zeroWeights,
    });
    assert.ok(Math.abs(zeroSim.summary.btcAlphaPct) < 1e-9);
    assert.ok(
      Math.abs(zeroSim.summary.dynamicDcaBtc - zeroSim.summary.steadyDcaBtc) <
        1e-12,
    );

    const zeroComposite = computeLiveCustomComposite(live, zeroWeights);
    assert.equal(zeroComposite.score, 50);

    // Inverted / empty window edge case -> zeroed clean output, no NaN
    const emptySim = simulateDcaEquityCurve(history.rows, {
      startDate: "2026-01-01",
      endDate: "2020-01-01",
      weeklyUsd: 100,
    });
    assert.equal(emptySim.summary.weeks, 0);
    assert.equal(emptySim.points.length, 0);
    assert.equal(emptySim.summary.btcAlphaPct, 0);
    assert.equal(emptySim.dynamicMaxDrawdownPct, 0);
  });
});

describe("Slice 4: Custom weights & local-only sizing persistence", () => {
  test("customSignalWeights persists under btc-insights:prefs:v1, survives applyPreset, and sanitizes bad input", () => {
    const storage = createMemoryStorage();
    const customWeights: SignalWeightsMap = {
      ...DEFAULT_SIGNAL_WEIGHTS,
      "onchain-mvrv": 0.4,
      "derivatives-funding": 0,
    };
    assert.equal(hasCustomSignalWeights(DEFAULT_SIGNAL_WEIGHTS), false);
    assert.equal(hasCustomSignalWeights(customWeights), true);

    const updated = updatePrefs(DEFAULT_PREFS, { customSignalWeights: customWeights });
    savePrefsToStorage(updated, storage);
    assert.ok(storage.getItem(PREFS_STORAGE_KEY)?.includes("onchain-mvrv"));

    const loaded = loadPrefsFromStorage(storage);
    assert.deepEqual(loaded.customSignalWeights, customWeights);

    // Switching chart preset must preserve user's custom signal weights
    const withPreset = applyPreset(loaded, "projections-vol");
    assert.deepEqual(withPreset.customSignalWeights, customWeights);

    // Corrupt weight values sanitize cleanly
    const recovered = sanitizePrefs({
      customSignalWeights: {
        "power-law": -5,
        "macro-liquidity": 999,
        "onchain-mvrv": Number.NaN,
        "derivatives-funding": "bad",
      },
    });
    assert.equal(recovered.customSignalWeights["power-law"], 0);
    assert.equal(recovered.customSignalWeights["macro-liquidity"], 1);
    assert.equal(
      recovered.customSignalWeights["onchain-mvrv"],
      CORE_SIGNAL_WEIGHTS["onchain-mvrv"],
    );
    assert.equal(
      recovered.customSignalWeights["derivatives-funding"],
      CORE_SIGNAL_WEIGHTS["derivatives-funding"],
    );

    // Returning visitor with legacy v2 default weights in localStorage migrates cleanly to v3 defaults
    const legacyV2Storage = createMemoryStorage({
      [PREFS_STORAGE_KEY]: JSON.stringify({
        version: 1,
        theme: "light",
        preset: "bear-floor-hunter",
        customSignalWeights: {
          "power-law": 0.15,
          "cycle-lows": 0.15,
          "log-log-peaks": 0.2,
          "onchain-mvrv": 0.2,
          "technical-sma": 0.15,
          "btc-gold": 0.15,
        },
      }),
    });
    const migrated = loadPrefsFromStorage(legacyV2Storage);
    assert.equal(migrated.theme, "light");
    assert.equal(hasCustomSignalWeights(migrated.customSignalWeights), false);
    assert.deepEqual(migrated.customSignalWeights, DEFAULT_SIGNAL_WEIGHTS);

    // Partial legacy object lacking both v3 new pillar keys also falls back to v3 defaults
    const partialLegacy = sanitizePrefs({
      customSignalWeights: {
        "power-law": 0.15,
        "onchain-mvrv": 0.2,
        "technical-sma": 0.15,
      },
    });
    assert.deepEqual(partialLegacy.customSignalWeights, DEFAULT_SIGNAL_WEIGHTS);
    assert.equal(hasCustomSignalWeights(partialLegacy.customSignalWeights), false);

    // computeLiveCustomComposite ignores inactive/warming-up pillars (effectiveWeight === 0)
    const liveWithWarmupFunding: LiveDocument = {
      ...live,
      signals: live.signals.map((s) =>
        s.id === "derivatives-funding"
          ? { ...s, score: 50, effectiveWeight: 0 }
          : { ...s, effectiveWeight: 0.25 },
      ),
    };
    const expectedActiveOnly =
      liveWithWarmupFunding.signals
        .filter((s) => s.effectiveWeight > 0)
        .reduce((acc, s) => acc + s.score * 0.25, 0);
    const customDefault = computeLiveCustomComposite(
      liveWithWarmupFunding,
      DEFAULT_SIGNAL_WEIGHTS,
    );
    assert.ok(
      Math.abs(customDefault.score - Math.round(expectedActiveOnly * 10) / 10) <
        0.15,
      `Expected inactive pillar to be ignored (~${expectedActiveOnly.toFixed(1)}), got ${customDefault.score}`,
    );
  });

  test("local sizing persists only in btc-insights:sizing:v1 and never appears in shareable URL hashes", () => {
    const storage = createMemoryStorage();
    const customSizing = {
      budgetUsd: 500,
      cadence: "monthly" as const,
      dryPowderUsd: 2500,
      targetAllocationPct: 15,
      currentAllocationPct: 8.5,
    };
    saveLocalSizingToStorage(customSizing, storage);
    assert.ok(storage.getItem(SIZING_STORAGE_KEY)?.includes("2500"));
    assert.deepEqual(loadLocalSizingFromStorage(storage), customSizing);

    // Shareable URL hash contains zero personal sizing info
    const hash = serializePrefsToHash(DEFAULT_PREFS);
    assert.equal(hash.includes("budget"), false);
    assert.equal(hash.includes("dryPowder"), false);
    assert.equal(hash.includes("2500"), false);

    // Sanitizer clamps out-of-range values
    const sanitized = sanitizeLocalSizing({
      budgetUsd: -100,
      cadence: "yearly",
      dryPowderUsd: 99_999_999,
      targetAllocationPct: 150,
      currentAllocationPct: null,
    });
    assert.equal(sanitized.budgetUsd, 0);
    assert.equal(sanitized.cadence, DEFAULT_LOCAL_SIZING.cadence);
    assert.equal(sanitized.dryPowderUsd, 10_000_000);
    assert.equal(sanitized.targetAllocationPct, 100);
    assert.equal(sanitized.currentAllocationPct, null);

    // Null dryPowderUsd (unconstrained) and 0 dryPowderUsd ($0 cap) are distinct and preserved
    assert.equal(DEFAULT_LOCAL_SIZING.dryPowderUsd, null);
    assert.equal(sanitizeLocalSizing({ dryPowderUsd: null }).dryPowderUsd, null);
    assert.equal(sanitizeLocalSizing({ dryPowderUsd: 0 }).dryPowderUsd, 0);

    clearLocalSizingStorage(storage);
    assert.deepEqual(loadLocalSizingFromStorage(storage), DEFAULT_LOCAL_SIZING);
  });
});

describe("Slice 4: Component rendering & Volatility/Backtest option builders", () => {
  test("SignalGrid renders all 11 model cards (5 core + 6 overlays), independence metrics, Base Rate, Δ vs Base, and 'Where This Model Breaks'", () => {
    const html = renderToStaticMarkup(
      <SignalGrid
        history={history}
        models={models}
        live={live}
        onSpotlightModel={() => {}}
      />,
    );

    const allIds = [
      ...CORE_SIGNAL_IDS,
      "cycle-lows",
      "log-log-peaks",
      "btc-gold",
      "cycle-phase",
      "linear-channel",
      "vol-corridor",
    ];
    for (const id of allIds) {
      assert.ok(
        html.includes(`data-testid="signal-card-${id}"`),
        `Expected card for ${id}`,
      );
      assert.ok(
        html.includes(`data-testid="breaks-box-${id}"`),
        `Expected 'Where This Model Breaks' box for ${id}`,
      );
      assert.ok(
        html.includes(`data-testid="spotlight-btn-${id}"`),
        `Expected Spotlight on Chart button for ${id}`,
      );
    }

    assert.ok(html.includes("Signal Breakdown"));
    assert.equal(html.includes("Layer 3 · The Proof"), false);
    assert.ok(html.includes("Where This Model Breaks"));
    assert.ok(html.includes("W90"));
    assert.ok(html.includes("Base Rate"));
    assert.ok(html.includes('data-testid="independence-metrics-strip"'));
    assert.ok(html.includes("Minimum-Torsion Meucci ENB"));
    assert.ok(html.includes("Fixed April 2020 Forecast (Unmodified)"));
    assert.ok(html.includes("Non-Voting Context"));
    assert.ok(html.includes("Core Voting"));
    assert.equal(html.includes("6 orthogonal Core Voting signals"), false);

    // SignalGrid computes logLogTrough from live overlay logLogPeak * models.logLogPeaks.troughMultiplier,
    // NOT from stale historical latestRow.models.logLogTrough.
    const liveShiftedPeak: LiveDocument = {
      ...live,
      overlays: live.overlays.map((o) =>
        o.id === "log-log-peaks" ? { ...o, modelValue: 200_000 } : o,
      ),
    };
    const shiftedHtml = renderToStaticMarkup(
      <SignalGrid
        history={history}
        models={models}
        live={liveShiftedPeak}
        onSpotlightModel={() => {}}
      />,
    );
    const expectedTroughRounded = Math.round(
      200_000 * models.logLogPeaks.troughMultiplier,
    ).toLocaleString("en-US");
    assert.ok(
      shiftedHtml.includes(`Trough band $${expectedTroughRounded}`),
      `Expected SignalGrid to render live trough band $${expectedTroughRounded}`,
    );

    // Miner Electrical Floor uses asymmetric floor-only color semantics (never rose/red above 1.25x)
    const elecFloor = models.minerFloor.latest.minerElecFloor ?? 50_000;
    const midBandLive: LiveDocument = {
      ...live,
      spot: { ...live.spot, priceUsd: elecFloor * 1.45 },
      overlays: live.overlays.map((o) =>
        o.id === "miner-floor" ? { ...o, modelValue: elecFloor, ratio: 1.45 } : o,
      ),
    };
    const midBandHtml = renderToStaticMarkup(
      <SignalGrid
        history={history}
        models={models}
        live={midBandLive}
        onSpotlightModel={() => {}}
      />,
    );
    const midGapMatch = midBandHtml.match(
      /style="color:([^"]+)"[^>]*data-testid="signal-gap-miner-floor"/,
    );
    assert.ok(midGapMatch, "Expected signal-gap-miner-floor style");
    assert.equal(midGapMatch[1], "var(--tone-amber)");

    const highRatioLive: LiveDocument = {
      ...live,
      spot: { ...live.spot, priceUsd: elecFloor * 2.1 },
      overlays: live.overlays.map((o) =>
        o.id === "miner-floor" ? { ...o, modelValue: elecFloor, ratio: 2.1 } : o,
      ),
    };
    const highRatioHtml = renderToStaticMarkup(
      <SignalGrid
        history={history}
        models={models}
        live={highRatioLive}
        onSpotlightModel={() => {}}
      />,
    );
    const highGapMatch = highRatioHtml.match(
      /style="color:([^"]+)"[^>]*data-testid="signal-gap-miner-floor"/,
    );
    assert.ok(highGapMatch);
    assert.equal(highGapMatch[1], "var(--text-secondary)");

    // Companion Puell Multiple row renders inside Miner Electrical Floor card with live values & asymmetric colors
    const stressPuellLive: LiveDocument = {
      ...live,
      overlays: live.overlays.map((o) =>
        o.id === "miner-floor"
          ? { ...o, puellMultiple: 0.42, puell50Price: 38_500 }
          : o,
      ),
    };
    const stressPuellHtml = renderToStaticMarkup(
      <SignalGrid
        history={history}
        models={models}
        live={stressPuellLive}
        onSpotlightModel={() => {}}
      />,
    );
    assert.ok(stressPuellHtml.includes('data-testid="miner-floor-puell-row"'));
    assert.ok(stressPuellHtml.includes("Puell Multiple (Rev / 365d Avg):"));
    assert.ok(stressPuellHtml.includes("0.42×"));
    assert.ok(stressPuellHtml.includes("0.50× line $38,500"));
    assert.ok(stressPuellHtml.includes("Price / 365D SMA"));
    assert.ok(
      stressPuellHtml.includes('style="color:var(--tone-emerald)">0.42×'),
      "Expected <0.50x Puell Multiple to highlight in emerald",
    );

    const elevatedPuellLive: LiveDocument = {
      ...live,
      overlays: live.overlays.map((o) =>
        o.id === "miner-floor"
          ? { ...o, puellMultiple: 1.85, puell50Price: 41_200 }
          : o,
      ),
    };
    const elevatedPuellHtml = renderToStaticMarkup(
      <SignalGrid
        history={history}
        models={models}
        live={elevatedPuellLive}
        onSpotlightModel={() => {}}
      />,
    );
    assert.ok(
      elevatedPuellHtml.includes('style="color:var(--text-primary)">1.85×'),
      "Expected >0.75x Puell Multiple to stay neutral (never rose/red)",
    );

    // Graceful fallback when paired with a legacy pre-#123 models.minerFloor (missing puellStats & latest Puell)
    const legacyModels = structuredClone(models) as unknown as Record<string, unknown>;
    const legacyMf = structuredClone(models.minerFloor) as unknown as Record<string, unknown>;
    delete legacyMf.puellStats;
    const legacyLatest = { ...(models.minerFloor.latest as unknown as Record<string, unknown>) };
    delete legacyLatest.puellMultiple;
    delete legacyLatest.puell50Price;
    legacyMf.latest = legacyLatest;
    legacyModels.minerFloor = legacyMf;

    const legacyLiveNoPuell: LiveDocument = {
      ...live,
      overlays: live.overlays.map((o) => {
        if (o.id !== "miner-floor") return o;
        const copy = { ...o };
        delete copy.puellMultiple;
        delete copy.puell50Price;
        return copy;
      }),
    };
    const legacyOldPairHtml = renderToStaticMarkup(
      <SignalGrid
        history={history}
        models={legacyModels as unknown as ModelsDocument}
        live={legacyLiveNoPuell}
        onSpotlightModel={() => {}}
      />,
    );
    assert.ok(legacyOldPairHtml.includes('data-testid="miner-floor-puell-row"'));
    assert.ok(legacyOldPairHtml.includes('style="color:var(--text-muted)">—</span>'));
    assert.equal(legacyOldPairHtml.includes("0.50× line"), false);
    assert.equal(legacyOldPairHtml.includes("&lt;0.50×:"), false);

    // Legacy pre-#123 models paired with new live.json still renders live Puell cleanly
    const legacyNewLiveHtml = renderToStaticMarkup(
      <SignalGrid
        history={history}
        models={legacyModels as unknown as ModelsDocument}
        live={stressPuellLive}
        onSpotlightModel={() => {}}
      />,
    );
    assert.ok(legacyNewLiveHtml.includes("0.42×"));
    assert.ok(legacyNewLiveHtml.includes("0.50× line $38,500"));
    assert.equal(legacyNewLiveHtml.includes("&lt;0.50×:"), false);

    // Non-finite or non-positive live Puell values fall back cleanly instead of rendering NaN× or negative numbers
    const corruptPuellLive: LiveDocument = {
      ...live,
      overlays: live.overlays.map((o) =>
        o.id === "miner-floor"
          ? { ...o, puellMultiple: Number.NaN, puell50Price: -100 }
          : o,
      ),
    };
    const corruptPuellHtml = renderToStaticMarkup(
      <SignalGrid
        history={history}
        models={legacyModels as unknown as ModelsDocument}
        live={corruptPuellLive}
        onSpotlightModel={() => {}}
      />,
    );
    assert.equal(corruptPuellHtml.includes("NaN"), false);
    assert.equal(corruptPuellHtml.includes("-$100"), false);
    assert.ok(corruptPuellHtml.includes('style="color:var(--text-muted)">—</span>'));
  });

  test("VolatilityLab roadmap & explorer render all 3 decay curves, Cycles 5-7 numbering, and troughMultiplier static floor", () => {
    const roadmap = buildCycleRoadmapRows(models);
    assert.equal(roadmap.length, 3);

    // Cycle numbering matches log-log-peaks.ts & HeroSpectrum (Cycles 5–7 Forward for 2029–2038)
    assert.equal(roadmap[0].studyLabel, "Cycle 5 Forward (2029–2030)");
    assert.equal(roadmap[1].studyLabel, "Cycle 6 Forward (2033–2034)");
    assert.equal(roadmap[2].studyLabel, "Cycle 7 Forward (2037–2038)");

    // Static bear floor sources models.logLogPeaks.troughMultiplier instead of hardcoded 0.23
    for (const row of roadmap) {
      assert.ok(
        Math.abs(
          row.staticBearFloor - row.logLogPeak * models.logLogPeaks.troughMultiplier,
        ) < 1e-6,
      );
    }

    // 2030 floor ~$100k–$125k, 2034 ~$190k–$245k, 2038 ~$335k–$430k
    const r2030 = roadmap[0];
    const r2034 = roadmap[1];
    const r2038 = roadmap[2];
    assert.equal(r2030.bearYear, 2030);
    assert.ok(r2030.compressedFloorMid >= 95_000 && r2030.compressedFloorMid <= 135_000);
    assert.ok(r2034.compressedFloorMid >= 185_000 && r2034.compressedFloorMid <= 260_000);
    assert.ok(r2038.compressedFloorMid >= 325_000 && r2038.compressedFloorMid <= 450_000);
    assert.ok(r2030.compressedFloorMid > r2030.staticBearFloor);

    for (const theme of ["dark", "light"] as const) {
      const opt = buildVolatilityExplorerOption(history, theme, {
        rawExponential: true,
        asymptoticGoldFloor: true,
        powerLawDecay: true,
        analogues: true,
      });
      const series = opt.series as Array<{ id?: string; markLine?: { data?: Array<{ yAxis?: number; label?: { position?: string } }> } }>;
      assert.ok(series.some((s) => s.id === "realized-vol-365"));
      assert.ok(series.some((s) => s.id === "vol-asymptotic-gold"));
      assert.ok(series.some((s) => s.id === "vol-power-law"));
      assert.ok(series.some((s) => s.id === "vol-raw-exp"));

      // Y-axis max must exceed the 187.3% 2011 realized vol peak so history is never clipped
      const yAxis = opt.yAxis as { max?: number };
      assert.ok((yAxis.max ?? 0) >= 200);

      // 22% (QQQ) and 15% (S&P 500/Gold) markLine labels must not share identical position
      const markData = series[0].markLine?.data ?? [];
      const qqqLine = markData.find((m) => m.yAxis === 22);
      const goldLine = markData.find((m) => m.yAxis === 15);
      assert.equal(qqqLine?.label?.position, "insideEndTop");
      assert.equal(goldLine?.label?.position, "insideEndBottom");

      // Mobile Volatility Explorer: left=42, right=12, insideStartTop/Bottom, shortened labels, distance=2
      const mobileVolOpt = buildVolatilityExplorerOption(
        history,
        theme,
        {
          rawExponential: true,
          asymptoticGoldFloor: true,
          powerLawDecay: true,
          analogues: true,
        },
        { isMobile: true },
      );
      const mobileGrid = mobileVolOpt.grid as { left?: number; right?: number };
      assert.equal(mobileGrid.left, 42);
      assert.equal(mobileGrid.right, 12);
      const mobileSeries = mobileVolOpt.series as Array<{
        markLine?: {
          data?: Array<{
            yAxis?: number;
            label?: {
              position?: string;
              formatter?: string;
              distance?: number;
              fontSize?: number;
            };
          }>;
        };
      }>;
      const mobileMarks = mobileSeries[0].markLine?.data ?? [];
      const mobNvda = mobileMarks.find((m) => m.yAxis === 50);
      const mobQqq = mobileMarks.find((m) => m.yAxis === 22);
      const mobGold = mobileMarks.find((m) => m.yAxis === 15);
      assert.equal(mobNvda?.label?.position, "insideStartTop");
      assert.equal(mobNvda?.label?.formatter, "NVDA ~50%");
      assert.equal(mobNvda?.label?.distance, 2);
      assert.equal(mobNvda?.label?.fontSize, 9.5);
      assert.equal(mobQqq?.label?.position, "insideStartTop");
      assert.equal(mobQqq?.label?.formatter, "QQQ ~22%");
      assert.equal(mobGold?.label?.position, "insideStartBottom");
      assert.equal(mobGold?.label?.formatter, "S&P/Gold ~15%");
    }

    // MasterChart ignores spotlightOverlay when the spotlit overlay is turned off
    const dataset = prepareChartDataset(history, models, live);
    const hiddenLinearPrefs = updatePrefs(DEFAULT_PREFS, {
      visibleOverlays: {
        ...DEFAULT_PREFS.visibleOverlays,
        linearChannel: false,
        powerLaw: true,
      },
    });
    const chartOpt = buildMasterChartOption(
      dataset,
      hiddenLinearPrefs,
      "linearChannel",
    );
    const plSeries = (
      chartOpt.series as Array<{ id?: string; lineStyle?: { opacity?: number } }>
    ).find((s) => s.id?.startsWith("powerLaw-") && s.id.endsWith("-hist"));
    assert.ok(plSeries && (plSeries.lineStyle?.opacity ?? 0) > 0.5);

    // MasterChart composite sub-panel uses v3 5-quintile bands (0-20, 40-60, 80-100, interval 20)
    // and BTC/Gold sub-panel labels series "BTC/Gold 4Y Z-Score" (not stale 52w).
    const compSubOpt = buildMasterChartOption(dataset, DEFAULT_PREFS, null);
    const compYAxis = (compSubOpt.yAxis as Array<{ interval?: number }>)[1];
    assert.equal(compYAxis?.interval, 20);
    const compSeries = (
      compSubOpt.series as Array<{
        id?: string;
        markArea?: { data?: Array<Array<{ yAxis?: number }>> };
      }>
    ).find((s) => s.id === "sub-composite");
    assert.deepEqual(
      compSeries?.markArea?.data?.map((band) => [band[0]?.yAxis, band[1]?.yAxis]),
      [
        [0, 20],
        [40, 60],
        [80, 100],
      ],
    );
    const bgSubOpt = buildMasterChartOption(
      dataset,
      updatePrefs(DEFAULT_PREFS, { subPanel: "btc-gold" }),
      null,
    );
    const bgSeries = (
      bgSubOpt.series as Array<{ id?: string; name?: string }>
    ).find((s) => s.id === "sub-btc-gold");
    assert.equal(bgSeries?.name, "BTC/Gold 4Y Z-Score");

    const html = renderToStaticMarkup(
      <VolatilityLab history={history} models={models} theme="dark" />,
    );
    assert.ok(html.includes('data-testid="volatility-lab"'));
    assert.ok(html.includes('data-testid="cycle-roadmap-table"'));
    assert.ok(html.includes('data-testid="cycle-roadmap-mobile-cards"'));
    assert.ok(html.includes('data-testid="roadmap-card-2030"'));
    assert.ok(html.includes('data-testid="roadmap-card-2034"'));
    assert.ok(html.includes('data-testid="roadmap-card-2038"'));
    assert.ok(html.includes("col-span-2 md:col-span-1"));
    assert.ok(html.includes("Cycles 5–7 Forward, 2029–2038"));
    assert.equal(html.includes("Cycles 4–6 Forward"), false);
    assert.ok(html.includes("Static -79% Floor"));
    assert.ok(html.includes('data-testid="volatility-explorer"'));
    assert.ok(html.includes("hardcoded parametric reference decay formulas"));
    assert.ok(html.includes('data-testid="volatility-symmetry-box"'));
    assert.ok(html.includes("-94%"));
    assert.ok(html.includes("-50%"));
  });

  test("W1 & W2: computeLiveCustomComposite preserves exact default score, proportional weights, and warming-up effective share redistribution", () => {
    // 1. Real seed live snapshot: default & 2x proportional weights match live.composite.score identically
    const defaultRes = computeLiveCustomComposite(live, DEFAULT_SIGNAL_WEIGHTS);
    const scaled2x: SignalWeightsMap = {
      "power-law": 0.4,
      "onchain-mvrv": 0.4,
      "technical-sma": 0.4,
      "macro-liquidity": 0.4,
      "derivatives-funding": 0.4,
    };
    const scaledRes = computeLiveCustomComposite(live, scaled2x);
    assert.equal(defaultRes.score, Math.round(live.composite.score * 10) / 10);
    assert.equal(scaledRes.score, defaultRes.score);

    // 2. Rounding-drift guard (12.7 vs 12.8): 1-decimal signal scores average to 12.78 -> 12.8,
    // while live.composite.score is 12.7; W1 short-circuit must return 12.7 identically.
    const liveRoundingCase: LiveDocument = {
      ...live,
      composite: {
        ...live.composite,
        score: 12.7,
        zoneId: "deep-value",
        zoneLabel: "Deep Value",
      },
      signals: [
        { ...live.signals[0]!, id: "power-law", score: 10.1, baseWeight: 0.2, effectiveWeight: 0.2 },
        { ...live.signals[1]!, id: "onchain-mvrv", score: 12.3, baseWeight: 0.2, effectiveWeight: 0.2 },
        { ...live.signals[2]!, id: "technical-sma", score: 14.5, baseWeight: 0.2, effectiveWeight: 0.2 },
        { ...live.signals[3]!, id: "macro-liquidity", score: 11.4, baseWeight: 0.2, effectiveWeight: 0.2 },
        { ...live.signals[4]!, id: "derivatives-funding", score: 15.6, baseWeight: 0.2, effectiveWeight: 0.2 },
      ],
    };
    assert.equal(
      computeLiveCustomComposite(liveRoundingCase, DEFAULT_SIGNAL_WEIGHTS).score,
      12.7,
    );
    assert.equal(computeLiveCustomComposite(liveRoundingCase, scaled2x).score, 12.7);

    // 3. W2: Warming-up / unavailable pillar (effectiveWeight === 0 && baseWeight > 0)
    // redistributes weights 25/25/25/25/0 and is surfaced in effectiveWeights + unavailableSignals.
    const liveWarmup: LiveDocument = {
      ...live,
      composite: { ...live.composite, score: 25.0 },
      signals: live.signals.map((s) =>
        s.id === "derivatives-funding"
          ? {
              ...s,
              score: 50,
              baseWeight: 0.2,
              effectiveWeight: 0,
              note: "Empirical-CDF warm-up gate (180d) active",
            }
          : { ...s, score: 20, baseWeight: 0.2, effectiveWeight: 0.25 },
      ),
    };
    const warmupCustom = computeLiveCustomComposite(liveWarmup, {
      "power-law": 0.2,
      "onchain-mvrv": 0.2,
      "technical-sma": 0.2,
      "macro-liquidity": 0.2,
      "derivatives-funding": 0.2,
    });
    assert.deepEqual(warmupCustom.unavailableSignals, ["derivatives-funding"]);
    assert.deepEqual(warmupCustom.effectiveWeights, {
      "power-law": 0.25,
      "onchain-mvrv": 0.25,
      "technical-sma": 0.25,
      "macro-liquidity": 0.25,
      "derivatives-funding": 0,
    });

    const onchainWeighted = computeLiveCustomComposite(liveWarmup, {
      "power-law": 0.4,
      "onchain-mvrv": 0.4,
      "technical-sma": 0.0,
      "macro-liquidity": 0.0,
      "derivatives-funding": 0.2,
    });
    assert.equal(onchainWeighted.effectiveWeights["power-law"], 0.5);
    assert.equal(onchainWeighted.effectiveWeights["onchain-mvrv"], 0.5);
    assert.equal(onchainWeighted.effectiveWeights["derivatives-funding"], 0);

    // BacktestLab renders single Importance -> Live readout & amber adjustment badge when live share diverges
    const warmupHtml = renderToStaticMarkup(
      <BacktestLab
        history={history}
        models={models}
        live={liveWarmup}
        theme="dark"
        customWeights={{ ...DEFAULT_SIGNAL_WEIGHTS }}
        onChangeCustomWeights={() => {}}
        onResetCustomWeights={() => {}}
      />,
    );
    assert.ok(warmupHtml.includes("Importance 20% → Live"));
    assert.ok(warmupHtml.includes("20.0% base → 25.0% live"));
    assert.ok(warmupHtml.includes("20.0% base → 0.0% live"));
  });

  test("BacktestLab renders 3-step plain-English UX, cash reserve KPI, chart modes (usd/btc/btc-actual), and W4 options", () => {
    const sim = simulateDcaEquityCurve(history.rows, { startDate: "2018-01-01" });
    for (const mode of ["usd", "btc", "btc-actual"] as const) {
      for (const theme of ["dark", "light"] as const) {
        const opt = buildBacktestChartOption(sim, mode, theme, { isMobile: true });
        assert.deepEqual(opt.legend, { show: false });
        const xAxis = opt.xAxis as { axisLabel?: { hideOverlap?: boolean } };
        assert.equal(xAxis.axisLabel?.hideOverlap, true);

        const series = opt.series as Array<{ id?: string; data?: Array<[number, number]> }>;
        const dyn = series.find((s) => s.id === "bt-dynamic");
        const steady = series.find((s) => s.id === "bt-steady");
        assert.ok(dyn && steady);
        assert.equal(
          series.some((s) => s.id === "bt-invested"),
          mode === "usd",
        );

        const lastPt = sim.points[sim.points.length - 1]!;
        const lastDynVal = dyn.data![dyn.data!.length - 1]![1];
        if (mode === "btc-actual") {
          assert.ok(Math.abs(lastDynVal - lastPt.dynamicBtc) < 1e-4);
        } else if (mode === "btc") {
          assert.ok(Math.abs(lastDynVal - lastPt.dynamicEffectiveBtc) < 1e-4);
        } else {
          assert.ok(Math.abs(lastDynVal - lastPt.dynamicValueUsd) < 0.02);
        }
      }
    }

    const html = renderToStaticMarkup(
      <BacktestLab
        history={history}
        models={models}
        live={live}
        theme="dark"
        customWeights={{ ...DEFAULT_SIGNAL_WEIGHTS }}
        onChangeCustomWeights={() => {}}
        onResetCustomWeights={() => {}}
      />,
    );
    assert.ok(html.includes('data-testid="backtest-lab"'));
    assert.ok(
      html.includes(
        "<h1[^>]*>Strategy Simulator: Dynamic DCA vs\\. Steady Weekly Buying</h1>",
      ) ||
        /<h1[^>]*>Strategy Simulator: Dynamic DCA vs\. Steady Weekly Buying<\/h1>/.test(
          html,
        ),
    );
    assert.ok(/<h2[^>]*>Step 1 · Choose Your Scenario<\/h2>/.test(html));
    assert.ok(/<h2[^>]*>Step 2 · Compare Outcomes<\/h2>/.test(html));
    assert.ok(
      /<h2[^>]*>Step 3 · Customize Signal Weights \(Optional\)<\/h2>/.test(html),
    );
    assert.ok(
      /<h2[^>]*>5-Quintile Regime Returns vs\. Unconditional BTC Base Rate/.test(
        html,
      ),
    );
    assert.equal(html.includes("<h3"), false);
    assert.equal(html.includes("shared/composite.ts"), false);
    assert.equal(html.includes("shared/backtest.ts"), false);
    assert.equal(html.includes("Zero API"), false);
    assert.equal(html.includes('data-testid="backtest-compute-badge"'), false);

    assert.ok(html.includes('data-testid="bt-takeaway-banner"'));
    assert.ok(html.includes('data-testid="bt-rolling-win-rate"'));
    assert.ok(html.includes('data-testid="bt-starting-reserve"'));
    assert.ok(html.includes('data-testid="bt-kpi-cash-reserve"'));
    assert.ok(html.includes('data-testid="bt-chart-mode-usd"'));
    assert.ok(html.includes('data-testid="bt-chart-mode-btc"'));
    assert.ok(html.includes('data-testid="bt-chart-mode-btc-actual"'));
    assert.ok(html.includes('data-testid="bt-chart-legend"'));
    assert.ok(html.includes('data-testid="bt-rules-toggle"'));
    assert.ok(html.includes('data-testid="use-in-sizing-cta"'));
    assert.ok(html.includes("Use this custom score in Today&#x27;s Sizing Calculator ↓") || html.includes("Use this custom score in Today's Sizing Calculator ↓"));
    assert.ok(html.includes('data-testid="zone-backtest-table"'));
    assert.ok(html.includes('data-testid="zone-backtest-base-rate"'));
    assert.ok(html.includes("Unconditional BTC Base Rate"));
    assert.ok(html.includes('data-testid="bt-window-2012"'));
    assert.ok(html.includes('data-testid="bt-window-2015"'));
    assert.ok(html.includes('data-testid="bt-window-2017"'));
    assert.ok(html.includes('data-testid="bt-window-2018"'));
    assert.ok(html.includes('data-testid="bt-window-2021"'));
    assert.ok(html.includes('data-testid="bt-window-1y"'));
    assert.ok(html.includes('data-testid="bt-window-custom"'));
    const windowOrder = Array.from(
      html.matchAll(/data-testid="(bt-window-[^"]+)"/g),
      (m) => m[1],
    );
    assert.deepEqual(windowOrder, [
      "bt-window-2012",
      "bt-window-2015",
      "bt-window-2017",
      "bt-window-2018",
      "bt-window-2021",
      "bt-window-1y",
      "bt-window-custom",
    ]);
    assert.ok(html.includes('data-testid="weight-preset-default"'));
    assert.ok(html.includes('data-testid="weight-preset-onchain"'));
    assert.ok(html.includes('data-testid="weight-preset-trend"'));
    assert.ok(html.includes('data-testid="weight-preset-equal"'));
    for (const id of CORE_SIGNAL_IDS) {
      assert.ok(html.includes(`data-testid="weight-slider-${id}"`));
      assert.ok(html.includes(`data-testid="weight-toggle-${id}"`));
      assert.ok(html.includes(`data-testid="weight-norm-${id}"`));
    }
    assert.ok(html.includes('data-testid="reset-weights-btn"'));
  });

  test("PersonalDrawer is collapsed by default and computes accurate sizing across extreme zones", () => {
    const collapsedHtml = renderToStaticMarkup(<PersonalDrawer live={live} />);
    assert.ok(collapsedHtml.includes('data-testid="personal-drawer-toggle"'));
    assert.equal(
      collapsedHtml.includes('data-testid="personal-drawer-content"'),
      false,
    );

    const openHtml = renderToStaticMarkup(
      <PersonalDrawer live={live} defaultOpen={true} />,
    );
    assert.ok(openHtml.includes('data-testid="personal-drawer-content"'));
    assert.ok(openHtml.includes("Browser-Local Only"));
    const budgetInputMatch = openHtml.match(/<input[^>]*id="sizing-budget-usd"[^>]*>/);
    assert.ok(budgetInputMatch, "Expected sizing-budget-usd input");
    assert.ok(budgetInputMatch[0].includes('step="any"'));
    if (live.composite.regimeBreak.active) {
      assert.ok(openHtml.includes('data-testid="sizing-regime-break-notice"'));
      assert.ok(openHtml.includes("Regime-Break Caution"));
    }

    // Deep value zone (score 5 -> 2.5x) with $200 dry powder reserve above $250 budget
    const deepVal = computeSizingPreview(
      {
        budgetUsd: 250,
        cadence: "weekly",
        dryPowderUsd: 200,
        targetAllocationPct: 10,
        currentAllocationPct: 6,
      },
      5,
      50_000,
      "Hold",
    );
    assert.equal(deepVal.multiplier, 2.5);
    assert.equal(deepVal.targetDeploymentUsd, 625);
    assert.equal(deepVal.effectiveDeploymentUsd, 450); // $250 + $200 dry powder
    assert.equal(deepVal.dryPowderDeltaUsd, -200);
    assert.ok(deepVal.allocationGuidance.includes("Under target"));

    // Extreme overheating zone (score 95 -> 0.0x) parks 100% into dry powder
    const overheated = computeSizingPreview(
      {
        budgetUsd: 250,
        cadence: "weekly",
        dryPowderUsd: 0,
        targetAllocationPct: 10,
        currentAllocationPct: 18,
      },
      95,
      150_000,
      "Active Distribution",
    );
    assert.equal(overheated.multiplier, 0);
    assert.equal(overheated.effectiveDeploymentUsd, 0);
    assert.equal(overheated.dryPowderDeltaUsd, 250);
    assert.ok(overheated.allocationGuidance.includes("Over target"));

    // Dry-powder continuity at 2.5x and $100 budget:
    // null = unconstrained ($250), 0 = capped at $0 extra ($100), 1 = $101
    const basePrefs = {
      budgetUsd: 100,
      cadence: "weekly" as const,
      targetAllocationPct: null,
      currentAllocationPct: null,
    };
    const unconstrained = computeSizingPreview(
      { ...basePrefs, dryPowderUsd: null },
      5,
      50_000,
      "Hold",
    );
    assert.equal(unconstrained.effectiveDeploymentUsd, 250);
    assert.equal(unconstrained.dryPowderDeltaUsd, 0);

    const zeroReserve = computeSizingPreview(
      { ...basePrefs, dryPowderUsd: 0 },
      5,
      50_000,
      "Hold",
    );
    assert.equal(zeroReserve.effectiveDeploymentUsd, 100);
    assert.equal(zeroReserve.dryPowderDeltaUsd, 0);

    const oneDollarReserve = computeSizingPreview(
      { ...basePrefs, dryPowderUsd: 1 },
      5,
      50_000,
      "Hold",
    );
    assert.equal(oneDollarReserve.effectiveDeploymentUsd, 101);
    assert.equal(oneDollarReserve.dryPowderDeltaUsd, -1);

    // Rounding-cliff parity: 19.96 rounds to 20.0 -> Value (1.5x), not Deep Value (2.5x)
    const cliff20 = computeSizingPreview(
      { ...basePrefs, dryPowderUsd: null },
      19.96,
      50_000,
      "Hold",
    );
    assert.equal(cliff20.zoneId, "value");
    assert.equal(cliff20.multiplier, 1.5);
    assert.equal(cliff20.effectiveDeploymentUsd, 150);

    const cliff80 = computeSizingPreview(
      {
        budgetUsd: 100,
        cadence: "weekly",
        dryPowderUsd: null,
        targetAllocationPct: 10,
        currentAllocationPct: 20,
      },
      79.96,
      120_000,
      "Hold",
    );
    assert.equal(cliff80.zoneId, "overheated");
    assert.equal(cliff80.multiplier, 0);
    assert.ok(cliff80.allocationGuidance.includes("overheated zone"));

    // Explicit zoneId overrides displayScore for overheated allocationGuidance as well
    const explicitElevated = computeSizingPreview(
      {
        budgetUsd: 100,
        cadence: "weekly",
        dryPowderUsd: null,
        targetAllocationPct: 10,
        currentAllocationPct: 20,
      },
      79.96,
      120_000,
      "Hold",
      "elevated",
    );
    assert.equal(explicitElevated.zoneId, "elevated");
    assert.equal(explicitElevated.allocationGuidance.includes("overheated zone"), false);
    assert.ok(explicitElevated.allocationGuidance.includes("macro zone is Elevated"));

    // PersonalDrawer 5-zone strip renders full untruncated labels & harmonized USD decimals
    assert.deepEqual(formatZoneStripAmounts(100), {
      "deep-value": "$250",
      value: "$150",
      neutral: "$100",
      elevated: "$50",
      overheated: "$0",
    });
    assert.deepEqual(formatZoneStripAmounts(50), {
      "deep-value": "$125",
      value: "$75",
      neutral: "$50",
      elevated: "$25",
      overheated: "$0",
    });
    assert.deepEqual(formatZoneStripAmounts(55), {
      "deep-value": "$137.50",
      value: "$82.50",
      neutral: "$55.00",
      elevated: "$27.50",
      overheated: "$0.00",
    });
    assert.deepEqual(formatZoneStripAmounts(500), {
      "deep-value": "$1.25k",
      value: "$750",
      neutral: "$500",
      elevated: "$250",
      overheated: "$0",
    });
    assert.deepEqual(formatZoneStripAmounts(0), {
      "deep-value": "$0",
      value: "$0",
      neutral: "$0",
      elevated: "$0",
      overheated: "$0",
    });

    assert.ok(openHtml.includes('data-testid="sizing-zone-strip"'));
    assert.ok(openHtml.includes(">Deep Value<"));
    assert.ok(openHtml.includes(">Overheated<"));
    const stripStart = openHtml.indexOf('data-testid="sizing-zone-strip"');
    const stripHtml = openHtml.slice(stripStart, stripStart + 2500);
    assert.equal(stripHtml.includes("truncate"), false);
  });
});
