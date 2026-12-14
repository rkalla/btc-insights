import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  CORE_SIGNAL_IDS,
  MODEL_METADATA,
  buildLiveSignalReadings,
  classifySignalStance,
  computeCompositeScore,
  formatGoldDrivenNote,
  getCompositeZone,
} from "../shared/composite.ts";
import { roundTo } from "../shared/math.ts";
import { evaluateLogLogPeak } from "../shared/models/log-log-peaks.ts";
import { evaluatePowerLaw } from "../shared/models/power-law.ts";
import { buildDailyArtifacts } from "../worker/daily.ts";
import { computeLiveDocuments } from "../worker/live.ts";
import { loadSeedDataset } from "../worker/run.ts";

describe("Composite Signal Spectrum & Consensus Engine", () => {
  test("maps 0-100 across all 7 zones cleanly and includes metadata for all 9 models", () => {
    assert.equal(getCompositeZone(0).id, "max-accumulation");
    assert.equal(getCompositeZone(14.99).id, "max-accumulation");
    assert.equal(getCompositeZone(15).id, "strong-accumulate");
    assert.equal(getCompositeZone(30).id, "accumulate");
    assert.equal(getCompositeZone(45).id, "neutral");
    assert.equal(getCompositeZone(60).id, "elevated");
    assert.equal(getCompositeZone(75).id, "distribution");
    assert.equal(getCompositeZone(90).id, "extreme-overheating");
    assert.equal(getCompositeZone(100).id, "extreme-overheating");

    assert.equal(MODEL_METADATA.length, 9);
    const coreCount = MODEL_METADATA.filter((m) => m.category === "core").length;
    const overlayCount = MODEL_METADATA.filter((m) => m.category === "overlay").length;
    assert.equal(coreCount, 6);
    assert.equal(overlayCount, 3);
  });

  test("Gold-Move Guard halves btc-gold weight and redistributes remaining weights to 1.0", () => {
    const scores = {
      "power-law": 40,
      "cycle-lows": 40,
      "log-log-peaks": 60,
      "onchain-mvrv": 50,
      "technical-sma": 45,
      "btc-gold": 5,
    };

    const unguarded = computeCompositeScore(scores, { goldDriven: false });
    const guarded = computeCompositeScore(scores, { goldDriven: true });

    const sumUnguarded = Object.values(unguarded.effectiveWeights).reduce(
      (a, b) => a + b,
      0,
    );
    const sumGuarded = Object.values(guarded.effectiveWeights).reduce(
      (a, b) => a + b,
      0,
    );
    assert.ok(Math.abs(sumUnguarded - 1.0) < 1e-12);
    assert.ok(Math.abs(sumGuarded - 1.0) < 1e-12);
    assert.ok(
      guarded.effectiveWeights["btc-gold"] < unguarded.effectiveWeights["btc-gold"],
    );
    assert.ok(
      Math.abs(guarded.effectiveWeights["btc-gold"] - 0.075 / 0.925) < 1e-12,
    );
    assert.ok(guarded.score > unguarded.score);
  });

  test("empirical sanity: Dec 2026 (~$42k-$45k) scores Maximum Accumulation while Sep 2026 (~$81k) does not", () => {
    const { btc, gold } = loadSeedDataset();
    const built = buildDailyArtifacts(btc, gold, "2026-12-05T12:00:00.000Z");

    const sep18 = built.history.rows.find((r) => r.date === "2026-09-18")!;
    assert.ok(
      sep18.compositeScore > 30,
      `Sep 2026 should not emit Maximum Accumulation / Strong Accumulate (got ${sep18.compositeScore})`,
    );

    const dec04 = built.history.rows[built.history.rows.length - 1];
    assert.ok(
      dec04.compositeScore < 15,
      `Dec 4 2026 (~$45k) should score in Maximum Accumulation (<15), got ${dec04.compositeScore}`,
    );

    const live42_5k = computeLiveDocuments(
      built.snapshot,
      {
        spotPriceUsd: 42_500,
        change24hPct: -5.9,
        spotSource: "test",
        spotStale: false,
        spotAsOf: "2026-12-05T12:00:00.000Z",
        blockHeight: built.snapshot.latestBtc.blockHeight + 72,
        blockHeightSource: "test",
        blockHeightStale: false,
        blockHeightAsOf: "2026-12-05T12:00:00.000Z",
        goldPriceUsd: built.snapshot.latestGold.closeUsd,
        goldFilled: false,
        goldSourceDate: built.snapshot.latestGold.sourceDate,
        goldSource: "test",
        goldStale: false,
        goldAsOf: "2026-12-05T12:00:00.000Z",
      },
      "2026-12-05T12:00:00.000Z",
    );

    assert.ok(live42_5k.live.composite.score < 15);
    assert.equal(live42_5k.live.composite.zoneId, "max-accumulation");
    assert.ok(live42_5k.live.composite.consensus.valueCount >= 5);
  });

  test("formats log-log-peaks without double negative and phrases goldShare > 1 cleanly", () => {
    const scores = {
      "power-law": 20,
      "cycle-lows": 15,
      "log-log-peaks": 12,
      "onchain-mvrv": 18,
      "technical-sma": 10,
      "btc-gold": 35,
    };
    const comp = computeCompositeScore(scores, { goldDriven: true });

    const readingsBelow = buildLiveSignalReadings({
      scores,
      effectiveWeights: comp.effectiveWeights,
      powerLaw: { fairValue: 120_000, gapPct: -62.5 },
      cycleLows: { floor: 65_000, gapPct: -30.8 },
      logLogPeaks: { peak: 162_740, gapPct: -72.23 },
      mvrv: { mvrv: 0.9, realizedPrice: 50_000 },
      technical: { sma200w: 64_000, sma200wRatio: 0.703, mayerMultiple: 0.654 },
      btcGold: {
        goldPriceUsd: 3_783.3,
        zScore: -0.45,
        ratio: 22.1,
        goldDriven: true,
        goldShare: 44.13,
        btcLegPct: 21.9,
        goldLegPct: 22.4,
      },
    });

    const llBelow = readingsBelow.find((s) => s.id === "log-log-peaks")!;
    assert.equal(llBelow.displayReading, "72.2% below $162,740 peak curve");
    assert.ok(!llBelow.displayReading.includes("-72.2% below"));

    const bgOverOne = readingsBelow.find((s) => s.id === "btc-gold")!;
    assert.equal(bgOverOne.goldDriven, true);
    assert.equal(
      bgOverOne.note,
      "Gold outpaced BTC (+22.4% vs +21.9%); weight dampened 50%.",
    );
    assert.ok(!bgOverOne.note!.includes("4413%"));

    const readingsAbove = buildLiveSignalReadings({
      scores,
      effectiveWeights: comp.effectiveWeights,
      powerLaw: { fairValue: 120_000, gapPct: 10 },
      cycleLows: { floor: 65_000, gapPct: 80 },
      logLogPeaks: { peak: 162_740, gapPct: 5.42 },
      mvrv: { mvrv: 2.0, realizedPrice: 50_000 },
      technical: { sma200w: 64_000, sma200wRatio: 2.1, mayerMultiple: 1.5 },
      btcGold: {
        goldPriceUsd: 3_783.3,
        zScore: -0.5,
        ratio: 20,
        goldDriven: true,
        goldShare: 0.81,
        btcLegPct: -5,
        goldLegPct: 25,
      },
    });
    const llAbove = readingsAbove.find((s) => s.id === "log-log-peaks")!;
    assert.equal(llAbove.displayReading, "+5.4% above $162,740 peak curve");

    assert.equal(
      formatGoldDrivenNote(0.81, 25, -5),
      "Gold rising accounted for 81% of BTC/XAU decline; weight dampened 50%.",
    );

    // Zero-percent sign parity: 0 and -0.001 must render "0.0%", never "+0%"
    const readingsZero = buildLiveSignalReadings({
      scores,
      effectiveWeights: comp.effectiveWeights,
      powerLaw: { fairValue: 100_000, gapPct: 0 },
      cycleLows: { floor: 65_000, gapPct: -0.001 },
      logLogPeaks: { peak: 162_740, gapPct: 0 },
      mvrv: { mvrv: 1.0, realizedPrice: 50_000 },
      technical: { sma200w: 64_000, sma200wRatio: 1.0, mayerMultiple: 1.0 },
      btcGold: {
        goldPriceUsd: 3_783.3,
        zScore: -0.5,
        ratio: 20,
        goldDriven: true,
        goldShare: 2.0,
        btcLegPct: 0,
        goldLegPct: 0,
      },
    });
    assert.equal(
      readingsZero.find((s) => s.id === "power-law")!.displayReading,
      "0.0% vs $100,000",
    );
    assert.equal(
      readingsZero.find((s) => s.id === "cycle-lows")!.displayReading,
      "0.0% vs $65,000 floor",
    );
    assert.equal(
      readingsZero.find((s) => s.id === "log-log-peaks")!.displayReading,
      "0.0% vs $162,740 peak curve",
    );
    assert.equal(
      readingsZero.find((s) => s.id === "btc-gold")!.note,
      "Gold outpaced BTC (0.0% vs 0.0%); weight dampened 50%.",
    );
  });

  test("rounding-cliff zone & stance parity: zero mismatches across all historical rows and boundary cliffs", () => {
    const { btc, gold } = loadSeedDataset();
    const built = buildDailyArtifacts(btc, gold, "2026-12-05T12:00:00.000Z");

    // Exhaustive check across all historical rows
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

    // Explicit live boundary cliffs: 14.96 -> 15.0, 29.96 -> 30.0, ..., 89.96 -> 90.0
    const cliffCases: Array<{
      rawScore: number;
      expectedScore: number;
      expectedZoneId: string;
      expectedStance: string;
    }> = [
      { rawScore: 14.96, expectedScore: 15, expectedZoneId: "strong-accumulate", expectedStance: "value" },
      { rawScore: 29.96, expectedScore: 30, expectedZoneId: "accumulate", expectedStance: "value" },
      { rawScore: 44.96, expectedScore: 45, expectedZoneId: "neutral", expectedStance: "neutral" },
      { rawScore: 59.96, expectedScore: 60, expectedZoneId: "elevated", expectedStance: "overheated" },
      { rawScore: 74.96, expectedScore: 75, expectedZoneId: "distribution", expectedStance: "overheated" },
      { rawScore: 89.96, expectedScore: 90, expectedZoneId: "extreme-overheating", expectedStance: "overheated" },
    ];

    for (const tc of cliffCases) {
      const uniformScores = {
        "power-law": tc.rawScore,
        "cycle-lows": tc.rawScore,
        "log-log-peaks": tc.rawScore,
        "onchain-mvrv": tc.rawScore,
        "technical-sma": tc.rawScore,
        "btc-gold": tc.rawScore,
      };
      const comp = computeCompositeScore(uniformScores);
      assert.equal(comp.score, tc.expectedScore);
      assert.equal(comp.zone.id, tc.expectedZoneId);
      assert.equal(getCompositeZone(comp.score).id, comp.zone.id);

      const readings = buildLiveSignalReadings({
        scores: uniformScores,
        effectiveWeights: comp.effectiveWeights,
        powerLaw: { fairValue: 100_000, gapPct: 0 },
        cycleLows: { floor: 50_000, gapPct: 0 },
        logLogPeaks: { peak: 150_000, gapPct: 0 },
        mvrv: { mvrv: 1.5, realizedPrice: 40_000 },
        technical: { sma200w: 50_000, sma200wRatio: 1.2, mayerMultiple: 1.1 },
        btcGold: {
          goldPriceUsd: 3_500,
          zScore: 0,
          ratio: 20,
          goldDriven: false,
          goldShare: 0,
          btcLegPct: 0,
          goldLegPct: 0,
        },
      });
      for (const r of readings) {
        assert.equal(r.score, tc.expectedScore);
        assert.equal(r.stance, tc.expectedStance);
        assert.equal(classifySignalStance(r.score), r.stance);
      }
      assert.equal(
        comp.consensus.valueCount,
        readings.filter((r) => r.stance === "value").length,
      );
      assert.equal(
        comp.consensus.neutralCount,
        readings.filter((r) => r.stance === "neutral").length,
      );
      assert.equal(
        comp.consensus.overheatedCount,
        readings.filter((r) => r.stance === "overheated").length,
      );
    }
  });

  test("computeLiveDocuments evaluates date-based models at spotAsOf date and avoids same-day double-count", () => {
    const { btc, gold } = loadSeedDataset();
    const built = buildDailyArtifacts(btc, gold, "2026-12-05T00:05:00.000Z");
    const snap = built.snapshot;
    const asOfDate = snap.asOfDate;

    // Simulate spotAsOf still on snapshot.asOfDate while generatedAt crossed UTC midnight.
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
      "2026-12-20T00:05:00.000Z", // deliberately later generatedAt date
    );

    // Power Law and Log-Log Peak must evaluate at spotAsOf date (asOfDate), NOT generatedAt date.
    const plLive = sameDayLive.live.signals.find((s) => s.id === "power-law")!;
    const llLive = sameDayLive.live.signals.find((s) => s.id === "log-log-peaks")!;
    assert.ok(snap.logLogPeakFit !== null);
    assert.equal(plLive.modelValue, roundTo(evaluatePowerLaw(snap.powerLawFit, asOfDate), 2));
    assert.equal(llLive.modelValue, roundTo(evaluateLogLogPeak(snap.logLogPeakFit, asOfDate), 2));

    // Same-day SMA200W, BTC/Gold Z-score, and composite score must match initialLive exactly.
    const initTech = built.initialLive.signals.find((s) => s.id === "technical-sma")!;
    const liveTech = sameDayLive.live.signals.find((s) => s.id === "technical-sma")!;
    assert.equal(liveTech.modelValue, initTech.modelValue);
    assert.equal(liveTech.score, initTech.score);

    const initBg = built.initialLive.signals.find((s) => s.id === "btc-gold")!;
    const liveBg = sameDayLive.live.signals.find((s) => s.id === "btc-gold")!;
    assert.equal(liveBg.gapPct, initBg.gapPct);
    assert.equal(liveBg.score, initBg.score);
    assert.equal(sameDayLive.live.composite.score, built.initialLive.composite.score);
    assert.equal(sameDayLive.live.composite.zoneId, built.initialLive.composite.zoneId);
  });
});
