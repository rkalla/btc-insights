import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  computeLogLogPeaksSeries,
  evaluateLogLogPeak,
} from "../../shared/models/log-log-peaks.ts";
import { loadSeedDataset } from "../../worker/run.ts";

describe("Post-2017 Diminishing-Return Log-Log Model", () => {
  const { btc } = loadSeedDataset();
  const series = computeLogLogPeaksSeries(btc);

  test("fits institutional-era cycle peaks with ~2.96-2.98 exponent", () => {
    assert.equal(series.anchors.length, 3);
    assert.ok(
      series.peakOls.slope > 2.9 && series.peakOls.slope < 3.05,
      `Expected slope ~2.96-2.98, got ${series.peakOls.slope}`,
    );
    assert.ok(series.peakOls.rSquared > 0.98);
    assert.ok(series.troughMultiplier > 0.18 && series.troughMultiplier < 0.25);
  });

  test("forward peak projections align with Cycle 4/5/6 specifications", () => {
    assert.equal(series.cycleTargets.length, 3);
    const [c4, c5, c6] = series.cycleTargets;

    assert.equal(c4.year, 2029);
    assert.ok(c4.midEstimate > 225_000 && c4.midEstimate < 265_000);

    assert.equal(c5.year, 2033);
    assert.ok(c5.midEstimate > 390_000 && c5.midEstimate < 440_000);

    assert.equal(c6.year, 2037);
    assert.ok(c6.midEstimate > 610_000 && c6.midEstimate < 680_000);

    assert.ok(
      evaluateLogLogPeak(series.peakOls, "2033-10-15") >
        evaluateLogLogPeak(series.peakOls, "2029-10-15"),
    );
  });

  test("walk-forward scores stay null prior to 2 institutional peaks (Nov 2021)", () => {
    const idx2019 = btc.findIndex((r) => r.date === "2019-06-01");
    assert.equal(series.points[idx2019].peak, null);
    assert.equal(series.points[idx2019].score, null);

    const idx2022 = btc.findIndex((r) => r.date === "2022-11-09");
    assert.ok(series.points[idx2022].peak !== null);
    assert.ok((series.points[idx2022].score ?? 100) < 20);
  });
});
