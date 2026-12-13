import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  BTC_GOLD_Z_WINDOW,
  computeBtcGoldSeries,
  evaluateGoldMoveGuard,
  scoreLiveBtcGold,
  type BtcGoldCrossAnchor,
} from "../../shared/models/btc-gold.ts";
import { loadSeedDataset } from "../../worker/run.ts";

describe("BTC / Gold 52-Week Z-Score w/ Gold-Move Decomposition Guard", () => {
  const { btc, gold } = loadSeedDataset();
  const series = computeBtcGoldSeries(btc, gold);

  test("warms up after 364 days (52 weeks) with finite Z-scores", () => {
    assert.equal(series.points[BTC_GOLD_Z_WINDOW - 2].zScore, null);
    assert.ok(series.points[BTC_GOLD_Z_WINDOW - 1].zScore !== null);
  });

  test("Gold-Move Guard decomposes pre-cross gold surges (Sep 18 & Nov 27) while keeping BTC-only crashes unflagged", () => {
    const idxSep18 = btc.findIndex((r) => r.date === "2026-09-18");
    assert.ok(idxSep18 > 0);
    const sep18 = series.points[idxSep18];
    assert.equal(sep18.goldDriven, true);
    assert.ok(sep18.goldShare > 0.3);
    assert.ok(sep18.goldLegPct > 15);

    // Pre-cross anchor catches the Friday Nov 27 +2.9% gold surge immediately on the crossing day.
    const idxNov27 = btc.findIndex((r) => r.date === "2026-11-27");
    assert.ok(idxNov27 > 0);
    const nov27 = series.points[idxNov27];
    assert.equal(nov27.crossDate, "2026-11-26");
    assert.equal(nov27.goldDriven, true);
    assert.ok(nov27.goldShare > 0.7);

    // Historical BTC-only bear bottoms remain unflagged.
    for (const dt of ["2015-01-14", "2018-12-15", "2022-11-09"]) {
      const idx = btc.findIndex((r) => r.date === dt);
      assert.equal(series.points[idx].goldDriven, false, `Expected ${dt} unflagged`);
    }

    const idxDec04 = btc.findIndex((r) => r.date === "2026-12-04");
    assert.ok(idxDec04 > 0);
    const dec04 = series.points[idxDec04];
    assert.ok((dec04.zScore ?? 0) < -1.8);
    assert.ok((dec04.score ?? 100) < 15);
    assert.ok(dec04.goldShare > 0.15 && dec04.goldShare < 0.25);
  });

  test("live scorer detects synthetic gold-driven cheapening from cross anchor and intraday zero-cross via prevDayClose", () => {
    const liveGoldSpike = scoreLiveBtcGold(
      78_000,
      5_200,
      series.tailRatios,
      {
        date: "2026-11-26",
        btcPrice: 80_000,
        goldPrice: 3_640,
        ratio: 80_000 / 3_640,
      },
    );
    assert.equal(liveGoldSpike.goldDriven, true);
    assert.ok(liveGoldSpike.goldShare > 0.8);

    // Simulate yesterday closed above 52w mean (z >= 0) and today's gold spike pushes live z < 0.
    const lastRatio = series.tailRatios[series.tailRatios.length - 1];
    const meanApprox =
      series.tailRatios.reduce((acc, r) => acc + r, 0) / series.tailRatios.length;
    const prevGold = 3_600;
    const prevBtc = meanApprox * prevGold * 1.02;
    const intradayCross = scoreLiveBtcGold(
      prevBtc * 0.99,
      prevGold * 1.08,
      series.tailRatios,
      {
        date: "2025-01-01",
        btcPrice: prevBtc,
        goldPrice: prevGold,
        ratio: lastRatio,
      },
      {
        date: "2026-12-04",
        btcPrice: prevBtc,
        goldPrice: prevGold,
        ratio: prevBtc / prevGold,
        zScore: 0.12,
      },
    );
    assert.equal(intradayCross.crossDate, "2026-12-04");
    assert.equal(intradayCross.goldDriven, true);
    assert.ok(intradayCross.goldShare > 0.8);
  });

  test("rejects non-positive BTC or Gold prices", () => {
    assert.throws(() =>
      computeBtcGoldSeries(
        [{ date: "2026-01-01", priceUsd: 50_000 }],
        [{ date: "2026-01-01", closeUsd: 0 }],
      ),
    );
    assert.throws(() =>
      computeBtcGoldSeries(
        [{ date: "2026-01-01", priceUsd: -1 }],
        [{ date: "2026-01-01", closeUsd: 3_500 }],
      ),
    );
    assert.throws(() =>
      scoreLiveBtcGold(50_000, 0, series.tailRatios, null),
    );
    assert.throws(() =>
      scoreLiveBtcGold(0, 3_500, series.tailRatios, null),
    );

    const badAnchor = { date: "2026-11-01" } as unknown as BtcGoldCrossAnchor;
    const guard = evaluateGoldMoveGuard(45_000, 3_800, -1.5, badAnchor);
    assert.equal(guard.goldDriven, false);
    assert.equal(guard.goldShare, 0);
    assert.equal(guard.btcLegPct, 0);
    assert.equal(guard.goldLegPct, 0);
  });
});
