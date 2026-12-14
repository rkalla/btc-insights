import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  POWER_LAW_WARMUP_DAYS,
  computePowerLawSeries,
  evaluatePowerLaw,
  scoreLivePowerLaw,
} from "../../shared/models/power-law.ts";
import { loadSeedDataset } from "../../worker/run.ts";

describe("Full-History Power Law", () => {
  const { btc } = loadSeedDataset();
  const series = computePowerLawSeries(btc);

  test("expanding OLS produces realistic full-history slope and R^2", () => {
    assert.ok(series.fullHistoryFit.slope > 5.3 && series.fullHistoryFit.slope < 6.0);
    assert.ok(series.fullHistoryFit.rSquared > 0.94);
    assert.equal(series.fullHistoryFit.sampleCount, btc.length);
  });

  test("zero look-ahead: truncating dataset yields identical earlier walk-forward points", () => {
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

  test("late-2026 drawdown (~$45k) scores in deep undervaluation and live scorer matches", () => {
    const lastIdx = btc.length - 1;
    const lastPt = series.points[lastIdx];
    assert.ok(lastPt.fairValue > 100_000);
    assert.ok(lastPt.gapPct < -50);
    assert.ok(lastPt.score < 15);

    const live42k = scoreLivePowerLaw(
      42_500,
      "2026-12-05",
      series.fullHistoryFit,
      series.sortedResiduals,
    );
    assert.ok(live42k.score < 10);
    assert.ok(
      evaluatePowerLaw(series.fullHistoryFit, "2030-01-01") >
        evaluatePowerLaw(series.fullHistoryFit, "2026-12-05"),
    );
  });

  test("Day-30 post-warmup point does not artificially spike to 98.39 and guards priceUsd <= 0", () => {
    const day30 = series.points[POWER_LAW_WARMUP_DAYS];
    assert.equal(day30.score, 50);
    assert.equal(series.sortedResiduals.length, btc.length - POWER_LAW_WARMUP_DAYS);

    assert.throws(() =>
      computePowerLawSeries([
        { date: "2010-07-18", priceUsd: 0.08 },
        { date: "2010-07-19", priceUsd: 0 },
      ]),
    );
    assert.throws(() =>
      scoreLivePowerLaw(
        0,
        "2026-12-05",
        series.fullHistoryFit,
        series.sortedResiduals,
      ),
    );
  });

  test("live Power Law uses virtual mid-rank on next day and exact parity with replaceLast on same day", () => {
    const lastRow = btc[btc.length - 1];
    const lastPt = series.points[series.points.length - 1];

    const sameDay = scoreLivePowerLaw(
      lastRow.priceUsd,
      lastRow.date,
      series.fullHistoryFit,
      series.sortedResiduals,
      { replaceLast: true, replacedResidual: lastPt.logResidual },
    );
    assert.ok(Math.abs(sameDay.fairValue - lastPt.fairValue) < 1e-8);
    assert.ok(Math.abs(sameDay.score - lastPt.score) < 1e-10);

    // Same-day extreme low below all historical residuals with replacedResidual:
    // virtual multiset replacement gives 0.5 / n * 100 (NOT 0.0).
    const sameDayExtremeLow = scoreLivePowerLaw(
      1,
      lastRow.date,
      series.fullHistoryFit,
      series.sortedResiduals,
      { replaceLast: true, replacedResidual: lastPt.logResidual },
    );
    const expectedSameDayMinPct = (0.5 / series.sortedResiduals.length) * 100;
    assert.ok(Math.abs(sameDayExtremeLow.score - expectedSameDayMinPct) < 1e-12);

    // Extreme low below all historical residuals on next day: virtual mid-rank is 0.5 / (n + 1) * 100 > 0, not 0.
    const extremeLow = scoreLivePowerLaw(
      1,
      "2026-12-05",
      series.fullHistoryFit,
      series.sortedResiduals,
    );
    const expectedMinPct = (0.5 / (series.sortedResiduals.length + 1)) * 100;
    assert.ok(Math.abs(extremeLow.score - expectedMinPct) < 1e-12);
  });
});
