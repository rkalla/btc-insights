import {
  clamp,
  computeEwmaPercentileSeries,
  ewmaPercentileFromHistory,
  type EwmaPercentileHistory,
} from "../math.ts";
import type { FundingDailySeedRow } from "../types.ts";

/** Calibrated 2.5-year (913d) EWMA half-life for fast-reverting derivatives positioning. */
export const FUNDING_HALF_LIFE_DAYS = 913;
/** Rolling 30-day average window for perpetual funding rate smoothing. */
export const FUNDING_ROLLING_WINDOW_DAYS = 30;
/** Minimum daily samples required inside the 30d rolling window to emit a valid reading. */
export const FUNDING_MIN_WINDOW_SAMPLES = 25;
/**
 * Safeguard #5: Enforce >= 180d empirical-CDF warm-up gate after the ~2019 funding seed
 * begins before activating the 20% funding pillar in the composite (preventing noisy N < 90
 * percentiles and day-1 splice jumps; composite causally redistributes 25/25/25/25/0 prior).
 */
export const FUNDING_EWMA_WARMUP_DAYS = 180;
/**
 * Symmetric hourly rate clamp (±0.000625/hr = ±0.5% per 8h = ±547.5%/yr) applied identically
 * to Deribit (`interest_1h`) and Kraken Futures (`PF_XBTUSD` `relativeFundingRate`) prior to
 * annualization so primary and failover feeds share exact units and outlier bounds.
 */
export const FUNDING_HOURLY_RATE_CLAMP = 0.000625;
export const HOURS_PER_YEAR = 24 * 365;

export interface FundingPointResult {
  dailyAnnualizedPct: number | null;
  rolling30dAnnualizedPct: number | null;
  score: number | null;
}

export interface FundingSeriesOutput {
  points: FundingPointResult[];
  fundingHistory: EwmaPercentileHistory;
  tailDailyRates: Array<number | null>;
}

/**
 * Normalizes an array of hourly decimal funding rates (either Deribit `interest_1h`
 * or Kraken Futures `PF_XBTUSD` `relativeFundingRate`) to identical annualized `%/yr` units
 * with strict rate clamping.
 */
export function normalizeHourlyFundingRatesToAnnualizedPct(
  hourlyDecimalRates: readonly number[],
): number | null {
  let sum = 0;
  let count = 0;
  for (const r of hourlyDecimalRates) {
    if (!Number.isFinite(r)) continue;
    sum += clamp(r, -FUNDING_HOURLY_RATE_CLAMP, FUNDING_HOURLY_RATE_CLAMP);
    count += 1;
  }
  if (count === 0) return null;
  return (sum / count) * HOURS_PER_YEAR * 100;
}

/**
 * Normalizes a single 8-hour funding rate decimal (e.g. Deribit ticker `funding_8h`)
 * to annualized `%/yr` using the exact same clamping scale as hourly rates.
 */
export function normalize8hFundingRateToAnnualizedPct(
  rate8hDecimal: number,
): number | null {
  if (!Number.isFinite(rate8hDecimal)) return null;
  const hourlyEquiv = clamp(
    rate8hDecimal / 8,
    -FUNDING_HOURLY_RATE_CLAMP,
    FUNDING_HOURLY_RATE_CLAMP,
  );
  return hourlyEquiv * HOURS_PER_YEAR * 100;
}

/**
 * Strictly causal walk-forward BTC Perpetual Funding Rate pillar (v3).
 * Computes 30-day trailing annualized funding (%/yr) and scores with contrarian polarity
 * (crowded positive funding -> high/Overheated; negative/washed-out funding -> low/Value)
 * via causal EWMA-weighted empirical percentile (HL = 2.5Y) gated behind a 180-day warm-up.
 */
export function computeFundingSeries(
  rows: readonly Pick<FundingDailySeedRow, "annualizedPct">[],
  options: {
    halfLifeDays?: number;
    minValidCount?: number;
    rollingWindowDays?: number;
  } = {},
): FundingSeriesOutput {
  const halfLifeDays = options.halfLifeDays ?? FUNDING_HALF_LIFE_DAYS;
  const minValidCount = options.minValidCount ?? FUNDING_EWMA_WARMUP_DAYS;
  const rollingWindow = options.rollingWindowDays ?? FUNDING_ROLLING_WINDOW_DAYS;

  const dailyRates = rows.map((r) =>
    r.annualizedPct !== null && Number.isFinite(r.annualizedPct)
      ? clamp(
          r.annualizedPct,
          -FUNDING_HOURLY_RATE_CLAMP * HOURS_PER_YEAR * 100,
          FUNDING_HOURLY_RATE_CLAMP * HOURS_PER_YEAR * 100,
        )
      : null,
  );

  const rolling30d = new Array<number | null>(rows.length).fill(null);
  for (let i = 0; i < rows.length; i += 1) {
    if (dailyRates[i] === null) continue;
    let sum = 0;
    let cnt = 0;
    const start = Math.max(0, i - rollingWindow + 1);
    for (let j = start; j <= i; j += 1) {
      const v = dailyRates[j];
      if (v !== null) {
        sum += v;
        cnt += 1;
      }
    }
    if (cnt >= FUNDING_MIN_WINDOW_SAMPLES) {
      rolling30d[i] = sum / cnt;
    }
  }

  const { scores, history: fundingHistory } = computeEwmaPercentileSeries(
    rolling30d,
    halfLifeDays,
    minValidCount,
  );

  const points: FundingPointResult[] = rows.map((_, i) => ({
    dailyAnnualizedPct: dailyRates[i],
    rolling30dAnnualizedPct: rolling30d[i],
    score: scores[i] !== null ? clamp(scores[i]!, 0, 100) : null,
  }));

  return {
    points,
    fundingHistory,
    tailDailyRates: dailyRates.slice(-rollingWindow),
  };
}

/**
 * Evaluates a live 30d annualized funding reading (optionally incorporating a live daily rate
 * over the trailing 30-day window) against persisted causal EWMA history with bit-exact parity.
 */
export function scoreLiveFunding(
  liveDailyAnnualizedPct: number | null,
  tailDailyRates: readonly (number | null)[],
  fundingHistory: EwmaPercentileHistory,
  options: {
    replaceLast?: boolean;
    deltaDays?: number;
    minValidCount?: number;
  } = {},
): FundingPointResult {
  const baseRates = options.replaceLast
    ? tailDailyRates.slice(0, -1)
    : tailDailyRates;
  const clampedLive =
    liveDailyAnnualizedPct !== null && Number.isFinite(liveDailyAnnualizedPct)
      ? clamp(
          liveDailyAnnualizedPct,
          -FUNDING_HOURLY_RATE_CLAMP * HOURS_PER_YEAR * 100,
          FUNDING_HOURLY_RATE_CLAMP * HOURS_PER_YEAR * 100,
        )
      : null;

  const windowRates =
    clampedLive !== null
      ? [...baseRates.slice(-(FUNDING_ROLLING_WINDOW_DAYS - 1)), clampedLive]
      : [...tailDailyRates.slice(-FUNDING_ROLLING_WINDOW_DAYS)];

  let sum = 0;
  let cnt = 0;
  for (const r of windowRates) {
    if (r !== null && Number.isFinite(r)) {
      sum += r;
      cnt += 1;
    }
  }

  const rolling30dAnnualizedPct =
    cnt >= FUNDING_MIN_WINDOW_SAMPLES ? sum / cnt : null;
  const score =
    rolling30dAnnualizedPct !== null
      ? ewmaPercentileFromHistory(fundingHistory, rolling30dAnnualizedPct, {
          replaceLast: options.replaceLast || clampedLive === null,
          deltaDays: options.deltaDays,
          minValidCount: options.minValidCount ?? FUNDING_EWMA_WARMUP_DAYS,
        })
      : null;

  return {
    dailyAnnualizedPct: clampedLive,
    rolling30dAnnualizedPct,
    score: score !== null ? clamp(score, 0, 100) : null,
  };
}
