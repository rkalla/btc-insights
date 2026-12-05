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
  type SummaryDocument,
} from "../shared/types.ts";
import {
  DAILY_SNAPSHOT_VERSION,
  buildDailyArtifacts,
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
  const liveDate: ISODate = generatedAt.slice(0, 10);

  // 1. Power Law
  const pl = scoreLivePowerLaw(
    inputs.spotPriceUsd,
    liveDate,
    snapshot.powerLawFit,
    snapshot.powerLawSortedResiduals,
  );

  // 2. Cycle Lows
  const clFloor = evaluateCycleLowsFloor(
    snapshot.cycleLowsBlockFit,
    inputs.blockHeight,
  );
  const clScore = scoreCycleLows(inputs.spotPriceUsd, clFloor);
  const clGapPct = ((inputs.spotPriceUsd / clFloor) - 1) * 100;

  // 3. Diminishing-Return Log-Log
  const llPeak = evaluateLogLogPeak(snapshot.logLogPeakFit, liveDate);
  const llTrough = llPeak * snapshot.troughMultiplier;
  const llScore = scoreLogLogPeaks(inputs.spotPriceUsd, llPeak, llTrough);
  const llGapPct = ((inputs.spotPriceUsd / llPeak) - 1) * 100;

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
  );

  // 6. BTC / Gold 52w Z-Score + Gold-Move Decomposition Guard
  const bg = scoreLiveBtcGold(
    inputs.spotPriceUsd,
    inputs.goldPriceUsd,
    snapshot.btcGoldTailRatios,
    snapshot.btcGoldLastDownCross,
    snapshot.btcGoldPrevClose,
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
    !isFiniteOlsFit(s.cycleLowsBlockFit) ||
    !isFiniteOlsFit(s.logLogPeakFit) ||
    typeof s.troughMultiplier !== "number" ||
    !Number.isFinite(s.troughMultiplier) ||
    s.troughMultiplier <= 0
  ) {
    return false;
  }

  if (
    !isFiniteNumberArray(s.powerLawSortedResiduals, { nonEmpty: true }) ||
    !isFiniteNumberArray(s.tail200dPrices, { positiveOnly: true, nonEmpty: true }) ||
    !isFiniteNumberArray(s.tail200wPrices, { positiveOnly: true, nonEmpty: true }) ||
    !isFiniteNumberArray(s.sortedMayerHistory, { positiveOnly: true }) ||
    !isFiniteNumberArray(s.sortedSma200wHistory, { positiveOnly: true }) ||
    !isFiniteNumberArray(s.btcGoldTailRatios, { positiveOnly: true, nonEmpty: true }) ||
    !isValidCrossAnchor(s.btcGoldLastDownCross) ||
    !isValidPrevClose(s.btcGoldPrevClose)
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

function isUsableLiveDocument(value: unknown): value is LiveDocument {
  if (!value || typeof value !== "object") return false;
  const d = value as Record<string, unknown>;
  const spot = d.spot as Record<string, unknown> | undefined;
  const blockHeight = d.blockHeight as Record<string, unknown> | undefined;
  const gold = d.gold as Record<string, unknown> | undefined;
  const asOf = d.asOf as Record<string, unknown> | undefined;
  return (
    d.schemaVersion === 2 &&
    Boolean(spot && typeof spot.priceUsd === "number" && Number.isFinite(spot.priceUsd) && spot.priceUsd > 0) &&
    Boolean(blockHeight && typeof blockHeight.height === "number" && Number.isFinite(blockHeight.height) && blockHeight.height > 0) &&
    Boolean(gold && typeof gold.priceUsd === "number" && Number.isFinite(gold.priceUsd) && gold.priceUsd > 0 && typeof gold.sourceDate === "string") &&
    Boolean(asOf && typeof asOf.btcSpot === "string" && typeof asOf.blockHeight === "string" && typeof asOf.gold === "string")
  );
}

export async function runLiveWorker(
  options: WorkerRunOptions,
  deps: {
    vendorDeps?: VendorDeps;
    env?: VendorEnvConfig;
    seedDir?: string;
    nowIso?: string;
  } = {},
): Promise<{
  status: "updated" | "preserved-on-outage";
  spotPriceUsd: number;
  spotSource: string;
  compositeScore: number;
  zoneLabel: string;
}> {
  return withLockfile(options.stateDir, "live", async () => {
    const generatedAt = deps.nowIso ?? new Date().toISOString();
    const liveDate: ISODate = generatedAt.slice(0, 10);
    const snapshotPath = resolve(options.stateDir, "daily-snapshot.json");
    const rawSnapshot = readJsonIfExists<unknown>(snapshotPath);

    let snapshot: DailySnapshotState;
    if (isValidDailySnapshot(rawSnapshot)) {
      snapshot = rawSnapshot;
    } else {
      if (rawSnapshot !== null) {
        console.warn(
          "[live] daily-snapshot.json version mismatch or malformed; rebuilding from seed dataset.",
        );
      }
      const seed = loadSeedDataset(deps.seedDir);
      const built = buildDailyArtifacts(seed.btc, seed.gold, generatedAt);
      snapshot = built.snapshot;
      writeAtomicJson(snapshotPath, snapshot);
    }

    const livePath = resolve(options.dataDir, "live.json");
    const summaryPath = resolve(options.dataDir, "summary.json");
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

    if (!options.seedOnly) {
      const [s, b, g] = await Promise.all([
        fetchLiveBtcSpot(env, vendorDeps).catch((err) => {
          spotFailed = true;
          console.warn(
            `[live] BTC spot failover exhausted: ${err instanceof Error ? err.message : String(err)}`,
          );
          return null;
        }),
        fetchMempoolBlockHeight(vendorDeps).catch((err) => {
          blockFailed = true;
          console.warn(
            `[live] mempool.space height failed: ${err instanceof Error ? err.message : String(err)}`,
          );
          return null;
        }),
        fetchLiveGoldQuote(env, vendorDeps).catch((err) => {
          goldFailed = true;
          console.warn(
            `[live] GOLD_QUOTE_URL failed: ${err instanceof Error ? err.message : String(err)}`,
          );
          return null;
        }),
      ]);
      spotRes = s;
      blockRes = b;
      goldRes = g;

      // Full vendor outage guard: preserve existing valid live.json/summary.json untouched.
      const goldAttempted = hasGoldQuoteUrl;
      const allAttemptedFailed =
        spotFailed && blockFailed && (!goldAttempted || goldFailed);
      if (allAttemptedFailed && existingLive && existsSync(summaryPath)) {
        console.warn(
          "[live] All live vendors failed; preserving existing live.json and summary.json untouched.",
        );
        return {
          status: "preserved-on-outage",
          spotPriceUsd: existingLive.spot.priceUsd,
          spotSource: existingLive.spot.source,
          compositeScore: existingLive.composite.score,
          zoneLabel: existingLive.composite.zoneLabel,
        };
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
    // keeping price, filled, sourceDate, source, and asOf coupled to the winning source.
    const snapshotGoldAsOf = `${snapshot.latestGold.sourceDate}T21:00:00.000Z`;
    const snapshotGoldMs = parseTimestampMs(snapshotGoldAsOf);
    const existingGoldMs = parseTimestampMs(existingLive?.asOf.gold);
    const useExistingGold =
      existingLive !== null &&
      (existingLive.gold.sourceDate > snapshot.latestGold.sourceDate ||
        (existingLive.gold.sourceDate === snapshot.latestGold.sourceDate &&
          !(existingLive.gold.filled && !snapshot.latestGold.filled) &&
          Number.isFinite(existingGoldMs) &&
          (!Number.isFinite(snapshotGoldMs) || existingGoldMs > snapshotGoldMs)));

    const goldPriceUsd = goldRes
      ? goldRes.priceUsd
      : useExistingGold
        ? existingLive.gold.priceUsd
        : snapshot.latestGold.closeUsd;
    const goldFilled = goldRes
      ? false
      : useExistingGold
        ? existingLive.gold.filled
        : snapshot.latestGold.filled;
    const goldSourceDate = goldRes
      ? goldRes.sourceDate
      : useExistingGold
        ? existingLive.gold.sourceDate
        : snapshot.latestGold.sourceDate;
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

    return {
      status: "updated",
      spotPriceUsd: live.spot.priceUsd,
      spotSource: live.spot.source,
      compositeScore: live.composite.score,
      zoneLabel: live.composite.zoneLabel,
    };
  });
}
