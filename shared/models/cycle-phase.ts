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

export const BLOCKS_PER_DAY = 144;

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
 * Benjamin Cowen's April 2020 multi-decade macro roadmap milestones.
 */
export const COWEN_ROADMAP: readonly CowenRoadmapPhase[] = [
  {
    period: "2019–20",
    startDate: "2019-01-01",
    endDate: "2020-12-31",
    phase: "Accumulation",
    label: "2019–20 Accumulation",
  },
  {
    period: "2021–22",
    startDate: "2021-01-01",
    endDate: "2022-12-31",
    phase: "Uptrend",
    label: "2021–22 Uptrend",
  },
  {
    period: "2023–24",
    startDate: "2023-01-01",
    endDate: "2024-12-31",
    phase: "Target",
    label: "2023–24 $100k",
    targetNote: "$100k milestone zone",
  },
  {
    period: "2025–26",
    startDate: "2025-01-01",
    endDate: "2026-12-31",
    phase: "Bear",
    label: "2025–26 Bear Market",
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
  const lastHalving = getLastHalvingForDate(currentDate);

  const daysSinceHalving = Math.max(0, diffDays(currentDate, lastHalving.date));
  const nextHalvingBlock =
    Math.floor(currentBlockHeight / 210_000) * 210_000 + 210_000;
  const remainingBlocks = Math.max(0, nextHalvingBlock - currentBlockHeight);
  const daysUntilNextHalving = Math.round(remainingBlocks / BLOCKS_PER_DAY);
  const nextHalvingEstimateDate = addDays(currentDate, daysUntilNextHalving);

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
    currentCycle: lastHalving.cycle,
    lastHalvingDate: lastHalving.date,
    nextHalvingEstimateDate,
    daysSinceHalving,
    daysUntilNextHalving,
    cycleAthDate: athDate,
    cycleAthPrice: athPrice,
    daysSinceAth,
    drawdownFromAthPct,
    cowenCurrentPhase: getCowenPhaseForDate(currentDate).label,
  };
}
