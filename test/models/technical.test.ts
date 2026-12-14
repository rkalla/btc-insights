import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  SMA_200D_WINDOW,
  SMA_200W_EWMA_WARMUP_DAYS,
  SMA_200W_WINDOW,
  computeTechnicalSeries,
  scoreLiveTechnical,
} from "../../shared/models/technical.ts";
import { loadSeedDataset } from "../../worker/run.ts";

describe("Pure 200-Week SMA Macro Floor (v3 EWMA; 200D Mayer Retained as Metadata)", () => {
  const { btc } = loadSeedDataset();
  const series = computeTechnicalSeries(btc);

  test("enforces exact 200D metadata and 200W (1400D) + EWMA warmup windows", () => {
    assert.equal(series.points[SMA_200D_WINDOW - 2].sma200d, null);
    assert.ok(series.points[SMA_200D_WINDOW - 1].sma200d !== null);
    assert.equal(series.points[SMA_200W_WINDOW - 2].sma200w, null);
    assert.ok(series.points[SMA_200W_WINDOW - 1].sma200w !== null);
    // Pure 200W voting: score remains null until 200W SMA + EWMA warmup completes
    assert.equal(series.points[SMA_200W_WINDOW - 1].score, null);
    assert.ok(
      series.points[SMA_200W_WINDOW - 1 + SMA_200W_EWMA_WARMUP_DAYS - 1].score !== null,
    );
  });

  test("zero look-ahead: prefix slice yields identical SMA and EWMA percentiles", () => {
    const cutoff = 3500;
    const prefix = computeTechnicalSeries(btc.slice(0, cutoff));
    for (const idx of [250, 1500, cutoff - 1]) {
      assert.equal(prefix.points[idx].sma200d, series.points[idx].sma200d);
      assert.equal(prefix.points[idx].sma200w, series.points[idx].sma200w);
      assert.equal(prefix.points[idx].score, series.points[idx].score);
    }
  });

  test("late-2026 sits well below 200W SMA and scores < 10", () => {
    const latest = series.points[series.points.length - 1];
    assert.ok((latest.mayerMultiple ?? 1) < 0.75);
    assert.ok((latest.sma200wRatio ?? 1) < 0.75);
    assert.ok((latest.score ?? 100) < 10);

    const live42k = scoreLiveTechnical(
      42_500,
      btc.slice(-200).map((r) => r.priceUsd),
      btc.slice(-1400).map((r) => r.priceUsd),
      series.sma200wHistory,
    );
    assert.ok((live42k.score ?? 100) < 10);
  });

  test("same-day replaceLast avoids SMA double-counting and matches daily series 1:1", () => {
    const tail200d = btc.slice(-SMA_200D_WINDOW).map((r) => r.priceUsd);
    const tail200w = btc.slice(-SMA_200W_WINDOW).map((r) => r.priceUsd);
    const lastPrice = btc[btc.length - 1].priceUsd;
    const lastDaily = series.points[series.points.length - 1];

    const sameDay = scoreLiveTechnical(
      lastPrice,
      tail200d,
      tail200w,
      series.sma200wHistory,
      { replaceLast: true, deltaDays: 0 },
    );
    assert.equal(sameDay.sma200d, lastDaily.sma200d);
    assert.equal(sameDay.sma200w, lastDaily.sma200w);
    assert.ok(Math.abs((sameDay.score ?? 0) - (lastDaily.score ?? 0)) < 1e-10);

    const modSpot = 50_000;
    const modDaily = computeTechnicalSeries(
      btc.map((r, i) => (i === btc.length - 1 ? { ...r, priceUsd: modSpot } : r)),
    ).points.at(-1)!;
    const sameDayMod = scoreLiveTechnical(
      modSpot,
      tail200d,
      tail200w,
      series.sma200wHistory,
      { replaceLast: true, deltaDays: 0 },
    );
    assert.equal(sameDayMod.sma200d, modDaily.sma200d);
    assert.equal(sameDayMod.sma200w, modDaily.sma200w);
    assert.ok(Math.abs((sameDayMod.score ?? 0) - (modDaily.score ?? 0)) < 1e-10);

    // Next-day live tick matches appending a new day to computeTechnicalSeries
    const nextSpot = 51_234.56;
    const extended = computeTechnicalSeries([...btc, { priceUsd: nextSpot }]);
    const extendedLast = extended.points[extended.points.length - 1];
    const liveNextDay = scoreLiveTechnical(
      nextSpot,
      tail200d,
      tail200w,
      series.sma200wHistory,
      { replaceLast: false, deltaDays: 1 },
    );
    assert.ok(Math.abs((liveNextDay.sma200d ?? 0) - (extendedLast.sma200d ?? 0)) < 1e-8);
    assert.ok(Math.abs((liveNextDay.sma200w ?? 0) - (extendedLast.sma200w ?? 0)) < 1e-8);
    assert.ok(Math.abs((liveNextDay.score ?? 0) - (extendedLast.score ?? 0)) < 1e-10);
  });
});
