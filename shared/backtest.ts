import {
  CORE_SIGNAL_IDS,
  DEFAULT_WEIGHT_TOLERANCE,
  computeCompositeScore,
  getCompositeZone,
  normalizeSignalWeights,
} from "./composite.ts";
import { quantile, roundTo, wilsonLowerBound } from "./math.ts";
import {
  DEFAULT_ELEC_RATE_USD,
  DEFAULT_PUE,
  ELEC_TO_TOTAL_COST_RATIO,
  FLEET_EFFICIENCY_MILESTONES,
  MINER_ASIC_ERA_START_DATE,
  MINER_COST_MODEL_VERSION,
  MINER_HASHRATE_SMA_DAYS,
  PUELL_SMA_WINDOW,
  PUELL_STRESS_THRESHOLD,
  computePuellMultipleSeries,
  type MinerCostSeriesResult,
  type PuellMultipleSeriesResult,
} from "./models/miner-cost.ts";
import {
  COMPOSITE_ZONES,
  CORE_SIGNAL_WEIGHTS,
  type BacktestHorizonStats,
  type CompositeZoneId,
  type DcaComparisonSummary,
  type HistoryDailyRow,
  type ISODate,
  type MinerFloorBreachStats,
  type MinerFloorSummary,
  type SignalBacktestSummary,
  type SignalId,
  type UnconditionalBaseRateRow,
  type ZoneBacktestRow,
} from "./types.ts";

const HORIZONS: ReadonlyArray<{ years: 1 | 2 | 4; days: number }> = [
  { years: 1, days: 365 },
  { years: 2, days: 730 },
  { years: 4, days: 1461 },
];

/** Short fixed hysteresis gap for merging brief threshold flickers prior to anchor-locked partitioning. */
export const DEFAULT_FLICKER_GAP_DAYS = 14;
/** Threshold below which a horizon is badged as "Low Sample" in UI and JSON. */
export const LOW_SAMPLE_EPISODE_THRESHOLD = 5;
export const DEFAULT_SIGNAL_BACKTEST_START_DATE: ISODate = "2012-01-01";

/**
 * 5-quintile causal Dynamic DCA multipliers (symmetric around 1.0x Neutral).
 */
export const DYNAMIC_DCA_MULTIPLIERS: Readonly<Record<CompositeZoneId, number>> = {
  "deep-value": 2.5,
  value: 1.5,
  neutral: 1.0,
  elevated: 0.5,
  overheated: 0.0,
};

interface EligibleDayReturn {
  index: number;
  retPct: number;
}

/**
 * Computes All-Days Regime Medians AND Decoupled Flicker-Merged Anchor-Locked Episode Stats
 * (Safeguards #1 & #2) over an exact matched, right-censored domain:
 * 1. Primary return metric: All-Days Regime Medians (median, P25/P75, win rate across eligible days).
 * 2. First merges brief threshold flickers (`gap <= flickerGapDays`), then partitions non-overlapping
 *    horizon episodes strictly from each locked episode anchor `[epStart, epStart + H - 1]`
 *    (never trailing-edge `gap <= H` chaining).
 * 3. Scores each declustered episode by its within-episode median forward return, computing
 *    `episodeCount`, `winCount`, `wilson90Lower`, `independentEpisodeMedian`, and `lowSample` (< 5).
 * 4. Computes `deltaVsBaseRatePct` against the exact window-matched Unconditional BTC Base Rate.
 */
export function computeHorizonStats(
  rows: readonly HistoryDailyRow[],
  domainPredicate: (row: HistoryDailyRow, index: number) => boolean,
  regimePredicate: (row: HistoryDailyRow, index: number) => boolean,
  horizonYears: 1 | 2 | 4,
  horizonDays: number,
  options: {
    flickerGapDays?: number;
    precomputedBaseRateMedian?: number;
  } = {},
): BacktestHorizonStats {
  const flickerGapDays = options.flickerGapDays ?? DEFAULT_FLICKER_GAP_DAYS;
  const domainReturns: number[] = [];
  const activeItems: EligibleDayReturn[] = [];
  let allDayWins = 0;

  for (let i = 0; i + horizonDays < rows.length; i += 1) {
    const entry = rows[i];
    if (entry.price <= 0 || !domainPredicate(entry, i)) continue;
    const exit = rows[i + horizonDays];
    if (exit.price <= 0) continue;
    const retPct = ((exit.price / entry.price) - 1) * 100;

    if (options.precomputedBaseRateMedian === undefined) {
      domainReturns.push(retPct);
    }

    if (regimePredicate(entry, i)) {
      activeItems.push({ index: i, retPct });
      if (retPct > 0) allDayWins += 1;
    }
  }

  let baseRateMedianReturnPct = options.precomputedBaseRateMedian ?? 0;
  if (
    options.precomputedBaseRateMedian === undefined &&
    domainReturns.length > 0
  ) {
    const sortedDomain = [...domainReturns].sort((a, b) => a - b);
    baseRateMedianReturnPct = quantile(sortedDomain, 0.5);
  }

  const dayCount = activeItems.length;
  if (dayCount === 0) {
    return {
      horizonYears,
      dayCount: 0,
      episodeCount: 0,
      winCount: 0,
      winRate: 0,
      episodeWinRate: 0,
      wilson90Lower: 0,
      medianReturnPct: 0,
      p25ReturnPct: 0,
      p75ReturnPct: 0,
      independentEpisodeMedian: 0,
      baseRateMedianReturnPct: roundTo(baseRateMedianReturnPct, 2),
      deltaVsBaseRatePct: 0,
      lowSample: true,
    };
  }

  const sortedAll = activeItems.map((item) => item.retPct).sort((a, b) => a - b);
  const medianReturnPct = quantile(sortedAll, 0.5);
  const p25ReturnPct = quantile(sortedAll, 0.25);
  const p75ReturnPct = quantile(sortedAll, 0.75);
  const winRate = allDayWins / dayCount;

  // Step 1: Merge brief threshold flickers using short fixed hysteresis gap (flickerGapDays).
  const mergedSpells: EligibleDayReturn[][] = [];
  let currentSpell: EligibleDayReturn[] = [activeItems[0]];
  for (let k = 1; k < activeItems.length; k += 1) {
    const prev = activeItems[k - 1];
    const curr = activeItems[k];
    if (curr.index - prev.index <= flickerGapDays) {
      currentSpell.push(curr);
    } else {
      mergedSpells.push(currentSpell);
      currentSpell = [curr];
    }
  }
  mergedSpells.push(currentSpell);

  // Step 2: Partition non-overlapping horizon episodes strictly from locked episode anchor
  // [epStart, epStart + H - 1] (no trailing-edge chaining).
  const episodeReturnGroups: number[][] = [];
  let epAnchorIndex = -1;
  let epReturns: number[] = [];

  for (const spell of mergedSpells) {
    for (const item of spell) {
      if (epAnchorIndex === -1) {
        epAnchorIndex = item.index;
        epReturns = [item.retPct];
      } else if (item.index < epAnchorIndex + horizonDays) {
        epReturns.push(item.retPct);
      } else {
        episodeReturnGroups.push(epReturns);
        epAnchorIndex = item.index;
        epReturns = [item.retPct];
      }
    }
  }
  if (epReturns.length > 0) {
    episodeReturnGroups.push(epReturns);
  }

  // Step 3: Score each declustered episode by its within-episode median forward return.
  const episodeMedians = episodeReturnGroups.map((rets) => {
    const s = [...rets].sort((a, b) => a - b);
    return quantile(s, 0.5);
  });
  const episodeCount = episodeMedians.length;
  const winCount = episodeMedians.filter((m) => m > 0).length;
  const episodeWinRate = episodeCount > 0 ? winCount / episodeCount : 0;
  const sortedEpMeds = [...episodeMedians].sort((a, b) => a - b);
  const independentEpisodeMedian = quantile(sortedEpMeds, 0.5);

  return {
    horizonYears,
    dayCount,
    episodeCount,
    winCount,
    winRate: roundTo(winRate, 4),
    episodeWinRate: roundTo(episodeWinRate, 4),
    wilson90Lower: roundTo(wilsonLowerBound(winCount, episodeCount), 4),
    medianReturnPct: roundTo(medianReturnPct, 2),
    p25ReturnPct: roundTo(p25ReturnPct, 2),
    p75ReturnPct: roundTo(p75ReturnPct, 2),
    independentEpisodeMedian: roundTo(independentEpisodeMedian, 2),
    baseRateMedianReturnPct: roundTo(baseRateMedianReturnPct, 2),
    deltaVsBaseRatePct: roundTo(medianReturnPct - baseRateMedianReturnPct, 2),
    lowSample: episodeCount < LOW_SAMPLE_EPISODE_THRESHOLD,
  };
}

function countActiveSignals(row: HistoryDailyRow): number {
  let count = 0;
  for (const id of CORE_SIGNAL_IDS) {
    const val = row.signalScores[id];
    if (val !== null && Number.isFinite(val)) {
      count += 1;
    }
  }
  return count;
}

/**
 * Computes Window-Matched Unconditional BTC Base Rate AND 5-Quintile Composite Zone
 * backtests over the exact same eligible domain (default 2012-01-01–Present with >= 3
 * active core pillars when mature rows exist).
 */
export function computeCompositeZoneAndBaseRateBacktests(
  rows: readonly HistoryDailyRow[],
  options: {
    startDate?: ISODate | null;
    minActiveSignals?: number;
    flickerGapDays?: number;
  } = {},
): {
  baseRate: UnconditionalBaseRateRow;
  zones: ZoneBacktestRow[];
} {
  const startDate =
    options.startDate === undefined
      ? DEFAULT_SIGNAL_BACKTEST_START_DATE
      : options.startDate;
  const minActive = options.minActiveSignals ?? 3;
  const flickerGapDays = options.flickerGapDays ?? DEFAULT_FLICKER_GAP_DAYS;

  const dateFiltered =
    startDate && startDate.length > 0
      ? rows.filter((r) => r.date >= startDate)
      : rows;
  const matureRows = dateFiltered.filter(
    (r) => countActiveSignals(r) >= minActive,
  );
  const targetRows = matureRows.length > 0 ? matureRows : dateFiltered;

  const totalDays = Math.max(1, targetRows.length);
  const resolvedStart = targetRows[0]?.date ?? startDate ?? "";
  const resolvedEnd = targetRows[targetRows.length - 1]?.date ?? "";

  const baseRateHorizons = HORIZONS.map(({ years, days }) =>
    computeHorizonStats(
      targetRows,
      () => true,
      () => true,
      years,
      days,
      { flickerGapDays },
    ),
  );
  const baseMedianByYears = new Map(
    baseRateHorizons.map((h) => [h.horizonYears, h.medianReturnPct]),
  );

  const rowZones: CompositeZoneId[] = new Array(targetRows.length);
  const zoneCounts = new Map<CompositeZoneId, number>();

  for (let i = 0; i < targetRows.length; i += 1) {
    const zoneId = getCompositeZone(targetRows[i].compositeScore).id;
    rowZones[i] = zoneId;
    zoneCounts.set(zoneId, (zoneCounts.get(zoneId) ?? 0) + 1);
  }

  const zones: ZoneBacktestRow[] = COMPOSITE_ZONES.map((zone) => {
    const daysInZone = zoneCounts.get(zone.id) ?? 0;
    const horizons = HORIZONS.map(({ years, days }) =>
      computeHorizonStats(
        targetRows,
        () => true,
        (_row, index) => rowZones[index] === zone.id,
        years,
        days,
        {
          flickerGapDays,
          precomputedBaseRateMedian: baseMedianByYears.get(years),
        },
      ),
    );

    return {
      zoneId: zone.id,
      label: zone.label,
      daysInZone,
      sharePct: roundTo((daysInZone / totalDays) * 100, 2),
      horizons,
    };
  });

  const baseRate: UnconditionalBaseRateRow = {
    label: "Unconditional BTC Base Rate",
    startDate: resolvedStart,
    endDate: resolvedEnd,
    totalDays: targetRows.length,
    horizons: baseRateHorizons,
  };

  return { baseRate, zones };
}

/**
 * Backwards-compatible convenience wrapper returning the 5 Composite Zone backtest rows.
 */
export function computeZoneBacktests(
  rows: readonly HistoryDailyRow[],
  options: {
    startDate?: ISODate | null;
    minActiveSignals?: number;
    flickerGapDays?: number;
  } = {},
): ZoneBacktestRow[] {
  return computeCompositeZoneAndBaseRateBacktests(rows, options).zones;
}

export interface SignalDetailedBacktest {
  signalId: SignalId;
  startDate: ISODate;
  endDate: ISODate;
  valueThresholdScore: number;
  overheatedThresholdScore: number;
  baseRateHorizons: BacktestHorizonStats[];
  valueHorizons: BacktestHorizonStats[];
  overheatedHorizons: BacktestHorizonStats[];
}

/**
 * Computes window-matched Unconditional BTC Base Rate, Value (<= valueThresholdScore),
 * and Overheated (>= overheatedThresholdScore) forward statistics for each of the 5
 * Core Voting pillars strictly over each pillar's own right-censored valid domain
 * `[t_model_valid_start, T - H]`.
 */
export function computeSignalDetailedBacktests(
  rows: readonly HistoryDailyRow[],
  options: {
    startDate?: ISODate | null;
    valueThresholdScore?: number;
    overheatedThresholdScore?: number;
    flickerGapDays?: number;
  } = {},
): SignalDetailedBacktest[] {
  const startDate =
    options.startDate === undefined
      ? DEFAULT_SIGNAL_BACKTEST_START_DATE
      : options.startDate;
  const valueThresholdScore = options.valueThresholdScore ?? 30;
  const overheatedThresholdScore = options.overheatedThresholdScore ?? 70;
  const flickerGapDays = options.flickerGapDays ?? DEFAULT_FLICKER_GAP_DAYS;

  const targetRows =
    startDate && startDate.length > 0
      ? rows.filter((r) => r.date >= startDate)
      : rows;

  return CORE_SIGNAL_IDS.map((signalId) => {
    const firstValidIdx = targetRows.findIndex((r) => {
      const s = r.signalScores[signalId];
      return s !== null && Number.isFinite(s);
    });
    const matchedRows =
      firstValidIdx >= 0 ? targetRows.slice(firstValidIdx) : [];
    const matchedStart = matchedRows[0]?.date ?? "";
    const matchedEnd = matchedRows[matchedRows.length - 1]?.date ?? "";

    const domainPredicate = (row: HistoryDailyRow): boolean => {
      const s = row.signalScores[signalId];
      return s !== null && Number.isFinite(s);
    };

    const baseRateHorizons = HORIZONS.map(({ years, days }) =>
      computeHorizonStats(matchedRows, domainPredicate, domainPredicate, years, days, {
        flickerGapDays,
      }),
    );
    const baseMedByYears = new Map(
      baseRateHorizons.map((h) => [h.horizonYears, h.medianReturnPct]),
    );

    const valueHorizons = HORIZONS.map(({ years, days }) =>
      computeHorizonStats(
        matchedRows,
        domainPredicate,
        (row) => {
          const s = row.signalScores[signalId];
          return s !== null && s <= valueThresholdScore;
        },
        years,
        days,
        {
          flickerGapDays,
          precomputedBaseRateMedian: baseMedByYears.get(years),
        },
      ),
    );

    const overheatedHorizons = HORIZONS.map(({ years, days }) =>
      computeHorizonStats(
        matchedRows,
        domainPredicate,
        (row) => {
          const s = row.signalScores[signalId];
          return s !== null && s >= overheatedThresholdScore;
        },
        years,
        days,
        {
          flickerGapDays,
          precomputedBaseRateMedian: baseMedByYears.get(years),
        },
      ),
    );

    return {
      signalId,
      startDate: matchedStart,
      endDate: matchedEnd,
      valueThresholdScore,
      overheatedThresholdScore,
      baseRateHorizons,
      valueHorizons,
      overheatedHorizons,
    };
  });
}

export function computeSignalBacktests(
  rows: readonly HistoryDailyRow[],
  valueThresholdScore = 30,
  options: {
    startDate?: ISODate | null;
    overheatedThresholdScore?: number;
    flickerGapDays?: number;
  } = {},
): SignalBacktestSummary[] {
  return computeSignalDetailedBacktests(rows, {
    startDate: options.startDate,
    valueThresholdScore,
    overheatedThresholdScore: options.overheatedThresholdScore ?? 70,
    flickerGapDays: options.flickerGapDays,
  }).map((d) => ({
    signalId: d.signalId,
    startDate: d.startDate,
    endDate: d.endDate,
    valueThresholdScore: d.valueThresholdScore,
    overheatedThresholdScore: d.overheatedThresholdScore,
    baseRateHorizons: d.baseRateHorizons,
    horizons: d.valueHorizons,
    overheatedHorizons: d.overheatedHorizons,
  }));
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidIsoDate(value: unknown): value is ISODate {
  if (typeof value !== "string" || !ISO_DATE_RE.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(ms)) return false;
  return new Date(ms).toISOString().slice(0, 10) === value;
}

function sanitizeWeeklyUsd(raw: number | undefined): number {
  return raw !== undefined && Number.isFinite(raw) && raw > 0 ? raw : 100;
}

function sanitizeStartingCashReserveUsd(raw: number | undefined): number {
  return raw !== undefined && Number.isFinite(raw) && raw >= 0 ? raw : 0;
}

/**
 * Zero-look-ahead equal-capital comparison between Steady Weekly DCA ($weeklyUsd/week)
 * and Causal Signal-Weighted Dry-Powder DCA.
 */
export function simulateDcaComparison(
  rows: readonly HistoryDailyRow[],
  options: {
    startDate?: string;
    endDate?: ISODate;
    weeklyUsd?: number;
    startingCashReserveUsd?: number;
    multipliers?: Readonly<Record<CompositeZoneId, number>>;
  } = {},
): DcaComparisonSummary {
  const defaultStart =
    rows.some((r) => r.date >= "2018-01-01") ? "2018-01-01" : rows[0]?.date ?? "";
  const startDate = options.startDate ?? defaultStart;
  const endDate = options.endDate;
  const weeklyUsd = sanitizeWeeklyUsd(options.weeklyUsd);
  const startingCashReserveUsd = sanitizeStartingCashReserveUsd(
    options.startingCashReserveUsd,
  );
  const multipliers = options.multipliers ?? DYNAMIC_DCA_MULTIPLIERS;

  const eligible = rows.filter(
    (r) =>
      r.date >= startDate &&
      (!endDate || r.date <= endDate) &&
      r.price > 0,
  );
  const weeklyRows: HistoryDailyRow[] = [];
  for (let i = 0; i < eligible.length; i += 7) {
    weeklyRows.push(eligible[i]);
  }

  if (weeklyRows.length === 0) {
    return {
      startDate,
      endDate: endDate ?? startDate,
      weeks: 0,
      totalInvestedUsd: 0,
      steadyDcaBtc: 0,
      dynamicDcaBtc: 0,
      btcAlphaPct: 0,
      steadyAvgCostUsd: 0,
      dynamicAvgCostUsd: 0,
    };
  }

  const weeks = weeklyRows.length;
  const totalInvestedUsd = weeks * weeklyUsd + startingCashReserveUsd;

  let steadyDcaBtc = 0;
  let cashReserve = startingCashReserveUsd;
  let dynamicAccumulatedBtc = 0;

  for (let i = 0; i < weeks; i += 1) {
    const row = weeklyRows[i];
    const steadyInflow = i === 0 ? weeklyUsd + startingCashReserveUsd : weeklyUsd;
    steadyDcaBtc += steadyInflow / row.price;

    const zone = getCompositeZone(row.compositeScore);
    const targetSpend = weeklyUsd * multipliers[zone.id];
    cashReserve += weeklyUsd;
    const actualSpend = Math.min(cashReserve, targetSpend);
    cashReserve -= actualSpend;
    dynamicAccumulatedBtc += actualSpend / row.price;
  }

  const lastEligible = eligible[eligible.length - 1];
  const finalDate = lastEligible.date;
  const finalPrice = lastEligible.price;
  const dynamicDcaBtc = dynamicAccumulatedBtc + cashReserve / finalPrice;

  const btcAlphaPct =
    steadyDcaBtc > 0 ? ((dynamicDcaBtc / steadyDcaBtc) - 1) * 100 : 0;
  const steadyAvgCostUsd =
    steadyDcaBtc > 0 ? totalInvestedUsd / steadyDcaBtc : 0;
  const dynamicAvgCostUsd =
    dynamicDcaBtc > 0 ? totalInvestedUsd / dynamicDcaBtc : 0;

  return {
    startDate: weeklyRows[0].date,
    endDate: finalDate,
    weeks,
    totalInvestedUsd,
    steadyDcaBtc,
    dynamicDcaBtc,
    btcAlphaPct,
    steadyAvgCostUsd,
    dynamicAvgCostUsd,
  };
}

export function runFullBacktestSuite(rows: readonly HistoryDailyRow[]): {
  baseRate: UnconditionalBaseRateRow;
  zones: ZoneBacktestRow[];
  signals: SignalBacktestSummary[];
  dcaComparison: DcaComparisonSummary;
} {
  const { baseRate, zones } = computeCompositeZoneAndBaseRateBacktests(rows);
  return {
    baseRate,
    zones,
    signals: computeSignalBacktests(rows),
    dcaComparison: simulateDcaComparison(rows),
  };
}

export interface DcaEquityPoint {
  date: ISODate;
  price: number;
  compositeScore: number;
  zoneId: CompositeZoneId;
  totalInvestedUsd: number;
  steadyBtc: number;
  dynamicBtc: number;
  dynamicEffectiveBtc: number;
  steadyValueUsd: number;
  dynamicValueUsd: number;
  cashReserveUsd: number;
  steadyDrawdownPct: number;
  dynamicDrawdownPct: number;
}

export interface DcaSimulationResult {
  summary: DcaComparisonSummary;
  steadyFinalValueUsd: number;
  dynamicFinalValueUsd: number;
  steadyProfitUsd: number;
  dynamicProfitUsd: number;
  steadyRoiPct: number;
  dynamicRoiPct: number;
  steadyMaxDrawdownPct: number;
  dynamicMaxDrawdownPct: number;
  actualDynamicBtc: number;
  unspentCashUsd: number;
  startingCashReserveUsd: number;
  weeksConstrainedByZeroCash: number;
  points: DcaEquityPoint[];
}

export function areDefaultSignalWeights(
  weights: Readonly<Record<SignalId, number>> | null | undefined,
): boolean {
  if (!weights) return true;
  const norm = normalizeSignalWeights(weights);
  if (!norm) return false;
  for (const id of CORE_SIGNAL_IDS) {
    if (Math.abs(norm[id] - CORE_SIGNAL_WEIGHTS[id]) > DEFAULT_WEIGHT_TOLERANCE) {
      return false;
    }
  }
  return true;
}

/**
 * Full client- & worker-identical causal zero-look-ahead weekly DCA simulation
 * returning both the summary (1:1 identical to `simulateDcaComparison` under default
 * weights) and the full weekly equity/drawdown curve for interactive charting.
 */
export function simulateDcaEquityCurve(
  rows: readonly HistoryDailyRow[],
  options: {
    startDate?: ISODate;
    endDate?: ISODate;
    weeklyUsd?: number;
    startingCashReserveUsd?: number;
    multipliers?: Readonly<Record<CompositeZoneId, number>>;
    weights?: Readonly<Record<SignalId, number>>;
    liveSpot?: {
      date: ISODate;
      priceUsd: number;
      compositeScore?: number;
    } | null;
  } = {},
): DcaSimulationResult {
  const defaultStart =
    rows.some((r) => r.date >= "2018-01-01") ? "2018-01-01" : rows[0]?.date ?? "";
  const startDate = options.startDate ?? defaultStart;
  const endDate = options.endDate;
  const weeklyUsd = sanitizeWeeklyUsd(options.weeklyUsd);
  const startingCashReserveUsd = sanitizeStartingCashReserveUsd(
    options.startingCashReserveUsd,
  );
  const multipliers = options.multipliers ?? DYNAMIC_DCA_MULTIPLIERS;
  const useCustomWeights =
    options.weights !== undefined && !areDefaultSignalWeights(options.weights);

  const eligible = rows.filter(
    (r) =>
      r.date >= startDate &&
      (!endDate || r.date <= endDate) &&
      r.price > 0,
  );
  const weeklyRows: HistoryDailyRow[] = [];
  for (let i = 0; i < eligible.length; i += 7) {
    weeklyRows.push(eligible[i]);
  }

  if (weeklyRows.length === 0) {
    return {
      summary: {
        startDate,
        endDate: endDate ?? startDate,
        weeks: 0,
        totalInvestedUsd: 0,
        steadyDcaBtc: 0,
        dynamicDcaBtc: 0,
        btcAlphaPct: 0,
        steadyAvgCostUsd: 0,
        dynamicAvgCostUsd: 0,
      },
      steadyFinalValueUsd: 0,
      dynamicFinalValueUsd: 0,
      steadyProfitUsd: 0,
      dynamicProfitUsd: 0,
      steadyRoiPct: 0,
      dynamicRoiPct: 0,
      steadyMaxDrawdownPct: 0,
      dynamicMaxDrawdownPct: 0,
      actualDynamicBtc: 0,
      unspentCashUsd: 0,
      startingCashReserveUsd: 0,
      weeksConstrainedByZeroCash: 0,
      points: [],
    };
  }

  const weeks = weeklyRows.length;
  const totalInvestedUsd = weeks * weeklyUsd + startingCashReserveUsd;

  const lastEligible = eligible[eligible.length - 1];
  const lastWeekly = weeklyRows[weeks - 1];
  const liveSpot = options.liveSpot;
  const hasValidLiveSpot =
    liveSpot !== null &&
    liveSpot !== undefined &&
    isValidIsoDate(liveSpot.date) &&
    Number.isFinite(liveSpot.priceUsd) &&
    liveSpot.priceUsd > 0 &&
    liveSpot.date >= lastEligible.date;

  const finalDate = hasValidLiveSpot ? liveSpot.date : lastEligible.date;
  const finalPrice = hasValidLiveSpot ? liveSpot.priceUsd : lastEligible.price;
  const isSameDayLiveReval =
    finalDate === lastWeekly.date && finalPrice !== lastWeekly.price;

  let steadyDcaBtc = 0;
  let cashReserve = startingCashReserveUsd;
  let dynamicAccumulatedBtc = 0;
  let weeksConstrainedByZeroCash = 0;

  let steadyNav = 1;
  let dynamicNav = 1;
  let steadyPeakNav = 1;
  let dynamicPeakNav = 1;
  let steadyMaxDrawdownPct = 0;
  let dynamicMaxDrawdownPct = 0;
  let prevSteadyVal = 0;
  let prevDynamicVal = 0;

  const points: DcaEquityPoint[] = new Array(weeks);

  for (let i = 0; i < weeks; i += 1) {
    const row = weeklyRows[i];
    const investedSoFar = (i + 1) * weeklyUsd + startingCashReserveUsd;

    const steadyInflow = i === 0 ? weeklyUsd + startingCashReserveUsd : weeklyUsd;
    steadyDcaBtc += steadyInflow / row.price;

    let score = useCustomWeights
      ? computeCompositeScore(row.signalScores, {
          weights: options.weights,
        }).score
      : row.compositeScore;
    const zone = getCompositeZone(score);
    const targetSpend = weeklyUsd * multipliers[zone.id];
    cashReserve += weeklyUsd;
    const actualSpend = Math.min(cashReserve, targetSpend);
    if (actualSpend + 1e-9 < targetSpend) {
      weeksConstrainedByZeroCash += 1;
    }
    cashReserve -= actualSpend;
    dynamicAccumulatedBtc += actualSpend / row.price;

    let steadyValueUsd = steadyDcaBtc * row.price;
    let dynamicValueUsd = dynamicAccumulatedBtc * row.price + cashReserve;

    if (i === 0) {
      steadyNav = 1;
      dynamicNav = 1;
    } else {
      if (prevSteadyVal > 0) {
        steadyNav = Math.max(
          0,
          steadyNav * ((steadyValueUsd - weeklyUsd) / prevSteadyVal),
        );
      }
      if (prevDynamicVal > 0) {
        dynamicNav = Math.max(
          0,
          dynamicNav * ((dynamicValueUsd - weeklyUsd) / prevDynamicVal),
        );
      }
    }

    let pointPrice = row.price;
    let pointZoneId = zone.id;

    if (i === weeks - 1 && isSameDayLiveReval) {
      const vCloseSteady = steadyValueUsd;
      const vCloseDynamic = dynamicValueUsd;
      const vLiveSteady = steadyDcaBtc * finalPrice;
      const vLiveDynamic = dynamicAccumulatedBtc * finalPrice + cashReserve;

      if (vCloseSteady > 0) {
        steadyNav = Math.max(0, steadyNav * (vLiveSteady / vCloseSteady));
      }
      if (vCloseDynamic > 0) {
        dynamicNav = Math.max(0, dynamicNav * (vLiveDynamic / vCloseDynamic));
      }

      steadyValueUsd = vLiveSteady;
      dynamicValueUsd = vLiveDynamic;
      pointPrice = finalPrice;
      if (
        hasValidLiveSpot &&
        liveSpot.compositeScore !== undefined &&
        Number.isFinite(liveSpot.compositeScore)
      ) {
        score = liveSpot.compositeScore;
        pointZoneId = getCompositeZone(score).id;
      }
    }

    steadyPeakNav = Math.max(steadyPeakNav, steadyNav);
    dynamicPeakNav = Math.max(dynamicPeakNav, dynamicNav);

    const steadyDrawdownPct =
      steadyPeakNav > 0 ? Math.min(0, ((steadyNav / steadyPeakNav) - 1) * 100) : 0;
    const dynamicDrawdownPct =
      dynamicPeakNav > 0
        ? Math.min(0, ((dynamicNav / dynamicPeakNav) - 1) * 100)
        : 0;

    steadyMaxDrawdownPct = Math.min(steadyMaxDrawdownPct, steadyDrawdownPct);
    dynamicMaxDrawdownPct = Math.min(dynamicMaxDrawdownPct, dynamicDrawdownPct);

    prevSteadyVal = steadyValueUsd;
    prevDynamicVal = dynamicValueUsd;

    const dynamicEffectiveBtc = dynamicAccumulatedBtc + cashReserve / pointPrice;

    points[i] = {
      date: row.date,
      price: pointPrice,
      compositeScore: score,
      zoneId: pointZoneId,
      totalInvestedUsd: investedSoFar,
      steadyBtc: steadyDcaBtc,
      dynamicBtc: dynamicAccumulatedBtc,
      dynamicEffectiveBtc,
      steadyValueUsd,
      dynamicValueUsd,
      cashReserveUsd: cashReserve,
      steadyDrawdownPct,
      dynamicDrawdownPct,
    };
  }

  if (finalDate > lastWeekly.date) {
    const steadyValueUsd = steadyDcaBtc * finalPrice;
    const dynamicValueUsd = dynamicAccumulatedBtc * finalPrice + cashReserve;
    const dynamicEffectiveBtc = dynamicAccumulatedBtc + cashReserve / finalPrice;

    if (prevSteadyVal > 0) {
      steadyNav = Math.max(0, steadyNav * (steadyValueUsd / prevSteadyVal));
    }
    if (prevDynamicVal > 0) {
      dynamicNav = Math.max(0, dynamicNav * (dynamicValueUsd / prevDynamicVal));
    }

    steadyPeakNav = Math.max(steadyPeakNav, steadyNav);
    dynamicPeakNav = Math.max(dynamicPeakNav, dynamicNav);

    const steadyDrawdownPct =
      steadyPeakNav > 0 ? Math.min(0, ((steadyNav / steadyPeakNav) - 1) * 100) : 0;
    const dynamicDrawdownPct =
      dynamicPeakNav > 0
        ? Math.min(0, ((dynamicNav / dynamicPeakNav) - 1) * 100)
        : 0;

    steadyMaxDrawdownPct = Math.min(steadyMaxDrawdownPct, steadyDrawdownPct);
    dynamicMaxDrawdownPct = Math.min(dynamicMaxDrawdownPct, dynamicDrawdownPct);

    const trailingScore =
      hasValidLiveSpot &&
      liveSpot.compositeScore !== undefined &&
      Number.isFinite(liveSpot.compositeScore)
        ? liveSpot.compositeScore
        : useCustomWeights
          ? computeCompositeScore(lastEligible.signalScores, {
              weights: options.weights,
            }).score
          : lastEligible.compositeScore;
    const trailingZone = getCompositeZone(trailingScore);

    points.push({
      date: finalDate,
      price: finalPrice,
      compositeScore: trailingScore,
      zoneId: trailingZone.id,
      totalInvestedUsd,
      steadyBtc: steadyDcaBtc,
      dynamicBtc: dynamicAccumulatedBtc,
      dynamicEffectiveBtc,
      steadyValueUsd,
      dynamicValueUsd,
      cashReserveUsd: cashReserve,
      steadyDrawdownPct,
      dynamicDrawdownPct,
    });
  }

  const dynamicDcaBtc = dynamicAccumulatedBtc + cashReserve / finalPrice;
  const steadyFinalValueUsd = steadyDcaBtc * finalPrice;
  const dynamicFinalValueUsd = dynamicAccumulatedBtc * finalPrice + cashReserve;
  const steadyProfitUsd = steadyFinalValueUsd - totalInvestedUsd;
  const dynamicProfitUsd = dynamicFinalValueUsd - totalInvestedUsd;
  const steadyRoiPct =
    totalInvestedUsd > 0 ? (steadyProfitUsd / totalInvestedUsd) * 100 : 0;
  const dynamicRoiPct =
    totalInvestedUsd > 0 ? (dynamicProfitUsd / totalInvestedUsd) * 100 : 0;

  const btcAlphaPct =
    steadyDcaBtc > 0 ? ((dynamicDcaBtc / steadyDcaBtc) - 1) * 100 : 0;
  const steadyAvgCostUsd =
    steadyDcaBtc > 0 ? totalInvestedUsd / steadyDcaBtc : 0;
  const dynamicAvgCostUsd =
    dynamicDcaBtc > 0 ? totalInvestedUsd / dynamicDcaBtc : 0;

  return {
    summary: {
      startDate: weeklyRows[0].date,
      endDate: finalDate,
      weeks,
      totalInvestedUsd,
      steadyDcaBtc,
      dynamicDcaBtc,
      btcAlphaPct,
      steadyAvgCostUsd,
      dynamicAvgCostUsd,
    },
    steadyFinalValueUsd,
    dynamicFinalValueUsd,
    steadyProfitUsd,
    dynamicProfitUsd,
    steadyRoiPct,
    dynamicRoiPct,
    steadyMaxDrawdownPct,
    dynamicMaxDrawdownPct,
    actualDynamicBtc: dynamicAccumulatedBtc,
    unspentCashUsd: cashReserve,
    startingCashReserveUsd,
    weeksConstrainedByZeroCash,
    points,
  };
}

export interface RollingDcaWindowResult {
  startDate: ISODate;
  endDate: ISODate;
  btcAlphaPct: number;
  dynamicFinalValueUsd: number;
  steadyFinalValueUsd: number;
  won: boolean;
}

export interface RollingDcaWinRateSummary {
  wins: number;
  total: number;
  winRatePct: number;
  windows: RollingDcaWindowResult[];
}

export function computeRollingDcaWinRate(
  rows: readonly HistoryDailyRow[],
  options: {
    weeklyUsd?: number;
    startingCashReserveUsd?: number;
    multipliers?: Readonly<Record<CompositeZoneId, number>>;
    weights?: Readonly<Record<SignalId, number>>;
    firstStartYear?: number;
    horizonYears?: number;
  } = {},
): RollingDcaWinRateSummary {
  const firstDate = rows[0]?.date ?? "";
  const lastDate = rows[rows.length - 1]?.date ?? "";
  if (!firstDate || !lastDate) {
    return { wins: 0, total: 0, winRatePct: 0, windows: [] };
  }

  const firstStartYear = options.firstStartYear ?? 2012;
  const horizonYears = options.horizonYears ?? 4;
  const windows: RollingDcaWindowResult[] = [];
  let wins = 0;

  for (let year = firstStartYear; ; year += 1) {
    const startDate = `${year}-01-01`;
    const endDate = `${year + horizonYears}-01-01`;
    if (endDate > lastDate) break;
    if (firstDate > startDate) continue;

    const sim = simulateDcaEquityCurve(rows, {
      startDate,
      endDate,
      weeklyUsd: options.weeklyUsd,
      startingCashReserveUsd: options.startingCashReserveUsd,
      multipliers: options.multipliers,
      weights: options.weights,
    });
    if (sim.summary.weeks <= 0) continue;

    const won = sim.summary.btcAlphaPct > 0;
    if (won) wins += 1;
    windows.push({
      startDate,
      endDate,
      btcAlphaPct: sim.summary.btcAlphaPct,
      dynamicFinalValueUsd: sim.dynamicFinalValueUsd,
      steadyFinalValueUsd: sim.steadyFinalValueUsd,
      won,
    });
  }

  const total = windows.length;
  const winRatePct = total > 0 ? roundTo((wins / total) * 100, 1) : 0;
  return {
    wins,
    total,
    winRatePct,
    windows,
  };
}

function computeMinerBreachStats(
  rows: readonly HistoryDailyRow[],
  thresholdRatio: number,
): MinerFloorBreachStats {
  const domainPredicate = (row: HistoryDailyRow): boolean =>
    row.gaps.minerElecRatio !== null &&
    Number.isFinite(row.gaps.minerElecRatio) &&
    row.gaps.minerElecRatio > 0;
  const regimePredicate = (row: HistoryDailyRow): boolean =>
    row.gaps.minerElecRatio !== null &&
    Number.isFinite(row.gaps.minerElecRatio) &&
    row.gaps.minerElecRatio < thresholdRatio;

  const breachIndices: number[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    if (domainPredicate(rows[i]!) && regimePredicate(rows[i]!)) {
      breachIndices.push(i);
    }
  }

  // Count declustered episodes across full history (including any active open episode)
  // using the same flicker-merge + anchor-locked 365d window as computeHorizonStats.
  let totalEpisodes = 0;
  let epAnchorIndex = -1;
  for (const idx of breachIndices) {
    if (epAnchorIndex === -1 || idx >= epAnchorIndex + 365) {
      totalEpisodes += 1;
      epAnchorIndex = idx;
    }
  }

  const forward1y = computeHorizonStats(
    rows,
    domainPredicate,
    regimePredicate,
    1,
    365,
  );

  return {
    thresholdRatio,
    totalDays: breachIndices.length,
    totalEpisodes,
    forward1y,
  };
}

function computePuellBreachStats(
  rows: readonly HistoryDailyRow[],
  puellSeries: PuellMultipleSeriesResult,
  thresholdRatio: number,
): MinerFloorBreachStats {
  let byDate: Map<ISODate, number | null> | null = null;
  const resolvePuellAt = (row: HistoryDailyRow, index: number): number | null => {
    if (byDate === null) {
      const aligned = puellSeries.points[index];
      if (aligned && aligned.date === row.date) {
        return aligned.puellMultiple;
      }
      byDate = new Map();
      for (const p of puellSeries.points) {
        byDate.set(p.date, p.puellMultiple);
      }
    }
    return byDate.get(row.date) ?? null;
  };

  const domainPredicate = (row: HistoryDailyRow, index: number): boolean => {
    const val = resolvePuellAt(row, index);
    return val !== null && Number.isFinite(val) && val > 0;
  };
  const regimePredicate = (row: HistoryDailyRow, index: number): boolean => {
    const val = resolvePuellAt(row, index);
    return val !== null && Number.isFinite(val) && val < thresholdRatio;
  };

  const breachIndices: number[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    if (domainPredicate(rows[i]!, i) && regimePredicate(rows[i]!, i)) {
      breachIndices.push(i);
    }
  }

  let totalEpisodes = 0;
  let epAnchorIndex = -1;
  for (const idx of breachIndices) {
    if (epAnchorIndex === -1 || idx >= epAnchorIndex + 365) {
      totalEpisodes += 1;
      epAnchorIndex = idx;
    }
  }

  const forward1y = computeHorizonStats(
    rows,
    domainPredicate,
    regimePredicate,
    1,
    365,
  );

  return {
    thresholdRatio,
    totalDays: breachIndices.length,
    totalEpisodes,
    forward1y,
  };
}

/**
 * Computes the `/data/models.json` `minerFloor` summary metadata, including
 * explicit assumptions, latest causal readings (including companion Puell Multiple),
 * hardware efficiency milestones, and non-overlapping historical `< 1.25x` / `< 1.00x`
 * floor-breach and `< 0.50x` Puell revenue-stress stats.
 */
export function computeMinerFloorSummary(
  rows: readonly HistoryDailyRow[],
  minerSeries: MinerCostSeriesResult,
  puellSeries?: PuellMultipleSeriesResult,
): MinerFloorSummary {
  const latestPoint = minerSeries.latest;
  const resolvedPuellSeries =
    puellSeries ??
    computePuellMultipleSeries(
      rows.map((r) => ({
        date: r.date,
        priceUsd: r.price,
        blockHeight: r.blockHeight,
      })),
    );
  const latestRow = rows[rows.length - 1];
  const latestPuell =
    latestRow && resolvedPuellSeries.latest?.date !== latestRow.date
      ? (resolvedPuellSeries.points.find((p) => p.date === latestRow.date) ??
        resolvedPuellSeries.latest)
      : resolvedPuellSeries.latest;
  const asOfDate: ISODate = latestPoint?.date ?? latestRow?.date ?? MINER_ASIC_ERA_START_DATE;

  const roundNullable = (val: number | null | undefined, dec: number): number | null =>
    val !== null && val !== undefined && Number.isFinite(val) ? roundTo(val, dec) : null;

  return {
    modelVersion: MINER_COST_MODEL_VERSION,
    assumptions: {
      electricityRateUsdPerKwh: DEFAULT_ELEC_RATE_USD,
      pue: DEFAULT_PUE,
      elecToTotalCostRatio: ELEC_TO_TOTAL_COST_RATIO,
      hashRateSmaDays: MINER_HASHRATE_SMA_DAYS,
      asicEraStartDate: MINER_ASIC_ERA_START_DATE,
    },
    latest: {
      asOfDate,
      hashRateEh:
        latestPoint?.hashRateEh !== null &&
        latestPoint?.hashRateEh !== undefined &&
        Number.isFinite(latestPoint.hashRateEh)
          ? latestPoint.hashRateEh >= 1
            ? roundTo(latestPoint.hashRateEh, 2)
            : roundTo(latestPoint.hashRateEh, 6)
          : null,
      fleetEfficiencyJPerTh: roundNullable(latestPoint?.fleetEfficiencyJPerTh, 2),
      nominalDailyIssuanceBtc: roundTo(latestPoint?.nominalDailyIssuanceBtc ?? 450, 4),
      minerElecFloor: roundNullable(latestPoint?.minerElecFloor, 2),
      minerProdCost: roundNullable(latestPoint?.minerProdCost, 2),
      minerElecRatio: roundNullable(latestPoint?.minerElecRatio, 4),
      puellMultiple: roundNullable(latestPuell?.puellMultiple, 4),
      puell50Price: roundNullable(latestPuell?.puell50Price, 2),
    },
    milestones: FLEET_EFFICIENCY_MILESTONES.map((m) => ({ ...m })),
    floorStats: {
      below125x: computeMinerBreachStats(rows, 1.25),
      below100x: computeMinerBreachStats(rows, 1.0),
    },
    puellStats: {
      smaWindowDays: PUELL_SMA_WINDOW,
      below050x: computePuellBreachStats(
        rows,
        resolvedPuellSeries,
        PUELL_STRESS_THRESHOLD,
      ),
    },
  };
}
