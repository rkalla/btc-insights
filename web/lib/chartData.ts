import type { EChartsCoreOption } from "echarts/core";
import {
  getCompositeZone,
  getCompositeZoneById,
} from "../../shared/composite.ts";
import {
  addDays,
  decimalYear,
  diffDays,
  parseUtcDateMs,
  roundTo,
} from "../../shared/math.ts";
import {
  computeBtcGoldSeries,
  scoreLiveBtcGold,
} from "../../shared/models/btc-gold.ts";
import { evaluateCycleLowsFloor } from "../../shared/models/cycle-lows.ts";
import { buildBearAnaloguePaths } from "../../shared/models/cycle-phase.ts";
import {
  PRE_CONFIRMATION_TROUGH_MULTIPLIER,
  evaluateLogLogPeak,
} from "../../shared/models/log-log-peaks.ts";
import { evaluateBlendedPowerLaw } from "../../shared/models/power-law.ts";
import {
  SMA_200D_WINDOW,
  SMA_200W_WINDOW,
} from "../../shared/models/technical.ts";
import {
  evaluateLinearChannel,
  evaluateSemiLogCagr,
  evaluateVolCompressedCorridor,
  evaluateVolatilityDecayAtYear,
} from "../../shared/models/volatility.ts";
import type {
  BearLowAnchor,
  CompositeZoneId,
  CowenRoadmapPhase,
  HistoryDocument,
  ISODate,
  LiveDocument,
  ModelsDocument,
} from "../../shared/types.ts";
import {
  formatBlockHeight,
  formatMonthYear,
  formatSignedPct,
  formatUsd,
  formatZScore,
} from "./format.ts";
import {
  OVERLAY_KEYS,
  OVERLAY_SPEC_MAP,
  type ChartOverlayKey,
  type ThemeMode,
  type UserPrefs,
  type XAxisMode,
} from "./prefs.ts";

export interface ChartTimelinePoint {
  date: ISODate;
  ts: number;
  blockHeight: number;
  isFuture: boolean;
  price: number | null;
  compositeScore: number | null;
  powerLawFair: number | null;
  cycleLowsFloor: number | null;
  logLogPeak: number | null;
  logLogTrough: number | null;
  realizedPrice: number | null;
  deepCapitulation: number | null;
  sma200w: number | null;
  sma200d: number | null;
  minerElecFloor: number | null;
  minerProdCost: number | null;
  minerElecRatio: number | null;
  linearCeiling: number | null;
  linearFloor: number | null;
  semiLogCagr: number | null;
  volCorridorHigh: number | null;
  volCorridorLow: number | null;
  mvrv: number | null;
  vol90: number | null;
  vol365: number | null;
  volDecayBase: number | null;
  volDecayUpper: number | null;
  volDecayRaw: number | null;
  btcGoldZ: number | null;
  btcLegPct: number | null;
  goldLegPct: number | null;
  goldDriven: boolean;
}

export interface ExtremeMarkerPoint {
  kind: "peak" | "low" | "spot";
  label: string;
  shortLabel: string;
  date: ISODate;
  ts: number;
  blockHeight: number;
  price: number;
}

export interface BearAnalogueSeriesPoint {
  date: ISODate;
  ts: number;
  blockHeight: number;
  price: number;
}

export interface CowenTargetMarker {
  label: string;
  date: ISODate;
  ts: number;
  blockHeight: number;
  price: number;
}

export interface PreparedChartDataset {
  timeline: ChartTimelinePoint[];
  historicalCount: number;
  todayPoint: ChartTimelinePoint;
  todayDate: ISODate;
  todayTs: number;
  todayBlockHeight: number;
  minDate: ISODate;
  maxDate: ISODate;
  minTs: number;
  maxTs: number;
  minBlockHeight: number;
  maxBlockHeight: number;
  bearLowAnchors: readonly BearLowAnchor[];
  extremeMarkers: ExtremeMarkerPoint[];
  cowenRoadmap: readonly CowenRoadmapPhase[];
  cowenTargets: CowenTargetMarker[];
  bearAnalogue2018: BearAnalogueSeriesPoint[];
  bearAnalogue2022: BearAnalogueSeriesPoint[];
  volDecayPoints: Array<{
    date: ISODate;
    ts: number;
    blockHeight: number;
    rawExponential: number;
    asymptoticGoldFloor: number;
    powerLawDecay: number;
  }>;
  latestSpotPrice: number;
  latestCompositeScore: number;
  todayZoneId?: CompositeZoneId;
}

export interface HudModelReading {
  key: ChartOverlayKey;
  label: string;
  color: string;
  primaryValue: number | null;
  secondaryValue?: number | null;
  gapPct: number | null;
  ratioValue?: number | null;
  secondaryLabel?: string;
  textValue?: string;
}

export interface HudSnapshot {
  date: ISODate;
  blockHeight: number;
  isFuture: boolean;
  isToday: boolean;
  btcPrice: number | null;
  compositeScore: number | null;
  compositeZoneLabel: string | null;
  models: HudModelReading[];
  mvrv: number | null;
  realizedPrice: number | null;
  vol90: number | null;
  vol365: number | null;
  volDecayBase: number | null;
  volDecayUpper: number | null;
  volDecayRaw: number | null;
  btcGoldZ: number | null;
  btcLegPct: number | null;
  goldLegPct: number | null;
  goldDriven: boolean;
}

function positiveOrNull(v: number | null | undefined): number | null {
  return v !== null && v !== undefined && Number.isFinite(v) && v > 0
    ? v
    : null;
}

function estimateBlockHeight(
  date: ISODate,
  anchorDate: ISODate,
  anchorHeight: number,
): number {
  const days = diffDays(date, anchorDate);
  return Math.max(1, Math.round(anchorHeight + days * 144));
}

function extractHistoricalPeaks(
  history: HistoryDocument,
  live: LiveDocument,
): ExtremeMarkerPoint[] {
  const athDate = live.cyclePhase.cycleAthDate;
  const athPrice = live.cyclePhase.cycleAthPrice;
  const windows: Array<{ label: string; shortLabel: string; start: ISODate; end: ISODate }> = [
    { label: "2011 Peak", shortLabel: "Jun '11", start: "2011-01-01", end: "2011-08-01" },
    { label: "Cycle 1 Peak", shortLabel: "Nov '13", start: "2013-08-01", end: "2014-01-01" },
    { label: "Cycle 2 Peak", shortLabel: "Dec '17", start: "2017-08-01", end: "2018-02-01" },
    { label: "Cycle 3 Peak", shortLabel: "Nov '21", start: "2021-01-01", end: "2021-12-31" },
  ];
  if (live.cyclePhase.currentCycle >= 5 && athDate >= "2028-04-01") {
    windows.push({
      label: "Cycle 4 Peak",
      shortLabel: "Oct '25",
      start: "2024-04-20",
      end: "2028-03-31",
    });
  }

  const peaks: ExtremeMarkerPoint[] = [];
  for (const w of windows) {
    let best = null as HistoryDocument["rows"][number] | null;
    for (const row of history.rows) {
      if (row.date < w.start || row.date > w.end) continue;
      if (!best || row.price > best.price) best = row;
    }
    if (best) {
      peaks.push({
        kind: "peak",
        label: `${w.label} (${formatUsd(best.price, { compact: true })})`,
        shortLabel: `${w.shortLabel} ${formatUsd(best.price, { compact: true })}`,
        date: best.date,
        ts: parseUtcDateMs(best.date),
        blockHeight: best.blockHeight,
        price: best.price,
      });
    }
  }

  // Latest global / current cycle ATH
  const athRow = history.rows.find((r) => r.date === athDate);
  const lastRow = history.rows[history.rows.length - 1];
  const athHeight = athRow
    ? athRow.blockHeight
    : estimateBlockHeight(athDate, lastRow.date, lastRow.blockHeight);
  const athCycle = Math.max(4, Math.floor(athHeight / 210_000));
  peaks.push({
    kind: "peak",
    label: `Cycle ${athCycle} ATH (${formatMonthYear(athDate)} ${formatUsd(athPrice, { compact: true })})`,
    shortLabel: `${formatMonthYear(athDate)} ${formatUsd(athPrice, { compact: true })}`,
    date: athDate,
    ts: parseUtcDateMs(athDate),
    blockHeight: athHeight,
    price: athPrice,
  });

  return peaks;
}

export function prepareChartDataset(
  history: HistoryDocument,
  models: ModelsDocument,
  live: LiveDocument,
): PreparedChartDataset {
  const btcSeedLike = history.rows.map((r) => ({
    date: r.date,
    priceUsd: r.price,
  }));
  const goldSeedLike = history.rows.map((r) => ({
    date: r.date,
    closeUsd: r.gold,
  }));

  const btcGoldSeries = computeBtcGoldSeries(btcSeedLike, goldSeedLike);
  const bearAnalogues = buildBearAnaloguePaths(btcSeedLike);

  const timeline: ChartTimelinePoint[] = [];

  for (let i = 0; i < history.rows.length; i += 1) {
    const row = history.rows[i];
    const bg = btcGoldSeries.points[i];
    const ts = parseUtcDateMs(row.date);
    const realizedPrice = positiveOrNull(row.realizedPrice);
    const semiLogCagr =
      row.date >= "2017-01-01" ? positiveOrNull(evaluateSemiLogCagr(row.date)) : null;

    timeline.push({
      date: row.date,
      ts,
      blockHeight: row.blockHeight,
      isFuture: false,
      price: positiveOrNull(row.price),
      compositeScore: Number.isFinite(row.compositeScore)
        ? row.compositeScore
        : null,
      powerLawFair: positiveOrNull(row.models.powerLawFair),
      cycleLowsFloor: positiveOrNull(row.models.cycleLowsFloor),
      logLogPeak: positiveOrNull(row.models.logLogPeak),
      logLogTrough: positiveOrNull(row.models.logLogTrough),
      realizedPrice,
      deepCapitulation:
        realizedPrice !== null ? realizedPrice * 0.75 : null,
      sma200w: positiveOrNull(row.sma200w),
      sma200d: positiveOrNull(row.sma200d),
      minerElecFloor: positiveOrNull(row.models.minerElecFloor),
      minerProdCost: positiveOrNull(row.models.minerProdCost),
      minerElecRatio: positiveOrNull(row.gaps.minerElecRatio),
      linearCeiling: positiveOrNull(row.models.linearCeiling),
      linearFloor: positiveOrNull(row.models.linearFloor),
      semiLogCagr,
      volCorridorHigh: null,
      volCorridorLow: null,
      mvrv: positiveOrNull(row.mvrv),
      vol90: row.vol90 !== null && Number.isFinite(row.vol90) ? row.vol90 : null,
      vol365:
        row.vol365 !== null && Number.isFinite(row.vol365) ? row.vol365 : null,
      volDecayBase: null,
      volDecayUpper: null,
      volDecayRaw: null,
      btcGoldZ: bg?.zScore ?? row.gaps.btcGoldZ4y ?? row.gaps.btcGoldZ52w,
      btcLegPct: bg ? bg.btcLegPct : null,
      goldLegPct: bg ? bg.goldLegPct : null,
      goldDriven: Boolean(bg?.goldDriven),
    });
  }

  // Incorporate live spot and all live model curves into the latest point
  // (or append today if live date > history.endDate) so Chart HUD matches SignalGrid & live.json to the cent.
  const lastHist = timeline[timeline.length - 1];
  const rawLiveDate: ISODate = live.asOf.btcSpot.slice(0, 10);
  const hasValidLiveDate = /^\d{4}-\d{2}-\d{2}$/.test(rawLiveDate);
  const isNewDay = hasValidLiveDate && rawLiveDate > lastHist.date;
  const effectiveLiveDate: ISODate = isNewDay ? rawLiveDate : lastHist.date;
  const isSameDay = !isNewDay;

  const livePrice = positiveOrNull(live.spot.priceUsd) ?? lastHist.price ?? 0;
  const liveHeight = Math.max(lastHist.blockHeight, live.blockHeight.height);
  const liveComposite = live.composite.score;

  const liveSignalMap = new Map(live.signals.map((s) => [s.id, s]));
  const liveOverlayMap = new Map((live.overlays ?? []).map((o) => [o.id, o]));
  const plSig = liveSignalMap.get("power-law");
  const mvrvSig = liveSignalMap.get("onchain-mvrv");
  const techSig = liveSignalMap.get("technical-sma");
  const clSig = liveOverlayMap.get("cycle-lows");
  const llSig = liveOverlayMap.get("log-log-peaks");
  const bgSig = liveOverlayMap.get("btc-gold");
  const mfSig = liveOverlayMap.get("miner-floor");

  const livePowerLawFair =
    positiveOrNull(plSig?.modelValue) ??
    positiveOrNull(
      roundTo(
        evaluateBlendedPowerLaw(
          models.powerLaw.fullHistory,
          models.powerLaw.post2013,
          effectiveLiveDate,
        ),
        2,
      ),
    ) ??
    lastHist.powerLawFair;

  const clWarmingUp = clSig !== undefined && clSig.modelValue === null;
  const liveCycleLowsFloor = clWarmingUp
    ? null
    : (positiveOrNull(clSig?.modelValue) ??
      (models.cycleLows.blockHeightOls.sampleCount >= 2
        ? positiveOrNull(
            roundTo(evaluateCycleLowsFloor(models.cycleLows.blockHeightOls, liveHeight), 2),
          )
        : null) ??
      lastHist.cycleLowsFloor);

  const llWarmingUp = llSig !== undefined && llSig.modelValue === null;
  const liveLogLogPeak = llWarmingUp
    ? null
    : (positiveOrNull(llSig?.modelValue) ??
      (models.logLogPeaks.peakOls.sampleCount >= 2
        ? positiveOrNull(
            roundTo(evaluateLogLogPeak(models.logLogPeaks.peakOls, effectiveLiveDate), 2),
          )
        : null) ??
      lastHist.logLogPeak);

  const troughMultiplier =
    Number.isFinite(models.logLogPeaks.troughMultiplier) &&
    models.logLogPeaks.troughMultiplier > 0
      ? models.logLogPeaks.troughMultiplier
      : PRE_CONFIRMATION_TROUGH_MULTIPLIER;
  const liveLogLogTrough =
    liveLogLogPeak !== null
      ? roundTo(liveLogLogPeak * troughMultiplier, 2)
      : lastHist.logLogTrough;

  const liveRealizedPrice =
    positiveOrNull(mvrvSig?.modelValue) ?? lastHist.realizedPrice;
  const liveDeepCapitulation =
    liveRealizedPrice !== null ? roundTo(liveRealizedPrice * 0.75, 2) : null;
  const liveMvrv =
    liveRealizedPrice !== null && liveRealizedPrice > 0
      ? livePrice / liveRealizedPrice
      : lastHist.mvrv;

  const baseSmaRows = isSameDay ? history.rows.slice(0, -1) : history.rows;
  const fallbackSma200w =
    livePrice > 0 && baseSmaRows.length >= SMA_200W_WINDOW - 1
      ? roundTo(
          (baseSmaRows
            .slice(-(SMA_200W_WINDOW - 1))
            .reduce((acc, r) => acc + r.price, 0) +
            livePrice) /
            SMA_200W_WINDOW,
          2,
        )
      : lastHist.sma200w;
  const liveSma200w = positiveOrNull(techSig?.modelValue) ?? fallbackSma200w;
  const liveSma200d =
    livePrice > 0 && baseSmaRows.length >= SMA_200D_WINDOW - 1
      ? roundTo(
          (baseSmaRows
            .slice(-(SMA_200D_WINDOW - 1))
            .reduce((acc, r) => acc + r.price, 0) +
            livePrice) /
            SMA_200D_WINDOW,
          2,
        )
      : lastHist.sma200d;

  const liveLinear = evaluateLinearChannel(effectiveLiveDate);
  const liveLinearCeiling =
    positiveOrNull(liveLinear.ceiling) !== null
      ? roundTo(liveLinear.ceiling!, 2)
      : lastHist.linearCeiling;
  const liveLinearFloor =
    positiveOrNull(liveLinear.floor) !== null
      ? roundTo(liveLinear.floor!, 2)
      : lastHist.linearFloor;
  const liveSemiLogCagr =
    effectiveLiveDate >= "2017-01-01"
      ? positiveOrNull(evaluateSemiLogCagr(effectiveLiveDate))
      : null;

  const liveGoldPrice = positiveOrNull(live.gold.priceUsd);
  const liveBtcGold =
    liveGoldPrice !== null && livePrice > 0
      ? scoreLiveBtcGold(
          livePrice,
          liveGoldPrice,
          btcGoldSeries.tailLogRatios,
          btcGoldSeries.zScoreHistory,
          btcGoldSeries.lastCrossAnchor,
          btcGoldSeries.prevDayClose,
          {
            replaceLast: isSameDay,
            priorAnchor: btcGoldSeries.priorDayLastCrossAnchor,
            priorPrevClose: btcGoldSeries.priorDayClose,
          },
        )
      : null;
  const liveBtcGoldZ =
    bgSig && bgSig.gapPct !== null && Number.isFinite(bgSig.gapPct)
      ? bgSig.gapPct
      : (liveBtcGold?.zScore ?? lastHist.btcGoldZ);
  const liveBtcLegPct = liveBtcGold ? liveBtcGold.btcLegPct : lastHist.btcLegPct;
  const liveGoldLegPct = liveBtcGold ? liveBtcGold.goldLegPct : lastHist.goldLegPct;
  const liveGoldDriven =
    bgSig !== undefined
      ? Boolean(bgSig.goldDriven)
      : Boolean(liveBtcGold?.goldDriven ?? lastHist.goldDriven);

  const liveMinerElecFloor =
    positiveOrNull(mfSig?.modelValue) ?? lastHist.minerElecFloor;
  const liveMinerProdCost =
    positiveOrNull(mfSig?.secondaryModelValue) ?? lastHist.minerProdCost;
  const liveMinerElecRatio =
    liveMinerElecFloor !== null && liveMinerElecFloor > 0 && livePrice > 0
      ? roundTo(livePrice / liveMinerElecFloor, 4)
      : (positiveOrNull(mfSig?.ratio) ?? lastHist.minerElecRatio);

  const isInVolCorridorWindow =
    effectiveLiveDate >= "2027-01-01" &&
    effectiveLiveDate <= "2040-12-31" &&
    !llWarmingUp &&
    models.logLogPeaks.peakOls.sampleCount >= 2;
  const liveVolCorridor = isInVolCorridorWindow
    ? evaluateVolCompressedCorridor(models.logLogPeaks.peakOls, effectiveLiveDate)
    : null;
  const liveVolCorridorHigh = liveVolCorridor
    ? positiveOrNull(roundTo(liveVolCorridor.high, 2))
    : null;
  const liveVolCorridorLow = liveVolCorridor
    ? positiveOrNull(roundTo(liveVolCorridor.low, 2))
    : null;

  const hydratedTodayFields = {
    blockHeight: liveHeight,
    price: livePrice,
    compositeScore: liveComposite,
    powerLawFair: livePowerLawFair,
    cycleLowsFloor: liveCycleLowsFloor,
    logLogPeak: liveLogLogPeak,
    logLogTrough: liveLogLogTrough,
    realizedPrice: liveRealizedPrice,
    deepCapitulation: liveDeepCapitulation,
    sma200w: liveSma200w,
    sma200d: liveSma200d,
    minerElecFloor: liveMinerElecFloor,
    minerProdCost: liveMinerProdCost,
    minerElecRatio: liveMinerElecRatio,
    linearCeiling: liveLinearCeiling,
    linearFloor: liveLinearFloor,
    semiLogCagr: liveSemiLogCagr,
    volCorridorHigh: liveVolCorridorHigh,
    volCorridorLow: liveVolCorridorLow,
    mvrv: liveMvrv,
    btcGoldZ: liveBtcGoldZ,
    btcLegPct: liveBtcLegPct,
    goldLegPct: liveGoldLegPct,
    goldDriven: liveGoldDriven,
  };

  let todayPoint: ChartTimelinePoint;
  if (isNewDay) {
    todayPoint = {
      ...lastHist,
      ...hydratedTodayFields,
      date: effectiveLiveDate,
      ts: parseUtcDateMs(effectiveLiveDate),
      isFuture: false,
    };
    timeline.push(todayPoint);
  } else {
    Object.assign(lastHist, hydratedTodayFields);
    todayPoint = lastHist;
  }

  const historicalCount = timeline.length;

  // Add monthly 2027–2040 projections from models.json, rebasing blockHeight monotonically off todayPoint
  let prevTimelineHeight = todayPoint.blockHeight;
  for (const p of models.projections2027To2040) {
    if (p.date <= todayPoint.date) continue;
    const yearFrac = decimalYear(p.date);
    const decay = evaluateVolatilityDecayAtYear(yearFrac);
    const rebasedHeight = Math.max(
      prevTimelineHeight + 1,
      estimateBlockHeight(p.date, todayPoint.date, todayPoint.blockHeight),
    );
    prevTimelineHeight = rebasedHeight;
    timeline.push({
      date: p.date,
      ts: parseUtcDateMs(p.date),
      blockHeight: rebasedHeight,
      isFuture: true,
      price: null,
      compositeScore: null,
      powerLawFair: positiveOrNull(p.powerLawFair),
      cycleLowsFloor: positiveOrNull(p.cycleLowsFloor),
      logLogPeak: positiveOrNull(p.logLogPeak),
      logLogTrough: positiveOrNull(p.logLogTrough),
      realizedPrice: null,
      deepCapitulation: null,
      sma200w: null,
      sma200d: null,
      minerElecFloor: null,
      minerProdCost: null,
      minerElecRatio: null,
      linearCeiling: positiveOrNull(p.linearCeiling),
      linearFloor: positiveOrNull(p.linearFloor),
      semiLogCagr: positiveOrNull(p.semiLogCagr),
      volCorridorHigh: positiveOrNull(p.volCorridorHigh),
      volCorridorLow: positiveOrNull(p.volCorridorLow),
      mvrv: null,
      vol90: null,
      vol365: null,
      volDecayBase: roundTo(decay.asymptoticGoldFloor, 2),
      volDecayUpper: roundTo(decay.powerLawDecay, 2),
      volDecayRaw: roundTo(decay.rawExponential, 2),
      btcGoldZ: null,
      btcLegPct: null,
      goldLegPct: null,
      goldDriven: false,
    });
  }

  // Exact historical block height when in history, otherwise monotonic estimate from todayPoint
  const blockHeightByDate = new Map<ISODate, number>();
  for (const r of history.rows) {
    blockHeightByDate.set(r.date, r.blockHeight);
  }
  blockHeightByDate.set(todayPoint.date, todayPoint.blockHeight);
  const blockHeightForDate = (date: ISODate): number => {
    const exact = blockHeightByDate.get(date);
    if (exact !== undefined) return exact;
    return estimateBlockHeight(date, todayPoint.date, todayPoint.blockHeight);
  };

  // Extended volatility decay points (2026..2045) for the Volatility sub-panel
  const volDecayPoints: PreparedChartDataset["volDecayPoints"] = [];
  for (let year = 2026; year <= 2045; year += 1) {
    const date: ISODate = `${year}-01-01`;
    const decay = evaluateVolatilityDecayAtYear(year);
    volDecayPoints.push({
      date,
      ts: parseUtcDateMs(date),
      blockHeight: blockHeightForDate(date),
      rawExponential: roundTo(decay.rawExponential, 2),
      asymptoticGoldFloor: roundTo(decay.asymptoticGoldFloor, 2),
      powerLawDecay: roundTo(decay.powerLawDecay, 2),
    });
  }

  // Bear analogues projected forward from the active cycle ATH
  const athDate = live.cyclePhase.cycleAthDate;
  const athPrice = live.cyclePhase.cycleAthPrice;
  const mapAnalogue = (
    pts: readonly { daysPostAth: number; drawdownPct: number }[],
  ): BearAnalogueSeriesPoint[] => {
    const out: BearAnalogueSeriesPoint[] = [];
    for (let i = 0; i < pts.length; i += 3) {
      const pt = pts[i];
      const date = addDays(athDate, pt.daysPostAth);
      const price = athPrice * (1 + pt.drawdownPct / 100);
      if (price <= 0) continue;
      out.push({
        date,
        ts: parseUtcDateMs(date),
        blockHeight: blockHeightForDate(date),
        price,
      });
    }
    return out;
  };

  const bearAnalogue2018 = mapAnalogue(bearAnalogues.cycle2018);
  const bearAnalogue2022 = mapAnalogue(bearAnalogues.cycle2022);

  const cowenTargets: CowenTargetMarker[] = [
    {
      label: "Cowen '23–24 Target ($100k)",
      date: "2024-06-01",
      ts: parseUtcDateMs("2024-06-01"),
      blockHeight: blockHeightForDate("2024-06-01"),
      price: 100_000,
    },
    {
      label: "Cowen '31–32 Target ($300k–$500k)",
      date: "2032-01-01",
      ts: parseUtcDateMs("2032-01-01"),
      blockHeight: blockHeightForDate("2032-01-01"),
      price: 400_000,
    },
    {
      label: "Cowen '40–42 Target ($1M)",
      date: "2041-01-01",
      ts: parseUtcDateMs("2041-01-01"),
      blockHeight: blockHeightForDate("2041-01-01"),
      price: 1_000_000,
    },
  ];

  // Historical extreme markers (cycle peaks + bear lows)
  const peaks = extractHistoricalPeaks(history, live);
  const lows: ExtremeMarkerPoint[] = models.cycleLows.anchors.map((a) => ({
    kind: "low",
    label: `${a.label} (${formatUsd(a.price, { compact: true })})`,
    shortLabel: `${formatMonthYear(a.date)} ${formatUsd(a.price, { compact: true })}`,
    date: a.date,
    ts: parseUtcDateMs(a.date),
    blockHeight: a.blockHeight,
    price: a.price,
  }));

  const first = timeline[0];
  const last = timeline[timeline.length - 1];

  return {
    timeline,
    historicalCount,
    todayPoint,
    todayDate: todayPoint.date,
    todayTs: todayPoint.ts,
    todayBlockHeight: todayPoint.blockHeight,
    minDate: first.date,
    maxDate: last.date,
    minTs: first.ts,
    maxTs: last.ts,
    minBlockHeight: first.blockHeight,
    maxBlockHeight: last.blockHeight,
    bearLowAnchors: models.cycleLows.anchors,
    extremeMarkers: [...peaks, ...lows],
    cowenRoadmap: models.cowenRoadmap,
    cowenTargets,
    bearAnalogue2018,
    bearAnalogue2022,
    volDecayPoints,
    latestSpotPrice: livePrice,
    latestCompositeScore: liveComposite,
    todayZoneId: live.composite.zoneId,
  };
}

/* -------------------------------------------------------------------------- */
/* Binary Search & Crosshair HUD Lookup                                       */
/* -------------------------------------------------------------------------- */

export function findNearestTimelineIndex(
  timeline: readonly ChartTimelinePoint[],
  xValue: number,
  xAxisMode: XAxisMode,
): number {
  const n = timeline.length;
  if (n === 0) return -1;
  const getX = (idx: number) =>
    xAxisMode === "log-block-height"
      ? timeline[idx].blockHeight
      : timeline[idx].ts;

  if (xValue <= getX(0)) return 0;
  if (xValue >= getX(n - 1)) return n - 1;

  let lo = 0;
  let hi = n - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const midX = getX(mid);
    if (midX === xValue) return mid;
    if (midX < xValue) lo = mid + 1;
    else hi = mid - 1;
  }

  const lower = Math.max(0, hi);
  const upper = Math.min(n - 1, lo);
  return Math.abs(getX(lower) - xValue) <= Math.abs(getX(upper) - xValue)
    ? lower
    : upper;
}

function pctGap(
  spot: number | null,
  modelValue: number | null,
): number | null {
  if (spot === null || modelValue === null || modelValue <= 0) return null;
  return ((spot / modelValue) - 1) * 100;
}

export function buildHudSnapshotFromPoint(
  point: ChartTimelinePoint,
  dataset: PreparedChartDataset,
  visibleOverlays: Readonly<Record<ChartOverlayKey, boolean>>,
  theme: ThemeMode,
): HudSnapshot {
  const isToday = point.date === dataset.todayDate;
  const btcPrice = point.price;
  const colorFor = (k: ChartOverlayKey) =>
    theme === "dark" ? OVERLAY_SPEC_MAP[k].colorDark : OVERLAY_SPEC_MAP[k].colorLight;

  const models: HudModelReading[] = [];

  for (const key of OVERLAY_KEYS) {
    if (!visibleOverlays[key]) continue;
    const spec = OVERLAY_SPEC_MAP[key];
    const color = colorFor(key);

    switch (key) {
      case "powerLaw":
        models.push({
          key,
          label: spec.shortLabel,
          color,
          primaryValue: point.powerLawFair,
          gapPct: pctGap(btcPrice, point.powerLawFair),
        });
        break;
      case "cycleLows":
        models.push({
          key,
          label: spec.shortLabel,
          color,
          primaryValue: point.cycleLowsFloor,
          gapPct: pctGap(btcPrice, point.cycleLowsFloor),
        });
        break;
      case "logLogPeaks":
        models.push({
          key,
          label: spec.shortLabel,
          color,
          primaryValue: point.logLogPeak,
          secondaryValue: point.logLogTrough,
          secondaryLabel: "Trough",
          gapPct: pctGap(btcPrice, point.logLogPeak),
        });
        break;
      case "realizedPrice":
        models.push({
          key,
          label: spec.shortLabel,
          color,
          primaryValue: point.realizedPrice,
          gapPct: pctGap(btcPrice, point.realizedPrice),
        });
        break;
      case "deepCapitulation":
        models.push({
          key,
          label: spec.shortLabel,
          color,
          primaryValue: point.deepCapitulation,
          gapPct: pctGap(btcPrice, point.deepCapitulation),
        });
        break;
      case "sma200w":
        models.push({
          key,
          label: spec.shortLabel,
          color,
          primaryValue: point.sma200w,
          gapPct: pctGap(btcPrice, point.sma200w),
        });
        break;
      case "minerFloor":
        models.push({
          key,
          label: "Miner Elec Floor",
          color,
          primaryValue: point.minerElecFloor,
          secondaryValue: point.minerProdCost,
          secondaryLabel: "All-In Prod",
          ratioValue: point.minerElecRatio,
          gapPct: pctGap(btcPrice, point.minerElecFloor),
        });
        break;
      case "sma200d":
        models.push({
          key,
          label: spec.shortLabel,
          color,
          primaryValue: point.sma200d,
          gapPct: pctGap(btcPrice, point.sma200d),
        });
        break;
      case "linearChannel":
        models.push({
          key,
          label: spec.shortLabel,
          color,
          primaryValue: point.linearCeiling,
          secondaryValue: point.linearFloor,
          secondaryLabel: "Floor",
          gapPct: pctGap(btcPrice, point.linearCeiling),
        });
        break;
      case "semiLogCagr":
        models.push({
          key,
          label: spec.shortLabel,
          color,
          primaryValue: point.semiLogCagr,
          gapPct: pctGap(btcPrice, point.semiLogCagr),
        });
        break;
      case "volCorridor":
        models.push({
          key,
          label: spec.shortLabel,
          color,
          primaryValue: point.volCorridorHigh,
          secondaryValue: point.volCorridorLow,
          secondaryLabel: "Low",
          gapPct: pctGap(btcPrice, point.volCorridorLow),
        });
        break;
      case "cowenMilestones": {
        const phase = dataset.cowenRoadmap.find(
          (p) => point.date >= p.startDate && point.date <= p.endDate,
        );
        models.push({
          key,
          label: phase ? `Cowen: ${phase.phase}` : "Cowen Roadmap",
          color,
          primaryValue: null,
          gapPct: null,
          textValue: phase?.label,
        });
        break;
      }
    }
  }

  return {
    date: point.date,
    blockHeight: point.blockHeight,
    isFuture: point.isFuture,
    isToday,
    btcPrice,
    compositeScore: point.compositeScore,
    compositeZoneLabel:
      point.compositeScore !== null
        ? (
            (isToday ? getCompositeZoneById(dataset.todayZoneId) : undefined) ??
            getCompositeZone(roundTo(point.compositeScore, 1))
          ).label
        : null,
    models,
    mvrv: point.mvrv,
    realizedPrice: point.realizedPrice,
    vol90: point.vol90,
    vol365: point.vol365,
    volDecayBase: point.volDecayBase,
    volDecayUpper: point.volDecayUpper,
    volDecayRaw: point.volDecayRaw,
    btcGoldZ: point.btcGoldZ,
    btcLegPct: point.btcLegPct,
    goldLegPct: point.goldLegPct,
    goldDriven: point.goldDriven,
  };
}

export function lookupHudSnapshot(
  dataset: PreparedChartDataset,
  xValue: number | null,
  prefs: UserPrefs,
): HudSnapshot {
  if (xValue === null || !Number.isFinite(xValue)) {
    return buildHudSnapshotFromPoint(
      dataset.todayPoint,
      dataset,
      prefs.visibleOverlays,
      prefs.theme,
    );
  }

  // Handle dates/blocks beyond 2040-12-01 (e.g. 2041–2045 in Volatility Decay or Cowen Roadmap)
  const lastTimeline = dataset.timeline[dataset.timeline.length - 1];
  const lastX =
    prefs.xAxis === "log-block-height" ? lastTimeline.blockHeight : lastTimeline.ts;
  if (xValue > lastX) {
    const maxHorizonMs = parseUtcDateMs("2045-12-31");
    let targetMs: number;
    let blockHeight: number;
    if (prefs.xAxis === "log-block-height") {
      const daysBeyondToday = Math.round((xValue - dataset.todayBlockHeight) / 144);
      targetMs = Math.min(maxHorizonMs, dataset.todayTs + daysBeyondToday * 86_400_000);
      blockHeight = Math.max(lastTimeline.blockHeight, Math.round(xValue));
    } else {
      targetMs = Math.min(maxHorizonMs, xValue);
      const iso = new Date(targetMs).toISOString().slice(0, 10);
      blockHeight = estimateBlockHeight(iso, dataset.todayDate, dataset.todayBlockHeight);
    }
    const isoDate = new Date(targetMs).toISOString().slice(0, 10);
    const yearFrac = decimalYear(isoDate);
    const decay = evaluateVolatilityDecayAtYear(yearFrac);
    const extendedPoint: ChartTimelinePoint = {
      date: isoDate,
      ts: targetMs,
      blockHeight,
      isFuture: true,
      price: null,
      compositeScore: null,
      powerLawFair: null,
      cycleLowsFloor: null,
      logLogPeak: null,
      logLogTrough: null,
      realizedPrice: null,
      deepCapitulation: null,
      sma200w: null,
      sma200d: null,
      minerElecFloor: null,
      minerProdCost: null,
      minerElecRatio: null,
      linearCeiling: null,
      linearFloor: null,
      semiLogCagr: null,
      volCorridorHigh: null,
      volCorridorLow: null,
      mvrv: null,
      vol90: null,
      vol365: null,
      volDecayBase: roundTo(decay.asymptoticGoldFloor, 2),
      volDecayUpper: roundTo(decay.powerLawDecay, 2),
      volDecayRaw: roundTo(decay.rawExponential, 2),
      btcGoldZ: null,
      btcLegPct: null,
      goldLegPct: null,
      goldDriven: false,
    };
    return buildHudSnapshotFromPoint(
      extendedPoint,
      dataset,
      prefs.visibleOverlays,
      prefs.theme,
    );
  }

  const idx = findNearestTimelineIndex(dataset.timeline, xValue, prefs.xAxis);
  const point = idx >= 0 ? dataset.timeline[idx] : dataset.todayPoint;
  return buildHudSnapshotFromPoint(
    point,
    dataset,
    prefs.visibleOverlays,
    prefs.theme,
  );
}

/* -------------------------------------------------------------------------- */
/* Translucent Corridor Polygon Series (Log- & Linear-Safe)                   */
/* -------------------------------------------------------------------------- */

export function downsampleBand(
  triples: Array<[number, number, number]>,
  maxVertices = 420,
): Array<[number, number, number]> {
  if (triples.length <= maxVertices) return triples;
  const step = Math.ceil(triples.length / maxVertices);
  const keep = new Uint8Array(triples.length);
  keep[0] = 1;
  keep[triples.length - 1] = 1;
  for (let i = 0; i < triples.length; i += step) {
    keep[i] = 1;
  }
  // Preserve sharp step discontinuities (e.g. 2x overnight halving jumps in
  // Miner Electrical Floor) and steep shocks so the translucent band polygon
  // hugs the un-downsampled boundary lines without diagonal bleed.
  const JUMP_LOG_THRESHOLD = 0.04;
  for (let i = 1; i < triples.length; i += 1) {
    const [, prevLo, prevHi] = triples[i - 1]!;
    const [, lo, hi] = triples[i]!;
    if (
      (prevLo > 0 &&
        lo > 0 &&
        Math.abs(Math.log(lo / prevLo)) >= JUMP_LOG_THRESHOLD) ||
      (prevHi > 0 &&
        hi > 0 &&
        Math.abs(Math.log(hi / prevHi)) >= JUMP_LOG_THRESHOLD)
    ) {
      keep[i - 1] = 1;
      keep[i] = 1;
    }
  }
  const out: Array<[number, number, number]> = [];
  for (let i = 0; i < triples.length; i += 1) {
    if (keep[i]) out.push(triples[i]!);
  }
  return out;
}

function buildBandCustomSeries(
  id: string,
  triples: Array<[number, number, number]>,
  fillColor: string,
  opacity: number,
) {
  const sampled = downsampleBand(triples);
  return {
    id,
    name: id,
    type: "custom",
    xAxisIndex: 0,
    yAxisIndex: 0,
    silent: true,
    z: 2,
    animation: false,
    tooltip: { show: false },
    data: sampled.length > 1 ? [0] : [],
    renderItem(
      params: { coordSys: { x: number; y: number; width: number; height: number } },
      api: { coord: (val: [number, number]) => [number, number] },
    ) {
      if (sampled.length < 2) return null;
      const topPts: Array<[number, number]> = [];
      const botPts: Array<[number, number]> = [];
      for (const [x, lo, hi] of sampled) {
        const cTop = api.coord([x, hi]);
        const cBot = api.coord([x, lo]);
        if (
          !Number.isFinite(cTop[0]) ||
          !Number.isFinite(cTop[1]) ||
          !Number.isFinite(cBot[0]) ||
          !Number.isFinite(cBot[1])
        ) {
          continue;
        }
        topPts.push(cTop);
        botPts.push(cBot);
      }
      if (topPts.length < 2) return null;
      const polygonPoints = [...topPts, ...botPts.reverse()];
      return {
        type: "polygon",
        shape: { points: polygonPoints },
        style: {
          fill: fillColor,
          opacity,
        },
        clipPath: {
          type: "rect",
          shape: {
            x: params.coordSys.x,
            y: params.coordSys.y,
            width: params.coordSys.width,
            height: params.coordSys.height,
          },
        },
      };
    },
  };
}

/* -------------------------------------------------------------------------- */
/* ECharts MasterChart Option Builder                                         */
/* -------------------------------------------------------------------------- */

function getXForDate(
  dataset: PreparedChartDataset,
  date: ISODate,
  xAxis: XAxisMode,
): number {
  if (xAxis === "time") return parseUtcDateMs(date);
  const targetTs = parseUtcDateMs(date);
  const idx = findNearestTimelineIndex(dataset.timeline, targetTs, "time");
  if (idx >= 0 && dataset.timeline[idx].date === date) {
    return dataset.timeline[idx].blockHeight;
  }
  if (targetTs <= dataset.minTs) return dataset.minBlockHeight;
  if (targetTs >= dataset.maxTs) {
    return estimateBlockHeight(date, dataset.todayDate, dataset.todayBlockHeight);
  }
  return dataset.timeline[Math.max(0, idx)].blockHeight;
}

export function getDateForXValue(
  dataset: PreparedChartDataset,
  xValue: number,
  xAxis: XAxisMode,
): ISODate | null {
  if (!Number.isFinite(xValue)) return null;
  if (xAxis === "time") {
    const iso = new Date(xValue).toISOString().slice(0, 10);
    if (iso < dataset.minDate) return dataset.minDate;
    if (iso > "2045-12-31") return "2045-12-31";
    return iso;
  }
  const lastTimeline = dataset.timeline[dataset.timeline.length - 1];
  if (xValue > lastTimeline.blockHeight) {
    const daysBeyondToday = Math.round((xValue - dataset.todayBlockHeight) / 144);
    const iso = addDays(dataset.todayDate, daysBeyondToday);
    return iso > "2045-12-31" ? "2045-12-31" : iso;
  }
  const idx = findNearestTimelineIndex(dataset.timeline, xValue, "log-block-height");
  return idx >= 0 ? dataset.timeline[idx].date : null;
}

export interface MasterChartOptionFlags {
  isMobile?: boolean;
  isFullscreen?: boolean;
}

export function buildMasterChartOption(
  dataset: PreparedChartDataset,
  prefs: UserPrefs,
  spotlightOverlay: ChartOverlayKey | null,
  options?: MasterChartOptionFlags,
): EChartsCoreOption {
  const isMobile = Boolean(options?.isMobile);
  const isFullscreen = Boolean(options?.isFullscreen);
  const isDark = prefs.theme === "dark";
  const isLogX = prefs.xAxis === "log-block-height";
  const isLogY = prefs.yAxis === "log";
  const hasSubPanel = prefs.subPanel !== "hidden";

  const axisLineColor = isDark ? "rgba(255,255,255,0.12)" : "rgba(15,23,42,0.14)";
  const splitLineColor = isDark ? "rgba(255,255,255,0.06)" : "rgba(15,23,42,0.07)";
  const labelColor = isDark ? "#8b97ab" : "#526175";
  const btcLineColor = isDark ? "#f8fafc" : "#0f172a";
  const todayColor = isDark ? "rgba(245,158,11,0.75)" : "rgba(217,119,6,0.85)";
  const zoomTrackBg = isDark ? "#0b0e14" : "#f1f5f9";
  const zoomFiller = isDark ? "rgba(245,158,11,0.16)" : "rgba(217,119,6,0.15)";

  const xOf = (pt: { ts: number; blockHeight: number }) =>
    isLogX ? pt.blockHeight : pt.ts;

  const effectivePresetDateTo: ISODate =
    prefs.preset === "bear-floor-hunter" && dataset.todayDate > prefs.dateTo
      ? (addDays(dataset.todayDate, 365) > dataset.maxDate
          ? dataset.maxDate
          : addDays(dataset.todayDate, 365))
      : prefs.dateTo;

  const effectiveMaxDate: ISODate = prefs.futureHorizon
    ? effectivePresetDateTo > dataset.maxDate
      ? effectivePresetDateTo
      : dataset.maxDate
    : dataset.todayDate;

  const windowStartDate = prefs.dateFrom;
  const windowEndDate =
    !prefs.futureHorizon && effectivePresetDateTo > dataset.todayDate
      ? dataset.todayDate
      : effectivePresetDateTo;

  const xMinBound = getXForDate(dataset, dataset.minDate, prefs.xAxis);
  const xMaxBound = getXForDate(
    dataset,
    prefs.subPanel === "volatility" && prefs.futureHorizon
      ? "2045-01-01"
      : effectiveMaxDate,
    prefs.xAxis,
  );

  const rawZoomStart = Math.max(
    xMinBound,
    getXForDate(dataset, windowStartDate, prefs.xAxis),
  );
  const rawZoomEnd = Math.min(
    xMaxBound,
    getXForDate(dataset, windowEndDate, prefs.xAxis),
  );
  const zoomStartVal = rawZoomStart < rawZoomEnd ? rawZoomStart : xMinBound;
  const zoomEndVal = rawZoomStart < rawZoomEnd ? rawZoomEnd : xMaxBound;

  const colorFor = (key: ChartOverlayKey) =>
    isDark ? OVERLAY_SPEC_MAP[key].colorDark : OVERLAY_SPEC_MAP[key].colorLight;

  const activeSpotlight: ChartOverlayKey | null =
    spotlightOverlay && prefs.visibleOverlays[spotlightOverlay]
      ? spotlightOverlay
      : null;

  const opacityFor = (key: ChartOverlayKey, base = 0.92) => {
    if (!activeSpotlight) return base;
    return activeSpotlight === key ? 1 : 0.14;
  };

  const widthFor = (key: ChartOverlayKey, base = 1.6) => {
    if (!activeSpotlight) return base;
    return activeSpotlight === key ? base + 1.2 : Math.max(1, base - 0.3);
  };

  // Slice visible historical + optional future timeline
  const historicalPoints = dataset.timeline.slice(0, dataset.historicalCount);
  const futurePoints = prefs.futureHorizon
    ? dataset.timeline.slice(dataset.historicalCount - 1) // starts at todayPoint so dashed line connects seamlessly
    : [];

  // Compute dynamic visible Y-axis range across BTC price & active overlays
  let visYMin = Number.POSITIVE_INFINITY;
  let visYMax = 0;
  const considerY = (x: number, y: number | null) => {
    if (y === null || !Number.isFinite(y) || y <= 0) return;
    if (x < zoomStartVal || x > zoomEndVal) return;
    if (y < visYMin) visYMin = y;
    if (y > visYMax) visYMax = y;
  };

  const activeTimeline = prefs.futureHorizon
    ? dataset.timeline
    : historicalPoints;

  for (const pt of activeTimeline) {
    const x = xOf(pt);
    if (x < zoomStartVal || x > zoomEndVal) continue;
    considerY(x, pt.price);
    if (prefs.visibleOverlays.powerLaw) considerY(x, pt.powerLawFair);
    if (prefs.visibleOverlays.cycleLows) considerY(x, pt.cycleLowsFloor);
    if (prefs.visibleOverlays.logLogPeaks) {
      considerY(x, pt.logLogPeak);
      considerY(x, pt.logLogTrough);
    }
    if (prefs.visibleOverlays.realizedPrice) considerY(x, pt.realizedPrice);
    if (prefs.visibleOverlays.deepCapitulation)
      considerY(x, pt.deepCapitulation);
    if (prefs.visibleOverlays.sma200w) considerY(x, pt.sma200w);
    if (prefs.visibleOverlays.minerFloor) {
      considerY(x, pt.minerElecFloor);
      considerY(x, pt.minerProdCost);
    }
    if (prefs.visibleOverlays.sma200d) considerY(x, pt.sma200d);
    if (prefs.visibleOverlays.linearChannel) {
      considerY(x, pt.linearCeiling);
      considerY(x, pt.linearFloor);
    }
    if (prefs.visibleOverlays.semiLogCagr) considerY(x, pt.semiLogCagr);
    if (prefs.visibleOverlays.volCorridor) {
      considerY(x, pt.volCorridorHigh);
      considerY(x, pt.volCorridorLow);
    }
  }

  if (!Number.isFinite(visYMin) || visYMax <= 0) {
    visYMin = 0.05;
    visYMax = 1_000_000;
  }

  const yAxisMin = isLogY
    ? Math.max(0.01, Math.pow(10, Math.floor(Math.log10(visYMin * 0.72) * 2) / 2))
    : 0;
  const yAxisMax = isLogY
    ? Math.pow(10, Math.ceil(Math.log10(visYMax * 1.35) * 2) / 2)
    : Math.ceil((visYMax * 1.12) / 10_000) * 10_000;

  // Build Main Chart Series
  const series: Array<Record<string, unknown>> = [];

  // 1. Cycle Phase Shading (markArea attached to BTC price series)
  const phaseColors: Record<CowenRoadmapPhase["phase"], string> = isDark
    ? {
        Accumulation: "rgba(16, 185, 129, 0.09)",
        Uptrend: "rgba(6, 182, 212, 0.08)",
        Target: "rgba(245, 158, 11, 0.11)",
        Bear: "rgba(244, 63, 94, 0.09)",
      }
    : {
        Accumulation: "rgba(4, 120, 87, 0.08)",
        Uptrend: "rgba(3, 105, 161, 0.07)",
        Target: "rgba(180, 83, 9, 0.10)",
        Bear: "rgba(190, 18, 60, 0.08)",
      };

  const phaseMarkAreas = prefs.cyclePhaseShading
    ? dataset.cowenRoadmap.flatMap((phase) => {
        const rawStartX = getXForDate(dataset, phase.startDate, prefs.xAxis);
        const rawEndX = getXForDate(dataset, phase.endDate, prefs.xAxis);
        const startX = Math.max(xMinBound, rawStartX);
        const endX = Math.min(xMaxBound, rawEndX);
        if (startX >= endX) return [];
        return [
          [
            {
              name: phase.label,
              xAxis: startX,
              itemStyle: { color: phaseColors[phase.phase] },
              label: {
                show: true,
                position: "insideTop",
                distance: 6,
                color: labelColor,
                fontSize: 10,
                fontFamily: "Geist Mono, monospace",
                formatter: phase.period,
              },
            },
            { xAxis: endX },
          ],
        ];
      })
    : [];

  // Vertical TODAY divider
  const todayX = isLogX ? dataset.todayBlockHeight : dataset.todayTs;
  const todayMarkLine = {
    silent: true,
    symbol: ["none", "none"],
    animation: false,
    lineStyle: {
      color: todayColor,
      width: 1.4,
      type: "dashed",
    },
    label: {
      show: true,
      position: "insideEndTop",
      formatter: "TODAY",
      color: isDark ? "#fbbf24" : "#b45309",
      backgroundColor: isDark ? "rgba(15,19,27,0.9)" : "rgba(255,255,255,0.92)",
      borderColor: todayColor,
      borderWidth: 1,
      borderRadius: 3,
      padding: [2, 5],
      fontSize: 10,
      fontWeight: 600,
      fontFamily: "Geist Mono, monospace",
    },
    data: [{ xAxis: todayX }],
  };

  // Helper to push a solid historical + dashed future overlay line pair
  const pushOverlayLine = (
    key: ChartOverlayKey,
    idSuffix: string,
    getValue: (pt: ChartTimelinePoint) => number | null,
    opts: {
      width?: number;
      opacity?: number;
      histLineType?: "solid" | "dashed" | "dotted";
      color?: string;
    } = {},
  ) => {
    const color = opts.color ?? colorFor(key);
    const width = widthFor(key, opts.width ?? 1.5);
    const opacity = opacityFor(key, opts.opacity ?? 0.9);

    const histData: Array<[number, number | null]> = [];
    for (const pt of historicalPoints) {
      const val = getValue(pt);
      if (val !== null) {
        histData.push([xOf(pt), val]);
      }
    }
    if (histData.length > 0) {
      series.push({
        id: `${key}-${idSuffix}-hist`,
        name: OVERLAY_SPEC_MAP[key].shortLabel,
        type: "line",
        xAxisIndex: 0,
        yAxisIndex: 0,
        showSymbol: false,
        smooth: false,
        animation: false,
        z: activeSpotlight === key ? 18 : 6,
        lineStyle: {
          color,
          width,
          opacity,
          type: opts.histLineType ?? "solid",
        },
        itemStyle: { color },
        data: histData,
      });
    }

    if (prefs.futureHorizon && futurePoints.length > 1) {
      const futData: Array<[number, number | null]> = [];
      for (const pt of futurePoints) {
        const val = getValue(pt);
        if (val !== null) {
          futData.push([xOf(pt), val]);
        }
      }
      if (futData.length > 1) {
        series.push({
          id: `${key}-${idSuffix}-fut`,
          name: `${OVERLAY_SPEC_MAP[key].shortLabel} (Proj)`,
          type: "line",
          xAxisIndex: 0,
          yAxisIndex: 0,
          showSymbol: false,
          smooth: false,
          animation: false,
          z: activeSpotlight === key ? 18 : 6,
          lineStyle: {
            color,
            width,
            opacity: Math.max(0.12, opacity * 0.85),
            type: "dashed",
          },
          itemStyle: { color },
          data: futData,
        });
      }
    }
  };

  // Translucent trend corridors (rendered underneath lines)
  if (prefs.visibleOverlays.volCorridor && prefs.futureHorizon) {
    const triples: Array<[number, number, number]> = [];
    for (const pt of futurePoints) {
      if (pt.volCorridorLow !== null && pt.volCorridorHigh !== null) {
        triples.push([xOf(pt), pt.volCorridorLow, pt.volCorridorHigh]);
      }
    }
    if (triples.length > 1) {
      series.push(
        buildBandCustomSeries(
          "volCorridor-band",
          triples,
          colorFor("volCorridor"),
          activeSpotlight === "volCorridor"
            ? 0.28
            : activeSpotlight
              ? 0.04
              : isDark
                ? 0.16
                : 0.13,
        ),
      );
      pushOverlayLine("volCorridor", "hi", (p) => p.volCorridorHigh, {
        width: 1.3,
        opacity: 0.78,
        histLineType: "dashed",
      });
      pushOverlayLine("volCorridor", "lo", (p) => p.volCorridorLow, {
        width: 1.5,
        opacity: 0.9,
        histLineType: "dashed",
      });
    }
  }

  if (prefs.visibleOverlays.logLogPeaks) {
    const triples: Array<[number, number, number]> = [];
    for (const pt of activeTimeline) {
      if (pt.logLogTrough !== null && pt.logLogPeak !== null) {
        triples.push([xOf(pt), pt.logLogTrough, pt.logLogPeak]);
      }
    }
    if (triples.length > 1) {
      series.push(
        buildBandCustomSeries(
          "logLogPeaks-band",
          triples,
          colorFor("logLogPeaks"),
          activeSpotlight === "logLogPeaks"
            ? 0.18
            : activeSpotlight
              ? 0.02
              : isDark
                ? 0.07
                : 0.06,
        ),
      );
    }
    pushOverlayLine("logLogPeaks", "peak", (p) => p.logLogPeak, { width: 1.5 });
    pushOverlayLine("logLogPeaks", "trough", (p) => p.logLogTrough, {
      width: 1.2,
      opacity: 0.65,
      histLineType: "dotted",
    });
  }

  if (prefs.visibleOverlays.linearChannel) {
    const triples: Array<[number, number, number]> = [];
    for (const pt of activeTimeline) {
      if (pt.linearFloor !== null && pt.linearCeiling !== null) {
        triples.push([xOf(pt), pt.linearFloor, pt.linearCeiling]);
      }
    }
    if (triples.length > 1) {
      series.push(
        buildBandCustomSeries(
          "linearChannel-band",
          triples,
          colorFor("linearChannel"),
          activeSpotlight === "linearChannel"
            ? 0.2
            : activeSpotlight
              ? 0.03
              : isDark
                ? 0.09
                : 0.08,
        ),
      );
    }
    pushOverlayLine("linearChannel", "ceil", (p) => p.linearCeiling, {
      width: 1.7,
    });
    pushOverlayLine("linearChannel", "floor", (p) => p.linearFloor, {
      width: 1.5,
      opacity: 0.85,
    });
  }

  if (prefs.visibleOverlays.deepCapitulation) {
    const triples: Array<[number, number, number]> = [];
    for (const pt of historicalPoints) {
      if (pt.deepCapitulation !== null && pt.realizedPrice !== null) {
        triples.push([xOf(pt), pt.deepCapitulation, pt.realizedPrice]);
      }
    }
    if (triples.length > 1) {
      series.push(
        buildBandCustomSeries(
          "deepCapitulation-band",
          triples,
          colorFor("deepCapitulation"),
          activeSpotlight === "deepCapitulation"
            ? 0.28
            : activeSpotlight
              ? 0.03
              : isDark
                ? 0.14
                : 0.12,
        ),
      );
    }
    pushOverlayLine("deepCapitulation", "line", (p) => p.deepCapitulation, {
      width: 1.4,
      histLineType: "dashed",
    });
  }

  if (prefs.visibleOverlays.powerLaw) {
    pushOverlayLine("powerLaw", "fair", (p) => p.powerLawFair, { width: 1.7 });
  }

  if (prefs.visibleOverlays.cycleLows) {
    pushOverlayLine("cycleLows", "floor", (p) => p.cycleLowsFloor, {
      width: 1.8,
    });
    // Spotlight the 4 Krueger historical bear low anchors
    series.push({
      id: "cycleLows-anchors",
      name: "Bear Low Anchors",
      type: "scatter",
      xAxisIndex: 0,
      yAxisIndex: 0,
      animation: false,
      z: 22,
      symbol: "diamond",
      symbolSize: isLogX || spotlightOverlay === "cycleLows" ? 10 : 7,
      itemStyle: {
        color: colorFor("cycleLows"),
        borderColor: isDark ? "#080a0f" : "#ffffff",
        borderWidth: 1.5,
        opacity: opacityFor("cycleLows", 1),
      },
      label: {
        show: isLogX,
        position: "bottom",
        distance: 6,
        color: colorFor("cycleLows"),
        fontSize: 10,
        fontFamily: "Geist Mono, monospace",
        formatter: (params: { data: { shortLabel?: string } }) =>
          params.data.shortLabel ?? "",
      },
      data: dataset.bearLowAnchors.map((a) => ({
        value: [
          isLogX ? a.blockHeight : parseUtcDateMs(a.date),
          a.price,
        ],
        shortLabel: `${formatMonthYear(a.date)} ${formatUsd(a.price, { compact: true })}`,
      })),
    });
  }

  if (prefs.visibleOverlays.realizedPrice) {
    pushOverlayLine("realizedPrice", "rp", (p) => p.realizedPrice, {
      width: 1.6,
    });
  }

  if (prefs.visibleOverlays.sma200w) {
    pushOverlayLine("sma200w", "line", (p) => p.sma200w, { width: 1.6 });
  }

  if (prefs.visibleOverlays.minerFloor) {
    const triples: Array<[number, number, number]> = [];
    for (const pt of historicalPoints) {
      if (pt.minerElecFloor !== null && pt.minerProdCost !== null) {
        triples.push([xOf(pt), pt.minerElecFloor, pt.minerProdCost]);
      }
    }
    if (triples.length > 1) {
      series.push(
        buildBandCustomSeries(
          "minerFloor-band",
          triples,
          colorFor("minerFloor"),
          activeSpotlight === "minerFloor"
            ? 0.26
            : activeSpotlight
              ? 0.03
              : isDark
                ? 0.14
                : 0.12,
        ),
      );
    }
    pushOverlayLine("minerFloor", "elec", (p) => p.minerElecFloor, {
      width: 1.7,
    });
    pushOverlayLine("minerFloor", "prod", (p) => p.minerProdCost, {
      width: 1.2,
      opacity: 0.65,
      histLineType: "dashed",
    });
  }

  if (prefs.visibleOverlays.sma200d) {
    pushOverlayLine("sma200d", "line", (p) => p.sma200d, { width: 1.3 });
  }

  if (prefs.visibleOverlays.semiLogCagr) {
    pushOverlayLine("semiLogCagr", "line", (p) => p.semiLogCagr, {
      width: 1.5,
      histLineType: "dotted",
    });
  }

  if (prefs.visibleOverlays.cowenMilestones) {
    // 2018 & 2022 bear analogue tracks projected from active cycle ATH
    const cowenColor = colorFor("cowenMilestones");
    const cowenOp = opacityFor("cowenMilestones", 0.85);
    series.push({
      id: "cowen-analogue-2018",
      name: "2018 Bear Analogue",
      type: "line",
      xAxisIndex: 0,
      yAxisIndex: 0,
      showSymbol: false,
      animation: false,
      z: 12,
      lineStyle: {
        color: isDark ? "#fb7185" : "#e11d48",
        width: 1.4,
        type: "dashed",
        opacity: cowenOp,
      },
      data: dataset.bearAnalogue2018.map((p) => [xOf(p), p.price]),
    });
    series.push({
      id: "cowen-analogue-2022",
      name: "2022 Bear Analogue",
      type: "line",
      xAxisIndex: 0,
      yAxisIndex: 0,
      showSymbol: false,
      animation: false,
      z: 12,
      lineStyle: {
        color: cowenColor,
        width: 1.4,
        type: "dotted",
        opacity: cowenOp,
      },
      data: dataset.bearAnalogue2022.map((p) => [xOf(p), p.price]),
    });

    const visibleCowenTargets = prefs.futureHorizon
      ? dataset.cowenTargets
      : dataset.cowenTargets.filter((t) => t.date <= dataset.todayDate);

    if (visibleCowenTargets.length > 0) {
      series.push({
        id: "cowen-targets",
        name: "Cowen Apr 2020 Milestones",
        type: "scatter",
        xAxisIndex: 0,
        yAxisIndex: 0,
        animation: false,
        z: 21,
        symbol: "circle",
        symbolSize: 8,
        itemStyle: {
          color: cowenColor,
          borderColor: isDark ? "#080a0f" : "#ffffff",
          borderWidth: 1.5,
          opacity: cowenOp,
        },
        label: {
          show: true,
          position: "top",
          distance: 6,
          color: cowenColor,
          fontSize: 10,
          fontFamily: "Geist Mono, monospace",
          formatter: (params: { data: { label?: string } }) =>
            params.data.label ?? "",
        },
        labelLayout: { hideOverlap: true },
        data: visibleCowenTargets.map((t) => ({
          value: [isLogX ? t.blockHeight : t.ts, t.price],
          label: t.label,
        })),
      });
    }
  }

  // Luminous BTC Price Line in Foreground
  const btcData: Array<[number, number]> = [];
  for (const pt of historicalPoints) {
    if (pt.price !== null) {
      btcData.push([xOf(pt), pt.price]);
    }
  }

  series.push({
    id: "btc-price",
    name: "BTC Spot",
    type: "line",
    xAxisIndex: 0,
    yAxisIndex: 0,
    showSymbol: false,
    smooth: false,
    animation: false,
    z: 20,
    lineStyle: {
      color: btcLineColor,
      width: spotlightOverlay ? 1.6 : 2.1,
      opacity: spotlightOverlay ? 0.72 : 1,
      shadowBlur: isDark && !spotlightOverlay ? 8 : 0,
      shadowColor: isDark ? "rgba(248, 250, 252, 0.22)" : "transparent",
    },
    itemStyle: { color: btcLineColor },
    markLine: todayMarkLine,
    markArea:
      phaseMarkAreas.length > 0
        ? {
            silent: true,
            animation: false,
            data: phaseMarkAreas,
          }
        : undefined,
    data: btcData,
  });

  // Live Spot Beacon Marker (especially prominent in Krueger Log-Log view)
  series.push({
    id: "live-spot-marker",
    name: "Live Spot",
    type: "scatter",
    xAxisIndex: 0,
    yAxisIndex: 0,
    animation: false,
    z: 25,
    symbol: "circle",
    symbolSize: isLogX ? 11 : 8,
    itemStyle: {
      color: "#f59e0b",
      borderColor: isDark ? "#080a0f" : "#ffffff",
      borderWidth: 2,
      shadowBlur: 10,
      shadowColor: "rgba(245, 158, 11, 0.65)",
    },
    label: {
      show: isLogX,
      position: "right",
      distance: 8,
      color: isDark ? "#fbbf24" : "#b45309",
      fontSize: 10,
      fontWeight: 600,
      fontFamily: "Geist Mono, monospace",
      formatter: `LIVE ${formatUsd(dataset.latestSpotPrice, { compact: true })}`,
    },
    data: [[todayX, dataset.latestSpotPrice]],
  });

  // Historical Extreme Markers (peaks & bear lows)
  if (prefs.extremeMarkers) {
    const peakMarkers = dataset.extremeMarkers.filter((m) => m.kind === "peak");
    const lowMarkers = dataset.extremeMarkers.filter((m) => m.kind === "low");

    series.push({
      id: "extreme-peaks",
      name: "Historical Peaks",
      type: "scatter",
      xAxisIndex: 0,
      yAxisIndex: 0,
      animation: false,
      z: 23,
      symbol: "triangle",
      symbolSize: 7,
      itemStyle: {
        color: isDark ? "#fb7185" : "#e11d48",
        borderColor: isDark ? "#080a0f" : "#ffffff",
        borderWidth: 1,
      },
      label: {
        show: !isLogX && !isMobile,
        position: "top",
        distance: 5,
        color: isDark ? "#fda4af" : "#be123c",
        fontSize: 9.5,
        fontFamily: "Geist Mono, monospace",
        formatter: (params: { data: { shortLabel?: string } }) =>
          params.data.shortLabel ?? "",
      },
      labelLayout: { hideOverlap: true },
      data: peakMarkers.map((m, idx) => {
        const isNearToday =
          idx === peakMarkers.length - 1 &&
          Math.abs(diffDays(dataset.todayDate, m.date)) < 730;
        return {
          value: [isLogX ? m.blockHeight : m.ts, m.price],
          shortLabel: m.shortLabel,
          ...(isNearToday
            ? { label: { position: "left" as const, distance: 6 } }
            : {}),
        };
      }),
    });

    if (!prefs.visibleOverlays.cycleLows) {
      series.push({
        id: "extreme-lows",
        name: "Historical Bear Lows",
        type: "scatter",
        xAxisIndex: 0,
        yAxisIndex: 0,
        animation: false,
        z: 23,
        symbol: "diamond",
        symbolSize: 7,
        itemStyle: {
          color: isDark ? "#34d399" : "#047857",
          borderColor: isDark ? "#080a0f" : "#ffffff",
          borderWidth: 1,
        },
        label: {
          show: !isLogX && !isMobile,
          position: "bottom",
          distance: 5,
          color: isDark ? "#6ee7b7" : "#047857",
          fontSize: 9.5,
          fontFamily: "Geist Mono, monospace",
          formatter: (params: { data: { shortLabel?: string } }) =>
            params.data.shortLabel ?? "",
        },
        labelLayout: { hideOverlap: true },
        data: lowMarkers.map((m) => ({
          value: [isLogX ? m.blockHeight : m.ts, m.price],
          shortLabel: m.shortLabel,
        })),
      });
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Synchronized Lower Sub-Panel                                             */
  /* ------------------------------------------------------------------------ */

  const gridLeft = isMobile ? 48 : 68;
  const gridRight =
    prefs.subPanel === "btc-gold"
      ? isMobile
        ? 40
        : 48
      : isMobile
        ? 12
        : 20;
  const grids = hasSubPanel
    ? [
        { left: gridLeft, right: gridRight, top: 22, height: "58%" },
        { left: gridLeft, right: gridRight, top: "67%", height: "20%" },
      ]
    : [{ left: gridLeft, right: gridRight, top: 22, bottom: 64 }];

  const lastTimeline = dataset.timeline[dataset.timeline.length - 1];
  const lastX = isLogX ? lastTimeline.blockHeight : lastTimeline.ts;
  const formatXAxisPointerLabel = (params: { value?: unknown }): string => {
    const val =
      typeof params.value === "number" ? params.value : Number(params.value);
    if (!Number.isFinite(val)) return "";
    if (val > lastX) {
      const maxHorizonMs = parseUtcDateMs("2045-12-31");
      let targetMs: number;
      let blockHeight: number;
      if (isLogX) {
        const daysBeyondToday = Math.round(
          (val - dataset.todayBlockHeight) / 144,
        );
        targetMs = Math.min(
          maxHorizonMs,
          dataset.todayTs + daysBeyondToday * 86_400_000,
        );
        blockHeight = Math.max(lastTimeline.blockHeight, Math.round(val));
      } else {
        targetMs = Math.min(maxHorizonMs, val);
        const iso = new Date(targetMs).toISOString().slice(0, 10);
        blockHeight = estimateBlockHeight(
          iso,
          dataset.todayDate,
          dataset.todayBlockHeight,
        );
      }
      const isoDate = new Date(targetMs).toISOString().slice(0, 10);
      return isLogX
        ? `#${formatBlockHeight(blockHeight, true)} · ${isoDate}`
        : isoDate;
    }
    const idx = findNearestTimelineIndex(dataset.timeline, val, prefs.xAxis);
    const pt = idx >= 0 ? dataset.timeline[idx] : dataset.todayPoint;
    return isLogX
      ? `#${formatBlockHeight(pt.blockHeight, true)} · ${pt.date}`
      : pt.date;
  };

  const baseXAxis = {
    type: isLogX ? "log" : "time",
    min: xMinBound,
    max: xMaxBound,
    axisLine: { lineStyle: { color: axisLineColor } },
    splitLine: { show: true, lineStyle: { color: splitLineColor } },
    minorSplitLine: isLogX
      ? { show: true, lineStyle: { color: splitLineColor } }
      : undefined,
    axisTick: { show: false },
    axisLabel: {
      color: labelColor,
      fontSize: 10.5,
      fontFamily: "Geist Mono, monospace",
      formatter: isLogX
        ? (val: number) => `#${formatBlockHeight(val, true)}`
        : undefined,
    },
  };

  const xAxes: Array<Record<string, unknown>> = hasSubPanel
    ? [
        {
          ...baseXAxis,
          gridIndex: 0,
          axisLabel: { show: false },
          axisPointer: {
            label: { show: false },
          },
        },
        {
          ...baseXAxis,
          gridIndex: 1,
          axisPointer: {
            label: {
              formatter: formatXAxisPointerLabel,
            },
          },
        },
      ]
    : [
        {
          ...baseXAxis,
          gridIndex: 0,
          axisPointer: {
            label: {
              formatter: formatXAxisPointerLabel,
            },
          },
        },
      ];

  const yAxes: Array<Record<string, unknown>> = [
    {
      gridIndex: 0,
      type: isLogY ? "log" : "value",
      logBase: 10,
      min: yAxisMin,
      max: yAxisMax,
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { lineStyle: { color: splitLineColor } },
      axisLabel: {
        color: labelColor,
        fontSize: isMobile ? 9.5 : 10.5,
        fontFamily: "Geist Mono, monospace",
        formatter: (val: number) => formatUsd(val, { compact: true }),
      },
      axisPointer: {
        label: {
          formatter: (params: { value?: unknown }) =>
            typeof params.value === "number"
              ? formatUsd(params.value)
              : String(params.value ?? ""),
        },
      },
    },
  ];

  if (hasSubPanel) {
    const subTodayMarkLine = {
      silent: true,
      symbol: ["none", "none"],
      animation: false,
      lineStyle: { color: todayColor, width: 1, type: "dashed" },
      label: { show: false },
      data: [{ xAxis: todayX }],
    };

    if (prefs.subPanel === "composite") {
      yAxes.push({
        gridIndex: 1,
        type: "value",
        min: 0,
        max: 100,
        interval: 20,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: splitLineColor } },
        axisLabel: {
          color: labelColor,
          fontSize: 10,
          fontFamily: "Geist Mono, monospace",
        },
        axisPointer: {
          label: {
            formatter: (params: { value?: unknown }) =>
              typeof params.value === "number"
                ? String(Math.round(params.value))
                : String(params.value ?? ""),
          },
        },
      });

      series.push({
        id: "sub-composite",
        name: "Composite Score",
        type: "line",
        xAxisIndex: 1,
        yAxisIndex: 1,
        showSymbol: false,
        animation: false,
        lineStyle: {
          color: isDark ? "#f59e0b" : "#b45309",
          width: 1.5,
        },
        markLine: subTodayMarkLine,
        markArea: {
          silent: true,
          animation: false,
          data: [
            [
              { yAxis: 0, itemStyle: { color: isDark ? "rgba(16,185,129,0.12)" : "rgba(4,120,87,0.10)" } },
              { yAxis: 20 },
            ],
            [
              { yAxis: 40, itemStyle: { color: isDark ? "rgba(148,163,184,0.06)" : "rgba(71,85,105,0.05)" } },
              { yAxis: 60 },
            ],
            [
              { yAxis: 80, itemStyle: { color: isDark ? "rgba(244,63,94,0.12)" : "rgba(190,18,60,0.10)" } },
              { yAxis: 100 },
            ],
          ],
        },
        data: historicalPoints
          .filter((p) => p.compositeScore !== null)
          .map((p) => [xOf(p), p.compositeScore]),
      });
    } else if (prefs.subPanel === "volatility") {
      yAxes.push({
        gridIndex: 1,
        type: "value",
        min: 0,
        max: 160,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: splitLineColor } },
        axisLabel: {
          color: labelColor,
          fontSize: 10,
          fontFamily: "Geist Mono, monospace",
          formatter: (val: number) => `${val}%`,
        },
        axisPointer: {
          label: {
            formatter: (params: { value?: unknown }) =>
              typeof params.value === "number"
                ? `${params.value.toFixed(1)}%`
                : String(params.value ?? ""),
          },
        },
      });

      series.push(
        {
          id: "sub-vol-365",
          name: "365d Realized Vol",
          type: "line",
          xAxisIndex: 1,
          yAxisIndex: 1,
          showSymbol: false,
          animation: false,
          lineStyle: { color: isDark ? "#38bdf8" : "#0284c7", width: 1.5 },
          markLine: subTodayMarkLine,
          data: historicalPoints
            .filter((p) => p.vol365 !== null)
            .map((p) => [xOf(p), Math.min(160, p.vol365!)]),
        },
        {
          id: "sub-vol-90",
          name: "90d Realized Vol",
          type: "line",
          xAxisIndex: 1,
          yAxisIndex: 1,
          showSymbol: false,
          animation: false,
          lineStyle: {
            color: isDark ? "rgba(148,163,184,0.55)" : "rgba(71,85,105,0.5)",
            width: 1,
          },
          data: historicalPoints
            .filter((p) => p.vol90 !== null)
            .map((p) => [xOf(p), Math.min(160, p.vol90!)]),
        },
      );

      if (prefs.futureHorizon) {
        const todayDecay = evaluateVolatilityDecayAtYear(
          decimalYear(dataset.todayDate),
        );
        const futureVolDecayPoints = [
          {
            ts: dataset.todayTs,
            blockHeight: dataset.todayBlockHeight,
            asymptoticGoldFloor: roundTo(todayDecay.asymptoticGoldFloor, 2),
            powerLawDecay: roundTo(todayDecay.powerLawDecay, 2),
            rawExponential: roundTo(todayDecay.rawExponential, 2),
          },
          ...dataset.volDecayPoints.filter((d) => d.date > dataset.todayDate),
        ];
        series.push(
          {
            id: "sub-vol-decay-base",
            name: "Asymptotic 15% Gold Floor",
            type: "line",
            xAxisIndex: 1,
            yAxisIndex: 1,
            showSymbol: false,
            animation: false,
            lineStyle: {
              color: isDark ? "#10b981" : "#047857",
              width: 1.6,
              type: "dashed",
            },
            data: futureVolDecayPoints.map((d) => [xOf(d), d.asymptoticGoldFloor]),
          },
          {
            id: "sub-vol-decay-upper",
            name: "Power-Law Decay (Upper)",
            type: "line",
            xAxisIndex: 1,
            yAxisIndex: 1,
            showSymbol: false,
            animation: false,
            lineStyle: {
              color: isDark ? "#818cf8" : "#4338ca",
              width: 1.3,
              type: "dotted",
            },
            data: futureVolDecayPoints.map((d) => [xOf(d), d.powerLawDecay]),
          },
          {
            id: "sub-vol-decay-raw",
            name: "Raw Exponential Decay",
            type: "line",
            xAxisIndex: 1,
            yAxisIndex: 1,
            showSymbol: false,
            animation: false,
            lineStyle: {
              color: isDark ? "#f59e0b" : "#b45309",
              width: 1.2,
              type: "dashed",
            },
            data: futureVolDecayPoints.map((d) => [xOf(d), d.rawExponential]),
          },
        );
      }
    } else if (prefs.subPanel === "mvrv") {
      yAxes.push({
        gridIndex: 1,
        type: "value",
        min: 0,
        max: 5,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: splitLineColor } },
        axisLabel: {
          color: labelColor,
          fontSize: 10,
          fontFamily: "Geist Mono, monospace",
          formatter: (val: number) => `${val}x`,
        },
        axisPointer: {
          label: {
            formatter: (params: { value?: unknown }) =>
              typeof params.value === "number"
                ? `${params.value.toFixed(2)}x`
                : String(params.value ?? ""),
          },
        },
      });

      series.push({
        id: "sub-mvrv",
        name: "MVRV Ratio",
        type: "line",
        xAxisIndex: 1,
        yAxisIndex: 1,
        showSymbol: false,
        animation: false,
        lineStyle: { color: isDark ? "#a855f7" : "#7e22ce", width: 1.5 },
        markLine: {
          silent: true,
          symbol: ["none", "none"],
          animation: false,
          data: [
            { xAxis: todayX, lineStyle: { color: todayColor, width: 1, type: "dashed" }, label: { show: false } },
            { yAxis: 1, lineStyle: { color: isDark ? "#10b981" : "#047857", type: "dashed", width: 1 }, label: { formatter: "1.0x RP", color: labelColor, fontSize: 9.5 } },
            { yAxis: 3.5, lineStyle: { color: isDark ? "#f43f5e" : "#be123c", type: "dashed", width: 1 }, label: { formatter: "3.5x", color: labelColor, fontSize: 9.5 } },
          ],
        },
        markArea: {
          silent: true,
          animation: false,
          data: [
            [
              { yAxis: 0, itemStyle: { color: isDark ? "rgba(16,185,129,0.14)" : "rgba(4,120,87,0.11)" } },
              { yAxis: 0.75 },
            ],
            [
              { yAxis: 3.5, itemStyle: { color: isDark ? "rgba(244,63,94,0.12)" : "rgba(190,18,60,0.10)" } },
              { yAxis: 5 },
            ],
          ],
        },
        data: historicalPoints
          .filter((p) => p.mvrv !== null)
          .map((p) => [xOf(p), Math.min(5, p.mvrv!)]),
      });
    } else if (prefs.subPanel === "btc-gold") {
      yAxes.push(
        {
          gridIndex: 1,
          type: "value",
          min: -3,
          max: 3.5,
          axisLine: { show: false },
          axisTick: { show: false },
          splitLine: { lineStyle: { color: splitLineColor } },
          axisLabel: {
            color: labelColor,
            fontSize: 10,
            fontFamily: "Geist Mono, monospace",
            formatter: (val: number) => `${val > 0 ? "+" : ""}${val}σ`,
          },
          axisPointer: {
            label: {
              formatter: (params: { value?: unknown }) =>
                typeof params.value === "number"
                  ? formatZScore(params.value, 2)
                  : String(params.value ?? ""),
            },
          },
        },
        {
          gridIndex: 1,
          type: "value",
          position: "right",
          axisLine: { show: false },
          axisTick: { show: false },
          splitLine: { show: false },
          axisLabel: {
            color: labelColor,
            fontSize: 9.5,
            fontFamily: "Geist Mono, monospace",
            formatter: (val: number) => `${val > 0 ? "+" : ""}${Math.round(val)}%`,
          },
          axisPointer: {
            label: {
              formatter: (params: { value?: unknown }) =>
                typeof params.value === "number"
                  ? formatSignedPct(params.value, 1)
                  : String(params.value ?? ""),
            },
          },
        },
      );

      // Extract contiguous gold-driven spans for shaded guard markers
      const goldSpans: Array<[{ xAxis: number; itemStyle: { color: string } }, { xAxis: number }]> = [];
      let spanStart: number | null = null;
      for (let i = 0; i < historicalPoints.length; i += 1) {
        const pt = historicalPoints[i];
        if (pt.goldDriven && spanStart === null) {
          spanStart = xOf(pt);
        } else if (!pt.goldDriven && spanStart !== null) {
          goldSpans.push([
            {
              xAxis: spanStart,
              itemStyle: {
                color: isDark ? "rgba(245,158,11,0.16)" : "rgba(180,83,9,0.14)",
              },
            },
            { xAxis: xOf(historicalPoints[i - 1]) },
          ]);
          spanStart = null;
        }
      }
      if (spanStart !== null) {
        goldSpans.push([
          {
            xAxis: spanStart,
            itemStyle: {
              color: isDark ? "rgba(245,158,11,0.16)" : "rgba(180,83,9,0.14)",
            },
          },
          { xAxis: xOf(historicalPoints[historicalPoints.length - 1]) },
        ]);
      }

      series.push(
        {
          id: "sub-btc-gold",
          name: "BTC/Gold 4Y Z-Score",
          type: "line",
          xAxisIndex: 1,
          yAxisIndex: 1,
          showSymbol: false,
          animation: false,
          z: 5,
          lineStyle: { color: isDark ? "#fbbf24" : "#b45309", width: 1.7 },
          markLine: {
            silent: true,
            symbol: ["none", "none"],
            animation: false,
            data: [
              { xAxis: todayX, lineStyle: { color: todayColor, width: 1, type: "dashed" }, label: { show: false } },
              { yAxis: 0, lineStyle: { color: axisLineColor, width: 1 }, label: { show: false } },
              { yAxis: -1.5, lineStyle: { color: isDark ? "#10b981" : "#047857", type: "dashed", width: 1 }, label: { formatter: "-1.5σ", color: labelColor, fontSize: 9.5 } },
              { yAxis: 2, lineStyle: { color: isDark ? "#f43f5e" : "#be123c", type: "dashed", width: 1 }, label: { formatter: "+2.0σ", color: labelColor, fontSize: 9.5 } },
            ],
          },
          markArea:
            goldSpans.length > 0
              ? { silent: true, animation: false, data: goldSpans }
              : undefined,
          data: historicalPoints
            .filter((p) => p.btcGoldZ !== null)
            .map((p) => [xOf(p), Math.max(-3, Math.min(3.5, p.btcGoldZ!))]),
        },
        {
          id: "sub-btc-gold-btc-leg",
          name: "BTC Leg %",
          type: "line",
          xAxisIndex: 1,
          yAxisIndex: 2,
          showSymbol: false,
          animation: false,
          z: 3,
          lineStyle: {
            color: isDark ? "rgba(56,189,248,0.65)" : "rgba(2,132,199,0.65)",
            width: 1.1,
            type: "dashed",
          },
          data: historicalPoints.map((p) => [
            xOf(p),
            p.btcGoldZ !== null &&
            (p.btcGoldZ <= 0.15 || p.goldDriven) &&
            p.btcLegPct !== null
              ? roundTo(p.btcLegPct, 1)
              : null,
          ]),
        },
        {
          id: "sub-btc-gold-gold-leg",
          name: "Gold Leg %",
          type: "line",
          xAxisIndex: 1,
          yAxisIndex: 2,
          showSymbol: false,
          animation: false,
          z: 3,
          lineStyle: {
            color: isDark ? "rgba(244,63,94,0.65)" : "rgba(190,18,60,0.65)",
            width: 1.1,
            type: "dotted",
          },
          data: historicalPoints.map((p) => [
            xOf(p),
            p.btcGoldZ !== null &&
            (p.btcGoldZ <= 0.15 || p.goldDriven) &&
            p.goldLegPct !== null
              ? roundTo(p.goldLegPct, 1)
              : null,
          ]),
        },
      );
    }
  }

  const xAxisIndices = hasSubPanel ? [0, 1] : [0];

  return {
    useUTC: true,
    animation: false,
    backgroundColor: "transparent",
    grid: grids,
    axisPointer: {
      link: [{ xAxisIndex: "all" }],
      lineStyle: {
        color: isDark ? "rgba(248,250,252,0.35)" : "rgba(15,23,42,0.35)",
        width: 1,
        type: "dashed",
      },
      label: {
        backgroundColor: isDark ? "#151b26" : "#0f172a",
        color: "#f8fafc",
        fontFamily: "Geist Mono, monospace",
        fontSize: 10,
      },
    },
    tooltip: {
      trigger: "axis",
      triggerOn: "mousemove|click",
      axisPointer: { type: "cross" },
      // Keep the crosshair active & drive our dedicated top HUD without obscuring the canvas
      formatter: () => "",
      backgroundColor: "transparent",
      borderWidth: 0,
      extraCssText: "box-shadow:none;pointer-events:none;padding:0;",
    },
    xAxis: xAxes,
    yAxis: yAxes,
    dataZoom: [
      {
        type: "inside",
        xAxisIndex: xAxisIndices,
        filterMode: "none",
        startValue: zoomStartVal,
        endValue: zoomEndVal,
        zoomOnMouseWheel: isFullscreen ? true : "ctrl",
        moveOnMouseMove: true,
        moveOnMouseWheel: false,
      },
      {
        type: "slider",
        xAxisIndex: xAxisIndices,
        filterMode: "none",
        left: gridLeft,
        right: gridRight,
        startValue: zoomStartVal,
        endValue: zoomEndVal,
        bottom: 8,
        height: 26,
        borderColor: axisLineColor,
        backgroundColor: zoomTrackBg,
        fillerColor: zoomFiller,
        handleStyle: {
          color: isDark ? "#f59e0b" : "#d97706",
          borderColor: isDark ? "#080a0f" : "#ffffff",
        },
        dataBackground: {
          lineStyle: { color: isDark ? "rgba(248,250,252,0.28)" : "rgba(15,23,42,0.25)", width: 1 },
          areaStyle: { color: isDark ? "rgba(248,250,252,0.06)" : "rgba(15,23,42,0.06)" },
        },
        selectedDataBackground: {
          lineStyle: { color: isDark ? "#f59e0b" : "#d97706", width: 1.2 },
          areaStyle: { color: zoomFiller },
        },
        textStyle: {
          color: labelColor,
          fontSize: 10,
          fontFamily: "Geist Mono, monospace",
        },
      },
    ],
    series,
  };
}
