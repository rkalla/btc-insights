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

  test("same-day replaceLast avoids SMA double-counting and next-day virtual mid-rank matches daily series 1:1", () => {
    const tail200d = btc.slice(-SMA_200D_WINDOW).map((r) => r.priceUsd);
    const tail200w = btc.slice(-SMA_200W_WINDOW).map((r) => r.priceUsd);
    const lastPrice = btc[btc.length - 1].priceUsd;
    const lastDaily = series.points[series.points.length - 1];

    // Same-day live tick at last daily close must reproduce daily SMAs and score bit-for-bit
    // without double-counting asOfDate or sliding-sum drift.
    const sameDay = scoreLiveTechnical(
      lastPrice,
      tail200d,
      tail200w,
      series.sortedMayerHistory,
      series.sortedSma200wHistory,
      {
        replaceLast: true,
        replacedMayer: lastDaily.mayerMultiple,
        replacedSma200wRatio: lastDaily.sma200wRatio,
      },
    );
    assert.equal(sameDay.sma200d, lastDaily.sma200d);
    assert.equal(sameDay.sma200w, lastDaily.sma200w);
    assert.equal(sameDay.score, lastDaily.score);

    // Same-day modified spot price ($50k) must match recomputing computeTechnicalSeries with asOfDate replaced.
    const modSpot = 50_000;
    const modDaily = computeTechnicalSeries(
      btc.map((r, i) => (i === btc.length - 1 ? { ...r, priceUsd: modSpot } : r)),
    ).points.at(-1)!;
    const sameDayMod = scoreLiveTechnical(
      modSpot,
      tail200d,
      tail200w,
      series.sortedMayerHistory,
      series.sortedSma200wHistory,
      {
        replaceLast: true,
        replacedMayer: lastDaily.mayerMultiple,
        replacedSma200wRatio: lastDaily.sma200wRatio,
      },
    );
    assert.equal(sameDayMod.sma200d, modDaily.sma200d);
    assert.equal(sameDayMod.sma200w, modDaily.sma200w);
    assert.equal(sameDayMod.score, modDaily.score);

    // Without replaceLast, appending lastPrice again shifts SMA200d away from daily close.
    const unguarded = scoreLiveTechnical(
      lastPrice,
      tail200d,
      tail200w,
      series.sortedMayerHistory,
      series.sortedSma200wHistory,
      { replaceLast: false },
    );
    assert.ok(Math.abs((unguarded.sma200d ?? 0) - (lastDaily.sma200d ?? 0)) > 1);

    // Next-day live tick must match appending a new day to computeTechnicalSeries.
    const nextSpot = 51_234.56;
    const extended = computeTechnicalSeries([...btc, { priceUsd: nextSpot }]);
    const extendedLast = extended.points[extended.points.length - 1];
    const liveNextDay = scoreLiveTechnical(
      nextSpot,
      tail200d,
      tail200w,
      series.sortedMayerHistory,
      series.sortedSma200wHistory,
      { replaceLast: false },
    );
    assert.ok(Math.abs((liveNextDay.sma200d ?? 0) - (extendedLast.sma200d ?? 0)) < 1e-8);
    assert.ok(Math.abs((liveNextDay.sma200w ?? 0) - (extendedLast.sma200w ?? 0)) < 1e-8);
    assert.ok(Math.abs((liveNextDay.score ?? 0) - (extendedLast.score ?? 0)) < 1e-10);
  });
});
