import {
  ExpandingOls,
  clamp,
  computeEwmaPercentileSeries,
  daysSinceGenesis,
  ewmaPercentileFromHistory,
  fitOls,
  type EwmaPercentileHistory,
} from "../math.ts";
import type {
  BtcDailySeedRow,
  ISODate,
  OlsFitStats,
  StartYearSensitivityFit,
} from "../types.ts";

export const POWER_LAW_WARMUP_DAYS = 30;
export const POWER_LAW_2013_START_DATE: ISODate = "2013-01-01";
/** Require 1 full year of post-2013 observations before activating the 2010+/2013+ geometric blend. */
export const POWER_LAW_2013_WARMUP_DAYS = 365;
/** Calibrated 3.0-year (1,096d) EWMA half-life for slow structural valuation normalization. */
export const VALUATION_EWMA_HALF_LIFE_DAYS = 1096;

export const START_YEAR_SENSITIVITY_YEARS = [
  2010, 2011, 2012, 2013, 2014, 2015, 2016, 2017,
] as const;

export interface PowerLawPointResult {
  fairValue: number;
  gapPct: number;
  logResidual: number;
  score: number;
}

export interface PowerLawSeriesOutput {
  points: PowerLawPointResult[];
  fullHistoryFit: OlsFitStats;
  post2013Fit: OlsFitStats | null;
  startYearSensitivity: StartYearSensitivityFit[];
  residualHistory: EwmaPercentileHistory;
}

export function evaluatePowerLaw(fit: OlsFitStats, date: ISODate): number {
  const days = daysSinceGenesis(date);
  return 10 ** (fit.intercept + fit.slope * Math.log10(days));
}

/**
 * Evaluates the start-year-blended Power Law fair value:
 * geometric mean of 2010+ and 2013+ OLS fits when the 2013+ fit has >= 365 samples,
 * otherwise falls back causally to the 2010+ full-history OLS fit.
 */
export function evaluateBlendedPowerLaw(
  fullFit: OlsFitStats,
  post2013Fit: OlsFitStats | null,
  date: ISODate,
): number {
  const days = daysSinceGenesis(date);
  const x = Math.log10(days);
  const logFair10 = fullFit.intercept + fullFit.slope * x;
  if (post2013Fit && post2013Fit.sampleCount >= POWER_LAW_2013_WARMUP_DAYS) {
    const logFair13 = post2013Fit.intercept + post2013Fit.slope * x;
    return 10 ** (0.5 * (logFair10 + logFair13));
  }
  return 10 ** logFair10;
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
 * Strictly causal walk-forward start-year-blended Power Law evaluator (v3).
 * Each day t fits expanding OLS on 2010+ (and 2013+ once >= 365 post-2013 days exist),
 * takes their geometric blend as fair value, and scores log10(P_t / fair_t) via
 * causal EWMA-weighted empirical percentile (HL = 3.0Y, zero look-ahead).
 */
export function computePowerLawSeries(
  rows: readonly Pick<BtcDailySeedRow, "date" | "priceUsd">[],
  options: { halfLifeDays?: number } = {},
): PowerLawSeriesOutput {
  if (rows.length < 2) {
    throw new Error("computePowerLawSeries requires at least 2 daily rows");
  }
  const halfLifeDays = options.halfLifeDays ?? VALUATION_EWMA_HALF_LIFE_DAYS;

  const expanding2010 = new ExpandingOls();
  const expanding2013 = new ExpandingOls();
  const allX: number[] = [];
  const allY: number[] = [];
  const post2013X: number[] = [];
  const post2013Y: number[] = [];

  const fairValues = new Array<number>(rows.length);
  const gapPcts = new Array<number>(rows.length);
  const logResiduals = new Array<number | null>(rows.length).fill(null);

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!Number.isFinite(row.priceUsd) || row.priceUsd <= 0) {
      throw new Error(`Invalid BTC price at ${row.date}: ${row.priceUsd}`);
    }
    const x = Math.log10(daysSinceGenesis(row.date));
    const y = Math.log10(row.priceUsd);
    allX.push(x);
    allY.push(y);
    expanding2010.add(x, y);

    if (row.date >= POWER_LAW_2013_START_DATE) {
      post2013X.push(x);
      post2013Y.push(y);
      expanding2013.add(x, y);
    }

    if (i < POWER_LAW_WARMUP_DAYS) {
      fairValues[i] = row.priceUsd;
      gapPcts[i] = 0;
      continue;
    }

    const fit10 = expanding2010.fit();
    const logFair10 = fit10.intercept + fit10.slope * x;
    let logFair = logFair10;
    if (expanding2013.count >= POWER_LAW_2013_WARMUP_DAYS) {
      const fit13 = expanding2013.fit();
      const logFair13 = fit13.intercept + fit13.slope * x;
      logFair = 0.5 * (logFair10 + logFair13);
    }

    const fairValue = 10 ** logFair;
    const logResidual = y - logFair;
    fairValues[i] = fairValue;
    gapPcts[i] = ((row.priceUsd / fairValue) - 1) * 100;
    logResiduals[i] = logResidual;
  }

  const { scores, history: residualHistory } = computeEwmaPercentileSeries(
    logResiduals,
    halfLifeDays,
    1,
  );

  const points: PowerLawPointResult[] = new Array(rows.length);
  for (let i = 0; i < rows.length; i += 1) {
    const rawScore = scores[i];
    points[i] = {
      fairValue: fairValues[i],
      gapPct: gapPcts[i],
      logResidual: logResiduals[i] ?? 0,
      score: rawScore !== null ? clamp(rawScore, 0, 100) : 50,
    };
  }

  const fullHistoryFit = fitOls(allX, allY);
  const post2013Fit =
    post2013X.length >= 2 ? fitOls(post2013X, post2013Y) : null;
  const latestDate = rows[rows.length - 1].date;
  const startYearSensitivity = computeStartYearSensitivity(rows, latestDate);

  return {
    points,
    fullHistoryFit,
    post2013Fit,
    startYearSensitivity,
    residualHistory,
  };
}

export function scoreLivePowerLaw(
  liveSpot: number,
  liveDate: ISODate,
  fullFit: OlsFitStats,
  post2013Fit: OlsFitStats | null,
  residualHistory: EwmaPercentileHistory,
  options: { replaceLast?: boolean; deltaDays?: number } = {},
): PowerLawPointResult {
  if (!Number.isFinite(liveSpot) || liveSpot <= 0) {
    throw new Error(`Invalid live BTC spot price: ${liveSpot}`);
  }
  const fairValue = evaluateBlendedPowerLaw(fullFit, post2013Fit, liveDate);
  const logResidual = Math.log10(liveSpot / fairValue);
  const rawScore = ewmaPercentileFromHistory(residualHistory, logResidual, {
    replaceLast: options.replaceLast,
    deltaDays: options.deltaDays,
    minValidCount: 1,
  });
  const score = rawScore !== null ? clamp(rawScore, 0, 100) : 50;
  const gapPct = ((liveSpot / fairValue) - 1) * 100;
  return {
    fairValue,
    gapPct,
    logResidual,
    score,
  };
}
