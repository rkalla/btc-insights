import { addDays, clamp, decimalYear, diffDays } from "../math.ts";
import { evaluateCycleLowsFloor } from "./cycle-lows.ts";
import { evaluateLogLogPeak } from "./log-log-peaks.ts";
import { evaluateBlendedPowerLaw } from "./power-law.ts";
import type {
  BtcDailySeedRow,
  ISODate,
  OlsFitStats,
  ProjectionPoint,
  VolatilityDecayPoint,
} from "../types.ts";

export const LINEAR_CHANNEL_CONFIG = {
  highOriginYear: 2018.0,
  highBaseUsd: 20_000,
  highSlopePerYear: 13_333,
  lowOriginYear: 2022.88,
  lowBaseUsd: 15_500,
  lowSlopePerYear: 3_140,
  /**
   * Arithmetic channel growth from 2030 ($179,996) to 2040 ($313,326) is ~5.70% CAGR,
   * while ceiling-to-floor spread implies ~77-80% crashes (increasingly unrealistic as vol compresses).
   */
  implied2030sCagrPct:
    ((Math.pow(
      (20_000 + 13_333 * (2040 - 2018.0)) /
        (20_000 + 13_333 * (2030 - 2018.0)),
      0.1,
    ) -
      1) *
      100),
} as const;

const SEMI_LOG_ANCHOR_DATE: ISODate = "2025-10-20"; // Exact 2025.8 decimal year (day 292/365); Oct 2025 intraday ATH reference ($126,200)

export const SEMI_LOG_CONFIG = {
  anchorDate: SEMI_LOG_ANCHOR_DATE,
  anchorYear: decimalYear(SEMI_LOG_ANCHOR_DATE), // exact 2025.8
  anchorPrice: 126_200,
  annualRate: 0.238,
  cagrPct: (Math.exp(0.238) - 1) * 100, // ~26.87%
} as const;

export const VOL_DRAWDOWN_MULTIPLIER = 1.25;
export const VOL_COMPRESSED_DRAWDOWN_MIN = 0.25;
export const VOL_COMPRESSED_DRAWDOWN_MAX = 0.72;

export interface LinearChannelValues {
  ceiling: number | null;
  floor: number | null;
}

export function evaluateLinearChannel(date: ISODate): LinearChannelValues {
  const t = decimalYear(date);
  if (t < LINEAR_CHANNEL_CONFIG.highOriginYear) {
    return { ceiling: null, floor: null };
  }
  const ceiling =
    LINEAR_CHANNEL_CONFIG.highBaseUsd +
    LINEAR_CHANNEL_CONFIG.highSlopePerYear *
      (t - LINEAR_CHANNEL_CONFIG.highOriginYear);
  const rawFloor =
    LINEAR_CHANNEL_CONFIG.lowBaseUsd +
    LINEAR_CHANNEL_CONFIG.lowSlopePerYear *
      (t - LINEAR_CHANNEL_CONFIG.lowOriginYear);
  const floor = t >= 2019 ? Math.max(100, rawFloor) : null;
  return { ceiling, floor };
}

export function evaluateSemiLogCagr(date: ISODate): number {
  const t = decimalYear(date);
  return (
    SEMI_LOG_CONFIG.anchorPrice *
    Math.exp(SEMI_LOG_CONFIG.annualRate * (t - SEMI_LOG_CONFIG.anchorYear))
  );
}

/**
 * 3 forward annualized volatility decay curves anchored to ~50% in 2026:
 * 1. Raw Exponential: 155% * (1 - 0.073)^(t - 2011)
 * 2. Asymptotic 15% Gold Floor (Base Case): 15% + 35% * 0.912^(t - 2026)
 * 3. Power-Law Decay (Upper Bound): 224% * (t - 2009)^(-0.53)
 */
export function evaluateVolatilityDecayAtYear(yearFraction: number): {
  rawExponential: number;
  asymptoticGoldFloor: number;
  powerLawDecay: number;
} {
  return {
    rawExponential: 155 * Math.pow(1 - 0.073, yearFraction - 2011),
    asymptoticGoldFloor: 15 + 35 * Math.pow(0.912, yearFraction - 2026),
    powerLawDecay: 224 * Math.pow(Math.max(1, yearFraction - 2009), -0.53),
  };
}

export function buildVolatilityDecaySeries(
  startYear = 2026,
  endYear = 2040,
): VolatilityDecayPoint[] {
  const points: VolatilityDecayPoint[] = [];
  for (let year = startYear; year <= endYear; year += 1) {
    const vals = evaluateVolatilityDecayAtYear(year);
    points.push({
      year,
      date: `${year}-01-01`,
      rawExponential: vals.rawExponential,
      asymptoticGoldFloor: vals.asymptoticGoldFloor,
      powerLawDecay: vals.powerLawDecay,
    });
  }
  return points;
}

export interface RealizedVolatilitySeries {
  vol90: Array<number | null>;
  vol365: Array<number | null>;
}

/**
 * Computes rolling 90-day and 365-day annualized realized volatility (%)
 * using daily log returns and sample standard deviation * sqrt(365) * 100.
 */
export function computeRealizedVolatilitySeries(
  rows: readonly Pick<BtcDailySeedRow, "priceUsd">[],
): RealizedVolatilitySeries {
  const n = rows.length;
  const logReturns = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i += 1) {
    logReturns[i] = Math.log(rows[i].priceUsd / rows[i - 1].priceUsd);
  }

  const computeRolling = (win: number): Array<number | null> => {
    const out = new Array<number | null>(n).fill(null);
    let sum = 0;
    let sumSq = 0;

    for (let i = 1; i < n; i += 1) {
      const r = logReturns[i];
      sum += r;
      sumSq += r * r;

      if (i > win) {
        const old = logReturns[i - win];
        sum -= old;
        sumSq -= old * old;
      }

      if (i >= win) {
        const mean = sum / win;
        const ss = Math.max(0, sumSq - win * mean * mean);
        const variance = ss / (win - 1);
        out[i] = Math.sqrt(variance) * Math.sqrt(365) * 100;
      }
    }

    return out;
  };

  return {
    vol90: computeRolling(90),
    vol365: computeRolling(365),
  };
}

/**
 * Generates monthly 2027-01-01 through 2040-12-01 projection points (168 months)
 * combining all structural & forward corridor models.
 */
export function evaluateVolCompressedCorridor(
  logLogPeakFit: OlsFitStats,
  date: ISODate,
): { high: number; low: number } {
  const logLogPeak = evaluateLogLogPeak(logLogPeakFit, date);
  const t = decimalYear(date);
  const volDecay = evaluateVolatilityDecayAtYear(t);
  const blendedVolPct =
    0.5 * (volDecay.asymptoticGoldFloor + volDecay.powerLawDecay);
  const compressedDrawdown = clamp(
    (VOL_DRAWDOWN_MULTIPLIER * blendedVolPct) / 100,
    VOL_COMPRESSED_DRAWDOWN_MIN,
    VOL_COMPRESSED_DRAWDOWN_MAX,
  );
  const priorYearPeak = evaluateLogLogPeak(
    logLogPeakFit,
    addDays(date, -365),
  );
  return {
    high: logLogPeak,
    low: priorYearPeak * (1 - compressedDrawdown),
  };
}

export function buildProjections2027To2040(params: {
  latestDate: ISODate;
  latestBlockHeight: number;
  powerLawFit: OlsFitStats;
  powerLawPost2013Fit?: OlsFitStats | null;
  cycleLowsBlockFit: OlsFitStats;
  logLogPeakFit: OlsFitStats;
  troughMultiplier: number;
}): ProjectionPoint[] {
  const points: ProjectionPoint[] = [];

  for (let year = 2027; year <= 2040; year += 1) {
    for (let month = 1; month <= 12; month += 1) {
      const date: ISODate = `${year}-${String(month).padStart(2, "0")}-01`;
      const daysDelta = diffDays(date, params.latestDate);
      const blockHeightEstimate = Math.max(
        1,
        params.latestBlockHeight + daysDelta * 144,
      );

      const powerLawFair = evaluateBlendedPowerLaw(
        params.powerLawFit,
        params.powerLawPost2013Fit ?? null,
        date,
      );
      const cycleLowsFloor = evaluateCycleLowsFloor(
        params.cycleLowsBlockFit,
        blockHeightEstimate,
      );
      const logLogPeak = evaluateLogLogPeak(params.logLogPeakFit, date);
      const logLogTrough = logLogPeak * params.troughMultiplier;
      const linear = evaluateLinearChannel(date);
      const semiLogCagr = evaluateSemiLogCagr(date);
      const volCorridor = evaluateVolCompressedCorridor(
        params.logLogPeakFit,
        date,
      );

      points.push({
        date,
        blockHeightEstimate,
        powerLawFair,
        cycleLowsFloor,
        logLogPeak,
        logLogTrough,
        linearCeiling: linear.ceiling ?? 0,
        linearFloor: linear.floor ?? 0,
        semiLogCagr,
        volCorridorHigh: volCorridor.high,
        volCorridorLow: volCorridor.low,
      });
    }
  }

  return points;
}
