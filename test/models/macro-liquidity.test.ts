import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  FRED_PUBLICATION_LAGS,
  FRED_RRP_FACILITY_START_DATE,
  buildNextMacroDailyRow,
  computeMacroLiquiditySeries,
  computeNetLiquidityMillions,
  parseFredCsvWithPublicationLag,
  scoreLiveMacroLiquidity,
} from "../../shared/models/macro-liquidity.ts";
import { quantile } from "../../shared/math.ts";
import { loadSeedDataset } from "../../worker/run.ts";

describe("FRED Macro Liquidity Pillar (Safeguard #4)", () => {
  const { btc, macro } = loadSeedDataset();
  const series = computeMacroLiquiditySeries(macro);

  test("normalizes WALCL/WTREGEN (millions) and RRPONTSYD (billions * 1000) and coalesces pre-Sept 2013 RRP to 0", () => {
    assert.equal(computeNetLiquidityMillions(6_743_107, 867_519, 0.376), 5_875_212);
    assert.equal(computeNetLiquidityMillions(2_340_717, 18_262, null), 2_322_455);
    assert.equal(computeNetLiquidityMillions(2_340_717, 18_262, undefined), 2_322_455);

    for (const row of macro) {
      if (row.date < FRED_RRP_FACILITY_START_DATE) {
        assert.equal(row.rrpBillions, 0, `Expected pre-facility RRP=0 on ${row.date}`);
      }
      assert.ok(Number.isFinite(row.netLiquidityMillions));
      assert.ok(row.netLiquidityYoYPct !== null && Number.isFinite(row.netLiquidityYoYPct));
      const expected = computeNetLiquidityMillions(
        row.walclMillions,
        row.wtregenMillions,
        row.rrpBillions,
      );
      assert.ok(Math.abs(row.netLiquidityMillions - expected) < 0.05);
    }
  });

  test("shifts FRED CSV observation dates by actual publication lags (+1d WALCL/WTREGEN/RRP, +5d NFCI) and handles empty & dot missing cells", () => {
    const csv = [
      "observation_date,WALCL",
      "2026-12-02,6700000",
      "2026-12-09,.",
      "2026-12-16,",
      "2026-12-23,6800000",
    ].join("\n");
    const walclMap = parseFredCsvWithPublicationLag(csv, FRED_PUBLICATION_LAGS.WALCL);
    assert.equal(walclMap.size, 2);
    assert.equal(walclMap.get("2026-12-03")?.obsDate, "2026-12-02");
    assert.equal(walclMap.get("2026-12-03")?.value, 6_700_000);
    assert.equal(walclMap.get("2026-12-24")?.obsDate, "2026-12-23");

    const nfciCsv = "observation_date,NFCI\n2026-12-04,-0.422\n";
    const nfciMap = parseFredCsvWithPublicationLag(nfciCsv, FRED_PUBLICATION_LAGS.NFCI);
    // Friday 2026-12-04 + 5d = Wednesday 2026-12-09 release
    assert.equal(nfciMap.get("2026-12-09")?.obsDate, "2026-12-04");
    assert.equal(nfciMap.get("2026-12-09")?.value, -0.422);

    // buildNextMacroDailyRow must NOT leak observation before releaseDate
    const prev = macro[macro.length - 1];
    const nextRow = buildNextMacroDailyRow({
      date: "2026-12-13",
      prevRow: prev,
      priorYearNetLiquidityMillions: 5_600_000,
      walclByRelease: parseFredCsvWithPublicationLag(
        "observation_date,WALCL\n2026-12-16,7000000\n",
        FRED_PUBLICATION_LAGS.WALCL,
      ),
      wtregenByRelease: new Map(),
      rrpByRelease: new Map(),
      nfciByRelease: new Map(),
    });
    // Future 2026-12-16 observation (released 2026-12-17) must NOT appear on 2026-12-13
    assert.equal(nextRow.walclMillions, prev.walclMillions);

    // Holiday-delayed or transiently missed FRED release (nominal releaseDate <= prevRow.date
    // that became available on the next day) MUST be picked up immediately rather than skipped for a week!
    const holidayPrev = {
      ...prev,
      date: "2026-11-26", // Thanksgiving Thursday: Wed 2026-11-25 print delayed to Friday 2026-11-27
      walclMillions: 6_700_000,
      wtregenMillions: 850_000,
      walclDate: "2026-11-18",
      nfciDate: "2026-11-13",
    };
    const recoveredRow = buildNextMacroDailyRow({
      date: "2026-11-27",
      prevRow: holidayPrev,
      priorYearNetLiquidityMillions: 5_600_000,
      walclByRelease: parseFredCsvWithPublicationLag(
        "observation_date,WALCL\n2026-11-18,6700000\n2026-11-25,6755000\n",
        FRED_PUBLICATION_LAGS.WALCL,
      ),
      wtregenByRelease: parseFredCsvWithPublicationLag(
        "observation_date,WTREGEN\n2026-11-18,850000\n2026-11-25,840000\n",
        FRED_PUBLICATION_LAGS.WTREGEN,
      ),
      rrpByRelease: new Map(),
      nfciByRelease: new Map(),
    });
    assert.equal(recoveredRow.walclDate, "2026-11-25");
    assert.equal(recoveredRow.walclMillions, 6_755_000);
    assert.equal(recoveredRow.wtregenMillions, 840_000);
  });

  test("strict prefix-invariance and same-day live parity", () => {
    for (const cutoff of [100, 1500, 3800, macro.length - 1]) {
      const prefix = computeMacroLiquiditySeries(macro.slice(0, cutoff + 1));
      assert.deepStrictEqual(prefix.points[cutoff], series.points[cutoff]);
    }

    const lastMacro = macro[macro.length - 1];
    const lastPt = series.points[series.points.length - 1];
    const liveSameDay = scoreLiveMacroLiquidity(
      lastMacro.netLiquidityYoYPct,
      lastMacro.nfci,
      series.yoyHistory,
      series.negNfciHistory,
      { replaceLast: true, deltaDays: 0 },
    );
    assert.ok(Math.abs((liveSameDay.score ?? 0) - (lastPt.score ?? 0)) < 1e-12);
  });

  test("empirically verifies COVID QE (Neutral) vs Nov 2022 QT (Deep Value) and positive Value<=30 vs Hot>=70 spreads across 180d/365d/730d", () => {
    const idx2020 = btc.findIndex((r) => r.date === "2020-06-15");
    const idx2022 = btc.findIndex((r) => r.date === "2022-11-15");
    const score2020 = series.points[idx2020].score!;
    const score2022 = series.points[idx2022].score!;
    // May-Aug 2020 COVID QE stays Neutral (no early-cycle overheating inversion)
    assert.ok(score2020 >= 40 && score2020 <= 65, `Expected Jun 2020 Neutral, got ${score2020}`);
    // Nov 2022 peak QT scores Deep Value
    assert.ok(score2022 < 15, `Expected Nov 2022 Deep Value (<15), got ${score2022}`);

    for (const H of [180, 365, 730]) {
      const valR: number[] = [];
      const hotR: number[] = [];
      for (let i = 0; i + H < btc.length; i += 1) {
        if (btc[i].date < "2012-01-01") continue;
        const s = series.points[i].score;
        if (s === null) continue;
        const ret = ((btc[i + H].priceUsd / btc[i].priceUsd) - 1) * 100;
        if (s <= 30) valR.push(ret);
        if (s >= 70) hotR.push(ret);
      }
      valR.sort((a, b) => a - b);
      hotR.sort((a, b) => a - b);
      const valMed = quantile(valR, 0.5);
      const hotMed = quantile(hotR, 0.5);
      assert.ok(
        valMed > hotMed,
        `Expected macro-liquidity ${H}d Value median (${valMed.toFixed(1)}%) > Hot median (${hotMed.toFixed(1)}%)`,
      );
    }
  });
});
