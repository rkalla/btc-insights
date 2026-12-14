import { addDays, diffDays } from "../math.ts";
import {
  GENESIS_DATE,
  type BtcDailySeedRow,
  type CowenRoadmapPhase,
  type CyclePhaseState,
  type ISODate,
} from "../types.ts";

export interface HalvingMilestone {
  cycle: number;
  date: ISODate;
  blockHeight: number;
}

export const HALVINGS: readonly HalvingMilestone[] = [
  { cycle: 1, date: "2012-11-28", blockHeight: 210_000 },
  { cycle: 2, date: "2016-07-09", blockHeight: 420_000 },
  { cycle: 3, date: "2020-05-11", blockHeight: 630_000 },
  { cycle: 4, date: "2024-04-20", blockHeight: 840_000 },
];

const GENESIS_CYCLE: HalvingMilestone = {
  cycle: 0,
  date: GENESIS_DATE,
  blockHeight: 0,
};

export const BLOCKS_PER_HALVING_EPOCH = 210_000;
export const BLOCKS_PER_DAY = 144;

export interface HalvingCycleInfo {
  currentCycle: number;
  lastHalvingDate: ISODate;
  nextHalvingEstimateDate: ISODate;
  daysSinceHalving: number;
  daysUntilNextHalving: number;
}

export function getLastHalvingForDate(date: ISODate): HalvingMilestone {
  let lastHalving: HalvingMilestone = GENESIS_CYCLE;
  for (const h of HALVINGS) {
    if (h.date <= date) {
      lastHalving = h;
    }
  }
  return lastHalving;
}

/**
 * Resolves Bitcoin halving cycle number, last halving date, and next halving estimate
 * using canonical block-height epochs (Cycle 0 = Genesis < 210k, Cycle 1 = 210k..420k, ...,
 * Cycle 4 = 840k..1,050k, Cycle 5+ dynamically above 1,050,000).
 */
export function resolveHalvingCycleInfo(
  currentDate: ISODate,
  currentBlockHeight: number,
): HalvingCycleInfo {
  const safeHeight = Math.max(0, Math.floor(currentBlockHeight));
  const currentCycle =
    safeHeight >= BLOCKS_PER_HALVING_EPOCH
      ? Math.floor(safeHeight / BLOCKS_PER_HALVING_EPOCH)
      : 0;

  let lastHalvingDate: ISODate;
  if (currentCycle === 0) {
    lastHalvingDate = GENESIS_DATE;
  } else {
    const known = HALVINGS.find((h) => h.cycle === currentCycle);
    if (known) {
      lastHalvingDate = known.date;
    } else {
      const blocksSinceEpochStart =
        safeHeight - currentCycle * BLOCKS_PER_HALVING_EPOCH;
      const daysSinceEpochStart = Math.round(
        blocksSinceEpochStart / BLOCKS_PER_DAY,
      );
      lastHalvingDate = addDays(currentDate, -daysSinceEpochStart);
    }
  }

  const daysSinceHalving = Math.max(0, diffDays(currentDate, lastHalvingDate));
  const nextHalvingBlock = (currentCycle + 1) * BLOCKS_PER_HALVING_EPOCH;
  const remainingBlocks = Math.max(0, nextHalvingBlock - safeHeight);
  const daysUntilNextHalving = Math.round(remainingBlocks / BLOCKS_PER_DAY);
  const nextHalvingEstimateDate = addDays(currentDate, daysUntilNextHalving);

  return {
    currentCycle,
    lastHalvingDate,
    nextHalvingEstimateDate,
    daysSinceHalving,
    daysUntilNextHalving,
  };
}

/**
 * Benjamin Cowen's Fixed April 2020 Forecast (Unmodified) — non-voting historical context overlay.
 * Includes transparent realized hit/miss notes so past forecast misses are visible alongside hits.
 */
export const COWEN_ROADMAP_TITLE = "Fixed April 2020 Forecast (Unmodified)";

export const COWEN_ROADMAP: readonly CowenRoadmapPhase[] = [
  {
    period: "2019–20",
    startDate: "2019-01-01",
    endDate: "2020-12-31",
    phase: "Accumulation",
    label: "2019–20 Accumulation",
    outcomeNote: "Hit: BTC accumulated $3.2k–$12k before breaking out late 2020 (+675%).",
  },
  {
    period: "2021–22",
    startDate: "2021-01-01",
    endDate: "2022-12-31",
    phase: "Uptrend",
    label: "2021–22 Uptrend",
    outcomeNote: "Miss: Peaked Nov 2021 ($67.5k) then crashed in 2022; full 2021–22 window returned -43.8%.",
  },
  {
    period: "2023–24",
    startDate: "2023-01-01",
    endDate: "2024-12-31",
    phase: "Target",
    label: "2023–24 $100k",
    targetNote: "$100k milestone zone",
    outcomeNote: "Hit: BTC rallied from ~$16.6k to cross $100k in Dec 2024 (+465%).",
  },
  {
    period: "2025–26",
    startDate: "2025-01-01",
    endDate: "2026-12-31",
    phase: "Bear",
    label: "2025–26 Bear Market",
    outcomeNote: "Mixed: New ATH in Oct 2025 ($124.8k) before entering a deep 2026 drawdown.",
  },
  {
    period: "2027–28",
    startDate: "2027-01-01",
    endDate: "2028-12-31",
    phase: "Accumulation",
    label: "2027–28 Accumulation",
  },
  {
    period: "2029–30",
    startDate: "2029-01-01",
    endDate: "2030-12-31",
    phase: "Uptrend",
    label: "2029–30 Uptrend",
  },
  {
    period: "2031–32",
    startDate: "2031-01-01",
    endDate: "2032-12-31",
    phase: "Target",
    label: "2031–32 $300k–$500k",
    targetNote: "$300k–$500k target range",
  },
  {
    period: "2033–34",
    startDate: "2033-01-01",
    endDate: "2034-12-31",
    phase: "Bear",
    label: "2033–34 Bear",
  },
  {
    period: "2035–37",
    startDate: "2035-01-01",
    endDate: "2037-12-31",
    phase: "Accumulation",
    label: "2035–37 Accumulation",
  },
  {
    period: "2038–39",
    startDate: "2038-01-01",
    endDate: "2039-12-31",
    phase: "Uptrend",
    label: "2038–39 Uptrend",
  },
  {
    period: "2040–42",
    startDate: "2040-01-01",
    endDate: "2042-12-31",
    phase: "Target",
    label: "2040–42 $1M",
    targetNote: "$1M multi-decade horizon",
  },
];

export function getCowenPhaseForDate(date: ISODate): CowenRoadmapPhase {
  for (const milestone of COWEN_ROADMAP) {
    if (date >= milestone.startDate && date <= milestone.endDate) {
      return milestone;
    }
  }
  if (date < COWEN_ROADMAP[0].startDate) {
    return COWEN_ROADMAP[0];
  }
  return COWEN_ROADMAP[COWEN_ROADMAP.length - 1];
}

export interface BearAnaloguePoint {
  daysPostAth: number;
  drawdownPct: number;
}

export interface BearAnaloguePaths {
  cycle2018: BearAnaloguePoint[];
  cycle2022: BearAnaloguePoint[];
}

/**
 * Extracts post-ATH normalized bear drawdown curves from 2017->2018 and 2021->2022
 * for non-voting structural comparison against the active post-2025 drawdown.
 */
export function buildBearAnaloguePaths(
  rows: readonly Pick<BtcDailySeedRow, "date" | "priceUsd">[],
): BearAnaloguePaths {
  const extract = (
    peakStart: ISODate,
    peakEnd: ISODate,
    horizonDays: number,
  ): BearAnaloguePoint[] => {
    let peakIdx = -1;
    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i];
      if (r.date < peakStart || r.date > peakEnd) continue;
      if (peakIdx === -1 || r.priceUsd > rows[peakIdx].priceUsd) {
        peakIdx = i;
      }
    }
    if (peakIdx === -1) return [];
    const peakPrice = rows[peakIdx].priceUsd;
    const out: BearAnaloguePoint[] = [];
    for (let d = 0; d <= horizonDays && peakIdx + d < rows.length; d += 1) {
      out.push({
        daysPostAth: d,
        drawdownPct: ((rows[peakIdx + d].priceUsd / peakPrice) - 1) * 100,
      });
    }
    return out;
  };

  return {
    cycle2018: extract("2017-01-01", "2018-03-01", 550),
    cycle2022: extract("2021-01-01", "2022-01-01", 550),
  };
}

export function computeCyclePhaseState(
  rows: readonly Pick<BtcDailySeedRow, "date" | "priceUsd">[],
  currentDate: ISODate,
  currentPrice: number,
  currentBlockHeight: number,
): CyclePhaseState {
  const halving = resolveHalvingCycleInfo(currentDate, currentBlockHeight);

  // Find global ATH up to currentDate (and include live spot if higher).
  const firstEligible = rows[0] && rows[0].date <= currentDate ? rows[0] : null;
  let athDate = firstEligible ? firstEligible.date : currentDate;
  let athPrice = firstEligible ? firstEligible.priceUsd : currentPrice;
  for (const row of rows) {
    if (row.date > currentDate) break;
    if (row.priceUsd > athPrice) {
      athPrice = row.priceUsd;
      athDate = row.date;
    }
  }
  if (currentPrice > athPrice) {
    athPrice = currentPrice;
    athDate = currentDate;
  }

  const daysSinceAth = Math.max(0, diffDays(currentDate, athDate));
  const drawdownFromAthPct =
    athPrice > 0 ? Math.min(0, ((currentPrice / athPrice) - 1) * 100) : 0;

  return {
    currentCycle: halving.currentCycle,
    lastHalvingDate: halving.lastHalvingDate,
    nextHalvingEstimateDate: halving.nextHalvingEstimateDate,
    daysSinceHalving: halving.daysSinceHalving,
    daysUntilNextHalving: halving.daysUntilNextHalving,
    cycleAthDate: athDate,
    cycleAthPrice: athPrice,
    daysSinceAth,
    drawdownFromAthPct,
    cowenCurrentPhase: getCowenPhaseForDate(currentDate).label,
  };
}
