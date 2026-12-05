import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  classifyMvrvZone,
  computeMvrvBands,
  scoreMvrv,
} from "../../shared/models/onchain.ts";

describe("Realized Price & MVRV Ratio", () => {
  test("calibrates deep capitulation, cost basis, elevated, and euphoric zones monotonically", () => {
    const sCap = scoreMvrv(0.75)!;
    const sCost = scoreMvrv(1.0)!;
    const sMid = scoreMvrv(1.5)!;
    const sElev = scoreMvrv(2.5)!;
    const sEuph = scoreMvrv(3.5)!;

    assert.equal(sCap, 10);
    assert.equal(sCost, 25);
    assert.equal(sElev, 72);
    assert.equal(sEuph, 90);
    assert.ok(sCap < sCost && sCost < sMid && sMid < sElev && sElev < sEuph);
  });

  test("handles null/invalid MVRV gracefully and computes realized price bands", () => {
    assert.equal(scoreMvrv(null), null);
    assert.equal(scoreMvrv(-1), null);
    assert.equal(scoreMvrv(Number.NaN), null);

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
