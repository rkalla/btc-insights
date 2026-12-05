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
  readJsonIfExists,
  withLockfile,
  writeAtomicFileWithGzip,
  writeAtomicJson,
  type CoinMetricsDailyBar,
  type VendorDeps,
  type VendorEnvConfig,
} from "./vendors.ts";

export const DAILY_SNAPSHOT_VERSION = 3;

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
  cycleLowsBlockFit: OlsFitStats;
  logLogPeakFit: OlsFitStats;
  troughMultiplier: number;
  tail200dPrices: number[];
  tail200wPrices: number[];
  sortedMayerHistory: number[];
  sortedSma200wHistory: number[];
  btcGoldTailRatios: number[];
  btcGoldLastDownCross: BtcGoldCrossAnchor | null;
  btcGoldPrevClose: BtcGoldPrevClose | null;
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

  const goldFormatted = live.gold.priceUsd.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  return [
    "# BTC Insights — Bitcoin Market Intelligence & Quantitative Valuation Feeds",
    "",
    `As-of date: ${asOfDate} (generated ${generatedAt})`,
    `Spot reference: $${Math.round(live.spot.priceUsd).toLocaleString("en-US")} | Block height: ${live.blockHeight.height} | Gold: $${goldFormatted}`,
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
    `- ATH Drawdown: ${roundTo(live.cyclePhase.drawdownFromAthPct, 1)}% from $${Math.round(live.cyclePhase.cycleAthPrice).toLocaleString("en-US")} (${live.cyclePhase.cycleAthDate})`,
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

    const signalScores = {
      "power-law": roundTo(pl.score, 2),
      "cycle-lows": roundNullable(cl.score, 2),
      "log-log-peaks": roundNullable(ll.score, 2),
      "onchain-mvrv": roundNullable(mvrvScore, 2),
      "technical-sma": roundNullable(tech.score, 2),
      "btc-gold": roundNullable(bg.score, 2),
    };

    const composite = computeCompositeScore(signalScores, {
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
      compositeScore: roundTo(composite.score, 2),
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
    cycleLowsBlockFit: cycleLows.blockHeightOls,
    logLogPeakFit: logLogPeaks.peakOls,
    troughMultiplier: logLogPeaks.troughMultiplier,
    tail200dPrices: btcRows.slice(-200).map((r) => r.priceUsd),
    tail200wPrices: btcRows.slice(-1400).map((r) => r.priceUsd),
    sortedMayerHistory: technical.sortedMayerHistory,
    sortedSma200wHistory: technical.sortedSma200wHistory,
    btcGoldTailRatios: btcGold.tailRatios,
    btcGoldLastDownCross: btcGold.lastDownCrossAnchor,
    btcGoldPrevClose: btcGold.prevDayClose,
    cycleAthDate,
    cycleAthPrice,
  };

  // Build seed-anchored initial live + summary so `--seed-only` initializes all feeds cleanly.
  const latestRow = historyRows[historyRows.length - 1];
  const latestBg = btcGold.points[btcGold.points.length - 1];
  const latestComp = computeCompositeScore(latestRow.signalScores, {
    goldDriven: latestBg.goldDriven,
  });

  const liveSignals = buildLiveSignalReadings({
    scores: latestRow.signalScores,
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
    gold: `${latestGold.sourceDate}T21:00:00.000Z`,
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

export function mergeDailyRows(
  base: PersistedDailyRows,
  newBtcBars: readonly CoinMetricsDailyBar[],
  newGoldMap: ReadonlyMap<ISODate, number>,
  todayUtc?: ISODate,
): { merged: PersistedDailyRows; appendedCount: number } {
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

  return { merged: { btc, gold }, appendedCount };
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
  compositeScore: number;
  zoneLabel: string;
}> {
  return withLockfile(options.stateDir, "daily", async () => {
    const seed = loadSeedDataset(deps.seedDir);
    const rowsCachePath = resolve(options.stateDir, "daily-rows.json");
    const cachedRows = options.seedOnly
      ? null
      : readJsonIfExists<PersistedDailyRows>(rowsCachePath);

    let currentRows: PersistedDailyRows =
      cachedRows &&
      Array.isArray(cachedRows.btc) &&
      Array.isArray(cachedRows.gold) &&
      cachedRows.btc.length >= seed.btc.length &&
      cachedRows.btc.length === cachedRows.gold.length &&
      cachedRows.btc[0]?.date === seed.btc[0]?.date
        ? cachedRows
        : { btc: seed.btc, gold: seed.gold };

    const generatedAt = deps.nowIso ?? new Date().toISOString();
    let appendedCount = 0;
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
      const todayUtc = generatedAt.slice(0, 10);

      if (fetchStart < todayUtc) {
        try {
          const [newBars, newGoldMap] = await Promise.all([
            fetchCoinMetricsDailySince(fetchStart, env, vendorDeps),
            fetchYahooGoldDailySince(lastDate, vendorDeps).catch((err) => {
              console.warn(
                `[daily] Yahoo GC=F update failed (${err instanceof Error ? err.message : String(err)}); using forward-fill <= 10d`,
              );
              return new Map<ISODate, number>();
            }),
          ]);
          const merged = mergeDailyRows(
            currentRows,
            newBars,
            newGoldMap,
            todayUtc,
          );
          currentRows = merged.merged;
          appendedCount = merged.appendedCount;
        } catch (err) {
          console.warn(
            `[daily] Coin Metrics update unavailable (${err instanceof Error ? err.message : String(err)}); preserving ${currentRows.btc.length} verified rows`,
          );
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
    writeAtomicFileWithGzip(llmsPath, built.llmsTxt);

    // Initialize live.json & summary.json if not yet present (or in --seed-only mode).
    const livePath = resolve(options.dataDir, "live.json");
    const summaryPath = resolve(options.dataDir, "summary.json");
    if (options.seedOnly || !existsSync(livePath) || !existsSync(summaryPath)) {
      writeAtomicFileWithGzip(livePath, JSON.stringify(built.initialLive));
      writeAtomicFileWithGzip(summaryPath, JSON.stringify(built.initialSummary));
    }

    if (!options.seedOnly) {
      writeAtomicJson(rowsCachePath, currentRows);
    }
    writeAtomicJson(
      resolve(options.stateDir, "daily-snapshot.json"),
      built.snapshot,
    );

    return {
      asOfDate: built.history.endDate,
      rowCount: built.history.rowCount,
      appendedCount,
      compositeScore: built.initialLive.composite.score,
      zoneLabel: built.initialLive.composite.zoneLabel,
    };
  });
}
