import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  POWER_LAW_WARMUP_DAYS,
  computePowerLawSeries,
  evaluateBlendedPowerLaw,
  evaluatePowerLaw,
  scoreLivePowerLaw,
} from "../../shared/models/power-law.ts";
import { loadSeedDataset } from "../../worker/run.ts";

describe("Start-Year-Blended Power Law (v3 EWMA)", () => {
  const { btc } = loadSeedDataset();
  const series = computePowerLawSeries(btc);

  test("expanding OLS produces realistic 2010+ and 2013+ fits", () => {
    assert.ok(series.fullHistoryFit.slope > 5.3 && series.fullHistoryFit.slope < 6.0);
    assert.ok(series.fullHistoryFit.rSquared > 0.94);
    assert.equal(series.fullHistoryFit.sampleCount, btc.length);
    assert.ok(series.post2013Fit !== null);
    assert.ok(series.post2013Fit.slope > 4.5 && series.post2013Fit.slope < 5.6);
  });

  test("zero look-ahead: truncating dataset yields bit-identical walk-forward points", () => {
    const cutoff = 2500;
    const prefixSeries = computePowerLawSeries(btc.slice(0, cutoff));
    assert.equal(prefixSeries.points.length, cutoff);
    for (const idx of [POWER_LAW_WARMUP_DAYS + 1, 500, 1500, cutoff - 1]) {
      assert.ok(
        Math.abs(prefixSeries.points[idx].fairValue - series.points[idx].fairValue) < 1e-6,
      );
      assert.ok(
        Math.abs(prefixSeries.points[idx].score - series.points[idx].score) < 1e-9,
      );
    }
  });

  test("computes 2010-2017 start-year sensitivity envelope", () => {
    assert.equal(series.startYearSensitivity.length, 8);
    assert.equal(series.startYearSensitivity[0].startYear, 2010);
    assert.equal(series.startYearSensitivity[7].startYear, 2017);
    for (const fit of series.startYearSensitivity) {
      assert.ok(Number.isFinite(fit.currentFairValue) && fit.currentFairValue > 50_000);
      assert.ok(fit.slope > 2.5 && fit.slope < 6.2);
    }
  });

  test("late-2026 drawdown scores deep value and live scorer matches", () => {
    const lastPt = series.points[btc.length - 1];
    assert.ok(lastPt.fairValue > 90_000);
    assert.ok(lastPt.gapPct < -45);
    assert.ok(lastPt.score < 15);

    const live42k = scoreLivePowerLaw(
      42_500,
      "2026-12-13",
      series.fullHistoryFit,
      series.post2013Fit,
      series.residualHistory,
    );
    assert.ok(live42k.score < 10);
    assert.ok(
      evaluatePowerLaw(series.fullHistoryFit, "2030-01-01") >
        evaluatePowerLaw(series.fullHistoryFit, "2026-12-12"),
    );
    assert.ok(
      evaluateBlendedPowerLaw(series.fullHistoryFit, series.post2013Fit, "2030-01-01") >
        evaluateBlendedPowerLaw(series.fullHistoryFit, series.post2013Fit, "2026-12-12"),
    );
  });

  test("Day-30 post-warmup point starts at 50 and guards priceUsd <= 0", () => {
    const day30 = series.points[POWER_LAW_WARMUP_DAYS];
    assert.equal(day30.score, 50);
    assert.equal(series.residualHistory.values.length, btc.length - POWER_LAW_WARMUP_DAYS);

    assert.throws(() =>
      computePowerLawSeries([
        { date: "2010-07-18", priceUsd: 0.08 },
        { date: "2010-07-19", priceUsd: 0 },
      ]),
    );
    assert.throws(() =>
      scoreLivePowerLaw(
        0,
        "2026-12-12",
        series.fullHistoryFit,
        series.post2013Fit,
        series.residualHistory,
      ),
    );
  });

  test("live Power Law matches daily series bit-for-bit on same-day replaceLast", () => {
    const lastRow = btc[btc.length - 1];
    const lastPt = series.points[series.points.length - 1];

    const sameDay = scoreLivePowerLaw(
      lastRow.priceUsd,
      lastRow.date,
      series.fullHistoryFit,
      series.post2013Fit,
      series.residualHistory,
      { replaceLast: true, deltaDays: 0 },
    );
    assert.ok(Math.abs(sameDay.fairValue - lastPt.fairValue) < 1e-8);
    assert.ok(Math.abs(sameDay.score - lastPt.score) < 1e-10);
  });
});
