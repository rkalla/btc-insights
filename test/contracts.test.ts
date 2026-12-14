import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  COMPOSITE_ZONES,
  CORE_SIGNAL_WEIGHTS,
  GENESIS_DATE,
  SEED_START_DATE,
  decodeHistoryDocument,
  encodeHistoryDocument,
  isValidColumnarHistoryDocument,
} from "../shared/index.ts";
import { buildDailyArtifacts } from "../worker/daily.ts";
import { describeWorkerReadiness, loadSeedDataset, parseWorkerArgs } from "../worker/run.ts";
import { createEmptyTrafficDocument } from "../worker/traffic.ts";

describe("shared canonical contracts", () => {
  test("5 core signal weights sum cleanly to 1.0 (20% equal weights)", () => {
    const weights = Object.values(CORE_SIGNAL_WEIGHTS);
    assert.equal(weights.length, 5);
    const total = weights.reduce((acc, w) => acc + w, 0);
    assert.ok(Math.abs(total - 1.0) < 1e-12);
    for (const w of weights) {
      assert.equal(w, 0.2);
    }
  });

  test("5 symmetric quintile zones partition 0..100 contiguously", () => {
    assert.equal(COMPOSITE_ZONES.length, 5);
    assert.equal(COMPOSITE_ZONES[0].minScore, 0);
    assert.equal(COMPOSITE_ZONES[COMPOSITE_ZONES.length - 1].maxScore, 100);
    for (let i = 0; i < COMPOSITE_ZONES.length; i += 1) {
      assert.equal(COMPOSITE_ZONES[i].maxScore - COMPOSITE_ZONES[i].minScore, 20);
      if (i > 0) {
        assert.equal(
          COMPOSITE_ZONES[i].minScore,
          COMPOSITE_ZONES[i - 1].maxScore,
        );
      }
    }
  });

  test("genesis and seed start dates match canonical constants", () => {
    assert.equal(GENESIS_DATE, "2009-01-03");
    assert.equal(SEED_START_DATE, "2010-07-18");
  });

  test("columnar history.json encoding is 100% lossless across every daily row and field", () => {
    const seed = loadSeedDataset();
    const built = buildDailyArtifacts(
      seed.btc,
      seed.gold,
      seed.macro,
      seed.funding,
      "2026-12-14T12:00:00.000Z",
    );

    const rowJson = JSON.stringify(built.history);
    const encoded = encodeHistoryDocument(built.history);
    assert.equal(encoded.encoding, "columnar");
    assert.equal(isValidColumnarHistoryDocument(encoded), true);
    assert.deepEqual(decodeHistoryDocument(encoded), built.history);

    const colJson = JSON.stringify(encoded);
    assert.ok(
      colJson.length < rowJson.length * 0.4,
      `Expected columnar JSON (${colJson.length}B) to be <40% of row JSON (${rowJson.length}B)`,
    );

    const parsedWire = JSON.parse(colJson) as unknown;
    const decoded = decodeHistoryDocument(parsedWire);
    assert.ok(decoded !== null);
    assert.deepEqual(decoded, JSON.parse(rowJson));

    // Reject missing column, mismatched array length, and wrong schemaVersion
    const brokenMissing = structuredClone(encoded) as unknown as Record<string, unknown>;
    delete (brokenMissing.columns as Record<string, unknown>).price;
    assert.equal(isValidColumnarHistoryDocument(brokenMissing), false);
    assert.equal(decodeHistoryDocument(brokenMissing), null);

    const brokenLen = structuredClone(encoded);
    brokenLen.columns.price.pop();
    assert.equal(isValidColumnarHistoryDocument(brokenLen), false);
    assert.equal(decodeHistoryDocument(brokenLen), null);

    const brokenVersion = { ...encoded, schemaVersion: 2 };
    assert.equal(isValidColumnarHistoryDocument(brokenVersion), false);
    assert.equal(decodeHistoryDocument(brokenVersion), null);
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
    assert.equal(status.historySchemaVersion, 3);
    assert.equal(status.liveSchemaVersion, 3);
  });

  test("worker/traffic.ts emits valid zero-PII TrafficDocument scaffold", () => {
    const doc = createEmptyTrafficDocument("2026-12-05T12:00:00.000Z");
    assert.equal(doc.schemaVersion, 2);
    assert.equal(doc.zeroPii, true);
    assert.deepEqual(doc.windowHours24, []);
  });
});
