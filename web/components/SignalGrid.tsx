import { useMemo, useState } from "react";
import { computeSignalDetailedBacktests } from "../../shared/backtest.ts";
import { MODEL_METADATA, getCompositeZone } from "../../shared/composite.ts";
import { clamp, roundTo } from "../../shared/math.ts";
import { COWEN_ROADMAP_TITLE } from "../../shared/models/cycle-phase.ts";
import {
  evaluateLinearChannel,
  evaluateVolatilityDecayAtYear,
} from "../../shared/models/volatility.ts";
import type {
  AllModelId,
  BacktestHorizonStats,
  HistoryDocument,
  LiveDocument,
  LiveOverlayReading,
  LiveSignalReading,
  ModelMetadata,
  ModelsDocument,
  OverlayId,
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
    origin: "Harold Burger (2019) & Giovanni Santostasi — v3 Start-Year-Blended (2010+/2013+)",
    thesis:
      "Geometric blend of 2010+ and 2013+ expanding log-log OLS adoption curves, normalizing log-residuals via causal 3.0Y half-life EWMA empirical percentiles to adapt to secular maturity.",
    caveat:
      "Assumes long-horizon adoption scaling persists; if post-ETF CAGR slows faster than the 3-year EWMA half-life adapts, spot can remain deeply below trend during regime shifts.",
    chartTargetLabel: "Power Law",
  },
  "onchain-mvrv": {
    origin: "Murad Mahmudov & David Puell (2018) via Coin Metrics CapMVRVCur (EWMA)",
    thesis:
      "Measures aggregate market cap divided by on-chain UTXO cost basis (Realized Price = Spot / MVRV), scored via 3.0Y half-life EWMA empirical percentiles rather than static 3.5x–5.0x knots.",
    caveat:
      "Spot ETFs, omnibus exchange custody, and L2/wrapped BTC keep coins stationary on-chain, gradually dampening raw MVRV multiples relative to retail-only eras.",
    chartTargetLabel: "Realized Price + MVRV",
  },
  "technical-sma": {
    origin: "Pure 200-Week SMA Structural Macro Floor (EWMA)",
    thesis:
      "Tracks Spot / 200-Week SMA (1,400-day structural cycle floor) scored via 3.0Y half-life EWMA empirical percentiles. Removes the inverted 200D Mayer blend from composite voting (retained as telemetry).",
    caveat:
      "Backward-looking 4-year moving average lags sharp structural breaks; breaches >20% below 200W SMA trigger the Regime-Break Caution guard.",
    chartTargetLabel: "200W SMA",
  },
  "macro-liquidity": {
    origin: "FRED US Net Liquidity (WALCL − WTREGEN − RRP) & Chicago Fed NFCI",
    thesis:
      "Combines Federal Reserve Net Liquidity YoY growth and sign-inverted National Financial Conditions (-NFCI) with publication-lag alignment (+1d / +5d) and 2.5Y EWMA percentiles, providing genuine macro diversification outside BTC price ratios.",
    caveat:
      "Reflects US dollar liquidity and financial conditions only; excludes non-US central banks (PBoC/BoJ/ECB) and fiscal impulse, and can lag abrupt risk-off shocks.",
    chartTargetLabel: "Composite Sub-Panel",
  },
  "derivatives-funding": {
    origin: "Deribit BTC-PERPETUAL (Primary) + Kraken Futures PF_XBTUSD (Failover)",
    thesis:
      "30-day trailing annualized perpetual funding rate scored contrarian via 2.5Y EWMA empirical percentiles after a 180-day warm-up gate: crowded positive leverage marks overheating; washed-out negative funding marks value.",
    caveat:
      "Spot-led ETF or sovereign treasury rallies can trend for months with muted perp leverage; perpetual history starts in 2019 (shorter matched backtest window than 2012–present pillars).",
    chartTargetLabel: "Composite Sub-Panel",
  },
  "cycle-lows": {
    origin: "Fred Krueger & PlanC block-height bear-floor regression (Non-Voting Overlay)",
    thesis:
      "Regresses the four historical bear-market lows against cumulative Block Height. Demoted from composite voting in v3 due to r = 0.98 collinearity with Power Law and tiny N = 4 anchor count; still monitored by the >20% Regime-Break guard.",
    caveat:
      "Fitted on only 4 historical bear bottoms (2011, 2015, 2018, 2022). High in-sample R² (~99.9%) carries wide out-of-sample tail risk when macro shocks breach trend.",
    chartTargetLabel: "Cycle Lows Floor",
  },
  "log-log-peaks": {
    origin: "Post-2017 Institutional Diminishing-Return Study (Non-Voting Overlay)",
    thesis:
      "Fits a gentler ~2.98 power-law ceiling across institutional-era peaks (2017 / 2021 / 2025) with a causally updated trough band. Demoted from voting in v3 (N = 3 peaks, null for 69% of history).",
    caveat:
      "Anchored to only three post-2017 cycle tops; structural ETF or sovereign treasury flows can break the ~2.98 ceiling slope in either direction.",
    chartTargetLabel: "Log-Log Band",
  },
  "btc-gold": {
    origin: "Cross-Asset Hard-Money 4Y Trend-Adjusted Valuation w/ Symmetric Gold-Move Guard",
    thesis:
      "Reformulated in v3 from an inverted 52w momentum Z-score to a multi-year 4-year (1,460d) log-ratio Z-score with EWMA normalization and a symmetric Gold-Move Guard flagging gold-driven distortions in either direction. Non-voting context overlay.",
    caveat:
      "Independent sovereign repricing of gold can stretch BTC/XAU for multi-quarter regimes regardless of BTC/USD valuation; excluded from composite voting.",
    chartTargetLabel: "BTC/Gold Sub-Panel",
  },
  "miner-floor": {
    origin: "Physical Supply-Side Miner Economics (Coin Metrics HashRate + Versioned ASIC J/TH Curve)",
    thesis:
      "Estimates Bitcoin's electrical production floor and all-in production cost band (÷0.60) using strictly causal 14-day SMA Coin Metrics HashRate, deterministic halving issuance (144 × subsidy), and a price-independent ASIC fleet efficiency curve (2014–2026), paired with nominal Puell Multiple companion revenue telemetry. Non-circular & non-voting.",
    caveat:
      "Secular margin compression breaks sell/top signals (peak P/Elec decayed across cycles); halvings double cost per BTC overnight (step-function discontinuity); geopolitical hashrate shocks (e.g. June 2021 China ban) distort P/Elec sharply upward; floors depend on modeled $0.05/kWh electricity, 1.10 PUE, and fleet J/TH lag assumptions; and companion Puell Multiple reduces identically to Price / 365D SMA outside 1-year post-halving windows while its 0.50× threshold is subject to volatility compression and halving-day step drops.",
    chartTargetLabel: "Miner Floor",
  },
  "cycle-phase": {
    origin: `210,000-block Halving Clock & Benjamin Cowen — ${COWEN_ROADMAP_TITLE}`,
    thesis:
      "Contextualizes where Bitcoin sits relative to halving epochs, 2018 & 2022 post-ATH drawdown analogues, and Cowen's unmodified April 2020 macro roadmap (moved out of the hero strip in v3 with explicit hit/miss disclosure).",
    caveat:
      "Non-voting context only: Cowen's unmodified April 2020 forecast had real misses (e.g., '2021–22 Uptrend' actually returned -43.8%), and halving issuance shock shrinks below 1%/yr.",
    chartTargetLabel: "Cowen Roadmap",
  },
  "linear-channel": {
    origin: "Arithmetic Cycle Channel ('Great Martis' linear ceiling & floor)",
    thesis:
      "Projects constant dollar gains (+$13,333/yr ceiling from 2018; +$3,140/yr floor from late 2022) as a skeptical baseline illustrating what happens if Bitcoin stops compounding geometrically.",
    caveat:
      "Arithmetic increments mechanically force nominal CAGR to collapse to ~5.7% in the 2030s while still implying punishing -77% to -80% crashes.",
    chartTargetLabel: "Linear Channel",
  },
  "vol-corridor": {
    origin: "2010–2045 Volatility Compression Study (Hardcoded Parametric Reference Curves)",
    thesis:
      "Pairs rolling 90d/365d realized volatility with 3 hardcoded parametric reference decay equations (Raw Exp, 15% Gold Floor, Power-Law) — illustrative benchmarks, not live OLS fits.",
    caveat:
      "Hardcoded parametric reference formulas (not live OLS fits) break temporarily during systemic credit crises or forced leverage liquidations when 90d vol spikes above 80%.",
    chartTargetLabel: "Vol Corridor + Decay",
  },
};

function isCoreSignalId(id: AllModelId): id is SignalId {
  return (
    id === "power-law" ||
    id === "onchain-mvrv" ||
    id === "technical-sma" ||
    id === "macro-liquidity" ||
    id === "derivatives-funding"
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
  if (stat.dayCount === 0) return "—";
  const rounded = Math.round(stat.medianReturnPct);
  return `${rounded > 0 ? "+" : ""}${rounded.toLocaleString("en-US")}%`;
}

function formatDeltaBase(stat: BacktestHorizonStats): string {
  if (stat.dayCount === 0) return "—";
  const rounded = Math.round(stat.deltaVsBaseRatePct);
  return `${rounded > 0 ? "+" : ""}${rounded.toLocaleString("en-US")}pp`;
}

function formatWilsonPct(stat: BacktestHorizonStats): string {
  if (stat.episodeCount === 0) return "—";
  return `${Math.round(stat.wilson90Lower * 100)}%`;
}

function formatIndepEpMed(stat: BacktestHorizonStats): string {
  if (stat.episodeCount === 0) return "—";
  const rounded = Math.round(stat.independentEpisodeMedian);
  return `${rounded > 0 ? "+" : ""}${rounded.toLocaleString("en-US")}%`;
}

interface LiveCardMetrics {
  levelLabel: string;
  levelValue: string;
  gapLabel: string;
  gapValue: string;
  gapNumeric: number | null;
  gapColor?: string;
  secondaryLine: string;
}

function resolveCardMetrics(
  meta: ModelMetadata,
  reading: LiveSignalReading | undefined,
  overlayReading: LiveOverlayReading | undefined,
  history: HistoryDocument,
  models: ModelsDocument,
  live: LiveDocument,
): LiveCardMetrics {
  const latestRow = history.rows[history.rows.length - 1];
  const spot = live.spot.priceUsd;

  if (meta.id === "power-law" && reading) {
    return {
      levelLabel: "Blended Fair",
      levelValue: formatUsd(reading.modelValue),
      gapLabel: "% Gap vs Spot",
      gapValue: formatSignedPct(reading.gapPct, 1),
      gapNumeric: reading.gapPct,
      secondaryLine: `2010+ b=${roundTo(models.powerLaw.fullHistory.slope, 2)}${models.powerLaw.post2013 ? ` · 2013+ b=${roundTo(models.powerLaw.post2013.slope, 2)}` : ""} · 3Y EWMA`,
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
      secondaryLine: `${reading.displayReading} · 3Y EWMA`,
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

  if (meta.id === "macro-liquidity" && reading) {
    const netLiqT =
      reading.modelValue !== null ? reading.modelValue / 1_000_000 : null;
    return {
      levelLabel: "Fed Net Liq",
      levelValue: netLiqT !== null ? `$${netLiqT.toFixed(2)}T` : "—",
      gapLabel: "Net Liq YoY",
      gapValue: formatSignedPct(reading.gapPct, 1),
      gapNumeric: reading.gapPct,
      secondaryLine: reading.displayReading,
    };
  }

  if (meta.id === "derivatives-funding" && reading) {
    return {
      levelLabel: "30d Ann. Funding",
      levelValue:
        reading.modelValue !== null
          ? `${formatSignedPct(reading.modelValue, 1)}/yr`
          : "Warming up",
      gapLabel: "Positioning",
      gapValue:
        reading.modelValue !== null
          ? reading.modelValue >= 15
            ? "Crowded Long"
            : reading.modelValue <= 0
              ? "Washed Out"
              : "Balanced"
          : "180d Gate",
      gapNumeric: reading.modelValue,
      secondaryLine: reading.displayReading,
    };
  }

  if (meta.id === "cycle-lows") {
    const floor = overlayReading?.modelValue ?? latestRow?.models.cycleLowsFloor ?? null;
    const gap = overlayReading?.gapPct ?? latestRow?.gaps.cycleLowsPct ?? null;
    return {
      levelLabel: "Bear Floor",
      levelValue: formatUsd(floor),
      gapLabel: "% Gap vs Spot",
      gapValue: formatSignedPct(gap, 1),
      gapNumeric: gap,
      secondaryLine: `Block OLS slope ${roundTo(models.cycleLows.blockHeightOls.slope, 2)} · N=${models.cycleLows.anchors.length} bear lows`,
    };
  }

  if (meta.id === "log-log-peaks") {
    const peak = overlayReading?.modelValue ?? latestRow?.models.logLogPeak ?? null;
    const gap = overlayReading?.gapPct ?? latestRow?.gaps.logLogPeaksPct ?? null;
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
      gapValue: formatSignedPct(gap, 1),
      gapNumeric: gap,
      secondaryLine: `Slope ${roundTo(models.logLogPeaks.exponent, 2)} · Trough band ${formatUsd(trough)}`,
    };
  }

  if (meta.id === "btc-gold") {
    const goldPx = overlayReading?.modelValue ?? live.gold.priceUsd;
    const ratio = goldPx > 0 ? spot / goldPx : null;
    const z4y = overlayReading?.gapPct ?? latestRow?.gaps.btcGoldZ4y ?? null;
    return {
      levelLabel: "BTC / Gold Ratio",
      levelValue: ratio !== null ? `${ratio.toFixed(2)} oz` : "—",
      gapLabel: "4Y Log Z-Score",
      gapValue: formatZScore(z4y, 2),
      gapNumeric: z4y,
      secondaryLine: `COMEX Gold ${formatUsd(live.gold.priceUsd)}/oz${overlayReading?.goldDriven ? " · Symmetric Gold-Guard Active" : ""}`,
    };
  }

  if (meta.id === "miner-floor") {
    const elecFloor =
      overlayReading?.modelValue ??
      models.minerFloor?.latest.minerElecFloor ??
      latestRow?.models.minerElecFloor ??
      null;
    const prodCost =
      overlayReading?.secondaryModelValue ??
      models.minerFloor?.latest.minerProdCost ??
      latestRow?.models.minerProdCost ??
      null;
    const ratio =
      elecFloor !== null && elecFloor > 0 && spot > 0
        ? spot / elecFloor
        : (overlayReading?.ratio ??
          models.minerFloor?.latest.minerElecRatio ??
          latestRow?.gaps.minerElecRatio ??
          null);
    const asOfDate =
      overlayReading?.asOfDate ??
      models.minerFloor?.latest.asOfDate ??
      latestRow?.date ??
      "";
    return {
      levelLabel: "Elec Floor / All-In",
      levelValue:
        elecFloor !== null
          ? `${formatUsd(elecFloor, { compact: true })} / ${formatUsd(prodCost, { compact: true })}`
          : "—",
      gapLabel: "Spot / Elec Floor",
      gapValue: ratio !== null ? `${ratio.toFixed(2)}×` : "—",
      gapNumeric: ratio !== null ? ratio - 1.25 : null,
      gapColor:
        ratio === null
          ? "var(--text-muted)"
          : ratio <= 1.25
            ? "var(--tone-emerald)"
            : ratio <= 1.67
              ? "var(--tone-amber)"
              : "var(--text-secondary)",
      secondaryLine: `Elec ${formatUsd(elecFloor)} · All-In ${formatUsd(prodCost)}${asOfDate ? ` (as of ${asOfDate})` : ""}`,
    };
  }

  if (meta.id === "cycle-phase") {
    return {
      levelLabel: "Halving Clock",
      levelValue: `Cycle ${live.cyclePhase.currentCycle} · Day ${live.cyclePhase.daysSinceHalving}`,
      gapLabel: "ATH Drawdown",
      gapValue: formatSignedPct(live.cyclePhase.drawdownFromAthPct, 1),
      gapNumeric: live.cyclePhase.drawdownFromAthPct,
      secondaryLine: `${COWEN_ROADMAP_TITLE}: ${live.cyclePhase.cowenCurrentPhase}`,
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
    secondaryLine: `Hardcoded parametric ref · 2040 Base Vol ~${roundTo(baseVol2040, 1).toFixed(1)}%`,
  };
}

function BacktestStripTable({
  signalId,
  startDate,
  baseRateHorizons,
  valueHorizons,
  overheatedHorizons,
  valueThreshold,
  overheatedThreshold,
}: {
  signalId: SignalId;
  startDate: string;
  baseRateHorizons: readonly BacktestHorizonStats[];
  valueHorizons: readonly BacktestHorizonStats[];
  overheatedHorizons: readonly BacktestHorizonStats[];
  valueThreshold: number;
  overheatedThreshold: number;
}) {
  const startYear = startDate ? startDate.slice(0, 4) : "2012";
  const renderCell = (h: BacktestHorizonStats, isBase = false, positiveColor = "var(--tone-emerald)") => (
    <td key={h.horizonYears} className="px-1 py-1.5 align-top sm:px-1.5">
      <div
        className="font-semibold whitespace-nowrap"
        style={{
          color:
            h.dayCount === 0
              ? "var(--text-dim)"
              : isBase
                ? "var(--text-primary)"
                : h.medianReturnPct >= 0
                  ? positiveColor
                  : "var(--tone-rose)",
        }}
      >
        {formatMedianReturn(h)}
      </div>
      {!isBase && h.dayCount > 0 ? (
        <div
          className="text-[10px] font-medium whitespace-nowrap"
          style={{
            color:
              h.deltaVsBaseRatePct >= 0
                ? "var(--tone-emerald)"
                : "var(--tone-rose)",
          }}
        >
          Δ {formatDeltaBase(h)}
        </div>
      ) : null}
      <div
        className="text-[9px] whitespace-normal sm:whitespace-nowrap"
        style={{ color: "var(--text-dim)" }}
        title={`All-days win rate ${Math.round(h.winRate * 100)}% (${h.dayCount}d) · Anchor-locked independent episode median ${formatIndepEpMed(h)} (epN=${h.episodeCount}, epWins=${h.winCount}, W90=${formatWilsonPct(h)})`}
      >
        epN={h.episodeCount} · W90 {formatWilsonPct(h)}
        {h.lowSample && h.dayCount > 0 ? (
          <span
            className="mt-0.5 block w-fit rounded px-1 py-0.5 text-[8px] font-semibold uppercase sm:mt-0 sm:ml-1 sm:inline"
            style={{
              backgroundColor: "var(--tone-amber-soft)",
              color: "var(--tone-amber)",
            }}
          >
            Low Sample
          </span>
        ) : null}
      </div>
      {h.episodeCount > 0 ? (
        <div
          className="text-[9px] whitespace-nowrap"
          style={{ color: "var(--text-dim)" }}
        >
          epMed {formatIndepEpMed(h)}
        </div>
      ) : null}
    </td>
  );

  return (
    <div
      className="btc-inset rounded-xl p-2.5"
      data-testid={`backtest-strip-${signalId}`}
    >
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
        <span
          className="font-mono-tabular text-[11px] font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-muted)" }}
        >
          Matched Backtest ({startYear}–Present)
        </span>
        <span
          className="font-mono-tabular text-[11px]"
          style={{ color: "var(--text-dim)" }}
        >
          All-days med · Δ vs Base · epN
        </span>
      </div>

      <div
        className="overflow-x-auto"
        tabIndex={0}
        role="region"
        aria-label={`Backtest results table for ${signalId}`}
      >
        <table className="font-mono-tabular w-full border-collapse text-[10px] sm:text-[11px]">
          <thead>
            <tr
              className="border-b text-left text-[10px]"
              style={{
                borderColor: "var(--border-subtle)",
                color: "var(--text-dim)",
              }}
            >
              <th scope="col" className="py-1 pr-1 font-medium sm:pr-2">
                Regime
              </th>
              <th scope="col" className="px-1 py-1 font-medium sm:px-1.5">
                1Y<span className="block text-[9px] font-normal sm:inline"> (Δ Base)</span>
              </th>
              <th scope="col" className="px-1 py-1 font-medium sm:px-1.5">
                2Y<span className="block text-[9px] font-normal sm:inline"> (Δ Base)</span>
              </th>
              <th scope="col" className="px-1 py-1 font-medium sm:pl-1.5 sm:pr-0">
                4Y<span className="block text-[9px] font-normal sm:inline"> (Δ Base)</span>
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
                className="py-1.5 pr-1 text-left font-semibold whitespace-nowrap sm:pr-2"
                style={{ color: "var(--text-muted)" }}
              >
                Base Rate
              </th>
              {baseRateHorizons.map((h) => renderCell(h, true))}
            </tr>
            <tr
              className="border-b"
              style={{ borderColor: "var(--border-subtle)" }}
            >
              <th
                scope="row"
                className="py-1.5 pr-1 text-left font-semibold whitespace-nowrap sm:pr-2"
                style={{ color: "var(--tone-emerald)" }}
              >
                Value ≤{valueThreshold}
              </th>
              {valueHorizons.map((h) =>
                renderCell(h, false, "var(--tone-emerald)"),
              )}
            </tr>
            <tr>
              <th
                scope="row"
                className="py-1.5 pr-1 text-left font-semibold whitespace-nowrap sm:pr-2"
                style={{ color: "var(--tone-rose)" }}
              >
                Hot ≥{overheatedThreshold}
              </th>
              {overheatedHorizons.map((h) =>
                renderCell(h, false, "var(--text-secondary)"),
              )}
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
  overlayReading,
}: {
  modelId: OverlayId;
  models: ModelsDocument;
  live: LiveDocument;
  overlayReading?: LiveOverlayReading;
}) {
  return (
    <div
      className="btc-inset rounded-xl p-2.5"
      data-testid={`backtest-strip-${modelId}`}
    >
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <span
          className="font-mono-tabular text-[11px] font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-muted)" }}
        >
          Context Role (0% Composite Vote)
        </span>
        <span
          className="font-mono-tabular text-[11px]"
          style={{ color: "var(--tone-amber)" }}
        >
          Non-Voting Overlay
        </span>
      </div>
      {modelId === "cycle-lows" ? (
        <p
          className="font-mono-tabular text-[11px] leading-relaxed"
          style={{ color: "var(--text-secondary)" }}
        >
          Demoted from voting (r = 0.98 collinear with Power Law, N ={" "}
          {models.cycleLows.anchors.length}). Active structural floor monitor for
          the &gt;20% Regime-Break caution guard.
        </p>
      ) : modelId === "log-log-peaks" ? (
        <p
          className="font-mono-tabular text-[11px] leading-relaxed"
          style={{ color: "var(--text-secondary)" }}
        >
          Demoted from voting (N = 3 institutional tops, null 69% of history).
          Retained for forward 2029–2037 diminishing peak/trough context.
        </p>
      ) : modelId === "btc-gold" ? (
        <div className="space-y-1">
          <p
            className="font-mono-tabular text-[11px] leading-relaxed"
            style={{ color: "var(--text-secondary)" }}
          >
            Reformulated to 4-year (1,460d) log-ratio valuation (+132pp 1Y /
            +335pp 2Y spread) with symmetric Gold-Move Guard. Non-voting
            cross-asset context.
          </p>
          {overlayReading?.goldDriven && overlayReading.note ? (
            <p
              className="font-mono-tabular rounded border px-2 py-1 text-[11px]"
              style={{
                backgroundColor: "var(--tone-amber-soft)",
                borderColor: "var(--border-accent)",
                color: "var(--tone-amber)",
              }}
            >
              Symmetric Gold-Move Guard: {overlayReading.note}
            </p>
          ) : null}
        </div>
      ) : modelId === "miner-floor" ? (
        (() => {
          const pickPositiveFinite = (
            ...vals: (number | null | undefined)[]
          ): number | null => {
            for (const v of vals) {
              if (typeof v === "number" && Number.isFinite(v) && v > 0) {
                return v;
              }
            }
            return null;
          };
          const puellMultiple = pickPositiveFinite(
            overlayReading?.puellMultiple,
            models.minerFloor?.latest?.puellMultiple,
          );
          const puell50Price = pickPositiveFinite(
            overlayReading?.puell50Price,
            models.minerFloor?.latest?.puell50Price,
          );
          const puellBelow050 = models.minerFloor?.puellStats?.below050x ?? null;
          const puellColor =
            puellMultiple === null
              ? "var(--text-muted)"
              : puellMultiple < 0.5
                ? "var(--tone-emerald)"
                : puellMultiple <= 0.75
                  ? "var(--tone-amber)"
                  : "var(--text-primary)";

          return (
            <div className="space-y-1.5">
              {models.minerFloor ? (
                <>
                  <div
                    className="font-mono-tabular inline-flex flex-wrap items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-semibold"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                    data-testid="miner-floor-assumptions-pill"
                  >
                    <span>
                      ${models.minerFloor.assumptions.electricityRateUsdPerKwh.toFixed(2)}/kWh
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{models.minerFloor.assumptions.pue.toFixed(2)} PUE</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {models.minerFloor.latest.fleetEfficiencyJPerTh !== null
                        ? `${models.minerFloor.latest.fleetEfficiencyJPerTh.toFixed(1)} J/TH`
                        : "— J/TH"}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {models.minerFloor.latest.hashRateEh !== null
                        ? `${Math.round(models.minerFloor.latest.hashRateEh).toLocaleString("en-US")} EH/s`
                        : "— EH/s"}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span style={{ color: "var(--tone-amber)" }}>Non-Voting</span>
                  </div>
                  <div
                    className="font-mono-tabular rounded-lg border px-2 py-1.5 text-[11px]"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-subtle)",
                    }}
                    title="Nominal Puell Multiple = Daily Miner Issuance USD ÷ 365-day SMA of Daily Miner Issuance USD (144 × block subsidy × price). Measures miner revenue vs. 1Y average and equals Price / 365D SMA outside 1-year post-halving windows."
                    data-testid="miner-floor-puell-row"
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                      <span style={{ color: "var(--text-muted)" }}>
                        Puell Multiple (Rev / 365d Avg):
                      </span>
                      <span className="font-semibold" style={{ color: puellColor }}>
                        {puellMultiple !== null ? `${puellMultiple.toFixed(2)}×` : "—"}
                        {puell50Price !== null ? (
                          <span style={{ color: "var(--text-primary)" }}>
                            {" · "}0.50× line {formatUsd(puell50Price)}
                          </span>
                        ) : null}
                      </span>
                    </div>
                    <p
                      className="mt-0.5 text-[10px] leading-snug"
                      style={{ color: "var(--text-dim)" }}
                    >
                      Miner revenue vs. 1Y avg (equals Price / 365D SMA outside
                      post-halving years)
                      {puellBelow050 && puellBelow050.totalEpisodes > 0
                        ? ` · <0.50×: ${puellBelow050.totalEpisodes} ep (${puellBelow050.totalDays}d)`
                        : ""}
                      .
                    </p>
                  </div>
                  <p
                    className="font-mono-tabular text-[11px] leading-relaxed"
                    style={{ color: "var(--text-secondary)" }}
                    data-testid="miner-floor-breach-context"
                  >
                    Floor breaches (2014–Present):{" "}
                    <strong>
                      &lt;1.25× ({models.minerFloor.floorStats.below125x.totalEpisodes} ep,{" "}
                      {models.minerFloor.floorStats.below125x.totalDays}d)
                    </strong>
                    {models.minerFloor.floorStats.below125x.forward1y.episodeCount > 0
                      ? ` — 1Y completed: ${models.minerFloor.floorStats.below125x.forward1y.winCount}/${models.minerFloor.floorStats.below125x.forward1y.episodeCount} wins (med ${formatMedianReturn(models.minerFloor.floorStats.below125x.forward1y)})`
                      : ""}
                    {" · "}
                    <strong>
                      &lt;1.00× ({models.minerFloor.floorStats.below100x.totalEpisodes} ep,{" "}
                      {models.minerFloor.floorStats.below100x.totalDays}d)
                    </strong>
                    . All-in band = Elec ÷ {models.minerFloor.assumptions.elecToTotalCostRatio.toFixed(2)}.
                  </p>
                </>
              ) : (
                <p
                  className="font-mono-tabular text-[11px] leading-relaxed"
                  style={{ color: "var(--text-secondary)" }}
                >
                  $0.05/kWh · 1.10 PUE · 60% Elec-to-Total Cost Ratio · Non-Voting
                  supply-side bear floor overlay.
                </p>
              )}
            </div>
          );
        })()
      ) : modelId === "cycle-phase" ? (
        <div className="space-y-1">
          <p
            className="font-mono-tabular text-[11px] leading-relaxed"
            style={{ color: "var(--text-secondary)" }}
          >
            <strong>{COWEN_ROADMAP_TITLE}:</strong> {live.cyclePhase.cowenCurrentPhase}.
            Hit/miss record: 2019–20 Accum (+675% hit), 2021–22 Uptrend (-43.8%
            miss), 2023–24 $100k (hit), 2025–26 Bear (Oct &apos;25 ATH then 2026
            drawdown).
          </p>
        </div>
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
          Uses 3 hardcoded parametric reference decay formulas (not live OLS
          fits) mapping maturing drawdowns toward ~-50% as 365d vol approaches
          15–25%.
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
          className="font-mono-tabular text-[11px] font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-muted)" }}
        >
          Start-Year Sensitivity (2010–2017 OLS Fits)
        </p>
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
          {models.powerLaw.startYearSensitivity.slice(0, 8).map((fit) => (
            <div
              key={fit.startYear}
              className="font-mono-tabular rounded-lg border px-2 py-1 text-[11px]"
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
          className="font-mono-tabular text-[11px] font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-muted)" }}
        >
          {models.cycleLows.anchors.length} Historical Bear-Low Anchors (R²{" "}
          {(models.cycleLows.blockHeightOls.rSquared * 100).toFixed(2)}%)
        </p>
        <div className="grid grid-cols-2 gap-1.5">
          {models.cycleLows.anchors.map((a) => (
            <div
              key={a.date}
              className="font-mono-tabular rounded-lg border px-2 py-1 text-[11px]"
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
      </div>
    );
  }

  if (modelId === "log-log-peaks") {
    return (
      <div className="space-y-1.5">
        <p
          className="font-mono-tabular text-[11px] font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-muted)" }}
        >
          Forward Diminishing-Return Peak Curve (Slope{" "}
          {models.logLogPeaks.exponent.toFixed(2)})
        </p>
        <div className="grid grid-cols-3 gap-1.5">
          {models.logLogPeaks.cycleTargets.map((t) => (
            <div
              key={t.year}
              className="font-mono-tabular rounded-lg border px-2 py-1 text-[11px]"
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
      </div>
    );
  }

  if (modelId === "miner-floor" && models.minerFloor) {
    return (
      <div className="space-y-1.5">
        <p
          className="font-mono-tabular text-[11px] font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-muted)" }}
        >
          Versioned ASIC Fleet Efficiency Curve ({models.minerFloor.modelVersion})
        </p>
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
          {models.minerFloor.milestones.map((m) => (
            <div
              key={m.date}
              className="font-mono-tabular rounded-lg border px-2 py-1 text-[11px]"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-subtle)",
              }}
              title={m.hardwareNote}
            >
              <div style={{ color: "var(--text-dim)" }}>{m.date}</div>
              <div
                className="font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                {m.jPerTh} J/TH
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (modelId === "cycle-phase") {
    return (
      <div className="space-y-1.5">
        <p
          className="font-mono-tabular text-[11px] font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-muted)" }}
        >
          {COWEN_ROADMAP_TITLE} — Realized Hit / Miss Record
        </p>
        <div className="space-y-1">
          {models.cowenRoadmap.slice(0, 4).map((phase) => (
            <div
              key={phase.period}
              className="font-mono-tabular rounded-lg border px-2 py-1 text-[11px]"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-subtle)",
              }}
            >
              <span className="font-semibold" style={{ color: "var(--text-primary)" }}>
                {phase.label}:
              </span>{" "}
              <span style={{ color: "var(--text-muted)" }}>
                {phase.outcomeNote ?? phase.targetNote ?? phase.phase}
              </span>
            </div>
          ))}
        </div>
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
    () =>
      models.metadata.length === MODEL_METADATA.length
        ? models.metadata
        : [...MODEL_METADATA],
    [models.metadata],
  );
  const coreCount = useMemo(
    () => metadataList.filter((m) => m.category === "core").length,
    [metadataList],
  );
  const overlayCount = metadataList.length - coreCount;

  const liveSignalMap = useMemo(
    () => new Map(live.signals.map((s) => [s.id, s])),
    [live.signals],
  );

  const liveOverlayMap = useMemo(
    () => new Map((live.overlays ?? []).map((o) => [o.id, o])),
    [live.overlays],
  );

  const detailedBacktests = useMemo(() => {
    if (models.backtest.signals.length === 5) {
      return new Map(
        models.backtest.signals.map((s) => [
          s.signalId,
          {
            signalId: s.signalId,
            startDate: s.startDate,
            endDate: s.endDate,
            valueThresholdScore: s.valueThresholdScore,
            overheatedThresholdScore: s.overheatedThresholdScore,
            baseRateHorizons: s.baseRateHorizons,
            valueHorizons: s.horizons,
            overheatedHorizons: s.overheatedHorizons,
          },
        ]),
      );
    }
    const list = computeSignalDetailedBacktests(history.rows, {
      startDate: "2012-01-01",
      valueThresholdScore: 30,
      overheatedThresholdScore: 70,
    });
    return new Map(list.map((b) => [b.signalId, b]));
  }, [history.rows, models.backtest.signals]);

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

  const indep = models.independence;

  return (
    <section
      id="signal-scorecard"
      aria-label={`${metadataList.length}-Model Multi-Factor Signal Scorecard Grid`}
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
            Signal Breakdown
          </p>
          <h2
            className="mt-0.5 text-xl font-bold tracking-tight sm:text-2xl"
            style={{ color: "var(--text-primary)" }}
          >
            Multi-Factor Signal Scorecard ({coreCount} Core Pillars + {overlayCount} Context Overlays)
          </h2>
          <p
            className="mt-1 max-w-3xl text-sm"
            style={{ color: "var(--text-muted)" }}
          >
            {coreCount} equal-weight Core Voting pillars (60% Valuation / 20% Macro
            Liquidity / 20% Perp Funding) normalized via causal EWMA empirical
            percentiles, paired with {overlayCount} Non-Voting Context overlays. Every pillar
            discloses its window-matched Unconditional BTC Base Rate, Δ vs Base
            Rate, anchor-locked episode count, and exact failure modes.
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
                { id: "all", label: `All (${metadataList.length})` },
                { id: "core", label: `Core Voting (${coreCount})` },
                { id: "overlay", label: `Context (${overlayCount})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                aria-pressed={filter === tab.id}
                onClick={() => setFilter(tab.id)}
                data-testid={`signal-filter-${tab.id}`}
                className="btc-btn min-h-[40px] rounded-md border-0 px-2.5 py-1 text-xs font-medium sm:min-h-[34px]"
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={toggleAll}
            data-testid="signal-expand-all"
            className="btc-btn min-h-[40px] rounded-lg px-3 py-1.5 text-xs font-medium sm:min-h-[34px]"
          >
            {allExpanded ? "Collapse Math" : "Expand All Math"}
          </button>
        </div>
      </div>

      {/* Honest Breadth & Factor Independence Strip */}
      {indep ? (
        <div
          className="btc-inset grid gap-2.5 rounded-xl p-3 sm:grid-cols-3"
          data-testid="independence-metrics-strip"
        >
          <div className="font-mono-tabular text-xs">
            <div
              className="text-[11px] uppercase tracking-wider"
              style={{ color: "var(--text-muted)" }}
            >
              Factor Weight Allocation
            </div>
            <div
              className="mt-0.5 font-semibold"
              style={{ color: "var(--text-primary)" }}
            >
              {indep.factorWeights.valuationPct}% Valuation ·{" "}
              {indep.factorWeights.macroLiquidityPct}% Macro ·{" "}
              {indep.factorWeights.derivativesFundingPct}% Funding
            </div>
            <div className="text-[11px]" style={{ color: "var(--text-dim)" }}>
              EWMA HL: {(indep.halfLivesDays.valuation / 365.25).toFixed(1)}Y
              Val / {(indep.halfLivesDays.macroLiquidity / 365.25).toFixed(1)}Y
              Macro &amp; Funding
            </div>
          </div>

          <div className="font-mono-tabular text-xs">
            <div
              className="text-[11px] uppercase tracking-wider"
              style={{ color: "var(--text-muted)" }}
            >
              Correlation-Matrix PCA N_eff
            </div>
            <div
              className="mt-0.5 font-semibold"
              style={{ color: "var(--text-primary)" }}
            >
              {indep.pillars5Levels.pcaNeff.toFixed(2)} / 5 levels ·{" "}
              {indep.pillars5Changes30d.pcaNeff.toFixed(2)} / 5 (30d Δ)
            </div>
            <div className="text-[11px]" style={{ color: "var(--text-dim)" }}>
              PC1={indep.pillars5Levels.pc1VariancePct}% levels /{" "}
              {indep.pillars5Changes30d.pc1VariancePct}% 30d Δ (3 valuation
              pillars co-move)
            </div>
          </div>

          <div className="font-mono-tabular text-xs">
            <div
              className="text-[11px] uppercase tracking-wider"
              style={{ color: "var(--text-muted)" }}
            >
              Minimum-Torsion Meucci ENB
            </div>
            <div
              className="mt-0.5 font-semibold"
              style={{ color: "var(--tone-emerald)" }}
            >
              {indep.factorBlocks3Levels.meucciMinTorsionEnb.toFixed(2)} / 3
              factor blocks ({indep.factorBlocks3Changes30d.meucciMinTorsionEnb.toFixed(2)}{" "}
              on 30d Δ)
            </div>
            <div className="text-[11px]" style={{ color: "var(--text-dim)" }}>
              Risk split:{" "}
              {indep.factorBlocks3Levels.factorRiskContributionsPct.valuation ?? 0}
              % Val /{" "}
              {indep.factorBlocks3Levels.factorRiskContributionsPct[
                "macro-liquidity"
              ] ?? 0}
              % Macro /{" "}
              {indep.factorBlocks3Levels.factorRiskContributionsPct[
                "derivatives-funding"
              ] ?? 0}
              % Funding
            </div>
          </div>
        </div>
      ) : null}

      {/* Responsive Model Card Grid */}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {filteredModels.map((meta) => {
          const coreId: SignalId | null =
            meta.category === "core" && isCoreSignalId(meta.id)
              ? meta.id
              : null;
          const isCore = coreId !== null;
          const reading = coreId ? liveSignalMap.get(coreId) : undefined;
          const overlayReading =
            !isCore &&
            (meta.id === "cycle-lows" ||
              meta.id === "log-log-peaks" ||
              meta.id === "btc-gold" ||
              meta.id === "miner-floor")
              ? liveOverlayMap.get(meta.id)
              : undefined;
          const backtest = coreId ? detailedBacktests.get(coreId) : undefined;
          const origin = MODEL_ORIGINS[meta.id];
          const metrics = resolveCardMetrics(
            meta,
            reading,
            overlayReading,
            history,
            models,
            live,
          );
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
                    className="font-mono-tabular inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide"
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
                    className="font-mono-tabular inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold"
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
                      className="font-mono-tabular text-[11px] uppercase tracking-wider"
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
                      className="font-mono-tabular text-[11px] uppercase tracking-wider"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {metrics.gapLabel}
                    </div>
                    <div
                      className="font-mono-tabular mt-0.5 text-sm font-bold"
                      style={{
                        color:
                          metrics.gapColor ??
                          (metrics.gapNumeric === null
                            ? "var(--text-muted)"
                            : metrics.gapNumeric <= 0
                              ? "var(--tone-emerald)"
                              : "var(--tone-rose)"),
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
                        EWMA Percentile Score (0–100)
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
                    {reading.note ? (
                      <div
                        className="font-mono-tabular mt-1.5 rounded-lg border px-2.5 py-1.5 text-[11px]"
                        style={{
                          backgroundColor: "var(--tone-amber-soft)",
                          borderColor: "var(--border-accent)",
                          color: "var(--tone-amber)",
                        }}
                      >
                        {reading.note}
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

                {/* Honest Window-Matched Backtest Strip (Core) or Context Role (Overlay) */}
                {coreId && backtest ? (
                  <BacktestStripTable
                    signalId={coreId}
                    startDate={backtest.startDate}
                    baseRateHorizons={backtest.baseRateHorizons}
                    valueHorizons={backtest.valueHorizons}
                    overheatedHorizons={backtest.overheatedHorizons}
                    valueThreshold={backtest.valueThresholdScore}
                    overheatedThreshold={backtest.overheatedThresholdScore}
                  />
                ) : !isCore ? (
                  <OverlayContextStrip
                    modelId={meta.id as OverlayId}
                    models={models}
                    live={live}
                    overlayReading={overlayReading}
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
                    className="font-mono-tabular text-[11px] font-semibold uppercase tracking-wider"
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
                        className="font-mono-tabular text-[11px] font-semibold uppercase tracking-wider"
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
                        className="font-mono-tabular text-[11px] font-semibold uppercase tracking-wider"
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
                  className="btc-btn min-h-[40px] rounded-lg px-2.5 py-1.5 text-xs font-semibold sm:min-h-[34px]"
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
                  className="btc-btn min-h-[40px] rounded-lg px-2.5 py-1.5 text-xs font-medium sm:min-h-[34px]"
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
