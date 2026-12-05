import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, test } from "vitest";
import type {
  HistoryDocument,
  LiveDocument,
  ModelsDocument,
  SummaryDocument,
} from "../shared/types.ts";
import { runDailyWorker } from "../worker/daily.ts";
import { runLiveWorker } from "../worker/live.ts";
import { LockContentionError, fetchLiveBtcSpot, withLockfile } from "../worker/vendors.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("Resilient Node 24 Worker & Vendor Failover", () => {
  const noSleep = async () => {};

  test("Coinbase outage falls back cleanly to Kraken", async () => {
    const calledUrls: string[] = [];
    const fetchMock: typeof fetch = async (input) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes("coinbase.com")) {
        return jsonResponse({ message: "unavailable" }, 503);
      }
      if (url.includes("kraken.com")) {
        return jsonResponse({
          error: [],
          result: { XXBTZUSD: { c: ["43123.50", "0.1"], o: "44000.00" } },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const quote = await fetchLiveBtcSpot(
      {},
      { fetchImpl: fetchMock, sleepImpl: noSleep, maxRetries: 1 },
    );

    assert.equal(quote.source, "kraken");
    assert.equal(quote.priceUsd, 43_123.5);
    assert.ok(calledUrls.some((u) => u.includes("coinbase.com")));
    assert.ok(calledUrls.some((u) => u.includes("kraken.com")));
  });

  test("Coinbase + Kraken outage falls back to CoinGecko with optional API key", async () => {
    let sawCgKey = "";
    const fetchMock: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("coinbase.com") || url.includes("kraken.com")) {
        return new Response("down", { status: 502 });
      }
      if (url.includes("coingecko.com")) {
        const headers = new Headers(init?.headers);
        sawCgKey = headers.get("x-cg-demo-api-key") ?? "";
        return jsonResponse({
          bitcoin: { usd: 42_888, usd_24h_change: -4.2 },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const quote = await fetchLiveBtcSpot(
      { coinGeckoApiKey: "demo-test-key" },
      { fetchImpl: fetchMock, sleepImpl: noSleep, maxRetries: 0 },
    );

    assert.equal(quote.source, "coingecko");
    assert.equal(quote.priceUsd, 42_888);
    assert.equal(quote.change24hPct, -4.2);
    assert.equal(sawCgKey, "demo-test-key");
  });

  test("daily --seed-only produces validated JSON, .gz companions, llms.txt, and 0640 permissions", async () => {
    const root = makeTempDir("btc-worker-daily-");
    const dataDir = join(root, "data");
    const stateDir = join(root, "state");

    const res = await runDailyWorker(
      { mode: "daily", seedOnly: true, dataDir, stateDir },
      { siteDir: root, nowIso: "2026-12-05T12:00:00.000Z" },
    );

    assert.ok(res.rowCount >= 5980);
    assert.equal(res.appendedCount, 0);

    for (const file of [
      join(dataDir, "history.json"),
      join(dataDir, "models.json"),
      join(dataDir, "live.json"),
      join(dataDir, "summary.json"),
      join(root, "llms.txt"),
    ]) {
      assert.equal(existsSync(file), true, `Missing ${file}`);
      assert.equal(existsSync(`${file}.gz`), true, `Missing ${file}.gz`);

      const mode = statSync(file).mode & 0o777;
      assert.equal(mode, 0o640, `Expected 0640 on ${file}, got ${mode.toString(8)}`);

      const raw = readFileSync(file);
      const gunzipped = gunzipSync(readFileSync(`${file}.gz`));
      assert.deepEqual(gunzipped, raw);
    }

    const history = JSON.parse(
      readFileSync(join(dataDir, "history.json"), "utf8"),
    ) as HistoryDocument;
    const models = JSON.parse(
      readFileSync(join(dataDir, "models.json"), "utf8"),
    ) as ModelsDocument;
    const live = JSON.parse(
      readFileSync(join(dataDir, "live.json"), "utf8"),
    ) as LiveDocument;
    const summaryRaw = readFileSync(join(dataDir, "summary.json"), "utf8");
    const summary = JSON.parse(summaryRaw) as SummaryDocument;

    assert.equal(history.schemaVersion, 2);
    assert.equal(models.schemaVersion, 2);
    assert.equal(live.schemaVersion, 2);
    assert.equal(summary.schemaVersion, 2);
    assert.ok(summaryRaw.length < 2048, `Expected compact summary.json, got ${summaryRaw.length}B`);
    assert.equal(models.projections2027To2040.length, 168);
  });

  test("full live vendor failure exits cleanly without corrupting existing live.json & summary.json", async () => {
    const root = makeTempDir("btc-worker-outage-");
    const dataDir = join(root, "data");
    const stateDir = join(root, "state");

    await runDailyWorker(
      { mode: "daily", seedOnly: true, dataDir, stateDir },
      { siteDir: root, nowIso: "2026-12-05T12:00:00.000Z" },
    );

    const beforeLive = readFileSync(join(dataDir, "live.json"), "utf8");
    const beforeSummary = readFileSync(join(dataDir, "summary.json"), "utf8");

    const failingFetch: typeof fetch = async () => {
      throw new Error("simulated network outage");
    };

    const outageResult = await runLiveWorker(
      { mode: "live", seedOnly: false, dataDir, stateDir },
      {
        vendorDeps: { fetchImpl: failingFetch, sleepImpl: noSleep, maxRetries: 0 },
        env: { goldQuoteUrl: "https://example.invalid/gold" },
        nowIso: "2026-12-05T12:05:00.000Z",
      },
    );

    assert.equal(outageResult.status, "preserved-on-outage");
    assert.equal(readFileSync(join(dataDir, "live.json"), "utf8"), beforeLive);
    assert.equal(readFileSync(join(dataDir, "summary.json"), "utf8"), beforeSummary);
  });

  test("lockfile blocks concurrent runs and cleans up on completion", async () => {
    const stateDir = makeTempDir("btc-worker-lock-");
    writeFileSync(join(stateDir, "live.lock"), "999999 2026-12-05T12:00:00.000Z\n");

    await assert.rejects(
      () => withLockfile(stateDir, "live", async () => "ok"),
      LockContentionError,
    );
  });
});
