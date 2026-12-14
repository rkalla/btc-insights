import { GENESIS_DATE, type ISODate, type OlsFitStats } from "./types.ts";

export const MS_PER_DAY = 86_400_000;
export const GENESIS_EPOCH_MS = Date.parse(`${GENESIS_DATE}T00:00:00Z`);

export function parseUtcDateMs(date: ISODate): number {
  return Date.parse(`${date}T00:00:00Z`);
}

export function diffDays(laterDate: ISODate, earlierDate: ISODate): number {
  return Math.round(
    (parseUtcDateMs(laterDate) - parseUtcDateMs(earlierDate)) / MS_PER_DAY,
  );
}

export function daysSinceGenesis(date: ISODate): number {
  return Math.max(
    1,
    Math.round((parseUtcDateMs(date) - GENESIS_EPOCH_MS) / MS_PER_DAY),
  );
}

export function addDays(date: ISODate, deltaDays: number): ISODate {
  const ms = parseUtcDateMs(date) + deltaDays * MS_PER_DAY;
  return new Date(ms).toISOString().slice(0, 10);
}

export function decimalYear(date: ISODate): number {
  const year = Number(date.slice(0, 4));
  const yearStart = Date.parse(`${year}-01-01T00:00:00Z`);
  const nextYearStart = Date.parse(`${year + 1}-01-01T00:00:00Z`);
  const current = parseUtcDateMs(date);
  return year + (current - yearStart) / (nextYearStart - yearStart);
}

export function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min;
  if (value <= min) return min;
  if (value >= max) return max;
  return value;
}

export function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function fitOls(
  xs: readonly number[],
  ys: readonly number[],
): OlsFitStats {
  const n = xs.length;
  if (n !== ys.length || n < 2) {
    throw new Error(`OLS requires >= 2 paired observations (got ${n})`);
  }

  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;

  for (let i = 0; i < n; i += 1) {
    const x = xs[i];
    const y = ys[i];
    sx += x;
    sy += y;
    sxx += x * x;
    sxy += x * y;
  }

  const denom = n * sxx - sx * sx;
  const slope = denom === 0 ? 0 : (n * sxy - sx * sy) / denom;
  const intercept = (sy - slope * sx) / n;

  const meanY = sy / n;
  let ssRes = 0;
  let ssTot = 0;
  for (let i = 0; i < n; i += 1) {
    const pred = intercept + slope * xs[i];
    const err = ys[i] - pred;
    ssRes += err * err;
    const diff = ys[i] - meanY;
    ssTot += diff * diff;
  }

  const rSquared =
    ssTot === 0 ? 1 : clamp(1 - ssRes / ssTot, 0, 1);

  return {
    intercept,
    slope,
    rSquared,
    sampleCount: n,
  };
}

/**
 * Streaming O(1) ordinary least squares accumulator for walk-forward expanding fits.
 */
export class ExpandingOls {
  private n = 0;
  private sx = 0;
  private sy = 0;
  private sxx = 0;
  private sxy = 0;
  private syy = 0;

  add(x: number, y: number): void {
    this.n += 1;
    this.sx += x;
    this.sy += y;
    this.sxx += x * x;
    this.sxy += x * y;
    this.syy += y * y;
  }

  get count(): number {
    return this.n;
  }

  fit(): OlsFitStats {
    if (this.n < 2) {
      throw new Error(`ExpandingOls requires >= 2 points (got ${this.n})`);
    }
    const denom = this.n * this.sxx - this.sx * this.sx;
    const slope = denom === 0 ? 0 : (this.n * this.sxy - this.sx * this.sy) / denom;
    const intercept = (this.sy - slope * this.sx) / this.n;

    const ssTot = this.syy - (this.sy * this.sy) / this.n;
    const ssRes =
      this.syy -
      intercept * this.sy -
      slope * this.sxy;
    const rSquared =
      ssTot <= 0 ? 1 : clamp(1 - Math.max(0, ssRes) / ssTot, 0, 1);

    return {
      intercept,
      slope,
      rSquared,
      sampleCount: this.n,
    };
  }
}

/**
 * Mid-rank percentile in [0, 100].
 * - Default (`includeValue: false`): `((less + 0.5 * equal) / n) * 100` for values already in `sorted`.
 * - Live virtual mode (`includeValue: true`): `((less + 0.5 * (equal + 1)) / (n + 1)) * 100`,
 *   matching walk-forward `SortedSeries` as if `value` were inserted as observation `n + 1`.
 * - Same-day replacement mode (`replaceValue` provided and present in `sorted`):
 *   virtually removes 1 copy of `replaceValue` and inserts 1 copy of `value` in O(log n),
 *   matching `(sorted \ {replaceValue}) ∪ {value}` with denominator `n`.
 */
export function percentileFromSorted(
  sorted: readonly number[],
  value: number,
  options: { includeValue?: boolean; replaceValue?: number } = {},
): number {
  const n = sorted.length;
  if (n === 0 || Number.isNaN(value)) return 50;

  // Lower bound (first index >= value)
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] < value) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  const lessCount = lo;

  // Upper bound (first index > value)
  let uLo = lessCount;
  let uHi = n;
  while (uLo < uHi) {
    const mid = (uLo + uHi) >>> 1;
    if (sorted[mid] <= value) {
      uLo = mid + 1;
    } else {
      uHi = mid;
    }
  }
  const equalCount = uLo - lessCount;

  if (
    options.replaceValue !== undefined &&
    Number.isFinite(options.replaceValue)
  ) {
    const rv = options.replaceValue;
    let rLo = 0;
    let rHi = n;
    while (rLo < rHi) {
      const mid = (rLo + rHi) >>> 1;
      if (sorted[mid] < rv) {
        rLo = mid + 1;
      } else {
        rHi = mid;
      }
    }
    if (rLo < n && sorted[rLo] === rv) {
      let adjLess = lessCount;
      let adjEqual = equalCount;
      if (rv < value) {
        adjLess -= 1;
      } else if (rv === value) {
        adjEqual -= 1;
      }
      adjEqual += 1;
      return clamp(((adjLess + 0.5 * adjEqual) / n) * 100, 0, 100);
    }
  }

  if (options.includeValue) {
    return clamp(((lessCount + 0.5 * (equalCount + 1)) / (n + 1)) * 100, 0, 100);
  }
  return clamp(((lessCount + 0.5 * equalCount) / n) * 100, 0, 100);
}

/**
 * Sorted array supporting O(log N) walk-forward mid-rank percentile queries.
 */
export class SortedSeries {
  private readonly items: number[] = [];

  get length(): number {
    return this.items.length;
  }

  values(): readonly number[] {
    return this.items;
  }

  insert(value: number): void {
    if (!Number.isFinite(value)) return;
    let lo = 0;
    let hi = this.items.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.items[mid] < value) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    this.items.splice(lo, 0, value);
  }

  /**
   * Mid-rank percentile in [0, 100]: ((less + 0.5 * equal) / n) * 100.
   */
  percentileRank(value: number): number {
    return percentileFromSorted(this.items, value);
  }
}

export function quantile(sorted: readonly number[], q: number): number {
  const n = sorted.length;
  if (n === 0) return 0;
  if (n === 1) return sorted[0];
  const pos = clamp(q, 0, 1) * (n - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  const frac = pos - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return quantile(sorted, 0.5);
}

/**
 * Wilson score confidence interval lower bound in [0, 1].
 * Default z = 1.6448536269514722 corresponds to 90% two-sided (95% one-sided) confidence.
 */
export function wilsonLowerBound(
  wins: number,
  total: number,
  z = 1.6448536269514722,
): number {
  if (total <= 0) return 0;
  const p = clamp(wins / total, 0, 1);
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = p + z2 / (2 * total);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total);
  return clamp((center - margin) / denom, 0, 1);
}
