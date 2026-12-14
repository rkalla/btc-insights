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

  test("resets stale prior-cycle anchors whenever zScore exceeds +GOLD_CROSS_TOLERANCE_Z across all historical rows", () => {
    // Regression: 2019-10-23..11-21 and 2020-08-04 previously fired goldDriven=true while z > 0
    // using stale anchors from 2018-07-31 / 2020-06-07 after z rallied well above +0.15.
    for (const staleDate of ["2019-10-23", "2019-10-24", "2019-11-21", "2020-08-04"]) {
      const idx = btc.findIndex((r) => r.date === staleDate);
      assert.ok(idx > 0, `Expected ${staleDate} in seed dataset`);
      assert.equal(
        series.points[idx].goldDriven,
        false,
        `Expected stale prior-cycle anchor cleared on ${staleDate}`,
      );
      assert.equal(series.points[idx].crossDate, null);
    }

    // Exhaustive check across all rows: zero goldDriven=true days may have an intervening day
    // between crossDate and date where zScore > GOLD_CROSS_TOLERANCE_Z.
    const dateToIdx = new Map(btc.map((r, i) => [r.date, i]));
    let staleCount = 0;
    for (let i = 0; i < series.points.length; i += 1) {
      const pt = series.points[i];
      if (!pt.goldDriven) continue;
      assert.ok(pt.crossDate !== null);
      const crossIdx = dateToIdx.get(pt.crossDate);
      assert.ok(crossIdx !== undefined && crossIdx < i);
      for (let j = crossIdx + 1; j <= i; j += 1) {
        if ((series.points[j].zScore ?? -Infinity) > GOLD_CROSS_TOLERANCE_Z) {
          staleCount += 1;
          break;
        }
      }
    }
    assert.equal(staleCount, 0);

    // Live scorer clears stale anchor when live zScore surges above +GOLD_CROSS_TOLERANCE_Z.
    const highLive = scoreLiveBtcGold(
      250_000,
      3_000,
      series.tailRatios,
      {
        date: "2026-11-26",
        btcPrice: 80_000,
        goldPrice: 3_640,
        ratio: 80_000 / 3_640,
      },
    );
    assert.ok((highLive.zScore ?? 0) > GOLD_CROSS_TOLERANCE_Z);
    assert.equal(highLive.goldDriven, false);
    assert.equal(highLive.crossDate, null);
  });

  test("same-day replaceLast avoids double-counting asOfDate and matches daily series exactly", () => {
    assert.equal(series.tailRatios.length, BTC_GOLD_Z_WINDOW);
    const lastBtc = btc[btc.length - 1];
    const lastGold = gold[gold.length - 1];
    const lastDaily = series.points[series.points.length - 1];

    const sameDay = scoreLiveBtcGold(
      lastBtc.priceUsd,
      lastGold.closeUsd,
      series.tailRatios,
      series.lastDownCrossAnchor,
      series.prevDayClose,
      { replaceLast: true },
    );

    assert.ok(Math.abs((sameDay.mean52w ?? 0) - (lastDaily.mean52w ?? 0)) < 1e-12);
    assert.ok(Math.abs((sameDay.std52w ?? 0) - (lastDaily.std52w ?? 0)) < 1e-12);
    assert.ok(Math.abs((sameDay.zScore ?? 0) - (lastDaily.zScore ?? 0)) < 1e-12);
    assert.ok(Math.abs((sameDay.score ?? 0) - (lastDaily.score ?? 0)) < 1e-12);

    // Without replaceLast on the same day, the final daily ratio is duplicated so mean/z shift.
    const nextDayDoubleCounted = scoreLiveBtcGold(
      lastBtc.priceUsd,
      lastGold.closeUsd,
      series.tailRatios,
      series.lastDownCrossAnchor,
      series.prevDayClose,
      { replaceLast: false },
    );
    assert.ok(
      Math.abs((nextDayDoubleCounted.mean52w ?? 0) - (lastDaily.mean52w ?? 0)) > 1e-6,
    );
  });
});
