import { clamp, daysSinceGenesis, fitOls } from "../math.ts";
import type {
  BearLowAnchor,
  BtcDailySeedRow,
  OlsFitStats,
} from "../types.ts";

interface AnchorWindowSpec {
  label: string;
  startDate: string;
  endDate: string;
}

const BEAR_LOW_WINDOWS: readonly AnchorWindowSpec[] = [
  { label: "Genesis Era Low (Nov 2011)", startDate: "2011-06-01", endDate: "2012-03-01" },
  { label: "Cycle 1 Low (Jan 2015)", startDate: "2014-01-01", endDate: "2015-12-31" },
  { label: "Cycle 2 Low (Dec 2018)", startDate: "2018-01-01", endDate: "2019-06-01" },
  { label: "Cycle 3 Low (Nov 2022)", startDate: "2022-01-01", endDate: "2023-06-01" },
];

export const CURRENT_CYCLE_LOW_CUTOFF = "2025-11-01";

export interface CycleLowsPointResult {
  floor: number | null;
  gapPct: number | null;
  score: number | null;
}

export interface CycleLowsSeriesOutput {
  anchors: BearLowAnchor[];
  blockHeightOls: OlsFitStats;
  daysSinceGenesisOls: OlsFitStats;
  points: CycleLowsPointResult[];
}

export function extractBearLowAnchors(
  rows: readonly Pick<BtcDailySeedRow, "date" | "priceUsd" | "blockHeight">[],
  options: { includeCurrentCycleLow?: boolean } = {},
): BearLowAnchor[] {
  const anchors: BearLowAnchor[] = [];

  for (const spec of BEAR_LOW_WINDOWS) {
    let best: (typeof rows)[number] | null = null;
    for (const row of rows) {
      if (row.date < spec.startDate || row.date > spec.endDate) continue;
      if (!best || row.priceUsd < best.priceUsd) {
        best = row;
      }
    }
    if (best) {
      anchors.push({
        label: spec.label,
        date: best.date,
        price: best.priceUsd,
        blockHeight: best.blockHeight,
        daysSinceGenesis: daysSinceGenesis(best.date),
      });
    }
  }

  if (options.includeCurrentCycleLow) {
    let currentBest: (typeof rows)[number] | null = null;
    for (const row of rows) {
      if (row.date < CURRENT_CYCLE_LOW_CUTOFF) continue;
      if (!currentBest || row.priceUsd < currentBest.priceUsd) {
        currentBest = row;
      }
    }
    if (currentBest) {
      anchors.push({
        label: "Cycle 4 Developing Low",
        date: currentBest.date,
        price: currentBest.priceUsd,
        blockHeight: currentBest.blockHeight,
        daysSinceGenesis: daysSinceGenesis(currentBest.date),
      });
    }
  }

  return anchors;
}

export function fitCycleLowsModels(anchors: readonly BearLowAnchor[]): {
  blockHeightOls: OlsFitStats;
  daysSinceGenesisOls: OlsFitStats;
} {
  if (anchors.length < 2) {
    throw new Error(`Cycle Lows OLS requires >= 2 anchors (got ${anchors.length})`);
  }

  const blockHeightOls = fitOls(
    anchors.map((a) => Math.log10(a.blockHeight)),
    anchors.map((a) => Math.log10(a.price)),
  );
  const daysSinceGenesisOls = fitOls(
    anchors.map((a) => Math.log10(a.daysSinceGenesis)),
    anchors.map((a) => Math.log10(a.price)),
  );

  return { blockHeightOls, daysSinceGenesisOls };
}

export function evaluateCycleLowsFloor(
  blockHeightOls: OlsFitStats,
  blockHeight: number,
): number {
  const safeHeight = Math.max(1, blockHeight);
  return 10 ** (blockHeightOls.intercept + blockHeightOls.slope * Math.log10(safeHeight));
}

export function evaluateCycleLowsByDays(
  daysSinceGenesisOls: OlsFitStats,
  days: number,
): number {
  const safeDays = Math.max(1, days);
  return 10 ** (daysSinceGenesisOls.intercept + daysSinceGenesisOls.slope * Math.log10(safeDays));
}

/**
 * Scores spot relative to the structural cycle-low floor.
 * At floor (r = 0): 15 (Maximum Accumulation boundary).
 * Below floor (r < 0): 15 -> 0 as price drops 0 -> -0.20 log10 (~-37%).
 * Above floor (r > 0): 15 -> 100 as price rises 0 -> +0.85 log10 (~7.08x floor).
 */
export function scoreCycleLows(price: number, floor: number): number {
  const logRatio = Math.log10(Math.max(1e-9, price) / Math.max(1e-9, floor));
  if (logRatio >= 0) {
    return clamp(15 + (logRatio / 0.85) * 85, 0, 100);
  }
  return clamp(15 + (logRatio / 0.2) * 15, 0, 15);
}

/**
 * Walk-forward Power Law of Cycle Lows (Krueger / PlanC).
 * Only uses historical bear-low anchors strictly known on or before day t.
 */
export function computeCycleLowsSeries(
  rows: readonly Pick<BtcDailySeedRow, "date" | "priceUsd" | "blockHeight">[],
  options: { includeCurrentCycleLow?: boolean } = {},
): CycleLowsSeriesOutput {
  const anchors = extractBearLowAnchors(rows, options);
  const { blockHeightOls, daysSinceGenesisOls } = fitCycleLowsModels(anchors);

  const points: CycleLowsPointResult[] = [];
  let cachedCount = -1;
  let activeFit: OlsFitStats | null = null;

  for (const row of rows) {
    let availableCount = 0;
    for (const anchor of anchors) {
      if (anchor.date <= row.date) availableCount += 1;
    }

    if (availableCount < 2) {
      points.push({ floor: null, gapPct: null, score: null });
      continue;
    }

    if (availableCount !== cachedCount) {
      const subset = anchors.slice(0, availableCount);
      activeFit = fitCycleLowsModels(subset).blockHeightOls;
      cachedCount = availableCount;
    }

    const floor = evaluateCycleLowsFloor(activeFit!, row.blockHeight);
    const gapPct = ((row.priceUsd / floor) - 1) * 100;
    const score = scoreCycleLows(row.priceUsd, floor);

    points.push({ floor, gapPct, score });
  }

  return {
    anchors,
    blockHeightOls,
    daysSinceGenesisOls,
    points,
  };
}
