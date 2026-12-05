import { CORE_SIGNAL_IDS, getCompositeZone } from "./composite.ts";
import { quantile, wilsonLowerBound } from "./math.ts";
import {
  COMPOSITE_ZONES,
  type BacktestHorizonStats,
  type CompositeZoneId,
  type DcaComparisonSummary,
  type HistoryDailyRow,
  type SignalBacktestSummary,
  type ZoneBacktestRow,
} from "./types.ts";

const HORIZONS: ReadonlyArray<{ years: 1 | 2 | 4; days: number }> = [
  { years: 1, days: 365 },
  { years: 2, days: 730 },
  { years: 4, days: 1461 },
];

const DYNAMIC_DCA_MULTIPLIERS: Readonly<Record<CompositeZoneId, number>> = {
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

/**
 * Computes 1Y, 2Y, and 4Y non-overlapping independent forward episode statistics
 * and Wilson 90% confidence lower bounds across all 7 Composite zones.
 */
export function computeZoneBacktests(
  rows: readonly HistoryDailyRow[],
): ZoneBacktestRow[] {
  const totalDays = Math.max(1, rows.length);
  const rowZones: CompositeZoneId[] = new Array(rows.length);
  const zoneCounts = new Map<CompositeZoneId, number>();

  for (let i = 0; i < rows.length; i += 1) {
    const zoneId = getCompositeZone(rows[i].compositeScore).id;
    rowZones[i] = zoneId;
    zoneCounts.set(zoneId, (zoneCounts.get(zoneId) ?? 0) + 1);
  }

  return COMPOSITE_ZONES.map((zone) => {
    const daysInZone = zoneCounts.get(zone.id) ?? 0;

    const horizons = HORIZONS.map(({ years, days }) =>
      computeHorizonStats(
        rows,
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

/**
 * Computes non-overlapping forward returns when each individual core signal
 * enters Value territory (score <= valueThresholdScore, default 30).
 */
export function computeSignalBacktests(
  rows: readonly HistoryDailyRow[],
  valueThresholdScore = 30,
): SignalBacktestSummary[] {
  return CORE_SIGNAL_IDS.map((signalId) => ({
    signalId,
    valueThresholdScore,
    horizons: HORIZONS.map(({ years, days }) =>
      computeHorizonStats(
        rows,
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
 * Equal-capital comparison between Steady Weekly DCA ($weeklyUsd/week)
 * and Signal-Weighted Dynamic DCA normalized to identical total USD invested.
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
    rows.some((r) => r.date >= "2015-01-01") ? "2015-01-01" : rows[0]?.date ?? "";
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
  let rawDynamicWeightSum = 0;
  const rawDynamicWeights = new Array<number>(weeks);

  for (let i = 0; i < weeks; i += 1) {
    const row = weeklyRows[i];
    steadyDcaBtc += weeklyUsd / row.price;

    const zone = getCompositeZone(row.compositeScore);
    const mult = multipliers[zone.id];
    rawDynamicWeights[i] = mult;
    rawDynamicWeightSum += mult;
  }

  let dynamicDcaBtc = 0;
  if (rawDynamicWeightSum > 0) {
    for (let i = 0; i < weeks; i += 1) {
      const usdAllocation =
        (rawDynamicWeights[i] / rawDynamicWeightSum) * totalInvestedUsd;
      dynamicDcaBtc += usdAllocation / weeklyRows[i].price;
    }
  } else {
    dynamicDcaBtc = steadyDcaBtc;
  }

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
