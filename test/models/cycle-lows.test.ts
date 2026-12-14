import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  computeCycleLowsSeries,
  evaluateCycleLowsFloor,
  scoreCycleLows,
} from "../../shared/models/cycle-lows.ts";
import { loadSeedDataset } from "../../worker/run.ts";

describe("Power Law of Cycle Lows (Krueger / PlanC)", () => {
  const { btc } = loadSeedDataset();
  const series = computeCycleLowsSeries(btc);

  test("block-height OLS matches benchmark slope (~5.6) and R^2 (~99.95%+) on historical bear lows", () => {
    assert.equal(series.anchors.length, 4);
    assert.equal(series.anchors[0].label, "Genesis Era Low (Nov 2011)");
    assert.equal(series.anchors[1].label, "Cycle 1 Low (Jan 2015)");
    assert.equal(series.anchors[2].label, "Cycle 2 Low (Dec 2018)");
    assert.equal(series.anchors[3].label, "Cycle 3 Low (Nov 2022)");
    assert.ok(
      Math.abs(series.blockHeightOls.slope - 5.618) < 0.08,
      `Expected slope ~5.6, got ${series.blockHeightOls.slope}`,
    );
    assert.ok(
      series.blockHeightOls.rSquared > 0.999,
      `Expected R^2 > 0.999, got ${series.blockHeightOls.rSquared}`,
    );
    assert.ok(series.daysSinceGenesisOls.rSquared > 0.995);
  });

  test("walk-forward points stay null before 2 bear-low anchors exist and avoid look-ahead", () => {
    const idx2014 = btc.findIndex((r) => r.date === "2014-06-01");
    assert.equal(series.points[idx2014].floor, null);
    assert.equal(series.points[idx2014].score, null);

    const idx2016 = btc.findIndex((r) => r.date === "2016-06-01");
    assert.ok(series.points[idx2016].floor !== null);
    assert.ok(series.points[idx2016].score !== null);

    // Truncating after 2019 still yields identical 2016 point
    const idx2019 = btc.findIndex((r) => r.date === "2019-12-31");
    const prefix = computeCycleLowsSeries(btc.slice(0, idx2019 + 1));
    assert.equal(prefix.points[idx2016].floor, series.points[idx2016].floor);
  });

  test("supports toggleable current-cycle low tracking", () => {
    const withCurrent = computeCycleLowsSeries(btc, {
      includeCurrentCycleLow: true,
    });
    assert.equal(withCurrent.anchors.length, 5);
    assert.equal(withCurrent.anchors[4].label, "Cycle 4 Developing Low");
  });

  test("late-2026 spot (~$42k-$45k) sits below structural cycle-low floor and scores < 15", () => {
    const latest = btc[btc.length - 1];
    const floor = evaluateCycleLowsFloor(series.blockHeightOls, latest.blockHeight);
    assert.ok(floor > 60_000 && floor < 80_000);
    assert.ok(scoreCycleLows(42_500, floor) < 10);
    assert.ok(scoreCycleLows(latest.priceUsd, floor) < 10);
  });

  test("records strictly causal confirmDate for every finalized bear-low anchor", () => {
    assert.deepEqual(
      series.anchors.map((a) => a.confirmDate),
      ["2012-03-01", "2015-12-31", "2019-06-01", "2023-10-23"],
    );
    for (const anchor of series.anchors) {
      assert.ok(anchor.confirmDate && anchor.confirmDate > anchor.date);
    }
  });
});
