import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  CORE_SIGNAL_IDS,
  MODEL_METADATA,
  applyRegimeBreakToPostures,
  buildLiveOverlayReadings,
  buildLiveSignalReadings,
  classifySignalStance,
  computeCompositeScore,
  evaluateRegimeBreak,
  formatGoldDrivenNote,
  getCompositeZone,
} from "../shared/composite.ts";
import { roundTo } from "../shared/math.ts";
import { evaluateLogLogPeak } from "../shared/models/log-log-peaks.ts";
import { evaluateBlendedPowerLaw } from "../shared/models/power-law.ts";
import { buildDailyArtifacts } from "../worker/daily.ts";
import { computeLiveDocuments } from "../worker/live.ts";
import { loadSeedDataset } from "../worker/run.ts";

describe("Composite Signal Architecture v3 — 5 Pillars, 5 Quintiles, Regime-Break Guard & Independence", () => {
  test("maps 0-100 across all 5 symmetric quintiles cleanly and includes metadata for all 12 models (5 core + 7 overlays)", () => {
    assert.equal(getCompositeZone(0).id, "deep-value");
    assert.equal(getCompositeZone(19.99).id, "deep-value");
    assert.equal(getCompositeZone(20).id, "value");
    assert.equal(getCompositeZone(40).id, "neutral");
    assert.equal(getCompositeZone(60).id, "elevated");
    assert.equal(getCompositeZone(80).id, "overheated");
    assert.equal(getCompositeZone(100).id, "overheated");

    assert.equal(MODEL_METADATA.length, 12);
    const core = MODEL_METADATA.filter((m) => m.category === "core");
    const overlays = MODEL_METADATA.filter((m) => m.category === "overlay");
    assert.equal(core.length, 5);
    assert.equal(overlays.length, 7);
    for (const c of core) assert.equal(c.weight, 0.2);
    for (const o of overlays) assert.equal(o.weight, 0);
    const minerMeta = overlays.find((m) => m.id === "miner-floor");
    assert.ok(minerMeta);
    assert.equal(minerMeta.weight, 0);
    assert.ok(minerMeta.whereItBreaks.length > 40);
    assert.ok(minerMeta.whereItBreaks.includes("Price / 365D SMA"));
    assert.ok(minerMeta.whereItBreaks.includes("0.50×"));
    assert.ok(minerMeta.whereItBreaks.includes("volatility compression"));
  });

  test("causally redistributes weights (25/25/25/25/0) when derivatives-funding is null during warmup", () => {
    const preWarmup = computeCompositeScore({
      "power-law": 40,
      "onchain-mvrv": 50,
      "technical-sma": 60,
      "macro-liquidity": 30,
      "derivatives-funding": null,
    });
    assert.equal(preWarmup.effectiveWeights["derivatives-funding"], 0);
    assert.equal(preWarmup.effectiveWeights["power-law"], 0.25);
    assert.equal(preWarmup.effectiveWeights["onchain-mvrv"], 0.25);
    assert.equal(preWarmup.effectiveWeights["technical-sma"], 0.25);
    assert.equal(preWarmup.effectiveWeights["macro-liquidity"], 0.25);
    assert.equal(preWarmup.score, 45);
    assert.equal(preWarmup.consensus.totalSignals, 4);

    const postWarmup = computeCompositeScore({
      "power-law": 40,
      "onchain-mvrv": 50,
      "technical-sma": 60,
      "macro-liquidity": 30,
      "derivatives-funding": 20,
    });
    for (const id of CORE_SIGNAL_IDS) {
      assert.equal(postWarmup.effectiveWeights[id], 0.2);
    }
    assert.equal(postWarmup.score, 40);
    assert.equal(postWarmup.consensus.totalSignals, 5);
  });

  test("Regime-Break Guard fires when spot is >20% below 200W SMA or Cycle Lows floor while preserving raw score", () => {
    const inactive = evaluateRegimeBreak({
      sma200wGapPct: -19.9,
      cycleLowsGapPct: -15.0,
    });
    assert.equal(inactive.active, false);
    assert.equal(inactive.triggers.length, 0);

    const activeBoth = evaluateRegimeBreak({
      sma200wGapPct: -30.4,
      cycleLowsGapPct: -31.7,
    });
    assert.equal(activeBoth.active, true);
    assert.equal(activeBoth.triggers.length, 2);
    assert.ok(activeBoth.caveat.includes("200W SMA"));
    assert.ok(activeBoth.caveat.includes("Cycle Lows Floor"));

    const zone = getCompositeZone(13.6);
    const postures = applyRegimeBreakToPostures(zone, activeBoth);
    assert.ok(postures.newCashPosture.includes("Regime-Break Caution"));
    assert.ok(postures.heldCoinsPosture.includes("Regime-Break Caution"));
  });

  test("empirical sanity: Oct 2025 ATH reaches Elevated, 2024-25 pullbacks stay > 35 (no false < 20), Dec 2026 scores Deep Value with Regime-Break Guard active", () => {
    const { btc, gold, macro, funding } = loadSeedDataset();
    const built = buildDailyArtifacts(
      btc,
      gold,
      macro,
      funding,
      "2026-12-12T12:00:00.000Z",
    );

    // Peak responsiveness (Safeguard #3)
    const peak2017 = built.history.rows.find((r) => r.date === "2017-12-16")!;
    const peak2021 = built.history.rows.find((r) => r.date === "2021-04-13")!;
    const aug2025 = built.history.rows.find((r) => r.date === "2025-08-13")!;
    const oct2025 = built.history.rows.find((r) => r.date === "2025-10-06")!;
    assert.ok(peak2017.compositeScore >= 85, `Expected 2017 peak >= 85, got ${peak2017.compositeScore}`);
    assert.ok(peak2021.compositeScore >= 85, `Expected 2021 peak >= 85, got ${peak2021.compositeScore}`);
    assert.ok(aug2025.compositeScore >= 70, `Expected Aug 2025 >= 70, got ${aug2025.compositeScore}`);
    assert.ok(oct2025.compositeScore >= 70, `Expected Oct 2025 ATH >= 70, got ${oct2025.compositeScore}`);

    // Zero false < 20 drift during 2024-2025 bull pullbacks (Safeguard #3)
    const bullRows = built.history.rows.filter(
      (r) => r.date >= "2024-01-01" && r.date <= "2025-10-06",
    );
    const bullMin = Math.min(...bullRows.map((r) => r.compositeScore));
    assert.ok(bullMin > 35, `Expected 2024-25 bull pullback floor > 35, got ${bullMin}`);

    // Dec 2026 deep bear: raw score Deep Value (<20) AND Regime-Break Guard active
    const latest = built.history.rows[built.history.rows.length - 1];
    assert.ok(latest.compositeScore < 20, `Expected Dec 2026 < 20, got ${latest.compositeScore}`);
    assert.equal(built.initialLive.composite.zoneId, "deep-value");
    assert.equal(built.initialLive.composite.regimeBreak.active, true);
    assert.equal(built.initialSummary.regimeBreakActive, true);
    assert.ok(built.llmsTxt.includes("REGIME-BREAK GUARD ACTIVE"));

    // Empirical independence metrics exported cleanly in models.json
    const indep = built.models.independence;
    assert.equal(indep.factorWeights.valuationPct, 60);
    assert.equal(indep.factorWeights.macroLiquidityPct, 20);
    assert.equal(indep.factorWeights.derivativesFundingPct, 20);
    assert.ok(indep.pillars5Levels.pcaNeff > 1.5);
    assert.ok(indep.pillars5Changes30d.pcaNeff > 1.8);
    assert.ok(indep.factorBlocks3Levels.meucciMinTorsionEnb > 2.3);
  });

  test("formats overlay readings cleanly without double negatives and handles symmetric gold-guard notes", () => {
    const overlays = buildLiveOverlayReadings({
      cycleLows: { floor: 65_000, gapPct: -30.8, score: 5 },
      logLogPeaks: { peak: 162_740, gapPct: -72.23, score: 12 },
      btcGold: {
        goldPriceUsd: 3_783.3,
        zScore: -0.45,
        score: 25,
        ratio: 22.1,
        goldDriven: true,
        goldDirection: "down",
        goldShare: 44.13,
        btcLegPct: 21.9,
        goldLegPct: 22.4,
      },
    });
    const ll = overlays.find((o) => o.id === "log-log-peaks")!;
    assert.equal(ll.displayReading, "72.2% below $162,740 peak curve");
    assert.ok(!ll.displayReading.includes("-72.2% below"));

    const bg = overlays.find((o) => o.id === "btc-gold")!;
    assert.equal(bg.goldDriven, true);
    assert.ok(bg.note!.includes("Gold move outpaced BTC"));
    assert.ok(!bg.note!.includes("4413%"));

    assert.equal(
      formatGoldDrivenNote(0.81, 25, -5, "down"),
      "Gold rising accounted for 81% of BTC/XAU decline (symmetric guard active).",
    );
    assert.equal(
      formatGoldDrivenNote(0.6, -12, 8, "up"),
      "Gold falling accounted for 60% of BTC/XAU rise (symmetric guard active).",
    );
  });

  test("rounding-cliff zone & stance parity across all 5 quintiles and all historical rows", () => {
    const { btc, gold, macro, funding } = loadSeedDataset();
    const built = buildDailyArtifacts(
      btc,
      gold,
      macro,
      funding,
      "2026-12-12T12:00:00.000Z",
    );

    let compMismatches = 0;
    let stanceMismatches = 0;
    for (const row of built.history.rows) {
      if (
        getCompositeZone(row.compositeScore).id !==
        getCompositeZone(roundTo(row.compositeScore, 1)).id
      ) {
        compMismatches += 1;
      }
      for (const id of CORE_SIGNAL_IDS) {
        const s = row.signalScores[id];
        if (s === null) continue;
        if (classifySignalStance(s) !== classifySignalStance(roundTo(s, 1))) {
          stanceMismatches += 1;
        }
      }
    }
    assert.equal(compMismatches, 0);
    assert.equal(stanceMismatches, 0);

    const cliffCases = [
      { rawScore: 19.96, expectedScore: 20, expectedZoneId: "value", expectedStance: "value" },
      { rawScore: 39.96, expectedScore: 40, expectedZoneId: "neutral", expectedStance: "neutral" },
      { rawScore: 59.96, expectedScore: 60, expectedZoneId: "elevated", expectedStance: "overheated" },
      { rawScore: 79.96, expectedScore: 80, expectedZoneId: "overheated", expectedStance: "overheated" },
    ] as const;

    for (const tc of cliffCases) {
      const uniformScores = {
        "power-law": tc.rawScore,
        "onchain-mvrv": tc.rawScore,
        "technical-sma": tc.rawScore,
        "macro-liquidity": tc.rawScore,
        "derivatives-funding": tc.rawScore,
      };
      const comp = computeCompositeScore(uniformScores);
      assert.equal(comp.score, tc.expectedScore);
      assert.equal(comp.zone.id, tc.expectedZoneId);

      const readings = buildLiveSignalReadings({
        scores: uniformScores,
        effectiveWeights: comp.effectiveWeights,
        powerLaw: { fairValue: 100_000, gapPct: 0 },
        mvrv: { mvrv: 1.5, realizedPrice: 40_000 },
        technical: { sma200w: 50_000, sma200wRatio: 1.2, mayerMultiple: 1.1 },
        macroLiquidity: {
          netLiquidityMillions: 5_800_000,
          netLiquidityYoYPct: 3.5,
          nfci: -0.4,
        },
        funding: { rolling30dAnnualizedPct: 5.0, source: "deribit" },
      });
      for (const r of readings) {
        assert.equal(r.score, tc.expectedScore);
        assert.equal(r.stance, tc.expectedStance);
      }
    }
  });

  test("computeLiveDocuments evaluates date-based models at spotAsOf date with bit-exact same-day parity", () => {
    const { btc, gold, macro, funding } = loadSeedDataset();
    const built = buildDailyArtifacts(
      btc,
      gold,
      macro,
      funding,
      "2026-12-12T00:05:00.000Z",
    );
    const snap = built.snapshot;
    const asOfDate = snap.asOfDate;

    const sameDayLive = computeLiveDocuments(
      snap,
      {
        spotPriceUsd: snap.latestBtc.priceUsd,
        change24hPct: -1.5,
        spotSource: "test",
        spotStale: false,
        spotAsOf: `${asOfDate}T23:59:59.000Z`,
        blockHeight: snap.latestBtc.blockHeight,
        blockHeightSource: "test",
        blockHeightStale: false,
        blockHeightAsOf: `${asOfDate}T23:59:59.000Z`,
        goldPriceUsd: snap.latestGold.closeUsd,
        goldFilled: false,
        goldSourceDate: snap.latestGold.sourceDate,
        goldSource: "test",
        goldStale: false,
        goldAsOf: `${asOfDate}T21:00:00.000Z`,
      },
      "2026-12-20T00:05:00.000Z",
    );

    const plLive = sameDayLive.live.signals.find((s) => s.id === "power-law")!;
    const llLive = sameDayLive.live.overlays.find((o) => o.id === "log-log-peaks")!;
    assert.ok(snap.logLogPeakFit !== null);
    assert.equal(
      plLive.modelValue,
      roundTo(
        evaluateBlendedPowerLaw(snap.powerLawFit, snap.powerLawPost2013Fit, asOfDate),
        2,
      ),
    );
    assert.equal(
      llLive.modelValue,
      roundTo(evaluateLogLogPeak(snap.logLogPeakFit, asOfDate), 2),
    );

    assert.equal(sameDayLive.live.composite.score, built.initialLive.composite.score);
    assert.equal(sameDayLive.live.composite.zoneId, built.initialLive.composite.zoneId);
    assert.equal(
      sameDayLive.live.composite.regimeBreak.active,
      built.initialLive.composite.regimeBreak.active,
    );
    for (const id of CORE_SIGNAL_IDS) {
      const initSig = built.initialLive.signals.find((s) => s.id === id)!;
      const liveSig = sameDayLive.live.signals.find((s) => s.id === id)!;
      assert.equal(liveSig.score, initSig.score, `Same-day mismatch on ${id}`);
    }

    const initMiner = built.initialLive.overlays.find((o) => o.id === "miner-floor")!;
    const liveMiner = sameDayLive.live.overlays.find((o) => o.id === "miner-floor")!;
    assert.equal(liveMiner.puellMultiple, initMiner.puellMultiple);
    assert.equal(liveMiner.puell50Price, initMiner.puell50Price);
  });
});
