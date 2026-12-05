import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  MODEL_METADATA,
  buildLiveSignalReadings,
  computeCompositeScore,
  formatGoldDrivenNote,
  getCompositeZone,
} from "../shared/composite.ts";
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
  });
});
