import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { runFullBacktestSuite } from "../shared/backtest.ts";
import {
  MODEL_METADATA,
  buildLiveSignalReadings,
  computeCompositeScore,
} from "../shared/composite.ts";
import { addDays, diffDays, roundTo } from "../shared/math.ts";
import {
  computeBtcGoldSeries,
  type BtcGoldCrossAnchor,
  type BtcGoldPrevClose,
} from "../shared/models/btc-gold.ts";
import { computeCycleLowsSeries } from "../shared/models/cycle-lows.ts";
import {
  COWEN_ROADMAP,
  computeCyclePhaseState,
} from "../shared/models/cycle-phase.ts";
import { computeLogLogPeaksSeries } from "../shared/models/log-log-peaks.ts";
import { computePowerLawSeries } from "../shared/models/power-law.ts";
import { scoreMvrv } from "../shared/models/onchain.ts";
import { computeTechnicalSeries } from "../shared/models/technical.ts";
import {
  LINEAR_CHANNEL_CONFIG,
  SEMI_LOG_CONFIG,
  buildProjections2027To2040,
  buildVolatilityDecaySeries,
  computeRealizedVolatilitySeries,
  evaluateLinearChannel,
} from "../shared/models/volatility.ts";
import {
  type BtcDailySeedRow,
  type GoldDailySeedRow,
  type HistoryDailyRow,
  type HistoryDocument,
  type ISODate,
  type ISOTimestamp,
  type LiveDocument,
  type ModelsDocument,
  type OlsFitStats,
  type SummaryDocument,
} from "../shared/types.ts";
import { loadSeedDataset, type WorkerRunOptions } from "./run.ts";
import {
  fetchCoinMetricsDailySince,
  fetchYahooGoldDailySince,
  formatNyDate,
  readJsonIfExists,
  withLockfile,
  writeAtomicFileWithGzip,
  writeAtomicJson,
  type CoinMetricsDailyBar,
  type VendorDeps,
  type VendorEnvConfig,
} from "./vendors.ts";

export const DAILY_SNAPSHOT_VERSION = 5;

/**
 * Canonical settlement timestamp suffix for daily COMEX GC=F closes.
 * Represents 17:00 EDT / 16:00 EST (21:00 UTC) COMEX daily close convention.
 * Live intraday quotes from GOLD_QUOTE_URL override this with their actual UTC fetch time.
 */
export const COMEX_GOLD_SETTLEMENT_UTC_SUFFIX = "T21:00:00.000Z";

const DAILY_SUSTAINED_FAILURE_THRESHOLD = 2;

export interface DailyHealthState {
  consecutiveFailures: number;
  firstFailureAt: ISOTimestamp | null;
  lastFailureAt: ISOTimestamp | null;
  lastSuccessAt: ISOTimestamp | null;
  lastError: string | null;
}

export interface DailySnapshotState {
  version: number;
  generatedAt: ISOTimestamp;
  asOfDate: ISODate;
  onchainDailyAsOf: ISOTimestamp;
  latestBtc: BtcDailySeedRow;
  latestGold: GoldDailySeedRow;
  prevDayPriceUsd: number;
  powerLawFit: OlsFitStats;
  powerLawSortedResiduals: number[];
  latestPowerLawResidual: number;
  cycleLowsBlockFit: OlsFitStats | null;
  logLogPeakFit: OlsFitStats | null;
  troughMultiplier: number;
  tail200dPrices: number[];
  tail200wPrices: number[];
  sortedMayerHistory: number[];
  sortedSma200wHistory: number[];
  latestMayerMultiple: number | null;
  latestSma200wRatio: number | null;
  btcGoldTailRatios: number[];
  btcGoldLastDownCross: BtcGoldCrossAnchor | null;
  btcGoldPrevClose: BtcGoldPrevClose | null;
  btcGoldPriorLastDownCross: BtcGoldCrossAnchor | null;
  btcGoldPriorPrevClose: BtcGoldPrevClose | null;
  cycleAthDate: ISODate;
  cycleAthPrice: number;
}

export interface PersistedDailyRows {
  btc: BtcDailySeedRow[];
  gold: GoldDailySeedRow[];
}

export interface DailyBuildResult {
  history: HistoryDocument;
  models: ModelsDocument;
  snapshot: DailySnapshotState;
  llmsTxt: string;
  initialLive: LiveDocument;
  initialSummary: SummaryDocument;
}

function roundNullable(value: number | null, decimals: number): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return roundTo(value, decimals);
}

export function formatLlmsTxt(params: {
  asOfDate: ISODate;
  generatedAt: ISOTimestamp;
  live: LiveDocument;
  models: ModelsDocument;
}): string {
  const { asOfDate, generatedAt, live, models } = params;
  const sigLines = live.signals
    .map(
      (s) =>
        `- ${s.name} (${Math.round(s.effectiveWeight * 100)}% eff. weight): ${roundTo(s.score, 1)}/100 [${s.stance}] — ${s.displayReading}${s.goldDriven ? " [GOLD-MOVE GUARD ACTIVE]" : ""}`,
    )
    .join("\n");

  const targetLines = models.logLogPeaks.cycleTargets
    .map(
      (t) =>
        `- Cycle ${t.cycle} (${t.year}): $${Math.round(t.lowEstimate).toLocaleString("en-US")} – $${Math.round(t.highEstimate).toLocaleString("en-US")} (mid $${Math.round(t.midEstimate).toLocaleString("en-US")})`,
    )
    .join("\n");

  const spotFormatted = live.spot.priceUsd.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  const goldFormatted = live.gold.priceUsd.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  const staleFeeds: string[] = [];
  if (live.spot.stale) staleFeeds.push("spot");
  if (live.blockHeight.stale) staleFeeds.push("blockHeight");
  if (live.gold.stale) staleFeeds.push("gold");

  return [
    "# BTC Insights — Bitcoin Market Intelligence & Quantitative Valuation Feeds",
    "",
    `As-of date: ${asOfDate} (generated ${generatedAt})`,
    `Spot reference: $${spotFormatted} | Block height: ${live.blockHeight.height} | Gold: $${goldFormatted}`,
    ...(staleFeeds.length > 0
      ? [`Feed status: STALE (${staleFeeds.join(", ")})`]
      : []),
    `Composite Score: ${roundTo(live.composite.score, 1)}/100 — ${live.composite.zoneLabel}`,
    `New Cash Posture: ${live.composite.newCashPosture}`,
    `Held Coins Posture: ${live.composite.heldCoinsPosture}`,
    `Model Consensus: ${live.composite.consensus.summary}`,
    "",
    "## Core Voting Signals (0 = deep value, 100 = extreme overheating)",
    sigLines,
    "",
    "## Cycle & Structural Benchmarks",
    `- Cycle Phase: Cycle ${live.cyclePhase.currentCycle}, ${live.cyclePhase.daysSinceHalving}d post-halving, ${live.cyclePhase.daysUntilNextHalving}d to next halving`,
    `- ATH Drawdown: ${roundTo(live.cyclePhase.drawdownFromAthPct, 1)}% from $${Math.round(live.cyclePhase.cycleAthPrice).toLocaleString("en-US")} (${live.cyclePhase.cycleAthDate} daily close)`,
    `- Cowen Roadmap Window: ${live.cyclePhase.cowenCurrentPhase}`,
    `- Cycle Lows Block-Height OLS: slope ${roundTo(models.cycleLows.blockHeightOls.slope, 3)}, R² ${roundTo(models.cycleLows.blockHeightOls.rSquared * 100, 3)}%`,
    `- Diminishing-Return Log-Log Slope: ${roundTo(models.logLogPeaks.peakOls.slope, 3)}`,
    targetLines,
    "",
    "## Public JSON Feeds (Zero-Auth, Gzip-Enabled)",
    "- /data/summary.json — Compact live headline score, zone & postures",
    "- /data/live.json — Full live telemetry, per-signal scores & cycle phase",
    "- /data/models.json — Fitted OLS curves, 2027-2040 projections, vol decay & backtests",
    "- /data/history.json — Complete daily 2010-present walk-forward series",
    "- /data/traffic.json — Zero-PII aggregate site & feed traffic analytics",
    "",
    "Disclaimer: Quantitative historical models for educational research only; not financial advice.",
    "",
  ].join("\n");
}

/**
 * Pure deterministic builder taking aligned daily BTC and Gold rows and producing
 * history.json, models.json, daily-snapshot.json, llms.txt, and initial live/summary docs.
 */
export function buildDailyArtifacts(
  btcRows: readonly BtcDailySeedRow[],
  goldRows: readonly GoldDailySeedRow[],
  generatedAt: ISOTimestamp = new Date().toISOString(),
): DailyBuildResult {
  if (btcRows.length === 0 || btcRows.length !== goldRows.length) {
    throw new Error(
      `Invalid daily dataset lengths: btc=${btcRows.length}, gold=${goldRows.length}`,
    );
  }

  const powerLaw = computePowerLawSeries(btcRows);
  const cycleLows = computeCycleLowsSeries(btcRows);
  const logLogPeaks = computeLogLogPeaksSeries(btcRows);
  const technical = computeTechnicalSeries(btcRows);
  const btcGold = computeBtcGoldSeries(btcRows, goldRows);
  const volatility = computeRealizedVolatilitySeries(btcRows);

  const historyRows: HistoryDailyRow[] = [];
  let cycleAthDate = btcRows[0].date;
  let cycleAthPrice = btcRows[0].priceUsd;
  let latestRawSignalScores = {
    "power-law": 50,
    "cycle-lows": null as number | null,
    "log-log-peaks": null as number | null,
    "onchain-mvrv": null as number | null,
    "technical-sma": null as number | null,
    "btc-gold": null as number | null,
  };

  for (let i = 0; i < btcRows.length; i += 1) {
    const btc = btcRows[i];
    const gold = goldRows[i];
    if (btc.priceUsd > cycleAthPrice) {
      cycleAthPrice = btc.priceUsd;
      cycleAthDate = btc.date;
    }

    const pl = powerLaw.points[i];
    const cl = cycleLows.points[i];
    const ll = logLogPeaks.points[i];
    const tech = technical.points[i];
    const bg = btcGold.points[i];
    const lin = evaluateLinearChannel(btc.date);
    const mvrvScore = scoreMvrv(btc.mvrv);

    const rawSignalScores = {
      "power-law": pl.score,
      "cycle-lows": cl.score,
      "log-log-peaks": ll.score,
      "onchain-mvrv": mvrvScore,
      "technical-sma": tech.score,
      "btc-gold": bg.score,
    };
    latestRawSignalScores = rawSignalScores;

    // Store 1-decimal signal and composite scores matching displayed/live precision
    // so historical zone and stance classifications never hit rounding-cliff contradictions.
    const signalScores = {
      "power-law": roundTo(pl.score, 1),
      "cycle-lows": roundNullable(cl.score, 1),
      "log-log-peaks": roundNullable(ll.score, 1),
      "onchain-mvrv": roundNullable(mvrvScore, 1),
      "technical-sma": roundNullable(tech.score, 1),
      "btc-gold": roundNullable(bg.score, 1),
    };

    const composite = computeCompositeScore(rawSignalScores, {
      goldDriven: bg.goldDriven,
    });

    historyRows.push({
      date: btc.date,
      price: roundTo(btc.priceUsd, 4),
      mvrv: roundNullable(btc.mvrv, 4),
      realizedPrice: roundNullable(btc.realizedPrice, 4),
      blockHeight: btc.blockHeight,
      gold: roundTo(gold.closeUsd, 4),
      goldFilled: gold.filled,
      sma200d: roundNullable(tech.sma200d, 2),
      sma200w: roundNullable(tech.sma200w, 2),
      vol90: roundNullable(volatility.vol90[i], 2),
      vol365: roundNullable(volatility.vol365[i], 2),
      compositeScore: roundTo(composite.score, 1),
      models: {
        powerLawFair: roundTo(pl.fairValue, 2),
        cycleLowsFloor: roundNullable(cl.floor, 2),
        logLogPeak: roundNullable(ll.peak, 2),
        logLogTrough: roundNullable(ll.trough, 2),
        linearCeiling: roundNullable(lin.ceiling, 2),
        linearFloor: roundNullable(lin.floor, 2),
      },
      gaps: {
        powerLawPct: roundTo(pl.gapPct, 2),
        cycleLowsPct: roundNullable(cl.gapPct, 2),
        logLogPeaksPct: roundNullable(ll.gapPct, 2),
        sma200wRatio: roundNullable(tech.sma200wRatio, 4),
        mayerMultiple: roundNullable(tech.mayerMultiple, 4),
        btcGoldZ52w: roundNullable(bg.zScore, 3),
      },
      signalScores,
    });
  }

  const latestBtc = btcRows[btcRows.length - 1];
  const latestGold = goldRows[goldRows.length - 1];
  const prevBtc = btcRows[Math.max(0, btcRows.length - 2)];
  const asOfDate = latestBtc.date;

  const history: HistoryDocument = {
    schemaVersion: 2,
    generatedAt,
    startDate: historyRows[0].date,
    endDate: asOfDate,
    rowCount: historyRows.length,
    rows: historyRows,
  };

  const volatilityDecay = buildVolatilityDecaySeries(2026, 2040);
  const projections2027To2040 = buildProjections2027To2040({
    latestDate: asOfDate,
    latestBlockHeight: latestBtc.blockHeight,
    powerLawFit: powerLaw.fullHistoryFit,
    cycleLowsBlockFit: cycleLows.blockHeightOls,
    logLogPeakFit: logLogPeaks.peakOls,
    troughMultiplier: logLogPeaks.troughMultiplier,
  });

  const backtest = runFullBacktestSuite(historyRows);

  const models: ModelsDocument = {
    schemaVersion: 2,
    generatedAt,
    asOfDate,
    metadata: [...MODEL_METADATA],
    powerLaw: {
      fullHistory: powerLaw.fullHistoryFit,
      startYearSensitivity: powerLaw.startYearSensitivity,
    },
    cycleLows: {
      blockHeightOls: cycleLows.blockHeightOls,
      daysSinceGenesisOls: cycleLows.daysSinceGenesisOls,
      anchors: cycleLows.anchors,
    },
    logLogPeaks: {
      exponent: logLogPeaks.peakOls.slope,
      peakOls: logLogPeaks.peakOls,
      troughMultiplier: logLogPeaks.troughMultiplier,
      cycleTargets: logLogPeaks.cycleTargets,
    },
    linearChannel: {
      highOriginYear: LINEAR_CHANNEL_CONFIG.highOriginYear,
      highBaseUsd: LINEAR_CHANNEL_CONFIG.highBaseUsd,
      highSlopePerYear: LINEAR_CHANNEL_CONFIG.highSlopePerYear,
      lowOriginYear: LINEAR_CHANNEL_CONFIG.lowOriginYear,
      lowBaseUsd: LINEAR_CHANNEL_CONFIG.lowBaseUsd,
      lowSlopePerYear: LINEAR_CHANNEL_CONFIG.lowSlopePerYear,
      implied2030sCagrPct: roundTo(LINEAR_CHANNEL_CONFIG.implied2030sCagrPct, 2),
    },
    semiLog: {
      anchorDate: SEMI_LOG_CONFIG.anchorDate,
      anchorPrice: SEMI_LOG_CONFIG.anchorPrice,
      annualRate: SEMI_LOG_CONFIG.annualRate,
      cagrPct: roundTo(SEMI_LOG_CONFIG.cagrPct, 2),
    },
    volatilityDecay,
    projections2027To2040,
    cowenRoadmap: [...COWEN_ROADMAP],
    backtest,
  };

  const latestPlPoint = powerLaw.points[powerLaw.points.length - 1];
  const latestTechPoint = technical.points[technical.points.length - 1];
  const onchainDailyAsOf = `${asOfDate}T23:59:59.000Z`;
  const snapshot: DailySnapshotState = {
    version: DAILY_SNAPSHOT_VERSION,
    generatedAt,
    asOfDate,
    onchainDailyAsOf,
    latestBtc,
    latestGold,
    prevDayPriceUsd: prevBtc.priceUsd,
    powerLawFit: powerLaw.fullHistoryFit,
    powerLawSortedResiduals: powerLaw.sortedResiduals,
    latestPowerLawResidual: latestPlPoint.logResidual,
    cycleLowsBlockFit: cycleLows.activeBlockHeightOls,
    logLogPeakFit: logLogPeaks.activePeakOls,
    troughMultiplier: logLogPeaks.activeTroughMultiplier,
    tail200dPrices: btcRows.slice(-200).map((r) => r.priceUsd),
    tail200wPrices: btcRows.slice(-1400).map((r) => r.priceUsd),
    sortedMayerHistory: technical.sortedMayerHistory,
    sortedSma200wHistory: technical.sortedSma200wHistory,
    latestMayerMultiple: latestTechPoint.mayerMultiple,
    latestSma200wRatio: latestTechPoint.sma200wRatio,
    btcGoldTailRatios: btcGold.tailRatios,
    btcGoldLastDownCross: btcGold.lastDownCrossAnchor,
    btcGoldPrevClose: btcGold.prevDayClose,
    btcGoldPriorLastDownCross: btcGold.priorDayLastDownCrossAnchor,
    btcGoldPriorPrevClose: btcGold.priorDayClose,
    cycleAthDate,
    cycleAthPrice,
  };

  // Build seed-anchored initial live + summary so `--seed-only` initializes all feeds cleanly.
  const latestRow = historyRows[historyRows.length - 1];
  const latestBg = btcGold.points[btcGold.points.length - 1];
  const latestComp = computeCompositeScore(latestRawSignalScores, {
    goldDriven: latestBg.goldDriven,
  });

  const liveSignals = buildLiveSignalReadings({
    scores: latestRawSignalScores,
    effectiveWeights: latestComp.effectiveWeights,
    powerLaw: {
      fairValue: latestRow.models.powerLawFair,
      gapPct: latestRow.gaps.powerLawPct,
    },
    cycleLows: {
      floor: latestRow.models.cycleLowsFloor,
      gapPct: latestRow.gaps.cycleLowsPct,
    },
    logLogPeaks: {
      peak: latestRow.models.logLogPeak,
      gapPct: latestRow.gaps.logLogPeaksPct,
    },
    mvrv: {
      mvrv: latestRow.mvrv,
      realizedPrice: latestRow.realizedPrice,
    },
    technical: {
      sma200w: latestRow.sma200w,
      sma200wRatio: latestRow.gaps.sma200wRatio,
      mayerMultiple: latestRow.gaps.mayerMultiple,
    },
    btcGold: {
      goldPriceUsd: latestGold.closeUsd,
      zScore: latestRow.gaps.btcGoldZ52w,
      ratio: latestBg.ratio,
      goldDriven: latestBg.goldDriven,
      goldShare: latestBg.goldShare,
      btcLegPct: latestBg.btcLegPct,
      goldLegPct: latestBg.goldLegPct,
    },
  });

  const cyclePhase = computeCyclePhaseState(
    btcRows,
    asOfDate,
    latestBtc.priceUsd,
    latestBtc.blockHeight,
  );
  const change24hPct =
    prevBtc.priceUsd > 0
      ? roundTo(((latestBtc.priceUsd / prevBtc.priceUsd) - 1) * 100, 2)
      : null;

  const asOf = {
    btcSpot: onchainDailyAsOf,
    blockHeight: onchainDailyAsOf,
    gold: `${latestGold.sourceDate}${COMEX_GOLD_SETTLEMENT_UTC_SUFFIX}`,
    onchainDaily: onchainDailyAsOf,
  };

  const initialLive: LiveDocument = {
    schemaVersion: 2,
    generatedAt,
    asOf,
    spot: {
      priceUsd: roundTo(latestBtc.priceUsd, 2),
      change24hPct,
      source: "coinmetrics-daily",
      stale: false,
    },
    blockHeight: {
      height: latestBtc.blockHeight,
      source: "coinmetrics-daily",
      stale: false,
    },
    gold: {
      priceUsd: roundTo(latestGold.closeUsd, 2),
      filled: latestGold.filled,
      sourceDate: latestGold.sourceDate,
      source: "comex-gc-f",
      stale: false,
    },
    composite: {
      score: roundTo(latestComp.score, 1),
      zoneId: latestComp.zone.id,
      zoneLabel: latestComp.zone.label,
      newCashPosture: latestComp.zone.newCashPosture,
      heldCoinsPosture: latestComp.zone.heldCoinsPosture,
      consensus: latestComp.consensus,
    },
    signals: liveSignals,
    cyclePhase,
  };

  const initialSummary: SummaryDocument = {
    schemaVersion: 2,
    generatedAt,
    btcSpotUsd: initialLive.spot.priceUsd,
    change24hPct: initialLive.spot.change24hPct,
    athDrawdownPct: roundTo(cyclePhase.drawdownFromAthPct, 2),
    blockHeight: initialLive.blockHeight.height,
    goldUsd: initialLive.gold.priceUsd,
    compositeScore: initialLive.composite.score,
    zoneId: initialLive.composite.zoneId,
    zoneLabel: initialLive.composite.zoneLabel,
    newCashPosture: initialLive.composite.newCashPosture,
    heldCoinsPosture: initialLive.composite.heldCoinsPosture,
    consensusSummary: initialLive.composite.consensus.summary,
    signals: liveSignals.map((s) => ({
      id: s.id,
      score: s.score,
      stance: s.stance,
      gapPct: s.gapPct,
      ...(s.goldDriven ? { goldDriven: true } : {}),
    })),
    asOf,
  };

  const llmsTxt = formatLlmsTxt({
    asOfDate,
    generatedAt,
    live: initialLive,
    models,
  });

  return {
    history,
    models,
    snapshot,
    llmsTxt,
    initialLive,
    initialSummary,
  };
}

function isIsoDate(value: unknown): value is ISODate {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function isUtcWeekday(isoDate: ISODate): boolean {
  const day = new Date(`${isoDate}T12:00:00Z`).getUTCDay();
  return day >= 1 && day <= 5;
}

export function isUsableLiveDocument(value: unknown): value is LiveDocument {
  if (!value || typeof value !== "object") return false;
  const d = value as Record<string, unknown>;
  const spot = d.spot as Record<string, unknown> | undefined;
  const blockHeight = d.blockHeight as Record<string, unknown> | undefined;
  const gold = d.gold as Record<string, unknown> | undefined;
  const asOf = d.asOf as Record<string, unknown> | undefined;
  const composite = d.composite as Record<string, unknown> | undefined;
  const cyclePhase = d.cyclePhase as Record<string, unknown> | undefined;
  return (
    d.schemaVersion === 2 &&
    typeof d.generatedAt === "string" &&
    Boolean(spot && typeof spot.priceUsd === "number" && Number.isFinite(spot.priceUsd) && spot.priceUsd > 0) &&
    Boolean(blockHeight && typeof blockHeight.height === "number" && Number.isFinite(blockHeight.height) && blockHeight.height > 0) &&
    Boolean(gold && typeof gold.priceUsd === "number" && Number.isFinite(gold.priceUsd) && gold.priceUsd > 0 && typeof gold.sourceDate === "string") &&
    Boolean(asOf && typeof asOf.btcSpot === "string" && typeof asOf.blockHeight === "string" && typeof asOf.gold === "string") &&
    Boolean(composite && typeof composite.score === "number" && Number.isFinite(composite.score)) &&
    Boolean(cyclePhase && typeof cyclePhase.currentCycle === "number") &&
    Array.isArray(d.signals)
  );
}

export function isUsableModelsDocument(value: unknown): value is ModelsDocument {
  if (!value || typeof value !== "object") return false;
  const m = value as Record<string, unknown>;
  if (m.schemaVersion !== 2) return false;
  const cycleLows = m.cycleLows as Record<string, unknown> | undefined;
  const clOls = cycleLows?.blockHeightOls as Record<string, unknown> | undefined;
  const logLogPeaks = m.logLogPeaks as Record<string, unknown> | undefined;
  const llOls = logLogPeaks?.peakOls as Record<string, unknown> | undefined;
  return Boolean(
    clOls &&
      typeof clOls.slope === "number" &&
      Number.isFinite(clOls.slope) &&
      typeof clOls.rSquared === "number" &&
      Number.isFinite(clOls.rSquared) &&
      llOls &&
      typeof llOls.slope === "number" &&
      Number.isFinite(llOls.slope) &&
      Array.isArray(logLogPeaks?.cycleTargets),
  );
}

export function isValidPersistedDailyRows(
  value: unknown,
  seed: {
    btc: readonly BtcDailySeedRow[];
    gold: readonly GoldDailySeedRow[];
  },
): value is PersistedDailyRows {
  if (!value || typeof value !== "object") return false;
  const rows = value as Partial<PersistedDailyRows>;
  if (!Array.isArray(rows.btc) || !Array.isArray(rows.gold)) return false;
  if (
    rows.btc.length < seed.btc.length ||
    rows.btc.length !== rows.gold.length ||
    rows.btc.length === 0
  ) {
    return false;
  }
  const firstBtc = rows.btc[0];
  const seedFirst = seed.btc[0];
  if (
    !firstBtc ||
    !seedFirst ||
    firstBtc.date !== seedFirst.date ||
    firstBtc.blockHeight !== seedFirst.blockHeight
  ) {
    return false;
  }

  for (let i = 0; i < rows.btc.length; i += 1) {
    const b = rows.btc[i];
    const g = rows.gold[i];
    if (
      !b ||
      !g ||
      !isIsoDate(b.date) ||
      b.date !== g.date ||
      typeof b.priceUsd !== "number" ||
      !Number.isFinite(b.priceUsd) ||
      b.priceUsd <= 0 ||
      typeof b.blockHeight !== "number" ||
      !Number.isInteger(b.blockHeight) ||
      b.blockHeight <= 0 ||
      typeof b.blkCnt !== "number" ||
      !Number.isInteger(b.blkCnt) ||
      b.blkCnt < 0 ||
      (b.mvrv !== null &&
        (typeof b.mvrv !== "number" || !Number.isFinite(b.mvrv) || b.mvrv <= 0)) ||
      (b.realizedPrice !== null &&
        (typeof b.realizedPrice !== "number" ||
          !Number.isFinite(b.realizedPrice) ||
          b.realizedPrice <= 0)) ||
      typeof g.closeUsd !== "number" ||
      !Number.isFinite(g.closeUsd) ||
      g.closeUsd <= 0 ||
      typeof g.filled !== "boolean" ||
      !isIsoDate(g.sourceDate)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Backfills recent forward-filled gold rows once finalized COMEX daily closes
 * appear (e.g. when a 03:30 UTC run happened before NY midnight and 06:30 UTC
 * catches the finalized bar, or after a transient Yahoo GC=F outage).
 */
export function backfillFilledGoldRows(
  goldRows: readonly GoldDailySeedRow[],
  newGoldMap: ReadonlyMap<ISODate, number>,
  lookbackDays = 14,
): { gold: GoldDailySeedRow[]; backfilledCount: number } {
  if (goldRows.length === 0 || newGoldMap.size === 0) {
    return { gold: [...goldRows], backfilledCount: 0 };
  }
  const startIdx = Math.max(0, goldRows.length - lookbackDays);
  const gold = goldRows.map((row) => ({ ...row }));
  let backfilledCount = 0;
  let earliestChangedIdx = -1;

  for (let i = startIdx; i < gold.length; i += 1) {
    const row = gold[i];
    if (!row.filled) continue;
    const direct = newGoldMap.get(row.date);
    if (direct !== undefined && Number.isFinite(direct) && direct > 0) {
      gold[i] = {
        date: row.date,
        closeUsd: direct,
        filled: false,
        sourceDate: row.date,
      };
      backfilledCount += 1;
      if (earliestChangedIdx === -1) earliestChangedIdx = i;
    }
  }

  if (earliestChangedIdx !== -1) {
    let lastDirect = gold[earliestChangedIdx];
    for (let i = earliestChangedIdx + 1; i < gold.length; i += 1) {
      if (!gold[i].filled) {
        lastDirect = gold[i];
      } else {
        gold[i] = {
          date: gold[i].date,
          closeUsd: lastDirect.closeUsd,
          filled: true,
          sourceDate: lastDirect.sourceDate,
        };
      }
    }
  }

  return { gold, backfilledCount };
}

export function mergeDailyRows(
  base: PersistedDailyRows,
  newBtcBars: readonly CoinMetricsDailyBar[],
  newGoldMap: ReadonlyMap<ISODate, number>,
  todayUtc?: ISODate,
): {
  merged: PersistedDailyRows;
  appendedCount: number;
  haltReason?: "coinmetrics-gap" | "gold-fill-cap-exceeded";
} {
  if (base.btc.length === 0 || base.btc.length !== base.gold.length) {
    throw new Error(
      `Invalid base daily rows: btc=${base.btc.length}, gold=${base.gold.length}`,
    );
  }
  const btc = [...base.btc];
  const gold = [...base.gold];

  let lastBtc = btc[btc.length - 1];
  let lastGold = gold[gold.length - 1];
  let appendedCount = 0;
  let haltReason: "coinmetrics-gap" | "gold-fill-cap-exceeded" | undefined;

  const eligibleBars = newBtcBars.filter(
    (b) =>
      (!todayUtc || b.date < todayUtc) &&
      Number.isFinite(b.priceUsd) &&
      b.priceUsd > 0 &&
      Number.isFinite(b.blkCnt) &&
      b.blkCnt >= 0,
  );
  const barMap = new Map(eligibleBars.map((b) => [b.date, b]));
  const maxDate = eligibleBars.reduce(
    (max, b) => (b.date > max ? b.date : max),
    lastBtc.date,
  );

  let cursorDate = addDays(lastBtc.date, 1);
  while (cursorDate <= maxDate) {
    const bar = barMap.get(cursorDate);
    if (!bar) {
      // Only append strictly consecutive daily Coin Metrics bars to preserve alignment.
      haltReason = "coinmetrics-gap";
      break;
    }

    const blockHeight = lastBtc.blockHeight + bar.blkCnt;
    const nextBtc: BtcDailySeedRow = {
      date: cursorDate,
      priceUsd: bar.priceUsd,
      mvrv: bar.mvrv,
      realizedPrice: bar.realizedPrice,
      blkCnt: bar.blkCnt,
      blockHeight,
    };

    const directGold = newGoldMap.get(cursorDate);
    let nextGold: GoldDailySeedRow;
    if (directGold !== undefined && Number.isFinite(directGold) && directGold > 0) {
      nextGold = {
        date: cursorDate,
        closeUsd: directGold,
        filled: false,
        sourceDate: cursorDate,
      };
    } else {
      const lag = diffDays(cursorDate, lastGold.sourceDate);
      if (lag > 10) {
        // Carry forward with honest cap or stop appending if gold feed is broken >10 days.
        haltReason = "gold-fill-cap-exceeded";
        break;
      }
      nextGold = {
        date: cursorDate,
        closeUsd: lastGold.closeUsd,
        filled: true,
        sourceDate: lastGold.sourceDate,
      };
    }

    btc.push(nextBtc);
    gold.push(nextGold);
    lastBtc = nextBtc;
    lastGold = nextGold;
    appendedCount += 1;
    cursorDate = addDays(cursorDate, 1);
  }

  return {
    merged: { btc, gold },
    appendedCount,
    ...(haltReason ? { haltReason } : {}),
  };
}

export async function runDailyWorker(
  options: WorkerRunOptions,
  deps: {
    vendorDeps?: VendorDeps;
    env?: VendorEnvConfig;
    seedDir?: string;
    siteDir?: string;
    nowIso?: string;
  } = {},
): Promise<{
  asOfDate: ISODate;
  rowCount: number;
  appendedCount: number;
  backfilledGoldCount: number;
  compositeScore: number;
  zoneLabel: string;
  degraded: boolean;
  degradedReason?: string;
}> {
  return withLockfile(options.stateDir, "daily", async () => {
    const seed = loadSeedDataset(deps.seedDir);
    const rowsCachePath = resolve(options.stateDir, "daily-rows.json");
    const healthPath = resolve(options.stateDir, "daily-health.json");
    const cachedRows = options.seedOnly
      ? null
      : readJsonIfExists<unknown>(rowsCachePath);

    let currentRows: PersistedDailyRows = isValidPersistedDailyRows(
      cachedRows,
      seed,
    )
      ? cachedRows
      : { btc: seed.btc, gold: seed.gold };

    const generatedAt = deps.nowIso ?? new Date().toISOString();
    const parsedNowMs = Date.parse(generatedAt);
    const nowMs = Number.isFinite(parsedNowMs) ? parsedNowMs : Date.now();
    const todayUtc = generatedAt.slice(0, 10);
    const currentNyDate = formatNyDate(nowMs);

    let appendedCount = 0;
    let backfilledGoldCount = 0;
    let coinMetricsFailed = false;
    let vendorErrorMessage: string | null = null;
    let haltReason: "coinmetrics-gap" | "gold-fill-cap-exceeded" | undefined;

    if (!options.seedOnly) {
      const env: VendorEnvConfig = deps.env ?? {
        coinGeckoApiKey: process.env.COINGECKO_API_KEY,
        coinMetricsBaseUrl: process.env.COINMETRICS_BASE_URL,
        goldQuoteUrl: process.env.GOLD_QUOTE_URL,
        goldQuoteApiKey: process.env.GOLD_QUOTE_API_KEY,
      };
      const vendorDeps: VendorDeps = {
        ...deps.vendorDeps,
        ...(deps.nowIso && !deps.vendorDeps?.nowIso
          ? { nowIso: deps.nowIso }
          : {}),
      };
      const lastDate = currentRows.btc[currentRows.btc.length - 1].date;
      const fetchStart = addDays(lastDate, 1);

      const recentFilledWeekdays = currentRows.gold
        .slice(-14)
        .filter((g) => g.filled && g.date < currentNyDate && isUtcWeekday(g.date));
      const needsBtcUpdate = fetchStart < todayUtc;
      const needsGoldBackfill = recentFilledWeekdays.length > 0;
      const goldFetchStart = needsGoldBackfill
        ? recentFilledWeekdays[0].date < lastDate
          ? recentFilledWeekdays[0].date
          : lastDate
        : lastDate;

      if (needsBtcUpdate || needsGoldBackfill) {
        const goldPromise = fetchYahooGoldDailySince(
          goldFetchStart,
          vendorDeps,
        ).catch((err) => {
          console.warn(
            `[daily] Yahoo GC=F update failed (${err instanceof Error ? err.message : String(err)}); using forward-fill <= 10d`,
          );
          return new Map<ISODate, number>();
        });

        let newBars: CoinMetricsDailyBar[] = [];
        if (needsBtcUpdate) {
          try {
            newBars = await fetchCoinMetricsDailySince(
              fetchStart,
              env,
              vendorDeps,
            );
          } catch (err) {
            coinMetricsFailed = true;
            vendorErrorMessage =
              err instanceof Error ? err.message : String(err);
            console.error(
              JSON.stringify({
                level: "error",
                worker: "daily",
                event: "coinmetrics-fetch-failed",
                asOfDate: lastDate,
                todayUtc,
                error: vendorErrorMessage,
              }),
            );
          }
        }

        const newGoldMap = await goldPromise;

        if (needsGoldBackfill && newGoldMap.size > 0) {
          const bf = backfillFilledGoldRows(currentRows.gold, newGoldMap);
          if (bf.backfilledCount > 0) {
            currentRows = { btc: currentRows.btc, gold: bf.gold };
            backfilledGoldCount = bf.backfilledCount;
          }
        }

        if (needsBtcUpdate && !coinMetricsFailed) {
          const merged = mergeDailyRows(
            currentRows,
            newBars,
            newGoldMap,
            todayUtc,
          );
          currentRows = merged.merged;
          appendedCount = merged.appendedCount;
          haltReason = merged.haltReason;
          if (haltReason) {
            vendorErrorMessage = `Daily merge halted (${haltReason}) at ${currentRows.btc[currentRows.btc.length - 1].date}`;
            console.error(
              JSON.stringify({
                level: "error",
                worker: "daily",
                event: "daily-merge-halted",
                reason: haltReason,
                asOfDate: currentRows.btc[currentRows.btc.length - 1].date,
                todayUtc,
              }),
            );
          }
        }
      }
    }

    const built = buildDailyArtifacts(
      currentRows.btc,
      currentRows.gold,
      generatedAt,
    );

    const historyPath = resolve(options.dataDir, "history.json");
    const modelsPath = resolve(options.dataDir, "models.json");
    const siteDir =
      deps.siteDir ?? process.env.SITE_DIR ?? resolve(options.dataDir, "..");
    const llmsPath = resolve(siteDir, "llms.txt");

    writeAtomicFileWithGzip(historyPath, JSON.stringify(built.history));
    writeAtomicFileWithGzip(modelsPath, JSON.stringify(built.models));

    // Initialize live.json & summary.json if not yet present (or in --seed-only mode).
    const livePath = resolve(options.dataDir, "live.json");
    const summaryPath = resolve(options.dataDir, "summary.json");
    const rawExistingLive = options.seedOnly
      ? null
      : readJsonIfExists<unknown>(livePath);
    const existingLive = isUsableLiveDocument(rawExistingLive)
      ? rawExistingLive
      : null;

    if (options.seedOnly || !existingLive || !existsSync(summaryPath)) {
      writeAtomicFileWithGzip(livePath, JSON.stringify(built.initialLive));
      writeAtomicFileWithGzip(summaryPath, JSON.stringify(built.initialSummary));
      writeAtomicFileWithGzip(llmsPath, built.llmsTxt);
    } else {
      // Preserve strict /llms.txt parity with the active live.json on disk while
      // picking up refreshed models.json structural benchmarks.
      const llmsTxt = formatLlmsTxt({
        asOfDate: existingLive.asOf.btcSpot.slice(0, 10),
        generatedAt: existingLive.generatedAt,
        live: existingLive,
        models: built.models,
      });
      writeAtomicFileWithGzip(llmsPath, llmsTxt);
    }

    let degraded = false;
    let degradedReason: string | undefined;

    if (!options.seedOnly) {
      writeAtomicJson(rowsCachePath, currentRows);

      const priorHealth = readJsonIfExists<DailyHealthState>(healthPath);
      const lagDays = diffDays(todayUtc, built.history.endDate);
      const runFailed =
        coinMetricsFailed ||
        haltReason === "gold-fill-cap-exceeded" ||
        haltReason === "coinmetrics-gap";

      if (runFailed) {
        const consecutiveFailures = (priorHealth?.consecutiveFailures ?? 0) + 1;
        const nextHealth: DailyHealthState = {
          consecutiveFailures,
          firstFailureAt: priorHealth?.firstFailureAt ?? generatedAt,
          lastFailureAt: generatedAt,
          lastSuccessAt: priorHealth?.lastSuccessAt ?? null,
          lastError: vendorErrorMessage,
        };
        writeAtomicJson(healthPath, nextHealth);

        if (
          haltReason === "gold-fill-cap-exceeded" ||
          consecutiveFailures >= DAILY_SUSTAINED_FAILURE_THRESHOLD ||
          lagDays > 2
        ) {
          degraded = true;
          degradedReason =
            vendorErrorMessage ??
            `Daily pipeline degraded (${consecutiveFailures} consecutive failures, lag=${lagDays}d)`;
        }
      } else if (lagDays > 2) {
        const consecutiveFailures = (priorHealth?.consecutiveFailures ?? 0) + 1;
        const staleReason = `Daily onchain feed stale by ${lagDays} days (endDate=${built.history.endDate}, todayUtc=${todayUtc})`;
        writeAtomicJson(healthPath, {
          consecutiveFailures,
          firstFailureAt: priorHealth?.firstFailureAt ?? generatedAt,
          lastFailureAt: generatedAt,
          lastSuccessAt: priorHealth?.lastSuccessAt ?? null,
          lastError: staleReason,
        } satisfies DailyHealthState);
        console.error(
          JSON.stringify({
            level: "error",
            worker: "daily",
            event: "daily-feed-stale",
            endDate: built.history.endDate,
            todayUtc,
            lagDays,
            consecutiveFailures,
          }),
        );
        degraded = true;
        degradedReason = staleReason;
      } else {
        writeAtomicJson(healthPath, {
          consecutiveFailures: 0,
          firstFailureAt: null,
          lastFailureAt: priorHealth?.lastFailureAt ?? null,
          lastSuccessAt: generatedAt,
          lastError: null,
        } satisfies DailyHealthState);
      }
    }

    writeAtomicJson(
      resolve(options.stateDir, "daily-snapshot.json"),
      built.snapshot,
    );

    return {
      asOfDate: built.history.endDate,
      rowCount: built.history.rowCount,
      appendedCount,
      backfilledGoldCount,
      compositeScore: built.initialLive.composite.score,
      zoneLabel: built.initialLive.composite.zoneLabel,
      degraded,
      ...(degradedReason ? { degradedReason } : {}),
    };
  });
}
