import { clamp, roundTo } from "./math.ts";
import {
  COMPOSITE_ZONES,
  CORE_SIGNAL_WEIGHTS,
  type CompositeZoneId,
  type CompositeZoneSpec,
  type DailySignalScores,
  type LiveSignalReading,
  type ModelMetadata,
  type SignalId,
  type SignalStance,
} from "./types.ts";

export const CORE_SIGNAL_IDS: readonly SignalId[] = [
  "power-law",
  "cycle-lows",
  "log-log-peaks",
  "onchain-mvrv",
  "technical-sma",
  "btc-gold",
] as const;

export const SIGNAL_LABELS: Readonly<Record<SignalId, string>> = {
  "power-law": "Full-History Power Law",
  "cycle-lows": "Power Law of Cycle Lows",
  "log-log-peaks": "Diminishing-Return Log-Log",
  "onchain-mvrv": "Realized Price & MVRV",
  "technical-sma": "200W SMA & Mayer Multiple",
  "btc-gold": "BTC / Gold 52w Z-Score",
};

export const MODEL_METADATA: readonly ModelMetadata[] = [
  {
    id: "power-law",
    name: "Full-History Power Law",
    shortName: "Power Law",
    category: "core",
    weight: CORE_SIGNAL_WEIGHTS["power-law"],
    summary:
      "Expanding OLS log-log regression of daily BTC closes against days since Genesis (2009-01-03), paired with a 2010–2017 start-year sensitivity envelope.",
    formula: "log10(P) = a + b * log10(days since 2009-01-03)",
    whereItBreaks:
      "Assumes long-horizon adoption scaling persists; sensitive to early 2010–2012 low-liquidity price discovery and over-optimistic if diminishing cycle peaks flatten the trend.",
  },
  {
    id: "cycle-lows",
    name: "Power Law of Cycle Lows (Krueger / PlanC)",
    shortName: "Cycle Lows",
    category: "core",
    weight: CORE_SIGNAL_WEIGHTS["cycle-lows"],
    summary:
      "Log-log OLS regression across historical bear-market lows against cumulative Block Height (and days-since-Genesis clock variant), admitting walk-forward anchors strictly after window closure and >= +100% spot recovery.",
    formula: "log10(P_low) = a + b * log10(BlockHeight)  (b ≈ 5.62, R² ≈ 99.96%)",
    whereItBreaks:
      "Fitted on only 4 historical bear bottoms; a single structural regime shift or deeper-than-trend macro liquidity shock can breach the floor before mean-reversion.",
  },
  {
    id: "log-log-peaks",
    name: "Post-2017 Diminishing-Return Log-Log",
    shortName: "Log-Log Peaks",
    category: "core",
    weight: CORE_SIGNAL_WEIGHTS["log-log-peaks"],
    summary:
      "Institutional-era power-law anchored to 2017, 2021, and 2025 cycle peaks with a causally updated trough band; walk-forward peaks admit only after window closure and >= 40% drawdown.",
    formula: "P_peak(t) ∝ (days since Genesis)^2.98,  P_trough(t) = k * P_peak(t)",
    whereItBreaks:
      "Anchored to three post-2017 tops; if ETF/sovereign flows re-accelerate volatility or elongate cycles, peaks could exceed or lag the ~2.98 slope.",
  },
  {
    id: "onchain-mvrv",
    name: "Realized Price & MVRV Ratio",
    shortName: "MVRV Ratio",
    category: "core",
    weight: CORE_SIGNAL_WEIGHTS["onchain-mvrv"],
    summary:
      "Single unified cost-basis pillar derived from Coin Metrics CapMVRVCur (Realized Price = Spot / MVRV), tracking capitulation (<0.75x) through euphoria (3.5x+).",
    formula: "MVRV = MarketCap / RealizedCap,  RealizedPrice = PriceUSD / CapMVRVCur",
    whereItBreaks:
      "Off-chain ETF custody and wrapped/L2 coins reduce on-chain UTXO turnover, which can slightly dampen peak MVRV multiples compared with 2013–2017.",
  },
  {
    id: "technical-sma",
    name: "200-Week SMA & Mayer Multiple",
    shortName: "200W / Mayer",
    category: "core",
    weight: CORE_SIGNAL_WEIGHTS["technical-sma"],
    summary:
      "Equal blend of walk-forward percentiles of Price / 200-Week SMA (macro floor) and Price / 200-Day SMA (Mayer Multiple).",
    formula: "0.5 * PctRank(P / SMA_1400d) + 0.5 * PctRank(P / SMA_200d)",
    whereItBreaks:
      "Backward-looking moving averages lag sharp V-shaped crashes or rapid secular slowdowns where historical percentile thresholds sit too high.",
  },
  {
    id: "btc-gold",
    name: "BTC / Gold 52-Week Z-Score w/ Gold-Move Guard",
    shortName: "BTC / Gold",
    category: "core",
    weight: CORE_SIGNAL_WEIGHTS["btc-gold"],
    summary:
      "52-week rolling Z-score of BTC priced in COMEX Gold, guarded by log-decomposition so gold rallies cannot trigger false BTC 'all-in' alerts.",
    formula: "Z = (R - mean_52w(R)) / std_52w(R),  dampen 50% if Δln(Gold) / (-Δln(R)) > 15%",
    whereItBreaks:
      "During structural macro regime shifts where gold reprices independently of Bitcoin liquidity, cross-asset mean reversion can stay stretched for quarters.",
  },
  {
    id: "cycle-phase",
    name: "4-Year Cycle Phase & Benjamin Cowen Roadmap",
    shortName: "Cycle Phase",
    category: "overlay",
    weight: 0,
    summary:
      "Non-voting context overlay tracking halving clocks, post-ATH drawdown analogues (2018 & 2022), and Cowen's April 2020 multi-decade macro milestones.",
    formula: "Days since/until 210,000-block halving & post-ATH drawdown trajectory",
    whereItBreaks:
      "Calendar and halving symmetry weakens as block subsidy drops below 1% annualized issuance; strictly informational and excluded from composite voting.",
  },
  {
    id: "linear-channel",
    name: "Linear Cycle Channel ('Great Martis')",
    shortName: "Linear Channel",
    category: "overlay",
    weight: 0,
    summary:
      "Non-voting arithmetic channel (+$13,333/yr ceiling from 2018, +$3,140/yr floor from late 2022) highlighting why linear slopes compress 2030s CAGR to ~5–6%.",
    formula: "P_high = 20000 + 13333*(t - 2018.0),  P_low = 15500 + 3140*(t - 2022.88)",
    whereItBreaks:
      "Arithmetic price increments mechanically force ~77% implied crashes and sub-6% nominal CAGR in the 2030s regardless of monetary debasement.",
  },
  {
    id: "vol-corridor",
    name: "Volatility Compression & 2027–2040 Corridor",
    shortName: "Vol Corridor",
    category: "overlay",
    weight: 0,
    summary:
      "Rolling 90d/365d realized volatility paired with 3 decay models (Raw Exponential, Asymptotic 15% Gold Floor, Power-Law) compressing forward cycle drawdowns.",
    formula: "σ_base(t) = 15% + 35% * 0.912^(t - 2026),  dd ≈ 1.25 * σ(t)",
    whereItBreaks:
      "Realized volatility can spike abruptly during systemic credit events, temporarily violating smooth multi-year decay corridors.",
  },
] as const;

export function getCompositeZone(score: number): CompositeZoneSpec {
  const clamped = clamp(score, 0, 100);
  for (let i = 0; i < COMPOSITE_ZONES.length; i += 1) {
    const zone = COMPOSITE_ZONES[i];
    const isLast = i === COMPOSITE_ZONES.length - 1;
    if (
      clamped >= zone.minScore &&
      (isLast ? clamped <= zone.maxScore : clamped < zone.maxScore)
    ) {
      return zone;
    }
  }
  return COMPOSITE_ZONES[COMPOSITE_ZONES.length - 1];
}

export function getCompositeZoneById(
  zoneId: CompositeZoneId | null | undefined,
): CompositeZoneSpec | undefined {
  if (!zoneId) return undefined;
  return COMPOSITE_ZONES.find((zone) => zone.id === zoneId);
}

export function classifySignalStance(score: number): SignalStance {
  if (score < 45) return "value";
  if (score < 60) return "neutral";
  return "overheated";
}

export interface CompositeComputationResult {
  score: number;
  zone: CompositeZoneSpec;
  effectiveWeights: Record<SignalId, number>;
  consensus: {
    valueCount: number;
    neutralCount: number;
    overheatedCount: number;
    totalSignals: number;
    summary: string;
  };
}

/**
 * Computes the 0-100 weighted Composite Score across available core signals.
 * When goldDriven is true, halves BTC/Gold's weight and cleanly redistributes
 * across remaining active signals so effective weights always sum to 1.0.
 */
export function computeCompositeScore(
  scores: DailySignalScores,
  options: {
    goldDriven?: boolean;
    weights?: Readonly<Record<SignalId, number>>;
  } = {},
): CompositeComputationResult {
  const baseWeights = options.weights ?? CORE_SIGNAL_WEIGHTS;
  const rawActiveWeights: Record<SignalId, number> = {
    "power-law": 0,
    "cycle-lows": 0,
    "log-log-peaks": 0,
    "onchain-mvrv": 0,
    "technical-sma": 0,
    "btc-gold": 0,
  };

  let weightSum = 0;
  let valueCount = 0;
  let neutralCount = 0;
  let overheatedCount = 0;
  let totalSignals = 0;

  for (const id of CORE_SIGNAL_IDS) {
    const val = scores[id];
    if (val === null || !Number.isFinite(val)) continue;

    let w = baseWeights[id];
    if (id === "btc-gold" && options.goldDriven) {
      w *= 0.5;
    }
    rawActiveWeights[id] = w;
    weightSum += w;

    const clampedVal = clamp(val, 0, 100);
    const stance = classifySignalStance(roundTo(clampedVal, 1));
    if (stance === "value") valueCount += 1;
    else if (stance === "neutral") neutralCount += 1;
    else overheatedCount += 1;
    totalSignals += 1;
  }

  const effectiveWeights: Record<SignalId, number> = {
    "power-law": 0,
    "cycle-lows": 0,
    "log-log-peaks": 0,
    "onchain-mvrv": 0,
    "technical-sma": 0,
    "btc-gold": 0,
  };

  let composite = 50;
  if (weightSum > 0) {
    composite = 0;
    for (const id of CORE_SIGNAL_IDS) {
      const val = scores[id];
      if (val === null || !Number.isFinite(val)) continue;
      const normWeight = rawActiveWeights[id] / weightSum;
      effectiveWeights[id] = normWeight;
      composite += normWeight * clamp(val, 0, 100);
    }
  }

  // Round to the displayed 1-decimal precision before deriving the composite zone
  // so score, zoneId, zoneLabel, badge color, and DCA multiplier never contradict at cliffs (e.g. 14.96 -> 15.0).
  composite = roundTo(clamp(composite, 0, 100), 1);
  const zone = getCompositeZone(composite);
  const summary = `${valueCount}/${totalSignals} Value · ${neutralCount} Neutral · ${overheatedCount} Overheated`;

  return {
    score: composite,
    zone,
    effectiveWeights,
    consensus: {
      valueCount,
      neutralCount,
      overheatedCount,
      totalSignals,
      summary,
    },
  };
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function formatSignedPct(value: number, decimals = 1): string {
  const rounded = normalizeZero(roundTo(value, decimals));
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(decimals)}%`;
}

export function formatGoldDrivenNote(
  goldShare: number,
  goldLegPct: number,
  btcLegPct: number,
): string {
  if (!Number.isFinite(goldShare) || goldShare > 1) {
    return `Gold outpaced BTC (${formatSignedPct(goldLegPct)} vs ${formatSignedPct(btcLegPct)}); weight dampened 50%.`;
  }
  const sharePct = Math.min(100, Math.max(0, Math.round(goldShare * 100)));
  return `Gold rising accounted for ${sharePct}% of BTC/XAU decline; weight dampened 50%.`;
}

export interface LiveSignalFormatInputs {
  scores: DailySignalScores;
  effectiveWeights: Readonly<Record<SignalId, number>>;
  powerLaw: { fairValue: number; gapPct: number };
  cycleLows: { floor: number | null; gapPct: number | null };
  logLogPeaks: { peak: number | null; gapPct: number | null };
  mvrv: { mvrv: number | null; realizedPrice: number | null };
  technical: {
    sma200w: number | null;
    sma200wRatio: number | null;
    mayerMultiple: number | null;
  };
  btcGold: {
    goldPriceUsd: number;
    zScore: number | null;
    ratio: number;
    goldDriven: boolean;
    goldShare: number;
    btcLegPct: number;
    goldLegPct: number;
  };
}

/**
 * Formats all 6 core voting signals consistently across daily and live builders.
 */
export function buildLiveSignalReadings(
  inputs: LiveSignalFormatInputs,
): LiveSignalReading[] {
  return CORE_SIGNAL_IDS.map((id) => {
    const candidateScore = inputs.scores[id];
    const rawScore =
      candidateScore !== null && Number.isFinite(candidateScore)
        ? clamp(candidateScore, 0, 100)
        : 50;
    const baseWeight = CORE_SIGNAL_WEIGHTS[id];
    const effectiveWeight = roundTo(inputs.effectiveWeights[id], 4);
    const roundedScore = roundTo(rawScore, 1);
    const common = {
      id,
      name: SIGNAL_LABELS[id],
      score: roundedScore,
      stance: classifySignalStance(roundedScore),
      baseWeight,
      effectiveWeight,
    };

    if (id === "power-law") {
      const { fairValue, gapPct } = inputs.powerLaw;
      return {
        ...common,
        modelValue: roundTo(fairValue, 2),
        gapPct: roundTo(gapPct, 2),
        displayReading: `${formatSignedPct(gapPct)} vs $${Math.round(fairValue).toLocaleString("en-US")}`,
      };
    }

    if (id === "cycle-lows") {
      const { floor, gapPct } = inputs.cycleLows;
      return {
        ...common,
        modelValue: floor !== null ? roundTo(floor, 2) : null,
        gapPct: gapPct !== null ? roundTo(gapPct, 2) : null,
        displayReading:
          gapPct !== null && floor !== null
            ? `${formatSignedPct(gapPct)} vs $${Math.round(floor).toLocaleString("en-US")} floor`
            : "Warming up",
      };
    }

    if (id === "log-log-peaks") {
      const { peak, gapPct } = inputs.logLogPeaks;
      let displayReading = "Warming up";
      if (gapPct !== null && peak !== null) {
        const roundedGap = normalizeZero(roundTo(gapPct, 1));
        const formattedPeak = Math.round(peak).toLocaleString("en-US");
        displayReading =
          roundedGap < 0
            ? `${Math.abs(roundedGap).toFixed(1)}% below $${formattedPeak} peak curve`
            : roundedGap > 0
              ? `+${roundedGap.toFixed(1)}% above $${formattedPeak} peak curve`
              : `0.0% vs $${formattedPeak} peak curve`;
      }
      return {
        ...common,
        modelValue: peak !== null ? roundTo(peak, 2) : null,
        gapPct: gapPct !== null ? roundTo(gapPct, 2) : null,
        displayReading,
      };
    }

    if (id === "onchain-mvrv") {
      const { mvrv, realizedPrice } = inputs.mvrv;
      return {
        ...common,
        modelValue: realizedPrice !== null ? roundTo(realizedPrice, 2) : null,
        gapPct: mvrv !== null ? roundTo((mvrv - 1) * 100, 2) : null,
        displayReading:
          mvrv !== null && realizedPrice !== null
            ? `MVRV ${roundTo(mvrv, 2)}x (RP $${Math.round(realizedPrice).toLocaleString("en-US")})`
            : "Unavailable",
      };
    }

    if (id === "technical-sma") {
      const { sma200w, sma200wRatio, mayerMultiple } = inputs.technical;
      return {
        ...common,
        modelValue: sma200w !== null ? roundTo(sma200w, 2) : null,
        gapPct:
          sma200wRatio !== null ? roundTo((sma200wRatio - 1) * 100, 2) : null,
        displayReading: `200W ${sma200wRatio !== null ? roundTo(sma200wRatio, 2) : "-"}x · Mayer ${mayerMultiple !== null ? roundTo(mayerMultiple, 2) : "-"}x`,
      };
    }

    const bg = inputs.btcGold;
    return {
      ...common,
      modelValue: roundTo(bg.goldPriceUsd, 2),
      gapPct: bg.zScore !== null ? roundTo(bg.zScore, 3) : null,
      displayReading: `52w Z ${bg.zScore !== null ? roundTo(bg.zScore, 2) : "-"} (BTC/XAU ${roundTo(bg.ratio, 2)})`,
      ...(bg.goldDriven
        ? {
            goldDriven: true,
            note: formatGoldDrivenNote(bg.goldShare, bg.goldLegPct, bg.btcLegPct),
          }
        : {}),
    };
  });
}
