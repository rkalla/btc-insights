import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  areDefaultSignalWeights,
  computeCompositeZoneAndBaseRateBacktests,
  computeRollingDcaWinRate,
  computeSignalBacktests,
  computeZoneBacktests,
  runFullBacktestSuite,
  simulateDcaComparison,
  simulateDcaEquityCurve,
} from "../shared/backtest.ts";
import { addDays, roundTo, wilsonLowerBound } from "../shared/math.ts";
import { computeCompositeScore } from "../shared/composite.ts";
import type { HistoryDailyRow, ISODate, SignalId } from "../shared/types.ts";
import { buildDailyArtifacts } from "../worker/daily.ts";
import { loadSeedDataset } from "../worker/run.ts";

describe("Walk-Forward Backtest Engine, Window-Matched Base Rates & Anchor-Locked Episodes (v3)", () => {
  const { btc, gold, macro, funding } = loadSeedDataset();
  const built = buildDailyArtifacts(
    btc,
    gold,
    macro,
    funding,
    "2026-12-12T12:00:00.000Z",
  );
  const rows = built.history.rows;

  test("wilsonLowerBound handles zero, small-n, and large-n accurately", () => {
    assert.equal(wilsonLowerBound(0, 0), 0);
    const w5 = wilsonLowerBound(5, 5);
    assert.ok(w5 > 0.6 && w5 < 0.7);
    assert.ok(wilsonLowerBound(50, 50) > w5);
    assert.ok(wilsonLowerBound(0, 10) >= 0);
  });

  test("5-quintile zone backtests compute All-Days medians, Window-Matched Base Rate, Δ vs Base Rate, and anchor-locked episodes", () => {
    const { baseRate, zones } = computeCompositeZoneAndBaseRateBacktests(rows);
    assert.equal(zones.length, 5);
    assert.equal(baseRate.startDate, "2012-01-01");
    assert.equal(baseRate.horizons.length, 3);
    assert.ok(baseRate.horizons[0].medianReturnPct > 70);
    assert.ok(baseRate.horizons[2].medianReturnPct > 800);

    const shareSum = zones.reduce((acc, z) => acc + z.sharePct, 0);
    assert.ok(Math.abs(shareSum - 100) < 0.05);

    const deepVal = zones.find((z) => z.zoneId === "deep-value")!;
    const neutral = zones.find((z) => z.zoneId === "neutral")!;
    const overheated = zones.find((z) => z.zoneId === "overheated")!;

    // 2Y All-Days median & 1Y independentEpisodeMedian: Deep Value beats Overheated strongly
    assert.ok(
      deepVal.horizons[1].medianReturnPct > overheated.horizons[1].medianReturnPct + 200,
      `Expected deep-value 2Y (${deepVal.horizons[1].medianReturnPct}%) >> overheated 2Y (${overheated.horizons[1].medianReturnPct}%)`,
    );
    assert.ok(
      deepVal.horizons[0].independentEpisodeMedian >
        overheated.horizons[0].independentEpisodeMedian,
    );

    // Safeguard #2: Anchor-locked partitioning prevents interior quintiles from collapsing to epN=1-4
    assert.ok(
      neutral.horizons[0].episodeCount >= 8,
      `Expected Neutral 1Y anchor-locked episodeCount >= 8, got ${neutral.horizons[0].episodeCount}`,
    );

    for (const z of zones) {
      assert.equal(z.horizons.length, 3);
      for (const h of z.horizons) {
        const maxPossible = Math.floor(rows.length / (h.horizonYears * 365)) + 1;
        assert.ok(h.episodeCount <= maxPossible);
        assert.ok(h.wilson90Lower <= h.episodeWinRate + 1e-3);
        assert.ok(h.p25ReturnPct <= h.medianReturnPct + 1e-9);
        assert.ok(h.medianReturnPct <= h.p75ReturnPct + 1e-9);
        assert.equal(h.lowSample, h.episodeCount < 5);
        if (h.dayCount > 0) {
          assert.ok(
            Math.abs(
              h.deltaVsBaseRatePct - (h.medianReturnPct - h.baseRateMedianReturnPct),
            ) < 0.05,
          );
        }
      }
    }

    assert.equal(computeZoneBacktests(rows).length, 5);
  });

  test("window-matched signal backtests scope each pillar to its exact valid domain (2012 vs ~2019 for funding)", () => {
    const signals = computeSignalBacktests(rows, 30);
    assert.equal(signals.length, 5);

    const pl = signals.find((s) => s.signalId === "power-law")!;
    const tech = signals.find((s) => s.signalId === "technical-sma")!;
    const fund = signals.find((s) => s.signalId === "derivatives-funding")!;

    assert.equal(pl.startDate, "2012-01-01");
    assert.ok(tech.startDate >= "2014-05-01");
    assert.ok(fund.startDate >= "2019-11-01");

    // Matched-window base rate differs between 2012-present Power Law and 2019-present Funding
    assert.notEqual(
      pl.baseRateHorizons[0].medianReturnPct,
      fund.baseRateHorizons[0].medianReturnPct,
    );
    assert.equal(
      fund.horizons[0].baseRateMedianReturnPct,
      fund.baseRateHorizons[0].medianReturnPct,
    );
  });

  test("Causal 5-Zone Dry-Powder Dynamic DCA outperforms Steady Weekly DCA with zero look-ahead bias", () => {
    const dca = simulateDcaComparison(rows, { startDate: "2018-01-01", weeklyUsd: 100 });
    assert.ok(dca.weeks > 450);
    assert.equal(dca.totalInvestedUsd, dca.weeks * 100);
    assert.ok(
      dca.dynamicDcaBtc > dca.steadyDcaBtc,
      `Expected dynamic BTC (${dca.dynamicDcaBtc}) > steady BTC (${dca.steadyDcaBtc})`,
    );
    assert.ok(dca.btcAlphaPct > 5);
    assert.ok(dca.dynamicAvgCostUsd < dca.steadyAvgCostUsd);

    const truncated = rows.slice(0, rows.findIndex((r) => r.date === "2024-01-01") + 1);
    const truncDca = simulateDcaComparison(truncated, { startDate: "2018-01-01", weeklyUsd: 100 });
    assert.ok(truncDca.weeks > 300);
    assert.ok(Number.isFinite(truncDca.btcAlphaPct));

    const full = runFullBacktestSuite(rows);
    assert.equal(full.zones.length, 5);
    assert.equal(full.signals.length, 5);
    assert.ok(full.baseRate.horizons.length === 3);
    assert.ok(full.dcaComparison.btcAlphaPct > 5);
  });

  function makeSyntheticHistoryRows(
    startDate: ISODate,
    days: Array<{
      price: number;
      compositeScore: number;
      signalScores?: Partial<Record<SignalId, number | null>>;
    }>,
  ): HistoryDailyRow[] {
    return days.map((d, idx) => ({
      date: addDays(startDate, idx),
      price: d.price,
      realizedPrice: null,
      mvrv: null,
      blockHeight: 800_000 + idx * 144,
      gold: 2000,
      goldFilled: false,
      sma200d: null,
      sma200w: null,
      vol90: null,
      vol365: null,
      netLiquidityMillions: null,
      netLiquidityYoYPct: null,
      nfci: null,
      funding30dAnnPct: null,
      compositeScore: d.compositeScore,
      models: {
        powerLawFair: d.price,
        cycleLowsFloor: null,
        logLogPeak: null,
        logLogTrough: null,
        linearCeiling: d.price,
        linearFloor: d.price,
        minerElecFloor: null,
        minerProdCost: null,
      },
      gaps: {
        powerLawPct: 0,
        cycleLowsPct: null,
        logLogPeaksPct: null,
        sma200wRatio: null,
        mayerMultiple: null,
        btcGoldZ4y: null,
        btcGoldZ52w: null,
        minerElecRatio: null,
      },
      signalScores: {
        "power-law": d.signalScores?.["power-law"] ?? d.compositeScore,
        "onchain-mvrv": d.signalScores?.["onchain-mvrv"] ?? d.compositeScore,
        "technical-sma": d.signalScores?.["technical-sma"] ?? d.compositeScore,
        "macro-liquidity": d.signalScores?.["macro-liquidity"] ?? d.compositeScore,
        "derivatives-funding":
          d.signalScores?.["derivatives-funding"] ?? d.compositeScore,
      },
      overlayScores: {
        "cycle-lows": null,
        "log-log-peaks": null,
        "btc-gold": null,
      },
    }));
  }

  test("W3: 2017-01-01 to 2017-12-17 surfaces positive unspentCashUsd, actualDynamicBtc < dynamicDcaBtc, and monotonic actual BTC", () => {
    const sim = simulateDcaEquityCurve(rows, {
      startDate: "2017-01-01",
      endDate: "2017-12-17",
      weeklyUsd: 100,
    });
    const lastPt = sim.points[sim.points.length - 1]!;

    assert.ok(sim.unspentCashUsd > 0, `Expected unspentCashUsd > 0, got ${sim.unspentCashUsd}`);
    assert.ok(sim.actualDynamicBtc < sim.summary.dynamicDcaBtc);
    assert.equal(
      sim.dynamicFinalValueUsd,
      sim.actualDynamicBtc * lastPt.price + sim.unspentCashUsd,
    );
    assert.equal(lastPt.cashReserveUsd, sim.unspentCashUsd);

    for (let i = 1; i < sim.points.length; i += 1) {
      assert.ok(
        sim.points[i]!.dynamicBtc >= sim.points[i - 1]!.dynamicBtc,
        `Expected monotonic non-decreasing dynamicBtc at index ${i}`,
      );
    }
  });

  test("W5: TWR Max Drawdown strips weekly inflows, rewards cash reserves, and handles trailing & same-day liveSpot", () => {
    // 1. Real 2021-01-01 -> end: Steady TWR Max DD matches BTC spot weekly/trailing drawdown (~-74%)
    const sim2021 = simulateDcaEquityCurve(rows, {
      startDate: "2021-01-01",
      weeklyUsd: 100,
    });
    const eligible2021 = rows.filter((r) => r.date >= "2021-01-01" && r.price > 0);
    const weeklyPrices: number[] = [];
    for (let i = 0; i < eligible2021.length; i += 7) {
      weeklyPrices.push(eligible2021[i]!.price);
    }
    const lastEligible2021 = eligible2021[eligible2021.length - 1]!;
    const lastWeekly2021 = eligible2021[(weeklyPrices.length - 1) * 7]!;
    if (lastEligible2021.date > lastWeekly2021.date) {
      weeklyPrices.push(lastEligible2021.price);
    }
    let peakSpot = weeklyPrices[0]!;
    let spotMaxDd = 0;
    for (const p of weeklyPrices) {
      peakSpot = Math.max(peakSpot, p);
      spotMaxDd = Math.min(spotMaxDd, ((p / peakSpot) - 1) * 100);
    }
    assert.ok(
      Math.abs(sim2021.steadyMaxDrawdownPct - spotMaxDd) < 1e-9,
      `Expected Steady TWR DD (${sim2021.steadyMaxDrawdownPct}) === spot DD (${spotMaxDd})`,
    );
    assert.ok(sim2021.steadyMaxDrawdownPct < -70);

    // 2. Synthetic crash masked by massive inflows: spot drops -70% while dollar balance rises
    const syntheticCrash = makeSyntheticHistoryRows("2025-01-01", [
      // Week 0 (day 0): price $100, Overheated (0.0x spend -> Dynamic holds 100% cash)
      { price: 100, compositeScore: 90 },
      ...Array.from({ length: 6 }, () => ({ price: 100, compositeScore: 90 })),
      // Week 1 (day 7): price $30 (-70%), Elevated (0.5x spend)
      { price: 30, compositeScore: 70 },
    ]);
    const crashSim = simulateDcaEquityCurve(syntheticCrash, {
      startDate: "2025-01-01",
      weeklyUsd: 1000,
    });
    assert.ok(crashSim.points[1]!.steadyValueUsd > crashSim.points[0]!.steadyValueUsd);
    assert.ok(Math.abs(crashSim.steadyMaxDrawdownPct - -70) < 1e-9);
    // Dynamic stayed 100% in cash during Week 0->1 drop, so Dynamic TWR DD is 0%
    assert.equal(crashSim.dynamicMaxDrawdownPct, 0);

    // Partial cash cushion (50% invested at Week 0, then -60% crash at Week 1)
    const partialCashCrash = makeSyntheticHistoryRows("2025-01-01", [
      { price: 100, compositeScore: 70 }, // 0.5x spend -> 50% cash
      ...Array.from({ length: 6 }, () => ({ price: 100, compositeScore: 70 })),
      { price: 40, compositeScore: 50 }, // -60% spot drop -> Dynamic loses 30%
    ]);
    const partialSim = simulateDcaEquityCurve(partialCashCrash, {
      startDate: "2025-01-01",
      weeklyUsd: 100,
    });
    assert.ok(Math.abs(partialSim.steadyMaxDrawdownPct - -60) < 1e-9);
    assert.ok(Math.abs(partialSim.dynamicMaxDrawdownPct - -30) < 1e-9);
    assert.ok(
      Math.abs(partialSim.dynamicMaxDrawdownPct) <
        Math.abs(partialSim.steadyMaxDrawdownPct),
    );

    // 3. Trailing mark-to-market day (inflow = 0) updates TWR DD accurately
    const trailingDrop = makeSyntheticHistoryRows("2025-01-01", [
      { price: 100, compositeScore: 70 }, // Week 0: 50% cash
      { price: 100, compositeScore: 70 },
      { price: 50, compositeScore: 30 }, // Day 1 trailing -50%
    ]);
    const trailingSim = simulateDcaEquityCurve(trailingDrop, {
      startDate: "2025-01-01",
      weeklyUsd: 100,
    });
    assert.equal(trailingSim.points.length, 2);
    assert.ok(Math.abs(trailingSim.steadyMaxDrawdownPct - -50) < 1e-9);
    assert.ok(Math.abs(trailingSim.dynamicMaxDrawdownPct - -25) < 1e-9);

    // 4. Same-day liveSpot revaluation for weeks === 1 and weeks === 2
    const singleWeek = makeSyntheticHistoryRows("2025-01-01", [
      { price: 100, compositeScore: 70 }, // 0.5x spend -> 50% cash
    ]);
    const sameDaySingle = simulateDcaEquityCurve(singleWeek, {
      startDate: "2025-01-01",
      weeklyUsd: 100,
      liveSpot: { date: "2025-01-01", priceUsd: 50 },
    });
    assert.equal(sameDaySingle.points.length, 1);
    assert.ok(Math.abs(sameDaySingle.steadyMaxDrawdownPct - -50) < 1e-9);
    assert.ok(Math.abs(sameDaySingle.dynamicMaxDrawdownPct - -25) < 1e-9);

    const threeWeekPeakThenSameDayDrop = makeSyntheticHistoryRows("2025-01-01", [
      { price: 100, compositeScore: 50 },
      ...Array.from({ length: 6 }, () => ({ price: 100, compositeScore: 50 })),
      { price: 200, compositeScore: 50 }, // Week 1 close = 200 (peak NAV = 2)
      ...Array.from({ length: 6 }, () => ({ price: 200, compositeScore: 50 })),
      { price: 150, compositeScore: 50 }, // Week 2 close = 150, then same-day live = 100
    ]);
    const sameDayMulti = simulateDcaEquityCurve(threeWeekPeakThenSameDayDrop, {
      startDate: "2025-01-01",
      weeklyUsd: 100,
      liveSpot: { date: "2025-01-15", priceUsd: 100 }, // -50% from Week 1 peak 200 (with inflow bought at 150)
    });
    assert.equal(sameDayMulti.points.length, 3);
    assert.ok(Math.abs(sameDayMulti.steadyMaxDrawdownPct - -50) < 1e-9);
    assert.equal(sameDayMulti.points[2]!.price, 100);
  });

  test("W6: preset windows mark to history.endDate, match simulateDcaComparison 1:1, and revalue to liveSpot", () => {
    const presets: ISODate[] = [
      "2012-01-01",
      "2015-01-01",
      "2017-01-01",
      "2018-01-01",
      "2021-01-01",
    ];
    for (const startDate of presets) {
      const eq = simulateDcaEquityCurve(rows, { startDate, weeklyUsd: 100 });
      const cmp = simulateDcaComparison(rows, { startDate, weeklyUsd: 100 });
      assert.equal(eq.summary.endDate, built.history.endDate);
      assert.equal(eq.points[eq.points.length - 1]!.date, built.history.endDate);
      assert.deepEqual(eq.summary, cmp);
    }

    // Trailing liveSpot after lastWeekly.date
    const base = simulateDcaEquityCurve(rows, { startDate: "2021-01-01", weeklyUsd: 100 });
    const trailingLiveDate = addDays(built.history.endDate, 1);
    const trailingLivePrice = 150_000;
    const withTrailingLive = simulateDcaEquityCurve(rows, {
      startDate: "2021-01-01",
      weeklyUsd: 100,
      liveSpot: {
        date: trailingLiveDate,
        priceUsd: trailingLivePrice,
        compositeScore: 88,
      },
    });
    const trailingLastPt = withTrailingLive.points[withTrailingLive.points.length - 1]!;
    assert.equal(withTrailingLive.summary.endDate, trailingLiveDate);
    assert.equal(trailingLastPt.date, trailingLiveDate);
    assert.equal(trailingLastPt.price, trailingLivePrice);
    assert.equal(trailingLastPt.compositeScore, 88);
    assert.equal(trailingLastPt.zoneId, "overheated");
    assert.equal(
      withTrailingLive.steadyFinalValueUsd,
      base.summary.steadyDcaBtc * trailingLivePrice,
    );
    assert.equal(
      withTrailingLive.dynamicFinalValueUsd,
      base.actualDynamicBtc * trailingLivePrice + base.unspentCashUsd,
    );
    assert.equal(
      trailingLastPt.dynamicEffectiveBtc,
      withTrailingLive.summary.dynamicDcaBtc,
    );

    // Same-day liveSpot when liveSpot.date === lastWeekly.date
    const lastWeeklyDate = base.points[base.summary.weeks - 1]!.date;
    const sameDayRows = rows.filter((r) => r.date <= lastWeeklyDate);
    const sameDayLivePrice = 123_456;
    const withSameDayLive = simulateDcaEquityCurve(sameDayRows, {
      startDate: "2021-01-01",
      weeklyUsd: 100,
      liveSpot: {
        date: lastWeeklyDate,
        priceUsd: sameDayLivePrice,
        compositeScore: 15,
      },
    });
    const sameDayLastPt =
      withSameDayLive.points[withSameDayLive.points.length - 1]!;
    assert.equal(withSameDayLive.points.length, withSameDayLive.summary.weeks);
    assert.equal(withSameDayLive.summary.endDate, lastWeeklyDate);
    assert.equal(sameDayLastPt.date, lastWeeklyDate);
    assert.equal(sameDayLastPt.price, sameDayLivePrice);
    assert.equal(sameDayLastPt.compositeScore, 15);
    assert.equal(sameDayLastPt.zoneId, "deep-value");
    assert.equal(
      withSameDayLive.steadyFinalValueUsd,
      withSameDayLive.summary.steadyDcaBtc * sameDayLivePrice,
    );
    assert.equal(
      withSameDayLive.dynamicFinalValueUsd,
      withSameDayLive.actualDynamicBtc * sameDayLivePrice +
        withSameDayLive.unspentCashUsd,
    );
    assert.equal(
      sameDayLastPt.dynamicEffectiveBtc,
      withSameDayLive.summary.dynamicDcaBtc,
    );
  });

  test("W8: areDefaultSignalWeights handles proportional scaling, custom weights, and all-zero weights", () => {
    assert.equal(areDefaultSignalWeights(undefined), true);
    assert.equal(areDefaultSignalWeights(null), true);
    assert.equal(
      areDefaultSignalWeights({
        "power-law": 0.4,
        "onchain-mvrv": 0.4,
        "technical-sma": 0.4,
        "macro-liquidity": 0.4,
        "derivatives-funding": 0.4,
      }),
      true,
    );
    assert.equal(
      areDefaultSignalWeights({
        "power-law": 0,
        "onchain-mvrv": 0,
        "technical-sma": 0,
        "macro-liquidity": 0,
        "derivatives-funding": 0,
      }),
      false,
    );
    assert.equal(
      areDefaultSignalWeights({
        "power-law": 0.3,
        "onchain-mvrv": 0.5,
        "technical-sma": 0.1,
        "macro-liquidity": 0.05,
        "derivatives-funding": 0.05,
      }),
      false,
    );
    assert.equal(
      areDefaultSignalWeights({
        "power-law": -0.2,
        "onchain-mvrv": 0.2,
        "technical-sma": 0.2,
        "macro-liquidity": 0.2,
        "derivatives-funding": 0.2,
      }),
      false,
    );

    // Proportional scaling matches default-weight equity curve 1:1 (no rounding boundary drift)
    const defaultSim = simulateDcaEquityCurve(rows, {
      startDate: "2018-01-01",
      weeklyUsd: 100,
    });
    const scaledSim = simulateDcaEquityCurve(rows, {
      startDate: "2018-01-01",
      weeklyUsd: 100,
      weights: {
        "power-law": 0.4,
        "onchain-mvrv": 0.4,
        "technical-sma": 0.4,
        "macro-liquidity": 0.4,
        "derivatives-funding": 0.4,
      },
    });
    assert.deepEqual(scaledSim.summary, defaultSim.summary);
  });

  test("Starting cash reserve & weeksConstrainedByZeroCash deploy fairly against Steady DCA", () => {
    // Synthetic Deep Value streak (2.5x multiplier) with $0 vs $2000 reserve
    const deepValueStreak = makeSyntheticHistoryRows(
      "2025-01-01",
      Array.from({ length: 70 }, () => ({ price: 50_000, compositeScore: 10 })),
    );
    const noReserve = simulateDcaEquityCurve(deepValueStreak, {
      startDate: "2025-01-01",
      weeklyUsd: 100,
      startingCashReserveUsd: 0,
    });
    assert.equal(noReserve.weeksConstrainedByZeroCash, noReserve.summary.weeks);
    assert.equal(noReserve.actualDynamicBtc, noReserve.summary.steadyDcaBtc);

    const withReserve = simulateDcaEquityCurve(deepValueStreak, {
      startDate: "2025-01-01",
      weeklyUsd: 100,
      startingCashReserveUsd: 2000,
    });
    assert.equal(withReserve.startingCashReserveUsd, 2000);
    assert.equal(
      withReserve.summary.totalInvestedUsd,
      withReserve.summary.weeks * 100 + 2000,
    );
    assert.equal(withReserve.points[0]!.steadyBtc, (100 + 2000) / 50_000);
    assert.ok(
      withReserve.weeksConstrainedByZeroCash < noReserve.weeksConstrainedByZeroCash,
    );

    // Real Past 1Y window parity & reserve deployment
    const past1YStart = addDays(built.history.endDate, -365);
    const realNoReserve = simulateDcaEquityCurve(rows, {
      startDate: past1YStart,
      weeklyUsd: 100,
      startingCashReserveUsd: 0,
    });
    const realWithReserve = simulateDcaEquityCurve(rows, {
      startDate: past1YStart,
      weeklyUsd: 100,
      startingCashReserveUsd: 2000,
    });
    assert.ok(realNoReserve.weeksConstrainedByZeroCash > 0);
    assert.ok(
      realWithReserve.weeksConstrainedByZeroCash <
        realNoReserve.weeksConstrainedByZeroCash,
    );
    assert.equal(
      realWithReserve.summary.totalInvestedUsd,
      realWithReserve.summary.weeks * 100 + 2000,
    );
    assert.deepEqual(
      realWithReserve.summary,
      simulateDcaComparison(rows, {
        startDate: past1YStart,
        weeklyUsd: 100,
        startingCashReserveUsd: 2000,
      }),
    );
  });

  test("computeRollingDcaWinRate returns annual 4-year windows, respects options, and skips truncated leading years", () => {
    const rolling = computeRollingDcaWinRate(rows);
    assert.equal(rolling.total, 11);
    assert.equal(rolling.windows[0]!.startDate, "2012-01-01");
    assert.equal(rolling.windows[0]!.endDate, "2016-01-01");
    assert.equal(rolling.windows[10]!.startDate, "2022-01-01");
    assert.equal(rolling.windows[10]!.endDate, "2026-01-01");

    const countedWins = rolling.windows.filter((w) => w.won).length;
    assert.equal(rolling.wins, countedWins);
    assert.equal(rolling.winRatePct, roundTo((countedWins / 11) * 100, 1));
    for (const w of rolling.windows) {
      assert.equal(w.won, w.btcAlphaPct > 0);
      assert.equal(w.won, w.dynamicFinalValueUsd > w.steadyFinalValueUsd);
    }

    // Respects startingCashReserveUsd & weights options
    const withOptions = computeRollingDcaWinRate(rows, {
      weeklyUsd: 100,
      startingCashReserveUsd: 2000,
      weights: {
        "power-law": 0.4,
        "onchain-mvrv": 0.0,
        "technical-sma": 0.6,
        "macro-liquidity": 0.0,
        "derivatives-funding": 0.0,
      },
    });
    assert.equal(withOptions.total, 11);
    assert.notEqual(
      withOptions.windows[5]!.btcAlphaPct,
      rolling.windows[5]!.btcAlphaPct,
    );
    assert.notEqual(
      withOptions.windows[5]!.steadyFinalValueUsd,
      rolling.windows[5]!.steadyFinalValueUsd,
    );

    // Truncated leading history skips partial earlier years
    const truncated = rows.filter((r) => r.date >= "2016-06-01");
    const truncatedRolling = computeRollingDcaWinRate(truncated);
    assert.equal(truncatedRolling.total, 6);
    assert.equal(truncatedRolling.windows[0]!.startDate, "2017-01-01");
    assert.equal(truncatedRolling.windows[5]!.startDate, "2022-01-01");

    assert.deepEqual(computeRollingDcaWinRate([]), {
      wins: 0,
      total: 0,
      winRatePct: 0,
      windows: [],
    });
  });

  test("computeCompositeScore safely ignores NaN, Infinity, and negative signal weights", () => {
    const scores = {
      "power-law": 20,
      "onchain-mvrv": 80,
      "technical-sma": 90,
      "macro-liquidity": 40,
      "derivatives-funding": 60,
    };

    const res = computeCompositeScore(scores, {
      weights: {
        "power-law": 0.5,
        "onchain-mvrv": Number.NaN,
        "technical-sma": Number.POSITIVE_INFINITY,
        "macro-liquidity": 0.5,
        "derivatives-funding": -0.25,
      },
    });

    assert.equal(Number.isFinite(res.score), true);
    assert.equal(res.score, 30); // (0.5 * 20 + 0.5 * 40)
    assert.deepEqual(res.effectiveWeights, {
      "power-law": 0.5,
      "onchain-mvrv": 0,
      "technical-sma": 0,
      "macro-liquidity": 0.5,
      "derivatives-funding": 0,
    });

    // All non-finite weights fall back cleanly to Neutral 50
    const allBad = computeCompositeScore(scores, {
      weights: {
        "power-law": Number.NaN,
        "onchain-mvrv": Number.POSITIVE_INFINITY,
        "technical-sma": Number.NEGATIVE_INFINITY,
        "macro-liquidity": Number.NaN,
        "derivatives-funding": -1,
      },
    });
    assert.equal(allBad.score, 50);
  });
});
