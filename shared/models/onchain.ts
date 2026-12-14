import {
  clamp,
  computeEwmaPercentileSeries,
  ewmaPercentileFromHistory,
  type EwmaPercentileHistory,
} from "../math.ts";
import type { BtcDailySeedRow } from "../types.ts";
import { VALUATION_EWMA_HALF_LIFE_DAYS } from "./power-law.ts";

export const MVRV_EWMA_WARMUP_DAYS = 30;

export interface MvrvBands {
  deepCapitulation: number; // 0.75x Realized Price
  costBasis: number; // 1.0x Realized Price
  elevated: number; // 2.5x Realized Price
  euphoric: number; // 3.5x Realized Price
}

export type MvrvZoneLabel =
  | "Deep Capitulation (<0.75x)"
  | "Below Cost Basis (0.75x-1.0x)"
  | "Healthy Expansion (1.0x-2.5x)"
  | "Elevated (2.5x-3.5x)"
  | "Euphoric (3.5x+)";

export interface MvrvPointResult {
  mvrv: number | null;
  realizedPrice: number | null;
  score: number | null;
}

export interface MvrvSeriesOutput {
  points: MvrvPointResult[];
  mvrvHistory: EwmaPercentileHistory;
}

/**
 * Strictly causal walk-forward Coin Metrics MVRV evaluator (v3).
 * Replaces static 3.5x–5.0x knots (which suffered secular cycle-peak compression)
 * with causal EWMA-weighted empirical percentiles (HL = 3.0Y, zero look-ahead).
 */
export function computeMvrvSeries(
  rows: readonly Pick<BtcDailySeedRow, "mvrv" | "realizedPrice">[],
  options: { halfLifeDays?: number; minValidCount?: number } = {},
): MvrvSeriesOutput {
  const halfLifeDays = options.halfLifeDays ?? VALUATION_EWMA_HALF_LIFE_DAYS;
  const minValidCount = options.minValidCount ?? MVRV_EWMA_WARMUP_DAYS;

  const rawValues = rows.map((r) =>
    r.mvrv !== null && Number.isFinite(r.mvrv) && r.mvrv > 0 ? r.mvrv : null,
  );
  const { scores, history } = computeEwmaPercentileSeries(
    rawValues,
    halfLifeDays,
    minValidCount,
  );

  const points: MvrvPointResult[] = rows.map((r, i) => ({
    mvrv: rawValues[i],
    realizedPrice:
      r.realizedPrice !== null &&
      Number.isFinite(r.realizedPrice) &&
      r.realizedPrice > 0
        ? r.realizedPrice
        : null,
    score: scores[i] !== null ? clamp(scores[i]!, 0, 100) : null,
  }));

  return {
    points,
    mvrvHistory: history,
  };
}

/**
 * Evaluates live MVRV against persisted causal EWMA history with bit-exact same-day parity.
 */
export function scoreLiveMvrv(
  liveMvrv: number | null,
  mvrvHistory: EwmaPercentileHistory,
  options: {
    replaceLast?: boolean;
    deltaDays?: number;
    minValidCount?: number;
  } = {},
): number | null {
  if (liveMvrv === null || !Number.isFinite(liveMvrv) || liveMvrv <= 0) {
    return null;
  }
  const score = ewmaPercentileFromHistory(mvrvHistory, liveMvrv, {
    replaceLast: options.replaceLast,
    deltaDays: options.deltaDays,
    minValidCount: options.minValidCount ?? MVRV_EWMA_WARMUP_DAYS,
  });
  return score !== null ? clamp(score, 0, 100) : null;
}

export function computeMvrvBands(realizedPrice: number): MvrvBands {
  return {
    deepCapitulation: realizedPrice * 0.75,
    costBasis: realizedPrice * 1.0,
    elevated: realizedPrice * 2.5,
    euphoric: realizedPrice * 3.5,
  };
}

export function classifyMvrvZone(mvrv: number): MvrvZoneLabel {
  if (mvrv < 0.75) return "Deep Capitulation (<0.75x)";
  if (mvrv < 1.0) return "Below Cost Basis (0.75x-1.0x)";
  if (mvrv < 2.5) return "Healthy Expansion (1.0x-2.5x)";
  if (mvrv < 3.5) return "Elevated (2.5x-3.5x)";
  return "Euphoric (3.5x+)";
}
