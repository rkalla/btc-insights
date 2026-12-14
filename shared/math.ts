import {
  GENESIS_DATE,
  type ISODate,
  type IndependenceStats,
  type OlsFitStats,
} from "./types.ts";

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

/* -------------------------------------------------------------------------- */
/* Causal EWMA-Weighted Empirical Percentiles (Zero Look-Ahead)               */
/* -------------------------------------------------------------------------- */

/**
 * Compact causal history state for exact EWMA-weighted empirical percentile evaluation.
 * `indices[k]` is the 0-based daily index (relative to series start) of `values[k]`.
 */
export interface EwmaPercentileHistory {
  halfLifeDays: number;
  lastSeriesIndex: number;
  values: number[];
  indices: number[];
}

/**
 * Computes strictly causal EWMA-weighted mid-rank empirical percentiles in [0, 100]
 * across an aligned daily series (zero look-ahead, zero rectangular drop-off cliff).
 * Observation `s <= t` receives weight `0.5^((t - s) / halfLifeDays)`.
 * Returns `null` while fewer than `minValidCount` finite observations have occurred.
 */
export function computeEwmaPercentileSeries(
  values: readonly (number | null)[],
  halfLifeDays: number,
  minValidCount = 1,
): {
  scores: Array<number | null>;
  history: EwmaPercentileHistory;
} {
  const n = values.length;
  const safeHalfLife = Math.max(1, halfLifeDays);
  const lambda = Math.pow(0.5, 1 / safeHalfLife);
  const powCache = new Float64Array(n + 1);
  powCache[0] = 1;
  for (let k = 1; k <= n; k += 1) {
    powCache[k] = powCache[k - 1] * lambda;
  }

  const scores = new Array<number | null>(n).fill(null);
  const histValues: number[] = [];
  const histIndices: number[] = [];
  let validCount = 0;

  for (let t = 0; t < n; t += 1) {
    const v = values[t];
    if (v === null || !Number.isFinite(v)) continue;
    histValues.push(v);
    histIndices.push(t);
    validCount += 1;
    if (validCount < minValidCount) continue;

    let totalW = 0;
    let lessW = 0;
    let equalW = 0;
    for (let k = 0; k < histValues.length; k += 1) {
      const w = powCache[t - histIndices[k]];
      totalW += w;
      const hv = histValues[k];
      if (hv < v) {
        lessW += w;
      } else if (hv === v) {
        equalW += w;
      }
    }
    scores[t] =
      totalW > 0 ? clamp(((lessW + 0.5 * equalW) / totalW) * 100, 0, 100) : 50;
  }

  return {
    scores,
    history: {
      halfLifeDays: safeHalfLife,
      lastSeriesIndex: Math.max(0, n - 1),
      values: histValues,
      indices: histIndices,
    },
  };
}

/**
 * Evaluates a live value against a persisted `EwmaPercentileHistory` with exact
 * parity to `computeEwmaPercentileSeries`:
 * - Same-day replacement (`replaceLast: true`): virtually replaces the observation at
 *   `history.lastSeriesIndex` (if present) with `value`, matching day-end daily scoring bit-for-bit.
 * - Next-day live (`replaceLast: false`, `deltaDays >= 1`): advances the clock by `deltaDays`
 *   and virtually inserts `value` at age `0`.
 */
export function ewmaPercentileFromHistory(
  history: EwmaPercentileHistory,
  value: number,
  options: {
    replaceLast?: boolean;
    deltaDays?: number;
    minValidCount?: number;
  } = {},
): number | null {
  if (!Number.isFinite(value)) return null;
  const minValidCount = options.minValidCount ?? 1;
  const len = history.values.length;
  const hasLastAtEnd =
    len > 0 && history.indices[len - 1] === history.lastSeriesIndex;
  const replace = Boolean(options.replaceLast && hasLastAtEnd);
  const effectiveCount = replace ? len : len + 1;
  if (effectiveCount < minValidCount) return null;

  const safeHalfLife = Math.max(1, history.halfLifeDays);
  const lambda = Math.pow(0.5, 1 / safeHalfLife);
  const deltaDays = replace ? 0 : Math.max(1, Math.round(options.deltaDays ?? 1));
  const currentIndex = history.lastSeriesIndex + deltaDays;

  let totalW = 1; // new/replaced live observation at age 0 has weight 1.0
  let lessW = 0;
  let equalW = 1; // live observation equals itself

  const stopIdx = replace ? len - 1 : len;
  for (let k = 0; k < stopIdx; k += 1) {
    const age = Math.max(0, currentIndex - history.indices[k]);
    const w = Math.pow(lambda, age);
    totalW += w;
    const hv = history.values[k];
    if (hv < value) {
      lessW += w;
    } else if (hv === value) {
      equalW += w;
    }
  }

  return totalW > 0 ? clamp(((lessW + 0.5 * equalW) / totalW) * 100, 0, 100) : 50;
}

/* -------------------------------------------------------------------------- */
/* PCA N_eff & Minimum-Torsion Meucci ENB (Meucci, Santangelo & Deguest 2013) */
/* -------------------------------------------------------------------------- */

function matMul(a: readonly number[][], b: readonly number[][]): number[][] {
  const m = a.length;
  const k = b.length;
  const n = b[0]?.length ?? 0;
  const out = Array.from({ length: m }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < m; i += 1) {
    for (let j = 0; j < n; j += 1) {
      let s = 0;
      for (let l = 0; l < k; l += 1) {
        s += a[i][l] * b[l][j];
      }
      out[i][j] = s;
    }
  }
  return out;
}

function matTranspose(a: readonly number[][]): number[][] {
  const m = a.length;
  const n = a[0]?.length ?? 0;
  return Array.from({ length: n }, (_, j) =>
    Array.from({ length: m }, (_, i) => a[i][j]),
  );
}

/**
 * Classical Jacobi eigenvalue solver for real symmetric matrices.
 */
export function jacobiEigenSymmetric(matrix: readonly number[][]): {
  values: number[];
  vectors: number[][];
} {
  const n = matrix.length;
  const M = matrix.map((row) => [...row]);
  const V: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j): number => (i === j ? 1 : 0)),
  );
  if (n <= 1) {
    return { values: n === 1 ? [M[0][0]] : [], vectors: V };
  }

  const maxIter = Math.max(200, 200 * n * n);
  for (let iter = 0; iter < maxIter; iter += 1) {
    let p = 0;
    let q = 1;
    let maxOff = 0;
    for (let i = 0; i < n; i += 1) {
      for (let j = i + 1; j < n; j += 1) {
        const absVal = Math.abs(M[i][j]);
        if (absVal > maxOff) {
          maxOff = absVal;
          p = i;
          q = j;
        }
      }
    }
    if (maxOff < 1e-13) break;

    const app = M[p][p];
    const aqq = M[q][q];
    const apq = M[p][q];
    const tau = (aqq - app) / (2 * apq);
    const t =
      tau >= 0
        ? 1 / (tau + Math.sqrt(1 + tau * tau))
        : -1 / (-tau + Math.sqrt(1 + tau * tau));
    const c = 1 / Math.sqrt(1 + t * t);
    const s = t * c;

    for (let i = 0; i < n; i += 1) {
      if (i !== p && i !== q) {
        const mip = M[i][p];
        const miq = M[i][q];
        M[i][p] = c * mip - s * miq;
        M[p][i] = M[i][p];
        M[i][q] = s * mip + c * miq;
        M[q][i] = M[i][q];
      }
    }
    M[p][p] = app - t * apq;
    M[q][q] = aqq + t * apq;
    M[p][q] = 0;
    M[q][p] = 0;

    for (let i = 0; i < n; i += 1) {
      const vip = V[i][p];
      const viq = V[i][q];
      V[i][p] = c * vip - s * viq;
      V[i][q] = s * vip + c * viq;
    }
  }

  return {
    values: M.map((row, i) => row[i]),
    vectors: V,
  };
}

function symmetricMatrixPower(matrix: readonly number[][], power: number): number[][] {
  const { values, vectors } = jacobiEigenSymmetric(matrix);
  const n = matrix.length;
  const diag = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) =>
      i === j ? Math.pow(Math.max(1e-12, values[i]), power) : 0,
    ),
  );
  return matMul(matMul(vectors, diag), matTranspose(vectors));
}

/**
 * Exact Minimum-Torsion Effective Number of Bets (Meucci, Santangelo & Deguest 2013, Table 2).
 * Computes the unique variance-preserving linear decorrelation `t_MT` minimizing tracking error
 * to the original factors, then evaluates Shannon entropy `exp(-sum(p_k ln p_k))` over factor
 * risk contributions `p_k`.
 */
export function computeMeucciMinTorsionEnb(
  covariance: readonly number[][],
  weights: readonly number[],
): { enb: number; riskContributions: number[] } {
  const n = covariance.length;
  if (n === 0 || weights.length !== n) {
    return { enb: 0, riskContributions: [] };
  }
  if (n === 1) {
    return { enb: 1, riskContributions: [1] };
  }

  const sigma = covariance.map((row, i) => Math.sqrt(Math.max(1e-12, row[i])));
  const corr = covariance.map((row, i) =>
    row.map((val, j) => clamp(val / (sigma[i] * sigma[j]), -1, 1)),
  );
  const c = symmetricMatrixPower(corr, 0.5);

  let d = new Array<number>(n).fill(1);
  let q: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j): number => (i === j ? 1 : 0)),
  );

  for (let iter = 0; iter < 500; iter += 1) {
    const U = corr.map((row, i) => row.map((val, j) => d[i] * val * d[j]));
    const piInv = symmetricMatrixPower(U, -0.5);
    const dC = c.map((row, i) => row.map((val) => d[i] * val));
    q = matMul(piInv, dC);
    const qc = matMul(q, c);
    let maxDiff = 0;
    const nextD = qc.map((row, i) => Math.max(1e-8, row[i]));
    for (let i = 0; i < n; i += 1) {
      maxDiff = Math.max(maxDiff, Math.abs(nextD[i] - d[i]));
    }
    d = nextD;
    if (maxDiff < 1e-12) break;
  }

  // Factor exposures w_F = (t_MT^-1)^T w = diag(1/sigma) * q * c * diag(sigma) * w
  const qc = matMul(q, c);
  const contrib = new Array<number>(n).fill(0);
  let totalVar = 0;
  for (let i = 0; i < n; i += 1) {
    let s = 0;
    for (let j = 0; j < n; j += 1) {
      s += qc[i][j] * sigma[j] * weights[j];
    }
    const varTerm = s * s; // (w_F[i] * sigma[i])^2
    contrib[i] = varTerm;
    totalVar += varTerm;
  }

  if (totalVar <= 1e-15) {
    const uniform = new Array<number>(n).fill(1 / n);
    return { enb: n, riskContributions: uniform };
  }

  const p = contrib.map((v) => v / totalVar);
  let entropy = 0;
  for (const pk of p) {
    if (pk > 1e-15) {
      entropy -= pk * Math.log(pk);
    }
  }
  return {
    enb: Math.exp(entropy),
    riskContributions: p,
  };
}

/**
 * Computes empirical correlation-matrix PCA N_eff (participation ratio 1 / sum(p_i^2))
 * AND Minimum-Torsion Meucci ENB over an aligned observation matrix.
 */
export function computeIndependenceStats(
  observations: readonly (readonly number[])[],
  labels: readonly string[],
  weights: readonly number[],
  startDate: ISODate,
  endDate: ISODate,
): IndependenceStats {
  const k = labels.length;
  const m = observations.length;
  if (k === 0 || m < 3) {
    const zeroMap: Record<string, number> = {};
    for (const label of labels) zeroMap[label] = 0;
    return {
      sampleCount: m,
      startDate,
      endDate,
      pc1VariancePct: 0,
      pc12VariancePct: 0,
      pcaNeff: 0,
      meucciMinTorsionEnb: 0,
      factorRiskContributionsPct: zeroMap,
    };
  }

  const means = new Array<number>(k).fill(0);
  for (const row of observations) {
    for (let j = 0; j < k; j += 1) {
      means[j] += row[j] / m;
    }
  }

  const cov = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  for (const row of observations) {
    for (let a = 0; a < k; a += 1) {
      const da = row[a] - means[a];
      for (let b = 0; b < k; b += 1) {
        cov[a][b] += (da * (row[b] - means[b])) / (m - 1);
      }
    }
  }

  const sds = cov.map((row, i) => Math.sqrt(Math.max(1e-12, row[i])));
  const corr = cov.map((row, i) =>
    row.map((val, j) => clamp(val / (sds[i] * sds[j]), -1, 1)),
  );

  const { values: eigRaw } = jacobiEigenSymmetric(corr);
  const eigSorted = [...eigRaw].sort((a, b) => b - a);
  const sumEig = eigSorted.reduce((acc, e) => acc + Math.max(0, e), 0);
  const pEig =
    sumEig > 0
      ? eigSorted.map((e) => Math.max(0, e) / sumEig)
      : eigSorted.map(() => 1 / k);
  const sumSq = pEig.reduce((acc, p) => acc + p * p, 0);
  const pcaNeff = sumSq > 0 ? 1 / sumSq : 0;

  const mt = computeMeucciMinTorsionEnb(cov, weights);
  const factorRiskContributionsPct: Record<string, number> = {};
  for (let i = 0; i < k; i += 1) {
    factorRiskContributionsPct[labels[i]] = roundTo(
      (mt.riskContributions[i] ?? 0) * 100,
      1,
    );
  }

  return {
    sampleCount: m,
    startDate,
    endDate,
    pc1VariancePct: roundTo((pEig[0] ?? 0) * 100, 1),
    pc12VariancePct: roundTo(((pEig[0] ?? 0) + (pEig[1] ?? 0)) * 100, 1),
    pcaNeff: roundTo(pcaNeff, 2),
    meucciMinTorsionEnb: roundTo(mt.enb, 2),
    factorRiskContributionsPct,
  };
}
