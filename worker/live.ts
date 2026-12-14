import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  buildLiveSignalReadings,
  computeCompositeScore,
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
import {
  evaluateLogLogPeak,
  scoreLogLogPeaks,
} from "../shared/models/log-log-peaks.ts";
import { scoreMvrv } from "../shared/models/onchain.ts";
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
}

export function computeLiveDocuments(
  snapshot: DailySnapshotState,
  inputs: LiveTelemetryInputs,
  generatedAt: ISOTimestamp = new Date().toISOString(),
): { live: LiveDocument; summary: SummaryDocument } {
  // Align date-based model evaluation with the spot quote's UTC date (`asOf.btcSpot`)
  // so worker and frontend evaluate Power Law, Log-Log Peaks, and Cycle Phase on the exact same date.
  const spotDateCandidate = inputs.spotAsOf.slice(0, 10);
  const liveDate: ISODate = isIsoDateString(spotDateCandidate)
    ? spotDateCandidate
    : generatedAt.slice(0, 10);
  const isSameDay = liveDate <= snapshot.asOfDate;

  // 1. Power Law
  const pl = scoreLivePowerLaw(
    inputs.spotPriceUsd,
    liveDate,
    snapshot.powerLawFit,
    snapshot.powerLawSortedResiduals,
    {
      replaceLast: isSameDay,
      replacedResidual: snapshot.latestPowerLawResidual,
    },
  );

  // 2. Cycle Lows (strictly causal: evaluate only when >= 2 confirmed bear-low anchors exist)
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

  // 3. Diminishing-Return Log-Log (strictly causal: evaluate only when >= 2 confirmed peak anchors exist)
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

  // 4. Realized Price & MVRV Ratio (using latest daily realizedPrice denominator)
  const realizedPrice = snapshot.latestBtc.realizedPrice;
  const liveMvrv =
    realizedPrice !== null && realizedPrice > 0
      ? inputs.spotPriceUsd / realizedPrice
      : snapshot.latestBtc.mvrv;
  const mvrvScore = scoreMvrv(liveMvrv);

  // 5. 200W SMA & Mayer Multiple
  const tech = scoreLiveTechnical(
    inputs.spotPriceUsd,
    snapshot.tail200dPrices,
    snapshot.tail200wPrices,
    snapshot.sortedMayerHistory,
    snapshot.sortedSma200wHistory,
    {
      replaceLast: isSameDay,
      replacedMayer: snapshot.latestMayerMultiple,
      replacedSma200wRatio: snapshot.latestSma200wRatio,
    },
  );

  // 6. BTC / Gold 52w Z-Score + Gold-Move Decomposition Guard
  const bg = scoreLiveBtcGold(
    inputs.spotPriceUsd,
    inputs.goldPriceUsd,
    snapshot.btcGoldTailRatios,
    snapshot.btcGoldLastDownCross,
    snapshot.btcGoldPrevClose,
    {
      replaceLast: isSameDay,
      priorAnchor: snapshot.btcGoldPriorLastDownCross,
      priorPrevClose: snapshot.btcGoldPriorPrevClose,
    },
  );

  const signalScores = {
    "power-law": pl.score,
    "cycle-lows": clScore,
    "log-log-peaks": llScore,
    "onchain-mvrv": mvrvScore,
    "technical-sma": tech.score,
    "btc-gold": bg.score,
  };

  const composite = computeCompositeScore(signalScores, {
    goldDriven: bg.goldDriven,
  });

  const signals = buildLiveSignalReadings({
    scores: signalScores,
    effectiveWeights: composite.effectiveWeights,
    powerLaw: { fairValue: pl.fairValue, gapPct: pl.gapPct },
    cycleLows: { floor: clFloor, gapPct: clGapPct },
    logLogPeaks: { peak: llPeak, gapPct: llGapPct },
    mvrv: { mvrv: liveMvrv, realizedPrice },
    technical: {
      sma200w: tech.sma200w,
      sma200wRatio: tech.sma200wRatio,
      mayerMultiple: tech.mayerMultiple,
    },
    btcGold: {
      goldPriceUsd: inputs.goldPriceUsd,
      zScore: bg.zScore,
      ratio: bg.ratio,
      goldDriven: bg.goldDriven,
      goldShare: bg.goldShare,
      btcLegPct: bg.btcLegPct,
      goldLegPct: bg.goldLegPct,
    },
  });

  // Cycle Phase state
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
  };

  const live: LiveDocument = {
    schemaVersion: 2,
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
      newCashPosture: composite.zone.newCashPosture,
      heldCoinsPosture: composite.zone.heldCoinsPosture,
      consensus: composite.consensus,
    },
    signals,
    cyclePhase,
  };

  const summary: SummaryDocument = {
    schemaVersion: 2,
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
    consensusSummary: live.composite.consensus.summary,
    signals: signals.map((s) => ({
      id: s.id,
      score: s.score,
      stance: s.stance,
      gapPct: s.gapPct,
      ...(s.goldDriven ? { goldDriven: true } : {}),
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
  options: { positiveOnly?: boolean; nonEmpty?: boolean } = {},
): boolean {
  if (!Array.isArray(value)) return false;
  if (options.nonEmpty && value.length === 0) return false;
  for (let i = 0; i < value.length; i += 1) {
    const n = value[i];
    if (typeof n !== "number" || !Number.isFinite(n)) return false;
    if (options.positiveOnly && n <= 0) return false;
  }
  return true;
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
  if (!isIsoDateString(s.asOfDate)) {
    return false;
  }
  if (
    typeof s.onchainDailyAsOf !== "string" ||
    !Number.isFinite(Date.parse(s.onchainDailyAsOf))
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

  if (
    typeof s.prevDayPriceUsd !== "number" ||
    !Number.isFinite(s.prevDayPriceUsd) ||
    s.prevDayPriceUsd <= 0
  ) {
    return false;
  }

  if (
    !isFiniteOlsFit(s.powerLawFit) ||
    (s.cycleLowsBlockFit !== null && !isFiniteOlsFit(s.cycleLowsBlockFit)) ||
    (s.logLogPeakFit !== null && !isFiniteOlsFit(s.logLogPeakFit)) ||
    typeof s.troughMultiplier !== "number" ||
    !Number.isFinite(s.troughMultiplier) ||
    s.troughMultiplier <= 0
  ) {
    return false;
  }

  if (
    !isFiniteNumberArray(s.powerLawSortedResiduals, { nonEmpty: true }) ||
    typeof s.latestPowerLawResidual !== "number" ||
    !Number.isFinite(s.latestPowerLawResidual) ||
    !isFiniteNumberArray(s.tail200dPrices, { positiveOnly: true, nonEmpty: true }) ||
    !isFiniteNumberArray(s.tail200wPrices, { positiveOnly: true, nonEmpty: true }) ||
    !isFiniteNumberArray(s.sortedMayerHistory, { positiveOnly: true }) ||
    !isFiniteNumberArray(s.sortedSma200wHistory, { positiveOnly: true }) ||
    !isNullablePositiveFinite(s.latestMayerMultiple) ||
    !isNullablePositiveFinite(s.latestSma200wRatio) ||
    !isFiniteNumberArray(s.btcGoldTailRatios, { positiveOnly: true, nonEmpty: true }) ||
    !isValidCrossAnchor(s.btcGoldLastDownCross) ||
    !isValidPrevClose(s.btcGoldPrevClose) ||
    !isValidCrossAnchor(s.btcGoldPriorLastDownCross) ||
    !isValidPrevClose(s.btcGoldPriorPrevClose)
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
        const built = buildDailyArtifacts(seed.btc, seed.gold, generatedAt);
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
        ? buildDailyArtifacts(cachedRows.btc, cachedRows.gold, generatedAt)
        : buildDailyArtifacts(seed.btc, seed.gold, generatedAt);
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
    let spotFailed = false;
    let blockFailed = false;
    let goldFailed = false;
    const failureReasons: string[] = [];
    let degraded = false;
    let degradedReason: string | undefined;

    if (!options.seedOnly) {
      const [s, b, g] = await Promise.all([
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
      ]);
      spotRes = s;
      blockRes = b;
      goldRes = g;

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

      // Full vendor outage guard: preserve existing valid live.json/summary.json on brief blips,
      // but explicitly mark stale=true and report sustained-outage once outages persist.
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
        if (existingSummary && existingSummary.schemaVersion === 2) {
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

      // Track per-subsystem failure streaks even when another live vendor succeeded so
      // sustained spot/block/gold outages never silently clear health state.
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

    // Spot fallback: prefer whichever of existingLive vs snapshot has newer asOf.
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

    // Block height fallback: enforce monotonic Math.max against snapshot.latestBtc.
    const existingBlockMs = parseTimestampMs(existingLive?.asOf.blockHeight);
    const useExistingBlock =
      existingLive !== null &&
      (existingLive.blockHeight.height > snapshot.latestBtc.blockHeight ||
        (existingLive.blockHeight.height === snapshot.latestBtc.blockHeight &&
          Number.isFinite(existingBlockMs) &&
          (!Number.isFinite(snapshotSpotMs) || existingBlockMs > snapshotSpotMs)));

    const blockHeight = blockRes
      ? blockRes.height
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

    // Gold fallback: prefer newer sourceDate (never freeze on an older gold date),
    // keeping price, sourceDate, source, and asOf coupled to the winning source.
    // Daily COMEX closes use the canonical 21:00 UTC settlement suffix.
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
    // Honest carry-forward flag: gold is filled whenever sourceDate lags the current UTC date
    // (e.g. weekends, market holidays, or prior-day COMEX settlement).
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
    };

    const { live, summary } = computeLiveDocuments(
      snapshot,
      inputs,
      generatedAt,
    );

    writeAtomicFileWithGzip(livePath, JSON.stringify(live));
    writeAtomicFileWithGzip(summaryPath, JSON.stringify(summary));

    // Refresh /llms.txt on every live run using cached models.json structural benchmarks
    // (rebuilding from state/daily-rows.json or seed if models.json is missing/corrupt)
    // so /llms.txt stays strictly in sync with live.json & summary.json.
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
