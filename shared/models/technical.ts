import { SortedSeries, clamp, percentileFromSorted } from "../math.ts";
import type { BtcDailySeedRow } from "../types.ts";

export const SMA_200D_WINDOW = 200;
export const SMA_200W_WINDOW = 1400;

export interface TechnicalPointResult {
  sma200d: number | null;
  sma200w: number | null;
  mayerMultiple: number | null;
  sma200wRatio: number | null;
  score: number | null;
}

export interface TechnicalSeriesOutput {
  points: TechnicalPointResult[];
  sortedMayerHistory: number[];
  sortedSma200wHistory: number[];
}

/**
 * Walk-forward 200-Week SMA & Mayer Multiple (200-Day SMA) evaluator.
 * Zero look-ahead: percentiles at day t rank ratios strictly against days <= t.
 */
export function computeTechnicalSeries(
  rows: readonly Pick<BtcDailySeedRow, "priceUsd">[],
): TechnicalSeriesOutput {
  const points: TechnicalPointResult[] = [];
  const mayerSeries = new SortedSeries();
  const sma200wSeries = new SortedSeries();

  let sum200d = 0;
  let sum200w = 0;

  for (let i = 0; i < rows.length; i += 1) {
    const price = rows[i].priceUsd;

    sum200d += price;
    if (i >= SMA_200D_WINDOW) {
      sum200d -= rows[i - SMA_200D_WINDOW].priceUsd;
    }
    const sma200d = i >= SMA_200D_WINDOW - 1 ? sum200d / SMA_200D_WINDOW : null;

    sum200w += price;
    if (i >= SMA_200W_WINDOW) {
      sum200w -= rows[i - SMA_200W_WINDOW].priceUsd;
    }
    const sma200w = i >= SMA_200W_WINDOW - 1 ? sum200w / SMA_200W_WINDOW : null;

    const mayerMultiple = sma200d !== null && sma200d > 0 ? price / sma200d : null;
    const sma200wRatio = sma200w !== null && sma200w > 0 ? price / sma200w : null;

    let mayerPct: number | null = null;
    if (mayerMultiple !== null) {
      mayerSeries.insert(mayerMultiple);
      mayerPct = mayerSeries.percentileRank(mayerMultiple);
    }

    let sma200wPct: number | null = null;
    if (sma200wRatio !== null) {
      sma200wSeries.insert(sma200wRatio);
      sma200wPct = sma200wSeries.percentileRank(sma200wRatio);
    }

    let score: number | null = null;
    if (sma200wPct !== null && mayerPct !== null) {
      score = clamp(0.5 * sma200wPct + 0.5 * mayerPct, 0, 100);
    } else if (mayerPct !== null) {
      score = clamp(mayerPct, 0, 100);
    }

    points.push({
      sma200d,
      sma200w,
      mayerMultiple,
      sma200wRatio,
      score,
    });
  }

  return {
    points,
    sortedMayerHistory: [...mayerSeries.values()],
    sortedSma200wHistory: [...sma200wSeries.values()],
  };
}

export function scoreLiveTechnical(
  liveSpot: number,
  tail200dPrices: readonly number[],
  tail200wPrices: readonly number[],
  sortedMayerHistory: readonly number[],
  sortedSma200wHistory: readonly number[],
  options: { replaceLast?: boolean } = {},
): TechnicalPointResult {
  // When liveDate === snapshot.asOfDate (replaceLast: true), drop the final daily close
  // so today's close is replaced rather than double-counted in the rolling SMA windows.
  const base200d = options.replaceLast
    ? tail200dPrices.slice(0, -1)
    : tail200dPrices;
  const base200w = options.replaceLast
    ? tail200wPrices.slice(0, -1)
    : tail200wPrices;

  // Form rolling N-day windows by taking the most recent (N - 1) prior daily closes and appending liveSpot.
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

  const includeValue = !options.replaceLast;
  const mayerPct =
    mayerMultiple !== null
      ? percentileFromSorted(sortedMayerHistory, mayerMultiple, { includeValue })
      : null;
  const sma200wPct =
    sma200wRatio !== null
      ? percentileFromSorted(sortedSma200wHistory, sma200wRatio, { includeValue })
      : null;

  let score: number | null = null;
  if (sma200wPct !== null && mayerPct !== null) {
    score = clamp(0.5 * sma200wPct + 0.5 * mayerPct, 0, 100);
  } else if (mayerPct !== null) {
    score = clamp(mayerPct, 0, 100);
  }

  return {
    sma200d,
    sma200w,
    mayerMultiple,
    sma200wRatio,
    score,
  };
}
