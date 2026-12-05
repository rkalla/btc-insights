import { clamp, daysSinceGenesis, fitOls } from "../math.ts";
import type {
  BtcDailySeedRow,
  ForwardPeakTarget,
  ISODate,
  OlsFitStats,
} from "../types.ts";

interface PeakWindowSpec {
  label: string;
  startDate: string;
  endDate: string;
}

const INSTITUTIONAL_PEAK_WINDOWS: readonly PeakWindowSpec[] = [
  { label: "Cycle 2 Peak (Dec 2017)", startDate: "2017-01-01", endDate: "2018-03-01" },
  { label: "Cycle 3 Peak (Nov 2021)", startDate: "2021-01-01", endDate: "2022-01-01" },
  { label: "Cycle 4 Peak (Oct 2025)", startDate: "2024-01-01", endDate: "2026-01-01" },
];

export const DEFAULT_TROUGH_MULTIPLIER = 0.2087;

export interface PeakAnchor {
  label: string;
  date: ISODate;
  price: number;
  daysSinceGenesis: number;
}

export interface LogLogPeaksPointResult {
  peak: number | null;
  trough: number | null;
  gapPct: number | null;
  score: number | null;
}

export interface LogLogPeaksSeriesOutput {
  anchors: PeakAnchor[];
  peakOls: OlsFitStats;
  troughMultiplier: number;
  cycleTargets: ForwardPeakTarget[];
  points: LogLogPeaksPointResult[];
}

export function extractPeakAnchors(
  rows: readonly Pick<BtcDailySeedRow, "date" | "priceUsd">[],
): PeakAnchor[] {
  const anchors: PeakAnchor[] = [];
  for (const spec of INSTITUTIONAL_PEAK_WINDOWS) {
    let best: (typeof rows)[number] | null = null;
    for (const row of rows) {
      if (row.date < spec.startDate || row.date > spec.endDate) continue;
      if (!best || row.priceUsd > best.priceUsd) {
        best = row;
      }
    }
    if (best) {
      anchors.push({
        label: spec.label,
        date: best.date,
        price: best.priceUsd,
        daysSinceGenesis: daysSinceGenesis(best.date),
      });
    }
  }
  return anchors;
}

export function evaluateLogLogPeak(peakOls: OlsFitStats, date: ISODate): number {
  const days = daysSinceGenesis(date);
  return 10 ** (peakOls.intercept + peakOls.slope * Math.log10(days));
}

export function computeTroughMultiplier(
  rows: readonly Pick<BtcDailySeedRow, "date" | "priceUsd">[],
  peakOls: OlsFitStats,
): number {
  let bear2022: (typeof rows)[number] | null = null;
  for (const row of rows) {
    if (row.date < "2022-01-01" || row.date > "2023-06-01") continue;
    if (!bear2022 || row.priceUsd < bear2022.priceUsd) {
      bear2022 = row;
    }
  }
  if (!bear2022) return DEFAULT_TROUGH_MULTIPLIER;
  const peakAtLow = evaluateLogLogPeak(peakOls, bear2022.date);
  return peakAtLow > 0 ? clamp(bear2022.priceUsd / peakAtLow, 0.12, 0.45) : DEFAULT_TROUGH_MULTIPLIER;
}

export function scoreLogLogPeaks(
  price: number,
  peak: number,
  trough: number,
): number {
  const logPeak = Math.log10(Math.max(1e-9, peak));
  const logTrough = Math.log10(Math.max(1e-9, trough));
  const logPrice = Math.log10(Math.max(1e-9, price));
  const span = logPeak - logTrough;
  if (span <= 0) return 50;
  return clamp(((logPrice - logTrough) / span) * 100, 0, 100);
}

export function buildForwardPeakTargets(
  peakOls: OlsFitStats,
): ForwardPeakTarget[] {
  // Industry halving-epoch numbering: Cycle 5 (2028-2032), Cycle 6 (2032-2036), Cycle 7 (2036-2040).
  const cycles: Array<{ cycle: number; year: number }> = [
    { cycle: 5, year: 2029 },
    { cycle: 6, year: 2033 },
    { cycle: 7, year: 2037 },
  ];
  return cycles.map(({ cycle, year }) => {
    const lowEstimate = evaluateLogLogPeak(peakOls, `${year}-01-15`);
    const midEstimate = evaluateLogLogPeak(peakOls, `${year}-07-15`);
    const highEstimate = evaluateLogLogPeak(peakOls, `${year}-11-15`);
    return {
      cycle,
      year,
      date: `${year}-07-15`,
      lowEstimate,
      highEstimate,
      midEstimate,
    };
  });
}

/**
 * Walk-forward Post-2017 Diminishing-Return Log-Log Model (P ∝ days^~2.96–2.98).
 */
export function computeLogLogPeaksSeries(
  rows: readonly Pick<BtcDailySeedRow, "date" | "priceUsd">[],
): LogLogPeaksSeriesOutput {
  const anchors = extractPeakAnchors(rows);
  if (anchors.length < 2) {
    throw new Error(`Log-Log Peaks requires >= 2 peak anchors (got ${anchors.length})`);
  }

  const peakOls = fitOls(
    anchors.map((a) => Math.log10(a.daysSinceGenesis)),
    anchors.map((a) => Math.log10(a.price)),
  );
  const troughMultiplier = computeTroughMultiplier(rows, peakOls);

  const points: LogLogPeaksPointResult[] = [];
  let cachedCount = -1;
  let activeFit: OlsFitStats | null = null;
  let activeTroughMult = DEFAULT_TROUGH_MULTIPLIER;

  for (const row of rows) {
    let availableCount = 0;
    for (const anchor of anchors) {
      if (anchor.date <= row.date) availableCount += 1;
    }

    if (availableCount < 2) {
      points.push({ peak: null, trough: null, gapPct: null, score: null });
      continue;
    }

    if (availableCount !== cachedCount) {
      const subset = anchors.slice(0, availableCount);
      activeFit = fitOls(
        subset.map((a) => Math.log10(a.daysSinceGenesis)),
        subset.map((a) => Math.log10(a.price)),
      );
      activeTroughMult =
        availableCount >= 3 ? troughMultiplier : DEFAULT_TROUGH_MULTIPLIER;
      cachedCount = availableCount;
    }

    const peak = evaluateLogLogPeak(activeFit!, row.date);
    const trough = peak * activeTroughMult;
    const gapPct = ((row.priceUsd / peak) - 1) * 100;
    const score = scoreLogLogPeaks(row.priceUsd, peak, trough);

    points.push({ peak, trough, gapPct, score });
  }

  return {
    anchors,
    peakOls,
    troughMultiplier,
    cycleTargets: buildForwardPeakTargets(peakOls),
    points,
  };
}
