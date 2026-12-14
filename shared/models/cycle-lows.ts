import { clamp, daysSinceGenesis, fitOls } from "../math.ts";
import type {
  BearLowAnchor,
  BtcDailySeedRow,
  ISODate,
  OlsFitStats,
} from "../types.ts";

interface AnchorWindowSpec {
  label: string;
  startDate: ISODate;
  endDate: ISODate;
}

export const BEAR_LOW_WINDOWS: readonly AnchorWindowSpec[] = [
  { label: "Genesis Era Low (Nov 2011)", startDate: "2011-06-01", endDate: "2012-03-01" },
  { label: "Cycle 1 Low (Jan 2015)", startDate: "2014-01-01", endDate: "2015-12-31" },
  { label: "Cycle 2 Low (Dec 2018)", startDate: "2018-01-01", endDate: "2019-06-01" },
  { label: "Cycle 3 Low (Nov 2022)", startDate: "2022-01-01", endDate: "2023-06-01" },
];

/**
 * Minimum post-low spot recovery multiple (+100% off the window low) required
 * in addition to window closure before admitting a bear-low anchor into the
 * walk-forward historical series.
 */
export const CYCLE_LOW_RECOVERY_MULTIPLIER = 2.0;

export const CURRENT_CYCLE_LOW_CUTOFF = "2025-11-01";

export interface CausalBearLowPriceAnchor {
  label: string;
  date: ISODate;
  confirmDate: ISODate;
  price: number;
  daysSinceGenesis: number;
}

export interface CausalBearLowAnchor extends BearLowAnchor {
  confirmDate: ISODate;
}

export interface CycleLowsPointResult {
  floor: number | null;
  gapPct: number | null;
  score: number | null;
}

export interface CycleLowsSeriesOutput {
  anchors: BearLowAnchor[];
  blockHeightOls: OlsFitStats;
  daysSinceGenesisOls: OlsFitStats;
  /** Strictly causal walk-forward block-height OLS active on the latest row (`null` when < 2 anchors are confirmed). */
  activeBlockHeightOls: OlsFitStats | null;
  points: CycleLowsPointResult[];
}

function emptyOlsFit(sampleCount: number): OlsFitStats {
  return {
    intercept: 0,
    slope: 0,
    rSquared: 0,
    sampleCount,
  };
}

function isValidPriceRow(row: Pick<BtcDailySeedRow, "priceUsd">): boolean {
  return Number.isFinite(row.priceUsd) && row.priceUsd > 0;
}

function isValidBlockHeightRow(
  row: Pick<BtcDailySeedRow, "priceUsd" | "blockHeight">,
): boolean {
  return (
    isValidPriceRow(row) &&
    Number.isFinite(row.blockHeight) &&
    row.blockHeight > 0
  );
}

function getMaxValidDate(
  rows: readonly Pick<BtcDailySeedRow, "date" | "priceUsd">[],
): ISODate | null {
  let maxDate: ISODate | null = null;
  for (const row of rows) {
    if (!isValidPriceRow(row)) continue;
    if (maxDate === null || row.date > maxDate) {
      maxDate = row.date;
    }
  }
  return maxDate;
}

/**
 * Resolves the strictly causal confirmation date for a finalized bear-low window.
 * A window minimum is confirmed on `max(spec.endDate, firstRecoveryDate)` where:
 *   1. The dataset extends through `spec.endDate` (so the window min cannot change), and
 *   2. Spot has subsequently rallied >= +100% (`2.0x`) above the window low.
 * Returns `null` if either condition has not yet occurred in `rows`.
 */
function resolveBearLowConfirmDate(
  rows: readonly Pick<BtcDailySeedRow, "date" | "priceUsd">[],
  spec: AnchorWindowSpec,
  lowRow: Pick<BtcDailySeedRow, "date" | "priceUsd">,
  lastRowDate: ISODate,
): ISODate | null {
  if (lastRowDate < spec.endDate || !isValidPriceRow(lowRow)) return null;
  const threshold = lowRow.priceUsd * CYCLE_LOW_RECOVERY_MULTIPLIER;
  let recoveryDate: ISODate | null = null;
  for (const row of rows) {
    if (!isValidPriceRow(row) || row.date <= lowRow.date) continue;
    if (row.priceUsd >= threshold) {
      if (recoveryDate === null || row.date < recoveryDate) {
        recoveryDate = row.date;
      }
    }
  }
  if (!recoveryDate) return null;
  return recoveryDate > spec.endDate ? recoveryDate : spec.endDate;
}

/**
 * Extracts causally confirmed bear-low price anchors (without requiring blockHeight),
 * sorted chronologically by `confirmDate`. Strictly prefix-invariant and order-independent.
 */
export function extractConfirmedBearLowPriceAnchors(
  rows: readonly Pick<BtcDailySeedRow, "date" | "priceUsd">[],
): CausalBearLowPriceAnchor[] {
  const lastRowDate = getMaxValidDate(rows);
  if (!lastRowDate) return [];
  const confirmed: CausalBearLowPriceAnchor[] = [];

  for (const spec of BEAR_LOW_WINDOWS) {
    if (lastRowDate < spec.endDate) continue;
    let best: (typeof rows)[number] | null = null;
    for (const row of rows) {
      if (!isValidPriceRow(row)) continue;
      if (row.date < spec.startDate || row.date > spec.endDate) continue;
      if (
        !best ||
        row.priceUsd < best.priceUsd ||
        (row.priceUsd === best.priceUsd && row.date < best.date)
      ) {
        best = row;
      }
    }
    if (!best) continue;
    const confirmDate = resolveBearLowConfirmDate(rows, spec, best, lastRowDate);
    if (!confirmDate) continue;
    confirmed.push({
      label: spec.label,
      date: best.date,
      confirmDate,
      price: best.priceUsd,
      daysSinceGenesis: daysSinceGenesis(best.date),
    });
  }

  confirmed.sort((a, b) => a.confirmDate.localeCompare(b.confirmDate));
  return confirmed;
}

/**
 * Extracts causally confirmed bear-low anchors (including blockHeight),
 * sorted chronologically by `confirmDate`. Strictly prefix-invariant and order-independent.
 */
export function extractConfirmedBearLowAnchors(
  rows: readonly Pick<BtcDailySeedRow, "date" | "priceUsd" | "blockHeight">[],
): CausalBearLowAnchor[] {
  const lastRowDate = getMaxValidDate(rows);
  if (!lastRowDate) return [];
  const confirmed: CausalBearLowAnchor[] = [];

  for (const spec of BEAR_LOW_WINDOWS) {
    if (lastRowDate < spec.endDate) continue;
    let best: (typeof rows)[number] | null = null;
    for (const row of rows) {
      if (!isValidBlockHeightRow(row)) continue;
      if (row.date < spec.startDate || row.date > spec.endDate) continue;
      if (
        !best ||
        row.priceUsd < best.priceUsd ||
        (row.priceUsd === best.priceUsd && row.date < best.date)
      ) {
        best = row;
      }
    }
    if (!best) continue;
    const confirmDate = resolveBearLowConfirmDate(rows, spec, best, lastRowDate);
    if (!confirmDate) continue;
    confirmed.push({
      label: spec.label,
      date: best.date,
      confirmDate,
      price: best.priceUsd,
      blockHeight: best.blockHeight,
      daysSinceGenesis: daysSinceGenesis(best.date),
    });
  }

  confirmed.sort((a, b) => a.confirmDate.localeCompare(b.confirmDate));
  return confirmed;
}

/**
 * Extracts full-sample bear-low anchors for latest/forward `models.json` display.
 * Each finalized historical anchor includes its causal `confirmDate` when confirmed.
 * Walk-forward scoring uses `extractConfirmedBearLowAnchors` exclusively.
 */
export function extractBearLowAnchors(
  rows: readonly Pick<BtcDailySeedRow, "date" | "priceUsd" | "blockHeight">[],
  options: { includeCurrentCycleLow?: boolean } = {},
): BearLowAnchor[] {
  const lastRowDate = getMaxValidDate(rows);
  if (!lastRowDate) return [];
  const anchors: BearLowAnchor[] = [];

  for (const spec of BEAR_LOW_WINDOWS) {
    let best: (typeof rows)[number] | null = null;
    for (const row of rows) {
      if (!isValidBlockHeightRow(row)) continue;
      if (row.date < spec.startDate || row.date > spec.endDate) continue;
      if (
        !best ||
        row.priceUsd < best.priceUsd ||
        (row.priceUsd === best.priceUsd && row.date < best.date)
      ) {
        best = row;
      }
    }
    if (best) {
      const confirmDate = resolveBearLowConfirmDate(rows, spec, best, lastRowDate);
      anchors.push({
        label: spec.label,
        date: best.date,
        ...(confirmDate ? { confirmDate } : {}),
        price: best.priceUsd,
        blockHeight: best.blockHeight,
        daysSinceGenesis: daysSinceGenesis(best.date),
      });
    }
  }

  if (options.includeCurrentCycleLow) {
    let currentBest: (typeof rows)[number] | null = null;
    for (const row of rows) {
      if (!isValidBlockHeightRow(row)) continue;
      if (row.date < CURRENT_CYCLE_LOW_CUTOFF) continue;
      if (
        !currentBest ||
        row.priceUsd < currentBest.priceUsd ||
        (row.priceUsd === currentBest.priceUsd && row.date < currentBest.date)
      ) {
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
 * Strictly causal walk-forward Power Law of Cycle Lows (Krueger / PlanC).
 * Historical walk-forward `points` admit a bear-low anchor only on `row.date >= confirmDate`
 * (window closed AND >= +100% post-low recovery), guaranteeing bit-exact prefix invariance.
 * Full-sample `anchors`, `blockHeightOls`, and `daysSinceGenesisOls` are kept cleanly
 * separated for latest/forward `models.json` display.
 */
export function computeCycleLowsSeries(
  rows: readonly Pick<BtcDailySeedRow, "date" | "priceUsd" | "blockHeight">[],
  options: { includeCurrentCycleLow?: boolean } = {},
): CycleLowsSeriesOutput {
  const anchors = extractBearLowAnchors(rows, options);
  const { blockHeightOls, daysSinceGenesisOls } =
    anchors.length >= 2
      ? fitCycleLowsModels(anchors)
      : {
          blockHeightOls: emptyOlsFit(anchors.length),
          daysSinceGenesisOls: emptyOlsFit(anchors.length),
        };

  const confirmedAnchors = extractConfirmedBearLowAnchors(rows);
  const points: CycleLowsPointResult[] = [];
  let cachedCount = -1;
  let activeFit: OlsFitStats | null = null;

  for (const row of rows) {
    let availableCount = 0;
    for (const anchor of confirmedAnchors) {
      if (anchor.confirmDate <= row.date) {
        availableCount += 1;
      } else {
        break;
      }
    }

    if (availableCount < 2) {
      points.push({ floor: null, gapPct: null, score: null });
      continue;
    }

    if (availableCount !== cachedCount) {
      const subset = confirmedAnchors.slice(0, availableCount);
      activeFit = fitCycleLowsModels(subset).blockHeightOls;
      cachedCount = availableCount;
    }

    if (!isValidBlockHeightRow(row)) {
      points.push({ floor: null, gapPct: null, score: null });
      continue;
    }

    const floor = evaluateCycleLowsFloor(activeFit!, row.blockHeight);
    const gapPct = ((row.priceUsd / floor) - 1) * 100;
    const score = scoreCycleLows(row.priceUsd, floor);

    points.push({ floor, gapPct, score });
  }

  const activeBlockHeightOls =
    confirmedAnchors.length >= 2
      ? cachedCount === confirmedAnchors.length && activeFit !== null
        ? activeFit
        : fitCycleLowsModels(confirmedAnchors).blockHeightOls
      : null;

  return {
    anchors,
    blockHeightOls,
    daysSinceGenesisOls,
    activeBlockHeightOls,
    points,
  };
}
