import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  BTC_GOLD_Z_WINDOW,
  computeBtcGoldSeries,
  evaluateGoldMoveGuard,
  scoreLiveBtcGold,
  type BtcGoldCrossAnchor,
} from "../../shared/models/btc-gold.ts";
import { loadSeedDataset } from "../../worker/run.ts";

describe("BTC / Gold 52-Week Z-Score w/ Gold-Move Decomposition Guard", () => {
  const { btc, gold } = loadSeedDataset();
  const series = computeBtcGoldSeries(btc, gold);

  test("warms up after 364 days (52 weeks) with finite Z-scores", () => {
    assert.equal(series.points[BTC_GOLD_Z_WINDOW - 2].zScore, null);
    assert.ok(series.points[BTC_GOLD_Z_WINDOW - 1].zScore !== null);
  });

  test("Gold-Move Guard flags Sep 2026 gold-driven zero-cross while keeping Dec 2026 BTC crash unflagged", () => {
    const idxSep18 = btc.findIndex((r) => r.date === "2026-09-18");
    assert.ok(idxSep18 > 0);
    const sep18 = series.points[idxSep18];
    assert.equal(sep18.goldDriven, true);
    assert.ok(sep18.goldShare > 0.15);
    assert.ok(sep18.goldLegPct > 15);

    const idxDec04 = btc.length - 1;
    const dec04 = series.points[idxDec04];
    assert.equal(dec04.goldDriven, false);
    assert.ok((dec04.zScore ?? 0) < -1.8);
    assert.ok((dec04.score ?? 100) < 15);
  });

  test("live scorer detects synthetic gold-driven cheapening from cross anchor", () => {
    const liveGoldSpike = scoreLiveBtcGold(
      78_000,
      5_200,
      series.tailRatios,
      {
        date: "2026-11-27",
        btcPrice: 80_000,
        goldPrice: 3_640,
        ratio: 80_000 / 3_640,
      },
    );
    assert.equal(liveGoldSpike.goldDriven, true);
    assert.ok(liveGoldSpike.goldShare > 0.8);
  });

  test("rejects non-positive BTC or Gold prices", () => {
    assert.throws(() =>
      computeBtcGoldSeries(
        [{ date: "2026-01-01", priceUsd: 50_000 }],
        [{ date: "2026-01-01", closeUsd: 0 }],
      ),
    );
    assert.throws(() =>
      computeBtcGoldSeries(
        [{ date: "2026-01-01", priceUsd: -1 }],
        [{ date: "2026-01-01", closeUsd: 3_500 }],
      ),
    );
    assert.throws(() =>
      scoreLiveBtcGold(50_000, 0, series.tailRatios, null),
    );
    assert.throws(() =>
      scoreLiveBtcGold(0, 3_500, series.tailRatios, null),
    );

    const badAnchor = { date: "2026-11-01" } as unknown as BtcGoldCrossAnchor;
    const guard = evaluateGoldMoveGuard(45_000, 3_800, -1.5, badAnchor);
    assert.equal(guard.goldDriven, false);
    assert.equal(guard.goldShare, 0);
    assert.equal(guard.btcLegPct, 0);
    assert.equal(guard.goldLegPct, 0);
  });
});
