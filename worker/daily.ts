import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  computeMinerFloorSummary,
  runFullBacktestSuite,
} from "../shared/backtest.ts";
import {
  MODEL_METADATA,
  applyRegimeBreakToPostures,
  buildLiveOverlayReadings,
  buildLiveSignalReadings,
  computeArchitectureIndependence,
  computeCompositeScore,
  evaluateRegimeBreak,
} from "../shared/composite.ts";
import { encodeHistoryDocument } from "../shared/history.ts";
import {
  addDays,
  diffDays,
  roundTo,
  type EwmaPercentileHistory,
} from "../shared/math.ts";
import {
  computeBtcGoldSeries,
  type BtcGoldCrossAnchor,
  type BtcGoldPrevClose,
} from "../shared/models/btc-gold.ts";
import { computeCycleLowsSeries } from "../shared/models/cycle-lows.ts";
import {
  COWEN_ROADMAP,
  COWEN_ROADMAP_TITLE,
  computeCyclePhaseState,
} from "../shared/models/cycle-phase.ts";
import { computeFundingSeries } from "../shared/models/funding.ts";
import { computeLogLogPeaksSeries } from "../shared/models/log-log-peaks.ts";
import {
  buildNextMacroDailyRow,
  computeMacroLiquiditySeries,
} from "../shared/models/macro-liquidity.ts";
import { computeMvrvSeries } from "../shared/models/onchain.ts";
import {
  computeMinerCostSeries,
  computePuellMultipleSeries,
} from "../shared/models/miner-cost.ts";
import { computePowerLawSeries } from "../shared/models/power-law.ts";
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
  type FundingDailySeedRow,
  type GoldDailySeedRow,
  type HistoryDailyRow,
  type HistoryDocument,
  type ISODate,
  type ISOTimestamp,
  type LiveDocument,
  type MacroDailySeedRow,
  type ModelsDocument,
  type OlsFitStats,
  type SummaryDocument,
} from "../shared/types.ts";
import { loadSeedDataset, type WorkerRunOptions } from "./run.ts";
import {
  fetchCoinMetricsDailySince,
  fetchDailyFundingSince,
  fetchFredMacroMaps,
  fetchYahooGoldDailySince,
  formatNyDate,
  readJsonIfExists,
  withLockfile,
  writeAtomicFileWithGzip,
  writeAtomicJson,
  type CoinMetricsDailyBar,
  type DailyFundingBar,
  type FredMacroMaps,
  type VendorDeps,
  type VendorEnvConfig,
} from "./vendors.ts";

export const DAILY_SNAPSHOT_VERSION = 8;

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
  macroLiquidityAsOf: ISOTimestamp;
  derivativesFundingAsOf: ISOTimestamp;
  latestBtc: BtcDailySeedRow;
  lastKnownRealizedPrice?: number | null;
  latestGold: GoldDailySeedRow;
  latestMacro: MacroDailySeedRow;
  latestFunding: FundingDailySeedRow;
  prevDayPriceUsd: number;
  powerLawFit: OlsFitStats;
  powerLawPost2013Fit: OlsFitStats | null;
  powerLawResidualHistory: EwmaPercentileHistory;
  mvrvHistory: EwmaPercentileHistory;
  tail200dPrices: number[];
  tail200wPrices: number[];
  sma200wHistory: EwmaPercentileHistory;
  macroYoyHistory: EwmaPercentileHistory;
  macroNegNfciHistory: EwmaPercentileHistory;
  fundingHistory: EwmaPercentileHistory;
  fundingTailDailyRates: Array<number | null>;
  cycleLowsBlockFit: OlsFitStats | null;
  logLogPeakFit: OlsFitStats | null;
  troughMultiplier: number;
  btcGoldTailLogRatios: number[];
  btcGoldZScoreHistory: EwmaPercentileHistory;
  btcGoldLastCross: BtcGoldCrossAnchor | null;
  btcGoldPrevClose: BtcGoldPrevClose | null;
  btcGoldPriorLastCross: BtcGoldCrossAnchor | null;
  btcGoldPriorPrevClose: BtcGoldPrevClose | null;
  latestMinerFloor: {
    asOfDate: ISODate;
    elecFloor: number | null;
    prodCost: number | null;
    hashRateEh: number | null;
    fleetEfficiencyJPerTh: number | null;
  };
  puellTail365IssuanceUsd: (number | null)[];
  cycleAthDate: ISODate;
  cycleAthPrice: number;
}

export interface PersistedDailyRows {
  btc: BtcDailySeedRow[];
  gold: GoldDailySeedRow[];
  macro: MacroDailySeedRow[];
  funding: FundingDailySeedRow[];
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
        `- ${s.name} (${Math.round(s.effectiveWeight * 100)}% eff. weight): ${roundTo(s.score, 1)}/100 [${s.stance}] — ${s.displayReading}`,
    )
    .join("\n");

  const overlayLines = (live.overlays ?? [])
    .map(
      (o) =>
        `- ${o.name} (0% non-voting): ${o.displayReading}${o.goldDriven ? " [SYMMETRIC GOLD-MOVE GUARD ACTIVE]" : ""}`,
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

  const indep = models.independence;

  return [
    "# BTC Insights — Bitcoin Market Intelligence & Quantitative Valuation Feeds (Schema v3)",
    "",
    `Schema Version: 3 | As-of date: ${asOfDate} (generated ${generatedAt})`,
    `Spot reference: $${spotFormatted} | Block height: ${live.blockHeight.height} | Gold: $${goldFormatted}`,
    ...(staleFeeds.length > 0
      ? [`Feed status: STALE (${staleFeeds.join(", ")})`]
      : []),
    `Composite Score: ${roundTo(live.composite.score, 1)}/100 — ${live.composite.zoneLabel} (5-quintile taxonomy)`,
    ...(live.composite.regimeBreak.active
      ? [`REGIME-BREAK GUARD ACTIVE: ${live.composite.regimeBreak.caveat}`]
      : []),
    `New Cash Posture: ${live.composite.newCashPosture}`,
    `Held Coins Posture: ${live.composite.heldCoinsPosture}`,
    `Model Consensus: ${live.composite.consensus.summary}`,
    `Factor Architecture: 5 Core Voting Pillars (60% Valuation / 20% Macro Liquidity / 20% Perp Funding) + 7 Non-Voting Context Overlays`,
    `Empirical Breadth: 5-pillar PCA N_eff=${indep.pillars5Levels.pcaNeff}/5 (30d changes ${indep.pillars5Changes30d.pcaNeff}/5); 3-factor-block Minimum-Torsion Meucci ENB=${indep.factorBlocks3Levels.meucciMinTorsionEnb}/3`,
    "",
    "## 5 Core Voting Pillars (20% Equal Base Weight; 0 = deep value, 100 = overheated)",
    sigLines,
    "",
    "## Non-Voting Context Overlays (0% Composite Weight)",
    overlayLines,
    "",
    "## Cycle & Structural Benchmarks",
    `- Cycle Phase: Cycle ${live.cyclePhase.currentCycle}, ${live.cyclePhase.daysSinceHalving}d post-halving, ${live.cyclePhase.daysUntilNextHalving}d to next halving`,
    `- ATH Drawdown: ${roundTo(
      live.cyclePhase.cycleAthPrice > 0
        ? Math.min(0, ((live.spot.priceUsd / live.cyclePhase.cycleAthPrice) - 1) * 100)
        : live.cyclePhase.drawdownFromAthPct,
      1,
    )}% from $${Math.round(live.cyclePhase.cycleAthPrice).toLocaleString("en-US")} (${live.cyclePhase.cycleAthDate} ${
      live.cyclePhase.daysSinceAth === 0 &&
      live.spot.priceUsd >= live.cyclePhase.cycleAthPrice
        ? "ATH"
        : "daily close"
    })`,
    `- Cowen Roadmap (${COWEN_ROADMAP_TITLE}): ${live.cyclePhase.cowenCurrentPhase}`,
    `- Cycle Lows Block-Height OLS: slope ${roundTo(models.cycleLows.blockHeightOls.slope, 3)}, R² ${roundTo(models.cycleLows.blockHeightOls.rSquared * 100, 3)}%`,
    `- Diminishing-Return Log-Log Slope: ${roundTo(models.logLogPeaks.peakOls.slope, 3)}`,
    targetLines,
    "",
    "## Public JSON Feeds (Schema v3, Zero-Auth, Gzip-Enabled)",
    "- /data/summary.json — Compact live headline score, quintile zone, regime-break status & postures",
    "- /data/live.json — Full live telemetry, 5 core voting pillars, non-voting overlays & cycle phase",
    "- /data/models.json — Fitted curves, independence metrics, 2027-2040 projections, vol decay & window-matched backtests",
    "- /data/history.json — Complete daily 2010-present causal walk-forward series",
    "- /data/traffic.json — Zero-PII aggregate site & feed traffic analytics (schemaVersion: 2)",
    "",
    "Disclaimer: Quantitative historical models for educational research only; not financial advice.",
    "",
  ].join("\n");
}

/**
 * Pure deterministic builder taking aligned daily BTC, Gold, FRED Macro, and Funding rows
 * and producing schemaVersion 3 history.json, models.json, daily-snapshot.json, llms.txt,
 * and initial live/summary docs.
 */
export function buildDailyArtifacts(
  btcRows: readonly BtcDailySeedRow[],
  goldRows: readonly GoldDailySeedRow[],
  macroRows: readonly MacroDailySeedRow[],
  fundingRows: readonly FundingDailySeedRow[],
  generatedAt: ISOTimestamp = new Date().toISOString(),
): DailyBuildResult {
  if (
    btcRows.length === 0 ||
    btcRows.length !== goldRows.length ||
    btcRows.length !== macroRows.length ||
    btcRows.length !== fundingRows.length
  ) {
    throw new Error(
      `Invalid daily dataset lengths: btc=${btcRows.length}, gold=${goldRows.length}, macro=${macroRows.length}, funding=${fundingRows.length}`,
    );
  }

  // 5 Core Voting Pillars (causal EWMA empirical percentiles)
  const powerLaw = computePowerLawSeries(btcRows);
  const mvrvSeries = computeMvrvSeries(btcRows);
  const technical = computeTechnicalSeries(btcRows);
  const macroLiquidity = computeMacroLiquiditySeries(macroRows);
  const fundingSeries = computeFundingSeries(fundingRows);

  // Non-Voting Quantitative Context Overlays (preserved on chart & SignalGrid)
  const cycleLows = computeCycleLowsSeries(btcRows);
  const logLogPeaks = computeLogLogPeaksSeries(btcRows);
  const btcGold = computeBtcGoldSeries(btcRows, goldRows);
  const minerCost = computeMinerCostSeries(btcRows);
  const puellSeries = computePuellMultipleSeries(btcRows);
  const volatility = computeRealizedVolatilitySeries(btcRows);

  const historyRows: HistoryDailyRow[] = [];
  let cycleAthDate = btcRows[0].date;
  let cycleAthPrice = btcRows[0].priceUsd;
  let latestRawSignalScores = {
    "power-law": 50,
    "onchain-mvrv": null as number | null,
    "technical-sma": null as number | null,
    "macro-liquidity": null as number | null,
    "derivatives-funding": null as number | null,
  };

  for (let i = 0; i < btcRows.length; i += 1) {
    const btc = btcRows[i];
    const gold = goldRows[i];
    if (btc.priceUsd > cycleAthPrice) {
      cycleAthPrice = btc.priceUsd;
      cycleAthDate = btc.date;
    }

    const pl = powerLaw.points[i];
    const mv = mvrvSeries.points[i];
    const tech = technical.points[i];
    const mac = macroLiquidity.points[i];
    const fun = fundingSeries.points[i];
    const cl = cycleLows.points[i];
    const ll = logLogPeaks.points[i];
    const bg = btcGold.points[i];
    const mc = minerCost.points[i];
    const lin = evaluateLinearChannel(btc.date);

    const rawSignalScores = {
      "power-law": pl.score,
      "onchain-mvrv": mv.score,
      "technical-sma": tech.score,
      "macro-liquidity": mac.score,
      "derivatives-funding": fun.score,
    };
    latestRawSignalScores = rawSignalScores;

    const signalScores = {
      "power-law": roundTo(pl.score, 1),
      "onchain-mvrv": roundNullable(mv.score, 1),
      "technical-sma": roundNullable(tech.score, 1),
      "macro-liquidity": roundNullable(mac.score, 1),
      "derivatives-funding": roundNullable(fun.score, 1),
    };

    const overlayScores = {
      "cycle-lows": roundNullable(cl.score, 1),
      "log-log-peaks": roundNullable(ll.score, 1),
      "btc-gold": roundNullable(bg.score, 1),
    };

    const composite = computeCompositeScore(rawSignalScores);
    const z4y = roundNullable(bg.zScore, 3);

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
      netLiquidityMillions: roundNullable(mac.netLiquidityMillions, 2),
      netLiquidityYoYPct: roundNullable(mac.netLiquidityYoYPct, 2),
      nfci: roundNullable(mac.nfci, 4),
      funding30dAnnPct: roundNullable(fun.rolling30dAnnualizedPct, 2),
      compositeScore: roundTo(composite.score, 1),
      models: {
        powerLawFair: roundTo(pl.fairValue, 2),
        cycleLowsFloor: roundNullable(cl.floor, 2),
        logLogPeak: roundNullable(ll.peak, 2),
        logLogTrough: roundNullable(ll.trough, 2),
        linearCeiling: roundNullable(lin.ceiling, 2),
        linearFloor: roundNullable(lin.floor, 2),
        minerElecFloor: roundNullable(mc.minerElecFloor, 2),
        minerProdCost: roundNullable(mc.minerProdCost, 2),
      },
      gaps: {
        powerLawPct: roundTo(pl.gapPct, 2),
        cycleLowsPct: roundNullable(cl.gapPct, 2),
        logLogPeaksPct: roundNullable(ll.gapPct, 2),
        sma200wRatio: roundNullable(tech.sma200wRatio, 4),
        mayerMultiple: roundNullable(tech.mayerMultiple, 4),
        btcGoldZ4y: z4y,
        btcGoldZ52w: z4y,
        minerElecRatio: roundNullable(mc.minerElecRatio, 4),
      },
      signalScores,
      overlayScores,
    });
  }

  const latestBtc = btcRows[btcRows.length - 1];
  const latestGold = goldRows[goldRows.length - 1];
  const latestMacro = macroRows[macroRows.length - 1];
  const latestFunding = fundingRows[fundingRows.length - 1];
  const prevBtc = btcRows[Math.max(0, btcRows.length - 2)];
  const asOfDate = latestBtc.date;

  const history: HistoryDocument = {
    schemaVersion: 3,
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
    powerLawPost2013Fit: powerLaw.post2013Fit,
    cycleLowsBlockFit: cycleLows.blockHeightOls,
    logLogPeakFit: logLogPeaks.peakOls,
    troughMultiplier: logLogPeaks.troughMultiplier,
  });

  const independence = computeArchitectureIndependence(historyRows);
  const backtest = runFullBacktestSuite(historyRows);
  const minerFloor = computeMinerFloorSummary(historyRows, minerCost, puellSeries);

  const models: ModelsDocument = {
    schemaVersion: 3,
    generatedAt,
    asOfDate,
    metadata: [...MODEL_METADATA],
    independence,
    powerLaw: {
      fullHistory: powerLaw.fullHistoryFit,
      post2013: powerLaw.post2013Fit,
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
    minerFloor,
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

  const onchainDailyAsOf = `${asOfDate}T23:59:59.000Z`;
  const macroLiquidityAsOf = `${latestMacro.walclDate}T21:00:00.000Z`;
  const derivativesFundingAsOf = `${asOfDate}T23:59:59.000Z`;

  let lastKnownRealizedPrice: number | null = latestBtc.realizedPrice;
  if (lastKnownRealizedPrice === null) {
    for (
      let i = btcRows.length - 1;
      i >= Math.max(0, btcRows.length - 14);
      i -= 1
    ) {
      const rp = btcRows[i].realizedPrice;
      if (rp !== null && Number.isFinite(rp) && rp > 0) {
        lastKnownRealizedPrice = rp;
        break;
      }
    }
  }

  const snapshot: DailySnapshotState = {
    version: DAILY_SNAPSHOT_VERSION,
    generatedAt,
    asOfDate,
    onchainDailyAsOf,
    macroLiquidityAsOf,
    derivativesFundingAsOf,
    latestBtc,
    lastKnownRealizedPrice,
    latestGold,
    latestMacro,
    latestFunding,
    prevDayPriceUsd: prevBtc.priceUsd,
    powerLawFit: powerLaw.fullHistoryFit,
    powerLawPost2013Fit: powerLaw.post2013Fit,
    powerLawResidualHistory: powerLaw.residualHistory,
    mvrvHistory: mvrvSeries.mvrvHistory,
    tail200dPrices: btcRows.slice(-200).map((r) => r.priceUsd),
    tail200wPrices: btcRows.slice(-1400).map((r) => r.priceUsd),
    sma200wHistory: technical.sma200wHistory,
    macroYoyHistory: macroLiquidity.yoyHistory,
    macroNegNfciHistory: macroLiquidity.negNfciHistory,
    fundingHistory: fundingSeries.fundingHistory,
    fundingTailDailyRates: fundingSeries.tailDailyRates,
    cycleLowsBlockFit: cycleLows.activeBlockHeightOls,
    logLogPeakFit: logLogPeaks.activePeakOls,
    troughMultiplier: logLogPeaks.activeTroughMultiplier,
    btcGoldTailLogRatios: btcGold.tailLogRatios,
    btcGoldZScoreHistory: btcGold.zScoreHistory,
    btcGoldLastCross: btcGold.lastCrossAnchor,
    btcGoldPrevClose: btcGold.prevDayClose,
    btcGoldPriorLastCross: btcGold.priorDayLastCrossAnchor,
    btcGoldPriorPrevClose: btcGold.priorDayClose,
    latestMinerFloor: {
      asOfDate,
      elecFloor: minerFloor.latest.minerElecFloor,
      prodCost: minerFloor.latest.minerProdCost,
      hashRateEh: minerFloor.latest.hashRateEh,
      fleetEfficiencyJPerTh: minerFloor.latest.fleetEfficiencyJPerTh,
    },
    puellTail365IssuanceUsd: puellSeries.tail365IssuanceUsd,
    cycleAthDate,
    cycleAthPrice,
  };

  const latestRow = historyRows[historyRows.length - 1];
  const latestBg = btcGold.points[btcGold.points.length - 1];
  const latestFun = fundingSeries.points[fundingSeries.points.length - 1];
  const latestComp = computeCompositeScore(latestRawSignalScores);

  const sma200wGapPct =
    latestRow.gaps.sma200wRatio !== null
      ? (latestRow.gaps.sma200wRatio - 1) * 100
      : null;
  const regimeBreak = evaluateRegimeBreak({
    sma200wGapPct,
    cycleLowsGapPct: latestRow.gaps.cycleLowsPct,
  });
  const postures = applyRegimeBreakToPostures(latestComp.zone, regimeBreak);

  const liveSignals = buildLiveSignalReadings({
    scores: latestRawSignalScores,
    effectiveWeights: latestComp.effectiveWeights,
    powerLaw: {
      fairValue: latestRow.models.powerLawFair,
      gapPct: latestRow.gaps.powerLawPct,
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
    macroLiquidity: {
      netLiquidityMillions: latestRow.netLiquidityMillions,
      netLiquidityYoYPct: latestRow.netLiquidityYoYPct,
      nfci: latestRow.nfci,
    },
    funding: {
      rolling30dAnnualizedPct: latestFun.rolling30dAnnualizedPct,
      source: latestFunding.source,
    },
  });

  const liveOverlays = buildLiveOverlayReadings({
    cycleLows: {
      floor: latestRow.models.cycleLowsFloor,
      gapPct: latestRow.gaps.cycleLowsPct,
      score: latestRow.overlayScores["cycle-lows"],
    },
    logLogPeaks: {
      peak: latestRow.models.logLogPeak,
      gapPct: latestRow.gaps.logLogPeaksPct,
      score: latestRow.overlayScores["log-log-peaks"],
    },
    btcGold: {
      goldPriceUsd: latestGold.closeUsd,
      zScore: latestRow.gaps.btcGoldZ4y,
      score: latestRow.overlayScores["btc-gold"],
      ratio: latestBg.ratio,
      goldDriven: latestBg.goldDriven,
      goldDirection: latestBg.goldDirection,
      goldShare: latestBg.goldShare,
      btcLegPct: latestBg.btcLegPct,
      goldLegPct: latestBg.goldLegPct,
    },
    minerFloor: {
      elecFloor: latestRow.models.minerElecFloor,
      prodCost: latestRow.models.minerProdCost,
      ratio: latestRow.gaps.minerElecRatio,
      puellMultiple: puellSeries.latest?.puellMultiple ?? null,
      puell50Price: puellSeries.latest?.puell50Price ?? null,
      asOfDate,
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
    macroLiquidity: macroLiquidityAsOf,
    derivativesFunding: derivativesFundingAsOf,
  };

  const initialLive: LiveDocument = {
    schemaVersion: 3,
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
      newCashPosture: postures.newCashPosture,
      heldCoinsPosture: postures.heldCoinsPosture,
      regimeBreak,
      consensus: latestComp.consensus,
    },
    signals: liveSignals,
    overlays: liveOverlays,
    cyclePhase,
  };

  const initialSummary: SummaryDocument = {
    schemaVersion: 3,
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
    regimeBreakActive: regimeBreak.active,
    ...(regimeBreak.active ? { regimeBreakCaveat: regimeBreak.caveat } : {}),
    consensusSummary: initialLive.composite.consensus.summary,
    signals: liveSignals.map((s) => ({
      id: s.id,
      score: s.score,
      stance: s.stance,
      gapPct: s.gapPct,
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
    d.schemaVersion === 3 &&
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
  if (m.schemaVersion !== 3) return false;
  const cycleLows = m.cycleLows as Record<string, unknown> | undefined;
  const clOls = cycleLows?.blockHeightOls as Record<string, unknown> | undefined;
  const logLogPeaks = m.logLogPeaks as Record<string, unknown> | undefined;
  const llOls = logLogPeaks?.peakOls as Record<string, unknown> | undefined;
  const independence = m.independence as Record<string, unknown> | undefined;
  return Boolean(
    independence &&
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
    macro: readonly MacroDailySeedRow[];
    funding: readonly FundingDailySeedRow[];
  },
): value is PersistedDailyRows {
  if (!value || typeof value !== "object") return false;
  const rows = value as Partial<PersistedDailyRows>;
  if (
    !Array.isArray(rows.btc) ||
    !Array.isArray(rows.gold) ||
    !Array.isArray(rows.macro) ||
    !Array.isArray(rows.funding)
  ) {
    return false;
  }
  if (
    rows.btc.length < seed.btc.length ||
    rows.btc.length !== rows.gold.length ||
    rows.btc.length !== rows.macro.length ||
    rows.btc.length !== rows.funding.length ||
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

    // Invalidate pre-HashRate persisted rows cache when seed contains HashRate
    const seedLast = seed.btc[seed.btc.length - 1];
    const cachedAtSeedLast = rows.btc[seed.btc.length - 1];
    if (
      seedLast &&
      seedLast.hashRate != null &&
      cachedAtSeedLast &&
      cachedAtSeedLast.hashRate === undefined
    ) {
      return false;
    }

  for (let i = 0; i < rows.btc.length; i += 1) {
    const b = rows.btc[i];
    const g = rows.gold[i];
    const m = rows.macro[i];
    const f = rows.funding[i];
    if (
      !b ||
      !g ||
      !m ||
      !f ||
      !isIsoDate(b.date) ||
      b.date !== g.date ||
      b.date !== m.date ||
      b.date !== f.date ||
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
      (b.hashRate !== undefined &&
        b.hashRate !== null &&
        (typeof b.hashRate !== "number" ||
          !Number.isFinite(b.hashRate) ||
          b.hashRate <= 0)) ||
      typeof g.closeUsd !== "number" ||
      !Number.isFinite(g.closeUsd) ||
      g.closeUsd <= 0 ||
      typeof g.filled !== "boolean" ||
      !isIsoDate(g.sourceDate) ||
      typeof m.netLiquidityMillions !== "number" ||
      !Number.isFinite(m.netLiquidityMillions) ||
      typeof m.nfci !== "number" ||
      !Number.isFinite(m.nfci) ||
      (f.annualizedPct !== null &&
        (typeof f.annualizedPct !== "number" || !Number.isFinite(f.annualizedPct)))
    ) {
      return false;
    }
  }
  return true;
}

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

export function backfillNullMvrvRows(
  btcRows: readonly BtcDailySeedRow[],
  newBars: readonly CoinMetricsDailyBar[],
  lookbackDays = 7,
): { btc: BtcDailySeedRow[]; backfilledCount: number } {
  if (btcRows.length === 0 || newBars.length === 0) {
    return { btc: [...btcRows], backfilledCount: 0 };
  }
  const barByDate = new Map(newBars.map((b) => [b.date, b]));
  const startIdx = Math.max(0, btcRows.length - lookbackDays);
  const btc = btcRows.map((row) => ({ ...row }));
  let backfilledCount = 0;

  for (let i = startIdx; i < btc.length; i += 1) {
    const row = btc[i];
    const needsMvrv = row.mvrv === null || row.realizedPrice === null;
    const needsHashRate = row.hashRate === undefined || row.hashRate === null;
    if (!needsMvrv && !needsHashRate) continue;
    const fresh = barByDate.get(row.date);
    if (!fresh) continue;

    let changed = false;
    const nextRow: BtcDailySeedRow = { ...row };
    if (
      needsMvrv &&
      fresh.mvrv !== null &&
      Number.isFinite(fresh.mvrv) &&
      fresh.mvrv > 0 &&
      fresh.realizedPrice !== null &&
      Number.isFinite(fresh.realizedPrice) &&
      fresh.realizedPrice > 0
    ) {
      nextRow.mvrv = fresh.mvrv;
      nextRow.realizedPrice = fresh.realizedPrice;
      changed = true;
    }
    if (
      needsHashRate &&
      fresh.hashRate !== undefined &&
      fresh.hashRate !== null &&
      Number.isFinite(fresh.hashRate) &&
      fresh.hashRate > 0
    ) {
      nextRow.hashRate = fresh.hashRate;
      changed = true;
    }
    if (changed) {
      btc[i] = nextRow;
      backfilledCount += 1;
    }
  }

  return { btc, backfilledCount };
}

export function backfillNullFundingRows(
  fundingRows: readonly FundingDailySeedRow[],
  fundingMap: ReadonlyMap<ISODate, DailyFundingBar>,
  lookbackDays = 7,
): { funding: FundingDailySeedRow[]; backfilledCount: number } {
  if (fundingRows.length === 0 || fundingMap.size === 0) {
    return { funding: [...fundingRows], backfilledCount: 0 };
  }
  const startIdx = Math.max(0, fundingRows.length - lookbackDays);
  const funding = fundingRows.map((row) => ({ ...row }));
  let backfilledCount = 0;

  for (let i = startIdx; i < funding.length; i += 1) {
    const row = funding[i];
    if (row.annualizedPct !== null && Number.isFinite(row.annualizedPct)) continue;
    const fresh = fundingMap.get(row.date);
    if (fresh && Number.isFinite(fresh.annualizedPct)) {
      funding[i] = {
        date: row.date,
        annualizedPct: fresh.annualizedPct,
        sampleHours: fresh.sampleHours,
        source: fresh.source,
      };
      backfilledCount += 1;
    }
  }

  return { funding, backfilledCount };
}

export function mergeDailyRows(
  base: PersistedDailyRows,
  newBtcBars: readonly CoinMetricsDailyBar[],
  newGoldMap: ReadonlyMap<ISODate, number>,
  todayUtc?: ISODate,
  extra: {
    fredMaps?: FredMacroMaps | null;
    fundingMap?: ReadonlyMap<ISODate, DailyFundingBar>;
  } = {},
): {
  merged: PersistedDailyRows;
  appendedCount: number;
  haltReason?: "coinmetrics-gap" | "gold-fill-cap-exceeded";
} {
  if (
    base.btc.length === 0 ||
    base.btc.length !== base.gold.length ||
    base.btc.length !== base.macro.length ||
    base.btc.length !== base.funding.length
  ) {
    throw new Error(
      `Invalid base daily rows: btc=${base.btc.length}, gold=${base.gold.length}, macro=${base.macro.length}, funding=${base.funding.length}`,
    );
  }
  const btc = [...base.btc];
  const gold = [...base.gold];
  const macro = [...base.macro];
  const funding = [...base.funding];

  const netLiqByDate = new Map<ISODate, number>();
  for (const m of macro) {
    netLiqByDate.set(m.date, m.netLiquidityMillions);
  }

  let lastBtc = btc[btc.length - 1];
  let lastGold = gold[gold.length - 1];
  let lastMacro = macro[macro.length - 1];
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

  const emptyFred: FredMacroMaps = {
    walclByRelease: new Map(),
    wtregenByRelease: new Map(),
    rrpByRelease: new Map(),
    nfciByRelease: new Map(),
  };
  const fredMaps = extra.fredMaps ?? emptyFred;
  const fundingMap = extra.fundingMap ?? new Map<ISODate, DailyFundingBar>();

  let cursorDate = addDays(lastBtc.date, 1);
  while (cursorDate <= maxDate) {
    const bar = barMap.get(cursorDate);
    if (!bar) {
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
      hashRate:
        bar.hashRate !== undefined &&
        bar.hashRate !== null &&
        Number.isFinite(bar.hashRate) &&
        bar.hashRate > 0
          ? bar.hashRate
          : null,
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

    const priorYearNetLiq = netLiqByDate.get(addDays(cursorDate, -365)) ?? null;
    const nextMacro = buildNextMacroDailyRow({
      date: cursorDate,
      prevRow: lastMacro,
      priorYearNetLiquidityMillions: priorYearNetLiq,
      walclByRelease: fredMaps.walclByRelease,
      wtregenByRelease: fredMaps.wtregenByRelease,
      rrpByRelease: fredMaps.rrpByRelease,
      nfciByRelease: fredMaps.nfciByRelease,
    });
    netLiqByDate.set(cursorDate, nextMacro.netLiquidityMillions);

    const fundBar = fundingMap.get(cursorDate);
    const nextFunding: FundingDailySeedRow = fundBar
      ? {
          date: cursorDate,
          annualizedPct: fundBar.annualizedPct,
          sampleHours: fundBar.sampleHours,
          source: fundBar.source,
        }
      : {
          date: cursorDate,
          annualizedPct: null,
          sampleHours: 0,
          source: null,
        };

    btc.push(nextBtc);
    gold.push(nextGold);
    macro.push(nextMacro);
    funding.push(nextFunding);
    lastBtc = nextBtc;
    lastGold = nextGold;
    lastMacro = nextMacro;
    appendedCount += 1;
    cursorDate = addDays(cursorDate, 1);
  }

  return {
    merged: { btc, gold, macro, funding },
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

    let currentRows: PersistedDailyRows;
    if (isValidPersistedDailyRows(cachedRows, seed)) {
      const seedLen = seed.btc.length;
      if (cachedRows.btc.length > seedLen) {
        const seedLastHeight = seed.btc[seedLen - 1].blockHeight;
        const cachedAtSeedLastHeight = cachedRows.btc[seedLen - 1].blockHeight;
        const heightDelta = seedLastHeight - cachedAtSeedLastHeight;
        const postSeedBtc =
          heightDelta === 0
            ? cachedRows.btc.slice(seedLen)
            : cachedRows.btc.slice(seedLen).map((row) => ({
                ...row,
                blockHeight: Math.max(1, row.blockHeight + heightDelta),
              }));
        currentRows = {
          btc: [...seed.btc, ...postSeedBtc],
          gold: [...seed.gold, ...cachedRows.gold.slice(seedLen)],
          macro: [...seed.macro, ...cachedRows.macro.slice(seedLen)],
          funding: [...seed.funding, ...cachedRows.funding.slice(seedLen)],
        };
      } else {
        currentRows = {
          btc: [...seed.btc],
          gold: [...seed.gold],
          macro: [...seed.macro],
          funding: [...seed.funding],
        };
      }
    } else {
      currentRows = {
        btc: seed.btc,
        gold: seed.gold,
        macro: seed.macro,
        funding: seed.funding,
      };
    }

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
      const recentNullMvrv = currentRows.btc
        .slice(-7)
        .filter(
          (b) =>
            b.mvrv === null ||
            b.realizedPrice === null ||
            b.hashRate === undefined ||
            b.hashRate === null,
        );
      const recentNullFunding = currentRows.funding
        .slice(-7)
        .filter((f) => f.date >= "2019-04-30" && f.annualizedPct === null);
      const needsBtcUpdate = fetchStart < todayUtc;
      const needsMvrvBackfill = recentNullMvrv.length > 0;
      const needsGoldBackfill = recentFilledWeekdays.length > 0;
      const needsFundingBackfill = recentNullFunding.length > 0;
      const cmFetchStart = needsMvrvBackfill
        ? recentNullMvrv[0].date < fetchStart
          ? recentNullMvrv[0].date
          : fetchStart
        : fetchStart;
      const goldFetchStart = needsGoldBackfill
        ? recentFilledWeekdays[0].date < lastDate
          ? recentFilledWeekdays[0].date
          : lastDate
        : lastDate;
      const fundingFetchStart = needsFundingBackfill
        ? recentNullFunding[0].date < fetchStart
          ? recentNullFunding[0].date
          : fetchStart
        : fetchStart;
      const fundingFetchEnd = addDays(todayUtc, -1);

      if (
        needsBtcUpdate ||
        needsMvrvBackfill ||
        needsGoldBackfill ||
        needsFundingBackfill
      ) {
        const goldPromise =
          needsBtcUpdate || needsGoldBackfill
            ? fetchYahooGoldDailySince(goldFetchStart, vendorDeps).catch(
                (err) => {
                  console.warn(
                    `[daily] Yahoo GC=F update failed (${err instanceof Error ? err.message : String(err)}); using forward-fill <= 10d`,
                  );
                  return new Map<ISODate, number>();
                },
              )
            : Promise.resolve(new Map<ISODate, number>());

        const fredPromise = needsBtcUpdate
          ? fetchFredMacroMaps(vendorDeps).catch((err) => {
              console.warn(
                `[daily] FRED macro CSV update failed (${err instanceof Error ? err.message : String(err)}); carrying forward prior FRED levels`,
              );
              return null;
            })
          : Promise.resolve(null);

        const fundingPromise =
          needsBtcUpdate || needsFundingBackfill
            ? fetchDailyFundingSince(
                fundingFetchStart,
                fundingFetchEnd,
                vendorDeps,
              ).catch((err) => {
                console.warn(
                  `[daily] Perpetual funding update failed (${err instanceof Error ? err.message : String(err)}); continuing without new daily funding bars`,
                );
                return new Map<ISODate, DailyFundingBar>();
              })
            : Promise.resolve(new Map<ISODate, DailyFundingBar>());

        let newBars: CoinMetricsDailyBar[] = [];
        if (needsBtcUpdate || needsMvrvBackfill) {
          try {
            newBars = await fetchCoinMetricsDailySince(
              cmFetchStart,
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

        const [newGoldMap, fredMaps, fundingMap] = await Promise.all([
          goldPromise,
          fredPromise,
          fundingPromise,
        ]);

        if (needsMvrvBackfill && !coinMetricsFailed && newBars.length > 0) {
          const mvrvBf = backfillNullMvrvRows(currentRows.btc, newBars);
          if (mvrvBf.backfilledCount > 0) {
            currentRows = { ...currentRows, btc: mvrvBf.btc };
          }
        }

        if (needsGoldBackfill && newGoldMap.size > 0) {
          const bf = backfillFilledGoldRows(currentRows.gold, newGoldMap);
          if (bf.backfilledCount > 0) {
            currentRows = { ...currentRows, gold: bf.gold };
            backfilledGoldCount = bf.backfilledCount;
          }
        }

        if (needsFundingBackfill && fundingMap.size > 0) {
          const fundBf = backfillNullFundingRows(currentRows.funding, fundingMap);
          if (fundBf.backfilledCount > 0) {
            currentRows = { ...currentRows, funding: fundBf.funding };
          }
        }

        if (needsBtcUpdate && !coinMetricsFailed) {
          const merged = mergeDailyRows(
            currentRows,
            newBars,
            newGoldMap,
            todayUtc,
            { fredMaps, fundingMap },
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
      currentRows.macro,
      currentRows.funding,
      generatedAt,
    );

    const historyPath = resolve(options.dataDir, "history.json");
    const modelsPath = resolve(options.dataDir, "models.json");
    const siteDir =
      deps.siteDir ?? process.env.SITE_DIR ?? resolve(options.dataDir, "..");
    const llmsPath = resolve(siteDir, "llms.txt");

    writeAtomicFileWithGzip(
      historyPath,
      JSON.stringify(encodeHistoryDocument(built.history)),
    );
    writeAtomicFileWithGzip(modelsPath, JSON.stringify(built.models));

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
        const utcHour = new Date(nowMs).getUTCHours();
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
          lagDays > 2 ||
          (lagDays >= 2 && utcHour >= 12)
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
