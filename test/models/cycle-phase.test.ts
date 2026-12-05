import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  COWEN_ROADMAP,
  buildBearAnaloguePaths,
  computeCyclePhaseState,
  getCowenPhaseForDate,
} from "../../shared/models/cycle-phase.ts";
import { loadSeedDataset } from "../../worker/run.ts";

describe("4-Year Cycle Phase & Benjamin Cowen Macro Roadmap", () => {
  const { btc } = loadSeedDataset();

  test("Cowen roadmap covers all 11 multi-decade milestones through 2040-42 $1M", () => {
    assert.equal(COWEN_ROADMAP.length, 11);
    assert.equal(COWEN_ROADMAP[0].label, "2019–20 Accumulation");
    assert.equal(COWEN_ROADMAP[COWEN_ROADMAP.length - 1].label, "2040–42 $1M");
    assert.equal(getCowenPhaseForDate("2026-12-04").label, "2025–26 Bear Market");
    assert.equal(getCowenPhaseForDate("2031-06-01").label, "2031–32 $300k–$500k");
  });

  test("computes halving clocks, ATH drawdown, and 2018/2022 bear analogue paths", () => {
    const latest = btc[btc.length - 1];
    const state = computeCyclePhaseState(
      btc,
      latest.date,
      latest.priceUsd,
      latest.blockHeight,
    );

    assert.equal(state.currentCycle, 4);
    assert.equal(state.lastHalvingDate, "2024-04-20");
    assert.ok(state.daysSinceHalving > 900);
    assert.ok(state.daysUntilNextHalving > 400 && state.daysUntilNextHalving < 600);
    assert.equal(state.cycleAthDate, "2025-10-06");
    assert.ok(state.drawdownFromAthPct < -60);
    assert.equal(state.cowenCurrentPhase, "2025–26 Bear Market");

    const analogues = buildBearAnaloguePaths(btc);
    assert.equal(analogues.cycle2018[0].daysPostAth, 0);
    assert.equal(analogues.cycle2018[0].drawdownPct, 0);
    assert.ok(analogues.cycle2018.length > 500);
    assert.ok(analogues.cycle2022.length > 500);
  });
});
