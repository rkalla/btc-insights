import { clamp } from "../math.ts";

export interface MvrvBands {
  deepCapitulation: number; // 0.75x Realized Price
  costBasis: number; // 1.0x Realized Price
  elevated: number; // 2.5x Realized Price
  euphoric: number; // 3.5x Realized Price
}

export type MvrvZoneLabel =
  | "Deep Capitulation (<0.75x)"
  | "Below Cost Basis (0.75x-1.0x)"
  | "Healthy Expansion (1.0x-2.5x)"
  | "Elevated (2.5x-3.5x)"
  | "Euphoric (3.5x+)";

const MVRV_KNOTS: ReadonlyArray<readonly [number, number]> = [
  [0.65, 0],
  [0.75, 10],
  [1.0, 25],
  [1.5, 48],
  [2.5, 72],
  [3.5, 90],
  [5.0, 100],
];

/**
 * Maps Coin Metrics CapMVRVCur (PriceUSD / RealizedPrice) to a 0-100 risk/opportunity score.
 */
export function scoreMvrv(mvrv: number | null): number | null {
  if (mvrv === null || !Number.isFinite(mvrv) || mvrv <= 0) {
    return null;
  }

  if (mvrv <= MVRV_KNOTS[0][0]) {
    return 0;
  }

  for (let i = 1; i < MVRV_KNOTS.length; i += 1) {
    const [x1, y1] = MVRV_KNOTS[i - 1];
    const [x2, y2] = MVRV_KNOTS[i];
    if (mvrv <= x2) {
      const t = (mvrv - x1) / (x2 - x1);
      return clamp(y1 + t * (y2 - y1), 0, 100);
    }
  }

  return 100;
}

export function computeMvrvBands(realizedPrice: number): MvrvBands {
  return {
    deepCapitulation: realizedPrice * 0.75,
    costBasis: realizedPrice * 1.0,
    elevated: realizedPrice * 2.5,
    euphoric: realizedPrice * 3.5,
  };
}

export function classifyMvrvZone(mvrv: number): MvrvZoneLabel {
  if (mvrv < 0.75) return "Deep Capitulation (<0.75x)";
  if (mvrv < 1.0) return "Below Cost Basis (0.75x-1.0x)";
  if (mvrv < 2.5) return "Healthy Expansion (1.0x-2.5x)";
  if (mvrv < 3.5) return "Elevated (2.5x-3.5x)";
  return "Euphoric (3.5x+)";
}
