import { clamp, computeIndependenceStats, roundTo } from "./math.ts";
import { FUNDING_HALF_LIFE_DAYS } from "./models/funding.ts";
import { MACRO_LIQUIDITY_HALF_LIFE_DAYS } from "./models/macro-liquidity.ts";
import { VALUATION_EWMA_HALF_LIFE_DAYS } from "./models/power-law.ts";
import {
  COMPOSITE_ZONES,
  CORE_SIGNAL_WEIGHTS,
  type ArchitectureIndependenceSummary,
  type CompositeZoneId,
  type CompositeZoneSpec,
  type DailySignalScores,
  type HistoryDailyRow,
  type LiveOverlayReading,
  type LiveSignalReading,
  type ModelMetadata,
  type OverlayId,
  type RegimeBreakAlert,
  type RegimeBreakTrigger,
  type SignalId,
  type SignalStance,
} from "./types.ts";

export const CORE_SIGNAL_IDS: readonly SignalId[] = [
  "power-law",
  "onchain-mvrv",
  "technical-sma",
  "macro-liquidity",
  "derivatives-funding",
] as const;

export const DEFAULT_WEIGHT_TOLERANCE = 1e-4;

/**
 * Normalizes a 5-pillar weight map across `CORE_SIGNAL_IDS` so weights sum to 1.0.
 * Returns `null` if any pillar weight is non-finite or `< 0`, or if the total sum `<= 0`.
 */
export function normalizeSignalWeights(
  weights: Readonly<Record<SignalId, number>>,
): Record<SignalId, number> | null {
  let sum = 0;
  for (const id of CORE_SIGNAL_IDS) {
    const val = weights[id];
    if (typeof val !== "number" || !Number.isFinite(val) || val < 0) return null;
    sum += val;
  }
  if (!Number.isFinite(sum) || sum <= 0) return null;
  return {
    "power-law": weights["power-law"] / sum,
    "onchain-mvrv": weights["onchain-mvrv"] / sum,
    "technical-sma": weights["technical-sma"] / sum,
    "macro-liquidity": weights["macro-liquidity"] / sum,
    "derivatives-funding": weights["derivatives-funding"] / sum,
  };
}

export const OVERLAY_MODEL_IDS: readonly OverlayId[] = [
  "cycle-lows",
  "log-log-peaks",
  "btc-gold",
  "miner-floor",
  "cycle-phase",
  "linear-channel",
  "vol-corridor",
] as const;

export const REGIME_BREAK_THRESHOLD_PCT = -20;

export const SIGNAL_LABELS: Readonly<Record<SignalId, string>> = {
  "power-law": "Start-Year-Blended Power Law",
  "onchain-mvrv": "Realized Price & MVRV (EWMA)",
  "technical-sma": "200-Week SMA Floor (EWMA)",
  "macro-liquidity": "Macro Liquidity (FRED Net Liq + NFCI)",
  "derivatives-funding": "Perp Funding Rate (30d Annualized)",
};

export const MODEL_METADATA: readonly ModelMetadata[] = [
  {
    id: "power-law",
    name: "Start-Year-Blended Power Law",
    shortName: "Power Law",
    category: "core",
    factorBucket: "valuation",
    weight: CORE_SIGNAL_WEIGHTS["power-law"],
    summary:
      "Causal geometric blend of 2010+ and 2013+ expanding log-log OLS fair values, with log-residuals normalized via 3.0Y half-life EWMA empirical percentiles (zero look-ahead).",
    formula:
      "fair(t) = sqrt(fair_2010(t) * fair_2013(t)),  score = EWMA_Pct_3Y(log10(P / fair))",
    whereItBreaks:
      "Assumes long-horizon adoption scaling persists; if secular CAGR decelerates faster than the 3-year EWMA half-life adapts, spot can pierce fair value deeply before stabilizing.",
  },
  {
    id: "onchain-mvrv",
    name: "Realized Price & MVRV Ratio (EWMA)",
    shortName: "MVRV Ratio",
    category: "core",
    factorBucket: "valuation",
    weight: CORE_SIGNAL_WEIGHTS["onchain-mvrv"],
    summary:
      "Coin Metrics CapMVRVCur (MarketCap / RealizedCap) scored via 3.0Y half-life EWMA empirical percentiles, adapting to diminishing peak MVRV multiples across maturing cycles.",
    formula: "MVRV = Price / RealizedPrice,  score = EWMA_Pct_3Y(CapMVRVCur)",
    whereItBreaks:
      "Off-chain spot ETFs and omnibus custody keep coins stationary on-chain; abrupt custody migrations can shift realized-price baselines relative to prior cycles.",
  },
  {
    id: "technical-sma",
    name: "200-Week SMA Macro Floor (EWMA)",
    shortName: "200W SMA",
    category: "core",
    factorBucket: "valuation",
    weight: CORE_SIGNAL_WEIGHTS["technical-sma"],
    summary:
      "Pure 200-Week SMA structural valuation (Price / SMA_1400d) normalized via 3.0Y half-life EWMA empirical percentiles; 200D SMA & Mayer Multiple are retained as non-voting telemetry.",
    formula: "score = EWMA_Pct_3Y(Price / SMA_1400d)",
    whereItBreaks:
      "Backward-looking 4-year moving averages lag sharp structural breaks; a prolonged bear market below 200W SMA triggers the Regime-Break Guard (>20% below floor).",
  },
  {
    id: "macro-liquidity",
    name: "Macro Liquidity (Fed Net Liquidity + NFCI)",
    shortName: "Macro Liquidity",
    category: "core",
    factorBucket: "macro-liquidity",
    weight: CORE_SIGNAL_WEIGHTS["macro-liquidity"],
    summary:
      "Zero-API-key FRED macro pillar combining Fed Net Liquidity YoY (WALCL − WTREGEN − RRPONTSYD×1000) and sign-inverted Chicago Fed NFCI (−NFCI) with publication-lag alignment (+1d / +5d).",
    formula:
      "0.5 * EWMA_Pct_2.5Y(NetLiq_YoY) + 0.5 * EWMA_Pct_2.5Y(-NFCI)",
    whereItBreaks:
      "Captures US dollar liquidity and credit stress but excludes non-US central banks (PBoC/BoJ/ECB) and fiscal impulse; sudden emergency QE can lag BTC inflection points.",
  },
  {
    id: "derivatives-funding",
    name: "Perp Funding Rate (30d Annualized)",
    shortName: "Perp Funding",
    category: "core",
    factorBucket: "derivatives-funding",
    weight: CORE_SIGNAL_WEIGHTS["derivatives-funding"],
    summary:
      "30-day trailing annualized BTC perpetual funding rate (Deribit primary + Kraken Futures failover, seeded 2019–present), scored contrarian via 2.5Y EWMA empirical percentile after a 180d warm-up gate.",
    formula:
      "score = EWMA_Pct_2.5Y(Mean_30d(Funding_AnnPct))  [active post-180d warmup]",
    whereItBreaks:
      "Spot-led ETF or sovereign rallies can persist with muted perp leverage; funding history starts in 2019 (shorter sample window than 2012–present valuation pillars).",
  },
  {
    id: "cycle-lows",
    name: "Power Law of Cycle Lows (Krueger / PlanC)",
    shortName: "Cycle Lows",
    category: "overlay",
    weight: 0,
    summary:
      "Non-voting structural bear-floor overlay (demoted from voting: r = 0.98 collinear with Power Law, N = 4 anchors). Also feeds the >20% Regime-Break floor breach detector.",
    formula: "log10(P_low) = a + b * log10(BlockHeight)  (causal post-+100% recovery)",
    whereItBreaks:
      "Fitted on only 4 historical bear lows (2011, 2015, 2018, 2022); high in-sample R² carries wide tail risk when macro shocks pierce the floor.",
  },
  {
    id: "log-log-peaks",
    name: "Post-2017 Diminishing-Return Log-Log",
    shortName: "Log-Log Peaks",
    category: "overlay",
    weight: 0,
    summary:
      "Non-voting institutional-era peak/trough corridor (demoted from voting: N = 3 peaks, null for 69% of history). Kept visible for cycle peak projections and bear trough context.",
    formula: "P_peak(t) ∝ (days since Genesis)^b,  P_trough(t) = k_causal * P_peak(t)",
    whereItBreaks:
      "Anchored to only three post-2017 tops (2017, 2021, 2025); structural ETF or sovereign treasury demand shifts can break the ~2.98 ceiling slope.",
  },
  {
    id: "btc-gold",
    name: "BTC / Gold 4-Year Trend-Adjusted Valuation",
    shortName: "BTC / Gold",
    category: "overlay",
    weight: 0,
    summary:
      "Non-voting cross-asset hard-money overlay reformulated to a 4-year (1,460d) log-ratio Z-score with EWMA normalization and a symmetric Gold-Move Guard in both directions.",
    formula:
      "Z_4Y = (ln(R) - mean_4Y(ln R)) / std_4Y(ln R),  symmetric guard if |Δln(Gold)|/|Δln(R)| > 15%",
    whereItBreaks:
      "Sovereign gold repricing can stretch BTC/XAU for multi-quarter regimes independently of BTC/USD fundamentals; excluded from composite voting.",
  },
  {
    id: "miner-floor",
    name: "Miner Electrical Production Cost",
    shortName: "Miner Floor",
    category: "overlay",
    weight: 0,
    summary:
      "Non-voting physical supply-side bear floor derived from Coin Metrics 14d SMA HashRate, deterministic halving issuance, and a strictly causal non-circular ASIC fleet efficiency (J/TH) curve, paired with nominal Puell Multiple companion telemetry.",
    formula:
      "ElecFloor = ((SMA14(HashRate) * J/TH(t) * 1.10 * 24 / 1000) * $0.05) / (144 * Subsidy),  All-In = ElecFloor / 0.60,  Puell = (Issuance * Price) / SMA365(Issuance * Price)",
    whereItBreaks:
      "Secular margin compression breaks sell/top signals (peak P/Elec decayed across cycles); halvings double modeled cost overnight (step-function discontinuity); geopolitical hashrate shocks (e.g. June 2021 China ban) spike P/Elec artificially; levels depend on modeled $0.05/kWh electricity, 1.10 PUE, and fleet J/TH lag assumptions; and companion Puell Multiple reduces identically to Price / 365D SMA outside 1-year post-halving windows while its 0.50× threshold is subject to volatility compression and halving-day step drops.",
  },
  {
    id: "cycle-phase",
    name: "4-Year Cycle Phase & Cowen Apr 2020 Roadmap",
    shortName: "Cycle Phase",
    category: "overlay",
    weight: 0,
    summary:
      "Non-voting halving clock, post-ATH bear drawdown analogues (2018 & 2022), and Benjamin Cowen's Fixed April 2020 Forecast (Unmodified) with realized hit/miss disclosure.",
    formula: "210,000-block halving clock & post-ATH drawdown trajectory",
    whereItBreaks:
      "Halving supply shocks shrink below 1% annualized issuance; Cowen's fixed April 2020 roadmap missed 2021–22 ('Uptrend' returned -43.8%). Strictly informational.",
  },
  {
    id: "linear-channel",
    name: "Linear Cycle Channel ('Great Martis')",
    shortName: "Linear Channel",
    category: "overlay",
    weight: 0,
    summary:
      "Non-voting arithmetic channel (+$13,333/yr ceiling from 2018, +$3,140/yr floor from late 2022) illustrating why linear slopes compress 2030s CAGR to ~5.7%.",
    formula: "P_high = 20000 + 13333*(t - 2018.0),  P_low = 15500 + 3140*(t - 2022.88)",
    whereItBreaks:
      "Arithmetic dollar increments mechanically force ~77% implied crashes and sub-6% nominal CAGR in the 2030s regardless of monetary debasement.",
  },
  {
    id: "vol-corridor",
    name: "Volatility Compression & 2027–2040 Corridor",
    shortName: "Vol Corridor",
    category: "overlay",
    weight: 0,
    summary:
      "Rolling 90d/365d realized volatility paired with 3 hardcoded parametric reference decay formulas (Raw Exponential, Asymptotic 15% Gold Floor, Power-Law) — not live OLS fits.",
    formula: "σ_base(t) = 15% + 35% * 0.912^(t - 2026)  [parametric reference]",
    whereItBreaks:
      "Hardcoded parametric reference curves (not live OLS fits) can be violated abruptly during systemic credit shocks or forced leverage liquidations.",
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

/**
 * Classifies a 0–100 pillar score into Value (<40), Neutral (40–60), or Overheated (>=60),
 * aligned cleanly with the 5 symmetric quintiles.
 */
export function classifySignalStance(score: number): SignalStance {
  if (score < 40) return "value";
  if (score < 60) return "neutral";
  return "overheated";
}

/**
 * Evaluates the Regime-Break / Structural Floor Breach Guard.
 * Fires whenever spot sits >20% below 200W SMA OR >20% below Cycle Lows floor (`gapPct < -20%`).
 * Preserves the raw mathematical composite score while attaching a clear regime-risk caveat.
 */
export function evaluateRegimeBreak(params: {
  sma200wGapPct: number | null;
  cycleLowsGapPct: number | null;
}): RegimeBreakAlert {
  const triggers: RegimeBreakTrigger[] = [];
  if (
    params.sma200wGapPct !== null &&
    Number.isFinite(params.sma200wGapPct) &&
    params.sma200wGapPct < REGIME_BREAK_THRESHOLD_PCT
  ) {
    triggers.push({
      benchmark: "sma-200w",
      label: "200W SMA",
      gapPct: roundTo(params.sma200wGapPct, 1),
      thresholdPct: REGIME_BREAK_THRESHOLD_PCT,
    });
  }
  if (
    params.cycleLowsGapPct !== null &&
    Number.isFinite(params.cycleLowsGapPct) &&
    params.cycleLowsGapPct < REGIME_BREAK_THRESHOLD_PCT
  ) {
    triggers.push({
      benchmark: "cycle-lows",
      label: "Cycle Lows Floor",
      gapPct: roundTo(params.cycleLowsGapPct, 1),
      thresholdPct: REGIME_BREAK_THRESHOLD_PCT,
    });
  }

  if (triggers.length === 0) {
    return {
      active: false,
      triggers: [],
      caveat: "",
    };
  }

  const summaryParts = triggers.map(
    (t) => `${t.gapPct.toFixed(1)}% vs ${t.label}`,
  );
  const caveat = `Regime-Break Caution: Spot is >20% below structural floor (${summaryParts.join("; ")}). Raw composite score is preserved, but historical trend-reversion assumptions face elevated structural-break risk.`;

  return {
    active: true,
    triggers,
    caveat,
  };
}

export function applyRegimeBreakToPostures(
  zone: CompositeZoneSpec,
  regimeBreak: RegimeBreakAlert,
): { newCashPosture: string; heldCoinsPosture: string } {
  if (!regimeBreak.active) {
    return {
      newCashPosture: zone.newCashPosture,
      heldCoinsPosture: zone.heldCoinsPosture,
    };
  }
  const suffix = " [Regime-Break Caution: >20% below structural floor — size defensively]";
  return {
    newCashPosture: `${zone.newCashPosture}${suffix}`,
    heldCoinsPosture: `${zone.heldCoinsPosture}${suffix}`,
  };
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
 * Computes the 0-100 weighted Composite Score across available Core Voting pillars.
 * Causally redistributes weight when any pillar is warming up / null (e.g. 25/25/25/25/0
 * before derivatives-funding clears its 180d empirical-CDF warm-up gate).
 */
export function computeCompositeScore(
  scores: DailySignalScores,
  options: {
    weights?: Readonly<Record<SignalId, number>>;
  } = {},
): CompositeComputationResult {
  const baseWeights = options.weights ?? CORE_SIGNAL_WEIGHTS;
  const rawActiveWeights: Record<SignalId, number> = {
    "power-law": 0,
    "onchain-mvrv": 0,
    "technical-sma": 0,
    "macro-liquidity": 0,
    "derivatives-funding": 0,
  };

  let weightSum = 0;
  let valueCount = 0;
  let neutralCount = 0;
  let overheatedCount = 0;
  let totalSignals = 0;

  for (const id of CORE_SIGNAL_IDS) {
    const val = scores[id];
    if (val === null || !Number.isFinite(val)) continue;

    const rawWeight = baseWeights[id];
    const w =
      typeof rawWeight === "number" && Number.isFinite(rawWeight)
        ? Math.max(0, rawWeight)
        : 0;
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
    "onchain-mvrv": 0,
    "technical-sma": 0,
    "macro-liquidity": 0,
    "derivatives-funding": 0,
  };

  let composite = 50;
  if (Number.isFinite(weightSum) && weightSum > 0) {
    composite = 0;
    for (const id of CORE_SIGNAL_IDS) {
      const val = scores[id];
      if (val === null || !Number.isFinite(val)) continue;
      const normWeight = rawActiveWeights[id] / weightSum;
      effectiveWeights[id] = normWeight;
      composite += normWeight * clamp(val, 0, 100);
    }
  }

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
  direction: "down" | "up" | null = "down",
): string {
  const verb = direction === "up" ? "BTC/XAU rise" : "BTC/XAU decline";
  if (!Number.isFinite(goldShare) || goldShare > 1) {
    return `Gold move outpaced BTC (${formatSignedPct(goldLegPct)} vs ${formatSignedPct(btcLegPct)}); cross-asset signal flagged.`;
  }
  const sharePct = Math.min(100, Math.max(0, Math.round(goldShare * 100)));
  const goldVerb = direction === "up" ? "falling" : "rising";
  return `Gold ${goldVerb} accounted for ${sharePct}% of ${verb} (symmetric guard active).`;
}

export interface LiveSignalFormatInputs {
  scores: DailySignalScores;
  effectiveWeights: Readonly<Record<SignalId, number>>;
  powerLaw: { fairValue: number; gapPct: number };
  mvrv: { mvrv: number | null; realizedPrice: number | null };
  technical: {
    sma200w: number | null;
    sma200wRatio: number | null;
    mayerMultiple: number | null;
  };
  macroLiquidity: {
    netLiquidityMillions: number | null;
    netLiquidityYoYPct: number | null;
    nfci: number | null;
  };
  funding: {
    rolling30dAnnualizedPct: number | null;
    source: string | null;
  };
}

/**
 * Formats all 5 core voting pillars consistently across daily and live builders.
 */
export function buildLiveSignalReadings(
  inputs: LiveSignalFormatInputs,
): LiveSignalReading[] {
  return CORE_SIGNAL_IDS.map((id) => {
    const candidateScore = inputs.scores[id];
    const hasScore = candidateScore !== null && Number.isFinite(candidateScore);
    const rawScore = hasScore ? clamp(candidateScore, 0, 100) : 50;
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
        displayReading: `${formatSignedPct(gapPct)} vs $${Math.round(fairValue).toLocaleString("en-US")} blended`,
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
        displayReading:
          sma200wRatio !== null
            ? `200W ${roundTo(sma200wRatio, 2)}x${mayerMultiple !== null ? ` (Mayer ${roundTo(mayerMultiple, 2)}x ref)` : ""}`
            : "Warming up",
      };
    }

    if (id === "macro-liquidity") {
      const { netLiquidityMillions, netLiquidityYoYPct, nfci } =
        inputs.macroLiquidity;
      const netLiqTrillions =
        netLiquidityMillions !== null ? netLiquidityMillions / 1_000_000 : null;
      return {
        ...common,
        modelValue:
          netLiquidityMillions !== null ? roundTo(netLiquidityMillions, 0) : null,
        gapPct:
          netLiquidityYoYPct !== null ? roundTo(netLiquidityYoYPct, 2) : null,
        displayReading:
          netLiqTrillions !== null &&
          netLiquidityYoYPct !== null &&
          nfci !== null
            ? `Net Liq $${netLiqTrillions.toFixed(2)}T (${formatSignedPct(netLiquidityYoYPct)} YoY) · NFCI ${nfci >= 0 ? "+" : ""}${nfci.toFixed(2)}`
            : "Warming up",
      };
    }

    const { rolling30dAnnualizedPct, source } = inputs.funding;
    return {
      ...common,
      modelValue:
        rolling30dAnnualizedPct !== null
          ? roundTo(rolling30dAnnualizedPct, 2)
          : null,
      gapPct:
        rolling30dAnnualizedPct !== null
          ? roundTo(rolling30dAnnualizedPct, 2)
          : null,
      displayReading:
        hasScore && rolling30dAnnualizedPct !== null
          ? `30d Ann. ${formatSignedPct(rolling30dAnnualizedPct, 1)}/yr${source ? ` (${source})` : ""}`
          : "Warming up (180d gate)",
      ...(!hasScore
        ? {
            note: "Empirical-CDF warm-up gate (180d) active; weight redistributed across active pillars.",
          }
        : {}),
    };
  });
}

export interface LiveOverlayFormatInputs {
  cycleLows: { floor: number | null; gapPct: number | null; score: number | null };
  logLogPeaks: { peak: number | null; gapPct: number | null; score: number | null };
  btcGold: {
    goldPriceUsd: number;
    zScore: number | null;
    score: number | null;
    ratio: number;
    goldDriven: boolean;
    goldDirection: "down" | "up" | null;
    goldShare: number;
    btcLegPct: number;
    goldLegPct: number;
  };
  minerFloor?: {
    elecFloor: number | null;
    prodCost: number | null;
    ratio: number | null;
    puellMultiple?: number | null;
    puell50Price?: number | null;
    asOfDate: string;
  };
}

export function buildLiveOverlayReadings(
  inputs: LiveOverlayFormatInputs,
): LiveOverlayReading[] {
  const { cycleLows, logLogPeaks, btcGold } = inputs;
  const clReading: LiveOverlayReading = {
    id: "cycle-lows",
    name: "Power Law of Cycle Lows",
    score: cycleLows.score !== null ? roundTo(cycleLows.score, 1) : null,
    modelValue: cycleLows.floor !== null ? roundTo(cycleLows.floor, 2) : null,
    gapPct: cycleLows.gapPct !== null ? roundTo(cycleLows.gapPct, 2) : null,
    displayReading:
      cycleLows.gapPct !== null && cycleLows.floor !== null
        ? `${formatSignedPct(cycleLows.gapPct)} vs $${Math.round(cycleLows.floor).toLocaleString("en-US")} floor`
        : "Warming up",
  };

  let llDisplay = "Warming up";
  if (logLogPeaks.gapPct !== null && logLogPeaks.peak !== null) {
    const roundedGap = normalizeZero(roundTo(logLogPeaks.gapPct, 1));
    const formattedPeak = Math.round(logLogPeaks.peak).toLocaleString("en-US");
    llDisplay =
      roundedGap < 0
        ? `${Math.abs(roundedGap).toFixed(1)}% below $${formattedPeak} peak curve`
        : roundedGap > 0
          ? `+${roundedGap.toFixed(1)}% above $${formattedPeak} peak curve`
          : `0.0% vs $${formattedPeak} peak curve`;
  }
  const llReading: LiveOverlayReading = {
    id: "log-log-peaks",
    name: "Post-2017 Diminishing-Return Log-Log",
    score: logLogPeaks.score !== null ? roundTo(logLogPeaks.score, 1) : null,
    modelValue: logLogPeaks.peak !== null ? roundTo(logLogPeaks.peak, 2) : null,
    gapPct: logLogPeaks.gapPct !== null ? roundTo(logLogPeaks.gapPct, 2) : null,
    displayReading: llDisplay,
  };

  const bgReading: LiveOverlayReading = {
    id: "btc-gold",
    name: "BTC / Gold 4Y Trend-Adjusted",
    score: btcGold.score !== null ? roundTo(btcGold.score, 1) : null,
    modelValue: roundTo(btcGold.goldPriceUsd, 2),
    gapPct: btcGold.zScore !== null ? roundTo(btcGold.zScore, 3) : null,
    displayReading: `4Y Z ${btcGold.zScore !== null ? roundTo(btcGold.zScore, 2) : "-"} (BTC/XAU ${roundTo(btcGold.ratio, 2)})`,
    ...(btcGold.goldDriven
      ? {
          goldDriven: true,
          note: formatGoldDrivenNote(
            btcGold.goldShare,
            btcGold.goldLegPct,
            btcGold.btcLegPct,
            btcGold.goldDirection,
          ),
        }
      : {}),
  };

  const readings: LiveOverlayReading[] = [clReading, llReading, bgReading];

  if (inputs.minerFloor) {
    const mf = inputs.minerFloor;
    const elecFloor =
      mf.elecFloor !== null && Number.isFinite(mf.elecFloor) && mf.elecFloor > 0
        ? roundTo(mf.elecFloor, 2)
        : null;
    const prodCost =
      mf.prodCost !== null && Number.isFinite(mf.prodCost) && mf.prodCost > 0
        ? roundTo(mf.prodCost, 2)
        : null;
    const ratio =
      mf.ratio !== null && Number.isFinite(mf.ratio) && mf.ratio > 0
        ? roundTo(mf.ratio, 3)
        : null;
    const gapPct = ratio !== null ? roundTo((ratio - 1) * 100, 2) : null;
    const puellMultiple =
      mf.puellMultiple !== undefined &&
      mf.puellMultiple !== null &&
      Number.isFinite(mf.puellMultiple) &&
      mf.puellMultiple > 0
        ? roundTo(mf.puellMultiple, 3)
        : null;
    const puell50Price =
      mf.puell50Price !== undefined &&
      mf.puell50Price !== null &&
      Number.isFinite(mf.puell50Price) &&
      mf.puell50Price > 0
        ? roundTo(mf.puell50Price, 2)
        : null;
    readings.push({
      id: "miner-floor",
      name: "Miner Electrical Production Cost",
      score: null,
      modelValue: elecFloor,
      secondaryModelValue: prodCost,
      gapPct,
      ratio,
      puellMultiple,
      puell50Price,
      asOfDate: mf.asOfDate,
      displayReading:
        elecFloor !== null && ratio !== null
          ? `${ratio.toFixed(2)}× vs $${Math.round(elecFloor).toLocaleString("en-US")} elec floor${prodCost !== null ? ` (All-In $${Math.round(prodCost).toLocaleString("en-US")})` : ""}${puellMultiple !== null ? ` · Puell ${puellMultiple.toFixed(2)}×` : ""}`
          : puellMultiple !== null
            ? `Puell ${puellMultiple.toFixed(2)}×`
            : "Unavailable",
    });
  }

  return readings;
}

/**
 * Computes honest empirical independence metrics (correlation-matrix PCA N_eff
 * AND Minimum-Torsion Meucci ENB) across all 5 Core Voting pillars and across the
 * 3 macro factor blocks (60% Valuation / 20% Macro Liquidity / 20% Perp Funding).
 */
export function computeArchitectureIndependence(
  rows: readonly HistoryDailyRow[],
): ArchitectureIndependenceSummary {
  const pillarRows: number[][] = [];
  const blockRows: number[][] = [];
  const dates: string[] = [];

  for (const r of rows) {
    const s = r.signalScores;
    const pl = s["power-law"];
    const mv = s["onchain-mvrv"];
    const sm = s["technical-sma"];
    const ma = s["macro-liquidity"];
    const fu = s["derivatives-funding"];
    if (
      pl !== null &&
      mv !== null &&
      sm !== null &&
      ma !== null &&
      fu !== null &&
      Number.isFinite(pl) &&
      Number.isFinite(mv) &&
      Number.isFinite(sm) &&
      Number.isFinite(ma) &&
      Number.isFinite(fu)
    ) {
      pillarRows.push([pl, mv, sm, ma, fu]);
      blockRows.push([(pl + mv + sm) / 3, ma, fu]);
      dates.push(r.date);
    }
  }

  const startDate = dates[0] ?? rows[0]?.date ?? "";
  const endDate = dates[dates.length - 1] ?? rows[rows.length - 1]?.date ?? "";
  const diffStartDate = dates[Math.min(30, Math.max(0, dates.length - 1))] ?? startDate;

  const pillarDiff30: number[][] = [];
  const blockDiff30: number[][] = [];
  for (let i = 30; i < pillarRows.length; i += 1) {
    pillarDiff30.push(pillarRows[i].map((v, j) => v - pillarRows[i - 30][j]));
    blockDiff30.push(blockRows[i].map((v, j) => v - blockRows[i - 30][j]));
  }

  const pillarLabels = [...CORE_SIGNAL_IDS];
  const pillarWeights = [0.2, 0.2, 0.2, 0.2, 0.2];
  const blockLabels = ["valuation", "macro-liquidity", "derivatives-funding"];
  const blockWeights = [0.6, 0.2, 0.2];

  return {
    factorWeights: {
      valuationPct: 60,
      macroLiquidityPct: 20,
      derivativesFundingPct: 20,
    },
    halfLivesDays: {
      valuation: VALUATION_EWMA_HALF_LIFE_DAYS,
      macroLiquidity: MACRO_LIQUIDITY_HALF_LIFE_DAYS,
      derivativesFunding: FUNDING_HALF_LIFE_DAYS,
    },
    pillars5Levels: computeIndependenceStats(
      pillarRows,
      pillarLabels,
      pillarWeights,
      startDate,
      endDate,
    ),
    pillars5Changes30d: computeIndependenceStats(
      pillarDiff30,
      pillarLabels,
      pillarWeights,
      diffStartDate,
      endDate,
    ),
    factorBlocks3Levels: computeIndependenceStats(
      blockRows,
      blockLabels,
      blockWeights,
      startDate,
      endDate,
    ),
    factorBlocks3Changes30d: computeIndependenceStats(
      blockDiff30,
      blockLabels,
      blockWeights,
      diffStartDate,
      endDate,
    ),
  };
}
