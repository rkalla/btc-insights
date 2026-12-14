import {
  clamp,
  computeEwmaPercentileSeries,
  ewmaPercentileFromHistory,
  type EwmaPercentileHistory,
} from "../math.ts";
import type {
  BtcDailySeedRow,
  GoldDailySeedRow,
  ISODate,
} from "../types.ts";
import { VALUATION_EWMA_HALF_LIFE_DAYS } from "./power-law.ts";

/** 4-year (1,460-day) multi-year rolling window for trend-adjusted BTC/Gold log-valuation. */
export const BTC_GOLD_Z_WINDOW = 1460;
export const BTC_GOLD_EWMA_WARMUP_DAYS = 30;
export const GOLD_DRIVEN_SHARE_THRESHOLD = 0.15;
export const GOLD_CROSS_TOLERANCE_Z = 0.15;

export interface BtcGoldCrossAnchor {
  date: ISODate;
  btcPrice: number;
  goldPrice: number;
  ratio: number;
  direction?: "down" | "up";
}

export interface BtcGoldPrevClose {
  date: ISODate;
  btcPrice: number;
  goldPrice: number;
  ratio: number;
  zScore: number;
}

export interface BtcGoldPointResult {
  ratio: number;
  mean4yLog: number | null;
  std4yLog: number | null;
  zScore: number | null;
  score: number | null;
  goldDriven: boolean;
  goldDirection: "down" | "up" | null;
  goldShare: number;
  btcLegPct: number;
  goldLegPct: number;
  crossDate: ISODate | null;
}

export interface BtcGoldSeriesOutput {
  points: BtcGoldPointResult[];
  lastCrossAnchor: BtcGoldCrossAnchor | null;
  prevDayClose: BtcGoldPrevClose | null;
  priorDayLastCrossAnchor: BtcGoldCrossAnchor | null;
  priorDayClose: BtcGoldPrevClose | null;
  tailLogRatios: number[];
  zScoreHistory: EwmaPercentileHistory;
}

export function scoreBtcGoldZ(zScore: number): number {
  return clamp(((zScore + 2.5) / 5.0) * 100, 0, 100);
}

/**
 * Symmetric Gold-Move Decomposition Guard:
 * Decomposes log(R_t / R_cross) = log(BTC_t / BTC_cross) - log(Gold_t / Gold_cross).
 * - Downward regime (z <= +0.15): flags goldDriven if Gold rising accounts for >15% of BTC/Gold cheapening.
 * - Upward regime (z >= -0.15): flags goldDriven if Gold falling accounts for >15% of BTC/Gold richening.
 */
export function evaluateGoldMoveGuard(
  btcPrice: number,
  goldPrice: number,
  zScore: number,
  crossAnchor: BtcGoldCrossAnchor | null,
): {
  goldDriven: boolean;
  goldDirection: "down" | "up" | null;
  goldShare: number;
  btcLegPct: number;
  goldLegPct: number;
} {
  if (
    !crossAnchor ||
    !Number.isFinite(zScore) ||
    !Number.isFinite(btcPrice) ||
    btcPrice <= 0 ||
    !Number.isFinite(goldPrice) ||
    goldPrice <= 0 ||
    !Number.isFinite(crossAnchor.btcPrice) ||
    crossAnchor.btcPrice <= 0 ||
    !Number.isFinite(crossAnchor.goldPrice) ||
    crossAnchor.goldPrice <= 0
  ) {
    return {
      goldDriven: false,
      goldDirection: null,
      goldShare: 0,
      btcLegPct: 0,
      goldLegPct: 0,
    };
  }

  const direction = crossAnchor.direction ?? "down";
  if (direction === "down" && zScore > GOLD_CROSS_TOLERANCE_Z) {
    return {
      goldDriven: false,
      goldDirection: null,
      goldShare: 0,
      btcLegPct: 0,
      goldLegPct: 0,
    };
  }
  if (direction === "up" && zScore < -GOLD_CROSS_TOLERANCE_Z) {
    return {
      goldDriven: false,
      goldDirection: null,
      goldShare: 0,
      btcLegPct: 0,
      goldLegPct: 0,
    };
  }

  const dBtc = Math.log(btcPrice / crossAnchor.btcPrice);
  const dGold = Math.log(goldPrice / crossAnchor.goldPrice);
  const dRatio = dBtc - dGold;
  const btcLegPct = (Math.exp(dBtc) - 1) * 100;
  const goldLegPct = (Math.exp(dGold) - 1) * 100;

  if (direction === "down" && dRatio < 0 && dGold > 0) {
    const goldShare = dGold / -dRatio;
    return {
      goldDriven: goldShare > GOLD_DRIVEN_SHARE_THRESHOLD,
      goldDirection: "down",
      goldShare,
      btcLegPct,
      goldLegPct,
    };
  }

  if (direction === "up" && dRatio > 0 && dGold < 0) {
    const goldShare = -dGold / dRatio;
    return {
      goldDriven: goldShare > GOLD_DRIVEN_SHARE_THRESHOLD,
      goldDirection: "up",
      goldShare,
      btcLegPct,
      goldLegPct,
    };
  }

  return {
    goldDriven: false,
    goldDirection: null,
    goldShare: 0,
    btcLegPct,
    goldLegPct,
  };
}

/**
 * Reformulated v3 BTC/Gold non-voting context overlay:
 * Computes 4-year (1,460-day) rolling log-ratio Z-score normalized via causal
 * EWMA-weighted empirical percentile (HL = 3.0Y) with symmetric Gold-Move Guard.
 */
export function computeBtcGoldSeries(
  btcRows: readonly Pick<BtcDailySeedRow, "date" | "priceUsd">[],
  goldRows: readonly Pick<GoldDailySeedRow, "date" | "closeUsd">[],
  options: { halfLifeDays?: number } = {},
): BtcGoldSeriesOutput {
  if (btcRows.length !== goldRows.length) {
    throw new Error(
      `BTC (${btcRows.length}) and Gold (${goldRows.length}) row lengths must match`,
    );
  }
  const halfLifeDays = options.halfLifeDays ?? VALUATION_EWMA_HALF_LIFE_DAYS;

  const ratios = new Array<number>(btcRows.length);
  const logRatios = new Array<number>(btcRows.length);
  const zScores = new Array<number | null>(btcRows.length).fill(null);
  const intermediate: Array<{
    ratio: number;
    mean4yLog: number | null;
    std4yLog: number | null;
    zScore: number | null;
    goldDriven: boolean;
    goldDirection: "down" | "up" | null;
    goldShare: number;
    btcLegPct: number;
    goldLegPct: number;
    crossDate: ISODate | null;
  }> = [];

  let prevZ: number | null = null;
  let lastCross: BtcGoldCrossAnchor | null = null;
  let prevDayClose: BtcGoldPrevClose | null = null;
  let priorDayLastCrossAnchor: BtcGoldCrossAnchor | null = null;
  let priorDayClose: BtcGoldPrevClose | null = null;

  for (let i = 0; i < btcRows.length; i += 1) {
    if (i === btcRows.length - 1) {
      priorDayLastCrossAnchor = lastCross;
      priorDayClose = prevDayClose;
    }

    const btc = btcRows[i];
    const gold = goldRows[i];
    if (btc.date !== gold.date) {
      throw new Error(`Date mismatch at index ${i}: ${btc.date} vs ${gold.date}`);
    }
    if (!Number.isFinite(btc.priceUsd) || btc.priceUsd <= 0) {
      throw new Error(`Invalid BTC price at ${btc.date}: ${btc.priceUsd}`);
    }
    if (!Number.isFinite(gold.closeUsd) || gold.closeUsd <= 0) {
      throw new Error(`Invalid Gold price at ${gold.date}: ${gold.closeUsd}`);
    }

    const ratio = btc.priceUsd / gold.closeUsd;
    ratios[i] = ratio;
    logRatios[i] = Math.log(ratio);

    if (i < BTC_GOLD_Z_WINDOW - 1) {
      intermediate.push({
        ratio,
        mean4yLog: null,
        std4yLog: null,
        zScore: null,
        goldDriven: false,
        goldDirection: null,
        goldShare: 0,
        btcLegPct: 0,
        goldLegPct: 0,
        crossDate: null,
      });
      continue;
    }

    const winStart = i - BTC_GOLD_Z_WINDOW + 1;
    let winSum = 0;
    for (let j = winStart; j <= i; j += 1) {
      winSum += logRatios[j];
    }
    const mean4yLog = winSum / BTC_GOLD_Z_WINDOW;
    let sq = 0;
    for (let j = winStart; j <= i; j += 1) {
      const diff = logRatios[j] - mean4yLog;
      sq += diff * diff;
    }
    const std4yLog = Math.sqrt(sq / BTC_GOLD_Z_WINDOW);
    const zScore = std4yLog > 0 ? (logRatios[i] - mean4yLog) / std4yLog : 0;
    zScores[i] = zScore;

    // Symmetric cross detection: detect either downward (prevZ >= 0 -> z < 0)
    // or upward (prevZ <= 0 -> z > 0) crosses and clear stale opposite anchors.
    if (i > 0 && prevZ !== null && prevZ >= 0 && zScore < 0) {
      lastCross = {
        date: btcRows[i - 1].date,
        btcPrice: btcRows[i - 1].priceUsd,
        goldPrice: goldRows[i - 1].closeUsd,
        ratio: ratios[i - 1],
        direction: "down",
      };
    } else if (i > 0 && prevZ !== null && prevZ <= 0 && zScore > 0) {
      lastCross = {
        date: btcRows[i - 1].date,
        btcPrice: btcRows[i - 1].priceUsd,
        goldPrice: goldRows[i - 1].closeUsd,
        ratio: ratios[i - 1],
        direction: "up",
      };
    } else if (
      lastCross?.direction === "down" &&
      zScore > GOLD_CROSS_TOLERANCE_Z
    ) {
      lastCross = null;
    } else if (
      lastCross?.direction === "up" &&
      zScore < -GOLD_CROSS_TOLERANCE_Z
    ) {
      lastCross = null;
    }

    const guard = evaluateGoldMoveGuard(
      btc.priceUsd,
      gold.closeUsd,
      zScore,
      lastCross,
    );

    intermediate.push({
      ratio,
      mean4yLog,
      std4yLog,
      zScore,
      goldDriven: guard.goldDriven,
      goldDirection: guard.goldDirection,
      goldShare: guard.goldShare,
      btcLegPct: guard.btcLegPct,
      goldLegPct: guard.goldLegPct,
      crossDate: lastCross ? lastCross.date : null,
    });

    prevDayClose = {
      date: btc.date,
      btcPrice: btc.priceUsd,
      goldPrice: gold.closeUsd,
      ratio,
      zScore,
    };
    prevZ = zScore;
  }

  const { scores, history: zScoreHistory } = computeEwmaPercentileSeries(
    zScores,
    halfLifeDays,
    BTC_GOLD_EWMA_WARMUP_DAYS,
  );

  const points: BtcGoldPointResult[] = intermediate.map((pt, i) => ({
    ...pt,
    score: scores[i] !== null ? clamp(scores[i]!, 0, 100) : null,
  }));

  return {
    points,
    lastCrossAnchor: lastCross,
    prevDayClose,
    priorDayLastCrossAnchor,
    priorDayClose,
    tailLogRatios: logRatios.slice(-BTC_GOLD_Z_WINDOW),
    zScoreHistory,
  };
}

/**
 * Evaluates a live BTC/Gold observation using the exact 4Y rolling log-Z + EWMA percentile
 * and symmetric Gold-Move Guard.
 */
export function scoreLiveBtcGold(
  liveBtcUsd: number,
  liveGoldUsd: number,
  tailLogRatios: readonly number[],
  zScoreHistory: EwmaPercentileHistory,
  lastCrossAnchor: BtcGoldCrossAnchor | null,
  prevDayClose: BtcGoldPrevClose | null = null,
  options: {
    replaceLast?: boolean;
    deltaDays?: number;
    priorAnchor?: BtcGoldCrossAnchor | null;
    priorPrevClose?: BtcGoldPrevClose | null;
  } = {},
): BtcGoldPointResult {
  if (!Number.isFinite(liveBtcUsd) || liveBtcUsd <= 0) {
    throw new Error(`Invalid live BTC price: ${liveBtcUsd}`);
  }
  if (!Number.isFinite(liveGoldUsd) || liveGoldUsd <= 0) {
    throw new Error(`Invalid live Gold price: ${liveGoldUsd}`);
  }
  const ratio = liveBtcUsd / liveGoldUsd;
  const logRatio = Math.log(ratio);
  const baseLogs = options.replaceLast
    ? tailLogRatios.slice(0, -1)
    : tailLogRatios;
  const window = [...baseLogs.slice(-(BTC_GOLD_Z_WINDOW - 1)), logRatio];
  const n = window.length;
  const mean4yLog = window.reduce((acc, r) => acc + r, 0) / n;
  let sq = 0;
  for (const r of window) {
    const diff = r - mean4yLog;
    sq += diff * diff;
  }
  const std4yLog = Math.sqrt(sq / n);
  const zScore = std4yLog > 0 ? (logRatio - mean4yLog) / std4yLog : 0;

  const hasPriorState =
    options.priorAnchor !== undefined || options.priorPrevClose !== undefined;
  const baseAnchor =
    options.replaceLast && options.priorAnchor !== undefined
      ? options.priorAnchor
      : lastCrossAnchor;
  const comparisonClose = options.replaceLast
    ? hasPriorState
      ? (options.priorPrevClose ?? null)
      : null
    : prevDayClose;

  let effectiveAnchor: BtcGoldCrossAnchor | null = baseAnchor;
  if (
    comparisonClose !== null &&
    Number.isFinite(comparisonClose.zScore) &&
    comparisonClose.zScore >= 0 &&
    zScore < 0
  ) {
    effectiveAnchor = {
      date: comparisonClose.date,
      btcPrice: comparisonClose.btcPrice,
      goldPrice: comparisonClose.goldPrice,
      ratio: comparisonClose.ratio,
      direction: "down",
    };
  } else if (
    comparisonClose !== null &&
    Number.isFinite(comparisonClose.zScore) &&
    comparisonClose.zScore <= 0 &&
    zScore > 0
  ) {
    effectiveAnchor = {
      date: comparisonClose.date,
      btcPrice: comparisonClose.btcPrice,
      goldPrice: comparisonClose.goldPrice,
      ratio: comparisonClose.ratio,
      direction: "up",
    };
  } else if (
    effectiveAnchor?.direction === "down" &&
    zScore > GOLD_CROSS_TOLERANCE_Z
  ) {
    effectiveAnchor = null;
  } else if (
    effectiveAnchor?.direction === "up" &&
    zScore < -GOLD_CROSS_TOLERANCE_Z
  ) {
    effectiveAnchor = null;
  }

  const guard = evaluateGoldMoveGuard(
    liveBtcUsd,
    liveGoldUsd,
    zScore,
    effectiveAnchor,
  );

  const score = ewmaPercentileFromHistory(zScoreHistory, zScore, {
    replaceLast: options.replaceLast,
    deltaDays: options.deltaDays,
    minValidCount: BTC_GOLD_EWMA_WARMUP_DAYS,
  });

  return {
    ratio,
    mean4yLog,
    std4yLog,
    zScore,
    score: score !== null ? clamp(score, 0, 100) : null,
    goldDriven: guard.goldDriven,
    goldDirection: guard.goldDirection,
    goldShare: guard.goldShare,
    btcLegPct: guard.btcLegPct,
    goldLegPct: guard.goldLegPct,
    crossDate: effectiveAnchor ? effectiveAnchor.date : null,
  };
}
