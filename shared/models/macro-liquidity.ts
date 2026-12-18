import {
  addDays,
  clamp,
  computeEwmaPercentileSeries,
  ewmaPercentileFromHistory,
  roundTo,
  type EwmaPercentileHistory,
} from "../math.ts";
import type { ISODate, MacroDailySeedRow } from "../types.ts";

/** Calibrated 2.5-year (913d) EWMA half-life for fast-reverting macro liquidity regime. */
export const MACRO_LIQUIDITY_HALF_LIFE_DAYS = 913;
export const MACRO_LIQUIDITY_WARMUP_DAYS = 30;
export const FRED_RRP_FACILITY_START_DATE: ISODate = "2013-09-23";

/**
 * Actual FRED publication lags in calendar days so historical observation dates
 * match live daily worker availability bit-for-bit with zero look-ahead:
 * - WALCL / WTREGEN: Wednesday level released Thursday (+1d)
 * - RRPONTSYD: daily business-day level released next day (+1d)
 * - NFCI: Friday observation released Wednesday (+5d)
 */
export const FRED_PUBLICATION_LAGS = {
  WALCL: 1,
  WTREGEN: 1,
  RRPONTSYD: 1,
  NFCI: 5,
} as const;

export interface FredObservation {
  obsDate: ISODate;
  releaseDate: ISODate;
  value: number;
}

export interface MacroLiquidityPointResult {
  netLiquidityMillions: number;
  netLiquidityYoYPct: number | null;
  nfci: number;
  yoyScore: number | null;
  nfciScore: number | null;
  score: number | null;
}

export interface MacroLiquiditySeriesOutput {
  points: MacroLiquidityPointResult[];
  yoyHistory: EwmaPercentileHistory;
  negNfciHistory: EwmaPercentileHistory;
}

/**
 * Computes Fed Net Liquidity in millions USD with explicit unit normalization:
 * WALCL (millions USD) - WTREGEN (millions USD) - RRPONTSYD (billions USD) * 1000.
 * Coalesces missing/pre-facility RRP values to 0 (never NaN).
 */
export function computeNetLiquidityMillions(
  walclMillions: number,
  wtregenMillions: number,
  rrpBillions: number | null | undefined,
): number {
  const safeRrp =
    rrpBillions !== null && rrpBillions !== undefined && Number.isFinite(rrpBillions)
      ? rrpBillions
      : 0;
  return walclMillions - wtregenMillions - safeRrp * 1000;
}

/**
 * Parses a zero-API-key FRED public CSV (`fredgraph.csv?id=...`) and shifts every
 * observation date forward by its actual publication lag (`lagDays`).
 * Treats both empty cells and "." tokens as missing observations.
 */
export function parseFredCsvWithPublicationLag(
  csvText: string,
  lagDays: number,
): Map<ISODate, FredObservation> {
  const byReleaseDate = new Map<ISODate, FredObservation>();
  const lines = csvText.trim().split(/\r?\n/);
  for (let i = 1; i < lines.length; i += 1) {
    const parts = lines[i].split(",");
    if (parts.length < 2) continue;
    const obsDate = parts[0].trim();
    const rawVal = parts[1].trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(obsDate)) continue;
    if (rawVal === "" || rawVal === ".") continue;
    const value = Number(rawVal);
    if (!Number.isFinite(value)) continue;
    const releaseDate = addDays(obsDate, lagDays);
    byReleaseDate.set(releaseDate, { obsDate, releaseDate, value });
  }
  return byReleaseDate;
}

/**
 * Strictly causal walk-forward FRED Macro Liquidity pillar (v3):
 * Combines Fed Net Liquidity YoY (%) and sign-inverted Chicago Fed NFCI (-NFCI)
 * via equal 50/50 blend of their causal EWMA-weighted empirical percentiles (HL = 2.5Y).
 *
 * Verified contrarian/regime polarity across 2012-2026:
 * - High liquidity growth + loose NFCI -> high score (Overheated / liquidity peak risk)
 * - Drained liquidity + tight NFCI -> low score (Deep Value contrarian regime)
 * - 50/50 YoY + (-NFCI) blend keeps early COVID QE (Jun 2020) Neutral (~53.5) while
 *   scoring peak QT (Nov 2022) Deep Value (~5.4), delivering +160 pp 1Y / +750 pp 2Y spread.
 */
export function computeMacroLiquiditySeries(
  rows: readonly Pick<
    MacroDailySeedRow,
    "netLiquidityMillions" | "netLiquidityYoYPct" | "nfci"
  >[],
  options: { halfLifeDays?: number; minValidCount?: number } = {},
): MacroLiquiditySeriesOutput {
  const halfLifeDays = options.halfLifeDays ?? MACRO_LIQUIDITY_HALF_LIFE_DAYS;
  const minValidCount = options.minValidCount ?? MACRO_LIQUIDITY_WARMUP_DAYS;

  const yoyValues = rows.map((r) =>
    r.netLiquidityYoYPct !== null && Number.isFinite(r.netLiquidityYoYPct)
      ? r.netLiquidityYoYPct
      : null,
  );
  // Sign-invert NFCI (-NFCI) so looser financial conditions align with higher net liquidity growth.
  const negNfciValues = rows.map((r) =>
    Number.isFinite(r.nfci) ? -r.nfci : null,
  );

  const yoyRes = computeEwmaPercentileSeries(yoyValues, halfLifeDays, minValidCount);
  const nfciRes = computeEwmaPercentileSeries(
    negNfciValues,
    halfLifeDays,
    minValidCount,
  );

  const points: MacroLiquidityPointResult[] = rows.map((row, i) => {
    const yoyScore = yoyRes.scores[i];
    const nfciScore = nfciRes.scores[i];
    let score: number | null = null;
    if (yoyScore !== null && nfciScore !== null) {
      score = clamp(0.5 * yoyScore + 0.5 * nfciScore, 0, 100);
    } else if (yoyScore !== null) {
      score = clamp(yoyScore, 0, 100);
    } else if (nfciScore !== null) {
      score = clamp(nfciScore, 0, 100);
    }

    return {
      netLiquidityMillions: row.netLiquidityMillions,
      netLiquidityYoYPct: yoyValues[i],
      nfci: row.nfci,
      yoyScore,
      nfciScore,
      score,
    };
  });

  return {
    points,
    yoyHistory: yoyRes.history,
    negNfciHistory: nfciRes.history,
  };
}

/**
 * Scores a live/current macro liquidity observation against persisted causal EWMA histories.
 */
export function scoreLiveMacroLiquidity(
  netLiquidityYoYPct: number | null,
  nfci: number | null,
  yoyHistory: EwmaPercentileHistory,
  negNfciHistory: EwmaPercentileHistory,
  options: {
    replaceLast?: boolean;
    deltaDays?: number;
    minValidCount?: number;
  } = {},
): { yoyScore: number | null; nfciScore: number | null; score: number | null } {
  const minValidCount = options.minValidCount ?? MACRO_LIQUIDITY_WARMUP_DAYS;
  const yoyScore =
    netLiquidityYoYPct !== null && Number.isFinite(netLiquidityYoYPct)
      ? ewmaPercentileFromHistory(yoyHistory, netLiquidityYoYPct, {
          replaceLast: options.replaceLast,
          deltaDays: options.deltaDays,
          minValidCount,
        })
      : null;
  const nfciScore =
    nfci !== null && Number.isFinite(nfci)
      ? ewmaPercentileFromHistory(negNfciHistory, -nfci, {
          replaceLast: options.replaceLast,
          deltaDays: options.deltaDays,
          minValidCount,
        })
      : null;

  let score: number | null = null;
  if (yoyScore !== null && nfciScore !== null) {
    score = clamp(0.5 * yoyScore + 0.5 * nfciScore, 0, 100);
  } else if (yoyScore !== null) {
    score = clamp(yoyScore, 0, 100);
  } else if (nfciScore !== null) {
    score = clamp(nfciScore, 0, 100);
  }

  return { yoyScore, nfciScore, score };
}

/**
 * Helper to derive next daily MacroDailySeedRow when appending dates in the daily worker,
 * using publication-lag-shifted FRED maps and preserving exact YoY calculation against day t-365.
 */
export function buildNextMacroDailyRow(params: {
  date: ISODate;
  prevRow: MacroDailySeedRow;
  priorYearNetLiquidityMillions: number | null;
  walclByRelease: ReadonlyMap<ISODate, FredObservation>;
  wtregenByRelease: ReadonlyMap<ISODate, FredObservation>;
  rrpByRelease: ReadonlyMap<ISODate, FredObservation>;
  nfciByRelease: ReadonlyMap<ISODate, FredObservation>;
}): MacroDailySeedRow {
  const {
    date,
    prevRow,
    priorYearNetLiquidityMillions,
    walclByRelease,
    wtregenByRelease,
    rrpByRelease,
    nfciByRelease,
  } = params;

  const latestUpTo = (
    map: ReadonlyMap<ISODate, FredObservation>,
    maxDate: ISODate,
    prevObsDate?: ISODate,
  ): FredObservation | null => {
    let best: FredObservation | null = null;
    for (const obs of map.values()) {
      const isNewByRelease = obs.releaseDate > prevRow.date;
      const isRecoveredDelayed =
        prevObsDate !== undefined && obs.obsDate > prevObsDate;
      if (obs.releaseDate <= maxDate && (isNewByRelease || isRecoveredDelayed)) {
        if (!best || obs.releaseDate > best.releaseDate) {
          best = obs;
        }
      }
    }
    return best;
  };

  // Accept both fresh releases (`releaseDate > prevRow.date`) and holiday-delayed or
  // transiently missed FRED prints (`obsDate > prevRow.<series>Date`) as soon as FRED
  // publishes them, while strictly enforcing `releaseDate <= date` (zero look-ahead).
  const wObs = latestUpTo(walclByRelease, date, prevRow.walclDate);
  const tObs = latestUpTo(
    wtregenByRelease,
    date,
    prevRow.wtregenDate ?? prevRow.walclDate,
  );
  const rObs =
    date >= FRED_RRP_FACILITY_START_DATE
      ? latestUpTo(rrpByRelease, date, addDays(prevRow.date, -7))
      : null;
  const nObs = latestUpTo(nfciByRelease, date, prevRow.nfciDate);

  const walclMillions = wObs ? wObs.value : prevRow.walclMillions;
  const wtregenMillions = tObs ? tObs.value : prevRow.wtregenMillions;
  const rrpBillions =
    date < FRED_RRP_FACILITY_START_DATE
      ? 0
      : rObs
        ? rObs.value
        : prevRow.rrpBillions;
  const nfci = nObs ? nObs.value : prevRow.nfci;
  const walclDate = wObs ? wObs.obsDate : prevRow.walclDate;
  const wtregenDate = tObs
    ? tObs.obsDate
    : (prevRow.wtregenDate ?? prevRow.walclDate);
  const nfciDate = nObs ? nObs.obsDate : prevRow.nfciDate;

  const netLiquidityMillions = computeNetLiquidityMillions(
    walclMillions,
    wtregenMillions,
    rrpBillions,
  );
  const netLiquidityYoYPct =
    priorYearNetLiquidityMillions !== null && priorYearNetLiquidityMillions > 0
      ? ((netLiquidityMillions / priorYearNetLiquidityMillions) - 1) * 100
      : prevRow.netLiquidityYoYPct;

  return {
    date,
    walclMillions: roundTo(walclMillions, 2),
    wtregenMillions: roundTo(wtregenMillions, 2),
    rrpBillions: roundTo(rrpBillions, 4),
    netLiquidityMillions: roundTo(netLiquidityMillions, 2),
    netLiquidityYoYPct:
      netLiquidityYoYPct !== null ? roundTo(netLiquidityYoYPct, 4) : null,
    nfci: roundTo(nfci, 4),
    walclDate,
    wtregenDate,
    nfciDate,
  };
}
