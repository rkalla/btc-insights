/**
 * Canonical zero-dependency TypeScript contracts & constants for BTC Insights.
 * Shared identically by the Node 24 background worker and the browser React app.
 */

export type ISODate = string; // YYYY-MM-DD (UTC)
export type ISOTimestamp = string; // RFC 3339 / ISO-8601 UTC timestamp

export const GENESIS_DATE: ISODate = "2009-01-03";
export const SEED_START_DATE: ISODate = "2010-07-18";

/**
 * 6 Core orthogonal voting signals feeding the 0-100 Composite Score.
 */
export type SignalId =
  | "power-law"
  | "cycle-lows"
  | "log-log-peaks"
  | "onchain-mvrv"
  | "technical-sma"
  | "btc-gold";

/**
 * 3 Non-voting structural & forward-projection overlays.
 */
export type OverlayId = "cycle-phase" | "linear-channel" | "vol-corridor";

export type AllModelId = SignalId | OverlayId;

export type SignalStance = "value" | "neutral" | "overheated";

export type CompositeZoneId =
  | "max-accumulation"
  | "strong-accumulate"
  | "accumulate"
  | "neutral"
  | "elevated"
  | "distribution"
  | "extreme-overheating";

export type ChartPresetId =
  | "full-atlas"
  | "bear-floor-hunter"
  | "cycle-lows-log-log"
  | "linear-channel"
  | "projections-vol"
  | "cowen-roadmap";

export type SubPanelId = "composite" | "volatility" | "mvrv" | "btc-gold";

export interface CompositeZoneSpec {
  id: CompositeZoneId;
  label: string;
  minScore: number; // inclusive
  maxScore: number; // exclusive except top band (100 inclusive)
  newCashPosture: string;
  heldCoinsPosture: string;
  tone: "emerald" | "teal" | "cyan" | "slate" | "amber" | "orange" | "rose";
}

export const COMPOSITE_ZONES: readonly CompositeZoneSpec[] = [
  {
    id: "max-accumulation",
    label: "Maximum Accumulation",
    minScore: 0,
    maxScore: 15,
    newCashPosture: "Maximum Accumulation — Deploy high-conviction reserves",
    heldCoinsPosture: "Hold — Structural deep-value territory",
    tone: "emerald",
  },
  {
    id: "strong-accumulate",
    label: "Strong Accumulate",
    minScore: 15,
    maxScore: 30,
    newCashPosture: "Strong Accumulate — Accelerate DCA deployment",
    heldCoinsPosture: "Hold — Long-term thesis intact",
    tone: "teal",
  },
  {
    id: "accumulate",
    label: "Accumulate",
    minScore: 30,
    maxScore: 45,
    newCashPosture: "Accumulate — Lean above baseline weekly DCA",
    heldCoinsPosture: "Hold — Favorable risk-reward",
    tone: "cyan",
  },
  {
    id: "neutral",
    label: "Neutral / Steady DCA",
    minScore: 45,
    maxScore: 60,
    newCashPosture: "Steady DCA — Maintain baseline schedule",
    heldCoinsPosture: "Hold — Mid-cycle equilibrium",
    tone: "slate",
  },
  {
    id: "elevated",
    label: "Elevated / Slow Down",
    minScore: 60,
    maxScore: 75,
    newCashPosture: "Slow Down — Taper new cash deployment",
    heldCoinsPosture: "Hold — Monitor froth & portfolio weight",
    tone: "amber",
  },
  {
    id: "distribution",
    label: "Distribution Risk",
    minScore: 75,
    maxScore: 90,
    newCashPosture: "Pause New Cash — Preserve dry powder",
    heldCoinsPosture: "Trim Risk — Consider rebalancing above target",
    tone: "orange",
  },
  {
    id: "extreme-overheating",
    label: "Extreme Overheating",
    minScore: 90,
    maxScore: 100,
    newCashPosture: "Halt New Buys — Asymmetric downside risk",
    heldCoinsPosture: "Active Distribution — Protect cycle gains",
    tone: "rose",
  },
] as const;

export const CORE_SIGNAL_WEIGHTS: Readonly<Record<SignalId, number>> = {
  "power-law": 0.15,
  "cycle-lows": 0.15,
  "log-log-peaks": 0.2,
  "onchain-mvrv": 0.2,
  "technical-sma": 0.15,
  "btc-gold": 0.15,
};

/* -------------------------------------------------------------------------- */
/* Seed Dataset Contracts (data/seed/*.json)                                  */
/* -------------------------------------------------------------------------- */

export interface BtcDailySeedRow {
  date: ISODate;
  priceUsd: number;
  mvrv: number | null;
  realizedPrice: number | null;
  blkCnt: number;
  blockHeight: number;
}

export interface GoldDailySeedRow {
  date: ISODate;
  closeUsd: number;
  filled: boolean;
  sourceDate: ISODate;
}

/* -------------------------------------------------------------------------- */
/* /data/history.json                                                         */
/* -------------------------------------------------------------------------- */

export interface DailyModelValues {
  powerLawFair: number;
  cycleLowsFloor: number | null;
  logLogPeak: number | null;
  logLogTrough: number | null;
  linearCeiling: number | null;
  linearFloor: number | null;
}

export interface DailyModelGaps {
  powerLawPct: number;
  cycleLowsPct: number | null;
  logLogPeaksPct: number | null;
  sma200wRatio: number | null;
  mayerMultiple: number | null;
  btcGoldZ52w: number | null;
}

export interface DailySignalScores {
  "power-law": number;
  "cycle-lows": number | null;
  "log-log-peaks": number | null;
  "onchain-mvrv": number | null;
  "technical-sma": number | null;
  "btc-gold": number | null;
}

export interface HistoryDailyRow {
  date: ISODate;
  price: number;
  mvrv: number | null;
  realizedPrice: number | null;
  blockHeight: number;
  gold: number;
  goldFilled: boolean;
  sma200d: number | null;
  sma200w: number | null;
  vol90: number | null;
  vol365: number | null;
  compositeScore: number;
  models: DailyModelValues;
  gaps: DailyModelGaps;
  signalScores: DailySignalScores;
}

export interface HistoryDocument {
  schemaVersion: 2;
  generatedAt: ISOTimestamp;
  startDate: ISODate;
  endDate: ISODate;
  rowCount: number;
  rows: HistoryDailyRow[];
}

/* -------------------------------------------------------------------------- */
/* /data/models.json                                                          */
/* -------------------------------------------------------------------------- */

export interface OlsFitStats {
  intercept: number;
  slope: number;
  rSquared: number;
  sampleCount: number;
}

export interface StartYearSensitivityFit extends OlsFitStats {
  startYear: number;
  currentFairValue: number;
}

export interface BearLowAnchor {
  label: string;
  date: ISODate;
  confirmDate?: ISODate;
  price: number;
  blockHeight: number;
  daysSinceGenesis: number;
}

export interface ForwardPeakTarget {
  cycle: number;
  year: number;
  date: ISODate;
  lowEstimate: number;
  highEstimate: number;
  midEstimate: number;
}

export interface ProjectionPoint {
  date: ISODate;
  blockHeightEstimate: number;
  powerLawFair: number;
  cycleLowsFloor: number;
  logLogPeak: number;
  logLogTrough: number;
  linearCeiling: number;
  linearFloor: number;
  semiLogCagr: number;
  volCorridorHigh: number;
  volCorridorLow: number;
}

export interface VolatilityDecayPoint {
  year: number;
  date: ISODate;
  rawExponential: number;
  asymptoticGoldFloor: number;
  powerLawDecay: number;
}

export interface CowenRoadmapPhase {
  period: string;
  startDate: ISODate;
  endDate: ISODate;
  phase: "Accumulation" | "Uptrend" | "Target" | "Bear";
  label: string;
  targetNote?: string;
}

export interface BacktestHorizonStats {
  horizonYears: 1 | 2 | 4;
  episodeCount: number;
  winCount: number;
  winRate: number;
  wilson90Lower: number;
  medianReturnPct: number;
  p25ReturnPct: number;
  p75ReturnPct: number;
}

export interface ZoneBacktestRow {
  zoneId: CompositeZoneId;
  label: string;
  daysInZone: number;
  sharePct: number;
  horizons: BacktestHorizonStats[];
}

export interface SignalBacktestSummary {
  signalId: SignalId;
  startDate: ISODate;
  valueThresholdScore: number;
  horizons: BacktestHorizonStats[];
}

export interface DcaComparisonSummary {
  startDate: ISODate;
  endDate: ISODate;
  weeks: number;
  totalInvestedUsd: number;
  steadyDcaBtc: number;
  dynamicDcaBtc: number;
  btcAlphaPct: number;
  steadyAvgCostUsd: number;
  dynamicAvgCostUsd: number;
}

export interface ModelMetadata {
  id: AllModelId;
  name: string;
  shortName: string;
  category: "core" | "overlay";
  weight: number;
  summary: string;
  formula: string;
  whereItBreaks: string;
}

export interface ModelsDocument {
  schemaVersion: 2;
  generatedAt: ISOTimestamp;
  asOfDate: ISODate;
  metadata: ModelMetadata[];
  powerLaw: {
    fullHistory: OlsFitStats;
    startYearSensitivity: StartYearSensitivityFit[];
  };
  cycleLows: {
    blockHeightOls: OlsFitStats;
    daysSinceGenesisOls: OlsFitStats;
    anchors: BearLowAnchor[];
  };
  logLogPeaks: {
    exponent: number;
    peakOls: OlsFitStats;
    troughMultiplier: number;
    cycleTargets: ForwardPeakTarget[];
  };
  linearChannel: {
    highOriginYear: number;
    highBaseUsd: number;
    highSlopePerYear: number;
    lowOriginYear: number;
    lowBaseUsd: number;
    lowSlopePerYear: number;
    implied2030sCagrPct: number;
  };
  semiLog: {
    anchorDate: ISODate;
    anchorPrice: number;
    annualRate: number;
    cagrPct: number;
  };
  volatilityDecay: VolatilityDecayPoint[];
  projections2027To2040: ProjectionPoint[];
  cowenRoadmap: CowenRoadmapPhase[];
  backtest: {
    zones: ZoneBacktestRow[];
    signals: SignalBacktestSummary[];
    dcaComparison: DcaComparisonSummary;
  };
}

/* -------------------------------------------------------------------------- */
/* /data/live.json                                                            */
/* -------------------------------------------------------------------------- */

export interface FeedTimestamps {
  btcSpot: ISOTimestamp;
  blockHeight: ISOTimestamp;
  /**
   * Gold quote timestamp. For daily COMEX GC=F settlements, uses the canonical
   * `<sourceDate>T21:00:00.000Z` convention (17:00 EDT / 16:00 EST close).
   * When GOLD_QUOTE_URL is configured, uses the live quote fetch UTC timestamp.
   */
  gold: ISOTimestamp;
  onchainDaily: ISOTimestamp;
}

export interface LiveSignalReading {
  id: SignalId;
  name: string;
  score: number; // 0-100
  stance: SignalStance;
  baseWeight: number;
  effectiveWeight: number;
  modelValue: number | null;
  gapPct: number | null;
  displayReading: string;
  goldDriven?: boolean;
  note?: string;
}

export interface CyclePhaseState {
  currentCycle: number;
  lastHalvingDate: ISODate;
  nextHalvingEstimateDate: ISODate;
  daysSinceHalving: number;
  daysUntilNextHalving: number;
  cycleAthDate: ISODate;
  cycleAthPrice: number;
  daysSinceAth: number;
  drawdownFromAthPct: number;
  cowenCurrentPhase: string;
}

export interface LiveDocument {
  schemaVersion: 2;
  generatedAt: ISOTimestamp;
  asOf: FeedTimestamps;
  spot: {
    priceUsd: number;
    change24hPct: number | null;
    source: string;
    stale: boolean;
  };
  blockHeight: {
    height: number;
    source: string;
    stale: boolean;
  };
  gold: {
    priceUsd: number;
    filled: boolean;
    sourceDate: ISODate;
    source: string;
    stale: boolean;
  };
  composite: {
    score: number; // 0-100
    zoneId: CompositeZoneId;
    zoneLabel: string;
    newCashPosture: string;
    heldCoinsPosture: string;
    consensus: {
      valueCount: number;
      neutralCount: number;
      overheatedCount: number;
      totalSignals: number;
      summary: string;
    };
  };
  signals: LiveSignalReading[];
  cyclePhase: CyclePhaseState;
}

/* -------------------------------------------------------------------------- */
/* /data/summary.json                                                         */
/* -------------------------------------------------------------------------- */

export interface SummarySignalSnapshot {
  id: SignalId;
  score: number;
  stance: SignalStance;
  gapPct: number | null;
  goldDriven?: boolean;
}

export interface SummaryDocument {
  schemaVersion: 2;
  generatedAt: ISOTimestamp;
  btcSpotUsd: number;
  change24hPct: number | null;
  athDrawdownPct: number;
  blockHeight: number;
  goldUsd: number;
  compositeScore: number;
  zoneId: CompositeZoneId;
  zoneLabel: string;
  newCashPosture: string;
  heldCoinsPosture: string;
  consensusSummary: string;
  signals: SummarySignalSnapshot[];
  asOf: FeedTimestamps;
}

/* -------------------------------------------------------------------------- */
/* /data/traffic.json                                                         */
/* -------------------------------------------------------------------------- */

export interface TrafficBucket {
  bucket: string; // ISO hour YYYY-MM-DDTHH:00Z or ISO date YYYY-MM-DD
  humans: number;
  uniqueVisitors: number;
  aiAgents: number;
  searchBots: number;
  blockedScanners: number;
  feedHits: number;
}

export interface TrafficRankedItem {
  key: string;
  count: number;
}

export interface TrafficStatusCounts {
  s2xx: number;
  s3xx: number;
  s4xx: number;
  s5xx: number;
}

export interface TrafficDocument {
  schemaVersion: 2;
  generatedAt: ISOTimestamp;
  zeroPii: true;
  windowHours24: TrafficBucket[];
  daily: TrafficBucket[];
  totals24h: {
    humans: number;
    uniqueVisitors: number;
    aiAgents: number;
    searchBots: number;
    blockedScanners: number;
    feedHits: number;
  };
  totals30d: {
    humans: number;
    uniqueVisitors: number;
    aiAgents: number;
    searchBots: number;
    blockedScanners: number;
    feedHits: number;
  };
  topPages: TrafficRankedItem[];
  topReferrers: TrafficRankedItem[]; // domain/hostname only, or "direct"
  feedBreakdown: TrafficRankedItem[];
  statusCodes24h: TrafficStatusCounts;
  statusCodesAll: TrafficStatusCounts;
}
