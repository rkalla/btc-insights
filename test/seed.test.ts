import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "vitest";
import type {
  BtcDailySeedRow,
  FundingDailySeedRow,
  GoldDailySeedRow,
  MacroDailySeedRow,
} from "../shared/types.ts";

const rootDir = fileURLToPath(new URL("..", import.meta.url));
const seedDir = resolve(rootDir, "data", "seed");

function diffDays(laterDate: string, earlierDate: string): number {
  const a = Date.parse(`${laterDate}T00:00:00Z`);
  const b = Date.parse(`${earlierDate}T00:00:00Z`);
  return Math.round((a - b) / 86_400_000);
}

describe("2010-2026 BTC & Gold seed dataset", () => {
  const shaFile = readFileSync(resolve(seedDir, "SHA256SUMS"), "utf8");
  const btcRows = JSON.parse(
    readFileSync(resolve(seedDir, "btc-daily.json"), "utf8"),
  ) as BtcDailySeedRow[];
  const goldRows = JSON.parse(
    readFileSync(resolve(seedDir, "gold-daily.json"), "utf8"),
  ) as GoldDailySeedRow[];
  const macroRows = JSON.parse(
    readFileSync(resolve(seedDir, "macro-daily.json"), "utf8"),
  ) as MacroDailySeedRow[];
  const fundingRows = JSON.parse(
    readFileSync(resolve(seedDir, "funding-daily.json"), "utf8"),
  ) as FundingDailySeedRow[];

  test("SHA256SUMS matches all 4 data/seed/*.json files", () => {
    const lines = shaFile.trim().split("\n");
    assert.equal(lines.length, 4);

    for (const line of lines) {
      const match = /^([a-f0-9]{64})\s+(.+)$/.exec(line.trim());
      assert.ok(match, `Malformed SHA256SUMS line: ${line}`);
      const [, expectedHash, relPath] = match;
      const actualHash = createHash("sha256")
        .update(readFileSync(resolve(rootDir, relPath)))
        .digest("hex");
      assert.equal(actualHash, expectedHash, `Checksum mismatch for ${relPath}`);
    }
  });

  test("btc-daily.json covers 2010-07-18 through Dec 2026 with positive prices & monotonic block heights", () => {
    assert.ok(btcRows.length >= 5980);
    assert.equal(btcRows[0].date, "2010-07-18");
    assert.ok(btcRows[btcRows.length - 1].date >= "2026-12-01");

    let prevDate: string | null = null;
    let prevHeight = 0;

    for (const row of btcRows) {
      assert.match(row.date, /^\d{4}-\d{2}-\d{2}$/);
      if (prevDate !== null) {
        assert.equal(
          diffDays(row.date, prevDate),
          1,
          `Non-consecutive date ${prevDate} -> ${row.date}`,
        );
      }

      assert.ok(
        Number.isFinite(row.priceUsd) && row.priceUsd > 0,
        `Invalid priceUsd on ${row.date}`,
      );
      assert.ok(
        Number.isInteger(row.blockHeight) && row.blockHeight >= prevHeight,
        `Non-monotonic blockHeight on ${row.date}: ${row.blockHeight} < ${prevHeight}`,
      );
      assert.ok(
        Number.isInteger(row.blkCnt) && row.blkCnt >= 0,
        `Invalid blkCnt on ${row.date}`,
      );
      if (row.date >= "2014-01-01") {
        assert.ok(
          typeof row.hashRate === "number" &&
            Number.isFinite(row.hashRate) &&
            row.hashRate > 0,
          `Expected positive Coin Metrics HashRate on ${row.date}, got ${row.hashRate}`,
        );
      } else if (row.hashRate !== undefined && row.hashRate !== null) {
        assert.ok(
          Number.isFinite(row.hashRate) && row.hashRate > 0,
          `Invalid pre-2014 hashRate on ${row.date}`,
        );
      }

      if (row.mvrv !== null) {
        assert.ok(
          Number.isFinite(row.mvrv) && row.mvrv > 0,
          `Invalid mvrv on ${row.date}`,
        );
        assert.ok(row.realizedPrice !== null && row.realizedPrice > 0);
        const expectedRealized = row.priceUsd / row.mvrv;
        assert.ok(
          Math.abs(row.realizedPrice - expectedRealized) / expectedRealized <
            1e-9,
        );
      }

      prevDate = row.date;
      prevHeight = row.blockHeight;
    }

    const preHalving4 = btcRows.find((r) => r.date === "2024-04-19");
    const halving4 = btcRows.find((r) => r.date === "2024-04-20");
    assert.ok(
      preHalving4 && preHalving4.blockHeight < 840_000,
      `Expected 2024-04-19 blockHeight < 840000, got ${preHalving4?.blockHeight}`,
    );
    assert.equal(preHalving4.blockHeight, 839_998);
    assert.ok(
      halving4 && halving4.blockHeight >= 840_000,
      `Expected 2024-04-20 blockHeight >= 840000, got ${halving4?.blockHeight}`,
    );
    assert.equal(halving4.blockHeight, 840_128);
  });

  test("gold-daily.json aligns 1:1 with btc-daily.json, excludes weekend closes, and forward-fills <= 10 days", () => {
    assert.equal(goldRows.length, btcRows.length);

    for (let i = 0; i < btcRows.length; i += 1) {
      const btc = btcRows[i];
      const gold = goldRows[i];
      assert.equal(gold.date, btc.date);
      assert.ok(
        Number.isFinite(gold.closeUsd) && gold.closeUsd > 0,
        `Invalid gold closeUsd on ${gold.date}`,
      );
      assert.equal(typeof gold.filled, "boolean");
      assert.match(gold.sourceDate, /^\d{4}-\d{2}-\d{2}$/);
      const lag = diffDays(gold.date, gold.sourceDate);
      assert.ok(lag >= 0 && lag <= 10, `Invalid gold fill lag ${lag} on ${gold.date}`);
      if (!gold.filled) {
        assert.equal(gold.sourceDate, gold.date);
        const utcDay = new Date(`${gold.date}T12:00:00Z`).getUTCDay();
        assert.ok(
          utcDay >= 1 && utcDay <= 5,
          `Unexpected non-filled weekend gold close on ${gold.date}`,
        );
      }
    }
  });

  test("macro-daily.json and funding-daily.json align 1:1 with btc-daily.json with valid values", () => {
    assert.equal(macroRows.length, btcRows.length);
    assert.equal(fundingRows.length, btcRows.length);
    let fundingValid = 0;
    for (let i = 0; i < btcRows.length; i += 1) {
      assert.equal(macroRows[i].date, btcRows[i].date);
      assert.equal(fundingRows[i].date, btcRows[i].date);
      assert.ok(Number.isFinite(macroRows[i].netLiquidityMillions));
      assert.ok(macroRows[i].netLiquidityYoYPct !== null);
      assert.ok(Number.isFinite(macroRows[i].nfci));
      if (fundingRows[i].annualizedPct !== null) {
        assert.ok(Number.isFinite(fundingRows[i].annualizedPct));
        fundingValid += 1;
      }
    }
    assert.ok(fundingValid >= 2700);
  });
});
