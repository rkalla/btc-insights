import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  DEFAULT_ELEC_RATE_USD,
  DEFAULT_PUE,
  ELEC_TO_TOTAL_COST_RATIO,
  FLEET_EFFICIENCY_MILESTONES,
  computeBlockSubsidy,
  computeMinerCostPoint,
  computeMinerCostSeries,
  computeNominalDailyIssuance,
  evaluateFleetEfficiencyJPerTh,
} from "../shared/models/miner-cost.ts";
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
