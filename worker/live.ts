import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  applyRegimeBreakToPostures,
  buildLiveOverlayReadings,
  buildLiveSignalReadings,
  computeCompositeScore,
  evaluateRegimeBreak,
} from "../shared/composite.ts";
import { diffDays, roundTo } from "../shared/math.ts";
import { scoreLiveBtcGold } from "../shared/models/btc-gold.ts";
import {
  evaluateCycleLowsFloor,
  scoreCycleLows,
} from "../shared/models/cycle-lows.ts";
import {
  getCowenPhaseForDate,
  resolveHalvingCycleInfo,
} from "../shared/models/cycle-phase.ts";
import { scoreLiveFunding } from "../shared/models/funding.ts";
import {
  evaluateLogLogPeak,
  scoreLogLogPeaks,
} from "../shared/models/log-log-peaks.ts";
import { scoreLiveMacroLiquidity } from "../shared/models/macro-liquidity.ts";
import { scoreLivePuellMultiple } from "../shared/models/miner-cost.ts";
import { scoreLiveMvrv } from "../shared/models/onchain.ts";
import { scoreLivePowerLaw } from "../shared/models/power-law.ts";
import { scoreLiveTechnical } from "../shared/models/technical.ts";
import {
  type CyclePhaseState,
  type FeedTimestamps,
  type ISODate,
  type ISOTimestamp,
  type LiveDocument,
  type ModelsDocument,
  type SummaryDocument,
} from "../shared/types.ts";
import {
  COMEX_GOLD_SETTLEMENT_UTC_SUFFIX,
  DAILY_SNAPSHOT_VERSION,
  buildDailyArtifacts,
  formatLlmsTxt,
  isUsableLiveDocument,
  isUsableModelsDocument,
  isValidPersistedDailyRows,
  type DailySnapshotState,
} from "./daily.ts";
import { loadSeedDataset, type WorkerRunOptions } from "./run.ts";
import {
  fetchLiveBtcSpot,
  fetchLiveFundingRate,
  fetchLiveGoldQuote,
  fetchMempoolBlockHeight,
  readJsonIfExists,
  withLockfile,
  writeAtomicFileWithGzip,
  writeAtomicJson,
  type VendorDeps,
  type VendorEnvConfig,
} from "./vendors.ts";

export interface LiveTelemetryInputs {
  spotPriceUsd: number;
  change24hPct: number | null;
  spotSource: string;
  spotStale: boolean;
  spotAsOf: ISOTimestamp;

  blockHeight: number;
  blockHeightSource: string;
  blockHeightStale: boolean;
  blockHeightAsOf: ISOTimestamp;

  goldPriceUsd: number;
  goldFilled: boolean;
  goldSourceDate: ISODate;
  goldSource: string;
  goldStale: boolean;
  goldAsOf: ISOTimestamp;

  fundingAnnualizedPct?: number | null;
  fundingSource?: string | null;
  fundingAsOf?: ISOTimestamp;
}

export function computeLiveDocuments(
  snapshot: DailySnapshotState,
  inputs: LiveTelemetryInputs,
  generatedAt: ISOTimestamp = new Date().toISOString(),
): { live: LiveDocument; summary: SummaryDocument } {
  const spotDateCandidate = inputs.spotAsOf.slice(0, 10);
  const liveDate: ISODate = isIsoDateString(spotDateCandidate)
    ? spotDateCandidate
    : generatedAt.slice(0, 10);
  const isSameDay = liveDate <= snapshot.asOfDate;
  const deltaDays = isSameDay ? 0 : Math.max(1, diffDays(liveDate, snapshot.asOfDate));

  // 1. Power Law (causal 2010+/2013+ geometric blend + 3Y EWMA percentile)
  const pl = scoreLivePowerLaw(
    inputs.spotPriceUsd,
    liveDate,
    snapshot.powerLawFit,
    snapshot.powerLawPost2013Fit,
    snapshot.powerLawResidualHistory,
    { replaceLast: isSameDay, deltaDays },
  );

  // 2. Realized Price & MVRV (3Y EWMA percentile; gracefully carries prior finalized realizedPrice during brief Coin Metrics CapMVRVCur lag)
  const realizedPrice =
    snapshot.latestBtc.realizedPrice ??
    snapshot.lastKnownRealizedPrice ??
    null;
  const liveMvrv =
    realizedPrice !== null && realizedPrice > 0
      ? inputs.spotPriceUsd / realizedPrice
      : snapshot.latestBtc.mvrv;
  const mvrvScore = scoreLiveMvrv(liveMvrv, snapshot.mvrvHistory, {
    replaceLast: isSameDay && snapshot.latestBtc.mvrv !== null,
    deltaDays,
  });

  // 3. Pure 200W SMA Macro Floor (3Y EWMA percentile; 200D Mayer retained as metadata)
  const tech = scoreLiveTechnical(
    inputs.spotPriceUsd,
    snapshot.tail200dPrices,
    snapshot.tail200wPrices,
    snapshot.sma200wHistory,
    { replaceLast: isSameDay, deltaDays },
  );

  // 4. Macro Liquidity (FRED Net Liquidity YoY + -NFCI, 2.5Y EWMA percentile)
  const mac = scoreLiveMacroLiquidity(
    snapshot.latestMacro.netLiquidityYoYPct,
    snapshot.latestMacro.nfci,
    snapshot.macroYoyHistory,
    snapshot.macroNegNfciHistory,
    { replaceLast: true, deltaDays: 0 },
  );

  // 5. Derivatives Funding (30d annualized perp funding, 2.5Y EWMA percentile, 180d warmup gate)
  const liveFundingDaily =
    inputs.fundingAnnualizedPct !== undefined
      ? inputs.fundingAnnualizedPct
      : snapshot.latestFunding.annualizedPct;
  const fundingSource =
    inputs.fundingSource !== undefined
      ? inputs.fundingSource
      : snapshot.latestFunding.source;
  const fundingAsOf = inputs.fundingAsOf ?? snapshot.derivativesFundingAsOf;
  const fun = scoreLiveFunding(
    liveFundingDaily,
    snapshot.fundingTailDailyRates,
    snapshot.fundingHistory,
    { replaceLast: isSameDay || inputs.fundingAnnualizedPct === undefined, deltaDays },
  );

  // Non-Voting Quantitative Context Overlays (preserved for MasterChart, SignalGrid & Regime-Break Guard)
  const hasCycleLowsFit =
    snapshot.cycleLowsBlockFit !== null &&
    snapshot.cycleLowsBlockFit.sampleCount >= 2;
  const clFloor = hasCycleLowsFit
    ? evaluateCycleLowsFloor(snapshot.cycleLowsBlockFit!, inputs.blockHeight)
    : null;
  const clScore =
    clFloor !== null ? scoreCycleLows(inputs.spotPriceUsd, clFloor) : null;
  const clGapPct =
    clFloor !== null ? ((inputs.spotPriceUsd / clFloor) - 1) * 100 : null;

  const hasLogLogFit =
    snapshot.logLogPeakFit !== null &&
    snapshot.logLogPeakFit.sampleCount >= 2;
  const llPeak = hasLogLogFit
    ? evaluateLogLogPeak(snapshot.logLogPeakFit!, liveDate)
    : null;
  const llTrough = llPeak !== null ? llPeak * snapshot.troughMultiplier : null;
  const llScore =
    llPeak !== null && llTrough !== null
      ? scoreLogLogPeaks(inputs.spotPriceUsd, llPeak, llTrough)
      : null;
  const llGapPct =
    llPeak !== null ? ((inputs.spotPriceUsd / llPeak) - 1) * 100 : null;

  const bg = scoreLiveBtcGold(
    inputs.spotPriceUsd,
    inputs.goldPriceUsd,
    snapshot.btcGoldTailLogRatios,
    snapshot.btcGoldZScoreHistory,
    snapshot.btcGoldLastCross,
    snapshot.btcGoldPrevClose,
    {
      replaceLast: isSameDay,
      deltaDays,
      priorAnchor: snapshot.btcGoldPriorLastCross,
      priorPrevClose: snapshot.btcGoldPriorPrevClose,
    },
  );

  const signalScores = {
    "power-law": pl.score,
    "onchain-mvrv": mvrvScore,
    "technical-sma": tech.score,
    "macro-liquidity": mac.score,
    "derivatives-funding": fun.score,
  };

  const composite = computeCompositeScore(signalScores);

  // Regime-Break / Structural Floor Breach Guard (>20% below 200W SMA or Cycle Lows floor)
  const sma200wGapPct =
    tech.sma200wRatio !== null ? (tech.sma200wRatio - 1) * 100 : null;
  const regimeBreak = evaluateRegimeBreak({
    sma200wGapPct,
    cycleLowsGapPct: clGapPct,
  });
  const postures = applyRegimeBreakToPostures(composite.zone, regimeBreak);

  const signals = buildLiveSignalReadings({
    scores: signalScores,
    effectiveWeights: composite.effectiveWeights,
    powerLaw: { fairValue: pl.fairValue, gapPct: pl.gapPct },
    mvrv: { mvrv: liveMvrv, realizedPrice },
    technical: {
      sma200w: tech.sma200w,
      sma200wRatio: tech.sma200wRatio,
      mayerMultiple: tech.mayerMultiple,
    },
    macroLiquidity: {
      netLiquidityMillions: snapshot.latestMacro.netLiquidityMillions,
      netLiquidityYoYPct: snapshot.latestMacro.netLiquidityYoYPct,
      nfci: snapshot.latestMacro.nfci,
    },
    funding: {
      rolling30dAnnualizedPct: fun.rolling30dAnnualizedPct,
      source: fundingSource,
    },
  });

  const latestMinerFloor = snapshot.latestMinerFloor;
  const minerElecFloor =
    latestMinerFloor?.elecFloor !== undefined &&
    latestMinerFloor.elecFloor !== null &&
    Number.isFinite(latestMinerFloor.elecFloor) &&
    latestMinerFloor.elecFloor > 0
      ? latestMinerFloor.elecFloor
      : null;
  const minerProdCost =
    latestMinerFloor?.prodCost !== undefined &&
    latestMinerFloor.prodCost !== null &&
    Number.isFinite(latestMinerFloor.prodCost) &&
    latestMinerFloor.prodCost > 0
      ? latestMinerFloor.prodCost
      : null;
  const minerElecRatio =
    minerElecFloor !== null && inputs.spotPriceUsd > 0
      ? inputs.spotPriceUsd / minerElecFloor
      : null;
  const livePuell = scoreLivePuellMultiple(
    inputs.spotPriceUsd,
    inputs.blockHeight,
    snapshot.puellTail365IssuanceUsd,
    { replaceLast: isSameDay },
  );

  const overlays = buildLiveOverlayReadings({
    cycleLows: { floor: clFloor, gapPct: clGapPct, score: clScore },
    logLogPeaks: { peak: llPeak, gapPct: llGapPct, score: llScore },
    btcGold: {
      goldPriceUsd: inputs.goldPriceUsd,
      zScore: bg.zScore,
      score: bg.score,
      ratio: bg.ratio,
      goldDriven: bg.goldDriven,
      goldDirection: bg.goldDirection,
      goldShare: bg.goldShare,
      btcLegPct: bg.btcLegPct,
      goldLegPct: bg.goldLegPct,
    },
    minerFloor: {
      elecFloor: minerElecFloor,
      prodCost: minerProdCost,
      ratio: minerElecRatio,
      puellMultiple: livePuell.puellMultiple,
      puell50Price: livePuell.puell50Price,
      asOfDate: latestMinerFloor?.asOfDate ?? snapshot.asOfDate,
    },
  });

  const halving = resolveHalvingCycleInfo(liveDate, inputs.blockHeight);
  const cycleAthPrice = Math.max(snapshot.cycleAthPrice, inputs.spotPriceUsd);
  const cycleAthDate =
    inputs.spotPriceUsd > snapshot.cycleAthPrice
      ? liveDate
      : snapshot.cycleAthDate;
  const daysSinceAth = Math.max(0, diffDays(liveDate, cycleAthDate));
  const drawdownFromAthPct =
    cycleAthPrice > 0
      ? Math.min(0, ((inputs.spotPriceUsd / cycleAthPrice) - 1) * 100)
      : 0;

  const cyclePhase: CyclePhaseState = {
    currentCycle: halving.currentCycle,
    lastHalvingDate: halving.lastHalvingDate,
    nextHalvingEstimateDate: halving.nextHalvingEstimateDate,
    daysSinceHalving: halving.daysSinceHalving,
    daysUntilNextHalving: halving.daysUntilNextHalving,
    cycleAthDate,
    cycleAthPrice: roundTo(cycleAthPrice, 2),
    daysSinceAth,
    drawdownFromAthPct: roundTo(drawdownFromAthPct, 2),
    cowenCurrentPhase: getCowenPhaseForDate(liveDate).label,
  };

  const asOf: FeedTimestamps = {
    btcSpot: inputs.spotAsOf,
    blockHeight: inputs.blockHeightAsOf,
    gold: inputs.goldAsOf,
    onchainDaily: snapshot.onchainDailyAsOf,
    macroLiquidity: snapshot.macroLiquidityAsOf,
    derivativesFunding: fundingAsOf,
  };

  const live: LiveDocument = {
    schemaVersion: 3,
    generatedAt,
    asOf,
    spot: {
      priceUsd: roundTo(inputs.spotPriceUsd, 2),
      change24hPct:
        inputs.change24hPct !== null ? roundTo(inputs.change24hPct, 2) : null,
      source: inputs.spotSource,
      stale: inputs.spotStale,
    },
    blockHeight: {
      height: inputs.blockHeight,
      source: inputs.blockHeightSource,
      stale: inputs.blockHeightStale,
    },
    gold: {
      priceUsd: roundTo(inputs.goldPriceUsd, 2),
      filled: inputs.goldFilled,
      sourceDate: inputs.goldSourceDate,
      source: inputs.goldSource,
      stale: inputs.goldStale,
    },
    composite: {
      score: roundTo(composite.score, 1),
      zoneId: composite.zone.id,
      zoneLabel: composite.zone.label,
      newCashPosture: postures.newCashPosture,
      heldCoinsPosture: postures.heldCoinsPosture,
      regimeBreak,
      consensus: composite.consensus,
    },
    signals,
    overlays,
    cyclePhase,
  };

  const summary: SummaryDocument = {
    schemaVersion: 3,
    generatedAt,
    btcSpotUsd: live.spot.priceUsd,
    change24hPct: live.spot.change24hPct,
    athDrawdownPct: cyclePhase.drawdownFromAthPct,
    blockHeight: live.blockHeight.height,
    goldUsd: live.gold.priceUsd,
    compositeScore: live.composite.score,
    zoneId: live.composite.zoneId,
    zoneLabel: live.composite.zoneLabel,
    newCashPosture: live.composite.newCashPosture,
    heldCoinsPosture: live.composite.heldCoinsPosture,
    regimeBreakActive: regimeBreak.active,
    ...(regimeBreak.active ? { regimeBreakCaveat: regimeBreak.caveat } : {}),
    consensusSummary: live.composite.consensus.summary,
    signals: signals.map((s) => ({
      id: s.id,
      score: s.score,
      stance: s.stance,
      gapPct: s.gapPct,
    })),
    asOf,
  };

  return { live, summary };
}

function isFiniteOlsFit(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const f = value as Record<string, unknown>;
  return (
    typeof f.intercept === "number" &&
    Number.isFinite(f.intercept) &&
    typeof f.slope === "number" &&
    Number.isFinite(f.slope) &&
    typeof f.rSquared === "number" &&
    Number.isFinite(f.rSquared) &&
    typeof f.sampleCount === "number" &&
    Number.isFinite(f.sampleCount)
  );
}

function isIsoDateString(value: unknown): value is ISODate {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function isNullablePositiveFinite(value: unknown): boolean {
  return (
    value === null ||
    (typeof value === "number" && Number.isFinite(value) && value > 0)
  );
}

function isFiniteNumberArray(
  value: unknown,
  options: { positiveOnly?: boolean; nonEmpty?: boolean; allowNull?: boolean } = {},
): boolean {
  if (!Array.isArray(value)) return false;
  if (options.nonEmpty && value.length === 0) return false;
  for (let i = 0; i < value.length; i += 1) {
    const n = value[i];
    if (options.allowNull && n === null) continue;
    if (typeof n !== "number" || !Number.isFinite(n)) return false;
    if (options.positiveOnly && n <= 0) return false;
  }
  return true;
}

function isValidEwmaHistory(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const h = value as Record<string, unknown>;
  return (
    typeof h.halfLifeDays === "number" &&
    Number.isFinite(h.halfLifeDays) &&
    h.halfLifeDays > 0 &&
    typeof h.lastSeriesIndex === "number" &&
    Number.isInteger(h.lastSeriesIndex) &&
    h.lastSeriesIndex >= 0 &&
    Array.isArray(h.values) &&
    Array.isArray(h.indices) &&
    h.values.length === h.indices.length &&
    isFiniteNumberArray(h.values) &&
    isFiniteNumberArray(h.indices)
  );
}

function isValidCrossAnchor(value: unknown): boolean {
  if (value === null) return true;
  if (!value || typeof value !== "object") return false;
  const a = value as Record<string, unknown>;
  return (
    isIsoDateString(a.date) &&
    typeof a.btcPrice === "number" &&
    Number.isFinite(a.btcPrice) &&
    a.btcPrice > 0 &&
    typeof a.goldPrice === "number" &&
    Number.isFinite(a.goldPrice) &&
    a.goldPrice > 0 &&
    typeof a.ratio === "number" &&
    Number.isFinite(a.ratio) &&
    a.ratio > 0
  );
}

function isValidPrevClose(value: unknown): boolean {
  if (value === null) return true;
  if (!isValidCrossAnchor(value)) return false;
  const p = value as Record<string, unknown>;
  return typeof p.zScore === "number" && Number.isFinite(p.zScore);
}

export function isValidDailySnapshot(
  value: unknown,
): value is DailySnapshotState {
  if (!value || typeof value !== "object") return false;
  const s = value as Record<string, unknown>;
  if (s.version !== DAILY_SNAPSHOT_VERSION) return false;
  if (!isIsoDateString(s.asOfDate)) return false;
  if (
    typeof s.onchainDailyAsOf !== "string" ||
    !Number.isFinite(Date.parse(s.onchainDailyAsOf)) ||
    typeof s.macroLiquidityAsOf !== "string" ||
    !Number.isFinite(Date.parse(s.macroLiquidityAsOf)) ||
    typeof s.derivativesFundingAsOf !== "string" ||
    !Number.isFinite(Date.parse(s.derivativesFundingAsOf))
  ) {
    return false;
  }

  const latestBtc = s.latestBtc as Record<string, unknown> | undefined;
  if (
    !latestBtc ||
    !isIsoDateString(latestBtc.date) ||
    typeof latestBtc.priceUsd !== "number" ||
    !Number.isFinite(latestBtc.priceUsd) ||
    latestBtc.priceUsd <= 0 ||
    typeof latestBtc.blockHeight !== "number" ||
    !Number.isFinite(latestBtc.blockHeight) ||
    latestBtc.blockHeight <= 0 ||
    !isNullablePositiveFinite(latestBtc.realizedPrice) ||
    !isNullablePositiveFinite(latestBtc.mvrv)
  ) {
    return false;
  }

  if (
    s.lastKnownRealizedPrice !== undefined &&
    !isNullablePositiveFinite(s.lastKnownRealizedPrice)
  ) {
    return false;
  }

  const latestGold = s.latestGold as Record<string, unknown> | undefined;
  if (
    !latestGold ||
    typeof latestGold.closeUsd !== "number" ||
    !Number.isFinite(latestGold.closeUsd) ||
    latestGold.closeUsd <= 0 ||
    !isIsoDateString(latestGold.sourceDate) ||
    typeof latestGold.filled !== "boolean"
  ) {
    return false;
  }

  const latestMacro = s.latestMacro as Record<string, unknown> | undefined;
  if (
    !latestMacro ||
    typeof latestMacro.netLiquidityMillions !== "number" ||
    !Number.isFinite(latestMacro.netLiquidityMillions) ||
    typeof latestMacro.nfci !== "number" ||
    !Number.isFinite(latestMacro.nfci)
  ) {
    return false;
  }

  const latestFunding = s.latestFunding as Record<string, unknown> | undefined;
  if (
    !latestFunding ||
    (latestFunding.annualizedPct !== null &&
      (typeof latestFunding.annualizedPct !== "number" ||
        !Number.isFinite(latestFunding.annualizedPct)))
  ) {
    return false;
  }

  if (
    typeof s.prevDayPriceUsd !== "number" ||
    !Number.isFinite(s.prevDayPriceUsd) ||
    s.prevDayPriceUsd <= 0
  ) {
    return false;
  }

  if (
    !isFiniteOlsFit(s.powerLawFit) ||
    (s.powerLawPost2013Fit !== null && !isFiniteOlsFit(s.powerLawPost2013Fit)) ||
    (s.cycleLowsBlockFit !== null && !isFiniteOlsFit(s.cycleLowsBlockFit)) ||
    (s.logLogPeakFit !== null && !isFiniteOlsFit(s.logLogPeakFit)) ||
    typeof s.troughMultiplier !== "number" ||
    !Number.isFinite(s.troughMultiplier) ||
    s.troughMultiplier <= 0
  ) {
    return false;
  }

  if (
    !isValidEwmaHistory(s.powerLawResidualHistory) ||
    !isValidEwmaHistory(s.mvrvHistory) ||
    !isValidEwmaHistory(s.sma200wHistory) ||
    !isValidEwmaHistory(s.macroYoyHistory) ||
    !isValidEwmaHistory(s.macroNegNfciHistory) ||
    !isValidEwmaHistory(s.fundingHistory) ||
    !isValidEwmaHistory(s.btcGoldZScoreHistory) ||
    !isFiniteNumberArray(s.tail200dPrices, { positiveOnly: true, nonEmpty: true }) ||
    !isFiniteNumberArray(s.tail200wPrices, { positiveOnly: true, nonEmpty: true }) ||
    !isFiniteNumberArray(s.fundingTailDailyRates, { allowNull: true }) ||
    !isFiniteNumberArray(s.btcGoldTailLogRatios, { nonEmpty: true }) ||
    !isValidCrossAnchor(s.btcGoldLastCross) ||
    !isValidPrevClose(s.btcGoldPrevClose) ||
    !isValidCrossAnchor(s.btcGoldPriorLastCross) ||
    !isValidPrevClose(s.btcGoldPriorPrevClose)
  ) {
    return false;
  }

  if (!s.latestMinerFloor || typeof s.latestMinerFloor !== "object") {
    return false;
  }
  const mf = s.latestMinerFloor as Record<string, unknown>;
  const validHashRateEh =
    mf.hashRateEh === null ||
    (typeof mf.hashRateEh === "number" &&
      Number.isFinite(mf.hashRateEh) &&
      mf.hashRateEh >= 0);
  if (
    !isIsoDateString(mf.asOfDate) ||
    !isNullablePositiveFinite(mf.elecFloor) ||
    !isNullablePositiveFinite(mf.prodCost) ||
    !validHashRateEh ||
    !isNullablePositiveFinite(mf.fleetEfficiencyJPerTh)
  ) {
    return false;
  }

  if (
    !isFiniteNumberArray(s.puellTail365IssuanceUsd, {
      positiveOnly: true,
      allowNull: true,
      nonEmpty: true,
    })
  ) {
    return false;
  }

  return (
    isIsoDateString(s.cycleAthDate) &&
    typeof s.cycleAthPrice === "number" &&
    Number.isFinite(s.cycleAthPrice) &&
    s.cycleAthPrice > 0
  );
}

function parseTimestampMs(ts: string | undefined): number {
  if (!ts) return Number.NaN;
  return Date.parse(ts);
}

const SUSTAINED_LIVE_OUTAGE_THRESHOLD = 3;
const SUSTAINED_LIVE_OUTAGE_MS = 15 * 60_000;

export interface LiveHealthState {
  consecutiveOutages: number;
  firstOutageAt: ISOTimestamp | null;
  lastFailureAt: ISOTimestamp | null;
  lastSuccessAt: ISOTimestamp | null;
  lastError: string | null;
  consecutiveSpotFailures?: number;
  firstSpotFailureAt?: ISOTimestamp | null;
  consecutiveBlockFailures?: number;
  firstBlockFailureAt?: ISOTimestamp | null;
  consecutiveGoldFailures?: number;
  firstGoldFailureAt?: ISOTimestamp | null;
}

function isSustainedFailure(
  count: number,
  firstAt: ISOTimestamp | null,
  nowMs: number,
): boolean {
  if (count >= SUSTAINED_LIVE_OUTAGE_THRESHOLD) return true;
  if (count <= 0 || !firstAt) return false;
  const firstMs = parseTimestampMs(firstAt);
  return (
    Number.isFinite(firstMs) &&
    Number.isFinite(nowMs) &&
    nowMs - firstMs >= SUSTAINED_LIVE_OUTAGE_MS
  );
}

export async function runLiveWorker(
  options: WorkerRunOptions,
  deps: {
    vendorDeps?: VendorDeps;
    env?: VendorEnvConfig;
    seedDir?: string;
    siteDir?: string;
    nowIso?: string;
  } = {},
): Promise<{
  status: "updated" | "preserved-on-outage" | "sustained-outage";
  spotPriceUsd: number;
  spotSource: string;
  compositeScore: number;
  zoneLabel: string;
  degraded: boolean;
  degradedReason?: string;
}> {
  return withLockfile(options.stateDir, "live", async () => {
    const generatedAt = deps.nowIso ?? new Date().toISOString();
    const liveDate: ISODate = generatedAt.slice(0, 10);
    const snapshotPath = resolve(options.stateDir, "daily-snapshot.json");
    const rowsCachePath = resolve(options.stateDir, "daily-rows.json");
    const healthPath = resolve(options.stateDir, "live-health.json");
    const rawSnapshot = readJsonIfExists<unknown>(snapshotPath);

    let snapshot: DailySnapshotState;
    let rebuiltModels: ModelsDocument | null = null;
    if (isValidDailySnapshot(rawSnapshot)) {
      snapshot = rawSnapshot;
    } else {
      const seed = loadSeedDataset(deps.seedDir);
      const cachedRows = options.seedOnly
        ? null
        : readJsonIfExists<unknown>(rowsCachePath);
      if (isValidPersistedDailyRows(cachedRows, seed)) {
        if (rawSnapshot !== null) {
          console.warn(
            "[live] daily-snapshot.json version mismatch or malformed; rebuilding from state/daily-rows.json.",
          );
        }
        const built = buildDailyArtifacts(
          cachedRows.btc,
          cachedRows.gold,
          cachedRows.macro,
          cachedRows.funding,
          generatedAt,
        );
        snapshot = built.snapshot;
        rebuiltModels = built.models;
      } else {
        if (rawSnapshot !== null) {
          console.warn(
            "[live] daily-snapshot.json version mismatch or malformed; rebuilding from seed dataset.",
          );
        }
        const built = buildDailyArtifacts(
          seed.btc,
          seed.gold,
          seed.macro,
          seed.funding,
          generatedAt,
        );
        snapshot = built.snapshot;
        rebuiltModels = built.models;
      }
      writeAtomicJson(snapshotPath, snapshot);
    }

    const livePath = resolve(options.dataDir, "live.json");
    const summaryPath = resolve(options.dataDir, "summary.json");
    const modelsPath = resolve(options.dataDir, "models.json");
    const siteDir =
      deps.siteDir ?? process.env.SITE_DIR ?? resolve(options.dataDir, "..");
    const llmsPath = resolve(siteDir, "llms.txt");

    const resolveModelsForLlms = (): ModelsDocument => {
      const rawModels = readJsonIfExists<unknown>(modelsPath);
      if (isUsableModelsDocument(rawModels)) return rawModels;
      if (rebuiltModels) return rebuiltModels;
      const seed = loadSeedDataset(deps.seedDir);
      const cachedRows = options.seedOnly
        ? null
        : readJsonIfExists<unknown>(rowsCachePath);
      const built = isValidPersistedDailyRows(cachedRows, seed)
        ? buildDailyArtifacts(
            cachedRows.btc,
            cachedRows.gold,
            cachedRows.macro,
            cachedRows.funding,
            generatedAt,
          )
        : buildDailyArtifacts(
            seed.btc,
            seed.gold,
            seed.macro,
            seed.funding,
            generatedAt,
          );
      rebuiltModels = built.models;
      return built.models;
    };

    const rawExistingLive = options.seedOnly
      ? null
      : readJsonIfExists<unknown>(livePath);
    const existingLive = isUsableLiveDocument(rawExistingLive)
      ? rawExistingLive
      : null;

    const env: VendorEnvConfig = deps.env ?? {
      coinGeckoApiKey: process.env.COINGECKO_API_KEY,
      coinMetricsBaseUrl: process.env.COINMETRICS_BASE_URL,
      goldQuoteUrl: process.env.GOLD_QUOTE_URL,
      goldQuoteApiKey: process.env.GOLD_QUOTE_API_KEY,
    };
    const hasGoldQuoteUrl = Boolean(env.goldQuoteUrl?.trim());

    const vendorDeps: VendorDeps = {
      ...deps.vendorDeps,
      ...(deps.nowIso && !deps.vendorDeps?.nowIso
        ? { nowIso: deps.nowIso }
        : {}),
    };

    let spotRes: Awaited<ReturnType<typeof fetchLiveBtcSpot>> | null = null;
    let blockRes: Awaited<ReturnType<typeof fetchMempoolBlockHeight>> | null =
      null;
    let goldRes: Awaited<ReturnType<typeof fetchLiveGoldQuote>> = null;
    let fundingRes: Awaited<ReturnType<typeof fetchLiveFundingRate>> | null =
      null;
    let spotFailed = false;
    let blockFailed = false;
    let goldFailed = false;
    const failureReasons: string[] = [];
    let degraded = false;
    let degradedReason: string | undefined;

    if (!options.seedOnly) {
      const [s, b, g, f] = await Promise.all([
        fetchLiveBtcSpot(env, vendorDeps).catch((err) => {
          spotFailed = true;
          const msg = err instanceof Error ? err.message : String(err);
          failureReasons.push(`spot: ${msg}`);
          console.warn(`[live] BTC spot failover exhausted: ${msg}`);
          return null;
        }),
        fetchMempoolBlockHeight(vendorDeps).catch((err) => {
          blockFailed = true;
          const msg = err instanceof Error ? err.message : String(err);
          failureReasons.push(`blockHeight: ${msg}`);
          console.warn(`[live] mempool.space height failed: ${msg}`);
          return null;
        }),
        fetchLiveGoldQuote(env, vendorDeps).catch((err) => {
          goldFailed = true;
          const msg = err instanceof Error ? err.message : String(err);
          failureReasons.push(`gold: ${msg}`);
          console.warn(`[live] GOLD_QUOTE_URL failed: ${msg}`);
          return null;
        }),
        fetchLiveFundingRate(vendorDeps).catch(() => null),
      ]);
      spotRes = s;
      blockRes = b;
      goldRes = g;
      fundingRes = f;

      const priorHealth = readJsonIfExists<LiveHealthState>(healthPath);
      const nowMs = parseTimestampMs(generatedAt);

      const consecutiveSpotFailures = spotFailed
        ? (priorHealth?.consecutiveSpotFailures ?? 0) + 1
        : 0;
      const firstSpotFailureAt = spotFailed
        ? (priorHealth?.firstSpotFailureAt ?? generatedAt)
        : null;
      const consecutiveBlockFailures = blockFailed
        ? (priorHealth?.consecutiveBlockFailures ?? 0) + 1
        : 0;
      const firstBlockFailureAt = blockFailed
        ? (priorHealth?.firstBlockFailureAt ?? generatedAt)
        : null;
      const consecutiveGoldFailures =
        hasGoldQuoteUrl && goldFailed
          ? (priorHealth?.consecutiveGoldFailures ?? 0) + 1
          : 0;
      const firstGoldFailureAt =
        hasGoldQuoteUrl && goldFailed
          ? (priorHealth?.firstGoldFailureAt ?? generatedAt)
          : null;

      const goldAttempted = hasGoldQuoteUrl;
      const allAttemptedFailed =
        spotFailed && blockFailed && (!goldAttempted || goldFailed);
      if (allAttemptedFailed && existingLive && existsSync(summaryPath)) {
        const consecutiveOutages = (priorHealth?.consecutiveOutages ?? 0) + 1;
        const firstOutageAt = priorHealth?.firstOutageAt ?? generatedAt;
        const isSustained = isSustainedFailure(
          consecutiveOutages,
          firstOutageAt,
          nowMs,
        );

        writeAtomicJson(healthPath, {
          consecutiveOutages,
          firstOutageAt,
          lastFailureAt: generatedAt,
          lastSuccessAt: priorHealth?.lastSuccessAt ?? null,
          lastError: failureReasons.join("; ") || "All live vendors failed",
          consecutiveSpotFailures,
          firstSpotFailureAt,
          consecutiveBlockFailures,
          firstBlockFailureAt,
          consecutiveGoldFailures,
          firstGoldFailureAt,
        } satisfies LiveHealthState);

        if (!isSustained) {
          console.warn(
            "[live] All live vendors failed; preserving existing live.json and summary.json untouched.",
          );
          return {
            status: "preserved-on-outage",
            spotPriceUsd: existingLive.spot.priceUsd,
            spotSource: existingLive.spot.source,
            compositeScore: existingLive.composite.score,
            zoneLabel: existingLive.composite.zoneLabel,
            degraded: false,
          };
        }

        const staleLive: LiveDocument = {
          ...existingLive,
          generatedAt,
          spot: {
            ...existingLive.spot,
            stale: true,
          },
          blockHeight: {
            ...existingLive.blockHeight,
            stale: true,
          },
          gold: {
            ...existingLive.gold,
            filled: existingLive.gold.sourceDate !== liveDate,
            stale:
              hasGoldQuoteUrl ||
              diffDays(liveDate, existingLive.gold.sourceDate) > 10 ||
              existingLive.gold.stale,
          },
        };
        writeAtomicFileWithGzip(livePath, JSON.stringify(staleLive));

        const existingSummary = readJsonIfExists<SummaryDocument>(summaryPath);
        if (existingSummary && existingSummary.schemaVersion === 3) {
          writeAtomicFileWithGzip(
            summaryPath,
            JSON.stringify({
              ...existingSummary,
              generatedAt,
            } satisfies SummaryDocument),
          );
        }

        const modelsForLlms = resolveModelsForLlms();
        const staleLlmsTxt = formatLlmsTxt({
          asOfDate: staleLive.asOf.btcSpot.slice(0, 10),
          generatedAt,
          live: staleLive,
          models: modelsForLlms,
        });
        writeAtomicFileWithGzip(llmsPath, staleLlmsTxt);

        const outageReason =
          failureReasons.join("; ") ||
          `All live vendors failed (${consecutiveOutages} consecutive ticks)`;
        console.error(
          JSON.stringify({
            level: "error",
            worker: "live",
            event: "sustained-vendor-outage",
            consecutiveOutages,
            firstOutageAt,
            generatedAt,
            errors: failureReasons,
          }),
        );
        return {
          status: "sustained-outage",
          spotPriceUsd: staleLive.spot.priceUsd,
          spotSource: staleLive.spot.source,
          compositeScore: staleLive.composite.score,
          zoneLabel: staleLive.composite.zoneLabel,
          degraded: true,
          degradedReason: outageReason,
        };
      }

      const anyFailed = spotFailed || blockFailed || (hasGoldQuoteUrl && goldFailed);
      const sustainedFeeds: string[] = [];
      if (isSustainedFailure(consecutiveSpotFailures, firstSpotFailureAt, nowMs)) {
        sustainedFeeds.push(`spot (${consecutiveSpotFailures}x)`);
      }
      if (isSustainedFailure(consecutiveBlockFailures, firstBlockFailureAt, nowMs)) {
        sustainedFeeds.push(`blockHeight (${consecutiveBlockFailures}x)`);
      }
      if (isSustainedFailure(consecutiveGoldFailures, firstGoldFailureAt, nowMs)) {
        sustainedFeeds.push(`gold (${consecutiveGoldFailures}x)`);
      }

      const shouldWriteHealth =
        !priorHealth ||
        anyFailed ||
        priorHealth.consecutiveOutages > 0 ||
        (priorHealth.consecutiveSpotFailures ?? 0) > 0 ||
        (priorHealth.consecutiveBlockFailures ?? 0) > 0 ||
        (priorHealth.consecutiveGoldFailures ?? 0) > 0;
      if (shouldWriteHealth) {
        writeAtomicJson(healthPath, {
          consecutiveOutages: 0,
          firstOutageAt: null,
          lastFailureAt: anyFailed
            ? generatedAt
            : (priorHealth?.lastFailureAt ?? null),
          lastSuccessAt: generatedAt,
          lastError: anyFailed ? failureReasons.join("; ") : null,
          consecutiveSpotFailures,
          firstSpotFailureAt,
          consecutiveBlockFailures,
          firstBlockFailureAt,
          consecutiveGoldFailures,
          firstGoldFailureAt,
        } satisfies LiveHealthState);
      }

      if (sustainedFeeds.length > 0) {
        degraded = true;
        degradedReason = `Sustained live vendor failure: ${sustainedFeeds.join(", ")}`;
        console.error(
          JSON.stringify({
            level: "error",
            worker: "live",
            event: "sustained-partial-outage",
            sustainedFeeds,
            consecutiveSpotFailures,
            consecutiveBlockFailures,
            consecutiveGoldFailures,
            generatedAt,
            errors: failureReasons,
          }),
        );
      }
    }

    const snapshotSpotMs = parseTimestampMs(snapshot.onchainDailyAsOf);
    const existingSpotMs = parseTimestampMs(existingLive?.asOf.btcSpot);
    const useExistingSpot =
      existingLive !== null &&
      Number.isFinite(existingSpotMs) &&
      (!Number.isFinite(snapshotSpotMs) || existingSpotMs > snapshotSpotMs);

    const snapshotChange24h =
      snapshot.prevDayPriceUsd > 0
        ? ((snapshot.latestBtc.priceUsd / snapshot.prevDayPriceUsd) - 1) * 100
        : null;

    const spotPriceUsd = spotRes
      ? spotRes.priceUsd
      : useExistingSpot
        ? existingLive.spot.priceUsd
        : snapshot.latestBtc.priceUsd;
    const change24hPct = spotRes
      ? spotRes.change24hPct
      : useExistingSpot
        ? existingLive.spot.change24hPct
        : snapshotChange24h;
    const spotSource = spotRes
      ? spotRes.source
      : useExistingSpot
        ? existingLive.spot.source
        : "seed-daily";
    const spotAsOf = spotRes
      ? spotRes.asOf
      : useExistingSpot
        ? existingLive.asOf.btcSpot
        : snapshot.onchainDailyAsOf;

    const existingBlockMs = parseTimestampMs(existingLive?.asOf.blockHeight);
    const useExistingBlock =
      existingLive !== null &&
      (existingLive.blockHeight.height > snapshot.latestBtc.blockHeight ||
        (existingLive.blockHeight.height === snapshot.latestBtc.blockHeight &&
          Number.isFinite(existingBlockMs) &&
          (!Number.isFinite(snapshotSpotMs) || existingBlockMs > snapshotSpotMs)));

    const minKnownBlockHeight = Math.max(
      snapshot.latestBtc.blockHeight,
      useExistingBlock ? existingLive.blockHeight.height : 0,
    );
    const blockHeight = blockRes
      ? Math.max(minKnownBlockHeight, blockRes.height)
      : useExistingBlock
        ? existingLive.blockHeight.height
        : snapshot.latestBtc.blockHeight;
    const blockHeightSource = blockRes
      ? blockRes.source
      : useExistingBlock
        ? existingLive.blockHeight.source
        : "seed-daily";
    const blockHeightAsOf = blockRes
      ? blockRes.asOf
      : useExistingBlock
        ? existingLive.asOf.blockHeight
        : snapshot.onchainDailyAsOf;

    const snapshotGoldAsOf = `${snapshot.latestGold.sourceDate}${COMEX_GOLD_SETTLEMENT_UTC_SUFFIX}`;
    const snapshotGoldMs = parseTimestampMs(snapshotGoldAsOf);
    const existingGoldMs = parseTimestampMs(existingLive?.asOf.gold);
    const useExistingGold =
      existingLive !== null &&
      (existingLive.gold.sourceDate > snapshot.latestGold.sourceDate ||
        (existingLive.gold.sourceDate === snapshot.latestGold.sourceDate &&
          Number.isFinite(existingGoldMs) &&
          (!Number.isFinite(snapshotGoldMs) || existingGoldMs > snapshotGoldMs)));

    const goldPriceUsd = goldRes
      ? goldRes.priceUsd
      : useExistingGold
        ? existingLive.gold.priceUsd
        : snapshot.latestGold.closeUsd;
    const goldSourceDate = goldRes
      ? goldRes.sourceDate
      : useExistingGold
        ? existingLive.gold.sourceDate
        : snapshot.latestGold.sourceDate;
    const goldFilled = goldSourceDate !== liveDate;
    const goldSource = goldRes
      ? goldRes.source
      : useExistingGold
        ? existingLive.gold.source
        : "comex-gc-f";
    const goldAsOf = goldRes
      ? goldRes.asOf
      : useExistingGold
        ? existingLive.asOf.gold
        : snapshotGoldAsOf;

    const goldStale =
      !options.seedOnly &&
      (diffDays(liveDate, goldSourceDate) > 10 ||
        (hasGoldQuoteUrl && goldRes === null));

    const inputs: LiveTelemetryInputs = {
      spotPriceUsd,
      change24hPct,
      spotSource,
      spotStale: !options.seedOnly && spotRes === null,
      spotAsOf,

      blockHeight,
      blockHeightSource,
      blockHeightStale: !options.seedOnly && blockRes === null,
      blockHeightAsOf,

      goldPriceUsd,
      goldFilled,
      goldSourceDate,
      goldSource,
      goldStale,
      goldAsOf,

      ...(fundingRes
        ? {
            fundingAnnualizedPct: fundingRes.annualizedPct,
            fundingSource: fundingRes.source,
            fundingAsOf: fundingRes.asOf,
          }
        : {}),
    };

    const { live, summary } = computeLiveDocuments(
      snapshot,
      inputs,
      generatedAt,
    );

    writeAtomicFileWithGzip(livePath, JSON.stringify(live));
    writeAtomicFileWithGzip(summaryPath, JSON.stringify(summary));

    const modelsForLlms = resolveModelsForLlms();
    const llmsTxt = formatLlmsTxt({
      asOfDate: live.asOf.btcSpot.slice(0, 10),
      generatedAt,
      live,
      models: modelsForLlms,
    });
    writeAtomicFileWithGzip(llmsPath, llmsTxt);

    return {
      status: "updated",
      spotPriceUsd: live.spot.priceUsd,
      spotSource: live.spot.source,
      compositeScore: live.composite.score,
      zoneLabel: live.composite.zoneLabel,
      degraded,
      ...(degradedReason ? { degradedReason } : {}),
    };
  });
}
