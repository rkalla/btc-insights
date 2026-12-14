import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  ExpandingOls,
  SortedSeries,
  addDays,
  clamp,
  computeEwmaPercentileSeries,
  computeIndependenceStats,
  computeMeucciMinTorsionEnb,
  daysSinceGenesis,
  decimalYear,
  diffDays,
  ewmaPercentileFromHistory,
  fitOls,
  jacobiEigenSymmetric,
  median,
  percentileFromSorted,
  quantile,
  roundTo,
  wilsonLowerBound,
} from "../shared/math.ts";

describe("shared/math.ts numerical primitives", () => {
  test("clamp guards NaN, handles infinities, and bounds finite values", () => {
    assert.equal(clamp(Number.NaN, 0, 100), 0);
    assert.equal(clamp(Number.NaN, 15, 85), 15);
    assert.equal(clamp(Number.NEGATIVE_INFINITY, 0, 100), 0);
    assert.equal(clamp(Number.POSITIVE_INFINITY, 0, 100), 100);
    assert.equal(clamp(-5, 0, 100), 0);
    assert.equal(clamp(105, 0, 100), 100);
    assert.equal(clamp(42.5, 0, 100), 42.5);
  });

  test("percentileFromSorted and SortedSeries compute mid-rank percentiles accurately", () => {
    assert.equal(percentileFromSorted([], 10), 50);
    assert.equal(percentileFromSorted([1, 2, 3], Number.NaN), 50);
    assert.equal(percentileFromSorted([10, 20, 30, 40], 5), 0);
    assert.equal(percentileFromSorted([10, 20, 30, 40], 50), 100);
    // Mid-rank for ties: [1, 2, 2, 3], value=2 -> (1 + 0.5*2) / 4 * 100 = 50
    assert.equal(percentileFromSorted([1, 2, 2, 3], 2), 50);

    const series = new SortedSeries();
    for (const v of [30, 10, 20, 20, Number.NaN, Number.POSITIVE_INFINITY]) {
      series.insert(v);
    }
    assert.deepEqual([...series.values()], [10, 20, 20, 30]);
    assert.equal(series.percentileRank(20), 50);
    assert.equal(series.percentileRank(10), 12.5);
    assert.equal(series.percentileRank(30), 87.5);

    // Virtual live mid-rank (`includeValue: true`) matches inserting into SortedSeries
    const base = [10, 20, 20, 30];
    for (const candidate of [5, 10, 15, 20, 25, 30, 40]) {
      const cloned = new SortedSeries();
      for (const v of base) cloned.insert(v);
      cloned.insert(candidate);
      assert.equal(
        percentileFromSorted(base, candidate, { includeValue: true }),
        cloned.percentileRank(candidate),
        `Virtual mid-rank mismatch for candidate ${candidate}`,
      );
    }

    // Same-day virtual replacement (`replaceValue`) matches removing 1 copy of replaceValue & inserting candidate
    for (const replaceValue of [10, 20, 30]) {
      for (const candidate of [5, 10, 15, 20, 25, 30, 40]) {
        const replaced = [...base];
        replaced.splice(replaced.indexOf(replaceValue), 1);
        const s = new SortedSeries();
        for (const v of replaced) s.insert(v);
        s.insert(candidate);
        assert.equal(
          percentileFromSorted(base, candidate, { replaceValue }),
          s.percentileRank(candidate),
          `replaceValue=${replaceValue} candidate=${candidate} mismatch`,
        );
      }
    }
    // Defensive fallback when replaceValue is not present in sorted
    assert.equal(
      percentileFromSorted(base, 20, { replaceValue: 999 }),
      percentileFromSorted(base, 20),
    );
  });

  test("fitOls and ExpandingOls agree on linear regression and reject < 2 points", () => {
    assert.throws(() => fitOls([1], [2]));
    const xs = [1, 2, 3, 4, 5];
    const ys = xs.map((x) => 3 + 2.5 * x);

    const batch = fitOls(xs, ys);
    const streaming = new ExpandingOls();
    assert.throws(() => streaming.fit());
    for (let i = 0; i < xs.length; i += 1) {
      streaming.add(xs[i], ys[i]);
    }
    const streamFit = streaming.fit();

    assert.ok(Math.abs(batch.intercept - 3) < 1e-12);
    assert.ok(Math.abs(batch.slope - 2.5) < 1e-12);
    assert.ok(Math.abs(batch.rSquared - 1) < 1e-12);
    assert.ok(Math.abs(streamFit.intercept - batch.intercept) < 1e-12);
    assert.ok(Math.abs(streamFit.slope - batch.slope) < 1e-12);
    assert.ok(Math.abs(streamFit.rSquared - batch.rSquared) < 1e-12);
  });

  test("date helpers, quantiles, median, rounding, and Wilson bounds behave predictably", () => {
    assert.equal(diffDays("2026-12-05", "2026-12-04"), 1);
    assert.equal(diffDays("2026-12-04", "2026-12-05"), -1);
    assert.equal(addDays("2026-12-04", 1), "2026-12-05");
    assert.equal(addDays("2026-12-04", -4), "2026-11-30");
    assert.equal(daysSinceGenesis("2009-01-03"), 1);
    assert.equal(daysSinceGenesis("2009-01-04"), 1);
    assert.equal(daysSinceGenesis("2009-01-13"), 10);
    assert.equal(decimalYear("2026-01-01"), 2026);
    assert.ok(Math.abs(decimalYear("2026-07-02") - 2026.5) < 0.01);

    assert.equal(roundTo(12.345, 2), 12.35);
    assert.equal(quantile([], 0.5), 0);
    assert.equal(quantile([42], 0.25), 42);
    assert.equal(quantile([10, 20, 30, 40], 0.5), 25);
    assert.equal(median([40, 10, 30, 20]), 25);
    assert.equal(median([]), 0);

    assert.equal(wilsonLowerBound(0, 0), 0);
    assert.ok(wilsonLowerBound(10, 10) > 0.75 && wilsonLowerBound(10, 10) < 1);
  });

  test("computeEwmaPercentileSeries and ewmaPercentileFromHistory are strictly causal and match on same-day and next-day parity", () => {
    const raw = [10, 20, 30, 40, 50, 45, 35, 25, 15, 55];
    const halfLife = 5;
    const { scores: pcts, history } = computeEwmaPercentileSeries(raw, halfLife);
    assert.equal(pcts.length, raw.length);
    for (const p of pcts) {
      assert.ok(p !== null && p >= 0 && p <= 100);
    }

    // Prefix invariance: truncating after index 5 must not alter indices 0..5.
    const { scores: prefix } = computeEwmaPercentileSeries(raw.slice(0, 6), halfLife);
    for (let i = 0; i < 6; i += 1) {
      assert.equal(prefix[i], pcts[i]);
    }

    // Same-day replacement with unchanged last value reproduces the last EWMA percentile bit-for-bit.
    const sameDay = ewmaPercentileFromHistory(history, raw[raw.length - 1], {
      replaceLast: true,
    });
    assert.ok(sameDay !== null && Math.abs(sameDay - pcts[pcts.length - 1]!) < 1e-12);

    // Next-day virtual evaluation matches appending directly to the series.
    const nextVal = 38;
    const { scores: appended } = computeEwmaPercentileSeries([...raw, nextVal], halfLife);
    const virtualNext = ewmaPercentileFromHistory(history, nextVal, {
      replaceLast: false,
      deltaDays: 1,
    });
    assert.ok(virtualNext !== null && Math.abs(virtualNext - appended[appended.length - 1]!) < 1e-12);
  });

  test("jacobiEigenSymmetric, computeMeucciMinTorsionEnb, and computeIndependenceStats recover exact theoretical limits", () => {
    // 1. Identity covariance (3 uncorrelated factors with equal weights) -> ENB = 3.0, PCA N_eff = 3.0.
    const I3 = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ];
    const eigI = jacobiEigenSymmetric(I3);
    for (const v of eigI.values) {
      assert.ok(Math.abs(v - 1) < 1e-10);
    }
    const meucciEq = computeMeucciMinTorsionEnb(I3, [1 / 3, 1 / 3, 1 / 3]);
    assert.ok(Math.abs(meucciEq.enb - 3) < 1e-6, `Expected ENB=3, got ${meucciEq.enb}`);
    assert.equal(meucciEq.riskContributions.length, 3);
    for (const share of meucciEq.riskContributions) {
      assert.ok(Math.abs(share - 1 / 3) < 1e-6);
    }

    // 2. Correlated 2-factor matrix with known eigenvalues (1+rho, 1-rho)
    const rho = 0.6;
    const corr2 = [
      [1, rho],
      [rho, 1],
    ];
    const eig2 = jacobiEigenSymmetric(corr2);
    const sortedEig2 = [...eig2.values].sort((a, b) => b - a);
    assert.ok(Math.abs(sortedEig2[0] - 1.6) < 1e-10);
    assert.ok(Math.abs(sortedEig2[1] - 0.4) < 1e-10);

    // 3. computeIndependenceStats on 3 orthogonal series gives PC1 ≈ 33.3% and PCA N_eff ≈ 3.0.
    const n = 200;
    const obs = Array.from({ length: n }, (_, i) => [
      Math.sin((2 * Math.PI * i) / 50),
      Math.cos((2 * Math.PI * i) / 50),
      Math.sin((2 * Math.PI * i) / 25),
    ]);
    const stats = computeIndependenceStats(
      obs,
      ["a", "b", "c"],
      [1 / 3, 1 / 3, 1 / 3],
      "2020-01-01",
      "2020-07-18",
    );
    assert.ok(stats.pcaNeff > 2.9 && stats.pcaNeff <= 3.01);
    assert.ok(stats.pc1VariancePct < 36);
    assert.ok(stats.meucciMinTorsionEnb > 2.9 && stats.meucciMinTorsionEnb <= 3.01);
  });
});
