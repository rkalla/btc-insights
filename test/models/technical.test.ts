import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  SMA_200D_WINDOW,
  SMA_200W_WINDOW,
  computeTechnicalSeries,
  scoreLiveTechnical,
} from "../../shared/models/technical.ts";
import { loadSeedDataset } from "../../worker/run.ts";

describe("200-Week SMA & Mayer Multiple", () => {
  const { btc } = loadSeedDataset();
  const series = computeTechnicalSeries(btc);

  test("enforces exact 200D and 200W (1400D) warmup windows", () => {
    assert.equal(series.points[SMA_200D_WINDOW - 2].sma200d, null);
    assert.ok(series.points[SMA_200D_WINDOW - 1].sma200d !== null);
    assert.equal(series.points[SMA_200W_WINDOW - 2].sma200w, null);
    assert.ok(series.points[SMA_200W_WINDOW - 1].sma200w !== null);
  });

  test("zero look-ahead: prefix slice yields identical SMA and walk-forward percentiles", () => {
    const cutoff = 3500;
    const prefix = computeTechnicalSeries(btc.slice(0, cutoff));
    for (const idx of [250, 1500, cutoff - 1]) {
      assert.equal(prefix.points[idx].sma200d, series.points[idx].sma200d);
      assert.equal(prefix.points[idx].sma200w, series.points[idx].sma200w);
      assert.equal(prefix.points[idx].score, series.points[idx].score);
    }
  });

  test("late-2026 (~$42k-$45k) sits well below 200D & 200W SMAs and scores < 10", () => {
    const latest = series.points[series.points.length - 1];
    assert.ok((latest.mayerMultiple ?? 1) < 0.7);
    assert.ok((latest.sma200wRatio ?? 1) < 0.7);
    assert.ok((latest.score ?? 100) < 10);

    const live42k = scoreLiveTechnical(
      42_500,
      btc.slice(-200).map((r) => r.priceUsd),
      btc.slice(-1400).map((r) => r.priceUsd),
      series.sortedMayerHistory,
      series.sortedSma200wHistory,
    );
    assert.ok((live42k.score ?? 100) < 10);
  });
});
