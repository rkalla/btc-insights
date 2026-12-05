import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  COMPOSITE_ZONES,
  CORE_SIGNAL_WEIGHTS,
  GENESIS_DATE,
  SEED_START_DATE,
} from "../shared/index.ts";
import { describeWorkerReadiness, parseWorkerArgs } from "../worker/run.ts";
import { createEmptyTrafficDocument } from "../worker/traffic.ts";

describe("shared canonical contracts", () => {
  test("core signal weights sum cleanly to 1.0", () => {
    const weights = Object.values(CORE_SIGNAL_WEIGHTS);
    assert.equal(weights.length, 6);
    const total = weights.reduce((acc, w) => acc + w, 0);
    assert.ok(Math.abs(total - 1.0) < 1e-12);
  });

  test("7 composite zones partition 0..100 contiguously", () => {
    assert.equal(COMPOSITE_ZONES.length, 7);
    assert.equal(COMPOSITE_ZONES[0].minScore, 0);
    assert.equal(COMPOSITE_ZONES[COMPOSITE_ZONES.length - 1].maxScore, 100);
    for (let i = 1; i < COMPOSITE_ZONES.length; i += 1) {
      assert.equal(
        COMPOSITE_ZONES[i].minScore,
        COMPOSITE_ZONES[i - 1].maxScore,
      );
    }
  });

  test("genesis and seed start dates match canonical constants", () => {
    assert.equal(GENESIS_DATE, "2009-01-03");
    assert.equal(SEED_START_DATE, "2010-07-18");
  });
});

describe("worker scaffolds", () => {
  test("worker/run.ts parses args and reports seed readiness", () => {
    const opts = parseWorkerArgs(["daily", "--seed-only"]);
    assert.equal(opts.mode, "daily");
    assert.equal(opts.seedOnly, true);

    const status = describeWorkerReadiness(opts);
    assert.equal(status.startDate, "2010-07-18");
    assert.ok(status.seedRows >= 5980);
    assert.equal(status.historySchemaVersion, 2);
    assert.equal(status.liveSchemaVersion, 2);
  });

  test("worker/traffic.ts emits valid zero-PII TrafficDocument scaffold", () => {
    const doc = createEmptyTrafficDocument("2026-12-05T12:00:00.000Z");
    assert.equal(doc.schemaVersion, 2);
    assert.equal(doc.zeroPii, true);
    assert.deepEqual(doc.windowHours24, []);
  });
});
