import { useMemo, useState } from "react";
import { computeSignalDetailedBacktests } from "../../shared/backtest.ts";
import { MODEL_METADATA, getCompositeZone } from "../../shared/composite.ts";
import { clamp, roundTo } from "../../shared/math.ts";
import {
  evaluateLinearChannel,
  evaluateVolatilityDecayAtYear,
} from "../../shared/models/volatility.ts";
import type {
  AllModelId,
  BacktestHorizonStats,
  HistoryDocument,
  LiveDocument,
  LiveSignalReading,
  ModelMetadata,
  ModelsDocument,
  SignalId,
} from "../../shared/types.ts";
import {
  formatBlockHeight,
  formatRatio,
  formatSignedPct,
  formatUsd,
  formatZScore,
} from "../lib/format.ts";

export interface SignalGridProps {
  history: HistoryDocument;
  models: ModelsDocument;
  live: LiveDocument;
  activeSpotlightModel?: AllModelId | null;
  onSpotlightModel: (modelId: AllModelId) => void;
}

type FilterMode = "all" | "core" | "overlay";

interface ModelOriginInfo {
  origin: string;
  thesis: string;
  caveat: string;
  chartTargetLabel: string;
}

const MODEL_ORIGINS: Readonly<Record<AllModelId, ModelOriginInfo>> = {
  "power-law": {
    origin: "Harold Burger (2019) & Giovanni Santostasi scale-invariant adoption law",
    thesis:
      "Models Bitcoin as a growing network whose log-price scales linearly with log-time since the Genesis block, scoring live deviations by expanding walk-forward residual percentiles.",
    caveat:
      "Highly sensitive to 2010–2017 regression start year (fair value shifts materially depending on early-era inclusion) and exposed to floor breaches like Dec 2026 if post-ETF adoption slows below the 5.7+ full-history slope.",
    chartTargetLabel: "Power Law",
  },
  "cycle-lows": {
    origin: "Fred Krueger & PlanC block-height bear-floor regression",
    thesis:
      "Regresses only the four major historical bear-market capitulation lows against cumulative Block Height (and Genesis days) to anchor a structural macro floor independent of bull-market mania.",
    caveat:
      "Fitted on a tiny sample size (N = 4 bear lows: 2011, 2015, 2018, 2022). High R² (~99.9%) over four points carries wide out-of-sample tail risk if a macro liquidity shock pierces trend before mean-reverting.",
    chartTargetLabel: "Cycle Lows Floor",
  },
  "log-log-peaks": {
    origin: "Post-2017 Institutional Diminishing-Return Study (2017 / 2021 / 2025 peaks)",
    thesis:
      "Fits a gentler ~2.98 power-law ceiling across institutional-era peaks with a parallel trough floor, correcting classic Power Law's over-optimistic upside projections.",
    caveat:
      "Anchored to only three post-2017 cycle tops; sovereign treasury adoption or prolonged liquidity droughts could break the ~2.98 slope in either direction.",
    chartTargetLabel: "Log-Log Band",
  },
  "onchain-mvrv": {
    origin: "Murad Mahmudov & David Puell (2018) via Coin Metrics CapMVRVCur",
    thesis:
      "Measures aggregate market cap divided by on-chain UTXO cost basis (Realized Price = Spot / MVRV). Sub-1.0x readings signal broad holder capitulation; 3.5x+ marks historic distribution.",
    caveat:
      "Spot ETFs, omnibus exchange custody, and L2/wrapped BTC keep coins stationary on-chain, gradually dampening peak MVRV readings compared with 2013–2017 retail cycles.",
    chartTargetLabel: "Realized Price + MVRV",
  },
  "technical-sma": {
    origin: "Trace Mayer (200D Mayer Multiple) & PlanB / macro 200-Week SMA floor",
    thesis:
      "Combines walk-forward percentile ranks of Spot / 200-Week SMA (4-year structural floor) and Spot / 200-Day SMA (medium-term momentum stretch) into a single trend pillar.",
    caveat:
      "Purely backward-looking moving averages lag sharp V-shaped crashes and can sit artificially elevated if secular CAGR compresses faster than the 4-year trailing window adapts.",
    chartTargetLabel: "200W SMA",
  },
  "btc-gold": {
    origin: "Cross-asset hard-money relative value with Log-Decomposition Gold-Move Guard",
    thesis:
      "Tracks Bitcoin priced in COMEX Gold via a 52-week rolling Z-score to detect cross-asset dislocation, automatically halving its vote weight whenever a gold rally drives >15% of the ratio drop.",
    caveat:
      "Gold-rally distortion (such as Sep 2026) can make BTC/XAU look deeply oversold even when BTC/USD is healthy; macro repricing of sovereign gold reserves can keep the ratio stretched for quarters.",
    chartTargetLabel: "BTC/Gold Sub-Panel",
  },
  "cycle-phase": {
    origin: "210,000-block Halving Clock & Benjamin Cowen April 2020 Macro Roadmap",
    thesis:
      "Contextualizes where Bitcoin sits relative to the latest halving, prior post-ATH bear analogues (2018 & 2022), and multi-decade structural milestones ($100k → $300k–$500k → $1M).",
    caveat:
      "Non-voting context only: as block subsidy drops below 1% annualized issuance, mechanical halving supply shocks weaken relative to global liquidity and ETF flows.",
    chartTargetLabel: "Cowen Roadmap",
  },
  "linear-channel": {
    origin: "Arithmetic Cycle Channel ('Great Martis' linear ceiling & floor)",
    thesis:
      "Projects constant dollar gains (+$13,333/yr ceiling from 2018; +$3,140/yr floor from late 2022) as a skeptical baseline illustrating what happens if Bitcoin stops compounding geometrically.",
    caveat:
      "Arithmetic increments mechanically force nominal CAGR to collapse to ~5.7% in the 2030s while still implying punishing -77% to -80% crashes—internally inconsistent with maturing institutional volatility.",
    chartTargetLabel: "Linear Channel",
  },
  "vol-corridor": {
    origin: "2010–2045 Volatility Compression Study (Raw Exp, 15% Gold Floor, Power-Law)",
    thesis:
      "Links decaying 365-day realized volatility (~155% → ~50% → ~25%) directly to shrinking institutional bear-market drawdowns and dampened blow-off peaks through 2040.",
    caveat:
      "Smooth multi-year decay curves break temporarily during systemic credit crises or forced leverage liquidations, when short-term 90d realized volatility can spike back above 80%.",
    chartTargetLabel: "Vol Corridor + Decay",
  },
};

function isCoreSignalId(id: AllModelId): id is SignalId {
  return (
    id === "power-law" ||
    id === "cycle-lows" ||
    id === "log-log-peaks" ||
    id === "onchain-mvrv" ||
    id === "technical-sma" ||
    id === "btc-gold"
  );
}

function getStanceColors(stance: "value" | "neutral" | "overheated"): {
  fg: string;
  bg: string;
  label: string;
} {
  if (stance === "value") {
    return {
      fg: "var(--tone-emerald)",
      bg: "var(--tone-emerald-soft)",
      label: "Value",
    };
  }
  if (stance === "overheated") {
    return {
      fg: "var(--tone-rose)",
      bg: "var(--tone-rose-soft)",
      label: "Overheated",
    };
  }
  return {
    fg: "var(--tone-slate)",
    bg: "var(--tone-slate-soft)",
    label: "Neutral",
  };
}

function getScoreBarColor(score: number): string {
  const zone = getCompositeZone(roundTo(score, 1));
  return `var(--tone-${zone.tone})`;
}

function formatMedianReturn(stat: BacktestHorizonStats): string {
  if (stat.episodeCount === 0) return "—";
  const rounded = Math.round(stat.medianReturnPct);
  return `${rounded > 0 ? "+" : ""}${rounded.toLocaleString("en-US")}%`;
}

function formatWilsonPct(stat: BacktestHorizonStats): string {
  if (stat.episodeCount === 0) return "—";
  return `${Math.round(stat.wilson90Lower * 100)}%`;
}

function formatWinPct(stat: BacktestHorizonStats): string {
  if (stat.episodeCount === 0) return "—";
  return `${Math.round(stat.winRate * 100)}%`;
}

interface LiveCardMetrics {
  levelLabel: string;
  levelValue: string;
  gapLabel: string;
  gapValue: string;
  gapNumeric: number | null;
  secondaryLine: string;
}

function resolveCardMetrics(
  meta: ModelMetadata,
  reading: LiveSignalReading | undefined,
  history: HistoryDocument,
  models: ModelsDocument,
  live: LiveDocument,
): LiveCardMetrics {
  const latestRow = history.rows[history.rows.length - 1];
  const spot = live.spot.priceUsd;

  if (meta.id === "power-law" && reading) {
    return {
      levelLabel: "Fair Value",
      levelValue: formatUsd(reading.modelValue),
      gapLabel: "% Gap vs Spot",
      gapValue: formatSignedPct(reading.gapPct, 1),
      gapNumeric: reading.gapPct,
      secondaryLine: `Full-history slope ${roundTo(models.powerLaw.fullHistory.slope, 2)} · R² ${(models.powerLaw.fullHistory.rSquared * 100).toFixed(2)}%`,
    };
  }

  if (meta.id === "cycle-lows" && reading) {
    return {
      levelLabel: "Bear Floor",
      levelValue: formatUsd(reading.modelValue),
      gapLabel: "% Gap vs Spot",
      gapValue: formatSignedPct(reading.gapPct, 1),
      gapNumeric: reading.gapPct,
      secondaryLine: `Block OLS slope ${roundTo(models.cycleLows.blockHeightOls.slope, 2)} · N=${models.cycleLows.anchors.length} bear lows`,
    };
  }

  if (meta.id === "log-log-peaks" && reading) {
    const peak = reading.modelValue;
    const trough =
      peak !== null &&
      Number.isFinite(models.logLogPeaks.troughMultiplier) &&
      models.logLogPeaks.troughMultiplier > 0
        ? roundTo(peak * models.logLogPeaks.troughMultiplier, 2)
        : latestRow?.models.logLogTrough ?? null;
    return {
      levelLabel: "Peak Curve",
      levelValue: formatUsd(peak),
      gapLabel: "% Gap vs Peak",
      gapValue: formatSignedPct(reading.gapPct, 1),
      gapNumeric: reading.gapPct,
      secondaryLine: `Slope ${roundTo(models.logLogPeaks.exponent, 2)} · Trough band ${formatUsd(trough)}`,
    };
  }

  if (meta.id === "onchain-mvrv" && reading) {
    const liveMvrv =
      reading.modelValue && reading.modelValue > 0
        ? spot / reading.modelValue
        : latestRow?.mvrv ?? null;
    return {
      levelLabel: "MVRV / Realized",
      levelValue: `${formatRatio(liveMvrv, 2)} · ${formatUsd(reading.modelValue)}`,
      gapLabel: "% vs Realized",
      gapValue: formatSignedPct(reading.gapPct, 1),
      gapNumeric: reading.gapPct,
      secondaryLine: reading.displayReading,
    };
  }

  if (meta.id === "technical-sma" && reading) {
    return {
      levelLabel: "200W SMA",
      levelValue: formatUsd(reading.modelValue),
      gapLabel: "% vs 200W SMA",
      gapValue: formatSignedPct(reading.gapPct, 1),
      gapNumeric: reading.gapPct,
      secondaryLine: reading.displayReading,
    };
  }

  if (meta.id === "btc-gold" && reading) {
    const ratio =
      reading.modelValue && reading.modelValue > 0
        ? spot / reading.modelValue
        : null;
    return {
      levelLabel: "BTC / Gold Ratio",
      levelValue:
        ratio !== null ? `${ratio.toFixed(2)} oz` : reading.displayReading,
      gapLabel: "52w Z-Score",
      gapValue: formatZScore(reading.gapPct, 2),
      gapNumeric: reading.gapPct,
      secondaryLine: `COMEX Gold ${formatUsd(live.gold.priceUsd)}/oz${reading.goldDriven ? " · Gold-Guard 50%" : ""}`,
    };
  }

  if (meta.id === "cycle-phase") {
    return {
      levelLabel: "Halving Clock",
      levelValue: `Cycle ${live.cyclePhase.currentCycle} · Day ${live.cyclePhase.daysSinceHalving}`,
      gapLabel: "ATH Drawdown",
      gapValue: formatSignedPct(live.cyclePhase.drawdownFromAthPct, 1),
      gapNumeric: live.cyclePhase.drawdownFromAthPct,
      secondaryLine: `${live.cyclePhase.cowenCurrentPhase} · ${live.cyclePhase.daysUntilNextHalving}d to next halving`,
    };
  }

  if (meta.id === "linear-channel") {
    const lin = evaluateLinearChannel(live.asOf.btcSpot.slice(0, 10));
    const ceiling = lin.ceiling ?? latestRow?.models.linearCeiling ?? null;
    const floor = lin.floor ?? latestRow?.models.linearFloor ?? null;
    const gapToCeil =
      ceiling && ceiling > 0 ? ((spot / ceiling) - 1) * 100 : null;
    return {
      levelLabel: "Ceiling / Floor",
      levelValue: `${formatUsd(ceiling, { compact: true })} / ${formatUsd(floor, { compact: true })}`,
      gapLabel: "% vs Ceiling",
      gapValue: formatSignedPct(gapToCeil, 1),
      gapNumeric: gapToCeil,
      secondaryLine: `Implied 2030s CAGR: ~${models.linearChannel.implied2030sCagrPct.toFixed(1)}%/yr`,
    };
  }

  // vol-corridor
  const vol365 = latestRow?.vol365 ?? null;
  const vol90 = latestRow?.vol90 ?? null;
  const proj2030 = models.projections2027To2040.find(
    (p) => p.date === "2030-07-01",
  );
  const baseVol2040 =
    models.volatilityDecay.find((d) => d.year === 2040)
      ?.asymptoticGoldFloor ??
    evaluateVolatilityDecayAtYear(2040).asymptoticGoldFloor;
  const gapTo2030Floor =
    proj2030 && proj2030.volCorridorLow > 0
      ? ((spot / proj2030.volCorridorLow) - 1) * 100
      : null;
  return {
    levelLabel: "365d / 90d Vol",
    levelValue: `${vol365 !== null ? `${vol365.toFixed(1)}%` : "—"} / ${vol90 !== null ? `${vol90.toFixed(1)}%` : "—"}`,
    gapLabel: "vs 2030 Floor",
    gapValue: formatSignedPct(gapTo2030Floor, 1),
    gapNumeric: gapTo2030Floor,
    secondaryLine: `2030 Compressed Floor: ${formatUsd(proj2030?.volCorridorLow, { compact: true })} · 2040 Base Vol ~${roundTo(baseVol2040, 1).toFixed(1)}%`,
  };
}

function BacktestStripTable({
  signalId,
  valueHorizons,
  overheatedHorizons,
  valueThreshold,
  overheatedThreshold,
}: {
  signalId: SignalId;
  valueHorizons: readonly BacktestHorizonStats[];
  overheatedHorizons: readonly BacktestHorizonStats[];
  valueThreshold: number;
  overheatedThreshold: number;
}) {
  return (
    <div
      className="btc-inset rounded-xl p-2.5"
      data-testid={`backtest-strip-${signalId}`}
    >
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span
          className="font-mono-tabular text-[10px] font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-muted)" }}
        >
          Honest Backtest (2012–Present)
        </span>
        <span
          className="font-mono-tabular text-[10px]"
          style={{ color: "var(--text-dim)" }}
        >
          Non-overlapping · W90 floor
        </span>
      </div>

      <div
        className="overflow-x-auto"
        tabIndex={0}
        role="region"
        aria-label={`Backtest results table for ${signalId}`}
      >
        <table className="font-mono-tabular w-full border-collapse text-[11px]">
          <thead>
            <tr
              className="border-b text-left text-[10px]"
              style={{
                borderColor: "var(--border-subtle)",
                color: "var(--text-dim)",
              }}
            >
              <th scope="col" className="py-1 pr-2 font-medium">
                Regime
              </th>
              <th scope="col" className="px-1.5 py-1 font-medium">
                1Y Med (N / W90)
              </th>
              <th scope="col" className="px-1.5 py-1 font-medium">
                2Y Med (N / W90)
              </th>
              <th scope="col" className="pl-1.5 py-1 font-medium">
                4Y Med (N / W90)
              </th>
            </tr>
          </thead>
          <tbody>
            <tr
              className="border-b"
              style={{ borderColor: "var(--border-subtle)" }}
            >
              <th
                scope="row"
                className="py-1.5 pr-2 text-left font-semibold whitespace-nowrap"
                style={{ color: "var(--tone-emerald)" }}
              >
                Value ≤{valueThreshold}
              </th>
              {valueHorizons.map((h) => (
                <td key={h.horizonYears} className="px-1.5 py-1.5 whitespace-nowrap">
                  <div
                    className="font-semibold"
                    style={{
                      color:
                        h.episodeCount === 0
                          ? "var(--text-dim)"
                          : h.medianReturnPct >= 0
                            ? "var(--tone-emerald)"
                            : "var(--tone-rose)",
                    }}
                  >
                    {formatMedianReturn(h)}
                  </div>
                  <div
                    className="text-[10px]"
                    style={{ color: "var(--text-dim)" }}
                    title={`Win rate ${formatWinPct(h)} (${h.winCount}/${h.episodeCount}), Wilson 90% lower bound ${formatWilsonPct(h)}`}
                  >
                    N={h.episodeCount} · W90 {formatWilsonPct(h)}
                  </div>
                </td>
              ))}
            </tr>
            <tr>
              <th
                scope="row"
                className="py-1.5 pr-2 text-left font-semibold whitespace-nowrap"
                style={{ color: "var(--tone-rose)" }}
              >
                Hot ≥{overheatedThreshold}
              </th>
              {overheatedHorizons.map((h) => (
                <td key={h.horizonYears} className="px-1.5 py-1.5 whitespace-nowrap">
                  <div
                    className="font-semibold"
                    style={{
                      color:
                        h.episodeCount === 0
                          ? "var(--text-dim)"
                          : h.medianReturnPct >= 0
                            ? "var(--text-secondary)"
                            : "var(--tone-rose)",
                    }}
                  >
                    {formatMedianReturn(h)}
                  </div>
                  <div
                    className="text-[10px]"
                    style={{ color: "var(--text-dim)" }}
                    title={`Win rate ${formatWinPct(h)} (${h.winCount}/${h.episodeCount}), Wilson 90% lower bound ${formatWilsonPct(h)}`}
                  >
                    N={h.episodeCount} · W90 {formatWilsonPct(h)}
                  </div>
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}

function OverlayContextStrip({
  modelId,
  models,
  live,
}: {
  modelId: "cycle-phase" | "linear-channel" | "vol-corridor";
  models: ModelsDocument;
  live: LiveDocument;
}) {
  return (
    <div
      className="btc-inset rounded-xl p-2.5"
      data-testid={`backtest-strip-${modelId}`}
    >
      <div className="mb-1 flex items-center justify-between gap-2">
        <span
          className="font-mono-tabular text-[10px] font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-muted)" }}
        >
          Context Role (0% Composite Vote)
        </span>
        <span
          className="font-mono-tabular text-[10px]"
          style={{ color: "var(--tone-amber)" }}
        >
          Informational Overlay
        </span>
      </div>
      {modelId === "cycle-phase" ? (
        <p
          className="font-mono-tabular text-[11px] leading-relaxed"
          style={{ color: "var(--text-secondary)" }}
        >
          Cycle {live.cyclePhase.currentCycle} · ATH{" "}
          {formatUsd(live.cyclePhase.cycleAthPrice, { compact: true })} (
          {live.cyclePhase.cycleAthDate}) · {live.cyclePhase.daysSinceAth}d
          elapsed. Tracked against 2018 (-84%) &amp; 2022 (-78%) bear paths.
        </p>
      ) : modelId === "linear-channel" ? (
        <p
          className="font-mono-tabular text-[11px] leading-relaxed"
          style={{ color: "var(--text-secondary)" }}
        >
          Ceiling +${models.linearChannel.highSlopePerYear.toLocaleString("en-US")}
          /yr · Floor +$
          {models.linearChannel.lowSlopePerYear.toLocaleString("en-US")}/yr ·
          2030s CAGR collapses to ~
          {models.linearChannel.implied2030sCagrPct.toFixed(1)}% with static
          ~-77% drawdowns.
        </p>
      ) : (
        <p
          className="font-mono-tabular text-[11px] leading-relaxed"
          style={{ color: "var(--text-secondary)" }}
        >
          Drawdowns compress with institutional maturity: -94% → -86% → -84% →
          -78% → ~-67% → ~-50% as 365d vol decays toward a 15% Gold floor.
        </p>
      )}
    </div>
  );
}

function CalibrationDetails({
  modelId,
  models,
}: {
  modelId: AllModelId;
  models: ModelsDocument;
}) {
  if (modelId === "power-law") {
    return (
      <div className="space-y-1.5">
        <p
          className="font-mono-tabular text-[10px] font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-muted)" }}
        >
          Start-Year Sensitivity (2010–2017 OLS Fits)
        </p>
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
          {models.powerLaw.startYearSensitivity.slice(0, 8).map((fit) => (
            <div
              key={fit.startYear}
              className="font-mono-tabular rounded-lg border px-2 py-1 text-[10px]"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-subtle)",
              }}
            >
              <div style={{ color: "var(--text-dim)" }}>{fit.startYear}–Now</div>
              <div
                className="font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                {formatUsd(fit.currentFairValue, { compact: true })}
              </div>
              <div style={{ color: "var(--text-muted)" }}>
                b={fit.slope.toFixed(2)}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (modelId === "cycle-lows") {
    return (
      <div className="space-y-1.5">
        <p
          className="font-mono-tabular text-[10px] font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-muted)" }}
        >
          {models.cycleLows.anchors.length} Historical Bear-Low Anchors (R²{" "}
          {(models.cycleLows.blockHeightOls.rSquared * 100).toFixed(2)}%)
        </p>
        <div className="grid grid-cols-2 gap-1.5">
          {models.cycleLows.anchors.map((a) => (
            <div
              key={a.date}
              className="font-mono-tabular rounded-lg border px-2 py-1 text-[10px]"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-subtle)",
              }}
            >
              <div style={{ color: "var(--text-dim)" }}>
                {a.date}
                {a.confirmDate ? ` · conf. ${a.confirmDate}` : ""}
              </div>
              <div
                className="font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                {formatUsd(a.price)} · #{formatBlockHeight(a.blockHeight, true)}
              </div>
            </div>
          ))}
        </div>
        <p
          className="text-[11px] leading-relaxed"
          style={{ color: "var(--text-dim)" }}
        >
          Causal walk-forward rule: each bear low enters historical scoring only
          once its cycle window closes and spot recovers ≥ +100% off the low
          (zero look-ahead).
        </p>
      </div>
    );
  }

  if (modelId === "log-log-peaks") {
    return (
      <div className="space-y-1.5">
        <p
          className="font-mono-tabular text-[10px] font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-muted)" }}
        >
          Forward Diminishing-Return Peak Curve (Slope{" "}
          {models.logLogPeaks.exponent.toFixed(2)})
        </p>
        <div className="grid grid-cols-3 gap-1.5">
          {models.logLogPeaks.cycleTargets.map((t) => (
            <div
              key={t.year}
              className="font-mono-tabular rounded-lg border px-2 py-1 text-[10px]"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-subtle)",
              }}
            >
              <div style={{ color: "var(--text-dim)" }}>{t.year} Peak</div>
              <div
                className="font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                {formatUsd(t.midEstimate, { compact: true })}
              </div>
            </div>
          ))}
        </div>
        <p
          className="text-[11px] leading-relaxed"
          style={{ color: "var(--text-dim)" }}
        >
          Causal walk-forward rule: each peak enters historical scoring only
          after its cycle window closes and spot draws down ≥ 40% off the peak.
          Trough multiplier k ({models.logLogPeaks.troughMultiplier.toFixed(3)}{" "}
          current) is computed causally from the latest confirmed post-2017 bear
          low against the active peak OLS (0.20 pre-confirmation fallback).
        </p>
      </div>
    );
  }

  return null;
}

export function SignalGrid({
  history,
  models,
  live,
  activeSpotlightModel = null,
  onSpotlightModel,
}: SignalGridProps) {
  const [filter, setFilter] = useState<FilterMode>("all");
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const metadataList = useMemo(
    () => (models.metadata.length === 9 ? models.metadata : [...MODEL_METADATA]),
    [models.metadata],
  );

  const liveSignalMap = useMemo(
    () => new Map(live.signals.map((s) => [s.id, s])),
    [live.signals],
  );

  const detailedBacktests = useMemo(() => {
    const list = computeSignalDetailedBacktests(history.rows, {
      startDate: "2012-01-01",
      valueThresholdScore: 30,
      overheatedThresholdScore: 70,
    });
    return new Map(list.map((b) => [b.signalId, b]));
  }, [history.rows]);

  const filteredModels = useMemo(() => {
    if (filter === "all") return metadataList;
    return metadataList.filter((m) => m.category === filter);
  }, [filter, metadataList]);

  const allExpanded = useMemo(
    () =>
      filteredModels.length > 0 &&
      filteredModels.every((m) => Boolean(expandedIds[m.id])),
    [expandedIds, filteredModels],
  );

  const toggleCard = (id: AllModelId) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const toggleAll = () => {
    if (allExpanded) {
      setExpandedIds({});
    } else {
      const next: Record<string, boolean> = {};
      for (const m of metadataList) {
        next[m.id] = true;
      }
      setExpandedIds(next);
    }
  };

  return (
    <section
      id="signal-scorecard"
      aria-label="9-Model Signal Scorecard Grid"
      className="space-y-4"
      data-testid="signal-grid"
    >
      {/* Section Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p
            className="font-mono-tabular text-[11px] font-semibold uppercase tracking-widest"
            style={{ color: "var(--accent-brand)" }}
          >
            Layer 3 · The Proof
          </p>
          <h2
            className="mt-0.5 text-xl font-bold tracking-tight sm:text-2xl"
            style={{ color: "var(--text-primary)" }}
          >
            9-Model Signal Scorecard
          </h2>
          <p
            className="mt-1 max-w-3xl text-sm"
            style={{ color: "var(--text-muted)" }}
          >
            6 orthogonal Core Voting signals drive the 0–100 Composite, paired
            with 3 Non-Voting Context overlays. Every model discloses its
            non-overlapping 2012–Present backtest, Wilson 90% confidence floor,
            and exact failure modes.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex rounded-lg border p-0.5"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-subtle)",
            }}
            role="group"
            aria-label="Filter signal cards"
          >
            {(
              [
                { id: "all", label: "All (9)" },
                { id: "core", label: "Core Voting (6)" },
                { id: "overlay", label: "Context (3)" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                aria-pressed={filter === tab.id}
                onClick={() => setFilter(tab.id)}
                data-testid={`signal-filter-${tab.id}`}
                className="btc-btn rounded-md border-0 px-2.5 py-1 text-xs font-medium"
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={toggleAll}
            data-testid="signal-expand-all"
            className="btc-btn rounded-lg px-3 py-1.5 text-xs font-medium"
          >
            {allExpanded ? "Collapse Math" : "Expand All Math"}
          </button>
        </div>
      </div>

      {/* 9-Model Responsive Card Grid */}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {filteredModels.map((meta) => {
          const coreId: SignalId | null =
            meta.category === "core" && isCoreSignalId(meta.id)
              ? meta.id
              : null;
          const isCore = coreId !== null;
          const reading = coreId ? liveSignalMap.get(coreId) : undefined;
          const backtest = coreId ? detailedBacktests.get(coreId) : undefined;
          const origin = MODEL_ORIGINS[meta.id];
          const metrics = resolveCardMetrics(meta, reading, history, models, live);
          const isExpanded = Boolean(expandedIds[meta.id]);
          const isSpotlighted = activeSpotlightModel === meta.id;

          const stanceStyle = reading
            ? getStanceColors(reading.stance)
            : {
                fg: "var(--tone-amber)",
                bg: "var(--tone-amber-soft)",
                label: "Context Only",
              };

          const baseWeightPct = Math.round(meta.weight * 100);
          const effWeightPct = reading
            ? roundTo(reading.effectiveWeight * 100, 1)
            : 0;

          return (
            <article
              key={meta.id}
              data-testid={`signal-card-${meta.id}`}
              data-category={meta.category}
              className="btc-card flex min-w-0 flex-col justify-between gap-3.5 rounded-2xl p-4 transition-colors"
              style={{
                borderColor: isSpotlighted
                  ? "var(--accent-brand)"
                  : "var(--border-subtle)",
              }}
            >
              <div className="min-w-0 space-y-3">
                {/* Top Badges */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    className="font-mono-tabular inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide"
                    style={{
                      backgroundColor: isCore
                        ? "var(--bg-elevated)"
                        : "var(--tone-amber-soft)",
                      borderColor: isCore
                        ? "var(--border-strong)"
                        : "var(--border-accent)",
                      color: isCore
                        ? "var(--text-secondary)"
                        : "var(--tone-amber)",
                    }}
                    data-testid={`signal-badge-${meta.id}`}
                  >
                    {isCore
                      ? `Core Voting · ${effWeightPct}%${Math.abs(effWeightPct - baseWeightPct) >= 0.1 ? ` (Base ${baseWeightPct}%)` : ""}`
                      : "Non-Voting Context · 0%"}
                  </span>

                  <span
                    className="font-mono-tabular inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold"
                    style={{
                      backgroundColor: stanceStyle.bg,
                      color: stanceStyle.fg,
                    }}
                  >
                    {stanceStyle.label}
                  </span>
                </div>

                {/* Title */}
                <div>
                  <h3
                    className="text-base font-semibold leading-snug tracking-tight"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {meta.name}
                  </h3>
                  <p
                    className="font-mono-tabular mt-0.5 text-[11px]"
                    style={{ color: "var(--text-dim)" }}
                  >
                    {metrics.secondaryLine}
                  </p>
                </div>

                {/* Live Level & Gap Strip */}
                <div className="grid grid-cols-2 gap-2">
                  <div className="btc-inset rounded-xl px-3 py-2">
                    <div
                      className="font-mono-tabular text-[10px] uppercase tracking-wider"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {metrics.levelLabel}
                    </div>
                    <div
                      className="font-mono-tabular mt-0.5 text-sm font-bold"
                      style={{ color: "var(--text-primary)" }}
                      data-testid={`signal-level-${meta.id}`}
                    >
                      {metrics.levelValue}
                    </div>
                  </div>
                  <div className="btc-inset rounded-xl px-3 py-2">
                    <div
                      className="font-mono-tabular text-[10px] uppercase tracking-wider"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {metrics.gapLabel}
                    </div>
                    <div
                      className="font-mono-tabular mt-0.5 text-sm font-bold"
                      style={{
                        color:
                          metrics.gapNumeric === null
                            ? "var(--text-muted)"
                            : metrics.gapNumeric <= 0
                              ? "var(--tone-emerald)"
                              : "var(--tone-rose)",
                      }}
                      data-testid={`signal-gap-${meta.id}`}
                    >
                      {metrics.gapValue}
                    </div>
                  </div>
                </div>

                {/* 0–100 Score Bar (Core) or Non-Voting Context Bar (Overlay) */}
                {isCore && reading ? (
                  <div className="space-y-1">
                    <div className="font-mono-tabular flex items-center justify-between text-[11px]">
                      <span style={{ color: "var(--text-muted)" }}>
                        Signal Score (0–100)
                      </span>
                      <span
                        className="font-bold"
                        style={{ color: getScoreBarColor(reading.score) }}
                        data-testid={`signal-score-${meta.id}`}
                      >
                        {reading.score.toFixed(1)} / 100
                      </span>
                    </div>
                    <div
                      className="h-2 w-full overflow-hidden rounded-full"
                      style={{ backgroundColor: "var(--bg-elevated)" }}
                      role="progressbar"
                      aria-label={`${meta.shortName} score`}
                      aria-valuenow={Math.round(clamp(reading.score, 0, 100))}
                      aria-valuemin={0}
                      aria-valuemax={100}
                    >
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{
                          width: `${clamp(reading.score, 2, 100)}%`,
                          backgroundColor: getScoreBarColor(reading.score),
                        }}
                      />
                    </div>
                    {reading.goldDriven && reading.note ? (
                      <div
                        className="font-mono-tabular mt-1.5 rounded-lg border px-2.5 py-1.5 text-[10px]"
                        style={{
                          backgroundColor: "var(--tone-amber-soft)",
                          borderColor: "var(--border-accent)",
                          color: "var(--tone-amber)",
                        }}
                      >
                        Gold-Move Guard Active: {reading.note}
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <div
                    className="font-mono-tabular flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-[11px]"
                    style={{
                      backgroundColor: "var(--bg-inset)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-muted)",
                    }}
                  >
                    <span>Composite Vote Weight</span>
                    <span
                      className="font-semibold"
                      style={{ color: "var(--tone-amber)" }}
                    >
                      0% · Context Overlay Only
                    </span>
                  </div>
                )}

                {/* Honest Backtest Strip (2012–Present) */}
                {coreId && backtest ? (
                  <BacktestStripTable
                    signalId={coreId}
                    valueHorizons={backtest.valueHorizons}
                    overheatedHorizons={backtest.overheatedHorizons}
                    valueThreshold={backtest.valueThresholdScore}
                    overheatedThreshold={backtest.overheatedThresholdScore}
                  />
                ) : !isCore ? (
                  <OverlayContextStrip
                    modelId={
                      meta.id as "cycle-phase" | "linear-channel" | "vol-corridor"
                    }
                    models={models}
                    live={live}
                  />
                ) : null}

                {/* "Where This Model Breaks" Disclosure Box */}
                <div
                  className="rounded-xl border p-2.5"
                  style={{
                    backgroundColor: "var(--bg-inset)",
                    borderColor: "var(--border-subtle)",
                    borderLeftWidth: "3px",
                    borderLeftColor: "var(--tone-rose)",
                  }}
                  data-testid={`breaks-box-${meta.id}`}
                >
                  <p
                    className="font-mono-tabular text-[10px] font-semibold uppercase tracking-wider"
                    style={{ color: "var(--tone-rose)" }}
                  >
                    Where This Model Breaks
                  </p>
                  <p
                    className="mt-1 text-xs leading-relaxed"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {origin.caveat}
                  </p>
                </div>

                {/* Expandable Math, Thesis & Origin Details */}
                {isExpanded ? (
                  <div
                    className="btc-inset space-y-2.5 rounded-xl p-3"
                    data-testid={`signal-details-${meta.id}`}
                  >
                    <div>
                      <p
                        className="font-mono-tabular text-[10px] font-semibold uppercase tracking-wider"
                        style={{ color: "var(--text-muted)" }}
                      >
                        Origin &amp; Thesis
                      </p>
                      <p
                        className="mt-0.5 text-xs font-medium"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {origin.origin}
                      </p>
                      <p
                        className="mt-1 text-xs leading-relaxed"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {origin.thesis}
                      </p>
                    </div>

                    <div>
                      <p
                        className="font-mono-tabular text-[10px] font-semibold uppercase tracking-wider"
                        style={{ color: "var(--text-muted)" }}
                      >
                        Formula
                      </p>
                      <div
                        className="mt-1 overflow-x-auto rounded-lg border px-2.5 py-1.5"
                        tabIndex={0}
                        role="group"
                        aria-label={`${meta.name} formula`}
                        style={{
                          backgroundColor: "var(--bg-surface)",
                          borderColor: "var(--border-subtle)",
                          color: "var(--accent-brand)",
                        }}
                      >
                        <code className="font-mono-tabular block text-[11px]">
                          {meta.formula}
                        </code>
                      </div>
                    </div>

                    <CalibrationDetails modelId={meta.id} models={models} />
                  </div>
                ) : null}
              </div>

              {/* Footer Actions */}
              <div
                className="flex items-center justify-between gap-2 border-t pt-3"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                <button
                  type="button"
                  onClick={() => onSpotlightModel(meta.id)}
                  data-testid={`spotlight-btn-${meta.id}`}
                  className="btc-btn rounded-lg px-2.5 py-1.5 text-xs font-semibold"
                  style={
                    isSpotlighted
                      ? {
                          backgroundColor: "var(--accent-brand-soft)",
                          borderColor: "var(--border-accent)",
                          color: "var(--accent-brand)",
                        }
                      : undefined
                  }
                >
                  Spotlight on Chart ↑
                </button>

                <button
                  type="button"
                  aria-expanded={isExpanded}
                  onClick={() => toggleCard(meta.id)}
                  data-testid={`expand-signal-${meta.id}`}
                  className="btc-btn rounded-lg px-2.5 py-1.5 text-xs font-medium"
                >
                  {isExpanded ? "Hide Math" : "Math & Thesis"}
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
