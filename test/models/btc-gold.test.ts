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

  test("same-day replaceLast with priorAnchor/priorPrevClose matches daily recomputation on intraday crosses, recoveries, and re-entries", () => {
    // 1. Intraday downward cross on a day where both prevDay and daily close had z >= 0
    const crossIdx = btc.findIndex((r) => r.date === "2026-11-13");
    assert.ok(crossIdx > BTC_GOLD_Z_WINDOW);
    const sliceBtc = btc.slice(0, crossIdx + 1);
    const sliceGold = gold.slice(0, crossIdx + 1);
    const snap = computeBtcGoldSeries(sliceBtc, sliceGold);
    assert.equal(snap.lastDownCrossAnchor, null);
    assert.ok((snap.priorDayClose?.zScore ?? -1) >= 0);

    const dropBtc = sliceBtc[crossIdx].priceUsd * 0.95;
    const surgeGold = sliceGold[crossIdx].closeUsd * 1.3;
    const expectedCross = computeBtcGoldSeries(
      sliceBtc.map((r, j) => (j === crossIdx ? { ...r, priceUsd: dropBtc } : r)),
      sliceGold.map((r, j) => (j === crossIdx ? { ...r, closeUsd: surgeGold } : r)),
    ).points[crossIdx];
    const actualCross = scoreLiveBtcGold(
      dropBtc,
      surgeGold,
      snap.tailRatios,
      snap.lastDownCrossAnchor,
      snap.prevDayClose,
      {
        replaceLast: true,
        priorAnchor: snap.priorDayLastDownCrossAnchor,
        priorPrevClose: snap.priorDayClose,
      },
    );
    assert.equal(actualCross.zScore, expectedCross.zScore);
    assert.equal(actualCross.crossDate, expectedCross.crossDate);
    assert.equal(actualCross.goldDriven, true);
    assert.equal(actualCross.goldDriven, expectedCross.goldDriven);
    assert.equal(actualCross.goldShare, expectedCross.goldShare);

    // 2. Intraday recovery into [0, +0.15] after daily close dipped below 0 must NOT falsely retain asOfDate's cross anchor
    const dipIdx = series.points.findIndex(
      (pt, i) =>
        i > BTC_GOLD_Z_WINDOW &&
        (series.points[i - 1].zScore ?? -1) >= 0.05 &&
        series.points[i - 1].crossDate === null &&
        (pt.zScore ?? 1) < 0 &&
        pt.crossDate === btc[i - 1].date,
    );
    assert.ok(dipIdx > BTC_GOLD_Z_WINDOW);
    const dipBtc = btc.slice(0, dipIdx + 1);
    const dipGold = gold.slice(0, dipIdx + 1);
    const dipSnap = computeBtcGoldSeries(dipBtc, dipGold);
    assert.equal(dipSnap.lastDownCrossAnchor?.date, btc[dipIdx - 1].date);
    assert.equal(dipSnap.priorDayLastDownCrossAnchor, null);

    // Construct an intraday price where z lands strictly inside [0, +GOLD_CROSS_TOLERANCE_Z]
    const dipBaseRatios = dipSnap.tailRatios.slice(0, -1);
    const baseMean = dipBaseRatios.reduce((a, b) => a + b, 0) / dipBaseRatios.length;
    const recoverGold = dipGold[dipIdx].closeUsd;
    const recoverBtc = baseMean * 1.005 * recoverGold;
    const expectedRecover = computeBtcGoldSeries(
      dipBtc.map((r, j) => (j === dipIdx ? { ...r, priceUsd: recoverBtc } : r)),
      dipGold,
    ).points[dipIdx];
    assert.ok(
      (expectedRecover.zScore ?? -1) >= 0 &&
        (expectedRecover.zScore ?? 1) <= GOLD_CROSS_TOLERANCE_Z,
    );
    const actualRecover = scoreLiveBtcGold(
      recoverBtc,
      recoverGold,
      dipSnap.tailRatios,
      dipSnap.lastDownCrossAnchor,
      dipSnap.prevDayClose,
      {
        replaceLast: true,
        priorAnchor: dipSnap.priorDayLastDownCrossAnchor,
        priorPrevClose: dipSnap.priorDayClose,
      },
    );
    assert.equal(actualRecover.crossDate, null);
    assert.equal(actualRecover.goldDriven, false);
    assert.equal(actualRecover.zScore, expectedRecover.zScore);

    // 3. Intraday drop back below 0 after daily close spiked > +0.15 (clearing anchor) must restore prior active anchor
    const spikeIdx = series.points.findIndex(
      (pt, i) =>
        i > BTC_GOLD_Z_WINDOW &&
        series.points[i - 1].crossDate !== null &&
        (pt.zScore ?? -1) > GOLD_CROSS_TOLERANCE_Z &&
        pt.crossDate === null,
    );
    assert.ok(spikeIdx > BTC_GOLD_Z_WINDOW);
    const spikeBtc = btc.slice(0, spikeIdx + 1);
    const spikeGold = gold.slice(0, spikeIdx + 1);
    const spikeSnap = computeBtcGoldSeries(spikeBtc, spikeGold);
    assert.equal(spikeSnap.lastDownCrossAnchor, null);
    assert.ok(spikeSnap.priorDayLastDownCrossAnchor !== null);

    const dropBackBtc = spikeBtc[spikeIdx - 1].priceUsd * 0.8;
    const dropBackGold = spikeGold[spikeIdx - 1].closeUsd * 1.1;
    const expectedReentry = computeBtcGoldSeries(
      spikeBtc.map((r, j) => (j === spikeIdx ? { ...r, priceUsd: dropBackBtc } : r)),
      spikeGold.map((r, j) => (j === spikeIdx ? { ...r, closeUsd: dropBackGold } : r)),
    ).points[spikeIdx];
    const actualReentry = scoreLiveBtcGold(
      dropBackBtc,
      dropBackGold,
      spikeSnap.tailRatios,
      spikeSnap.lastDownCrossAnchor,
      spikeSnap.prevDayClose,
      {
        replaceLast: true,
        priorAnchor: spikeSnap.priorDayLastDownCrossAnchor,
        priorPrevClose: spikeSnap.priorDayClose,
      },
    );
    assert.equal(actualReentry.crossDate, expectedReentry.crossDate);
    assert.equal(actualReentry.crossDate, spikeSnap.priorDayLastDownCrossAnchor.date);
    assert.equal(actualReentry.goldDriven, expectedReentry.goldDriven);
    assert.equal(actualReentry.zScore, expectedReentry.zScore);
  });
});
