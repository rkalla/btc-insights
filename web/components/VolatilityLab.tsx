import { LineChart } from "echarts/charts";
import {
  GridComponent,
  MarkLineComponent,
  TooltipComponent,
} from "echarts/components";
import * as echarts from "echarts/core";
import type { EChartsCoreOption } from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { useEffect, useMemo, useRef, useState } from "react";
import { clamp, parseUtcDateMs, roundTo } from "../../shared/math.ts";
import { PRE_CONFIRMATION_TROUGH_MULTIPLIER } from "../../shared/models/log-log-peaks.ts";
import {
  VOL_COMPRESSED_DRAWDOWN_MAX,
  VOL_COMPRESSED_DRAWDOWN_MIN,
  VOL_DRAWDOWN_MULTIPLIER,
  evaluateVolatilityDecayAtYear,
} from "../../shared/models/volatility.ts";
import type {
  HistoryDocument,
  ModelsDocument,
} from "../../shared/types.ts";
import { formatUsd } from "../lib/format.ts";
import type { ThemeMode } from "../lib/prefs.ts";

echarts.use([
  LineChart,
  GridComponent,
  TooltipComponent,
  MarkLineComponent,
  CanvasRenderer,
]);

export interface VolatilityLabProps {
  history: HistoryDocument;
  models: ModelsDocument;
  theme: ThemeMode;
  onOpenProjectionsPreset?: () => void;
}

export interface CycleRoadmapRow {
  studyLabel: string;
  peakYear: number;
  bearYear: number;
  linearCeiling: number;
  logLogPeak: number;
  semiLogCagr: number;
  staticBearFloor: number;
  compressedFloorLow: number;
  compressedFloorHigh: number;
  compressedFloorMid: number;
  impliedDrawdownLowPct: number;
  impliedDrawdownHighPct: number;
  baseVolPct: number;
  upperVolPct: number;
}

export interface VolatilityCurveToggles {
  rawExponential: boolean;
  asymptoticGoldFloor: boolean;
  powerLawDecay: boolean;
  analogues: boolean;
}

export interface VolatilityOptionFlags {
  isMobile?: boolean;
}

const MARKET_ANALOGUES: ReadonlyArray<{
  label: string;
  mobileLabel: string;
  volPct: number;
  colorDark: string;
  colorLight: string;
  labelPosition: "insideEndTop" | "insideEndBottom";
  mobileLabelPosition: "insideStartTop" | "insideStartBottom";
}> = [
  {
    label: "NVDA / TSLA (~50%)",
    mobileLabel: "NVDA ~50%",
    volPct: 50,
    colorDark: "#fb923c",
    colorLight: "#c2410c",
    labelPosition: "insideEndTop",
    mobileLabelPosition: "insideStartTop",
  },
  {
    label: "QQQ / Nasdaq 100 (~22%)",
    mobileLabel: "QQQ ~22%",
    volPct: 22,
    colorDark: "#38bdf8",
    colorLight: "#0369a1",
    labelPosition: "insideEndTop",
    mobileLabelPosition: "insideStartTop",
  },
  {
    label: "S&P 500 & Gold Floor (~15%)",
    mobileLabel: "S&P/Gold ~15%",
    volPct: 15,
    colorDark: "#fbbf24",
    colorLight: "#92400e",
    labelPosition: "insideEndBottom",
    mobileLabelPosition: "insideStartBottom",
  },
];

const DRAWDOWN_SYMMETRY_STEPS: ReadonlyArray<{
  era: string;
  bearDrawdown: string;
  peakMultiple: string;
  regime: string;
  projected?: boolean;
}> = [
  {
    era: "2011",
    bearDrawdown: "-94%",
    peakMultiple: "~500×",
    regime: "Early Retail",
  },
  {
    era: "2015",
    bearDrawdown: "-86%",
    peakMultiple: "~550×",
    regime: "Mt. Gox Era",
  },
  {
    era: "2018",
    bearDrawdown: "-84%",
    peakMultiple: "~120×",
    regime: "Retail ICO Boom",
  },
  {
    era: "2022",
    bearDrawdown: "-78%",
    peakMultiple: "~21×",
    regime: "Early Institutional",
  },
  {
    era: "2026–27",
    bearDrawdown: "~-67%",
    peakMultiple: "~8×",
    regime: "Spot ETF Era",
    projected: true,
  },
  {
    era: "2030s",
    bearDrawdown: "~-50%",
    peakMultiple: "~3–4×",
    regime: "Macro Reserve Asset",
    projected: true,
  },
];

export function buildCycleRoadmapRows(
  models: ModelsDocument,
): CycleRoadmapRow[] {
  // Industry halving-epoch numbering matching log-log-peaks.ts & HeroSpectrum:
  // Cycle 4 is 2024–2028; 2029–2038 forward windows are Cycles 5–7.
  const specs: ReadonlyArray<{
    studyLabel: string;
    peakYear: number;
    bearYear: number;
  }> = [
    { studyLabel: "Cycle 5 Forward (2029–2030)", peakYear: 2029, bearYear: 2030 },
    { studyLabel: "Cycle 6 Forward (2033–2034)", peakYear: 2033, bearYear: 2034 },
    { studyLabel: "Cycle 7 Forward (2037–2038)", peakYear: 2037, bearYear: 2038 },
  ];

  const troughMultiplier =
    Number.isFinite(models.logLogPeaks.troughMultiplier) &&
    models.logLogPeaks.troughMultiplier > 0
      ? models.logLogPeaks.troughMultiplier
      : PRE_CONFIRMATION_TROUGH_MULTIPLIER;

  const byDate = new Map(models.projections2027To2040.map((p) => [p.date, p]));

  return specs.map(({ studyLabel, peakYear, bearYear }) => {
    const peakPoint =
      byDate.get(`${peakYear}-07-01`) ??
      models.projections2027To2040.find((p) =>
        p.date.startsWith(String(peakYear)),
      );
    const bearPoint =
      byDate.get(`${bearYear}-07-01`) ??
      models.projections2027To2040.find((p) =>
        p.date.startsWith(String(bearYear)),
      );

    const linearCeiling = peakPoint?.linearCeiling ?? 0;
    const logLogPeak = peakPoint?.logLogPeak ?? 0;
    const semiLogCagr = peakPoint?.semiLogCagr ?? 0;
    const staticBearFloor = logLogPeak * troughMultiplier;

    const bearDecay = evaluateVolatilityDecayAtYear(bearYear + 0.5);
    const ddUpperVol = clamp(
      (VOL_DRAWDOWN_MULTIPLIER * bearDecay.powerLawDecay) / 100,
      VOL_COMPRESSED_DRAWDOWN_MIN,
      VOL_COMPRESSED_DRAWDOWN_MAX,
    );
    const ddBaseVol = clamp(
      (VOL_DRAWDOWN_MULTIPLIER * bearDecay.asymptoticGoldFloor) / 100,
      VOL_COMPRESSED_DRAWDOWN_MIN,
      VOL_COMPRESSED_DRAWDOWN_MAX,
    );

    const compressedFloorLow = logLogPeak * (1 - ddUpperVol);
    const compressedFloorHigh = logLogPeak * (1 - ddBaseVol);
    const compressedFloorMid =
      bearPoint?.volCorridorLow ??
      0.5 * (compressedFloorLow + compressedFloorHigh);

    return {
      studyLabel,
      peakYear,
      bearYear,
      linearCeiling,
      logLogPeak,
      semiLogCagr,
      staticBearFloor,
      compressedFloorLow,
      compressedFloorHigh,
      compressedFloorMid,
      impliedDrawdownLowPct: -roundTo(ddUpperVol * 100, 0),
      impliedDrawdownHighPct: -roundTo(ddBaseVol * 100, 0),
      baseVolPct: roundTo(bearDecay.asymptoticGoldFloor, 1),
      upperVolPct: roundTo(bearDecay.powerLawDecay, 1),
    };
  });
}

export function buildVolatilityExplorerOption(
  history: HistoryDocument,
  theme: ThemeMode,
  toggles: VolatilityCurveToggles,
  options: VolatilityOptionFlags = {},
): EChartsCoreOption {
  const isMobile = Boolean(options?.isMobile);
  const isDark = theme === "dark";
  const textColor = isDark ? "#9fb0c7" : "#475569";
  const gridLine = isDark ? "rgba(255,255,255,0.08)" : "rgba(15,23,42,0.08)";
  const tooltipBg = isDark ? "rgba(15, 19, 27, 0.96)" : "rgba(255, 255, 255, 0.97)";
  const tooltipBorder = isDark ? "rgba(255,255,255,0.16)" : "rgba(15,23,42,0.16)";
  const tooltipText = isDark ? "#f3f6fb" : "#0f172a";

  // Downsample historical 365d realized volatility to weekly cadence (~800 points) for crisp rendering
  const realizedData: Array<[number, number]> = [];
  for (let i = 0; i < history.rows.length; i += 7) {
    const r = history.rows[i];
    if (r.vol365 !== null && Number.isFinite(r.vol365)) {
      realizedData.push([parseUtcDateMs(r.date), roundTo(r.vol365, 1)]);
    }
  }
  const lastHist = history.rows[history.rows.length - 1];
  if (lastHist?.vol365 !== null && Number.isFinite(lastHist?.vol365)) {
    const lastTs = parseUtcDateMs(lastHist.date);
    if (
      realizedData.length === 0 ||
      realizedData[realizedData.length - 1][0] !== lastTs
    ) {
      realizedData.push([lastTs, roundTo(lastHist.vol365, 1)]);
    }
  }

  const rawExpData: Array<[number, number]> = [];
  const goldFloorData: Array<[number, number]> = [];
  const powerLawData: Array<[number, number]> = [];

  for (let year = 2011; year <= 2045; year += 1) {
    const ts = parseUtcDateMs(`${year}-01-01`);
    const v = evaluateVolatilityDecayAtYear(year);
    rawExpData.push([ts, roundTo(v.rawExponential, 1)]);
    powerLawData.push([ts, roundTo(v.powerLawDecay, 1)]);
    if (year >= 2026) {
      goldFloorData.push([ts, roundTo(v.asymptoticGoldFloor, 1)]);
    }
  }

  const markLineData: Array<Record<string, unknown>> = [
    {
      xAxis: parseUtcDateMs(lastHist?.date ?? "2026-12-05"),
      lineStyle: {
        color: isDark ? "rgba(251,191,36,0.55)" : "rgba(180,83,9,0.5)",
        type: "dashed",
        width: 1,
      },
      label: {
        formatter: "TODAY",
        color: isDark ? "#fbbf24" : "#92400e",
        fontSize: 10,
        fontFamily: "Geist Mono, monospace",
      },
    },
  ];

  if (toggles.analogues) {
    for (const a of MARKET_ANALOGUES) {
      markLineData.push({
        yAxis: a.volPct,
        lineStyle: {
          color: isDark ? a.colorDark : a.colorLight,
          type: "dotted",
          width: 1.2,
          opacity: 0.75,
        },
        label: {
          position: isMobile ? a.mobileLabelPosition : a.labelPosition,
          formatter: isMobile ? a.mobileLabel : a.label,
          color: isDark ? a.colorDark : a.colorLight,
          backgroundColor: isDark
            ? "rgba(11, 14, 20, 0.82)"
            : "rgba(255, 255, 255, 0.86)",
          padding: [1, 4],
          borderRadius: 2,
          fontSize: isMobile ? 9.5 : 10,
          ...(isMobile ? { distance: 2 } : {}),
          fontFamily: "Geist Mono, monospace",
        },
      });
    }
  }

  const series: Array<Record<string, unknown>> = [
    {
      id: "realized-vol-365",
      name: "Historical 365d Realized Vol",
      type: "line",
      showSymbol: false,
      smooth: false,
      lineStyle: {
        width: 2,
        color: isDark ? "#cbd5e1" : "#334155",
      },
      itemStyle: { color: isDark ? "#cbd5e1" : "#334155" },
      data: realizedData,
      markLine: {
        silent: true,
        symbol: "none",
        data: markLineData,
      },
    },
  ];

  if (toggles.asymptoticGoldFloor) {
    series.push({
      id: "vol-asymptotic-gold",
      name: "Asymptotic 15% Gold Floor (Base)",
      type: "line",
      showSymbol: false,
      smooth: true,
      lineStyle: {
        width: 2.5,
        color: isDark ? "#34d399" : "#047857",
      },
      itemStyle: { color: isDark ? "#34d399" : "#047857" },
      data: goldFloorData,
    });
  }

  if (toggles.powerLawDecay) {
    series.push({
      id: "vol-power-law",
      name: "Power-Law Decay (Age^-0.53 Upper)",
      type: "line",
      showSymbol: false,
      smooth: true,
      lineStyle: {
        width: 2,
        type: "dashed",
        color: isDark ? "#a78bfa" : "#6d28d9",
      },
      itemStyle: { color: isDark ? "#a78bfa" : "#6d28d9" },
      data: powerLawData,
    });
  }

  if (toggles.rawExponential) {
    series.push({
      id: "vol-raw-exp",
      name: "Raw Exponential (-7.3%/yr)",
      type: "line",
      showSymbol: false,
      smooth: true,
      lineStyle: {
        width: 1.8,
        type: "dotted",
        color: isDark ? "#fb7185" : "#be123c",
      },
      itemStyle: { color: isDark ? "#fb7185" : "#be123c" },
      data: rawExpData,
    });
  }

  let maxVol = 180;
  for (const [, v] of realizedData) {
    if (v > maxVol) maxVol = v;
  }
  const yAxisMax = Math.max(200, Math.ceil((maxVol + 8) / 20) * 20);

  return {
    useUTC: true,
    animation: false,
    backgroundColor: "transparent",
    grid: {
      left: isMobile ? 42 : 52,
      right: isMobile ? 12 : 20,
      top: 24,
      bottom: 34,
    },
    tooltip: {
      trigger: "axis",
      backgroundColor: tooltipBg,
      borderColor: tooltipBorder,
      textStyle: {
        color: tooltipText,
        fontSize: 12,
        fontFamily: "Geist Mono, monospace",
      },
      valueFormatter: (v: unknown) =>
        typeof v === "number" ? `${v.toFixed(1)}%` : "—",
    },
    xAxis: {
      type: "time",
      min: parseUtcDateMs("2010-07-18"),
      max: parseUtcDateMs("2045-06-01"),
      axisLine: { lineStyle: { color: gridLine } },
      axisLabel: {
        color: textColor,
        fontSize: 11,
        fontFamily: "Geist Mono, monospace",
      },
      splitLine: { show: false },
    },
    yAxis: {
      type: "value",
      min: 0,
      max: yAxisMax,
      axisLabel: {
        color: textColor,
        fontSize: 11,
        fontFamily: "Geist Mono, monospace",
        formatter: "{value}%",
      },
      splitLine: { lineStyle: { color: gridLine } },
    },
    series,
  };
}

function analogueForVol(volPct: number): string {
  if (volPct >= 42) return "NVDA / TSLA tier";
  if (volPct >= 26) return "High-beta Tech → QQQ";
  if (volPct >= 18) return "QQQ / Nasdaq 100 tier";
  return "S&P 500 / Gold tier";
}

export function VolatilityLab({
  history,
  models,
  theme,
  onOpenProjectionsPreset,
}: VolatilityLabProps) {
  const chartRef = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<echarts.ECharts | null>(null);

  const [isMobile, setIsMobile] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.innerWidth < 640 : false,
  );
  const [toggles, setToggles] = useState<VolatilityCurveToggles>({
    rawExponential: true,
    asymptoticGoldFloor: true,
    powerLawDecay: true,
    analogues: true,
  });

  const roadmapRows = useMemo(() => buildCycleRoadmapRows(models), [models]);
  const staticCrashPct = Math.round(
    (1 -
      (Number.isFinite(models.logLogPeaks.troughMultiplier) &&
      models.logLogPeaks.troughMultiplier > 0
        ? models.logLogPeaks.troughMultiplier
        : PRE_CONFIRMATION_TROUGH_MULTIPLIER)) *
      100,
  );

  const milestoneYears = useMemo(
    () =>
      [2026, 2030, 2035, 2040, 2045].map((year) => {
        const vals = evaluateVolatilityDecayAtYear(year);
        return {
          year,
          raw: roundTo(vals.rawExponential, 1),
          base: roundTo(vals.asymptoticGoldFloor, 1),
          upper: roundTo(vals.powerLawDecay, 1),
          analogue: analogueForVol(vals.asymptoticGoldFloor),
        };
      }),
    [],
  );

  const chartOption = useMemo(
    () => buildVolatilityExplorerOption(history, theme, toggles, { isMobile }),
    [history, theme, toggles, isMobile],
  );

  useEffect(() => {
    const el = chartRef.current;
    if (!el) return;
    const chart = echarts.init(el, undefined, { renderer: "canvas" });
    instanceRef.current = chart;

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => chart.resize());
      ro.observe(el);
    }
    const onResize = () => {
      setIsMobile(window.innerWidth < 640);
      chart.resize();
    };
    onResize();
    window.addEventListener("resize", onResize);

    return () => {
      window.removeEventListener("resize", onResize);
      ro?.disconnect();
      chart.dispose();
      instanceRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = instanceRef.current;
    if (!chart) return;
    chart.setOption(chartOption, { notMerge: true, lazyUpdate: false });
  }, [chartOption]);

  const toggleCurve = (key: keyof VolatilityCurveToggles) => {
    setToggles((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <section
      id="volatility-lab"
      aria-label="2030s Projections and Volatility Compression Lab"
      className="btc-card space-y-6 rounded-2xl p-4 sm:p-6"
      data-testid="volatility-lab"
    >
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p
            className="font-mono-tabular text-[11px] font-semibold uppercase tracking-widest"
            style={{ color: "var(--accent-brand)" }}
          >
            2030s Structural Study
          </p>
          <h2
            className="mt-0.5 text-xl font-bold tracking-tight sm:text-2xl"
            style={{ color: "var(--text-primary)" }}
          >
            2030s Projections &amp; Volatility Compression Lab
          </h2>
          <p
            className="mt-1 max-w-3xl text-sm"
            style={{ color: "var(--text-muted)" }}
          >
            Comparing arithmetic linear channels against diminishing-return
            log-log and semi-log trajectories, and mapping how institutional
            volatility decay lifts future bear-market floors while dampening
            parabolic peaks.
          </p>
        </div>

        {onOpenProjectionsPreset ? (
          <button
            type="button"
            onClick={onOpenProjectionsPreset}
            data-testid="vol-lab-open-chart"
            className="btc-btn min-h-[40px] rounded-lg px-3 py-1.5 text-xs font-semibold sm:min-h-[32px]"
          >
            Open 2030s Preset on Chart ↑
          </button>
        ) : null}
      </div>

      {/* 1. Cycle-by-Cycle Roadmap (2029–2038) */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3
            className="text-sm font-semibold tracking-tight"
            style={{ color: "var(--text-primary)" }}
          >
            Cycle-by-Cycle Roadmap (Cycles 5–7 Forward, 2029–2038)
          </h3>
          <span
            className="font-mono-tabular text-[11px]"
            style={{ color: "var(--text-dim)" }}
          >
            Linear 2030s CAGR: ~{models.linearChannel.implied2030sCagrPct.toFixed(1)}% · Semi-Log: ~{models.semiLog.cagrPct.toFixed(1)}%
          </span>
        </div>

        <div
          className="btc-inset rounded-xl"
          data-testid="cycle-roadmap-table"
          tabIndex={0}
          role="region"
          aria-label="2030s Cycle Roadmap comparison table"
        >
          {/* Mobile (< md) stacked card view */}
          <div
            className="space-y-2.5 p-3 md:hidden"
            data-testid="cycle-roadmap-mobile-cards"
          >
            {roadmapRows.map((row) => (
              <div
                key={row.peakYear}
                data-testid={`roadmap-card-${row.bearYear}`}
                className="font-mono-tabular rounded-xl border p-3 text-xs"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)",
                }}
              >
                <div
                  className="flex flex-wrap items-baseline justify-between gap-1 border-b pb-2"
                  style={{ borderColor: "var(--border-subtle)" }}
                >
                  <div
                    className="font-semibold"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {row.peakYear} Peak → {row.bearYear} Bear
                  </div>
                  <div
                    className="text-[11px]"
                    style={{ color: "var(--text-dim)" }}
                  >
                    {row.studyLabel}
                  </div>
                </div>

                <div className="mt-2.5 grid grid-cols-2 gap-2">
                  <div>
                    <div
                      className="text-[11px]"
                      style={{ color: "var(--text-dim)" }}
                    >
                      Linear Channel
                    </div>
                    <div
                      className="font-semibold"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {formatUsd(row.linearCeiling, { compact: true })}
                    </div>
                  </div>
                  <div>
                    <div
                      className="text-[11px]"
                      style={{ color: "var(--text-dim)" }}
                    >
                      Log-Log (Base)
                    </div>
                    <div
                      className="font-bold"
                      style={{ color: "var(--tone-emerald)" }}
                    >
                      {formatUsd(row.logLogPeak, { compact: true })}
                    </div>
                  </div>
                  <div>
                    <div
                      className="text-[11px]"
                      style={{ color: "var(--text-dim)" }}
                    >
                      Semi-Log (~27%)
                    </div>
                    <div
                      className="font-semibold"
                      style={{ color: "var(--tone-cyan)" }}
                    >
                      {formatUsd(row.semiLogCagr, { compact: true })}
                    </div>
                  </div>
                  <div>
                    <div
                      className="text-[11px]"
                      style={{ color: "var(--text-dim)" }}
                    >
                      Static -{staticCrashPct}% Floor
                    </div>
                    <div
                      className="font-semibold"
                      style={{ color: "var(--tone-rose)" }}
                    >
                      {formatUsd(row.staticBearFloor, { compact: true })}
                    </div>
                  </div>
                </div>

                <div
                  className="mt-2.5 rounded-lg border px-2.5 py-2"
                  style={{
                    backgroundColor: "var(--bg-inset)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  <div
                    className="text-[11px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    Vol-Compressed Floor (Bear Year)
                  </div>
                  <div
                    className="mt-0.5 font-bold"
                    style={{ color: "var(--accent-brand)" }}
                  >
                    {formatUsd(row.compressedFloorLow, { compact: true })} –{" "}
                    {formatUsd(row.compressedFloorHigh, { compact: true })}
                  </div>
                  <div
                    className="mt-0.5 text-[11px]"
                    style={{ color: "var(--text-dim)" }}
                  >
                    Mid {formatUsd(row.compressedFloorMid, { compact: true })} (
                    {row.impliedDrawdownLowPct}% to {row.impliedDrawdownHighPct}%
                    dd · Vol {row.baseVolPct}–{row.upperVolPct}%)
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* Tablet (md..lg) scroll cue + Desktop (md+) full table */}
          <p
            className="font-mono-tabular hidden px-3.5 pt-2.5 text-right text-[11px] md:block lg:hidden"
            style={{ color: "var(--text-dim)" }}
          >
            Scroll horizontally for all columns →
          </p>
          <div className="hidden overflow-x-auto md:block">
            <table className="font-mono-tabular w-full min-w-[700px] border-collapse text-xs">
            <thead>
              <tr
                className="border-b text-left text-[11px]"
                style={{
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-muted)",
                }}
              >
                <th scope="col" className="px-3.5 py-2.5 font-semibold">
                  Cycle Window
                </th>
                <th scope="col" className="px-3 py-2.5 font-semibold">
                  Linear Channel
                  <span
                    className="block text-[10px] font-normal"
                    style={{ color: "var(--text-dim)" }}
                  >
                    ~{models.linearChannel.implied2030sCagrPct.toFixed(1)}% CAGR
                  </span>
                </th>
                <th scope="col" className="px-3 py-2.5 font-semibold">
                  Log-Log (Base)
                  <span
                    className="block text-[10px] font-normal"
                    style={{ color: "var(--tone-emerald)" }}
                  >
                    Diminishing Peak
                  </span>
                </th>
                <th scope="col" className="px-3 py-2.5 font-semibold">
                  Semi-Log (~27%)
                  <span
                    className="block text-[10px] font-normal"
                    style={{ color: "var(--text-dim)" }}
                  >
                    Constant CAGR
                  </span>
                </th>
                <th scope="col" className="px-3 py-2.5 font-semibold">
                  Static -{staticCrashPct}% Floor
                  <span
                    className="block text-[10px] font-normal"
                    style={{ color: "var(--text-dim)" }}
                  >
                    Uncompressed Crash
                  </span>
                </th>
                <th scope="col" className="px-3.5 py-2.5 font-semibold">
                  Vol-Compressed Floor
                  <span
                    className="block text-[10px] font-normal"
                    style={{ color: "var(--accent-brand)" }}
                  >
                    Bear Year (Decay Band)
                  </span>
                </th>
              </tr>
            </thead>
            <tbody>
              {roadmapRows.map((row) => (
                <tr
                  key={row.peakYear}
                  className="border-b last:border-b-0"
                  style={{ borderColor: "var(--border-subtle)" }}
                  data-testid={`roadmap-row-${row.bearYear}`}
                >
                  <th
                    scope="row"
                    className="px-3.5 py-3 text-left font-semibold whitespace-nowrap"
                    style={{ color: "var(--text-primary)" }}
                  >
                    <div>
                      {row.peakYear} Peak → {row.bearYear} Bear
                    </div>
                    <div
                      className="text-[10px] font-normal"
                      style={{ color: "var(--text-dim)" }}
                    >
                      {row.studyLabel}
                    </div>
                  </th>
                  <td
                    className="px-3 py-3 whitespace-nowrap"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {formatUsd(row.linearCeiling, { compact: true })}
                  </td>
                  <td
                    className="px-3 py-3 font-bold whitespace-nowrap"
                    style={{ color: "var(--tone-emerald)" }}
                  >
                    {formatUsd(row.logLogPeak, { compact: true })}
                  </td>
                  <td
                    className="px-3 py-3 whitespace-nowrap"
                    style={{ color: "var(--tone-cyan)" }}
                  >
                    {formatUsd(row.semiLogCagr, { compact: true })}
                  </td>
                  <td
                    className="px-3 py-3 whitespace-nowrap"
                    style={{ color: "var(--tone-rose)" }}
                  >
                    {formatUsd(row.staticBearFloor, { compact: true })}
                  </td>
                  <td className="px-3.5 py-3 whitespace-nowrap">
                    <div
                      className="font-bold"
                      style={{ color: "var(--accent-brand)" }}
                    >
                      {formatUsd(row.compressedFloorLow, { compact: true })} –{" "}
                      {formatUsd(row.compressedFloorHigh, { compact: true })}
                    </div>
                    <div
                      className="text-[10px]"
                      style={{ color: "var(--text-dim)" }}
                    >
                      Mid {formatUsd(row.compressedFloorMid, { compact: true })}{" "}
                      ({row.impliedDrawdownLowPct}% to{" "}
                      {row.impliedDrawdownHighPct}% dd · Vol {row.baseVolPct}–
                      {row.upperVolPct}%)
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </div>
      </div>

      {/* 2. Volatility Compression Explorer (2010–2045) */}
      <div className="space-y-3" data-testid="volatility-explorer">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3
              className="text-sm font-semibold tracking-tight"
              style={{ color: "var(--text-primary)" }}
            >
              Volatility Compression Explorer (2010–2045)
            </h3>
            <p
              className="text-xs"
              style={{ color: "var(--text-muted)" }}
            >
              Annualized 365-day realized volatility vs. 3{" "}
              <strong>hardcoded parametric reference decay formulas</strong>{" "}
              (anchored to ~50% in 2026 — illustrative reference curves, not live
              OLS fits) and traditional asset-class analogues (NVDA/TSLA → QQQ →
              S&amp;P 500 / Gold).
            </p>
          </div>

          <div
            className="flex flex-wrap items-center gap-1.5"
            role="group"
            aria-label="Toggle volatility decay curves"
          >
            {(
              [
                {
                  key: "asymptoticGoldFloor",
                  label: "15% Gold Floor (Base)",
                  dot: "var(--tone-emerald)",
                },
                {
                  key: "powerLawDecay",
                  label: "Power-Law (Age^-0.53)",
                  dot: "#a78bfa",
                },
                {
                  key: "rawExponential",
                  label: "Raw Exp (-7.3%/yr)",
                  dot: "var(--tone-rose)",
                },
                {
                  key: "analogues",
                  label: "Market Analogues",
                  dot: "var(--tone-amber)",
                },
              ] as const
            ).map((item) => (
              <button
                key={item.key}
                type="button"
                aria-pressed={toggles[item.key]}
                onClick={() => toggleCurve(item.key)}
                data-testid={`vol-toggle-${item.key}`}
                className="btc-btn min-h-[40px] rounded-full px-2.5 py-1 text-[11px] font-medium sm:min-h-[32px]"
              >
                <span
                  className="inline-block h-2 w-2 rounded-full"
                  style={{ backgroundColor: item.dot }}
                  aria-hidden="true"
                />
                {item.label}
              </button>
            ))}
          </div>
        </div>

        {/* ECharts Volatility Canvas */}
        <div className="btc-inset overflow-hidden rounded-xl p-2">
          <div
            ref={chartRef}
            className="h-[300px] w-full sm:h-[340px]"
            data-testid="volatility-explorer-canvas"
            role="img"
            aria-label="Bitcoin annualized volatility decay curves from 2010 to 2045 compared with NVDA, QQQ, and S&P 500 or Gold"
          />
        </div>

        {/* Milestone Readout Cards (2026–2045) */}
        <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
          {milestoneYears.map((m, idx) => (
            <div
              key={m.year}
              className={`btc-inset font-mono-tabular rounded-xl p-2.5 text-xs${idx === milestoneYears.length - 1 ? " col-span-2 md:col-span-1" : ""}`}
            >
              <div className="flex items-center justify-between gap-1">
                <span
                  className="font-bold"
                  style={{ color: "var(--text-primary)" }}
                >
                  {m.year}
                </span>
                <span
                  className="text-[11px]"
                  style={{ color: "var(--tone-emerald)" }}
                >
                  Base {m.base}%
                </span>
              </div>
              <div
                className="mt-1 text-[11px]"
                style={{ color: "var(--text-muted)" }}
              >
                Upper {m.upper}% · Raw {m.raw}%
              </div>
              <div
                className="mt-1 text-[11px] leading-snug"
                style={{ color: "var(--text-dim)" }}
              >
                ≈ {m.analogue}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 3. Volatility Symmetry Explainer */}
      <div
        className="btc-inset space-y-3 rounded-xl p-4"
        data-testid="volatility-symmetry-box"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3
            className="text-sm font-semibold tracking-tight"
            style={{ color: "var(--text-primary)" }}
          >
            Volatility Symmetry: Why Shrinking Bear Crashes Dampen Blow-Off Tops
          </h3>
          <span
            className="font-mono-tabular text-[11px]"
            style={{ color: "var(--text-dim)" }}
          >
            -94% → -86% → -84% → -78% → ~-67% → ~-50%
          </span>
        </div>

        <p
          className="text-xs leading-relaxed sm:text-sm"
          style={{ color: "var(--text-secondary)" }}
        >
          Volatility is two-sided. As Bitcoin matures from a retail niche into
          deep ETF, corporate, and sovereign balance sheets, larger bid depth
          prevents -85% collapses—lifting projected 2030s bear floors toward
          -50% to -40% drawdowns. That exact same liquidity dampens vertical
          blow-off multiples on the upside. Models assuming 2013 upside fireworks
          alongside S&amp;P-grade floors violate volatility symmetry.
        </p>

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {DRAWDOWN_SYMMETRY_STEPS.map((step) => (
            <div
              key={step.era}
              className="font-mono-tabular rounded-lg border px-2.5 py-2 text-xs"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: step.projected
                  ? "var(--border-accent)"
                  : "var(--border-subtle)",
                borderStyle: step.projected ? "dashed" : "solid",
              }}
            >
              <div className="flex items-center justify-between text-[11px]">
                <span style={{ color: "var(--text-muted)" }}>{step.era}</span>
                {step.projected ? (
                  <span style={{ color: "var(--accent-brand)" }}>Est.</span>
                ) : null}
              </div>
              <div
                className="mt-1 text-base font-bold"
                style={{ color: "var(--tone-rose)" }}
              >
                {step.bearDrawdown}
              </div>
              <div
                className="mt-0.5 text-[11px]"
                style={{ color: "var(--tone-emerald)" }}
              >
                Peak {step.peakMultiple}
              </div>
              <div
                className="mt-0.5 text-[11px] leading-snug"
                style={{ color: "var(--text-dim)" }}
              >
                {step.regime}
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
