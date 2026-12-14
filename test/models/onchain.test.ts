import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  classifyMvrvZone,
  computeMvrvBands,
  computeMvrvSeries,
  scoreLiveMvrv,
} from "../../shared/models/onchain.ts";
import { loadSeedDataset } from "../../worker/run.ts";

describe("Realized Price & MVRV Ratio (v3 Causal EWMA)", () => {
  const { btc } = loadSeedDataset();
  const series = computeMvrvSeries(btc);

  test("scores cycle peaks high (including Oct 2025) and capitulation lows low without static-knot compression", () => {
    const idx2017 = btc.findIndex((r) => r.date === "2017-12-16");
    const idx2021 = btc.findIndex((r) => r.date === "2021-04-13");
    const idx2022 = btc.findIndex((r) => r.date === "2022-11-09");
    const idx2025 = btc.findIndex((r) => r.date === "2025-10-06");
    const idx2026 = btc.length - 1;

    assert.ok((series.points[idx2017].score ?? 0) > 90);
    assert.ok((series.points[idx2021].score ?? 0) > 90);
    assert.ok((series.points[idx2025].score ?? 0) > 75);
    assert.ok((series.points[idx2022].score ?? 100) < 10);
    assert.ok((series.points[idx2026].score ?? 100) < 15);
  });

  test("handles null/invalid MVRV gracefully, preserves bands/zones, and matches live scorer bit-for-bit", () => {
    assert.equal(scoreLiveMvrv(null, series.mvrvHistory), null);
    assert.equal(scoreLiveMvrv(-1, series.mvrvHistory), null);
    assert.equal(scoreLiveMvrv(Number.NaN, series.mvrvHistory), null);

    const lastRow = btc[btc.length - 1];
    const lastPt = series.points[series.points.length - 1];
    const liveSameDay = scoreLiveMvrv(lastRow.mvrv, series.mvrvHistory, {
      replaceLast: true,
      deltaDays: 0,
    });
    assert.ok(Math.abs((liveSameDay ?? 0) - (lastPt.score ?? 0)) < 1e-10);

    const bands = computeMvrvBands(50_000);
    assert.equal(bands.deepCapitulation, 37_500);
    assert.equal(bands.costBasis, 50_000);
    assert.equal(bands.elevated, 125_000);
    assert.equal(bands.euphoric, 175_000);

    assert.equal(classifyMvrvZone(0.7), "Deep Capitulation (<0.75x)");
    assert.equal(classifyMvrvZone(0.87), "Below Cost Basis (0.75x-1.0x)");
    assert.equal(classifyMvrvZone(3.8), "Euphoric (3.5x+)");
  });
});
