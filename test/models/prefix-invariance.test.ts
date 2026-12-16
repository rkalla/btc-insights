import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { computeBtcGoldSeries } from "../../shared/models/btc-gold.ts";
import { computeCycleLowsSeries } from "../../shared/models/cycle-lows.ts";
import {
  PRE_CONFIRMATION_TROUGH_MULTIPLIER,
  computeLogLogPeaksSeries,
  computeTroughMultiplier,
} from "../../shared/models/log-log-peaks.ts";
import { computeFundingSeries } from "../../shared/models/funding.ts";
import { computeMacroLiquiditySeries } from "../../shared/models/macro-liquidity.ts";
import {
  computeMinerCostSeries,
  computePuellMultipleSeries,
} from "../../shared/models/miner-cost.ts";
import { computeMvrvSeries } from "../../shared/models/onchain.ts";
import { computePowerLawSeries } from "../../shared/models/power-law.ts";
import { computeTechnicalSeries } from "../../shared/models/technical.ts";
import { buildDailyArtifacts } from "../../worker/daily.ts";
import { computeLiveDocuments, isValidDailySnapshot } from "../../worker/live.ts";
import { loadSeedDataset } from "../../worker/run.ts";
import { prepareChartDataset } from "../../web/lib/chartData.ts";

describe("Strict Prefix-Invariance (Zero Look-Ahead Bias Audit)", () => {
  const { btc, gold, macro, funding } = loadSeedDataset();
  const fullCycleLows = computeCycleLowsSeries(btc);
  const fullCycleLowsWithCurrent = computeCycleLowsSeries(btc, {
    includeCurrentCycleLow: true,
  });
  const fullLogLogPeaks = computeLogLogPeaksSeries(btc);
  const fullPowerLaw = computePowerLawSeries(btc);
  const fullMvrv = computeMvrvSeries(btc);
  const fullTechnical = computeTechnicalSeries(btc);
  const fullMacro = computeMacroLiquiditySeries(macro);
  const fullFunding = computeFundingSeries(funding);
  const fullBtcGold = computeBtcGoldSeries(btc, gold);
  const fullMinerCost = computeMinerCostSeries(btc);
  const fullPuell = computePuellMultipleSeries(btc);
  const fullDaily = buildDailyArtifacts(
    btc,
    gold,
    macro,
    funding,
    "2026-12-13T00:00:00.000Z",
  );

  // Comprehensive sample spanning every cycle, exact bottom/ATH dates,
  // pre/post window closures, and pre/post causal confirmation boundaries.
  const SAMPLED_DATES = [
    // Early & Cycle 1
    "2012-02-29",
    "2012-03-01",
    "2014-06-01",
    "2015-01-13",
    "2015-01-14", // Cycle 1 Low
    "2015-01-15",
    "2015-11-02", // +100% recovery inside open Cycle 1 window
    "2015-12-30",
    "2015-12-31", // Cycle 1 Low confirmDate
    "2016-06-01",
    // Cycle 2 Peak & Low
    "2017-12-16", // Cycle 2 Peak
    "2018-02-28",
    "2018-03-01", // Cycle 2 Peak confirmDate
    "2018-12-14",
    "2018-12-15", // Cycle 2 Low
    "2018-12-16",
    "2019-05-31",
    "2019-06-01", // Cycle 2 Low confirmDate
    // Cycle 3 Peak & Low
    "2021-04-13", // Mid-cycle local top (must NOT confirm Cycle 3 Peak)
    "2021-06-21", // Mid-cycle -50% crash (must NOT lock April 2021 peak)
    "2021-11-07",
    "2021-11-08", // Cycle 3 Peak
    "2021-11-09",
    "2022-01-01", // Window close (only -29.6% dd -> must NOT confirm yet)
    "2022-01-20",
    "2022-01-21", // Cycle 3 Peak confirmDate (-40% dd)
    "2022-11-08",
    "2022-11-09", // Cycle 3 Low
    "2022-11-10",
    "2023-06-01", // Window close (only +70% rec -> must NOT confirm yet)
    "2023-10-22",
    "2023-10-23", // Cycle 3 Low confirmDate (+100% rec)
    // Cycle 4 Peak & 2026 Bear
    "2024-04-20",
    "2025-10-05",
    "2025-10-06", // Cycle 4 Peak
    "2025-10-07",
    "2026-01-01", // Window close (only -29.0% dd -> must NOT confirm yet)
    "2026-02-03",
    "2026-02-04", // Cycle 4 Peak confirmDate (-40% dd)
    "2026-06-05",
    "2026-12-12", // Latest seed row
  ] as const;

  test("computeCycleLowsSeries and computeLogLogPeaksSeries are bit-identical on history[0..t] vs full history[0..N]", () => {
    for (const date of SAMPLED_DATES) {
      const t = btc.findIndex((r) => r.date === date);
      assert.ok(t >= 0, `Missing sampled date ${date} in seed dataset`);

      const prefixBtc = btc.slice(0, t + 1);

      const prefixCl = computeCycleLowsSeries(prefixBtc);
      assert.deepStrictEqual(
        prefixCl.points[t],
        fullCycleLows.points[t],
        `cycle-lows prefix mismatch on ${date}`,
      );

      const prefixClCurrent = computeCycleLowsSeries(prefixBtc, {
        includeCurrentCycleLow: true,
      });
      assert.deepStrictEqual(
        prefixClCurrent.points[t],
        fullCycleLowsWithCurrent.points[t],
        `cycle-lows (includeCurrentCycleLow) prefix mismatch on ${date}`,
      );

      const prefixLl = computeLogLogPeaksSeries(prefixBtc);
      assert.deepStrictEqual(
        prefixLl.points[t],
        fullLogLogPeaks.points[t],
        `log-log-peaks prefix mismatch on ${date}`,
      );
    }

    // Also verify full-prefix invariance across every single day 0..t (not only endpoint t)
    for (const cutoffDate of ["2019-06-01", "2023-06-01", "2026-01-01"] as const) {
      const t = btc.findIndex((r) => r.date === cutoffDate);
      const prefixBtc = btc.slice(0, t + 1);
      const prefixCl = computeCycleLowsSeries(prefixBtc);
      const prefixLl = computeLogLogPeaksSeries(prefixBtc);
      assert.deepStrictEqual(
        prefixCl.points,
        fullCycleLows.points.slice(0, t + 1),
        `cycle-lows full prefix 0..${cutoffDate} mismatch`,
      );
      assert.deepStrictEqual(
        prefixLl.points,
        fullLogLogPeaks.points.slice(0, t + 1),
        `log-log-peaks full prefix 0..${cutoffDate} mismatch`,
      );
    }
  });

  test(
    "all 5 core voting pillars, 3 quantitative overlays, and full daily composite are bit-identical on history[0..t] vs full history[0..N]",
    { timeout: 30_000 },
    () => {
    const compositeCheckDates = [
      "2015-01-14",
      "2015-12-31",
      "2018-12-15",
      "2019-06-01",
      "2019-11-18", // day before 180d funding warmup gate
      "2019-11-19", // exact funding warmup gate activation
      "2021-11-08",
      "2022-01-21",
      "2022-11-09",
      "2023-10-23",
      "2025-10-06",
      "2026-02-04",
      "2026-12-12",
    ] as const;

    for (const date of compositeCheckDates) {
      const t = btc.findIndex((r) => r.date === date);
      assert.ok(t >= 0, `Missing date ${date}`);

      const prefixBtc = btc.slice(0, t + 1);
      const prefixGold = gold.slice(0, t + 1);
      const prefixMacro = macro.slice(0, t + 1);
      const prefixFunding = funding.slice(0, t + 1);

      assert.deepStrictEqual(
        computePowerLawSeries(prefixBtc).points[t],
        fullPowerLaw.points[t],
        `power-law prefix mismatch on ${date}`,
      );
      assert.deepStrictEqual(
        computeMvrvSeries(prefixBtc).points[t],
        fullMvrv.points[t],
        `onchain-mvrv prefix mismatch on ${date}`,
      );
      assert.deepStrictEqual(
        computeTechnicalSeries(prefixBtc).points[t],
        fullTechnical.points[t],
        `technical-sma prefix mismatch on ${date}`,
      );
      assert.deepStrictEqual(
        computeMacroLiquiditySeries(prefixMacro).points[t],
        fullMacro.points[t],
        `macro-liquidity prefix mismatch on ${date}`,
      );
      assert.deepStrictEqual(
        computeFundingSeries(prefixFunding).points[t],
        fullFunding.points[t],
        `derivatives-funding prefix mismatch on ${date}`,
      );
      assert.deepStrictEqual(
        computeBtcGoldSeries(prefixBtc, prefixGold).points[t],
        fullBtcGold.points[t],
        `btc-gold prefix mismatch on ${date}`,
      );
      assert.deepStrictEqual(
        computeMinerCostSeries(prefixBtc).points[t],
        fullMinerCost.points[t],
        `miner-cost prefix mismatch on ${date}`,
      );
      assert.deepStrictEqual(
        computePuellMultipleSeries(prefixBtc).points[t],
        fullPuell.points[t],
        `puell-multiple prefix mismatch on ${date}`,
      );

      const prefixDaily = buildDailyArtifacts(
        prefixBtc,
        prefixGold,
        prefixMacro,
        prefixFunding,
        "2026-12-13T00:00:00.000Z",
      );
      const prefixRow = prefixDaily.history.rows[t];
      const fullRow = fullDaily.history.rows[t];

      assert.strictEqual(
        prefixRow.compositeScore,
        fullRow.compositeScore,
        `compositeScore prefix mismatch on ${date}`,
      );
      assert.deepStrictEqual(
        prefixRow.signalScores,
        fullRow.signalScores,
        `signalScores prefix mismatch on ${date}`,
      );
      assert.deepStrictEqual(
        prefixRow.overlayScores,
        fullRow.overlayScores,
        `overlayScores prefix mismatch on ${date}`,
      );
      assert.deepStrictEqual(
        prefixRow.models,
        fullRow.models,
        `models prefix mismatch on ${date}`,
      );
      assert.deepStrictEqual(
        prefixRow.gaps,
        fullRow.gaps,
        `gaps prefix mismatch on ${date}`,
      );
    }
  });

  test("no overnight floor or peak jumps occur on exact historical bottom/ATH days", () => {
    const at = (date: string) => {
      const idx = btc.findIndex((r) => r.date === date);
      assert.ok(idx > 0, `Invalid date ${date}`);
      return {
        prevCl: fullCycleLows.points[idx - 1],
        currCl: fullCycleLows.points[idx],
        nextCl: fullCycleLows.points[idx + 1],
        prevLl: fullLogLogPeaks.points[idx - 1],
        currLl: fullLogLogPeaks.points[idx],
        nextLl: fullLogLogPeaks.points[idx + 1],
      };
    };

    // 2015-01-14 (Cycle 1 Low): cycle-lows must NOT activate on exact bottom day
    const d2015 = at("2015-01-14");
    assert.strictEqual(d2015.prevCl.floor, null);
    assert.strictEqual(d2015.currCl.floor, null);
    assert.strictEqual(d2015.nextCl.floor, null);

    // 2018-12-15 (Cycle 2 Low): cycle-lows floor must evolve smoothly (<0.5%), no +11.8% jump
    const d2018 = at("2018-12-15");
    assert.ok(d2018.prevCl.floor !== null && d2018.currCl.floor !== null);
    const jump2018 = Math.abs(d2018.currCl.floor / d2018.prevCl.floor - 1);
    assert.ok(
      jump2018 < 0.005,
      `Expected smooth cycle-lows floor on 2018-12-15, got ${(jump2018 * 100).toFixed(2)}% jump`,
    );

    // 2021-11-08 (Cycle 3 Peak): log-log-peaks must NOT activate on exact ATH day
    const d2021 = at("2021-11-08");
    assert.strictEqual(d2021.prevLl.peak, null);
    assert.strictEqual(d2021.currLl.peak, null);
    assert.strictEqual(d2021.nextLl.peak, null);

    // 2022-11-09 (Cycle 3 Low): cycle-lows floor must evolve smoothly (<0.5%), no -10.0% jump
    const d2022 = at("2022-11-09");
    assert.ok(d2022.prevCl.floor !== null && d2022.currCl.floor !== null);
    const jump2022Cl = Math.abs(d2022.currCl.floor / d2022.prevCl.floor - 1);
    assert.ok(
      jump2022Cl < 0.005,
      `Expected smooth cycle-lows floor on 2022-11-09, got ${(jump2022Cl * 100).toFixed(2)}% jump`,
    );
    assert.ok(d2022.prevLl.trough !== null && d2022.currLl.trough !== null);
    const jump2022Ll = Math.abs(d2022.currLl.trough / d2022.prevLl.trough - 1);
    assert.ok(
      jump2022Ll < 0.005,
      `Expected smooth log-log trough on 2022-11-09, got ${(jump2022Ll * 100).toFixed(2)}% jump`,
    );

    // 2025-10-06 (Cycle 4 Peak): log-log-peaks peak must evolve smoothly (<0.5%), no -20.5% plunge
    const d2025 = at("2025-10-06");
    assert.ok(d2025.prevLl.peak !== null && d2025.currLl.peak !== null);
    const jump2025 = Math.abs(d2025.currLl.peak / d2025.prevLl.peak - 1);
    assert.ok(
      jump2025 < 0.005,
      `Expected smooth log-log peak on 2025-10-06, got ${(jump2025 * 100).toFixed(2)}% jump`,
    );
  });

  test("troughMultiplier evolves causally without ex-post 0.2087 leakage and uses 0.20 pre-confirmation fallback", () => {
    const ratioAt = (date: string) => {
      const idx = btc.findIndex((r) => r.date === date);
      const pt = fullLogLogPeaks.points[idx];
      assert.ok(pt.peak !== null && pt.trough !== null, `Expected active point on ${date}`);
      return pt.trough / pt.peak;
    };

    // Before Cycle 3 Low confirms (2023-10-23), troughMultiplier comes from confirmed 2018 low (clamped to 0.12)
    const mult2022 = ratioAt("2022-11-09");
    assert.ok(
      Math.abs(mult2022 - 0.12) < 1e-9,
      `Expected 2018-low causal troughMultiplier 0.12 on 2022-11-09, got ${mult2022}`,
    );
    assert.ok(
      Math.abs(mult2022 - 0.2087) > 0.05,
      "Must not leak ex-post 0.2087 into 2022",
    );

    // After Cycle 3 Low confirms (2023-10-23) but before Cycle 4 Peak confirms (2026-02-04):
    // 2022 low divided by 2-peak (2017+2021) OLS (~0.1805, NOT 0.2087)
    const mult2024 = ratioAt("2024-06-01");
    assert.ok(
      mult2024 > 0.175 && mult2024 < 0.186,
      `Expected 2-peak causal troughMultiplier ~0.1805 on 2024-06-01, got ${mult2024}`,
    );

    // After Cycle 4 Peak confirms (2026-02-04): 2022 low divided by 3-peak OLS (~0.2087)
    const mult2026 = ratioAt("2026-12-12");
    assert.ok(
      Math.abs(mult2026 - fullLogLogPeaks.troughMultiplier) < 1e-12,
      `Expected live/models troughMultiplier parity on 2026-12-12, got ${mult2026} vs ${fullLogLogPeaks.troughMultiplier}`,
    );

    // Pre-confirmation fallback when no post-2017 bear low is confirmed
    const pre2018Rows = btc.filter((r) => r.date <= "2018-06-01");
    assert.strictEqual(
      computeTroughMultiplier(pre2018Rows, fullLogLogPeaks.peakOls),
      PRE_CONFIRMATION_TROUGH_MULTIPLIER,
    );
    assert.strictEqual(PRE_CONFIRMATION_TROUGH_MULTIPLIER, 0.2);
  });

  test("handles empty and short boundary inputs gracefully without throwing", () => {
    const emptyCl = computeCycleLowsSeries([]);
    assert.deepStrictEqual(emptyCl.points, []);
    assert.deepStrictEqual(emptyCl.anchors, []);

    const emptyLl = computeLogLogPeaksSeries([]);
    assert.deepStrictEqual(emptyLl.points, []);
    assert.deepStrictEqual(emptyLl.anchors, []);
    assert.strictEqual(emptyLl.troughMultiplier, PRE_CONFIRMATION_TROUGH_MULTIPLIER);

    const singleCl = computeCycleLowsSeries(btc.slice(0, 1));
    assert.strictEqual(singleCl.points.length, 1);
    assert.strictEqual(singleCl.points[0].score, null);

    const singleLl = computeLogLogPeaksSeries(btc.slice(0, 1));
    assert.strictEqual(singleLl.points.length, 1);
    assert.strictEqual(singleLl.points[0].score, null);
    assert.strictEqual(singleLl.activePeakOls, null);
    assert.strictEqual(singleCl.activeBlockHeightOls, null);
  });

  test("same-day buildDailyArtifacts -> computeLiveDocuments preserves causal parity across open/unconfirmed windows and warming-up dates", () => {
    const liveParityDates = [
      "2011-12-01", // < 2 confirmed lows & < 2 confirmed peaks (warming up)
      "2015-01-14", // exact Cycle 1 bottom (inside open bear window, < 2 confirmed lows)
      "2018-12-15", // exact Cycle 2 bottom (inside open bear window, < 2 confirmed peaks)
      "2021-11-08", // exact Cycle 3 ATH (inside open peak window, < 2 confirmed peaks)
      "2022-01-10", // inside open Cycle 3 bear window & post-close unconfirmed Cycle 3 peak
      "2022-11-09", // exact Cycle 3 bottom (inside open bear window)
      "2023-06-01", // Cycle 3 bear window closed but < +100% recovery
      "2025-10-06", // exact Cycle 4 ATH (inside open peak window)
      "2026-01-15", // Cycle 4 peak window closed but < 40% drawdown
      "2026-12-12", // all historical anchors confirmed
    ] as const;

    for (const date of liveParityDates) {
      const t = btc.findIndex((r) => r.date === date);
      assert.ok(t >= 0, `Missing date ${date}`);
      const prefixBtc = btc.slice(0, t + 1);
      const prefixGold = gold.slice(0, t + 1);
      const prefixMacro = macro.slice(0, t + 1);
      const prefixFunding = funding.slice(0, t + 1);
      const ts = `${date}T12:00:00.000Z`;
      const daily = buildDailyArtifacts(
        prefixBtc,
        prefixGold,
        prefixMacro,
        prefixFunding,
        ts,
      );
      assert.strictEqual(
        isValidDailySnapshot(daily.snapshot),
        true,
        `daily.snapshot must validate on ${date}`,
      );

      const lastB = prefixBtc[t];
      const lastG = prefixGold[t];
      const { live } = computeLiveDocuments(
        daily.snapshot,
        {
          spotPriceUsd: lastB.priceUsd,
          change24hPct: 0,
          spotSource: "test",
          spotStale: false,
          spotAsOf: ts,
          blockHeight: lastB.blockHeight,
          blockHeightSource: "test",
          blockHeightStale: false,
          blockHeightAsOf: ts,
          goldPriceUsd: lastG.closeUsd,
          goldFilled: lastG.filled,
          goldSourceDate: lastG.sourceDate,
          goldSource: "test",
          goldStale: false,
          goldAsOf: ts,
        },
        ts,
      );

      assert.strictEqual(
        live.composite.score,
        daily.initialLive.composite.score,
        `live composite mismatch vs daily initialLive on ${date}`,
      );

      for (const id of ["cycle-lows", "log-log-peaks"] as const) {
        const initOv = daily.initialLive.overlays.find((o) => o.id === id)!;
        const liveOv = live.overlays.find((o) => o.id === id)!;
        assert.strictEqual(
          liveOv.score,
          initOv.score,
          `${id} live score mismatch on ${date}`,
        );
        assert.strictEqual(
          liveOv.modelValue,
          initOv.modelValue,
          `${id} live modelValue mismatch on ${date}`,
        );
      }

      const initMinerOv = daily.initialLive.overlays.find((o) => o.id === "miner-floor")!;
      const liveMinerOv = live.overlays.find((o) => o.id === "miner-floor")!;
      assert.strictEqual(
        liveMinerOv.puellMultiple,
        initMinerOv.puellMultiple,
        `miner-floor live puellMultiple mismatch on ${date}`,
      );
      assert.strictEqual(
        liveMinerOv.puell50Price,
        initMinerOv.puell50Price,
        `miner-floor live puell50Price mismatch on ${date}`,
      );

      // Chart HUD hydration must also respect warming-up (null) state without emitting bogus $1.00 curves
      if (date === "2011-12-01" || date === "2021-11-08") {
        const dataset = prepareChartDataset(daily.history, daily.models, live);
        assert.strictEqual(
          dataset.todayPoint.logLogPeak,
          null,
          `Expected null chart logLogPeak while warming up on ${date}`,
        );
        if (date === "2011-12-01") {
          assert.strictEqual(
            dataset.todayPoint.cycleLowsFloor,
            null,
            `Expected null chart cycleLowsFloor while warming up on ${date}`,
          );
        }
      }
    }
  });

  test("resilient to corrupt non-positive/NaN ticks, unsorted rows, missing spec.endDate, and <2-sample peakOls", () => {
    // 1. Corrupt priceUsd=0 / NaN ticks must neither poison OLS nor trigger false confirmation
    const corruptClRows = btc.map((r) => ({ ...r }));
    const idx2015Mar = corruptClRows.findIndex((r) => r.date === "2015-03-01");
    corruptClRows[idx2015Mar].priceUsd = 0;
    const corruptCl = computeCycleLowsSeries(corruptClRows);
    assert.ok(Number.isFinite(corruptCl.blockHeightOls.slope));
    assert.strictEqual(
      corruptCl.points[corruptCl.points.length - 1].floor,
      fullCycleLows.points[fullCycleLows.points.length - 1].floor,
    );

    const corruptLlRows = btc.map((r) => ({ ...r }));
    const idx2022Jan02 = corruptLlRows.findIndex((r) => r.date === "2022-01-02");
    corruptLlRows[idx2022Jan02].priceUsd = 0;
    const corruptLl = computeLogLogPeaksSeries(corruptLlRows);
    assert.strictEqual(corruptLl.anchors[1]?.confirmDate, "2022-01-21");

    // 2. Reversed / unsorted input rows yield identical chronological outputs
    const reversedBtc = [...btc].reverse();
    const revCl = computeCycleLowsSeries(reversedBtc);
    const revLl = computeLogLogPeaksSeries(reversedBtc);
    assert.deepStrictEqual([...revCl.points].reverse(), fullCycleLows.points);
    assert.deepStrictEqual([...revLl.points].reverse(), fullLogLogPeaks.points);
    assert.strictEqual(
      computeTroughMultiplier(reversedBtc, fullLogLogPeaks.peakOls),
      fullLogLogPeaks.troughMultiplier,
    );

    // 3. computeTroughMultiplier with <2-sample peakOls returns PRE_CONFIRMATION_TROUGH_MULTIPLIER (0.20)
    assert.strictEqual(
      computeTroughMultiplier(btc, {
        intercept: 0,
        slope: 0,
        rSquared: 0,
        sampleCount: 1,
      }),
      PRE_CONFIRMATION_TROUGH_MULTIPLIER,
    );

    // 4. Missing exact spec.endDate row (e.g. 2015-12-31 / 2022-01-01 dropped) remains prefix-invariant
    const gapBtc = btc.filter(
      (r) => r.date !== "2015-12-31" && r.date !== "2022-01-01",
    );
    const fullGapCl = computeCycleLowsSeries(gapBtc);
    const fullGapLl = computeLogLogPeaksSeries(gapBtc);
    for (const date of ["2015-12-30", "2016-01-01", "2021-12-31", "2022-01-02", "2022-01-21"]) {
      const idx = gapBtc.findIndex((r) => r.date === date);
      assert.ok(idx >= 0);
      assert.deepStrictEqual(
        computeCycleLowsSeries(gapBtc.slice(0, idx + 1)).points[idx],
        fullGapCl.points[idx],
      );
      assert.deepStrictEqual(
        computeLogLogPeaksSeries(gapBtc.slice(0, idx + 1)).points[idx],
        fullGapLl.points[idx],
      );
    }
  });
});
