import { clamp, daysSinceGenesis, fitOls } from "../math.ts";
import type {
  BtcDailySeedRow,
  ForwardPeakTarget,
  ISODate,
  OlsFitStats,
} from "../types.ts";
import { extractConfirmedBearLowPriceAnchors } from "./cycle-lows.ts";

interface PeakWindowSpec {
  label: string;
  startDate: ISODate;
  endDate: ISODate;
}

export const INSTITUTIONAL_PEAK_WINDOWS: readonly PeakWindowSpec[] = [
  { label: "Cycle 2 Peak (Dec 2017)", startDate: "2017-01-01", endDate: "2018-03-01" },
  { label: "Cycle 3 Peak (Nov 2021)", startDate: "2021-01-01", endDate: "2022-01-01" },
  { label: "Cycle 4 Peak (Oct 2025)", startDate: "2024-01-01", endDate: "2026-01-01" },
];

/**
 * Post-peak drawdown threshold (-40% off the window peak) required in addition
 * to window closure before admitting a cycle peak anchor into the walk-forward
 * historical series.
 */
export const PEAK_CONFIRM_DRAWDOWN_MULTIPLIER = 0.6;

/**
 * Transparent pre-confirmation fallback trough multiplier (0.20 = -80% below peak curve)
 * used only if no post-2017 bear low has been causally confirmed yet (or as a UI fallback
 * if models.json lacks a valid multiplier). Never hardcodes an ex-post fitted ratio.
 */
export const PRE_CONFIRMATION_TROUGH_MULTIPLIER = 0.2;

const POST_2017_BEAR_CUTOFF: ISODate = "2018-01-01";
const TROUGH_MULTIPLIER_MIN = 0.12;
const TROUGH_MULTIPLIER_MAX = 0.45;

export interface PeakAnchor {
  label: string;
  date: ISODate;
  confirmDate?: ISODate;
  price: number;
  daysSinceGenesis: number;
}

export interface CausalPeakAnchor extends PeakAnchor {
  confirmDate: ISODate;
}

export interface LogLogPeaksPointResult {
  peak: number | null;
  trough: number | null;
  gapPct: number | null;
  score: number | null;
}

export interface LogLogPeaksSeriesOutput {
  anchors: PeakAnchor[];
  peakOls: OlsFitStats;
  troughMultiplier: number;
  /** Strictly causal walk-forward peak OLS active on the latest row (`null` when < 2 peaks are confirmed). */
  activePeakOls: OlsFitStats | null;
  /** Strictly causal walk-forward trough multiplier paired with `activePeakOls`. */
  activeTroughMultiplier: number;
  cycleTargets: ForwardPeakTarget[];
  points: LogLogPeaksPointResult[];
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
 * Resolves the strictly causal confirmation date for a finalized cycle peak window.
 * A window peak is confirmed on `max(spec.endDate, firstDrawdownDate)` where:
 *   1. The dataset extends through `spec.endDate` (so the window max cannot change), and
 *   2. Spot has subsequently drawn down >= 40% (`<= 0.60 * peakPrice`) from the peak.
 * Returns `null` if either condition has not yet occurred in `rows`.
 */
function resolvePeakConfirmDate(
  rows: readonly Pick<BtcDailySeedRow, "date" | "priceUsd">[],
  spec: PeakWindowSpec,
  peakRow: Pick<BtcDailySeedRow, "date" | "priceUsd">,
  lastRowDate: ISODate,
): ISODate | null {
  if (lastRowDate < spec.endDate || !isValidPriceRow(peakRow)) return null;
  const threshold = peakRow.priceUsd * PEAK_CONFIRM_DRAWDOWN_MULTIPLIER;
  let drawdownDate: ISODate | null = null;
  for (const row of rows) {
    if (!isValidPriceRow(row) || row.date <= peakRow.date) continue;
    if (row.priceUsd <= threshold) {
      if (drawdownDate === null || row.date < drawdownDate) {
        drawdownDate = row.date;
      }
    }
  }
  if (!drawdownDate) return null;
  return drawdownDate > spec.endDate ? drawdownDate : spec.endDate;
}

/**
 * Extracts causally confirmed institutional peak anchors sorted by `confirmDate`.
 * Strictly prefix-invariant and order-independent.
 */
export function extractConfirmedPeakAnchors(
  rows: readonly Pick<BtcDailySeedRow, "date" | "priceUsd">[],
): CausalPeakAnchor[] {
  const lastRowDate = getMaxValidDate(rows);
  if (!lastRowDate) return [];
  const confirmed: CausalPeakAnchor[] = [];

  for (const spec of INSTITUTIONAL_PEAK_WINDOWS) {
    if (lastRowDate < spec.endDate) continue;
    let best: (typeof rows)[number] | null = null;
    for (const row of rows) {
      if (!isValidPriceRow(row)) continue;
      if (row.date < spec.startDate || row.date > spec.endDate) continue;
      if (
        !best ||
        row.priceUsd > best.priceUsd ||
        (row.priceUsd === best.priceUsd && row.date < best.date)
      ) {
        best = row;
      }
    }
    if (!best) continue;
    const confirmDate = resolvePeakConfirmDate(rows, spec, best, lastRowDate);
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
 * Extracts full-sample institutional peak anchors for latest/forward `models.json` display.
 * Walk-forward scoring uses `extractConfirmedPeakAnchors` exclusively.
 */
export function extractPeakAnchors(
  rows: readonly Pick<BtcDailySeedRow, "date" | "priceUsd">[],
): PeakAnchor[] {
  const lastRowDate = getMaxValidDate(rows);
  if (!lastRowDate) return [];
  const anchors: PeakAnchor[] = [];
  for (const spec of INSTITUTIONAL_PEAK_WINDOWS) {
    let best: (typeof rows)[number] | null = null;
    for (const row of rows) {
      if (!isValidPriceRow(row)) continue;
      if (row.date < spec.startDate || row.date > spec.endDate) continue;
      if (
        !best ||
        row.priceUsd > best.priceUsd ||
        (row.priceUsd === best.priceUsd && row.date < best.date)
      ) {
        best = row;
      }
    }
    if (best) {
      const confirmDate = resolvePeakConfirmDate(rows, spec, best, lastRowDate);
      anchors.push({
        label: spec.label,
        date: best.date,
        ...(confirmDate ? { confirmDate } : {}),
        price: best.priceUsd,
        daysSinceGenesis: daysSinceGenesis(best.date),
      });
    }
  }
  return anchors;
}

export function evaluateLogLogPeak(peakOls: OlsFitStats, date: ISODate): number {
  const days = daysSinceGenesis(date);
  return 10 ** (peakOls.intercept + peakOls.slope * Math.log10(days));
}

function troughMultiplierFromLow(
  lowPrice: number,
  lowDate: ISODate,
  peakOls: OlsFitStats,
): number {
  if (
    peakOls.sampleCount < 2 ||
    !Number.isFinite(peakOls.intercept) ||
    !Number.isFinite(peakOls.slope) ||
    !Number.isFinite(lowPrice) ||
    lowPrice <= 0
  ) {
    return PRE_CONFIRMATION_TROUGH_MULTIPLIER;
  }
  const peakAtLow = evaluateLogLogPeak(peakOls, lowDate);
  if (peakAtLow <= 0 || !Number.isFinite(peakAtLow)) {
    return PRE_CONFIRMATION_TROUGH_MULTIPLIER;
  }
  return clamp(lowPrice / peakAtLow, TROUGH_MULTIPLIER_MIN, TROUGH_MULTIPLIER_MAX);
}

/**
 * Computes the parallel trough multiplier causally using only post-2017 bear lows
 * confirmed on or before `asOfDate` (defaulting to the latest valid row date).
 * Falls back to `PRE_CONFIRMATION_TROUGH_MULTIPLIER` (0.20) when `peakOls` has fewer
 * than 2 samples or no post-2017 bear low has been confirmed yet.
 */
export function computeTroughMultiplier(
  rows: readonly Pick<BtcDailySeedRow, "date" | "priceUsd">[],
  peakOls: OlsFitStats,
  asOfDate?: ISODate,
): number {
  if (peakOls.sampleCount < 2) return PRE_CONFIRMATION_TROUGH_MULTIPLIER;
  const maxDate = getMaxValidDate(rows);
  if (!maxDate) return PRE_CONFIRMATION_TROUGH_MULTIPLIER;
  const cutoffDate = asOfDate ?? maxDate;
  const confirmedPost2017Lows = extractConfirmedBearLowPriceAnchors(rows).filter(
    (a) => a.date >= POST_2017_BEAR_CUTOFF && a.confirmDate <= cutoffDate,
  );
  if (confirmedPost2017Lows.length === 0) {
    return PRE_CONFIRMATION_TROUGH_MULTIPLIER;
  }
  const latestLow = confirmedPost2017Lows[confirmedPost2017Lows.length - 1];
  return troughMultiplierFromLow(latestLow.price, latestLow.date, peakOls);
}

export function scoreLogLogPeaks(
  price: number,
  peak: number,
  trough: number,
): number {
  const logPeak = Math.log10(Math.max(1e-9, peak));
  const logTrough = Math.log10(Math.max(1e-9, trough));
  const logPrice = Math.log10(Math.max(1e-9, price));
  const span = logPeak - logTrough;
  if (span <= 0) return 50;
  return clamp(((logPrice - logTrough) / span) * 100, 0, 100);
}

export function buildForwardPeakTargets(
  peakOls: OlsFitStats,
): ForwardPeakTarget[] {
  // Industry halving-epoch numbering: Cycle 5 (2028-2032), Cycle 6 (2032-2036), Cycle 7 (2036-2040).
  const cycles: Array<{ cycle: number; year: number }> = [
    { cycle: 5, year: 2029 },
    { cycle: 6, year: 2033 },
    { cycle: 7, year: 2037 },
  ];
  return cycles.map(({ cycle, year }) => {
    const lowEstimate = evaluateLogLogPeak(peakOls, `${year}-01-15`);
    const midEstimate = evaluateLogLogPeak(peakOls, `${year}-07-15`);
    const highEstimate = evaluateLogLogPeak(peakOls, `${year}-11-15`);
    return {
      cycle,
      year,
      date: `${year}-07-15`,
      lowEstimate,
      highEstimate,
      midEstimate,
    };
  });
}

/**
 * Strictly causal walk-forward Post-2017 Diminishing-Return Log-Log Model (P ∝ days^~2.96–2.98).
 * Historical walk-forward `points` admit each peak anchor only on `row.date >= confirmDate`
 * (window closed AND >= 40% post-peak drawdown), and compute `troughMultiplier` on each day t
 * using only post-2017 bear lows confirmed on or before day t against the active peak OLS.
 * Guarantees bit-exact prefix invariance.
 */
export function computeLogLogPeaksSeries(
  rows: readonly Pick<BtcDailySeedRow, "date" | "priceUsd">[],
): LogLogPeaksSeriesOutput {
  const anchors = extractPeakAnchors(rows);
  let peakOls: OlsFitStats;
  let troughMultiplier: number;
  let cycleTargets: ForwardPeakTarget[];

  if (anchors.length >= 2) {
    peakOls = fitOls(
      anchors.map((a) => Math.log10(a.daysSinceGenesis)),
      anchors.map((a) => Math.log10(a.price)),
    );
    troughMultiplier = computeTroughMultiplier(rows, peakOls);
    cycleTargets = buildForwardPeakTargets(peakOls);
  } else {
    peakOls = emptyOlsFit(anchors.length);
    troughMultiplier = PRE_CONFIRMATION_TROUGH_MULTIPLIER;
    cycleTargets = [];
  }

  const confirmedPeaks = extractConfirmedPeakAnchors(rows);
  const confirmedPost2017Lows = extractConfirmedBearLowPriceAnchors(rows).filter(
    (a) => a.date >= POST_2017_BEAR_CUTOFF,
  );

  const points: LogLogPeaksPointResult[] = [];
  let cachedPeakCount = -1;
  let cachedBearLowCount = -1;
  let activeFit: OlsFitStats | null = null;
  let activeTroughMult = PRE_CONFIRMATION_TROUGH_MULTIPLIER;

  for (const row of rows) {
    let availablePeakCount = 0;
    for (const anchor of confirmedPeaks) {
      if (anchor.confirmDate <= row.date) {
        availablePeakCount += 1;
      } else {
        break;
      }
    }

    if (availablePeakCount < 2) {
      points.push({ peak: null, trough: null, gapPct: null, score: null });
      continue;
    }

    let availableBearLowCount = 0;
    for (const low of confirmedPost2017Lows) {
      if (low.confirmDate <= row.date) {
        availableBearLowCount += 1;
      } else {
        break;
      }
    }

    if (availablePeakCount !== cachedPeakCount) {
      const subset = confirmedPeaks.slice(0, availablePeakCount);
      activeFit = fitOls(
        subset.map((a) => Math.log10(a.daysSinceGenesis)),
        subset.map((a) => Math.log10(a.price)),
      );
      cachedPeakCount = availablePeakCount;
      // Re-evaluate troughMultiplier whenever the active peak curve updates.
      cachedBearLowCount = -1;
    }

    if (availableBearLowCount !== cachedBearLowCount) {
      if (availableBearLowCount > 0) {
        const latestLow = confirmedPost2017Lows[availableBearLowCount - 1];
        activeTroughMult = troughMultiplierFromLow(
          latestLow.price,
          latestLow.date,
          activeFit!,
        );
      } else {
        activeTroughMult = PRE_CONFIRMATION_TROUGH_MULTIPLIER;
      }
      cachedBearLowCount = availableBearLowCount;
    }

    if (!isValidPriceRow(row)) {
      points.push({ peak: null, trough: null, gapPct: null, score: null });
      continue;
    }

    const peak = evaluateLogLogPeak(activeFit!, row.date);
    const trough = peak * activeTroughMult;
    const gapPct = ((row.priceUsd / peak) - 1) * 100;
    const score = scoreLogLogPeaks(row.priceUsd, peak, trough);

    points.push({ peak, trough, gapPct, score });
  }

  const activePeakOls =
    confirmedPeaks.length >= 2
      ? cachedPeakCount === confirmedPeaks.length && activeFit !== null
        ? activeFit
        : fitOls(
            confirmedPeaks.map((a) => Math.log10(a.daysSinceGenesis)),
            confirmedPeaks.map((a) => Math.log10(a.price)),
          )
      : null;

  const activeTroughMultiplier =
    activePeakOls !== null && confirmedPost2017Lows.length > 0
      ? troughMultiplierFromLow(
          confirmedPost2017Lows[confirmedPost2017Lows.length - 1].price,
          confirmedPost2017Lows[confirmedPost2017Lows.length - 1].date,
          activePeakOls,
        )
      : PRE_CONFIRMATION_TROUGH_MULTIPLIER;

  return {
    anchors,
    peakOls,
    troughMultiplier,
    activePeakOls,
    activeTroughMultiplier,
    cycleTargets,
    points,
  };
}
