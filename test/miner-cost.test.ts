import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  DEFAULT_ELEC_RATE_USD,
  DEFAULT_PUE,
  ELEC_TO_TOTAL_COST_RATIO,
  FLEET_EFFICIENCY_MILESTONES,
  PUELL_SMA_WINDOW,
  PUELL_STRESS_THRESHOLD,
  computeBlockSubsidy,
  computeMinerCostPoint,
  computeMinerCostSeries,
  computeNominalDailyIssuance,
  computePuellMultipleSeries,
  evaluateFleetEfficiencyJPerTh,
  scoreLivePuellMultiple,
} from "../shared/models/miner-cost.ts";
import { computeMinerFloorSummary } from "../shared/backtest.ts";
import { buildDailyArtifacts } from "../worker/daily.ts";
import { loadSeedDataset } from "../worker/run.ts";

describe("shared/models/miner-cost.ts — Strictly Causal Non-Circular Miner Production Cost", () => {
  test("exact formula verification for kWh, PUE, $0.05/kWh, 0.60 ratio, and halving subsidy boundaries", () => {
    // Deterministic halving transitions across blocks 210k / 420k / 630k / 840k / 1.05M
    assert.equal(computeBlockSubsidy(0), 50);
    assert.equal(computeBlockSubsidy(209_999), 50);
    assert.equal(computeBlockSubsidy(210_000), 25);
    assert.equal(computeBlockSubsidy(419_999), 25);
    assert.equal(computeBlockSubsidy(420_000), 12.5);
    assert.equal(computeBlockSubsidy(629_999), 12.5);
    assert.equal(computeBlockSubsidy(630_000), 6.25);
    assert.equal(computeBlockSubsidy(839_999), 6.25);
    assert.equal(computeBlockSubsidy(840_000), 3.125);
    assert.equal(computeBlockSubsidy(1_050_000), 1.5625);

    assert.equal(computeNominalDailyIssuance(209_999), 7200);
    assert.equal(computeNominalDailyIssuance(210_000), 3600);
    assert.equal(computeNominalDailyIssuance(420_000), 1800);
    assert.equal(computeNominalDailyIssuance(630_000), 900);
    assert.equal(computeNominalDailyIssuance(840_000), 450);

    // Exact formula check at Halving 4 knot (2024-04-20 = 28.5 J/TH)
    const hashRateThs = 600_000_000; // 600 EH/s
    const priceUsd = 65_000;
    const preHalving = computeMinerCostPoint({
      date: "2024-04-20",
      priceUsd,
      blockHeight: 839_999,
      sma14HashRateThs: hashRateThs,
    });
    const postHalving = computeMinerCostPoint({
      date: "2024-04-20",
      priceUsd,
      blockHeight: 840_000,
      sma14HashRateThs: hashRateThs,
    });

    const expectedDailyKwh = (hashRateThs * 28.5 * DEFAULT_PUE * 24) / 1_000;
    const expectedPreFloor = (expectedDailyKwh * DEFAULT_ELEC_RATE_USD) / 900;
    const expectedPostFloor = (expectedDailyKwh * DEFAULT_ELEC_RATE_USD) / 450;

    assert.equal(preHalving.fleetEfficiencyJPerTh, 28.5);
    assert.equal(preHalving.hashRateEh, 600);
    assert.equal(preHalving.dailyKwh, expectedDailyKwh);
    assert.equal(preHalving.minerElecFloor, expectedPreFloor);
    assert.equal(preHalving.minerProdCost, expectedPreFloor / ELEC_TO_TOTAL_COST_RATIO);
    assert.equal(preHalving.minerElecRatio, priceUsd / expectedPreFloor);

    // Halving doubles electrical and all-in production cost overnight
    assert.ok(
      Math.abs((postHalving.minerElecFloor! / preHalving.minerElecFloor!) - 2) < 1e-12,
    );
    assert.equal(postHalving.minerElecFloor, expectedPostFloor);
    assert.equal(postHalving.minerProdCost, expectedPostFloor / ELEC_TO_TOTAL_COST_RATIO);
    assert.ok(
      Math.abs((postHalving.minerElecRatio! / preHalving.minerElecRatio!) - 0.5) < 1e-12,
    );
  });

  test("pre-2014 ASIC-era gate returns null and post-latest milestone clamps without downward extrapolation", () => {
    assert.equal(evaluateFleetEfficiencyJPerTh("2010-07-18"), null);
    assert.equal(evaluateFleetEfficiencyJPerTh("2013-12-31"), null);
    assert.equal(evaluateFleetEfficiencyJPerTh("2014-01-01"), 2000);

    const lastMilestone =
      FLEET_EFFICIENCY_MILESTONES[FLEET_EFFICIENCY_MILESTONES.length - 1]!;
    assert.equal(evaluateFleetEfficiencyJPerTh(lastMilestone.date), lastMilestone.jPerTh);
    assert.equal(evaluateFleetEfficiencyJPerTh("2027-06-15"), lastMilestone.jPerTh);
    assert.equal(evaluateFleetEfficiencyJPerTh("2035-01-01"), lastMilestone.jPerTh);

    // Strictly monotone non-increasing across milestones
    for (let i = 1; i < FLEET_EFFICIENCY_MILESTONES.length; i += 1) {
      assert.ok(
        FLEET_EFFICIENCY_MILESTONES[i]!.date >
          FLEET_EFFICIENCY_MILESTONES[i - 1]!.date,
      );
      assert.ok(
        FLEET_EFFICIENCY_MILESTONES[i]!.jPerTh <
          FLEET_EFFICIENCY_MILESTONES[i - 1]!.jPerTh,
      );
    }

    // Pre-2014 computeMinerCostPoint returns null cost & ratio even with positive hashrate
    const pre2014 = computeMinerCostPoint({
      date: "2013-12-31",
      priceUsd: 750,
      blockHeight: 277_900,
      sma14HashRateThs: 10_000,
    });
    assert.equal(pre2014.fleetEfficiencyJPerTh, null);
    assert.equal(pre2014.minerElecFloor, null);
    assert.equal(pre2014.minerProdCost, null);
    assert.equal(pre2014.minerElecRatio, null);
  });

  test("non-circularity: BTC price crashes or spikes never alter J/TH, ElecFloor, or All-In ProdCost", () => {
    const baseRows = Array.from({ length: 20 }, (_, i) => ({
      date: `2026-11-${String(i + 1).padStart(2, "0")}`,
      priceUsd: 90_000,
      blockHeight: 970_000 + i * 144,
      hashRate: 1_000_000_000,
    }));
    const crashedRows = baseRows.map((r) => ({ ...r, priceUsd: 25_000 }));

    const baseRes = computeMinerCostSeries(baseRows);
    const crashRes = computeMinerCostSeries(crashedRows);

    for (let i = 0; i < baseRows.length; i += 1) {
      assert.equal(
        crashRes.points[i]!.fleetEfficiencyJPerTh,
        baseRes.points[i]!.fleetEfficiencyJPerTh,
      );
      assert.equal(
        crashRes.points[i]!.minerElecFloor,
        baseRes.points[i]!.minerElecFloor,
      );
      assert.equal(
        crashRes.points[i]!.minerProdCost,
        baseRes.points[i]!.minerProdCost,
      );
      assert.ok(
        Math.abs(
          crashRes.points[i]!.minerElecRatio! / baseRes.points[i]!.minerElecRatio! -
            25_000 / 90_000,
        ) < 1e-12,
      );
    }
  });

  test("gracefully handles missing/null HashRate rows without throwing", () => {
    const allNull = computeMinerCostSeries([
      { date: "2026-12-01", priceUsd: 50_000, blockHeight: 975_000, hashRate: null },
      { date: "2026-12-02", priceUsd: 50_000, blockHeight: 975_144, hashRate: undefined },
    ]);
    assert.equal(allNull.points[0]!.minerElecFloor, null);
    assert.equal(allNull.points[1]!.minerElecFloor, null);
    assert.equal(allNull.points[1]!.minerProdCost, null);
    assert.equal(allNull.points[1]!.minerElecRatio, null);

    // Trailing single null (e.g. UTC midnight Coin Metrics lag) averages available valid days in trailing 14d window
    const trailingNull = computeMinerCostSeries([
      { date: "2026-12-01", priceUsd: 50_000, blockHeight: 975_000, hashRate: 900_000_000 },
      { date: "2026-12-02", priceUsd: 50_000, blockHeight: 975_144, hashRate: 1_100_000_000 },
      { date: "2026-12-03", priceUsd: 50_000, blockHeight: 975_288, hashRate: null },
    ]);
    assert.equal(trailingNull.points[2]!.sma14HashRateThs, 1_000_000_000);
    assert.ok(trailingNull.points[2]!.minerElecFloor! > 40_000);

    // Non-finite hashRateSmaDays falls back safely to default 14-day window
    const nanSma = computeMinerCostSeries(
      [
        { date: "2026-12-01", priceUsd: 50_000, blockHeight: 975_000, hashRate: 900_000_000 },
        { date: "2026-12-02", priceUsd: 50_000, blockHeight: 975_144, hashRate: 1_100_000_000 },
      ],
      { hashRateSmaDays: Number.NaN },
    );
    assert.equal(nanSma.points[1]!.sma14HashRateThs, 1_000_000_000);
    assert.ok(nanSma.points[1]!.minerElecFloor! > 40_000);
  });

  test("strict prefix-invariance (zero look-ahead) across 2010-2026 seed dataset and landmark sanity checks", () => {
    const { btc } = loadSeedDataset();
    const full = computeMinerCostSeries(btc);

    // Pre-2014 must be null everywhere
    for (let i = 0; i < btc.length; i += 1) {
      if (btc[i]!.date < "2014-01-01") {
        assert.equal(full.points[i]!.minerElecFloor, null, `Expected null before 2014 on ${btc[i]!.date}`);
        assert.equal(full.points[i]!.minerProdCost, null);
        assert.equal(full.points[i]!.minerElecRatio, null);
      } else {
        assert.ok(
          full.points[i]!.minerElecFloor !== null && full.points[i]!.minerElecFloor! > 0,
          `Expected positive minerElecFloor on ${btc[i]!.date}`,
        );
      }
    }

    // Strict prefix-invariance at sampled cycle landmarks & halvings
    const checkDates = [
      "2013-12-31",
      "2014-01-01",
      "2015-01-14",
      "2016-07-09",
      "2017-12-16",
      "2018-12-15",
      "2020-03-12",
      "2020-05-11",
      "2021-06-28",
      "2021-11-08",
      "2022-11-09",
      "2024-04-19",
      "2024-04-20",
      "2025-10-06",
      "2026-12-12",
    ] as const;

    for (const date of checkDates) {
      const k = btc.findIndex((r) => r.date === date) + 1;
      assert.ok(k > 0, `Missing date ${date}`);
      const prefix = computeMinerCostSeries(btc.slice(0, k));
      assert.deepStrictEqual(
        prefix.points[k - 1],
        full.points[k - 1],
        `Prefix invariance violated on ${date}`,
      );
    }

    // Landmark economic sanity checks
    const at = (d: string) => full.points[btc.findIndex((r) => r.date === d)]!;
    // 2018 low: near electrical floor (< 1.25x)
    assert.ok(at("2018-12-15").minerElecRatio! < 1.25 && at("2018-12-15").minerElecRatio! > 0.8);
    // Mar 2020 COVID low: sub-1.0x capitulation
    assert.ok(at("2020-03-12").minerElecRatio! < 1.0);
    // Nov 2022 FTX low: near electrical floor (< 1.25x)
    assert.ok(at("2022-11-09").minerElecRatio! < 1.25 && at("2022-11-09").minerElecRatio! > 0.8);
    // Apr 2024 halving overnight jump (~2x)
    const halvingRatio = at("2024-04-20").minerElecFloor! / at("2024-04-19").minerElecFloor!;
    assert.ok(halvingRatio > 1.85 && halvingRatio < 2.15);
    // Oct 2025 peak: compressed peak multiple (~2.0x)
    assert.ok(at("2025-10-06").minerElecRatio! > 1.8 && at("2025-10-06").minerElecRatio! < 2.3);
    // Dec 2026 drawdown: sub-1.0x electrical floor test
    assert.ok(at("2026-12-12").minerElecRatio! < 1.05 && at("2026-12-12").minerElecFloor! > 45_000);
  });

  test("strict non-voting invariant: compositeScore and Dynamic DCA are 100% invariant to miner HashRate", () => {
    const seed = loadSeedDataset();
    const withHashRate = buildDailyArtifacts(
      seed.btc,
      seed.gold,
      seed.macro,
      seed.funding,
      "2026-12-12T12:00:00.000Z",
    );
    const withoutHashRate = buildDailyArtifacts(
      seed.btc.map((r) => ({ ...r, hashRate: null })),
      seed.gold,
      seed.macro,
      seed.funding,
      "2026-12-12T12:00:00.000Z",
    );
    const perturbedHashRate = buildDailyArtifacts(
      seed.btc.map((r) => ({
        ...r,
        hashRate: r.hashRate ? r.hashRate * 5 : null,
      })),
      seed.gold,
      seed.macro,
      seed.funding,
      "2026-12-12T12:00:00.000Z",
    );

    assert.equal(withHashRate.history.rowCount, withoutHashRate.history.rowCount);
    for (let i = 0; i < withHashRate.history.rowCount; i += 1) {
      assert.strictEqual(
        withHashRate.history.rows[i]!.compositeScore,
        withoutHashRate.history.rows[i]!.compositeScore,
      );
      assert.strictEqual(
        withHashRate.history.rows[i]!.compositeScore,
        perturbedHashRate.history.rows[i]!.compositeScore,
      );
      assert.deepStrictEqual(
        withHashRate.history.rows[i]!.signalScores,
        withoutHashRate.history.rows[i]!.signalScores,
      );
    }

    assert.deepStrictEqual(
      withHashRate.models.backtest.dcaComparison,
      withoutHashRate.models.backtest.dcaComparison,
    );
    assert.deepStrictEqual(
      withHashRate.models.backtest.dcaComparison,
      perturbedHashRate.models.backtest.dcaComparison,
    );
  });
});

describe("shared/models/miner-cost.ts — Strictly Causal Nominal Puell Multiple Companion (Issue #123)", () => {
  test("exact formula verification across halving boundaries (210k / 420k / 630k / 840k / 1.05M) and warm-up", () => {
    // Empty input returns empty result
    const empty = computePuellMultipleSeries([]);
    assert.deepEqual(empty.points, []);
    assert.equal(empty.latest, null);
    assert.deepEqual(empty.tail365IssuanceUsd, []);

    const halvingBlocks = [210_000, 420_000, 630_000, 840_000, 1_050_000] as const;
    for (const halvingBlock of halvingBlocks) {
      const flatPrice = 50_000;
      const rows = Array.from({ length: 366 }, (_, i) => ({
        date: `2024-${String(Math.floor(i / 31) + 1).padStart(2, "0")}-${String((i % 31) + 1).padStart(2, "0")}`,
        priceUsd: flatPrice,
        blockHeight: i < 365 ? halvingBlock - 1 : halvingBlock,
      }));

      const res = computePuellMultipleSeries(rows);
      // Warm-up: indices 0..363 must be null
      for (let i = 0; i < PUELL_SMA_WINDOW - 1; i += 1) {
        assert.equal(res.points[i]!.puellMultiple, null);
        assert.equal(res.points[i]!.puell50Price, null);
        assert.equal(res.points[i]!.sma365IssuanceUsd, null);
      }

      // Day 364 (index 364, pre-halving flat price): Puell = 1.0, puell50Price = 0.50 * flatPrice
      const pre = res.points[364]!;
      assert.ok(Math.abs(pre.puellMultiple! - 1.0) < 1e-12);
      assert.ok(Math.abs(pre.puell50Price! - 0.5 * flatPrice) < 1e-12);

      // Day 365 (index 365, halving day): issuance halves overnight while 364 prior days had pre-halving subsidy
      const post = res.points[365]!;
      const expectedPuell = 0.5 / (364.5 / 365);
      const expectedPuell50 = (364.5 / 365) * flatPrice;
      assert.ok(
        Math.abs(post.puellMultiple! - expectedPuell) < 1e-12,
        `Halving ${halvingBlock}: expected Puell ${expectedPuell}, got ${post.puellMultiple}`,
      );
      assert.ok(
        Math.abs(post.puell50Price! - expectedPuell50) < 1e-10,
        `Halving ${halvingBlock}: expected puell50Price ${expectedPuell50}, got ${post.puell50Price}`,
      );
    }
  });

  test("exact algebraic identity (< 1e-12 diff) to Price / SMA_365 outside 365-day post-halving windows, landmark checks, and strict prefix-invariance", () => {
    const { btc } = loadSeedDataset();
    const full = computePuellMultipleSeries(btc);
    assert.equal(full.points.length, btc.length);
    assert.equal(full.tail365IssuanceUsd.length, PUELL_SMA_WINDOW);

    // Warm-up gate on seed dataset: first 364 days null, day 365 (index 364) non-null
    for (let i = 0; i < PUELL_SMA_WINDOW - 1; i += 1) {
      assert.equal(full.points[i]!.puellMultiple, null);
      assert.equal(full.points[i]!.puell50Price, null);
    }
    assert.ok(full.points[PUELL_SMA_WINDOW - 1]!.puellMultiple! > 0);

    // Verify exact equality (< 1e-12 diff) to Price / SMA_365(Price) whenever subsidy is constant across [i-364..i]
    let outsideHalvingWindowCount = 0;
    let insideHalvingWindowCount = 0;
    for (let i = PUELL_SMA_WINDOW - 1; i < btc.length; i += 1) {
      const startSubsidy = computeBlockSubsidy(btc[i - PUELL_SMA_WINDOW + 1]!.blockHeight);
      const endSubsidy = computeBlockSubsidy(btc[i]!.blockHeight);
      const pt = full.points[i]!;
      assert.ok(pt.puellMultiple !== null && pt.puell50Price !== null);

      if (startSubsidy === endSubsidy) {
        outsideHalvingWindowCount += 1;
        let priceSum = 0;
        for (let j = i - PUELL_SMA_WINDOW + 1; j <= i; j += 1) {
          priceSum += btc[j]!.priceUsd;
        }
        const sma365Price = priceSum / PUELL_SMA_WINDOW;
        const expectedPuell = btc[i]!.priceUsd / sma365Price;
        const expectedPuell50 = PUELL_STRESS_THRESHOLD * sma365Price;
        assert.ok(
          Math.abs(pt.puellMultiple - expectedPuell) < 1e-12,
          `Algebraic identity violated on ${btc[i]!.date}: diff=${Math.abs(pt.puellMultiple - expectedPuell)}`,
        );
        assert.ok(
          Math.abs(pt.puell50Price - expectedPuell50) < 1e-9,
          `puell50Price identity violated on ${btc[i]!.date}: diff=${Math.abs(pt.puell50Price - expectedPuell50)}`,
        );
      } else {
        insideHalvingWindowCount += 1;
      }
    }
    assert.ok(outsideHalvingWindowCount > 3_500);
    assert.ok(insideHalvingWindowCount > 1_000);

    // Landmark sanity checks from issue #123
    const at = (d: string) => full.points[btc.findIndex((r) => r.date === d)]!;
    assert.ok(Math.abs(at("2015-01-14").puellMultiple! - 0.35) < 0.01);
    assert.ok(Math.abs(at("2018-12-15").puellMultiple! - 0.40) < 0.01);
    assert.ok(Math.abs(at("2020-05-11").puellMultiple! - 0.49) < 0.01);
    assert.ok(Math.abs(at("2022-06-18").puellMultiple! - 0.44) < 0.01);
    assert.ok(Math.abs(at("2022-11-21").puellMultiple! - 0.49) < 0.01);
    assert.ok(Math.abs(at("2026-12-05").puellMultiple! - 0.58) < 0.01);
    assert.ok(Math.abs(at("2026-12-12").puellMultiple! - 0.65) < 0.01);

    // Strict prefix-invariance (zero look-ahead) at sampled landmarks & halvings
    const checkDates = [
      "2011-07-16",
      "2011-07-17",
      "2012-11-28",
      "2015-01-14",
      "2016-07-09",
      "2018-12-15",
      "2020-05-11",
      "2022-06-18",
      "2022-11-21",
      "2024-04-20",
      "2025-10-06",
      "2026-12-12",
    ] as const;

    for (const date of checkDates) {
      const k = btc.findIndex((r) => r.date === date) + 1;
      assert.ok(k > 0, `Missing date ${date}`);
      const prefix = computePuellMultipleSeries(btc.slice(0, k));
      assert.deepStrictEqual(
        prefix.points[k - 1],
        full.points[k - 1],
        `Puell prefix invariance violated on ${date}`,
      );
    }
  });

  test("scoreLivePuellMultiple matches daily series bit-for-bit on replaceLast parity and handles edge cases safely", () => {
    const { btc } = loadSeedDataset();
    const full = computePuellMultipleSeries(btc);
    const latestBtc = btc[btc.length - 1]!;
    const latestPt = full.latest!;

    // Same-day replaceLast: true must match daily series bit-for-bit
    const sameDay = scoreLivePuellMultiple(
      latestBtc.priceUsd,
      latestBtc.blockHeight,
      full.tail365IssuanceUsd,
      { replaceLast: true },
    );
    assert.strictEqual(sameDay.dailyIssuanceUsd, latestPt.dailyIssuanceUsd);
    assert.strictEqual(sameDay.sma365IssuanceUsd, latestPt.sma365IssuanceUsd);
    assert.strictEqual(sameDay.puellMultiple, latestPt.puellMultiple);
    assert.strictEqual(sameDay.puell50Price, latestPt.puell50Price);

    // Next-day (replaceLast: false) with a synthetic appended row matches computePuellMultipleSeries bit-for-bit
    const nextRow = {
      date: "2026-12-13",
      priceUsd: 35_000,
      blockHeight: latestBtc.blockHeight + 144,
    };
    const extended = computePuellMultipleSeries([...btc, nextRow]);
    const nextDayLive = scoreLivePuellMultiple(
      nextRow.priceUsd,
      nextRow.blockHeight,
      full.tail365IssuanceUsd,
      { replaceLast: false },
    );
    assert.strictEqual(nextDayLive.puellMultiple, extended.latest!.puellMultiple);
    assert.strictEqual(nextDayLive.puell50Price, extended.latest!.puell50Price);

    // Edge cases: short tail, invalid spot, invalid blockHeight, NaN tail entry
    const shortTail = scoreLivePuellMultiple(50_000, 900_000, [10_000_000], {
      replaceLast: false,
    });
    assert.equal(shortTail.puellMultiple, null);
    assert.equal(shortTail.puell50Price, null);

    const zeroSpot = scoreLivePuellMultiple(0, 900_000, full.tail365IssuanceUsd, {
      replaceLast: true,
    });
    assert.equal(zeroSpot.puellMultiple, null);
    assert.equal(zeroSpot.puell50Price, null);

    const negHeight = scoreLivePuellMultiple(50_000, -1, full.tail365IssuanceUsd, {
      replaceLast: true,
    });
    assert.equal(negHeight.puellMultiple, null);
    assert.equal(negHeight.puell50Price, null);

    const badTail = [...full.tail365IssuanceUsd];
    badTail[10] = Number.NaN;
    const corruptedTail = scoreLivePuellMultiple(50_000, 900_000, badTail, {
      replaceLast: true,
    });
    assert.equal(corruptedTail.puellMultiple, null);
    assert.equal(corruptedTail.puell50Price, null);
  });

  test("tail365IssuanceUsd preserves positional null slots for exact parity on interior gaps and invalid latest rows", () => {
    const mkRows = (n: number) =>
      Array.from({ length: n }, (_, i) => {
        const d = new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10);
        return { date: d, priceUsd: 50_000, blockHeight: 850_000 };
      });

    // Case 1: Interior invalid row (day 300) must NOT be silently compacted out of tail365IssuanceUsd
    const rowsWithGap = mkRows(365);
    rowsWithGap[300]!.priceUsd = 0;
    const gapSeries = computePuellMultipleSeries(rowsWithGap);
    assert.equal(gapSeries.tail365IssuanceUsd.length, 365);
    assert.equal(gapSeries.tail365IssuanceUsd[300], null);
    assert.equal(gapSeries.latest!.puellMultiple, null);

    // On next day (day 365), day 300 is still inside [1..365] so both daily & live must return null
    const nextDayRow = { date: "2025-01-01", priceUsd: 50_000, blockHeight: 850_000 };
    const dailyNext = computePuellMultipleSeries([...rowsWithGap, nextDayRow]);
    const liveNext = scoreLivePuellMultiple(
      nextDayRow.priceUsd,
      nextDayRow.blockHeight,
      gapSeries.tail365IssuanceUsd,
      { replaceLast: false },
    );
    assert.equal(dailyNext.latest!.puellMultiple, null);
    assert.equal(liveNext.puellMultiple, null);
    assert.equal(liveNext.puell50Price, null);

    // Case 2: Invalid latest daily row (day 364) replaced by valid same-day live spot must recover exact 1.0x
    const rowsInvalidLatest = mkRows(365);
    rowsInvalidLatest[364]!.priceUsd = 0;
    const invalidLatestSeries = computePuellMultipleSeries(rowsInvalidLatest);
    assert.equal(invalidLatestSeries.tail365IssuanceUsd.length, 365);
    assert.equal(invalidLatestSeries.tail365IssuanceUsd[364], null);

    const fixedSameDayDaily = computePuellMultipleSeries(mkRows(365));
    const liveSameDayRecovered = scoreLivePuellMultiple(
      50_000,
      850_000,
      invalidLatestSeries.tail365IssuanceUsd,
      { replaceLast: true },
    );
    assert.strictEqual(
      liveSameDayRecovered.puellMultiple,
      fixedSameDayDaily.latest!.puellMultiple,
    );
    assert.strictEqual(
      liveSameDayRecovered.puell50Price,
      fixedSameDayDaily.latest!.puell50Price,
    );
  });

  test("computeMinerFloorSummary aligns puellSeries by date when given a sliced HistoryDailyRow subset", () => {
    const { btc, gold, macro, funding } = loadSeedDataset();
    const built = buildDailyArtifacts(btc, gold, macro, funding, "2026-12-13T00:00:00.000Z");
    const fullMiner = computeMinerCostSeries(btc);
    const fullPuell = computePuellMultipleSeries(btc);

    // Slice to 2015-01-01..2023-01-01 (excludes 2011 episode and later years, misaligned indices vs fullPuell)
    const sliceStart = built.history.rows.findIndex((r) => r.date === "2015-01-01");
    const sliceEnd = built.history.rows.findIndex((r) => r.date === "2023-01-01");
    assert.ok(sliceStart > 1000 && sliceEnd > sliceStart);
    const slicedRows = built.history.rows.slice(sliceStart, sliceEnd + 1);

    const summary = computeMinerFloorSummary(slicedRows, fullMiner, fullPuell);
    const expectedDays = fullPuell.points
      .slice(sliceStart, sliceEnd + 1)
      .filter((p) => p.puellMultiple !== null && p.puellMultiple < PUELL_STRESS_THRESHOLD)
      .length;
    assert.equal(summary.puellStats.below050x.totalDays, expectedDays);
    // Excludes the 19-day 2011 episode (123 - 19 = 104 days across 2015, 2018-19, 2020-05-11, 2022)
    assert.equal(summary.puellStats.below050x.totalDays, 104);
    assert.equal(summary.puellStats.below050x.totalEpisodes, 4);
    // Latest Puell in summary matches slicedRows' last date (2023-01-01), NOT 2026-12-12
    const expected2023 = fullPuell.points[sliceEnd]!;
    assert.ok(
      summary.latest.puellMultiple !== null &&
        Math.abs(summary.latest.puellMultiple - expected2023.puellMultiple!) < 1e-3,
    );
  });
});
