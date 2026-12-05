import {
  ExpandingOls,
  SortedSeries,
  clamp,
  daysSinceGenesis,
  fitOls,
} from "../math.ts";
import type {
  BtcDailySeedRow,
  ISODate,
  OlsFitStats,
  StartYearSensitivityFit,
} from "../types.ts";

export interface PowerLawPointResult {
  fairValue: number;
  gapPct: number;
  logResidual: number;
  score: number;
}

export interface PowerLawSeriesOutput {
  points: PowerLawPointResult[];
  fullHistoryFit: OlsFitStats;
  startYearSensitivity: StartYearSensitivityFit[];
  sortedResiduals: number[];
}

export const POWER_LAW_WARMUP_DAYS = 30;
export const START_YEAR_SENSITIVITY_YEARS = [
  2010, 2011, 2012, 2013, 2014, 2015, 2016, 2017,
] as const;

export function evaluatePowerLaw(fit: OlsFitStats, date: ISODate): number {
  const days = daysSinceGenesis(date);
  return 10 ** (fit.intercept + fit.slope * Math.log10(days));
}

export function computeStartYearSensitivity(
  rows: readonly Pick<BtcDailySeedRow, "date" | "priceUsd">[],
  latestDate: ISODate,
  startYears: readonly number[] = START_YEAR_SENSITIVITY_YEARS,
): StartYearSensitivityFit[] {
  const results: StartYearSensitivityFit[] = [];
  for (const year of startYears) {
    const startCutoff = `${year}-01-01`;
    const xs: number[] = [];
    const ys: number[] = [];
    for (const row of rows) {
      if (row.date < startCutoff || row.priceUsd <= 0) continue;
      xs.push(Math.log10(daysSinceGenesis(row.date)));
      ys.push(Math.log10(row.priceUsd));
    }
    if (xs.length < 2) continue;
    const fit = fitOls(xs, ys);
    results.push({
      ...fit,
      startYear: year,
      currentFairValue: evaluatePowerLaw(fit, latestDate),
    });
  }
  return results;
}

/**
 * Walk-forward Full-History Power Law evaluator with zero look-ahead bias.
 * Each day t fits OLS exclusively on days 0..t and ranks log10(P_t / fair_t)
 * against residuals observed through day t.
 */
export function computePowerLawSeries(
  rows: readonly Pick<BtcDailySeedRow, "date" | "priceUsd">[],
): PowerLawSeriesOutput {
  if (rows.length < 2) {
    throw new Error("computePowerLawSeries requires at least 2 daily rows");
  }

  const expanding = new ExpandingOls();
  const residuals = new SortedSeries();
  const points: PowerLawPointResult[] = [];
  const allX: number[] = [];
  const allY: number[] = [];

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const x = Math.log10(daysSinceGenesis(row.date));
    const y = Math.log10(row.priceUsd);
    allX.push(x);
    allY.push(y);
    expanding.add(x, y);

    if (i < POWER_LAW_WARMUP_DAYS) {
      residuals.insert(0);
      points.push({
        fairValue: row.priceUsd,
        gapPct: 0,
        logResidual: 0,
        score: 50,
      });
      continue;
    }

    const fit = expanding.fit();
    const fairValue = 10 ** (fit.intercept + fit.slope * x);
    const logResidual = Math.log10(row.priceUsd / fairValue);
    residuals.insert(logResidual);
    const score = clamp(residuals.percentileRank(logResidual), 0, 100);
    const gapPct = ((row.priceUsd / fairValue) - 1) * 100;

    points.push({
      fairValue,
      gapPct,
      logResidual,
      score,
    });
  }

  const fullHistoryFit = fitOls(allX, allY);
  const latestDate = rows[rows.length - 1].date;
  const startYearSensitivity = computeStartYearSensitivity(rows, latestDate);

  return {
    points,
    fullHistoryFit,
    startYearSensitivity,
    sortedResiduals: [...residuals.values()],
  };
}

function percentileFromSorted(sorted: readonly number[], value: number): number {
  const n = sorted.length;
  if (n === 0) return 50;
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  const less = lo;
  let uLo = less;
  let uHi = n;
  while (uLo < uHi) {
    const mid = (uLo + uHi) >>> 1;
    if (sorted[mid] <= value) uLo = mid + 1;
    else uHi = mid;
  }
  const equal = uLo - less;
  return clamp(((less + 0.5 * equal) / n) * 100, 0, 100);
}

export function scoreLivePowerLaw(
  liveSpot: number,
  liveDate: ISODate,
  fit: OlsFitStats,
  sortedResiduals: readonly number[],
): PowerLawPointResult {
  const fairValue = evaluatePowerLaw(fit, liveDate);
  const logResidual = Math.log10(liveSpot / fairValue);
  const score = percentileFromSorted(sortedResiduals, logResidual);
  const gapPct = ((liveSpot / fairValue) - 1) * 100;
  return {
    fairValue,
    gapPct,
    logResidual,
    score,
  };
}
