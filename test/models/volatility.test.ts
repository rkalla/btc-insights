import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { decimalYear } from "../../shared/math.ts";
import { computeCycleLowsSeries } from "../../shared/models/cycle-lows.ts";
import { computeLogLogPeaksSeries } from "../../shared/models/log-log-peaks.ts";
import { computePowerLawSeries } from "../../shared/models/power-law.ts";
import {
  LINEAR_CHANNEL_CONFIG,
  SEMI_LOG_CONFIG,
  VOL_COMPRESSED_DRAWDOWN_MAX,
  VOL_COMPRESSED_DRAWDOWN_MIN,
  buildProjections2027To2040,
  buildVolatilityDecaySeries,
  computeRealizedVolatilitySeries,
  evaluateLinearChannel,
  evaluateSemiLogCagr,
} from "../../shared/models/volatility.ts";
import { loadSeedDataset } from "../../worker/run.ts";

describe("Volatility Compression, Linear Channel & 2027-2040 Projections", () => {
  const { btc } = loadSeedDataset();

  test("rolling 90d and 365d realized volatility match ~45-55% regime in late 2026", () => {
    const vol = computeRealizedVolatilitySeries(btc);
    assert.equal(vol.vol90[89], null);
    assert.ok(vol.vol90[90] !== null);
    assert.equal(vol.vol365[364], null);
    assert.ok(vol.vol365[365] !== null);

    const lastVol365 = vol.vol365[vol.vol365.length - 1]!;
    const lastVol90 = vol.vol90[vol.vol90.length - 1]!;
    assert.ok(lastVol365 > 35 && lastVol365 < 65);
    assert.ok(lastVol90 > 35 && lastVol90 < 75);
  });

  test("3 volatility decay curves match ~50% (2026) -> ~39-45% (2030) -> ~25-36% (2040)", () => {
    const decay = buildVolatilityDecaySeries(2026, 2040);
    const y2026 = decay.find((d) => d.year === 2026)!;
    const y2030 = decay.find((d) => d.year === 2030)!;
    const y2040 = decay.find((d) => d.year === 2040)!;

    assert.ok(Math.abs(y2026.rawExponential - 50) < 1.5);
    assert.equal(y2026.asymptoticGoldFloor, 50);
    assert.ok(Math.abs(y2026.powerLawDecay - 50) < 1.5);

    assert.ok(y2030.asymptoticGoldFloor > 38 && y2030.asymptoticGoldFloor < 42);
    assert.ok(y2030.powerLawDecay > 43 && y2030.powerLawDecay < 47);

    assert.ok(y2040.asymptoticGoldFloor > 23 && y2040.asymptoticGoldFloor < 27);
    assert.ok(y2040.powerLawDecay > 34 && y2040.powerLawDecay < 38);
  });

  test("Linear Cycle Channel & Semi-Log CAGR match algebraic specifications", () => {
    assert.equal(evaluateLinearChannel("2017-12-01").ceiling, null);
    const lin2030 = evaluateLinearChannel("2030-01-01");
    assert.ok(Math.abs((lin2030.ceiling ?? 0) - 180_000) < 500);
    assert.ok(LINEAR_CHANNEL_CONFIG.implied2030sCagrPct > 5 && LINEAR_CHANNEL_CONFIG.implied2030sCagrPct < 6.5);

    assert.ok(SEMI_LOG_CONFIG.cagrPct > 26 && SEMI_LOG_CONFIG.cagrPct < 27.5);
    assert.equal(SEMI_LOG_CONFIG.anchorYear, decimalYear(SEMI_LOG_CONFIG.anchorDate));
    assert.ok(
      Math.abs(evaluateSemiLogCagr(SEMI_LOG_CONFIG.anchorDate) - SEMI_LOG_CONFIG.anchorPrice) < 1e-9,
    );
    assert.equal(VOL_COMPRESSED_DRAWDOWN_MIN, 0.25);
    assert.equal(VOL_COMPRESSED_DRAWDOWN_MAX, 0.72);
    assert.ok(evaluateSemiLogCagr("2030-01-01") > 300_000);
  });

  test("2027-2040 volatility-compressed corridor generates expected 2030/2034/2038 floors", () => {
    const pl = computePowerLawSeries(btc);
    const cl = computeCycleLowsSeries(btc);
    const ll = computeLogLogPeaksSeries(btc);

    const projections = buildProjections2027To2040({
      latestDate: btc[btc.length - 1].date,
      latestBlockHeight: btc[btc.length - 1].blockHeight,
      powerLawFit: pl.fullHistoryFit,
      cycleLowsBlockFit: cl.blockHeightOls,
      logLogPeakFit: ll.peakOls,
      troughMultiplier: ll.troughMultiplier,
    });

    assert.equal(projections.length, 168);
    const p2030 = projections.find((p) => p.date === "2030-06-01")!;
    const p2034 = projections.find((p) => p.date === "2034-06-01")!;
    const p2038 = projections.find((p) => p.date === "2038-06-01")!;

    assert.ok(p2030.volCorridorLow >= 95_000 && p2030.volCorridorLow <= 135_000);
    assert.ok(p2034.volCorridorLow >= 185_000 && p2034.volCorridorLow <= 255_000);
    assert.ok(p2038.volCorridorLow >= 325_000 && p2038.volCorridorLow <= 445_000);
    assert.ok(p2030.volCorridorHigh > p2030.volCorridorLow);
  });

  test("buildProjections2027To2040 does not flatten elapsed 2027 months when latestDate is mid-2027", () => {
    const pl = computePowerLawSeries(btc);
    const cl = computeCycleLowsSeries(btc);
    const ll = computeLogLogPeaksSeries(btc);

    const projections = buildProjections2027To2040({
      latestDate: "2027-06-15",
      latestBlockHeight: 995_000,
      powerLawFit: pl.fullHistoryFit,
      cycleLowsBlockFit: cl.blockHeightOls,
      logLogPeakFit: ll.peakOls,
      troughMultiplier: ll.troughMultiplier,
    });

    assert.equal(projections.length, 168);
    // Elapsed 2027 months (Jan..Jun 2027) must remain strictly increasing, never clamped flat.
    for (let i = 1; i < projections.length; i += 1) {
      assert.ok(
        projections[i].blockHeightEstimate > projections[i - 1].blockHeightEstimate,
        `Expected strictly increasing blockHeightEstimate at ${projections[i].date}`,
      );
      assert.ok(
        projections[i].cycleLowsFloor > projections[i - 1].cycleLowsFloor,
        `Expected strictly increasing cycleLowsFloor at ${projections[i].date}`,
      );
    }
    assert.ok(projections[0].blockHeightEstimate < 995_000);
    assert.ok(projections[6].blockHeightEstimate > 995_000);
  });
});
