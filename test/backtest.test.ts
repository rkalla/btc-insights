import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  computeCompositeZoneAndBaseRateBacktests,
  computeSignalBacktests,
  computeZoneBacktests,
  runFullBacktestSuite,
  simulateDcaComparison,
} from "../shared/backtest.ts";
import { wilsonLowerBound } from "../shared/math.ts";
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
});
