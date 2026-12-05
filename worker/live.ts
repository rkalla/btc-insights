import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  CORE_SIGNAL_IDS,
  SIGNAL_LABELS,
  classifySignalStance,
  computeCompositeScore,
} from "../shared/composite.ts";
import { addDays, diffDays, roundTo } from "../shared/math.ts";
import { scoreLiveBtcGold } from "../shared/models/btc-gold.ts";
import {
  evaluateCycleLowsFloor,
  scoreCycleLows,
} from "../shared/models/cycle-lows.ts";
import {
  BLOCKS_PER_DAY,
  HALVINGS,
  getCowenPhaseForDate,
} from "../shared/models/cycle-phase.ts";
import {
  evaluateLogLogPeak,
  scoreLogLogPeaks,
} from "../shared/models/log-log-peaks.ts";
import { scoreMvrv } from "../shared/models/onchain.ts";
import { scoreLivePowerLaw } from "../shared/models/power-law.ts";
import { scoreLiveTechnical } from "../shared/models/technical.ts";
import {
  CORE_SIGNAL_WEIGHTS,
  type CyclePhaseState,
  type FeedTimestamps,
  type ISODate,
  type ISOTimestamp,
  type LiveDocument,
  type LiveSignalReading,
  type SummaryDocument,
} from "../shared/types.ts";
import { buildDailyArtifacts, type DailySnapshotState } from "./daily.ts";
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
  const mvrvGapPct = liveMvrv !== null ? (liveMvrv - 1) * 100 : null;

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

  const signals: LiveSignalReading[] = CORE_SIGNAL_IDS.map((id) => {
    const rawScore = signalScores[id] ?? 50;
    const baseWeight = CORE_SIGNAL_WEIGHTS[id];
    const effectiveWeight = roundTo(composite.effectiveWeights[id], 4);

    if (id === "power-law") {
      return {
        id,
        name: SIGNAL_LABELS[id],
        score: roundTo(rawScore, 1),
        stance: classifySignalStance(rawScore),
        baseWeight,
        effectiveWeight,
        modelValue: roundTo(pl.fairValue, 2),
        gapPct: roundTo(pl.gapPct, 2),
        displayReading: `${pl.gapPct >= 0 ? "+" : ""}${roundTo(pl.gapPct, 1)}% vs $${Math.round(pl.fairValue).toLocaleString("en-US")}`,
      };
    }
    if (id === "cycle-lows") {
      return {
        id,
        name: SIGNAL_LABELS[id],
        score: roundTo(rawScore, 1),
        stance: classifySignalStance(rawScore),
        baseWeight,
        effectiveWeight,
        modelValue: roundTo(clFloor, 2),
        gapPct: roundTo(clGapPct, 2),
        displayReading: `${clGapPct >= 0 ? "+" : ""}${roundTo(clGapPct, 1)}% vs $${Math.round(clFloor).toLocaleString("en-US")} floor`,
      };
    }
    if (id === "log-log-peaks") {
      return {
        id,
        name: SIGNAL_LABELS[id],
        score: roundTo(rawScore, 1),
        stance: classifySignalStance(rawScore),
        baseWeight,
        effectiveWeight,
        modelValue: roundTo(llPeak, 2),
        gapPct: roundTo(llGapPct, 2),
        displayReading: `${roundTo(llGapPct, 1)}% below $${Math.round(llPeak).toLocaleString("en-US")} peak curve`,
      };
    }
    if (id === "onchain-mvrv") {
      return {
        id,
        name: SIGNAL_LABELS[id],
        score: roundTo(rawScore, 1),
        stance: classifySignalStance(rawScore),
        baseWeight,
        effectiveWeight,
        modelValue: realizedPrice !== null ? roundTo(realizedPrice, 2) : null,
        gapPct: mvrvGapPct !== null ? roundTo(mvrvGapPct, 2) : null,
        displayReading:
          liveMvrv !== null && realizedPrice !== null
            ? `MVRV ${roundTo(liveMvrv, 2)}x (RP $${Math.round(realizedPrice).toLocaleString("en-US")})`
            : "Unavailable",
      };
    }
    if (id === "technical-sma") {
      return {
        id,
        name: SIGNAL_LABELS[id],
        score: roundTo(rawScore, 1),
        stance: classifySignalStance(rawScore),
        baseWeight,
        effectiveWeight,
        modelValue: tech.sma200w !== null ? roundTo(tech.sma200w, 2) : null,
        gapPct:
          tech.sma200wRatio !== null
            ? roundTo((tech.sma200wRatio - 1) * 100, 2)
            : null,
        displayReading: `200W ${tech.sma200wRatio !== null ? roundTo(tech.sma200wRatio, 2) : "-"}x · Mayer ${tech.mayerMultiple !== null ? roundTo(tech.mayerMultiple, 2) : "-"}x`,
      };
    }

    return {
      id,
      name: SIGNAL_LABELS[id],
      score: roundTo(rawScore, 1),
      stance: classifySignalStance(rawScore),
      baseWeight,
      effectiveWeight,
      modelValue: roundTo(inputs.goldPriceUsd, 2),
      gapPct: bg.zScore !== null ? roundTo(bg.zScore, 3) : null,
      displayReading: `52w Z ${bg.zScore !== null ? roundTo(bg.zScore, 2) : "-"} (BTC/XAU ${roundTo(bg.ratio, 2)})`,
      ...(bg.goldDriven
        ? {
            goldDriven: true,
            note: `Gold rising accounted for ${Math.round(bg.goldShare * 100)}% of BTC/XAU decline; weight dampened 50%.`,
          }
        : {}),
    };
  });

  // Cycle Phase state
  let lastHalving = HALVINGS[HALVINGS.length - 1];
  for (const h of HALVINGS) {
    if (h.date <= liveDate) lastHalving = h;
  }
  const daysSinceHalving = Math.max(0, diffDays(liveDate, lastHalving.date));
  const nextHalvingBlock =
    Math.floor(inputs.blockHeight / 210_000) * 210_000 + 210_000;
  const daysUntilNextHalving = Math.round(
    Math.max(0, nextHalvingBlock - inputs.blockHeight) / BLOCKS_PER_DAY,
  );
  const nextHalvingEstimateDate = addDays(liveDate, daysUntilNextHalving);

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
    currentCycle: lastHalving.cycle,
    lastHalvingDate: lastHalving.date,
    nextHalvingEstimateDate,
    daysSinceHalving,
    daysUntilNextHalving,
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
    const snapshotPath = resolve(options.stateDir, "daily-snapshot.json");
    let snapshot = readJsonIfExists<DailySnapshotState>(snapshotPath);

    if (!snapshot) {
      const seed = loadSeedDataset(deps.seedDir);
      const built = buildDailyArtifacts(seed.btc, seed.gold, generatedAt);
      snapshot = built.snapshot;
      writeAtomicJson(snapshotPath, snapshot);
    }

    const livePath = resolve(options.dataDir, "live.json");
    const summaryPath = resolve(options.dataDir, "summary.json");
    const existingLive = readJsonIfExists<LiveDocument>(livePath);

    const env: VendorEnvConfig = deps.env ?? {
      coinGeckoApiKey: process.env.COINGECKO_API_KEY,
      coinMetricsBaseUrl: process.env.COINMETRICS_BASE_URL,
      goldQuoteUrl: process.env.GOLD_QUOTE_URL,
      goldQuoteApiKey: process.env.GOLD_QUOTE_API_KEY,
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
        fetchLiveBtcSpot(env, deps.vendorDeps).catch((err) => {
          spotFailed = true;
          console.warn(
            `[live] BTC spot failover exhausted: ${err instanceof Error ? err.message : String(err)}`,
          );
          return null;
        }),
        fetchMempoolBlockHeight(deps.vendorDeps).catch((err) => {
          blockFailed = true;
          console.warn(
            `[live] mempool.space height failed: ${err instanceof Error ? err.message : String(err)}`,
          );
          return null;
        }),
        fetchLiveGoldQuote(env, deps.vendorDeps).catch((err) => {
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
      const goldAttempted = Boolean(env.goldQuoteUrl);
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

    const fallbackSpotPrice =
      existingLive?.spot.priceUsd ?? snapshot.latestBtc.priceUsd;
    const fallbackChange24h =
      existingLive?.spot.change24hPct ??
      (snapshot.prevDayPriceUsd > 0
        ? ((snapshot.latestBtc.priceUsd / snapshot.prevDayPriceUsd) - 1) * 100
        : null);
    const fallbackBlockHeight =
      existingLive?.blockHeight.height ?? snapshot.latestBtc.blockHeight;
    const fallbackGoldPrice =
      existingLive?.gold.priceUsd ?? snapshot.latestGold.closeUsd;
    const fallbackGoldDate =
      existingLive?.gold.sourceDate ?? snapshot.latestGold.sourceDate;

    const inputs: LiveTelemetryInputs = {
      spotPriceUsd: spotRes ? spotRes.priceUsd : fallbackSpotPrice,
      change24hPct: spotRes ? spotRes.change24hPct : fallbackChange24h,
      spotSource: spotRes
        ? spotRes.source
        : existingLive?.spot.source ?? "seed-daily",
      spotStale: !options.seedOnly && spotRes === null,
      spotAsOf: spotRes
        ? spotRes.asOf
        : existingLive?.asOf.btcSpot ?? snapshot.onchainDailyAsOf,

      blockHeight: blockRes ? blockRes.height : fallbackBlockHeight,
      blockHeightSource: blockRes
        ? blockRes.source
        : existingLive?.blockHeight.source ?? "seed-daily",
      blockHeightStale: !options.seedOnly && blockRes === null,
      blockHeightAsOf: blockRes
        ? blockRes.asOf
        : existingLive?.asOf.blockHeight ?? snapshot.onchainDailyAsOf,

      goldPriceUsd: goldRes ? goldRes.priceUsd : fallbackGoldPrice,
      goldFilled: goldRes ? false : snapshot.latestGold.filled,
      goldSourceDate: goldRes ? goldRes.sourceDate : fallbackGoldDate,
      goldSource: goldRes
        ? goldRes.source
        : existingLive?.gold.source ?? "comex-gc-f",
      goldStale: Boolean(env.goldQuoteUrl) && !options.seedOnly && goldRes === null,
      goldAsOf: goldRes
        ? goldRes.asOf
        : existingLive?.asOf.gold ?? `${fallbackGoldDate}T21:00:00.000Z`,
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
