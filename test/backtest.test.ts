import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  computeSignalBacktests,
  computeZoneBacktests,
  runFullBacktestSuite,
  simulateDcaComparison,
} from "../shared/backtest.ts";
import { wilsonLowerBound } from "../shared/math.ts";
import { buildDailyArtifacts } from "../worker/daily.ts";
import { loadSeedDataset } from "../worker/run.ts";

describe("Walk-Forward Backtest Engine & Wilson 90% Bounds", () => {
  const { btc, gold } = loadSeedDataset();
  const built = buildDailyArtifacts(btc, gold, "2026-12-05T12:00:00.000Z");
  const rows = built.history.rows;

  test("wilsonLowerBound handles zero, small-n, and large-n accurately", () => {
    assert.equal(wilsonLowerBound(0, 0), 0);
    // 5/5 at 90% two-sided Wilson lower bound (z ≈ 1.64485) should be ~0.649
    const w5 = wilsonLowerBound(5, 5);
    assert.ok(w5 > 0.6 && w5 < 0.7);
    assert.ok(wilsonLowerBound(50, 50) > w5);
    assert.ok(wilsonLowerBound(0, 10) >= 0);
  });

  test("zone and signal backtests enforce non-overlapping independent episode counts", () => {
    const zones = computeZoneBacktests(rows);
    assert.equal(zones.length, 7);

    const shareSum = zones.reduce((acc, z) => acc + z.sharePct, 0);
    assert.ok(Math.abs(shareSum - 100) < 0.01);

    for (const z of zones) {
      assert.equal(z.horizons.length, 3);
      for (const h of z.horizons) {
        const maxPossible = Math.floor(rows.length / (h.horizonYears * 365)) + 1;
        assert.ok(h.episodeCount <= maxPossible);
        assert.ok(h.wilson90Lower <= h.winRate + 1e-12);
        assert.ok(h.p25ReturnPct <= h.medianReturnPct + 1e-12);
        assert.ok(h.medianReturnPct <= h.p75ReturnPct + 1e-12);
      }
    }

    const signals = computeSignalBacktests(rows, 30);
    assert.equal(signals.length, 6);
  });

  test("Signal-Weighted Dynamic DCA outperforms equal-capital Steady Weekly DCA", () => {
    const dca = simulateDcaComparison(rows, { startDate: "2015-01-01", weeklyUsd: 100 });
    assert.ok(dca.weeks > 600);
    assert.equal(dca.totalInvestedUsd, dca.weeks * 100);
    assert.ok(
      dca.dynamicDcaBtc > dca.steadyDcaBtc,
      `Expected dynamic BTC (${dca.dynamicDcaBtc}) > steady BTC (${dca.steadyDcaBtc})`,
    );
    assert.ok(dca.btcAlphaPct > 0);
    assert.ok(dca.dynamicAvgCostUsd < dca.steadyAvgCostUsd);

    const full = runFullBacktestSuite(rows);
    assert.equal(full.zones.length, 7);
    assert.equal(full.signals.length, 6);
    assert.ok(full.dcaComparison.btcAlphaPct > 0);
  });
});
