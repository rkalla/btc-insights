import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  BTC_GOLD_Z_WINDOW,
  GOLD_CROSS_TOLERANCE_Z,
  computeBtcGoldSeries,
  evaluateGoldMoveGuard,
  scoreLiveBtcGold,
  type BtcGoldCrossAnchor,
} from "../../shared/models/btc-gold.ts";
import { quantile } from "../../shared/math.ts";
import { loadSeedDataset } from "../../worker/run.ts";

describe("BTC / Gold 4-Year Trend-Adjusted Valuation Overlay w/ Symmetric Gold-Move Guard (v3)", () => {
  const { btc, gold } = loadSeedDataset();
  const series = computeBtcGoldSeries(btc, gold);

  test("warms up after 1,460 days (4 years) and eliminates v2 inversion across 1Y/2Y/4Y", () => {
    assert.equal(series.points[BTC_GOLD_Z_WINDOW - 2].zScore, null);
    assert.ok(series.points[BTC_GOLD_Z_WINDOW - 1].zScore !== null);

    for (const H of [365, 730, 1461]) {
      const vr: number[] = [];
      const hr: number[] = [];
      for (let i = 0; i + H < btc.length; i += 1) {
        if (btc[i].date < "2012-01-01") continue;
        const s = series.points[i].score;
        if (s === null) continue;
        const ret = ((btc[i + H].priceUsd / btc[i].priceUsd) - 1) * 100;
        if (s <= 30) vr.push(ret);
        if (s >= 70) hr.push(ret);
      }
      vr.sort((a, b) => a - b);
      hr.sort((a, b) => a - b);
      assert.ok(
        quantile(vr, 0.5) > quantile(hr, 0.5),
        `Expected 4Y BTC/Gold ${H}d Value median > Hot median`,
      );
    }
  });

  test("symmetric Gold-Move Guard detects gold-driven distortions in BOTH downward and upward regimes", () => {
    const downAnchor: BtcGoldCrossAnchor = {
      date: "2026-11-26",
      btcPrice: 80_000,
      goldPrice: 3_640,
      ratio: 80_000 / 3_640,
      direction: "down",
    };
    const downGuard = evaluateGoldMoveGuard(78_000, 4_500, -0.5, downAnchor);
    assert.equal(downGuard.goldDriven, true);
    assert.equal(downGuard.goldDirection, "down");
    assert.ok(downGuard.goldShare > 0.8);

    const upAnchor: BtcGoldCrossAnchor = {
      date: "2026-11-26",
      btcPrice: 80_000,
      goldPrice: 3_640,
      ratio: 80_000 / 3_640,
      direction: "up",
    };
    // Gold plunges while BTC flat -> BTC/Gold rises mostly from Gold falling
    const upGuard = evaluateGoldMoveGuard(80_500, 2_900, 0.6, upAnchor);
    assert.equal(upGuard.goldDriven, true);
    assert.equal(upGuard.goldDirection, "up");
    assert.ok(upGuard.goldShare > 0.8);

    // Opposite tolerance clears guard
    assert.equal(
      evaluateGoldMoveGuard(78_000, 4_500, GOLD_CROSS_TOLERANCE_Z + 0.1, downAnchor)
        .goldDriven,
      false,
    );
    assert.equal(
      evaluateGoldMoveGuard(80_500, 2_900, -(GOLD_CROSS_TOLERANCE_Z + 0.1), upAnchor)
        .goldDriven,
      false,
    );
  });

  test("rejects non-positive BTC or Gold prices", () => {
    assert.throws(() =>
      computeBtcGoldSeries(
        [{ date: "2026-01-01", priceUsd: 50_000 }],
        [{ date: "2026-01-01", closeUsd: 0 }],
      ),
    );
    assert.throws(() =>
      scoreLiveBtcGold(
        50_000,
        0,
        series.tailLogRatios,
        series.zScoreHistory,
        null,
      ),
    );
    assert.throws(() =>
      scoreLiveBtcGold(
        0,
        3_500,
        series.tailLogRatios,
        series.zScoreHistory,
        null,
      ),
    );
  });

  test("same-day replaceLast matches daily series bit-for-bit", () => {
    assert.equal(series.tailLogRatios.length, BTC_GOLD_Z_WINDOW);
    const lastBtc = btc[btc.length - 1];
    const lastGold = gold[gold.length - 1];
    const lastDaily = series.points[series.points.length - 1];

    const sameDay = scoreLiveBtcGold(
      lastBtc.priceUsd,
      lastGold.closeUsd,
      series.tailLogRatios,
      series.zScoreHistory,
      series.lastCrossAnchor,
      series.prevDayClose,
      {
        replaceLast: true,
        deltaDays: 0,
        priorAnchor: series.priorDayLastCrossAnchor,
        priorPrevClose: series.priorDayClose,
      },
    );

    assert.ok(Math.abs((sameDay.mean4yLog ?? 0) - (lastDaily.mean4yLog ?? 0)) < 1e-12);
    assert.ok(Math.abs((sameDay.std4yLog ?? 0) - (lastDaily.std4yLog ?? 0)) < 1e-12);
    assert.ok(Math.abs((sameDay.zScore ?? 0) - (lastDaily.zScore ?? 0)) < 1e-12);
    assert.ok(Math.abs((sameDay.score ?? 0) - (lastDaily.score ?? 0)) < 1e-10);
  });
});
