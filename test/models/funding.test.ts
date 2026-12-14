import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  FUNDING_EWMA_WARMUP_DAYS,
  FUNDING_HOURLY_RATE_CLAMP,
  HOURS_PER_YEAR,
  computeFundingSeries,
  normalize8hFundingRateToAnnualizedPct,
  normalizeHourlyFundingRatesToAnnualizedPct,
  scoreLiveFunding,
} from "../../shared/models/funding.ts";
import { loadSeedDataset } from "../../worker/run.ts";

describe("Perp Funding Rate Pillar (Safeguard #5)", () => {
  const { btc, funding } = loadSeedDataset();
  const series = computeFundingSeries(funding);

  test("normalizes Deribit interest_1h, Deribit funding_8h, and Kraken PF_XBTUSD relativeFundingRate to identical %/yr units with symmetric clamping", () => {
    const hourly = 0.00001; // 0.001%/hr = 8.76%/yr
    const expectedAnn = hourly * HOURS_PER_YEAR * 100;
    assert.ok(
      Math.abs((normalizeHourlyFundingRatesToAnnualizedPct([hourly]) ?? 0) - expectedAnn) <
        1e-12,
    );
    assert.ok(
      Math.abs((normalize8hFundingRateToAnnualizedPct(hourly * 8) ?? 0) - expectedAnn) <
        1e-12,
    );

    // Extreme outlier rates above clamp bound are symmetrically capped identically across venues
    const maxAnn = FUNDING_HOURLY_RATE_CLAMP * HOURS_PER_YEAR * 100;
    assert.ok(
      Math.abs((normalizeHourlyFundingRatesToAnnualizedPct([0.05]) ?? 0) - maxAnn) < 1e-12,
    );
    assert.ok(
      Math.abs((normalizeHourlyFundingRatesToAnnualizedPct([-0.05]) ?? 0) + maxAnn) < 1e-12,
    );
    assert.ok(
      Math.abs((normalize8hFundingRateToAnnualizedPct(0.5) ?? 0) - maxAnn) < 1e-12,
    );
  });

  test("enforces >= 180d empirical-CDF warm-up gate before activating funding score", () => {
    const firstValid30d = series.points.findIndex(
      (p) => p.rolling30dAnnualizedPct !== null,
    );
    const firstScored = series.points.findIndex((p) => p.score !== null);
    assert.ok(firstValid30d > 3000, "Funding seed starts in 2019");
    assert.equal(
      firstScored - firstValid30d,
      FUNDING_EWMA_WARMUP_DAYS - 1,
      "Score activates only on the 180th valid 30d observation",
    );
    for (let i = 0; i < firstScored; i += 1) {
      assert.equal(series.points[i].score, null);
    }
    assert.ok(btc[firstScored].date >= "2019-11-01");
  });

  test("contrarian polarity: crowded bull peaks score high while capitulation lows score low", () => {
    const idx2021Apr = btc.findIndex((r) => r.date === "2021-04-13");
    const idx2022Nov = btc.findIndex((r) => r.date === "2022-11-09");
    const idx2026Dec = btc.length - 1;
    assert.ok((series.points[idx2021Apr].score ?? 0) > 85);
    assert.ok((series.points[idx2022Nov].score ?? 100) < 15);
    assert.ok((series.points[idx2026Dec].score ?? 100) < 15);
  });

  test("strict prefix-invariance and bit-exact same-day live parity", () => {
    for (const date of ["2019-11-18", "2019-11-19", "2021-11-08", "2025-10-06", "2026-12-12"]) {
      const t = btc.findIndex((r) => r.date === date);
      const prefix = computeFundingSeries(funding.slice(0, t + 1));
      assert.deepStrictEqual(prefix.points[t], series.points[t]);
    }

    const lastRow = funding[funding.length - 1];
    const lastPt = series.points[series.points.length - 1];
    const liveSameDay = scoreLiveFunding(
      lastRow.annualizedPct,
      series.tailDailyRates,
      series.fundingHistory,
      { replaceLast: true, deltaDays: 0 },
    );
    assert.ok(
      Math.abs(
        (liveSameDay.rolling30dAnnualizedPct ?? 0) -
          (lastPt.rolling30dAnnualizedPct ?? 0),
      ) < 1e-12,
    );
    assert.ok(Math.abs((liveSameDay.score ?? 0) - (lastPt.score ?? 0)) < 1e-12);
  });
});
