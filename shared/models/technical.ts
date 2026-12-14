import {
  clamp,
  computeEwmaPercentileSeries,
  ewmaPercentileFromHistory,
  type EwmaPercentileHistory,
} from "../math.ts";
import type { BtcDailySeedRow } from "../types.ts";
import { VALUATION_EWMA_HALF_LIFE_DAYS } from "./power-law.ts";

export const SMA_200D_WINDOW = 200;
export const SMA_200W_WINDOW = 1400;
export const SMA_200W_EWMA_WARMUP_DAYS = 30;

export interface TechnicalPointResult {
  sma200d: number | null;
  sma200w: number | null;
  mayerMultiple: number | null;
  sma200wRatio: number | null;
  score: number | null;
}

export interface TechnicalSeriesOutput {
  points: TechnicalPointResult[];
  sma200wHistory: EwmaPercentileHistory;
}

/**
 * Strictly causal walk-forward 200-Week SMA macro floor evaluator (v3).
 * Removes the inverted 200D Mayer blend from composite voting while retaining
 * `sma200d` and `mayerMultiple` as non-voting chart/telemetry metadata.
 * Scores `Price / SMA_1400d` via causal EWMA-weighted empirical percentile (HL = 3.0Y).
 */
export function computeTechnicalSeries(
  rows: readonly Pick<BtcDailySeedRow, "priceUsd">[],
  options: { halfLifeDays?: number; minValidCount?: number } = {},
): TechnicalSeriesOutput {
  const halfLifeDays = options.halfLifeDays ?? VALUATION_EWMA_HALF_LIFE_DAYS;
  const minValidCount = options.minValidCount ?? SMA_200W_EWMA_WARMUP_DAYS;

  const sma200dVals = new Array<number | null>(rows.length).fill(null);
  const sma200wVals = new Array<number | null>(rows.length).fill(null);
  const mayerVals = new Array<number | null>(rows.length).fill(null);
  const sma200wRatios = new Array<number | null>(rows.length).fill(null);

  for (let i = 0; i < rows.length; i += 1) {
    const price = rows[i].priceUsd;

    // Exact direct window sums eliminate cumulative IEEE-754 drift across ~6,000 days
    // and guarantee bit-exact parity with scoreLiveTechnical.
    if (i >= SMA_200D_WINDOW - 1) {
      let sum200d = 0;
      for (let j = i - SMA_200D_WINDOW + 1; j <= i; j += 1) {
        sum200d += rows[j].priceUsd;
      }
      const sma200d = sum200d / SMA_200D_WINDOW;
      sma200dVals[i] = sma200d;
      mayerVals[i] = sma200d > 0 ? price / sma200d : null;
    }

    if (i >= SMA_200W_WINDOW - 1) {
      let sum200w = 0;
      for (let j = i - SMA_200W_WINDOW + 1; j <= i; j += 1) {
        sum200w += rows[j].priceUsd;
      }
      const sma200w = sum200w / SMA_200W_WINDOW;
      sma200wVals[i] = sma200w;
      sma200wRatios[i] = sma200w > 0 ? price / sma200w : null;
    }
  }

  const { scores, history: sma200wHistory } = computeEwmaPercentileSeries(
    sma200wRatios,
    halfLifeDays,
    minValidCount,
  );

  const points: TechnicalPointResult[] = new Array(rows.length);
  for (let i = 0; i < rows.length; i += 1) {
    const s = scores[i];
    points[i] = {
      sma200d: sma200dVals[i],
      sma200w: sma200wVals[i],
      mayerMultiple: mayerVals[i],
      sma200wRatio: sma200wRatios[i],
      score: s !== null ? clamp(s, 0, 100) : null,
    };
  }

  return {
    points,
    sma200wHistory,
  };
}

export function scoreLiveTechnical(
  liveSpot: number,
  tail200dPrices: readonly number[],
  tail200wPrices: readonly number[],
  sma200wHistory: EwmaPercentileHistory,
  options: {
    replaceLast?: boolean;
    deltaDays?: number;
    minValidCount?: number;
  } = {},
): TechnicalPointResult {
  // When liveDate <= snapshot.asOfDate (replaceLast: true), drop the final daily close
  // so today's close is replaced rather than double-counted in the rolling SMA windows.
  const base200d = options.replaceLast
    ? tail200dPrices.slice(0, -1)
    : tail200dPrices;
  const base200w = options.replaceLast
    ? tail200wPrices.slice(0, -1)
    : tail200wPrices;

  const window200d =
    base200d.length >= SMA_200D_WINDOW - 1
      ? [...base200d.slice(-(SMA_200D_WINDOW - 1)), liveSpot]
      : null;

  const window200w =
    base200w.length >= SMA_200W_WINDOW - 1
      ? [...base200w.slice(-(SMA_200W_WINDOW - 1)), liveSpot]
      : null;

  const sma200d = window200d
    ? window200d.reduce((acc, p) => acc + p, 0) / SMA_200D_WINDOW
    : null;
  const sma200w = window200w
    ? window200w.reduce((acc, p) => acc + p, 0) / SMA_200W_WINDOW
    : null;

  const mayerMultiple = sma200d !== null && sma200d > 0 ? liveSpot / sma200d : null;
  const sma200wRatio = sma200w !== null && sma200w > 0 ? liveSpot / sma200w : null;

  const score =
    sma200wRatio !== null
      ? ewmaPercentileFromHistory(sma200wHistory, sma200wRatio, {
          replaceLast: options.replaceLast,
          deltaDays: options.deltaDays,
          minValidCount: options.minValidCount ?? SMA_200W_EWMA_WARMUP_DAYS,
        })
      : null;

  return {
    sma200d,
    sma200w,
    mayerMultiple,
    sma200wRatio,
    score: score !== null ? clamp(score, 0, 100) : null,
  };
}
