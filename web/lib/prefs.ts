import {
  CORE_SIGNAL_IDS,
  DEFAULT_WEIGHT_TOLERANCE,
  normalizeSignalWeights,
} from "../../shared/composite.ts";
import { addDays, clamp, roundTo } from "../../shared/math.ts";
import {
  CORE_SIGNAL_WEIGHTS,
  SEED_START_DATE,
  type ChartPresetId,
  type ISODate,
  type SignalId,
  type SubPanelId,
} from "../../shared/types.ts";

export const PREFS_STORAGE_KEY = "btc-insights:prefs:v1";
export const SIZING_STORAGE_KEY = "btc-insights:sizing:v1";
export const PREFS_SCHEMA_VERSION = 1 as const;

export type SignalWeightsMap = Record<SignalId, number>;

export const DEFAULT_SIGNAL_WEIGHTS: Readonly<SignalWeightsMap> = {
  ...CORE_SIGNAL_WEIGHTS,
};

export const MIN_CHART_DATE: ISODate = SEED_START_DATE; // "2010-07-18"
export const MAX_CHART_DATE: ISODate = "2045-12-31";
export const DEFAULT_FUTURE_END_DATE: ISODate = "2040-12-31";

export type ThemeMode = "dark" | "light";
export type YAxisScale = "log" | "linear";
export type XAxisMode = "time" | "log-block-height";
export type SubPanelChoice = SubPanelId | "hidden";
export type TimeRangePresetId =
  | "1Y"
  | "cycle"
  | "2017-2035"
  | "all"
  | "all-2040"
  | "custom";

export const OVERLAY_KEYS = [
  "powerLaw",
  "cycleLows",
  "logLogPeaks",
  "realizedPrice",
  "deepCapitulation",
  "sma200w",
  "minerFloor",
  "sma200d",
  "linearChannel",
  "semiLogCagr",
  "volCorridor",
  "cowenMilestones",
] as const;

export type ChartOverlayKey = (typeof OVERLAY_KEYS)[number];
export type VisibleOverlaysMap = Record<ChartOverlayKey, boolean>;

export interface OverlaySpec {
  key: ChartOverlayKey;
  label: string;
  shortLabel: string;
  colorDark: string;
  colorLight: string;
  category: "core" | "floor" | "projection" | "macro";
  description: string;
}

export const OVERLAY_SPECS: readonly OverlaySpec[] = [
  {
    key: "powerLaw",
    label: "Power Law Fair Value",
    shortLabel: "Power Law",
    colorDark: "#38bdf8",
    colorLight: "#0284c7",
    category: "core",
    description: "Expanding OLS log-log trend against days since Genesis",
  },
  {
    key: "cycleLows",
    label: "Cycle Lows Floor (Krueger)",
    shortLabel: "Cycle Lows",
    colorDark: "#10b981",
    colorLight: "#047857",
    category: "floor",
    description: "Block-height log-log OLS floor across historical bear bottoms",
  },
  {
    key: "logLogPeaks",
    label: "Diminishing Log-Log Band",
    shortLabel: "Log-Log Peaks",
    colorDark: "#f43f5e",
    colorLight: "#be123c",
    category: "core",
    description: "Post-2017 institutional diminishing-return peak & trough channel",
  },
  {
    key: "realizedPrice",
    label: "Realized Price (MVRV 1.0×)",
    shortLabel: "Realized Price",
    colorDark: "#a855f7",
    colorLight: "#7e22ce",
    category: "floor",
    description: "Aggregate on-chain UTXO cost basis (Price / MVRV)",
  },
  {
    key: "deepCapitulation",
    label: "0.75× Deep Capitulation Band",
    shortLabel: "0.75× Capitulation",
    colorDark: "#34d399",
    colorLight: "#059669",
    category: "floor",
    description: "Historical bear-floor capitulation zone below Realized Price",
  },
  {
    key: "sma200w",
    label: "200-Week SMA",
    shortLabel: "200W SMA",
    colorDark: "#eab308",
    colorLight: "#a16207",
    category: "floor",
    description: "1,400-day simple moving average macro support",
  },
  {
    key: "minerFloor",
    label: "Miner Electrical Floor & All-In Cost",
    shortLabel: "Miner Floor",
    colorDark: "#06b6d4",
    colorLight: "#0e7490",
    category: "floor",
    description:
      "Causal non-circular miner electrical floor ($0.05/kWh, 1.10 PUE) & all-in production cost band (÷0.60)",
  },
  {
    key: "sma200d",
    label: "200-Day SMA (Mayer)",
    shortLabel: "200D SMA",
    colorDark: "#fb923c",
    colorLight: "#c2410c",
    category: "core",
    description: "200-day moving average baseline for Mayer Multiple",
  },
  {
    key: "linearChannel",
    label: "Linear Channel (Martis)",
    shortLabel: "Linear Channel",
    colorDark: "#e879f9",
    colorLight: "#a21caf",
    category: "projection",
    description: "Arithmetic ceiling (+$13.3k/yr) & floor (+$3.14k/yr) channel",
  },
  {
    key: "semiLogCagr",
    label: "Semi-Log CAGR (~27%)",
    shortLabel: "Semi-Log CAGR",
    colorDark: "#22d3ee",
    colorLight: "#0e7490",
    category: "projection",
    description: "Constant ~26.9% annual exponential reference trajectory",
  },
  {
    key: "volCorridor",
    label: "2030s Vol-Compressed Corridor",
    shortLabel: "2030s Vol Corridor",
    colorDark: "#818cf8",
    colorLight: "#4338ca",
    category: "projection",
    description: "Volatility-decay compressed forward price corridor (2027–2040)",
  },
  {
    key: "cowenMilestones",
    label: "Cowen Milestones & Bear Analogues",
    shortLabel: "Cowen Roadmap",
    colorDark: "#f59e0b",
    colorLight: "#b45309",
    category: "macro",
    description: "Apr 2020 macro targets ($100k / $300k–$500k / $1M) & 2018/2022 bear analogues",
  },
] as const;

export const OVERLAY_SPEC_MAP: Readonly<Record<ChartOverlayKey, OverlaySpec>> =
  Object.fromEntries(OVERLAY_SPECS.map((s) => [s.key, s])) as Record<
    ChartOverlayKey,
    OverlaySpec
  >;

function buildOverlayMask(
  enabled: readonly ChartOverlayKey[],
): VisibleOverlaysMap {
  const set = new Set<ChartOverlayKey>(enabled);
  const out = {} as VisibleOverlaysMap;
  for (const key of OVERLAY_KEYS) {
    out[key] = set.has(key);
  }
  return out;
}

export interface ChartPresetSpec {
  id: ChartPresetId;
  label: string;
  shortLabel: string;
  description: string;
  yAxis: YAxisScale;
  xAxis: XAxisMode;
  dateFrom: ISODate;
  dateTo: ISODate;
  futureHorizon: boolean;
  cyclePhaseShading: boolean;
  extremeMarkers: boolean;
  subPanel: SubPanelChoice;
  visibleOverlays: VisibleOverlaysMap;
}

export const CHART_PRESETS: readonly ChartPresetSpec[] = [
  {
    id: "full-atlas",
    label: "Full Atlas",
    shortLabel: "Full Atlas",
    description:
      "Core structural models + 2030s volatility-compressed corridor (2010–2038, Log)",
    yAxis: "log",
    xAxis: "time",
    dateFrom: "2010-07-18",
    dateTo: "2038-12-31",
    futureHorizon: true,
    cyclePhaseShading: false,
    extremeMarkers: true,
    subPanel: "composite",
    visibleOverlays: buildOverlayMask([
      "powerLaw",
      "cycleLows",
      "logLogPeaks",
      "realizedPrice",
      "sma200w",
      "volCorridor",
    ]),
  },
  {
    id: "bear-floor-hunter",
    label: "Bear Floor Hunter",
    shortLabel: "Bear Floor",
    description:
      "Cycle Lows Power Law + Realized Price + 200W SMA + 0.75× Deep Capitulation + Miner Electrical Floor (2014–2027)",
    yAxis: "log",
    xAxis: "time",
    dateFrom: "2014-01-01",
    dateTo: "2027-12-31",
    futureHorizon: true,
    cyclePhaseShading: false,
    extremeMarkers: true,
    subPanel: "mvrv",
    visibleOverlays: buildOverlayMask([
      "cycleLows",
      "realizedPrice",
      "deepCapitulation",
      "sma200w",
      "minerFloor",
    ]),
  },
  {
    id: "cycle-lows-log-log",
    label: "Cycle Lows (Krueger Log-Log)",
    shortLabel: "Krueger Log-Log",
    description:
      "Log Block Height × Log Price spotlighting historical bear lows, OLS floor & live spot",
    yAxis: "log",
    xAxis: "log-block-height",
    dateFrom: "2010-07-18",
    dateTo: "2038-12-31",
    futureHorizon: true,
    cyclePhaseShading: false,
    extremeMarkers: true,
    subPanel: "composite",
    visibleOverlays: buildOverlayMask(["cycleLows", "powerLaw"]),
  },
  {
    id: "linear-channel",
    label: "Linear Channel (Martis)",
    shortLabel: "Linear Channel",
    description:
      "Arithmetic price ceiling/floor & ~77–80% implied drawdown channel (2017–2031, Linear)",
    yAxis: "linear",
    xAxis: "time",
    dateFrom: "2017-01-01",
    dateTo: "2031-12-31",
    futureHorizon: true,
    cyclePhaseShading: false,
    extremeMarkers: true,
    subPanel: "composite",
    visibleOverlays: buildOverlayMask(["linearChannel", "sma200w"]),
  },
  {
    id: "projections-vol",
    label: "2030s Projections & Vol",
    shortLabel: "2030s & Vol",
    description:
      "Linear vs. Log-Log vs. Semi-Log trajectories + Vol-Compressed Corridor + Volatility Decay",
    yAxis: "log",
    xAxis: "time",
    dateFrom: "2017-01-01",
    dateTo: "2040-12-31",
    futureHorizon: true,
    cyclePhaseShading: false,
    extremeMarkers: false,
    subPanel: "volatility",
    visibleOverlays: buildOverlayMask([
      "powerLaw",
      "logLogPeaks",
      "linearChannel",
      "semiLogCagr",
      "volCorridor",
    ]),
  },
  {
    id: "cowen-roadmap",
    label: "Cowen Macro Roadmap",
    shortLabel: "Cowen Roadmap",
    description:
      "4-year cycle phase shading + Cowen Apr 2020 milestones + 2018/2022 bear analogue tracker (2018–2042)",
    yAxis: "log",
    xAxis: "time",
    dateFrom: "2018-01-01",
    dateTo: "2042-12-31",
    futureHorizon: true,
    cyclePhaseShading: true,
    extremeMarkers: true,
    subPanel: "composite",
    visibleOverlays: buildOverlayMask([
      "powerLaw",
      "logLogPeaks",
      "cowenMilestones",
    ]),
  },
] as const;

export const CHART_PRESET_MAP: Readonly<Record<ChartPresetId, ChartPresetSpec>> =
  Object.fromEntries(CHART_PRESETS.map((p) => [p.id, p])) as Record<
    ChartPresetId,
    ChartPresetSpec
  >;

export const SUB_PANEL_OPTIONS: ReadonlyArray<{
  id: SubPanelChoice;
  label: string;
  shortLabel: string;
}> = [
  { id: "composite", label: "Composite Score (0–100)", shortLabel: "Composite" },
  {
    id: "volatility",
    label: "Realized Volatility & 2045 Decay",
    shortLabel: "Volatility",
  },
  { id: "mvrv", label: "MVRV Ratio (Price / RP)", shortLabel: "MVRV" },
  {
    id: "btc-gold",
    label: "BTC / Gold 4Y Valuation Z-Score",
    shortLabel: "BTC / Gold",
  },
  { id: "hidden", label: "Hidden", shortLabel: "Hidden" },
] as const;

export const TIME_RANGE_BUTTONS: ReadonlyArray<{
  id: Exclude<TimeRangePresetId, "custom">;
  label: string;
}> = [
  { id: "1Y", label: "1Y" },
  { id: "cycle", label: "Cycle" },
  { id: "2017-2035", label: "2017–2035" },
  { id: "all", label: "All" },
  { id: "all-2040", label: "All + 2040" },
] as const;

export interface UserPrefs {
  version: typeof PREFS_SCHEMA_VERSION;
  theme: ThemeMode;
  preset: ChartPresetId | "custom";
  visibleOverlays: VisibleOverlaysMap;
  yAxis: YAxisScale;
  xAxis: XAxisMode;
  futureHorizon: boolean;
  cyclePhaseShading: boolean;
  extremeMarkers: boolean;
  timeRangePreset: TimeRangePresetId;
  dateFrom: ISODate;
  dateTo: ISODate;
  subPanel: SubPanelChoice;
  customSignalWeights: SignalWeightsMap;
}

const DEFAULT_PRESET = CHART_PRESET_MAP["full-atlas"];

export const DEFAULT_PREFS: UserPrefs = {
  version: PREFS_SCHEMA_VERSION,
  theme: "dark",
  preset: "full-atlas",
  visibleOverlays: { ...DEFAULT_PRESET.visibleOverlays },
  yAxis: DEFAULT_PRESET.yAxis,
  xAxis: DEFAULT_PRESET.xAxis,
  futureHorizon: DEFAULT_PRESET.futureHorizon,
  cyclePhaseShading: DEFAULT_PRESET.cyclePhaseShading,
  extremeMarkers: DEFAULT_PRESET.extremeMarkers,
  timeRangePreset: "custom",
  dateFrom: DEFAULT_PRESET.dateFrom,
  dateTo: DEFAULT_PRESET.dateTo,
  subPanel: DEFAULT_PRESET.subPanel,
  customSignalWeights: { ...DEFAULT_SIGNAL_WEIGHTS },
};

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const VALID_PRESET_IDS = new Set<string>(CHART_PRESETS.map((p) => p.id));
const VALID_SUB_PANELS = new Set<string>(SUB_PANEL_OPTIONS.map((s) => s.id));
const VALID_TIME_RANGES = new Set<string>([
  "1Y",
  "cycle",
  "2017-2035",
  "all",
  "all-2040",
  "custom",
]);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidIsoDate(value: unknown): value is ISODate {
  if (typeof value !== "string" || !ISO_DATE_RE.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(ms)) return false;
  return new Date(ms).toISOString().slice(0, 10) === value;
}

function clampIsoDate(date: ISODate): ISODate {
  if (date < MIN_CHART_DATE) return MIN_CHART_DATE;
  if (date > MAX_CHART_DATE) return MAX_CHART_DATE;
  return date;
}

export function normalizeDateWindow(
  rawFrom: unknown,
  rawTo: unknown,
  fallbackFrom: ISODate = DEFAULT_PREFS.dateFrom,
  fallbackTo: ISODate = DEFAULT_PREFS.dateTo,
): { dateFrom: ISODate; dateTo: ISODate } {
  const from = isValidIsoDate(rawFrom) ? clampIsoDate(rawFrom) : fallbackFrom;
  const to = isValidIsoDate(rawTo) ? clampIsoDate(rawTo) : fallbackTo;
  if (from >= to) {
    return { dateFrom: fallbackFrom, dateTo: fallbackTo };
  }
  return { dateFrom: from, dateTo: to };
}

function overlaysEqual(
  a: Readonly<VisibleOverlaysMap>,
  b: Readonly<VisibleOverlaysMap>,
): boolean {
  for (const key of OVERLAY_KEYS) {
    if (Boolean(a[key]) !== Boolean(b[key])) return false;
  }
  return true;
}

export function detectMatchingPreset(
  prefs: Omit<
    UserPrefs,
    "preset" | "version" | "theme" | "timeRangePreset" | "customSignalWeights"
  >,
): ChartPresetId | "custom" {
  for (const preset of CHART_PRESETS) {
    if (
      prefs.yAxis === preset.yAxis &&
      prefs.xAxis === preset.xAxis &&
      prefs.dateFrom === preset.dateFrom &&
      prefs.dateTo === preset.dateTo &&
      prefs.futureHorizon === preset.futureHorizon &&
      prefs.cyclePhaseShading === preset.cyclePhaseShading &&
      prefs.extremeMarkers === preset.extremeMarkers &&
      prefs.subPanel === preset.subPanel &&
      overlaysEqual(prefs.visibleOverlays, preset.visibleOverlays)
    ) {
      return preset.id;
    }
  }
  return "custom";
}

const LEGACY_V2_SIGNAL_KEYS = [
  "cycle-lows",
  "log-log-peaks",
  "btc-gold",
] as const;

export function sanitizeSignalWeights(
  raw: unknown,
  fallback: Readonly<SignalWeightsMap> = DEFAULT_SIGNAL_WEIGHTS,
): SignalWeightsMap {
  const out: SignalWeightsMap = { ...fallback };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return out;
  }
  const obj = raw as Record<string, unknown>;
  // Cleanly migrate legacy v2 weight objects (which contained cycle-lows/log-log-peaks/btc-gold
  // or lacked both v3 macro/funding pillar keys) back to v3 defaults instead of producing
  // partial corrupted weights (e.g. 15/20/15/20/20 = 90%).
  const hasLegacyV2Key = LEGACY_V2_SIGNAL_KEYS.some((key) =>
    Object.prototype.hasOwnProperty.call(obj, key),
  );
  const hasAnyV3NewPillarKey =
    Object.prototype.hasOwnProperty.call(obj, "macro-liquidity") ||
    Object.prototype.hasOwnProperty.call(obj, "derivatives-funding");
  if (hasLegacyV2Key || !hasAnyV3NewPillarKey) {
    return out;
  }
  for (const id of CORE_SIGNAL_IDS) {
    const val = obj[id];
    if (typeof val === "number" && Number.isFinite(val)) {
      out[id] = roundTo(clamp(val, 0, 1), 4);
    }
  }
  return out;
}

export function hasCustomSignalWeights(
  weights: Readonly<SignalWeightsMap>,
): boolean {
  const norm = normalizeSignalWeights(weights);
  if (!norm) return true;
  for (const id of CORE_SIGNAL_IDS) {
    if (
      Math.abs(norm[id] - DEFAULT_SIGNAL_WEIGHTS[id]) >
      DEFAULT_WEIGHT_TOLERANCE
    ) {
      return true;
    }
  }
  return false;
}

export function sanitizePrefs(
  raw: unknown,
  fallback: UserPrefs = DEFAULT_PREFS,
): UserPrefs {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return clonePrefs(fallback);
  }
  const obj = raw as Record<string, unknown>;

  const theme: ThemeMode =
    obj.theme === "light" || obj.theme === "dark" ? obj.theme : fallback.theme;

  const yAxis: YAxisScale =
    obj.yAxis === "linear" || obj.yAxis === "log" ? obj.yAxis : fallback.yAxis;

  const xAxis: XAxisMode =
    obj.xAxis === "log-block-height" || obj.xAxis === "time"
      ? obj.xAxis
      : fallback.xAxis;

  const futureHorizon =
    typeof obj.futureHorizon === "boolean"
      ? obj.futureHorizon
      : fallback.futureHorizon;

  const cyclePhaseShading =
    typeof obj.cyclePhaseShading === "boolean"
      ? obj.cyclePhaseShading
      : fallback.cyclePhaseShading;

  const extremeMarkers =
    typeof obj.extremeMarkers === "boolean"
      ? obj.extremeMarkers
      : fallback.extremeMarkers;

  const subPanel: SubPanelChoice =
    typeof obj.subPanel === "string" && VALID_SUB_PANELS.has(obj.subPanel)
      ? (obj.subPanel as SubPanelChoice)
      : fallback.subPanel;

  const timeRangePreset: TimeRangePresetId =
    typeof obj.timeRangePreset === "string" &&
    VALID_TIME_RANGES.has(obj.timeRangePreset)
      ? (obj.timeRangePreset as TimeRangePresetId)
      : fallback.timeRangePreset;

  const { dateFrom, dateTo } = normalizeDateWindow(
    obj.dateFrom,
    obj.dateTo,
    fallback.dateFrom,
    fallback.dateTo,
  );

  const rawOverlays =
    obj.visibleOverlays &&
    typeof obj.visibleOverlays === "object" &&
    !Array.isArray(obj.visibleOverlays)
      ? (obj.visibleOverlays as Record<string, unknown>)
      : null;

  const visibleOverlays = { ...fallback.visibleOverlays };
  if (rawOverlays) {
    for (const key of OVERLAY_KEYS) {
      if (typeof rawOverlays[key] === "boolean") {
        visibleOverlays[key] = rawOverlays[key] as boolean;
      }
    }
    // Clean migration for saved Bear Floor Hunter prefs persisted before minerFloor existed
    if (
      obj.preset === "bear-floor-hunter" &&
      !Object.prototype.hasOwnProperty.call(rawOverlays, "minerFloor")
    ) {
      visibleOverlays.minerFloor =
        CHART_PRESET_MAP["bear-floor-hunter"].visibleOverlays.minerFloor;
    }
  }

  const matched = detectMatchingPreset({
    visibleOverlays,
    yAxis,
    xAxis,
    futureHorizon,
    cyclePhaseShading,
    extremeMarkers,
    dateFrom,
    dateTo,
    subPanel,
  });

  const preset: ChartPresetId | "custom" = matched;

  const customSignalWeights = sanitizeSignalWeights(
    obj.customSignalWeights,
    fallback.customSignalWeights,
  );

  return {
    version: PREFS_SCHEMA_VERSION,
    theme,
    preset,
    visibleOverlays,
    yAxis,
    xAxis,
    futureHorizon,
    cyclePhaseShading,
    extremeMarkers,
    timeRangePreset,
    dateFrom,
    dateTo,
    subPanel,
    customSignalWeights,
  };
}

export function clonePrefs(prefs: UserPrefs): UserPrefs {
  return {
    ...prefs,
    visibleOverlays: { ...prefs.visibleOverlays },
    customSignalWeights: { ...prefs.customSignalWeights },
  };
}

export function applyPreset(
  current: UserPrefs,
  presetId: ChartPresetId,
): UserPrefs {
  const spec = CHART_PRESET_MAP[presetId] ?? DEFAULT_PRESET;
  return {
    version: PREFS_SCHEMA_VERSION,
    theme: current.theme,
    preset: spec.id,
    visibleOverlays: { ...spec.visibleOverlays },
    yAxis: spec.yAxis,
    xAxis: spec.xAxis,
    futureHorizon: spec.futureHorizon,
    cyclePhaseShading: spec.cyclePhaseShading,
    extremeMarkers: spec.extremeMarkers,
    timeRangePreset: "custom",
    dateFrom: spec.dateFrom,
    dateTo: spec.dateTo,
    subPanel: spec.subPanel,
    customSignalWeights: { ...current.customSignalWeights },
  };
}

export function updatePrefs(
  current: UserPrefs,
  patch: Partial<Omit<UserPrefs, "version" | "preset">>,
): UserPrefs {
  const merged: UserPrefs = {
    ...current,
    ...patch,
    version: PREFS_SCHEMA_VERSION,
    visibleOverlays: patch.visibleOverlays
      ? { ...patch.visibleOverlays }
      : { ...current.visibleOverlays },
    customSignalWeights: patch.customSignalWeights
      ? sanitizeSignalWeights(
          patch.customSignalWeights,
          current.customSignalWeights,
        )
      : { ...current.customSignalWeights },
  };
  const { dateFrom, dateTo } = normalizeDateWindow(
    merged.dateFrom,
    merged.dateTo,
    current.dateFrom,
    current.dateTo,
  );
  merged.dateFrom = dateFrom;
  merged.dateTo = dateTo;
  merged.preset = detectMatchingPreset(merged);
  return merged;
}

export function toggleOverlay(
  current: UserPrefs,
  key: ChartOverlayKey,
): UserPrefs {
  return updatePrefs(current, {
    visibleOverlays: {
      ...current.visibleOverlays,
      [key]: !current.visibleOverlays[key],
    },
  });
}

export function isOverlaySoloed(
  visibleOverlays: Readonly<VisibleOverlaysMap>,
  key: ChartOverlayKey,
): boolean {
  if (!visibleOverlays[key]) return false;
  for (const k of OVERLAY_KEYS) {
    if (k !== key && visibleOverlays[k]) return false;
  }
  return true;
}

export function soloOverlay(
  current: UserPrefs,
  key: ChartOverlayKey,
  restoreOverlays?: VisibleOverlaysMap | null,
): UserPrefs {
  if (isOverlaySoloed(current.visibleOverlays, key)) {
    const fallback =
      restoreOverlays ??
      (current.preset !== "custom"
        ? CHART_PRESET_MAP[current.preset].visibleOverlays
        : DEFAULT_PRESET.visibleOverlays);
    return updatePrefs(current, { visibleOverlays: { ...fallback } });
  }
  return updatePrefs(current, {
    visibleOverlays: buildOverlayMask([key]),
  });
}

export function resolveTimeRangeDates(
  rangeId: Exclude<TimeRangePresetId, "custom">,
  latestDate: ISODate,
): { dateFrom: ISODate; dateTo: ISODate; futureHorizon?: boolean } {
  const safeLatest = isValidIsoDate(latestDate) ? latestDate : "2026-12-05";
  switch (rangeId) {
    case "1Y":
      return {
        dateFrom: clampIsoDate(addDays(safeLatest, -365)),
        dateTo: safeLatest,
        futureHorizon: false,
      };
    case "cycle":
      return {
        dateFrom: clampIsoDate(addDays(safeLatest, -365 * 4)),
        dateTo: clampIsoDate(addDays(safeLatest, 365)),
        futureHorizon: true,
      };
    case "2017-2035":
      return {
        dateFrom: "2017-01-01",
        dateTo: "2035-12-31",
        futureHorizon: true,
      };
    case "all":
      return {
        dateFrom: MIN_CHART_DATE,
        dateTo: safeLatest,
        futureHorizon: false,
      };
    case "all-2040":
      return {
        dateFrom: MIN_CHART_DATE,
        dateTo: DEFAULT_FUTURE_END_DATE,
        futureHorizon: true,
      };
  }
}

export function syncDynamicTimeRange(
  prefs: UserPrefs,
  latestDate: ISODate,
): UserPrefs {
  if (
    prefs.timeRangePreset !== "1Y" &&
    prefs.timeRangePreset !== "cycle" &&
    prefs.timeRangePreset !== "all"
  ) {
    return prefs;
  }
  const resolved = resolveTimeRangeDates(prefs.timeRangePreset, latestDate);
  const nextFuture = resolved.futureHorizon ?? prefs.futureHorizon;
  if (
    prefs.dateFrom === resolved.dateFrom &&
    prefs.dateTo === resolved.dateTo &&
    prefs.futureHorizon === nextFuture
  ) {
    return prefs;
  }
  return updatePrefs(prefs, {
    dateFrom: resolved.dateFrom,
    dateTo: resolved.dateTo,
    futureHorizon: nextFuture,
    timeRangePreset: prefs.timeRangePreset,
  });
}

/**
 * Returns true if any chart preference differs from the Full Atlas defaults.
 */
export function isCustomized(prefs: UserPrefs): boolean {
  return (
    prefs.preset !== DEFAULT_PREFS.preset ||
    prefs.yAxis !== DEFAULT_PREFS.yAxis ||
    prefs.xAxis !== DEFAULT_PREFS.xAxis ||
    prefs.futureHorizon !== DEFAULT_PREFS.futureHorizon ||
    prefs.cyclePhaseShading !== DEFAULT_PREFS.cyclePhaseShading ||
    prefs.extremeMarkers !== DEFAULT_PREFS.extremeMarkers ||
    prefs.dateFrom !== DEFAULT_PREFS.dateFrom ||
    prefs.dateTo !== DEFAULT_PREFS.dateTo ||
    prefs.subPanel !== DEFAULT_PREFS.subPanel ||
    !overlaysEqual(prefs.visibleOverlays, DEFAULT_PREFS.visibleOverlays)
  );
}

/* -------------------------------------------------------------------------- */
/* localStorage Persistence                                                   */
/* -------------------------------------------------------------------------- */

function getBrowserStorage(): StorageLike | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function loadPrefsFromStorage(
  storage: StorageLike | null = getBrowserStorage(),
): UserPrefs {
  if (!storage) return clonePrefs(DEFAULT_PREFS);
  try {
    const raw = storage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return clonePrefs(DEFAULT_PREFS);
    const parsed: unknown = JSON.parse(raw);
    return sanitizePrefs(parsed, DEFAULT_PREFS);
  } catch {
    return clonePrefs(DEFAULT_PREFS);
  }
}

export function savePrefsToStorage(
  prefs: UserPrefs,
  storage: StorageLike | null = getBrowserStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
    return true;
  } catch {
    return false;
  }
}

export function savePrefsPatchToStorage(
  patch: Partial<UserPrefs>,
  storage: StorageLike | null = getBrowserStorage(),
): boolean {
  if (!storage) return false;
  const current = loadPrefsFromStorage(storage);
  const merged = updatePrefs(current, patch);
  return savePrefsToStorage(merged, storage);
}

export function clearPrefsStorage(
  storage: StorageLike | null = getBrowserStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(PREFS_STORAGE_KEY);
  } catch {
    // Ignore restricted storage environments.
  }
}

/* -------------------------------------------------------------------------- */
/* URL Hash Serializer & Parser                                               */
/* -------------------------------------------------------------------------- */

const HASH_CHART_KEYS = new Set([
  "v",
  "p",
  "ov",
  "y",
  "x",
  "f",
  "t",
  "fh",
  "cp",
  "em",
  "sp",
  "tr",
]);

export function serializePrefsToHash(prefs: UserPrefs): string {
  const params = new URLSearchParams();
  params.set("v", String(PREFS_SCHEMA_VERSION));
  params.set("p", prefs.preset);
  params.set("y", prefs.yAxis);
  params.set("x", prefs.xAxis);
  params.set("f", prefs.dateFrom);
  params.set("t", prefs.dateTo);
  params.set("fh", prefs.futureHorizon ? "1" : "0");
  params.set("cp", prefs.cyclePhaseShading ? "1" : "0");
  params.set("em", prefs.extremeMarkers ? "1" : "0");
  params.set("sp", prefs.subPanel);
  if (prefs.timeRangePreset !== "custom") {
    params.set("tr", prefs.timeRangePreset);
  }
  const activeOverlays = OVERLAY_KEYS.filter((k) => prefs.visibleOverlays[k]);
  params.set("ov", activeOverlays.length > 0 ? activeOverlays.join(",") : "none");
  return `#${params.toString()}`;
}

export function parsePrefsFromHash(
  rawHash: string,
  fallback: UserPrefs = DEFAULT_PREFS,
): { prefs: UserPrefs; hasChartConfig: boolean } {
  const trimmed = rawHash.startsWith("#") ? rawHash.slice(1) : rawHash;
  if (!trimmed) {
    return { prefs: clonePrefs(fallback), hasChartConfig: false };
  }

  const params = new URLSearchParams(trimmed);
  let hasRecognizedKey = false;
  for (const key of params.keys()) {
    if (HASH_CHART_KEYS.has(key)) {
      hasRecognizedKey = true;
      break;
    }
  }
  if (!hasRecognizedKey) {
    return { prefs: clonePrefs(fallback), hasChartConfig: false };
  }

  // Start from the specified preset if valid, otherwise from fallback.
  const presetParam = params.get("p");
  let base: UserPrefs =
    presetParam && VALID_PRESET_IDS.has(presetParam)
      ? applyPreset(fallback, presetParam as ChartPresetId)
      : clonePrefs(fallback);

  const patch: Record<string, unknown> = {
    theme: base.theme,
    yAxis: base.yAxis,
    xAxis: base.xAxis,
    dateFrom: base.dateFrom,
    dateTo: base.dateTo,
    futureHorizon: base.futureHorizon,
    cyclePhaseShading: base.cyclePhaseShading,
    extremeMarkers: base.extremeMarkers,
    subPanel: base.subPanel,
    timeRangePreset: base.timeRangePreset,
    visibleOverlays: { ...base.visibleOverlays },
  };

  const th = params.get("th");
  if (th === "dark" || th === "light") patch.theme = th;

  const y = params.get("y");
  if (y === "log" || y === "linear") patch.yAxis = y;

  const x = params.get("x");
  if (x === "time" || x === "log-block-height") patch.xAxis = x;

  const f = params.get("f");
  const t = params.get("t");
  if (f !== null) patch.dateFrom = f;
  if (t !== null) patch.dateTo = t;

  const fh = params.get("fh");
  if (fh === "1" || fh === "0") patch.futureHorizon = fh === "1";

  const cp = params.get("cp");
  if (cp === "1" || cp === "0") patch.cyclePhaseShading = cp === "1";

  const em = params.get("em");
  if (em === "1" || em === "0") patch.extremeMarkers = em === "1";

  const sp = params.get("sp");
  if (sp && VALID_SUB_PANELS.has(sp)) patch.subPanel = sp;

  const tr = params.get("tr");
  if (tr && VALID_TIME_RANGES.has(tr)) {
    patch.timeRangePreset = tr;
  } else if (f !== null || t !== null) {
    patch.timeRangePreset = "custom";
  }

  const ov = params.get("ov");
  if (ov !== null) {
    const tokens =
      ov === "none" || ov.trim() === ""
        ? []
        : ov
            .split(",")
            .map((s) => s.trim())
            .filter((s): s is ChartOverlayKey =>
              (OVERLAY_KEYS as readonly string[]).includes(s),
            );
    patch.visibleOverlays = buildOverlayMask(tokens);
  }

  return {
    prefs: sanitizePrefs(patch, base),
    hasChartConfig: true,
  };
}

/**
 * Resolves initial user preferences on app startup:
 * URL hash overrides localStorage if chart config parameters are present.
 */
export function resolveInitialPrefs(
  rawHash: string,
  storage: StorageLike | null = getBrowserStorage(),
): { prefs: UserPrefs; fromHash: boolean } {
  const stored = loadPrefsFromStorage(storage);
  const fromHash = parsePrefsFromHash(rawHash, stored);
  if (fromHash.hasChartConfig) {
    return { prefs: fromHash.prefs, fromHash: true };
  }
  return { prefs: stored, fromHash: false };
}

export function buildShareableUrl(prefs: UserPrefs, baseUrl: string): string {
  const withoutHash = baseUrl.split("#")[0];
  return `${withoutHash}${serializePrefsToHash(prefs)}`;
}

/* -------------------------------------------------------------------------- */
/* Local-Only Portfolio Sizing Preferences (Never Leaves Browser)             */
/* -------------------------------------------------------------------------- */

export type BudgetCadence = "weekly" | "monthly";

export interface LocalSizingPrefs {
  budgetUsd: number;
  cadence: BudgetCadence;
  dryPowderUsd: number | null;
  targetAllocationPct: number | null;
  currentAllocationPct: number | null;
}

export const DEFAULT_LOCAL_SIZING: LocalSizingPrefs = {
  budgetUsd: 250,
  cadence: "weekly",
  dryPowderUsd: null,
  targetAllocationPct: 10,
  currentAllocationPct: null,
};

export function sanitizeLocalSizing(
  raw: unknown,
  fallback: LocalSizingPrefs = DEFAULT_LOCAL_SIZING,
): LocalSizingPrefs {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...fallback };
  }
  const obj = raw as Record<string, unknown>;
  const budgetUsd =
    typeof obj.budgetUsd === "number" && Number.isFinite(obj.budgetUsd)
      ? roundTo(clamp(obj.budgetUsd, 0, 1_000_000), 2)
      : fallback.budgetUsd;
  const cadence: BudgetCadence =
    obj.cadence === "monthly" || obj.cadence === "weekly"
      ? obj.cadence
      : fallback.cadence;
  const dryPowderUsd =
    obj.dryPowderUsd === null
      ? null
      : typeof obj.dryPowderUsd === "number" && Number.isFinite(obj.dryPowderUsd)
        ? roundTo(clamp(obj.dryPowderUsd, 0, 10_000_000), 2)
        : fallback.dryPowderUsd;
  const targetAllocationPct =
    obj.targetAllocationPct === null
      ? null
      : typeof obj.targetAllocationPct === "number" &&
          Number.isFinite(obj.targetAllocationPct)
        ? roundTo(clamp(obj.targetAllocationPct, 0, 100), 1)
        : fallback.targetAllocationPct;
  const currentAllocationPct =
    obj.currentAllocationPct === null
      ? null
      : typeof obj.currentAllocationPct === "number" &&
          Number.isFinite(obj.currentAllocationPct)
        ? roundTo(clamp(obj.currentAllocationPct, 0, 100), 1)
        : fallback.currentAllocationPct;

  return {
    budgetUsd,
    cadence,
    dryPowderUsd,
    targetAllocationPct,
    currentAllocationPct,
  };
}

export function loadLocalSizingFromStorage(
  storage: StorageLike | null = getBrowserStorage(),
): LocalSizingPrefs {
  if (!storage) return { ...DEFAULT_LOCAL_SIZING };
  try {
    const raw = storage.getItem(SIZING_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_LOCAL_SIZING };
    return sanitizeLocalSizing(JSON.parse(raw), DEFAULT_LOCAL_SIZING);
  } catch {
    return { ...DEFAULT_LOCAL_SIZING };
  }
}

export function saveLocalSizingToStorage(
  sizing: LocalSizingPrefs,
  storage: StorageLike | null = getBrowserStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(SIZING_STORAGE_KEY, JSON.stringify(sizing));
    return true;
  } catch {
    return false;
  }
}

export function clearLocalSizingStorage(
  storage: StorageLike | null = getBrowserStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(SIZING_STORAGE_KEY);
  } catch {
    // Ignore restricted storage environments.
  }
}
