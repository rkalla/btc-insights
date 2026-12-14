import { clamp } from "../math.ts";
import type {
  BtcDailySeedRow,
  GoldDailySeedRow,
  ISODate,
} from "../types.ts";

export const BTC_GOLD_Z_WINDOW = 364; // 52 weeks * 7 days
export const GOLD_DRIVEN_SHARE_THRESHOLD = 0.15;
export const GOLD_CROSS_TOLERANCE_Z = 0.15;

export interface BtcGoldCrossAnchor {
  date: ISODate;
  btcPrice: number;
  goldPrice: number;
  ratio: number;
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
  mean52w: number | null;
  std52w: number | null;
  zScore: number | null;
  score: number | null;
  goldDriven: boolean;
  goldShare: number;
  btcLegPct: number;
  goldLegPct: number;
  crossDate: ISODate | null;
}

export interface BtcGoldSeriesOutput {
  points: BtcGoldPointResult[];
  lastDownCrossAnchor: BtcGoldCrossAnchor | null;
  prevDayClose: BtcGoldPrevClose | null;
  tailRatios: number[];
}

export function scoreBtcGoldZ(zScore: number): number {
  return clamp(((zScore + 2.5) / 5.0) * 100, 0, 100);
}

/**
 * Decomposes log(R_t / R_cross) = log(BTC_t / BTC_cross) - log(Gold_t / Gold_cross).
 * Whenever BTC/Gold is cheapening (or hovering at the cross boundary z <= 0.15)
 * and Gold rising accounts for >15% of the cheapening, flags goldDriven = true.
 */
export function evaluateGoldMoveGuard(
  btcPrice: number,
  goldPrice: number,
  zScore: number,
  crossAnchor: BtcGoldCrossAnchor | null,
): {
  goldDriven: boolean;
  goldShare: number;
  btcLegPct: number;
  goldLegPct: number;
} {
  if (
    !crossAnchor ||
    !Number.isFinite(zScore) ||
    zScore > GOLD_CROSS_TOLERANCE_Z ||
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

  if (dRatio < 0 && dGold > 0) {
    const goldShare = dGold / (-dRatio);
    return {
      goldDriven: goldShare > GOLD_DRIVEN_SHARE_THRESHOLD,
      goldShare,
      btcLegPct,
      goldLegPct,
    };
  }

  return {
    goldDriven: false,
    goldShare: 0,
    btcLegPct,
    goldLegPct,
  };
}

/**
 * Computes 52-week rolling BTC/Gold Z-score and the Gold-Move Decomposition Guard.
 *
 * Standard deviation convention: uses population variance (`÷ N`, where `N = BTC_GOLD_Z_WINDOW = 364`)
 * identically across both daily series and live scoring (vs sample `N - 1`, a ~0.14% scale factor).
 */
export function computeBtcGoldSeries(
  btcRows: readonly Pick<BtcDailySeedRow, "date" | "priceUsd">[],
  goldRows: readonly Pick<GoldDailySeedRow, "date" | "closeUsd">[],
): BtcGoldSeriesOutput {
  if (btcRows.length !== goldRows.length) {
    throw new Error(
      `BTC (${btcRows.length}) and Gold (${goldRows.length}) row lengths must match`,
    );
  }

  const ratios: number[] = new Array(btcRows.length);
  const points: BtcGoldPointResult[] = [];
  let sum = 0;
  let sumSq = 0;
  let prevZ: number | null = null;
  let lastDownCross: BtcGoldCrossAnchor | null = null;
  let prevDayClose: BtcGoldPrevClose | null = null;

  for (let i = 0; i < btcRows.length; i += 1) {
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
    sum += ratio;
    sumSq += ratio * ratio;

    if (i >= BTC_GOLD_Z_WINDOW) {
      const old = ratios[i - BTC_GOLD_Z_WINDOW];
      sum -= old;
      sumSq -= old * old;
    }

    if (i < BTC_GOLD_Z_WINDOW - 1) {
      points.push({
        ratio,
        mean52w: null,
        std52w: null,
        zScore: null,
        score: null,
        goldDriven: false,
        goldShare: 0,
        btcLegPct: 0,
        goldLegPct: 0,
        crossDate: null,
      });
      continue;
    }

    const mean52w = sum / BTC_GOLD_Z_WINDOW;
    const variance = Math.max(0, sumSq / BTC_GOLD_Z_WINDOW - mean52w * mean52w);
    const std52w = Math.sqrt(variance);
    const zScore = std52w > 0 ? (ratio - mean52w) / std52w : 0;

    if (zScore > GOLD_CROSS_TOLERANCE_Z) {
      // Clear prior downward-cross anchor once BTC/Gold decisively rallies above the cross tolerance band,
      // preventing stale prior-cycle anchors from firing on subsequent pullbacks while z > 0.
      lastDownCross = null;
    } else if (i > 0 && prevZ !== null && prevZ >= 0 && zScore < 0) {
      // Anchor on the pre-cross day (i - 1) so the crossing day's own BTC/Gold move is decomposed.
      lastDownCross = {
        date: btcRows[i - 1].date,
        btcPrice: btcRows[i - 1].priceUsd,
        goldPrice: goldRows[i - 1].closeUsd,
        ratio: ratios[i - 1],
      };
    }

    const guard = evaluateGoldMoveGuard(
      btc.priceUsd,
      gold.closeUsd,
      zScore,
      lastDownCross,
    );

    points.push({
      ratio,
      mean52w,
      std52w,
      zScore,
      score: scoreBtcGoldZ(zScore),
      goldDriven: guard.goldDriven,
      goldShare: guard.goldShare,
      btcLegPct: guard.btcLegPct,
      goldLegPct: guard.goldLegPct,
      crossDate: lastDownCross ? lastDownCross.date : null,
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

  return {
    points,
    lastDownCrossAnchor: lastDownCross,
    prevDayClose,
    // Store full 364-day tail so same-day live scoring can drop the final daily close
    // and still retain the exact 363 prior closes + live ratio (= 364 observations).
    tailRatios: ratios.slice(-BTC_GOLD_Z_WINDOW),
  };
}

/**
 * Scores a live BTC/Gold observation using the same population stddev (`÷ N`) convention
 * as `computeBtcGoldSeries`. Pass `replaceLast: true` when `liveDate === snapshot.asOfDate`
 * so the duplicate daily observation is dropped before appending the live ratio.
 */
export function scoreLiveBtcGold(
  liveBtcUsd: number,
  liveGoldUsd: number,
  tailRatios: readonly number[],
  lastDownCrossAnchor: BtcGoldCrossAnchor | null,
  prevDayClose: BtcGoldPrevClose | null = null,
  options: { replaceLast?: boolean } = {},
): BtcGoldPointResult {
  if (!Number.isFinite(liveBtcUsd) || liveBtcUsd <= 0) {
    throw new Error(`Invalid live BTC price: ${liveBtcUsd}`);
  }
  if (!Number.isFinite(liveGoldUsd) || liveGoldUsd <= 0) {
    throw new Error(`Invalid live Gold price: ${liveGoldUsd}`);
  }
  const ratio = liveBtcUsd / liveGoldUsd;
  const baseRatios = options.replaceLast ? tailRatios.slice(0, -1) : tailRatios;
  const window = [...baseRatios.slice(-(BTC_GOLD_Z_WINDOW - 1)), ratio];
  const n = window.length;
  const mean52w = window.reduce((acc, r) => acc + r, 0) / n;
  let sq = 0;
  for (const r of window) {
    const diff = r - mean52w;
    sq += diff * diff;
  }
  const std52w = Math.sqrt(sq / n);
  const zScore = std52w > 0 ? (ratio - mean52w) / std52w : 0;

  // Clear stale anchor when live zScore rallies above the tolerance band;
  // otherwise detect live intraday downward zero-cross against yesterday's close.
  const canUsePrevClose = !options.replaceLast && prevDayClose !== null;
  const effectiveAnchor: BtcGoldCrossAnchor | null =
    zScore > GOLD_CROSS_TOLERANCE_Z
      ? null
      : canUsePrevClose &&
          Number.isFinite(prevDayClose.zScore) &&
          prevDayClose.zScore >= 0 &&
          zScore < 0
        ? {
            date: prevDayClose.date,
            btcPrice: prevDayClose.btcPrice,
            goldPrice: prevDayClose.goldPrice,
            ratio: prevDayClose.ratio,
          }
        : lastDownCrossAnchor;

  const guard = evaluateGoldMoveGuard(
    liveBtcUsd,
    liveGoldUsd,
    zScore,
    effectiveAnchor,
  );

  return {
    ratio,
    mean52w,
    std52w,
    zScore,
    score: scoreBtcGoldZ(zScore),
    goldDriven: guard.goldDriven,
    goldShare: guard.goldShare,
    btcLegPct: guard.btcLegPct,
    goldLegPct: guard.goldLegPct,
    crossDate: effectiveAnchor ? effectiveAnchor.date : null,
  };
}
