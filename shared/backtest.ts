import {
  CORE_SIGNAL_IDS,
  computeCompositeScore,
  getCompositeZone,
} from "./composite.ts";
import { quantile, wilsonLowerBound } from "./math.ts";
import {
  COMPOSITE_ZONES,
  CORE_SIGNAL_WEIGHTS,
  type BacktestHorizonStats,
  type CompositeZoneId,
  type DcaComparisonSummary,
  type HistoryDailyRow,
  type ISODate,
  type SignalBacktestSummary,
  type SignalId,
  type ZoneBacktestRow,
} from "./types.ts";

const HORIZONS: ReadonlyArray<{ years: 1 | 2 | 4; days: number }> = [
  { years: 1, days: 365 },
  { years: 2, days: 730 },
  { years: 4, days: 1461 },
];

export const DYNAMIC_DCA_MULTIPLIERS: Readonly<Record<CompositeZoneId, number>> = {
  "max-accumulation": 2.5,
  "strong-accumulate": 1.8,
  accumulate: 1.3,
  neutral: 1.0,
  elevated: 0.5,
  distribution: 0.2,
  "extreme-overheating": 0.0,
};

function computeHorizonStats(
  rows: readonly HistoryDailyRow[],
  predicate: (row: HistoryDailyRow, index: number) => boolean,
  horizonYears: 1 | 2 | 4,
  horizonDays: number,
): BacktestHorizonStats {
  const independentReturns: number[] = [];
  let winCount = 0;
  let nextAllowedIndex = 0;

  for (let i = 0; i + horizonDays < rows.length; i += 1) {
    if (i < nextAllowedIndex) continue;
    const entry = rows[i];
    if (!predicate(entry, i) || entry.price <= 0) continue;

    const exit = rows[i + horizonDays];
    const retPct = ((exit.price / entry.price) - 1) * 100;
    independentReturns.push(retPct);
    if (retPct > 0) winCount += 1;
    nextAllowedIndex = i + horizonDays;
  }

  const episodeCount = independentReturns.length;
  if (episodeCount === 0) {
    return {
      horizonYears,
      episodeCount: 0,
      winCount: 0,
      winRate: 0,
      wilson90Lower: 0,
      medianReturnPct: 0,
      p25ReturnPct: 0,
      p75ReturnPct: 0,
    };
  }

  const sorted = [...independentReturns].sort((a, b) => a - b);
  return {
    horizonYears,
    episodeCount,
    winCount,
    winRate: winCount / episodeCount,
    wilson90Lower: wilsonLowerBound(winCount, episodeCount),
    medianReturnPct: quantile(sorted, 0.5),
    p25ReturnPct: quantile(sorted, 0.25),
    p75ReturnPct: quantile(sorted, 0.75),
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
 * Computes 1Y, 2Y, and 4Y non-overlapping independent forward episode statistics
 * and Wilson 90% confidence lower bounds across all 7 Composite zones.
 * Excludes early warmup days with fewer than `minActiveSignals` (default 4)
 * when mature rows exist so thin-history 2010 artifacts do not skew zone medians.
 */
export function computeZoneBacktests(
  rows: readonly HistoryDailyRow[],
  options: { minActiveSignals?: number } = {},
): ZoneBacktestRow[] {
  const minActive = options.minActiveSignals ?? 4;
  const matureRows = rows.filter((r) => countActiveSignals(r) >= minActive);
  const targetRows = matureRows.length > 0 ? matureRows : rows;

  const totalDays = Math.max(1, targetRows.length);
  const rowZones: CompositeZoneId[] = new Array(targetRows.length);
  const zoneCounts = new Map<CompositeZoneId, number>();

  for (let i = 0; i < targetRows.length; i += 1) {
    const zoneId = getCompositeZone(targetRows[i].compositeScore).id;
    rowZones[i] = zoneId;
    zoneCounts.set(zoneId, (zoneCounts.get(zoneId) ?? 0) + 1);
  }

  return COMPOSITE_ZONES.map((zone) => {
    const daysInZone = zoneCounts.get(zone.id) ?? 0;

    const horizons = HORIZONS.map(({ years, days }) =>
      computeHorizonStats(
        targetRows,
        (_row, index) => rowZones[index] === zone.id,
        years,
        days,
      ),
    );

    return {
      zoneId: zone.id,
      label: zone.label,
      daysInZone,
      sharePct: (daysInZone / totalDays) * 100,
      horizons,
    };
  });
}

export const DEFAULT_SIGNAL_BACKTEST_START_DATE: ISODate = "2012-01-01";

/**
 * Computes non-overlapping forward returns when each individual core signal
 * enters Value territory (score <= valueThresholdScore, default 30).
 * Defaults to 2012-01-01–Present (matching SignalGrid's detailed backtests) to
 * avoid illiquid 2010–2011 penny-BTC artifacts; pass `startDate: null` for full history.
 */
export function computeSignalBacktests(
  rows: readonly HistoryDailyRow[],
  valueThresholdScore = 30,
  options: { startDate?: ISODate | null } = {},
): SignalBacktestSummary[] {
  const startDate =
    options.startDate === undefined
      ? DEFAULT_SIGNAL_BACKTEST_START_DATE
      : options.startDate;
  const targetRows =
    startDate && startDate.length > 0
      ? rows.filter((r) => r.date >= startDate)
      : rows;
  const resolvedStart = targetRows[0]?.date ?? startDate ?? "";

  return CORE_SIGNAL_IDS.map((signalId) => ({
    signalId,
    startDate: resolvedStart,
    valueThresholdScore,
    horizons: HORIZONS.map(({ years, days }) =>
      computeHorizonStats(
        targetRows,
        (row) => {
          const s = row.signalScores[signalId];
          return s !== null && s <= valueThresholdScore;
        },
        years,
        days,
      ),
    ),
  }));
}

/**
 * Zero-look-ahead equal-capital comparison between Steady Weekly DCA ($weeklyUsd/week)
 * and Causal Signal-Weighted Dry-Powder DCA.
 * Each week $weeklyUsd accrues to a cash reserve and up to `weeklyUsd * multiplier`
 * is deployed from available cash; any unspent cash at the end of the window is valued
 * at the final price so total capital is 100% identical with zero future knowledge.
 */
export function simulateDcaComparison(
  rows: readonly HistoryDailyRow[],
  options: {
    startDate?: string;
    weeklyUsd?: number;
    multipliers?: Readonly<Record<CompositeZoneId, number>>;
  } = {},
): DcaComparisonSummary {
  const defaultStart =
    rows.some((r) => r.date >= "2018-01-01") ? "2018-01-01" : rows[0]?.date ?? "";
  const startDate = options.startDate ?? defaultStart;
  const weeklyUsd = options.weeklyUsd ?? 100;
  const multipliers = options.multipliers ?? DYNAMIC_DCA_MULTIPLIERS;

  const eligible = rows.filter((r) => r.date >= startDate && r.price > 0);
  const weeklyRows: HistoryDailyRow[] = [];
  for (let i = 0; i < eligible.length; i += 7) {
    weeklyRows.push(eligible[i]);
  }

  if (weeklyRows.length === 0) {
    return {
      startDate,
      endDate: startDate,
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
  const totalInvestedUsd = weeks * weeklyUsd;

  let steadyDcaBtc = 0;
  let cashReserve = 0;
  let dynamicAccumulatedBtc = 0;

  for (let i = 0; i < weeks; i += 1) {
    const row = weeklyRows[i];
    steadyDcaBtc += weeklyUsd / row.price;

    const zone = getCompositeZone(row.compositeScore);
    const targetSpend = weeklyUsd * multipliers[zone.id];
    cashReserve += weeklyUsd;
    const actualSpend = Math.min(cashReserve, targetSpend);
    cashReserve -= actualSpend;
    dynamicAccumulatedBtc += actualSpend / row.price;
  }

  const finalPrice = weeklyRows[weeks - 1].price;
  const dynamicDcaBtc = dynamicAccumulatedBtc + cashReserve / finalPrice;

  const btcAlphaPct =
    steadyDcaBtc > 0 ? ((dynamicDcaBtc / steadyDcaBtc) - 1) * 100 : 0;
  const steadyAvgCostUsd =
    steadyDcaBtc > 0 ? totalInvestedUsd / steadyDcaBtc : 0;
  const dynamicAvgCostUsd =
    dynamicDcaBtc > 0 ? totalInvestedUsd / dynamicDcaBtc : 0;

  return {
    startDate: weeklyRows[0].date,
    endDate: weeklyRows[weeklyRows.length - 1].date,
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
  zones: ZoneBacktestRow[];
  signals: SignalBacktestSummary[];
  dcaComparison: DcaComparisonSummary;
} {
  return {
    zones: computeZoneBacktests(rows),
    signals: computeSignalBacktests(rows),
    dcaComparison: simulateDcaComparison(rows),
  };
}

export interface SignalDetailedBacktest {
  signalId: SignalId;
  startDate: ISODate;
  valueThresholdScore: number;
  overheatedThresholdScore: number;
  valueHorizons: BacktestHorizonStats[];
  overheatedHorizons: BacktestHorizonStats[];
}

/**
 * Computes non-overlapping 1Y / 2Y / 4Y forward return statistics with Wilson 90%
 * lower bounds when each core signal signals Value (<= valueThresholdScore) vs.
 * Overheated (>= overheatedThresholdScore). Defaults to 2012-01-01–Present to
 * avoid illiquid 2010–2011 penny-BTC artifacts; pass `startDate: null` for full history.
 */
export function computeSignalDetailedBacktests(
  rows: readonly HistoryDailyRow[],
  options: {
    startDate?: ISODate | null;
    valueThresholdScore?: number;
    overheatedThresholdScore?: number;
  } = {},
): SignalDetailedBacktest[] {
  const startDate =
    options.startDate === undefined
      ? DEFAULT_SIGNAL_BACKTEST_START_DATE
      : options.startDate;
  const valueThresholdScore = options.valueThresholdScore ?? 30;
  const overheatedThresholdScore = options.overheatedThresholdScore ?? 70;
  const targetRows =
    startDate && startDate.length > 0
      ? rows.filter((r) => r.date >= startDate)
      : rows;
  const resolvedStart = targetRows[0]?.date ?? startDate ?? "";

  return CORE_SIGNAL_IDS.map((signalId) => ({
    signalId,
    startDate: resolvedStart,
    valueThresholdScore,
    overheatedThresholdScore,
    valueHorizons: HORIZONS.map(({ years, days }) =>
      computeHorizonStats(
        targetRows,
        (row) => {
          const s = row.signalScores[signalId];
          return s !== null && s <= valueThresholdScore;
        },
        years,
        days,
      ),
    ),
    overheatedHorizons: HORIZONS.map(({ years, days }) =>
      computeHorizonStats(
        targetRows,
        (row) => {
          const s = row.signalScores[signalId];
          return s !== null && s >= overheatedThresholdScore;
        },
        years,
        days,
      ),
    ),
  }));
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
  steadyMaxDrawdownPct: number;
  dynamicMaxDrawdownPct: number;
  unspentCashUsd: number;
  points: DcaEquityPoint[];
}

export function areDefaultSignalWeights(
  weights: Readonly<Record<SignalId, number>> | null | undefined,
): boolean {
  if (!weights) return true;
  for (const id of CORE_SIGNAL_IDS) {
    const val = weights[id];
    if (!Number.isFinite(val)) return false;
    if (Math.abs(val - CORE_SIGNAL_WEIGHTS[id]) > 1e-9) return false;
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
    multipliers?: Readonly<Record<CompositeZoneId, number>>;
    weights?: Readonly<Record<SignalId, number>>;
    goldDrivenByDate?: ReadonlyMap<ISODate, boolean>;
  } = {},
): DcaSimulationResult {
  const defaultStart =
    rows.some((r) => r.date >= "2018-01-01") ? "2018-01-01" : rows[0]?.date ?? "";
  const startDate = options.startDate ?? defaultStart;
  const endDate = options.endDate;
  const weeklyUsd =
    options.weeklyUsd !== undefined &&
    Number.isFinite(options.weeklyUsd) &&
    options.weeklyUsd > 0
      ? options.weeklyUsd
      : 100;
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
      steadyMaxDrawdownPct: 0,
      dynamicMaxDrawdownPct: 0,
      unspentCashUsd: 0,
      points: [],
    };
  }

  const weeks = weeklyRows.length;
  const totalInvestedUsd = weeks * weeklyUsd;

  let steadyDcaBtc = 0;
  let cashReserve = 0;
  let dynamicAccumulatedBtc = 0;
  let steadyPeakValueUsd = 0;
  let dynamicPeakValueUsd = 0;
  let steadyMaxDrawdownPct = 0;
  let dynamicMaxDrawdownPct = 0;

  const points: DcaEquityPoint[] = new Array(weeks);

  for (let i = 0; i < weeks; i += 1) {
    const row = weeklyRows[i];
    const investedSoFar = (i + 1) * weeklyUsd;

    steadyDcaBtc += weeklyUsd / row.price;

    const score = useCustomWeights
      ? computeCompositeScore(row.signalScores, {
          weights: options.weights,
          goldDriven: options.goldDrivenByDate?.get(row.date) ?? false,
        }).score
      : row.compositeScore;
    const zone = getCompositeZone(score);
    const targetSpend = weeklyUsd * multipliers[zone.id];
    cashReserve += weeklyUsd;
    const actualSpend = Math.min(cashReserve, targetSpend);
    cashReserve -= actualSpend;
    dynamicAccumulatedBtc += actualSpend / row.price;

    const steadyValueUsd = steadyDcaBtc * row.price;
    const dynamicValueUsd = dynamicAccumulatedBtc * row.price + cashReserve;
    const dynamicEffectiveBtc = dynamicAccumulatedBtc + cashReserve / row.price;

    if (steadyValueUsd > steadyPeakValueUsd) {
      steadyPeakValueUsd = steadyValueUsd;
    }
    if (dynamicValueUsd > dynamicPeakValueUsd) {
      dynamicPeakValueUsd = dynamicValueUsd;
    }

    const steadyDrawdownPct =
      steadyPeakValueUsd > 0
        ? ((steadyValueUsd / steadyPeakValueUsd) - 1) * 100
        : 0;
    const dynamicDrawdownPct =
      dynamicPeakValueUsd > 0
        ? ((dynamicValueUsd / dynamicPeakValueUsd) - 1) * 100
        : 0;

    if (steadyDrawdownPct < steadyMaxDrawdownPct) {
      steadyMaxDrawdownPct = steadyDrawdownPct;
    }
    if (dynamicDrawdownPct < dynamicMaxDrawdownPct) {
      dynamicMaxDrawdownPct = dynamicDrawdownPct;
    }

    points[i] = {
      date: row.date,
      price: row.price,
      compositeScore: score,
      zoneId: zone.id,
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

  const finalPrice = weeklyRows[weeks - 1].price;
  const dynamicDcaBtc = dynamicAccumulatedBtc + cashReserve / finalPrice;
  const steadyFinalValueUsd = steadyDcaBtc * finalPrice;
  const dynamicFinalValueUsd = dynamicDcaBtc * finalPrice;

  const btcAlphaPct =
    steadyDcaBtc > 0 ? ((dynamicDcaBtc / steadyDcaBtc) - 1) * 100 : 0;
  const steadyAvgCostUsd =
    steadyDcaBtc > 0 ? totalInvestedUsd / steadyDcaBtc : 0;
  const dynamicAvgCostUsd =
    dynamicDcaBtc > 0 ? totalInvestedUsd / dynamicDcaBtc : 0;

  return {
    summary: {
      startDate: weeklyRows[0].date,
      endDate: weeklyRows[weeklyRows.length - 1].date,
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
    steadyMaxDrawdownPct,
    dynamicMaxDrawdownPct,
    unspentCashUsd: cashReserve,
    points,
  };
}
