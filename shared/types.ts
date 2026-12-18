/**
 * Canonical zero-dependency TypeScript contracts & constants for BTC Insights (v3).
 * Shared identically by the Node 24 background worker and the browser React app.
 */

export type ISODate = string; // YYYY-MM-DD (UTC)
export type ISOTimestamp = string; // RFC 3339 / ISO-8601 UTC timestamp

export const GENESIS_DATE: ISODate = "2009-01-03";
export const SEED_START_DATE: ISODate = "2010-07-18";

/**
 * 5 Core Voting Pillars feeding the 0-100 Multi-Factor Composite Score:
 * - 60% Valuation (power-law, onchain-mvrv, technical-sma — 20% each)
 * - 20% Macro Liquidity (macro-liquidity — FRED Net Liquidity YoY + -NFCI)
 * - 20% Perpetual Derivatives Positioning (derivatives-funding — 30d annualized funding)
 */
export type SignalId =
  | "power-law"
  | "onchain-mvrv"
  | "technical-sma"
  | "macro-liquidity"
  | "derivatives-funding";

/**
 * 7 Non-voting context, structural & forward-projection overlays (0% composite weight).
 */
export type OverlayId =
  | "cycle-lows"
  | "log-log-peaks"
  | "btc-gold"
  | "miner-floor"
  | "cycle-phase"
  | "linear-channel"
  | "vol-corridor";

export type AllModelId = SignalId | OverlayId;

export type SignalStance = "value" | "neutral" | "overheated";

/**
 * 5 symmetric quintile zones partitioning [0, 100].
 */
export type CompositeZoneId =
  | "deep-value"
  | "value"
  | "neutral"
  | "elevated"
  | "overheated";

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
  tone: "emerald" | "teal" | "slate" | "amber" | "rose";
}

export const COMPOSITE_ZONES: readonly CompositeZoneSpec[] = [
  {
    id: "deep-value",
    label: "Deep Value",
    minScore: 0,
    maxScore: 20,
    newCashPosture:
      "Deep Value — Historically depressed multi-factor regime; accelerated accumulation favored",
    heldCoinsPosture:
      "Hold — Deep structural discount; historically favorable long-term risk-reward",
    tone: "emerald",
  },
  {
    id: "value",
    label: "Value",
    minScore: 20,
    maxScore: 40,
    newCashPosture:
      "Value — Below long-term equilibrium; leaning above baseline DCA cadence",
    heldCoinsPosture: "Hold — Constructive multi-factor valuation backdrop",
    tone: "teal",
  },
  {
    id: "neutral",
    label: "Neutral",
    minScore: 40,
    maxScore: 60,
    newCashPosture: "Neutral — Mid-cycle equilibrium; steady baseline DCA cadence",
    heldCoinsPosture: "Hold — Balanced multi-factor risk-reward",
    tone: "slate",
  },
  {
    id: "elevated",
    label: "Elevated",
    minScore: 60,
    maxScore: 80,
    newCashPosture:
      "Elevated — Above historical trend; consider tapering fresh cash deployment",
    heldCoinsPosture:
      "Hold / Review — Monitor cycle stretch and target portfolio weight",
    tone: "amber",
  },
  {
    id: "overheated",
    label: "Overheated",
    minScore: 80,
    maxScore: 100,
    newCashPosture:
      "Overheated — Stretched across factors; consider pausing new cash and building dry powder",
    heldCoinsPosture:
      "Risk Management — Asymmetric downside risk; consider rebalancing above target",
    tone: "rose",
  },
] as const;

export const CORE_SIGNAL_WEIGHTS: Readonly<Record<SignalId, number>> = {
  "power-law": 0.2,
  "onchain-mvrv": 0.2,
  "technical-sma": 0.2,
  "macro-liquidity": 0.2,
  "derivatives-funding": 0.2,
};

export interface RegimeBreakTrigger {
  benchmark: "sma-200w" | "cycle-lows";
  label: string;
  gapPct: number;
  thresholdPct: number;
}

export interface RegimeBreakAlert {
  active: boolean;
  triggers: RegimeBreakTrigger[];
  caveat: string;
}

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
  hashRate?: number | null;
}

export interface GoldDailySeedRow {
  date: ISODate;
  closeUsd: number;
  filled: boolean;
  sourceDate: ISODate;
}

export interface MacroDailySeedRow {
  date: ISODate;
  walclMillions: number;
  wtregenMillions: number;
  rrpBillions: number;
  netLiquidityMillions: number;
  netLiquidityYoYPct: number | null;
  nfci: number;
  walclDate: ISODate;
  wtregenDate?: ISODate;
  nfciDate: ISODate;
}

export interface FundingDailySeedRow {
  date: ISODate;
  annualizedPct: number | null;
  sampleHours: number;
  source: string | null;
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
  minerElecFloor: number | null;
  minerProdCost: number | null;
}

export interface DailyModelGaps {
  powerLawPct: number;
  cycleLowsPct: number | null;
  logLogPeaksPct: number | null;
  sma200wRatio: number | null;
  mayerMultiple: number | null;
  /** 4-year (1,460-day) trend-adjusted BTC/Gold log-ratio Z-score (reformulated v3 overlay). */
  btcGoldZ4y: number | null;
  /** Legacy alias kept for chart sub-panel compatibility (equals btcGoldZ4y). */
  btcGoldZ52w: number | null;
  /** Spot Price / Miner Electrical Floor multiple (non-voting supply-side floor). */
  minerElecRatio: number | null;
}

export interface DailySignalScores {
  "power-law": number;
  "onchain-mvrv": number | null;
  "technical-sma": number | null;
  "macro-liquidity": number | null;
  "derivatives-funding": number | null;
}

export interface DailyOverlayScores {
  "cycle-lows": number | null;
  "log-log-peaks": number | null;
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
  netLiquidityMillions: number | null;
  netLiquidityYoYPct: number | null;
  nfci: number | null;
  funding30dAnnPct: number | null;
  compositeScore: number;
  models: DailyModelValues;
  gaps: DailyModelGaps;
  signalScores: DailySignalScores;
  overlayScores: DailyOverlayScores;
}

export interface HistoryDocument {
  schemaVersion: 3;
  generatedAt: ISOTimestamp;
  startDate: ISODate;
  endDate: ISODate;
  rowCount: number;
  rows: HistoryDailyRow[];
}

export interface HistoryColumns {
  date: ISODate[];
  price: number[];
  mvrv: Array<number | null>;
  realizedPrice: Array<number | null>;
  blockHeight: number[];
  gold: number[];
  goldFilled: boolean[];
  sma200d: Array<number | null>;
  sma200w: Array<number | null>;
  vol90: Array<number | null>;
  vol365: Array<number | null>;
  netLiquidityMillions: Array<number | null>;
  netLiquidityYoYPct: Array<number | null>;
  nfci: Array<number | null>;
  funding30dAnnPct: Array<number | null>;
  compositeScore: number[];
  powerLawFair: number[];
  cycleLowsFloor: Array<number | null>;
  logLogPeak: Array<number | null>;
  logLogTrough: Array<number | null>;
  linearCeiling: Array<number | null>;
  linearFloor: Array<number | null>;
  minerElecFloor: Array<number | null>;
  minerProdCost: Array<number | null>;
  powerLawPct: number[];
  cycleLowsPct: Array<number | null>;
  logLogPeaksPct: Array<number | null>;
  sma200wRatio: Array<number | null>;
  mayerMultiple: Array<number | null>;
  btcGoldZ4y: Array<number | null>;
  minerElecRatio: Array<number | null>;
  scorePowerLaw: number[];
  scoreOnchainMvrv: Array<number | null>;
  scoreTechnicalSma: Array<number | null>;
  scoreMacroLiquidity: Array<number | null>;
  scoreDerivativesFunding: Array<number | null>;
  overlayCycleLows: Array<number | null>;
  overlayLogLogPeaks: Array<number | null>;
  overlayBtcGold: Array<number | null>;
}

export interface ColumnarHistoryDocument {
  schemaVersion: 3;
  encoding: "columnar";
  generatedAt: ISOTimestamp;
  startDate: ISODate;
  endDate: ISODate;
  rowCount: number;
  columns: HistoryColumns;
}

export type WireHistoryDocument = HistoryDocument | ColumnarHistoryDocument;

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
  outcomeNote?: string;
}

export interface BacktestHorizonStats {
  horizonYears: 1 | 2 | 4;
  /** Number of eligible days in the regime (all-days sample). */
  dayCount: number;
  /** Number of declustered, anchor-locked non-overlapping horizon episodes. */
  episodeCount: number;
  /** Number of declustered episodes whose within-episode median return > 0. */
  winCount: number;
  /** All-days win rate across eligible days in the regime (0..1). */
  winRate: number;
  /** Episode-level win rate (winCount / episodeCount, 0..1). */
  episodeWinRate: number;
  /** Wilson 90% lower confidence bound from episode winCount / episodeCount (0..1). */
  wilson90Lower: number;
  /** Primary metric: All-Days Regime Median forward return (%). */
  medianReturnPct: number;
  /** All-Days P25 forward return (%). */
  p25ReturnPct: number;
  /** All-Days P75 forward return (%). */
  p75ReturnPct: number;
  /** Secondary sub-metric: Median across declustered episodes of each episode's within-episode median return (%). */
  independentEpisodeMedian: number;
  /** Window-matched Unconditional BTC Base Rate all-days median return (%). */
  baseRateMedianReturnPct: number;
  /** Excess return vs matched-window unconditional base rate (medianReturnPct - baseRateMedianReturnPct). */
  deltaVsBaseRatePct: number;
  /** True when episodeCount < 5 (UI displays Low Sample badge). */
  lowSample: boolean;
}

export interface UnconditionalBaseRateRow {
  label: string;
  startDate: ISODate;
  endDate: ISODate;
  totalDays: number;
  horizons: BacktestHorizonStats[];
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
  endDate: ISODate;
  valueThresholdScore: number;
  overheatedThresholdScore: number;
  baseRateHorizons: BacktestHorizonStats[];
  horizons: BacktestHorizonStats[];
  overheatedHorizons: BacktestHorizonStats[];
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

export interface IndependenceStats {
  sampleCount: number;
  startDate: ISODate;
  endDate: ISODate;
  pc1VariancePct: number;
  pc12VariancePct: number;
  pcaNeff: number;
  meucciMinTorsionEnb: number;
  factorRiskContributionsPct: Record<string, number>;
}

export interface ArchitectureIndependenceSummary {
  factorWeights: {
    valuationPct: number;
    macroLiquidityPct: number;
    derivativesFundingPct: number;
  };
  halfLivesDays: {
    valuation: number;
    macroLiquidity: number;
    derivativesFunding: number;
  };
  pillars5Levels: IndependenceStats;
  pillars5Changes30d: IndependenceStats;
  factorBlocks3Levels: IndependenceStats;
  factorBlocks3Changes30d: IndependenceStats;
}

export interface ModelMetadata {
  id: AllModelId;
  name: string;
  shortName: string;
  category: "core" | "overlay";
  factorBucket?: "valuation" | "macro-liquidity" | "derivatives-funding";
  weight: number;
  summary: string;
  formula: string;
  whereItBreaks: string;
}

export interface MinerFloorMilestone {
  date: ISODate;
  jPerTh: number;
  hardwareNote: string;
}

export interface MinerFloorBreachStats {
  thresholdRatio: number;
  totalDays: number;
  totalEpisodes: number;
  forward1y: BacktestHorizonStats;
}

export interface MinerFloorSummary {
  modelVersion: string;
  assumptions: {
    electricityRateUsdPerKwh: number;
    pue: number;
    elecToTotalCostRatio: number;
    hashRateSmaDays: number;
    asicEraStartDate: ISODate;
  };
  latest: {
    asOfDate: ISODate;
    hashRateEh: number | null;
    fleetEfficiencyJPerTh: number | null;
    nominalDailyIssuanceBtc: number;
    minerElecFloor: number | null;
    minerProdCost: number | null;
    minerElecRatio: number | null;
    puellMultiple: number | null;
    puell50Price: number | null;
  };
  milestones: MinerFloorMilestone[];
  floorStats: {
    below125x: MinerFloorBreachStats;
    below100x: MinerFloorBreachStats;
  };
  puellStats: {
    smaWindowDays: number;
    below050x: MinerFloorBreachStats;
  };
}

export interface ModelsDocument {
  schemaVersion: 3;
  generatedAt: ISOTimestamp;
  asOfDate: ISODate;
  metadata: ModelMetadata[];
  independence: ArchitectureIndependenceSummary;
  powerLaw: {
    fullHistory: OlsFitStats;
    post2013: OlsFitStats | null;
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
  minerFloor: MinerFloorSummary;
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
    baseRate: UnconditionalBaseRateRow;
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
  macroLiquidity: ISOTimestamp;
  derivativesFunding: ISOTimestamp;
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
  note?: string;
}

export interface LiveOverlayReading {
  id: "cycle-lows" | "log-log-peaks" | "btc-gold" | "miner-floor";
  name: string;
  score: number | null;
  modelValue: number | null;
  secondaryModelValue?: number | null;
  gapPct: number | null;
  ratio?: number | null;
  puellMultiple?: number | null;
  puell50Price?: number | null;
  asOfDate?: ISODate;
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
  schemaVersion: 3;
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
    regimeBreak: RegimeBreakAlert;
    consensus: {
      valueCount: number;
      neutralCount: number;
      overheatedCount: number;
      totalSignals: number;
      summary: string;
    };
  };
  signals: LiveSignalReading[];
  overlays: LiveOverlayReading[];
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
}

export interface SummaryDocument {
  schemaVersion: 3;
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
  regimeBreakActive: boolean;
  regimeBreakCaveat?: string;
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
