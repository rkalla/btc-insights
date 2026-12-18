import { LineChart } from "echarts/charts";
import {
  GridComponent,
  LegendComponent,
  TooltipComponent,
} from "echarts/components";
import * as echarts from "echarts/core";
import type { EChartsCoreOption } from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  DYNAMIC_DCA_MULTIPLIERS,
  areDefaultSignalWeights,
  computeCompositeZoneAndBaseRateBacktests,
  computeRollingDcaWinRate,
  simulateDcaEquityCurve,
  type DcaSimulationResult,
} from "../../shared/backtest.ts";
import {
  CORE_SIGNAL_IDS,
  SIGNAL_LABELS,
  computeCompositeScore,
  getCompositeZone,
  getCompositeZoneById,
} from "../../shared/composite.ts";
import { addDays, clamp, parseUtcDateMs, roundTo } from "../../shared/math.ts";
import {
  COMPOSITE_ZONES,
  CORE_SIGNAL_WEIGHTS,
  type BacktestHorizonStats,
  type CompositeZoneId,
  type CompositeZoneSpec,
  type DailySignalScores,
  type HistoryDocument,
  type ISODate,
  type LiveDocument,
  type ModelsDocument,
  type SignalId,
} from "../../shared/types.ts";
import {
  formatSignedPct,
  formatUsd,
  getZoneColorVar,
} from "../lib/format.ts";
import {
  hasCustomSignalWeights,
  isValidIsoDate,
  type SignalWeightsMap,
  type ThemeMode,
} from "../lib/prefs.ts";

echarts.use([
  LineChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  CanvasRenderer,
]);

export type BacktestWindowId =
  | "2012"
  | "2015"
  | "2017"
  | "2018"
  | "2021"
  | "1y"
  | "custom";

export type BacktestChartMode = "usd" | "btc" | "btc-actual";

export interface BacktestLabProps {
  history: HistoryDocument;
  models?: ModelsDocument;
  live: LiveDocument;
  theme: ThemeMode;
  customWeights: SignalWeightsMap;
  onChangeCustomWeights: (next: SignalWeightsMap) => void;
  onResetCustomWeights: () => void;
  weeklyUsd?: number;
  onChangeWeeklyUsd?: (nextWeeklyUsd: number) => void;
  onUseInSizingCalculator?: (payload: {
    weeklyUsd: number;
    useCustomScore: boolean;
  }) => void;
}

export interface LiveCustomCompositeResult {
  score: number;
  zoneId: CompositeZoneId;
  zoneLabel: string;
  zoneTone: CompositeZoneSpec["tone"];
  effectiveWeights: Record<SignalId, number>;
  unavailableSignals: SignalId[];
}

const WINDOW_PRESETS: ReadonlyArray<{
  id: Exclude<BacktestWindowId, "1y" | "custom">;
  label: string;
  startDate: ISODate;
}> = [
  { id: "2012", label: "2012", startDate: "2012-01-01" },
  { id: "2015", label: "2015", startDate: "2015-01-01" },
  { id: "2017", label: "2017", startDate: "2017-01-01" },
  { id: "2018", label: "2018", startDate: "2018-01-01" },
  { id: "2021", label: "2021", startDate: "2021-01-01" },
];

const WEIGHT_PRESETS: ReadonlyArray<{
  id: "default" | "onchain" | "trend" | "equal";
  label: string;
  weights: SignalWeightsMap;
}> = [
  {
    id: "default",
    label: "Default",
    weights: {
      "power-law": 0.2,
      "onchain-mvrv": 0.2,
      "technical-sma": 0.2,
      "macro-liquidity": 0.2,
      "derivatives-funding": 0.2,
    },
  },
  {
    id: "onchain",
    label: "On-Chain Focus",
    weights: {
      "power-law": 0.3,
      "onchain-mvrv": 0.5,
      "technical-sma": 0.1,
      "macro-liquidity": 0.05,
      "derivatives-funding": 0.05,
    },
  },
  {
    id: "trend",
    label: "Trend Only",
    weights: {
      "power-law": 0.4,
      "onchain-mvrv": 0.0,
      "technical-sma": 0.6,
      "macro-liquidity": 0.0,
      "derivatives-funding": 0.0,
    },
  },
  {
    id: "equal",
    label: "Equal Weight",
    weights: {
      "power-law": 0.2,
      "onchain-mvrv": 0.2,
      "technical-sma": 0.2,
      "macro-liquidity": 0.2,
      "derivatives-funding": 0.2,
    },
  },
];

export function computeLiveCustomComposite(
  live: LiveDocument,
  customWeights: Readonly<SignalWeightsMap>,
): LiveCustomCompositeResult {
  const scores: DailySignalScores = {
    "power-law": Number.NaN,
    "onchain-mvrv": null,
    "technical-sma": null,
    "macro-liquidity": null,
    "derivatives-funding": null,
  };
  const unavailableSignals: SignalId[] = [];
  const liveEffectiveWeights: Record<SignalId, number> = {
    "power-law": 0,
    "onchain-mvrv": 0,
    "technical-sma": 0,
    "macro-liquidity": 0,
    "derivatives-funding": 0,
  };
  let liveWeightSum = 0;

  for (const s of live.signals) {
    if (s.effectiveWeight <= 0 && s.baseWeight > 0) {
      unavailableSignals.push(s.id);
      continue;
    }
    if (Number.isFinite(s.score)) {
      scores[s.id] = s.score;
    }
    if (Number.isFinite(s.effectiveWeight) && s.effectiveWeight > 0) {
      liveEffectiveWeights[s.id] = s.effectiveWeight;
      liveWeightSum += s.effectiveWeight;
    }
  }

  const computed = computeCompositeScore(scores, {
    weights: customWeights,
  });

  if (
    areDefaultSignalWeights(customWeights) &&
    (unavailableSignals.length === 0 ||
      Math.abs(computed.score - live.composite.score) <= 0.25)
  ) {
    const zone =
      getCompositeZoneById(live.composite.zoneId) ??
      getCompositeZone(live.composite.score);
    return {
      score: roundTo(live.composite.score, 1),
      zoneId: live.composite.zoneId,
      zoneLabel: live.composite.zoneLabel,
      zoneTone: zone.tone,
      effectiveWeights:
        liveWeightSum > 0 && Math.abs(liveWeightSum - 1) <= 0.02
          ? liveEffectiveWeights
          : computed.effectiveWeights,
      unavailableSignals,
    };
  }

  return {
    score: computed.score,
    zoneId: computed.zone.id,
    zoneLabel: computed.zone.label,
    zoneTone: computed.zone.tone,
    effectiveWeights: computed.effectiveWeights,
    unavailableSignals,
  };
}

function formatBtcAmount(btc: number): string {
  if (!Number.isFinite(btc)) return "—";
  if (btc >= 100) return `${btc.toFixed(2)} BTC`;
  if (btc >= 10) return `${btc.toFixed(3)} BTC`;
  return `${btc.toFixed(4)} BTC`;
}

function formatWholeOrUsd(amount: number): string {
  if (!Number.isFinite(amount)) return "—";
  if (Number.isInteger(amount)) {
    return `$${amount.toLocaleString("en-US")}`;
  }
  return formatUsd(amount);
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function buildBacktestChartOption(
  simulation: DcaSimulationResult,
  chartMode: BacktestChartMode,
  theme: ThemeMode,
  options?: { isMobile?: boolean },
): EChartsCoreOption {
  const isDark = theme === "dark";
  const isMobile = options?.isMobile ?? false;
  const textColor = isDark ? "#9fb0c7" : "#475569";
  const gridLine = isDark ? "rgba(255,255,255,0.08)" : "rgba(15,23,42,0.08)";
  const tooltipBg = isDark ? "rgba(15, 19, 27, 0.96)" : "rgba(255, 255, 255, 0.97)";
  const tooltipBorder = isDark ? "rgba(255,255,255,0.16)" : "rgba(15,23,42,0.16)";
  const tooltipText = isDark ? "#f3f6fb" : "#0f172a";
  const tooltipMuted = isDark ? "#9fb0c7" : "#475569";

  const dynamicSeriesData: Array<[number, number]> = [];
  const steadySeriesData: Array<[number, number]> = [];
  const investedSeriesData: Array<[number, number]> = [];

  for (const pt of simulation.points) {
    const ts = parseUtcDateMs(pt.date);
    if (chartMode === "btc") {
      dynamicSeriesData.push([ts, roundTo(pt.dynamicEffectiveBtc, 6)]);
      steadySeriesData.push([ts, roundTo(pt.steadyBtc, 6)]);
    } else if (chartMode === "btc-actual") {
      dynamicSeriesData.push([ts, roundTo(pt.dynamicBtc, 6)]);
      steadySeriesData.push([ts, roundTo(pt.steadyBtc, 6)]);
    } else {
      dynamicSeriesData.push([ts, roundTo(pt.dynamicValueUsd, 2)]);
      steadySeriesData.push([ts, roundTo(pt.steadyValueUsd, 2)]);
      investedSeriesData.push([ts, roundTo(pt.totalInvestedUsd, 2)]);
    }
  }

  const showSinglePointSymbol = simulation.points.length <= 1;

  const series: Array<Record<string, unknown>> = [
    {
      id: "bt-dynamic",
      name:
        chartMode === "btc"
          ? "Dynamic DCA (BTC + Cash Equiv.)"
          : chartMode === "btc-actual"
            ? "Dynamic DCA (Actual BTC Bought)"
            : "Dynamic DCA Portfolio Value ($)",
      type: "line",
      showSymbol: showSinglePointSymbol,
      symbolSize: 6,
      smooth: false,
      lineStyle: {
        width: 2.5,
        color: isDark ? "#34d399" : "#047857",
      },
      itemStyle: { color: isDark ? "#34d399" : "#047857" },
      areaStyle: {
        color: isDark ? "rgba(52, 211, 153, 0.09)" : "rgba(4, 120, 87, 0.08)",
      },
      data: dynamicSeriesData,
    },
    {
      id: "bt-steady",
      name:
        chartMode === "usd"
          ? "Steady Weekly DCA Value ($)"
          : "Steady Weekly DCA (BTC)",
      type: "line",
      showSymbol: showSinglePointSymbol,
      symbolSize: 6,
      smooth: false,
      lineStyle: {
        width: 2,
        type: "dashed",
        color: isDark ? "#38bdf8" : "#0284c7",
      },
      itemStyle: { color: isDark ? "#38bdf8" : "#0284c7" },
      data: steadySeriesData,
    },
  ];

  if (chartMode === "usd") {
    series.push({
      id: "bt-invested",
      name: "Total Cash Invested ($)",
      type: "line",
      showSymbol: showSinglePointSymbol,
      symbolSize: 6,
      smooth: false,
      lineStyle: {
        width: 1.5,
        type: "dotted",
        color: isDark ? "#94a3b8" : "#64748b",
      },
      itemStyle: { color: isDark ? "#94a3b8" : "#64748b" },
      data: investedSeriesData,
    });
  }

  const isBtcMode = chartMode === "btc" || chartMode === "btc-actual";

  return {
    useUTC: true,
    animation: false,
    backgroundColor: "transparent",
    legend: { show: false },
    grid: {
      left: isMobile ? 54 : 74,
      right: 16,
      top: 14,
      bottom: 28,
    },
    tooltip: {
      trigger: "axis",
      confine: true,
      backgroundColor: tooltipBg,
      borderColor: tooltipBorder,
      textStyle: {
        color: tooltipText,
        fontSize: 12,
        fontFamily: "Geist Mono, monospace",
      },
      formatter: (params: unknown) => {
        const list = Array.isArray(params) ? params : [params];
        const first = list[0] as { dataIndex?: number } | undefined;
        const idx = first?.dataIndex;
        if (
          typeof idx !== "number" ||
          idx < 0 ||
          idx >= simulation.points.length
        ) {
          return "";
        }
        const pt = simulation.points[idx];
        const zone = getCompositeZone(pt.compositeScore);
        return [
          `<div style="min-width:210px;line-height:1.45">`,
          `<div style="font-weight:700;margin-bottom:4px">${escapeHtml(pt.date)}</div>`,
          `<div style="color:${tooltipMuted};font-size:11px;margin-bottom:6px">BTC ${escapeHtml(formatUsd(pt.price))} · ${escapeHtml(zone.label)} (${pt.compositeScore.toFixed(1)})</div>`,
          `<div><strong>Dynamic:</strong> ${escapeHtml(formatUsd(pt.dynamicValueUsd))}</div>`,
          `<div style="color:${tooltipMuted};font-size:11px;margin-bottom:4px">${escapeHtml(formatBtcAmount(pt.dynamicBtc))} + ${escapeHtml(formatUsd(pt.cashReserveUsd))} cash</div>`,
          `<div><strong>Steady:</strong> ${escapeHtml(formatUsd(pt.steadyValueUsd))} · ${escapeHtml(formatBtcAmount(pt.steadyBtc))}</div>`,
          `<div style="color:${tooltipMuted};font-size:11px;margin-top:4px">Total Invested: ${escapeHtml(formatUsd(pt.totalInvestedUsd))}</div>`,
          `</div>`,
        ].join("");
      },
    },
    xAxis: {
      type: "time",
      splitNumber: isMobile ? 4 : 7,
      axisLine: { lineStyle: { color: gridLine } },
      axisLabel: {
        hideOverlap: true,
        color: textColor,
        fontSize: isMobile ? 10 : 11,
        fontFamily: "Geist Mono, monospace",
      },
      splitLine: { show: false },
    },
    yAxis: {
      type: "value",
      axisLabel: {
        color: textColor,
        fontSize: isMobile ? 10 : 11,
        fontFamily: "Geist Mono, monospace",
        formatter: (val: number) =>
          isBtcMode
            ? val >= 10
              ? `${val.toFixed(1)}`
              : `${val.toFixed(2)}`
            : formatUsd(val, { compact: true }),
      },
      splitLine: { lineStyle: { color: gridLine } },
    },
    series,
  };
}

export function BacktestLab({
  history,
  models,
  live,
  theme,
  customWeights,
  onChangeCustomWeights,
  onResetCustomWeights,
  weeklyUsd: propWeeklyUsd,
  onChangeWeeklyUsd,
  onUseInSizingCalculator,
}: BacktestLabProps) {
  const chartContainerRef = useRef<HTMLDivElement | null>(null);
  const chartInstanceRef = useRef<echarts.ECharts | null>(null);
  const rememberedWeightsRef = useRef<Partial<Record<SignalId, number>>>({});
  const prevHistoryEndRef = useRef<ISODate>(history.endDate);
  const lastSyncedPropWeeklyUsdRef = useRef<number | undefined>(propWeeklyUsd);
  const lastEmittedWeeklyUsdRef = useRef<number | undefined>(propWeeklyUsd);

  const [isMobile, setIsMobile] = useState<boolean>(() =>
    typeof window === "undefined" ? false : window.innerWidth < 640,
  );
  const [weightsOpen, setWeightsOpen] = useState<boolean>(() =>
    typeof window === "undefined" ? true : window.innerWidth >= 1024,
  );
  const [rulesOpen, setRulesOpen] = useState<boolean>(false);
  const [rollingOpen, setRollingOpen] = useState<boolean>(false);

  const [windowId, setWindowId] = useState<BacktestWindowId>("2018");
  const [customStart, setCustomStart] = useState<ISODate>("2018-01-01");
  const [customEnd, setCustomEnd] = useState<ISODate>(history.endDate);

  const initialWeekly =
    propWeeklyUsd !== undefined &&
    Number.isFinite(propWeeklyUsd) &&
    propWeeklyUsd >= 1
      ? clamp(Math.round(propWeeklyUsd), 1, 100_000)
      : 100;

  const [weeklyUsd, setWeeklyUsd] = useState<number>(initialWeekly);
  const [weeklyUsdDraft, setWeeklyUsdDraft] = useState<string>(
    String(initialWeekly),
  );
  const [weeklyUsdError, setWeeklyUsdError] = useState<string | null>(null);

  const [startingCashReserveUsd, setStartingCashReserveUsd] =
    useState<number>(0);
  const [reserveDraft, setReserveDraft] = useState<string>("0");
  const [reserveError, setReserveError] = useState<string | null>(null);

  const [chartMode, setChartMode] = useState<BacktestChartMode>("usd");

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onResize = () => {
      setIsMobile(window.innerWidth < 640);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (prevHistoryEndRef.current !== history.endDate) {
      const prevEnd = prevHistoryEndRef.current;
      prevHistoryEndRef.current = history.endDate;
      setCustomEnd((cur) => (cur === prevEnd ? history.endDate : cur));
    }
  }, [history.endDate]);

  useEffect(() => {
    if (propWeeklyUsd === undefined) return;
    if (propWeeklyUsd === lastSyncedPropWeeklyUsdRef.current) return;
    lastSyncedPropWeeklyUsdRef.current = propWeeklyUsd;
    const sanitized =
      Number.isFinite(propWeeklyUsd) && propWeeklyUsd >= 1
        ? clamp(Math.round(propWeeklyUsd), 1, 100_000)
        : 100;
    setWeeklyUsd(sanitized);
    if (propWeeklyUsd !== lastEmittedWeeklyUsdRef.current) {
      setWeeklyUsdDraft(String(sanitized));
      setWeeklyUsdError(null);
    }
  }, [propWeeklyUsd]);

  const commitWeeklyUsd = (next: number) => {
    const resolved = clamp(Math.round(next), 1, 100_000);
    lastEmittedWeeklyUsdRef.current = resolved;
    setWeeklyUsd(resolved);
    onChangeWeeklyUsd?.(resolved);
  };

  const zoneBacktestData = useMemo(() => {
    if (models?.backtest?.baseRate && models.backtest.zones.length === 5) {
      return {
        baseRate: models.backtest.baseRate,
        zones: models.backtest.zones,
      };
    }
    return computeCompositeZoneAndBaseRateBacktests(history.rows);
  }, [history.rows, models]);

  const past1yStartDate: ISODate = useMemo(
    () => addDays(history.endDate, -365),
    [history.endDate],
  );

  const activeStartDate: ISODate = useMemo(() => {
    if (windowId === "custom") return customStart;
    if (windowId === "1y") return past1yStartDate;
    return (
      WINDOW_PRESETS.find((w) => w.id === windowId)?.startDate ?? "2018-01-01"
    );
  }, [windowId, customStart, past1yStartDate]);

  const activeEndDate: ISODate = useMemo(
    () => (windowId === "custom" ? customEnd : history.endDate),
    [windowId, customEnd, history.endDate],
  );

  const weightsCustomized = useMemo(
    () => hasCustomSignalWeights(customWeights),
    [customWeights],
  );

  const weightSum = useMemo(
    () => CORE_SIGNAL_IDS.reduce((acc, id) => acc + customWeights[id], 0),
    [customWeights],
  );

  const liveCustomComposite = useMemo(
    () => computeLiveCustomComposite(live, customWeights),
    [live, customWeights],
  );

  const isViewingPresent =
    windowId !== "custom" || activeEndDate >= history.endDate;

  const liveSpot = useMemo(() => {
    if (!isViewingPresent || !live?.spot || !(live.spot.priceUsd > 0)) {
      return null;
    }
    const rawSpotDate = live.asOf?.btcSpot?.slice(0, 10) ?? "";
    const liveSpotDate = isValidIsoDate(rawSpotDate)
      ? rawSpotDate
      : history.endDate;
    return {
      date: liveSpotDate,
      priceUsd: live.spot.priceUsd,
      compositeScore: liveCustomComposite.score,
    };
  }, [isViewingPresent, live, history.endDate, liveCustomComposite.score]);

  const simulation = useMemo(
    () =>
      simulateDcaEquityCurve(history.rows, {
        startDate: activeStartDate,
        endDate: activeEndDate,
        weeklyUsd,
        startingCashReserveUsd,
        weights: customWeights,
        liveSpot,
      }),
    [
      history.rows,
      activeStartDate,
      activeEndDate,
      weeklyUsd,
      startingCashReserveUsd,
      customWeights,
      liveSpot,
    ],
  );

  const rollingWinRate = useMemo(
    () =>
      computeRollingDcaWinRate(history.rows, {
        weeklyUsd,
        startingCashReserveUsd,
        weights: customWeights,
      }),
    [history.rows, weeklyUsd, startingCashReserveUsd, customWeights],
  );

  const chartOption = useMemo(
    () =>
      buildBacktestChartOption(simulation, chartMode, theme, { isMobile }),
    [simulation, chartMode, theme, isMobile],
  );

  useEffect(() => {
    const el = chartContainerRef.current;
    if (!el) return;
    const chart = echarts.init(el, undefined, { renderer: "canvas" });
    chartInstanceRef.current = chart;

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => chart.resize());
      ro.observe(el);
    }
    const onResize = () => chart.resize();
    window.addEventListener("resize", onResize);

    return () => {
      window.removeEventListener("resize", onResize);
      ro?.disconnect();
      chart.dispose();
      chartInstanceRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartInstanceRef.current;
    if (!chart) return;
    chart.setOption(chartOption, { notMerge: true, lazyUpdate: false });
  }, [chartOption]);

  const handleSelectWindow = (id: Exclude<BacktestWindowId, "custom">) => {
    setWindowId(id);
    if (id === "1y") {
      setCustomStart(past1yStartDate);
      setCustomEnd(history.endDate);
      return;
    }
    const found = WINDOW_PRESETS.find((w) => w.id === id);
    if (found) {
      setCustomStart(found.startDate);
      setCustomEnd(history.endDate);
    }
  };

  const handleToggleSignal = (id: SignalId) => {
    const current = customWeights[id];
    if (current > 0) {
      rememberedWeightsRef.current[id] = current;
      onChangeCustomWeights({ ...customWeights, [id]: 0 });
    } else {
      const restored =
        rememberedWeightsRef.current[id] ?? CORE_SIGNAL_WEIGHTS[id];
      onChangeCustomWeights({ ...customWeights, [id]: restored });
    }
  };

  const handleSlideWeight = (id: SignalId, pctValue: number) => {
    const frac = roundTo(clamp(pctValue, 0, 100) / 100, 4);
    if (frac > 0) {
      rememberedWeightsRef.current[id] = frac;
    }
    onChangeCustomWeights({ ...customWeights, [id]: frac });
  };

  const { summary } = simulation;
  const hasSimulationData = summary.weeks > 0;
  const alphaPositive = summary.btcAlphaPct >= 0;
  const btcDiff = summary.dynamicDcaBtc - summary.steadyDcaBtc;
  const costReductionPct =
    summary.steadyAvgCostUsd > 0
      ? ((summary.dynamicAvgCostUsd / summary.steadyAvgCostUsd) - 1) * 100
      : 0;
  const showZeroCashNotice =
    hasSimulationData &&
    (simulation.weeksConstrainedByZeroCash / summary.weeks >= 0.5 ||
      (simulation.weeksConstrainedByZeroCash > 0 &&
        Math.abs(summary.btcAlphaPct) < 0.25));

  const dynamicLegendLabel =
    chartMode === "btc"
      ? "Dynamic DCA (BTC + Cash Equiv.)"
      : chartMode === "btc-actual"
        ? "Dynamic DCA (Actual BTC Bought)"
        : "Dynamic Portfolio Value ($)";
  const steadyLegendLabel =
    chartMode === "usd"
      ? "Steady Weekly DCA Value ($)"
      : "Steady Weekly DCA (BTC)";

  return (
    <section
      id="backtest-lab"
      aria-label="Strategy Simulator: Dynamic DCA vs. Steady Weekly Buying"
      className="btc-card space-y-6 rounded-2xl p-4 sm:p-6"
      data-testid="backtest-lab"
    >
      {/* Header */}
      <div>
        <p
          className="font-mono-tabular text-[11px] font-semibold uppercase tracking-widest"
          style={{ color: "var(--accent-brand)" }}
        >
          100% Client-Side Simulator
        </p>
        <h1
          className="mt-0.5 text-xl font-bold tracking-tight sm:text-2xl"
          style={{ color: "var(--text-primary)" }}
        >
          Strategy Simulator: Dynamic DCA vs. Steady Weekly Buying
        </h1>
        <p
          className="mt-1 max-w-3xl text-sm"
          style={{ color: "var(--text-muted)" }}
        >
          Compares buying the same dollar amount of Bitcoin every week against
          adjusting weekly buys using our 5 market signals — using identical
          total cash, where money held back in overheated markets builds a cash
          reserve for cheaper weeks.
        </p>
      </div>

      {/* Step 1 · Choose Your Scenario */}
      <div className="btc-inset space-y-4 rounded-xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            className="font-mono-tabular text-xs font-semibold uppercase tracking-wider"
            style={{ color: "var(--accent-brand)" }}
          >
            Step 1 · Choose Your Scenario
          </h2>
          {hasSimulationData ? (
            <span
              className="font-mono-tabular text-[11px]"
              style={{ color: "var(--text-muted)" }}
            >
              {summary.startDate} → {summary.endDate} ({summary.weeks}{" "}
              {summary.weeks === 1 ? "week" : "weeks"})
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-start gap-4">
          {/* Weekly Budget */}
          <div className="min-w-[170px]">
            <label
              htmlFor="bt-weekly-usd"
              className="font-mono-tabular block text-xs font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              Invest weekly
            </label>
            <div
              className="mt-1 flex min-h-[44px] items-center rounded-lg border"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: weeklyUsdError
                  ? "var(--tone-rose)"
                  : "var(--border-subtle)",
              }}
            >
              <span
                className="font-mono-tabular pl-2.5 text-sm font-semibold select-none"
                style={{ color: "var(--text-muted)" }}
                aria-hidden="true"
              >
                $
              </span>
              <input
                id="bt-weekly-usd"
                data-testid="bt-weekly-usd"
                type="number"
                min={1}
                max={100000}
                step={1}
                aria-invalid={weeklyUsdError ? "true" : undefined}
                aria-describedby={
                  weeklyUsdError ? "bt-weekly-usd-error" : undefined
                }
                value={weeklyUsdDraft}
                onChange={(e) => {
                  const raw = e.target.value;
                  setWeeklyUsdDraft(raw);
                  const trimmed = raw.trim();
                  if (trimmed === "") {
                    setWeeklyUsdError("Enter $1 – $100,000");
                    return;
                  }
                  const v = Number(trimmed);
                  if (!Number.isFinite(v) || v < 1 || v > 100_000) {
                    setWeeklyUsdError("Enter $1 – $100,000");
                    return;
                  }
                  setWeeklyUsdError(null);
                  commitWeeklyUsd(v);
                }}
                onBlur={() => {
                  const trimmed = weeklyUsdDraft.trim();
                  const v = Number(trimmed);
                  const resolved =
                    trimmed !== "" && Number.isFinite(v)
                      ? clamp(Math.round(v), 1, 100_000)
                      : weeklyUsd;
                  commitWeeklyUsd(resolved);
                  setWeeklyUsdDraft(String(resolved));
                  setWeeklyUsdError(null);
                }}
                className="font-mono-tabular min-h-[44px] w-28 bg-transparent py-1.5 pr-2.5 pl-1 text-sm font-semibold"
                style={{ color: "var(--text-primary)" }}
              />
              <span
                className="font-mono-tabular pr-2.5 text-xs select-none"
                style={{ color: "var(--text-muted)" }}
              >
                / wk
              </span>
            </div>
            {weeklyUsdError ? (
              <p
                id="bt-weekly-usd-error"
                data-testid="bt-weekly-usd-error"
                role="status"
                className="font-mono-tabular mt-1 text-[11px]"
                style={{ color: "var(--tone-rose)" }}
              >
                {weeklyUsdError}
              </p>
            ) : null}
          </div>

          {/* Starting Window Pills */}
          <div className="min-w-0 flex-1">
            <span
              className="font-mono-tabular block text-xs font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              Starting window
            </span>
            <div
              className="mt-1 flex flex-wrap items-center gap-1.5"
              role="group"
              aria-label="Historical backtest windows"
            >
              {WINDOW_PRESETS.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  aria-pressed={windowId === w.id}
                  onClick={() => handleSelectWindow(w.id)}
                  data-testid={`bt-window-${w.id}`}
                  className="btc-btn min-h-[44px] rounded-lg px-3 py-1.5 text-xs font-medium"
                >
                  {w.label}
                </button>
              ))}
              <button
                type="button"
                aria-pressed={windowId === "1y"}
                onClick={() => handleSelectWindow("1y")}
                data-testid="bt-window-1y"
                className="btc-btn min-h-[44px] rounded-lg px-3 py-1.5 text-xs font-medium"
              >
                Past 1Y
              </button>
              <button
                type="button"
                aria-pressed={windowId === "custom"}
                onClick={() => setWindowId("custom")}
                data-testid="bt-window-custom"
                className="btc-btn min-h-[44px] rounded-lg px-3 py-1.5 text-xs font-medium"
              >
                Custom
              </button>
            </div>
          </div>

          {/* Starting Reserve */}
          <div className="min-w-[175px]">
            <label
              htmlFor="bt-starting-reserve"
              className="font-mono-tabular block text-xs font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              Starting reserve (optional)
            </label>
            <div
              className="mt-1 flex min-h-[44px] items-center rounded-lg border"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: reserveError
                  ? "var(--tone-rose)"
                  : "var(--border-subtle)",
              }}
            >
              <span
                className="font-mono-tabular pl-2.5 text-sm font-semibold select-none"
                style={{ color: "var(--text-muted)" }}
                aria-hidden="true"
              >
                $
              </span>
              <input
                id="bt-starting-reserve"
                data-testid="bt-starting-reserve"
                type="number"
                min={0}
                max={10000000}
                step={1}
                aria-invalid={reserveError ? "true" : undefined}
                aria-describedby={
                  reserveError ? "bt-starting-reserve-error" : undefined
                }
                value={reserveDraft}
                onChange={(e) => {
                  const raw = e.target.value;
                  setReserveDraft(raw);
                  const trimmed = raw.trim();
                  if (trimmed === "") {
                    setReserveError(null);
                    setStartingCashReserveUsd(0);
                    return;
                  }
                  const v = Number(trimmed);
                  if (!Number.isFinite(v) || v < 0 || v > 10_000_000) {
                    setReserveError("Enter $0 – $10,000,000");
                    return;
                  }
                  setReserveError(null);
                  setStartingCashReserveUsd(Math.round(v));
                }}
                onBlur={() => {
                  const trimmed = reserveDraft.trim();
                  if (trimmed === "") {
                    setStartingCashReserveUsd(0);
                    setReserveDraft("0");
                    setReserveError(null);
                    return;
                  }
                  const v = Number(trimmed);
                  const resolved = Number.isFinite(v)
                    ? clamp(Math.round(v), 0, 10_000_000)
                    : startingCashReserveUsd;
                  setStartingCashReserveUsd(resolved);
                  setReserveDraft(String(resolved));
                  setReserveError(null);
                }}
                className="font-mono-tabular min-h-[44px] w-32 bg-transparent py-1.5 pr-2.5 pl-1 text-sm font-semibold"
                style={{ color: "var(--text-primary)" }}
              />
            </div>
            {reserveError ? (
              <p
                id="bt-starting-reserve-error"
                data-testid="bt-starting-reserve-error"
                role="status"
                className="font-mono-tabular mt-1 text-[11px]"
                style={{ color: "var(--tone-rose)" }}
              >
                {reserveError}
              </p>
            ) : null}
          </div>
        </div>

        {/* Custom From / To Date Grid */}
        {windowId === "custom" ? (
          <div className="grid grid-cols-2 gap-2 pt-1 sm:max-w-md">
            <div>
              <label
                htmlFor="bt-start-date"
                className="font-mono-tabular block text-[11px] font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                From
              </label>
              <input
                id="bt-start-date"
                data-testid="bt-start-date"
                type="date"
                min={history.startDate}
                max={customEnd <= history.endDate ? customEnd : history.endDate}
                value={customStart}
                onChange={(e) => {
                  if (e.target.value) setCustomStart(e.target.value);
                }}
                className="font-mono-tabular mt-1 min-h-[44px] w-full rounded-lg border px-2.5 py-1.5 text-xs"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              />
            </div>
            <div>
              <label
                htmlFor="bt-end-date"
                className="font-mono-tabular block text-[11px] font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                To
              </label>
              <input
                id="bt-end-date"
                data-testid="bt-end-date"
                type="date"
                min={
                  customStart >= history.startDate
                    ? customStart
                    : history.startDate
                }
                max={history.endDate}
                value={customEnd}
                onChange={(e) => {
                  if (e.target.value) setCustomEnd(e.target.value);
                }}
                className="font-mono-tabular mt-1 min-h-[44px] w-full rounded-lg border px-2.5 py-1.5 text-xs"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              />
            </div>
          </div>
        ) : null}

        {/* Live 1-Sentence Plain-English Takeaway Banner */}
        <div
          data-testid="bt-takeaway-banner"
          className="rounded-lg border px-3.5 py-2.5 text-xs leading-relaxed sm:text-sm"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: hasSimulationData
              ? alphaPositive
                ? "var(--tone-emerald)"
                : "var(--tone-amber)"
              : "var(--border-subtle)",
            color: "var(--text-secondary)",
          }}
        >
          {hasSimulationData ? (
            <>
              Investing{" "}
              <strong style={{ color: "var(--text-primary)" }}>
                {formatUsd(summary.totalInvestedUsd)}
              </strong>{" "}
              total ({formatWholeOrUsd(weeklyUsd)}/wk
              {startingCashReserveUsd > 0
                ? ` + ${formatWholeOrUsd(startingCashReserveUsd)} reserve`
                : ""}{" "}
              over {summary.weeks} {summary.weeks === 1 ? "week" : "weeks"}):
              Dynamic DCA ended at{" "}
              <strong style={{ color: "var(--text-primary)" }}>
                {formatUsd(simulation.dynamicFinalValueUsd)}
              </strong>{" "}
              ({formatSignedPct(simulation.dynamicRoiPct, 1)} ROI) vs. Steady
              DCA at{" "}
              <strong style={{ color: "var(--text-primary)" }}>
                {formatUsd(simulation.steadyFinalValueUsd)}
              </strong>{" "}
              ({formatSignedPct(simulation.steadyRoiPct, 1)} ROI) —{" "}
              <strong
                style={{
                  color: alphaPositive
                    ? "var(--tone-emerald)"
                    : "var(--tone-rose)",
                }}
              >
                {formatSignedPct(summary.btcAlphaPct, 2)} BTC advantage
              </strong>{" "}
              ({btcDiff >= 0 ? "+" : "-"}
              {formatBtcAmount(Math.abs(btcDiff))} equiv.), with{" "}
              <strong style={{ color: "var(--text-primary)" }}>
                {simulation.unspentCashUsd >= 1
                  ? `${formatUsd(simulation.unspentCashUsd)} cash reserve remaining`
                  : "all cash deployed"}
              </strong>
              .
            </>
          ) : (
            <span>
              Invalid window ({summary.startDate} → {summary.endDate}): set
              From earlier than or equal to To to compare strategies.
            </span>
          )}
        </div>

        {/* Contextual Zero-Cash Constraint Notice */}
        {showZeroCashNotice ? (
          <div
            data-testid="bt-zero-cash-notice"
            role="status"
            className="rounded-lg border px-3.5 py-2.5 text-xs leading-relaxed"
            style={{
              backgroundColor: "var(--tone-amber-soft)",
              borderColor: "var(--tone-amber)",
              color: "var(--text-primary)",
            }}
          >
            <strong style={{ color: "var(--tone-amber)" }}>
              Dry-powder constraint:
            </strong>{" "}
            In {simulation.weeksConstrainedByZeroCash} of {summary.weeks}{" "}
            weeks, signals wanted to buy 1.5×–2.5×, but with{" "}
            {formatUsd(simulation.startingCashReserveUsd)} starting reserve and
            no prior overheated weeks to bank cash, Dynamic DCA was capped at
            your weekly budget. Add a starting reserve above to test dry-powder
            accumulation.
          </div>
        ) : null}

        {/* Compact Rolling 4-Year Win Rate Disclosure */}
        {rollingWinRate.total > 0 ? (
          <div
            data-testid="bt-rolling-win-rate"
            className="rounded-lg border px-3 py-2"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-subtle)",
            }}
          >
            <button
              type="button"
              aria-expanded={rollingOpen}
              aria-controls="bt-rolling-win-rate-list"
              onClick={() => setRollingOpen((prev) => !prev)}
              className="font-mono-tabular flex min-h-[44px] w-full items-center justify-between gap-2 text-left text-xs font-medium"
              style={{ color: "var(--text-secondary)", cursor: "pointer" }}
            >
              <span>
                Rolling 4-Year Win Rate vs. Steady DCA:{" "}
                <strong style={{ color: "var(--text-primary)" }}>
                  {rollingWinRate.wins}/{rollingWinRate.total} windows (
                  {rollingWinRate.winRatePct.toFixed(0)}%)
                </strong>
              </span>
              <span
                className="shrink-0 text-[11px]"
                style={{ color: "var(--text-muted)" }}
              >
                {rollingOpen ? "Hide windows ▴" : "Show windows ▾"}
              </span>
            </button>

            {rollingOpen ? (
              <div
                id="bt-rolling-win-rate-list"
                className="mt-2 grid gap-1.5 border-t pt-2.5 sm:grid-cols-2 lg:grid-cols-3"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                {rollingWinRate.windows.map((w) => (
                  <div
                    key={w.startDate}
                    className="font-mono-tabular flex items-center justify-between rounded border px-2.5 py-1.5 text-[11px]"
                    style={{
                      backgroundColor: "var(--bg-inset)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    <span style={{ color: "var(--text-secondary)" }}>
                      {w.startDate.slice(0, 4)}–{w.endDate.slice(0, 4)}
                    </span>
                    <span
                      className="font-semibold"
                      style={{
                        color: w.won
                          ? "var(--tone-emerald)"
                          : "var(--tone-rose)",
                      }}
                    >
                      {formatSignedPct(w.btcAlphaPct, 1)}{" "}
                      {w.won ? "Won" : "Behind"}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Main Split: Step 2 (Left 8 cols) + Step 3 (Right 4 cols) */}
      <div className="grid gap-5 lg:grid-cols-12">
        {/* Step 2 · Compare Outcomes */}
        <div className="min-w-0 space-y-4 lg:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2
              className="font-mono-tabular text-xs font-semibold uppercase tracking-wider"
              style={{ color: "var(--accent-brand)" }}
            >
              Step 2 · Compare Outcomes
            </h2>
          </div>

          {/* 4 Human-Readable KPI Cards */}
          <div
            className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
            data-testid="backtest-kpis"
          >
            {/* 1. Ending Portfolio */}
            <div
              className="btc-inset rounded-xl p-3.5"
              data-testid="bt-kpi-ending-value"
            >
              <div
                className="font-mono-tabular text-[10px] font-semibold uppercase tracking-wider"
                style={{ color: "var(--text-muted)" }}
              >
                Ending Portfolio
              </div>
              <div
                className="font-mono-tabular mt-1 text-lg font-bold tracking-tight"
                style={{
                  color: hasSimulationData
                    ? "var(--text-primary)"
                    : "var(--text-dim)",
                }}
              >
                {hasSimulationData
                  ? formatUsd(simulation.dynamicFinalValueUsd)
                  : "—"}
              </div>
              <p
                className="font-mono-tabular mt-1 text-[10px]"
                style={{ color: "var(--text-muted)" }}
              >
                {hasSimulationData
                  ? `${formatSignedPct(simulation.dynamicRoiPct, 1)} ROI (${simulation.dynamicProfitUsd >= 0 ? "+" : ""}${formatUsd(simulation.dynamicProfitUsd, { compact: true })})`
                  : "Select From ≤ To"}
              </p>
              <p
                className="font-mono-tabular mt-0.5 text-[10px]"
                style={{ color: "var(--text-dim)" }}
              >
                {hasSimulationData
                  ? `Steady: ${formatUsd(simulation.steadyFinalValueUsd, { compact: true })} (${formatSignedPct(simulation.steadyRoiPct, 1)}) · ${formatUsd(summary.totalInvestedUsd, { compact: true })} invested`
                  : "Steady: —"}
              </p>
            </div>

            {/* 2. BTC Advantage vs Steady */}
            <div className="btc-inset rounded-xl p-3.5">
              <div
                className="font-mono-tabular text-[10px] font-semibold uppercase tracking-wider"
                style={{ color: "var(--text-muted)" }}
              >
                BTC Advantage vs Steady
              </div>
              <div
                className="font-mono-tabular mt-1 text-xl font-bold tracking-tight"
                style={{
                  color: !hasSimulationData
                    ? "var(--text-dim)"
                    : alphaPositive
                      ? "var(--tone-emerald)"
                      : "var(--tone-rose)",
                }}
                data-testid="bt-kpi-alpha"
              >
                {hasSimulationData
                  ? formatSignedPct(summary.btcAlphaPct, 2)
                  : "—"}
              </div>
              <p
                className="font-mono-tabular mt-1 text-[10px]"
                style={{ color: "var(--text-dim)" }}
              >
                {hasSimulationData
                  ? `${btcDiff >= 0 ? "+" : "-"}${formatBtcAmount(Math.abs(btcDiff))} · ${summary.weeks} wks`
                  : "Select From ≤ To date range"}
              </p>
            </div>

            {/* 3. BTC Bought + Cash Reserve */}
            <div
              className="btc-inset rounded-xl p-3.5"
              data-testid="bt-kpi-btc-reserve"
            >
              <div
                className="font-mono-tabular text-[10px] font-semibold uppercase tracking-wider"
                style={{ color: "var(--text-muted)" }}
              >
                BTC Bought + Cash Reserve
              </div>
              <div
                className="font-mono-tabular mt-1 text-lg font-bold tracking-tight"
                style={{
                  color: hasSimulationData
                    ? "var(--text-primary)"
                    : "var(--text-dim)",
                }}
                data-testid="bt-kpi-dynamic-btc"
              >
                {hasSimulationData
                  ? formatBtcAmount(simulation.actualDynamicBtc)
                  : "—"}
              </div>
              <div
                className="font-mono-tabular mt-0.5 text-[11px] font-semibold"
                style={{
                  color:
                    hasSimulationData && simulation.unspentCashUsd > 0
                      ? "var(--tone-amber)"
                      : "var(--text-muted)",
                }}
                data-testid="bt-kpi-cash-reserve"
              >
                {hasSimulationData
                  ? `+ ${formatUsd(simulation.unspentCashUsd)} cash reserve`
                  : "+ $0 cash reserve"}
              </div>
              <p
                className="font-mono-tabular mt-1 text-[10px]"
                style={{ color: "var(--text-dim)" }}
                data-testid="bt-kpi-steady-btc"
              >
                Steady:{" "}
                {hasSimulationData
                  ? formatBtcAmount(summary.steadyDcaBtc)
                  : "—"}{" "}
                · Equiv:{" "}
                {hasSimulationData
                  ? formatBtcAmount(summary.dynamicDcaBtc)
                  : "—"}
              </p>
            </div>

            {/* 4. Avg Buy Price & Drawdown */}
            <div className="btc-inset rounded-xl p-3.5">
              <div
                className="font-mono-tabular text-[10px] font-semibold uppercase tracking-wider"
                style={{ color: "var(--text-muted)" }}
              >
                Avg Buy Price &amp; Drawdown
              </div>
              <div
                className="font-mono-tabular mt-1 text-lg font-bold tracking-tight"
                style={{
                  color: hasSimulationData
                    ? "var(--text-primary)"
                    : "var(--text-dim)",
                }}
                data-testid="bt-kpi-avg-cost"
              >
                {hasSimulationData
                  ? formatUsd(summary.dynamicAvgCostUsd)
                  : "—"}
              </div>
              <p
                className="font-mono-tabular mt-0.5 text-[10px]"
                style={{ color: "var(--text-muted)" }}
              >
                {hasSimulationData
                  ? `Steady: ${formatUsd(summary.steadyAvgCostUsd)} (${formatSignedPct(costReductionPct, 1)})`
                  : "Steady: —"}
              </p>
              <div className="font-mono-tabular mt-1 flex flex-wrap items-center gap-1.5 text-[10px]">
                <span
                  className="font-semibold"
                  style={{
                    color: hasSimulationData
                      ? "var(--tone-rose)"
                      : "var(--text-dim)",
                  }}
                  data-testid="bt-kpi-max-dd"
                >
                  Max DD:{" "}
                  {hasSimulationData
                    ? formatSignedPct(simulation.dynamicMaxDrawdownPct, 1)
                    : "—"}
                </span>
                <span style={{ color: "var(--text-dim)" }}>
                  vs{" "}
                  {hasSimulationData
                    ? formatSignedPct(simulation.steadyMaxDrawdownPct, 1)
                    : "—"}
                </span>
                <span
                  tabIndex={0}
                  title="Time-Weighted Return (TWR) Max Drawdown strips out weekly cash deposits so new inflows don't mask true portfolio drops."
                  aria-label="TWR explanation: Time-Weighted Return strips out weekly cash deposits so new inflows don't mask true portfolio drops."
                  className="rounded border px-1 py-0.25 text-[9px] font-semibold"
                  style={{
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-muted)",
                    cursor: "help",
                  }}
                >
                  TWR
                </span>
              </div>
            </div>
          </div>

          {/* Chart Card */}
          <div className="btc-inset space-y-3 rounded-xl p-3 sm:p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                className="font-mono-tabular text-xs"
                style={{ color: "var(--text-secondary)" }}
              >
                {hasSimulationData ? (
                  <>
                    Window: <strong>{summary.startDate}</strong> →{" "}
                    <strong>{summary.endDate}</strong> · Dynamic:{" "}
                    <strong style={{ color: "var(--tone-emerald)" }}>
                      {formatUsd(simulation.dynamicFinalValueUsd, {
                        compact: true,
                      })}
                    </strong>{" "}
                    vs. Steady{" "}
                    <strong>
                      {formatUsd(simulation.steadyFinalValueUsd, {
                        compact: true,
                      })}
                    </strong>
                  </>
                ) : (
                  <span>
                    Invalid window: <strong>{summary.startDate}</strong> →{" "}
                    <strong>{summary.endDate}</strong> (set From ≤ To)
                  </span>
                )}
              </div>

              <div
                className="inline-flex flex-wrap rounded-lg border p-0.5"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)",
                }}
                role="group"
                aria-label="Backtest chart display mode"
              >
                <button
                  type="button"
                  aria-pressed={chartMode === "usd"}
                  onClick={() => setChartMode("usd")}
                  data-testid="bt-chart-mode-usd"
                  className="btc-btn min-h-[44px] rounded-md border-0 px-2.5 py-1 text-[11px] font-medium"
                >
                  Portfolio Value ($)
                </button>
                <button
                  type="button"
                  aria-pressed={chartMode === "btc"}
                  onClick={() => setChartMode("btc")}
                  data-testid="bt-chart-mode-btc"
                  className="btc-btn min-h-[44px] rounded-md border-0 px-2.5 py-1 text-[11px] font-medium"
                >
                  BTC + Cash Equiv.
                </button>
                <button
                  type="button"
                  aria-pressed={chartMode === "btc-actual"}
                  onClick={() => setChartMode("btc-actual")}
                  data-testid="bt-chart-mode-btc-actual"
                  className="btc-btn min-h-[44px] rounded-md border-0 px-2.5 py-1 text-[11px] font-medium"
                >
                  Actual BTC Bought
                </button>
              </div>
            </div>

            {/* External HTML Legend (prevents mobile overlap with chart canvas) */}
            <div
              data-testid="bt-chart-legend"
              className="font-mono-tabular flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]"
              style={{ color: "var(--text-secondary)" }}
            >
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="inline-block h-0.5 w-4"
                  style={{
                    backgroundColor:
                      theme === "dark" ? "#34d399" : "#047857",
                  }}
                />
                {dynamicLegendLabel}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="inline-block w-4 border-t-2 border-dashed"
                  style={{
                    borderColor: theme === "dark" ? "#38bdf8" : "#0284c7",
                  }}
                />
                {steadyLegendLabel}
              </span>
              {chartMode === "usd" ? (
                <span className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="inline-block w-4 border-t-2 border-dotted"
                    style={{
                      borderColor: theme === "dark" ? "#94a3b8" : "#64748b",
                    }}
                  />
                  Total Cash Invested ($)
                </span>
              ) : null}
            </div>

            <div className="relative">
              <div
                ref={chartContainerRef}
                className="h-[300px] w-full sm:h-[340px]"
                data-testid="backtest-chart"
                role="img"
                aria-label={`Backtest comparison chart showing Dynamic DCA vs Steady Weekly DCA in ${
                  chartMode === "usd"
                    ? "USD portfolio value"
                    : chartMode === "btc-actual"
                      ? "actual BTC bought"
                      : "BTC plus cash equivalent"
                }`}
              />
              {simulation.points.length === 0 ? (
                <div
                  className="font-mono-tabular absolute inset-0 flex items-center justify-center rounded-lg text-xs"
                  style={{
                    backgroundColor: "var(--bg-inset)",
                    color: "var(--text-dim)",
                  }}
                >
                  No eligible weekly bars in selected date range. Adjust From /
                  To dates.
                </div>
              ) : null}
            </div>

            {/* Dynamic DCA Multipliers Strip + Expandable Buying Rules Table */}
            <div
              className="space-y-2 border-t pt-2.5"
              style={{ borderColor: "var(--border-subtle)" }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px]"
                  style={{ color: "var(--text-dim)" }}
                >
                  <span className="font-mono-tabular font-semibold uppercase">
                    Buying Multipliers:
                  </span>
                  {COMPOSITE_ZONES.map((z) => (
                    <span key={z.id} className="font-mono-tabular">
                      <span style={{ color: getZoneColorVar(z.tone) }}>●</span>{" "}
                      {z.label.split(" / ")[0]}{" "}
                      <strong>
                        {DYNAMIC_DCA_MULTIPLIERS[z.id].toFixed(1)}×
                      </strong>
                    </span>
                  ))}
                </div>

                <button
                  type="button"
                  aria-expanded={rulesOpen}
                  aria-controls="bt-rules-table"
                  onClick={() => setRulesOpen((prev) => !prev)}
                  data-testid="bt-rules-toggle"
                  className="btc-btn font-mono-tabular min-h-[44px] rounded-lg px-2.5 py-1 text-[11px] font-medium"
                >
                  How the buying rules work {rulesOpen ? "▴" : "▾"}
                </button>
              </div>

              {rulesOpen ? (
                <div
                  id="bt-rules-table"
                  data-testid="bt-rules-table"
                  className="overflow-x-auto rounded-lg border p-2.5"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  <table className="font-mono-tabular w-full min-w-[520px] border-collapse text-xs">
                    <thead>
                      <tr
                        className="border-b text-left text-[11px]"
                        style={{
                          borderColor: "var(--border-subtle)",
                          color: "var(--text-muted)",
                        }}
                      >
                        <th scope="col" className="py-1.5 pr-3 font-semibold">
                          Market Signal Zone
                        </th>
                        <th scope="col" className="px-2 py-1.5 font-semibold">
                          Multiplier
                        </th>
                        <th scope="col" className="px-2 py-1.5 font-semibold">
                          Weekly Spend ({formatWholeOrUsd(weeklyUsd)} base)
                        </th>
                        <th scope="col" className="pl-2 py-1.5 font-semibold">
                          Cash Reserve Effect
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {COMPOSITE_ZONES.map((z) => {
                        const mult = DYNAMIC_DCA_MULTIPLIERS[z.id];
                        const spend = roundTo(weeklyUsd * mult, 2);
                        const diff = roundTo(spend - weeklyUsd, 2);
                        const reserveEffect =
                          diff > 0
                            ? `Draws +${formatWholeOrUsd(diff)}/wk from reserve`
                            : diff < 0
                              ? `Banks ${formatWholeOrUsd(Math.abs(diff))}/wk to reserve`
                              : "Neutral — spends exact weekly budget";

                        return (
                          <tr
                            key={z.id}
                            className="border-b last:border-b-0"
                            style={{ borderColor: "var(--border-subtle)" }}
                          >
                            <th
                              scope="row"
                              className="py-2 pr-3 text-left font-semibold whitespace-nowrap"
                              style={{ color: getZoneColorVar(z.tone) }}
                            >
                              {z.label}{" "}
                              <span
                                className="font-normal"
                                style={{ color: "var(--text-dim)" }}
                              >
                                ({z.minScore}–{z.maxScore})
                              </span>
                            </th>
                            <td
                              className="px-2 py-2 font-bold whitespace-nowrap"
                              style={{ color: "var(--text-primary)" }}
                            >
                              {mult.toFixed(1)}×
                            </td>
                            <td
                              className="px-2 py-2 whitespace-nowrap"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {formatWholeOrUsd(weeklyUsd)} × {mult.toFixed(1)}×
                              ={" "}
                              <strong style={{ color: "var(--text-primary)" }}>
                                {formatWholeOrUsd(spend)}/wk
                              </strong>
                            </td>
                            <td
                              className="pl-2 py-2 whitespace-nowrap"
                              style={{ color: "var(--text-muted)" }}
                            >
                              {reserveEffect}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </div>
          </div>
        </div>

        {/* Step 3 · Customize Signal Weights (Optional) */}
        <div
          className="btc-inset flex min-w-0 flex-col justify-between gap-4 rounded-xl p-4 lg:col-span-4"
          data-testid="custom-weights-panel"
        >
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2
                  className="font-mono-tabular text-xs font-semibold uppercase tracking-wider"
                  style={{ color: "var(--accent-brand)" }}
                >
                  Step 3 · Customize Signal Weights (Optional)
                </h2>
                <p
                  className="mt-0.5 text-[11px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  Importance weights auto-normalize to 100% and save locally in
                  your browser.
                </p>
              </div>

              <button
                type="button"
                aria-expanded={weightsOpen}
                aria-controls="custom-weights-body"
                onClick={() => setWeightsOpen((prev) => !prev)}
                data-testid="custom-weights-toggle"
                className="btc-btn font-mono-tabular min-h-[44px] shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-medium"
              >
                {weightsOpen ? "Hide ▴" : "Edit ▾"}
              </button>
            </div>

            {weightsOpen ? (
              <div id="custom-weights-body" className="space-y-3">
                {/* Preset Weight Profiles + Reset */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {WEIGHT_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => onChangeCustomWeights({ ...preset.weights })}
                      data-testid={`weight-preset-${preset.id}`}
                      className="btc-btn min-h-[44px] rounded-lg px-2.5 py-1 text-[11px] font-medium"
                    >
                      {preset.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={onResetCustomWeights}
                    disabled={!weightsCustomized}
                    data-testid="reset-weights-btn"
                    className="btc-btn min-h-[44px] rounded-lg px-2.5 py-1 text-[11px] font-semibold disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    Reset Weights
                  </button>
                </div>

                {weightSum <= 0 ? (
                  <div
                    role="alert"
                    className="font-mono-tabular rounded-lg border px-2.5 py-2 text-[11px]"
                    style={{
                      backgroundColor: "var(--tone-amber-soft)",
                      borderColor: "var(--border-accent)",
                      color: "var(--tone-amber)",
                    }}
                  >
                    All signals disabled — composite falls back to Neutral
                    (50.0). Enable at least one core signal.
                  </div>
                ) : null}

                <div className="space-y-2.5">
                  {CORE_SIGNAL_IDS.map((id) => {
                    const rawWeight = customWeights[id];
                    const enabled = rawWeight > 0;
                    const sliderPct = Math.round(rawWeight * 100);
                    const normUserPct =
                      weightSum > 0
                        ? roundTo((rawWeight / weightSum) * 100, 1)
                        : 0;
                    const effectiveSharePct = roundTo(
                      (liveCustomComposite.effectiveWeights[id] ?? 0) * 100,
                      1,
                    );
                    const liveSignal = live.signals.find((s) => s.id === id);
                    const isUnavailable =
                      liveCustomComposite.unavailableSignals.includes(id);
                    const isAdjusted =
                      isUnavailable ||
                      (weightSum > 0 &&
                        (Math.abs(effectiveSharePct - normUserPct) > 0.1 ||
                          Boolean(liveSignal?.note)));

                    return (
                      <div
                        key={id}
                        className="space-y-1 rounded-lg border p-2.5"
                        style={{
                          backgroundColor: "var(--bg-surface)",
                          borderColor: "var(--border-subtle)",
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <label
                            htmlFor={`weight-toggle-${id}`}
                            className="flex min-h-[44px] cursor-pointer items-center gap-2 text-xs font-medium"
                            style={{
                              color: enabled
                                ? "var(--text-primary)"
                                : "var(--text-muted)",
                            }}
                          >
                            <input
                              id={`weight-toggle-${id}`}
                              data-testid={`weight-toggle-${id}`}
                              type="checkbox"
                              checked={enabled}
                              onChange={() => handleToggleSignal(id)}
                              className="h-5 w-5 shrink-0 accent-amber-500"
                            />
                            <span>{SIGNAL_LABELS[id]}</span>
                          </label>
                        </div>

                        <div className="flex items-center gap-2">
                          <input
                            id={`weight-slider-${id}`}
                            data-testid={`weight-slider-${id}`}
                            type="range"
                            min={0}
                            max={100}
                            step={1}
                            aria-label={`${SIGNAL_LABELS[id]} weight`}
                            value={sliderPct}
                            onChange={(e) =>
                              handleSlideWeight(id, Number(e.target.value))
                            }
                            className="h-11 min-w-0 flex-1 cursor-pointer accent-amber-500 sm:h-6"
                          />
                        </div>

                        <div className="font-mono-tabular flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                          <span style={{ color: "var(--text-muted)" }}>
                            Importance {sliderPct}% → Live{" "}
                            <span
                              className="font-bold"
                              style={{
                                color: enabled
                                  ? "var(--accent-brand)"
                                  : "var(--text-dim)",
                              }}
                              data-testid={`weight-norm-${id}`}
                            >
                              {effectiveSharePct.toFixed(1)}%
                            </span>
                          </span>

                          {isAdjusted ? (
                            <span
                              className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
                              style={{
                                backgroundColor: "var(--tone-amber-soft)",
                                color: "var(--tone-amber)",
                              }}
                            >
                              {normUserPct.toFixed(1)}% base →{" "}
                              {effectiveSharePct.toFixed(1)}% live
                            </span>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>

          {/* Live Re-Weighted Composite Preview + Explicit CTA */}
          <div className="space-y-2.5">
            <div
              className="font-mono-tabular rounded-xl border p-3 text-xs"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: weightsCustomized
                  ? "var(--border-accent)"
                  : "var(--border-subtle)",
              }}
              data-testid="custom-composite-preview"
            >
              <div className="flex items-center justify-between gap-2">
                <span style={{ color: "var(--text-muted)" }}>
                  Today&apos;s {weightsCustomized ? "Custom" : "Default"} Score
                </span>
                <span
                  className="text-sm font-bold"
                  style={{
                    color: getZoneColorVar(liveCustomComposite.zoneTone),
                  }}
                >
                  {liveCustomComposite.score.toFixed(1)} / 100
                </span>
              </div>
              <div
                className="mt-1 flex items-center justify-between text-[11px]"
                style={{ color: "var(--text-dim)" }}
              >
                <span>{liveCustomComposite.zoneLabel}</span>
                <span>Default: {live.composite.score.toFixed(1)}</span>
              </div>
            </div>

            <button
              type="button"
              data-testid="use-in-sizing-cta"
              onClick={() =>
                onUseInSizingCalculator?.({
                  weeklyUsd,
                  useCustomScore: weightsCustomized,
                })
              }
              className="btc-btn min-h-[44px] w-full rounded-xl px-3.5 py-2.5 text-xs font-semibold"
              style={{
                backgroundColor: "var(--accent-brand-soft)",
                borderColor: "var(--border-accent)",
                color: "var(--text-primary)",
              }}
            >
              Use this custom score in Today&apos;s Sizing Calculator ↓
            </button>
          </div>
        </div>
      </div>

      {/* 5-Quintile Composite Regime Backtest vs Window-Matched Unconditional BTC Base Rate */}
      <div
        className="btc-inset space-y-2.5 rounded-xl p-4"
        data-testid="zone-backtest-table"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2
              className="text-sm font-semibold tracking-tight"
              style={{ color: "var(--text-primary)" }}
            >
              5-Quintile Regime Returns vs. Unconditional BTC Base Rate (
              {zoneBacktestData.baseRate.startDate.slice(0, 4)}–Present)
            </h2>
            <p className="text-xs" style={{ color: "var(--text-muted)" }}>
              Primary metric: All-Days Regime Medians with explicit Δ vs Base
              Rate over the exact right-censored domain. Secondary sub-metric:
              anchor-locked independent episode count (epN), Wilson 90% floor
              (W90), and within-episode median (epMed).
            </p>
          </div>
          <span
            className="font-mono-tabular text-[11px]"
            style={{ color: "var(--text-dim)" }}
          >
            {zoneBacktestData.baseRate.totalDays.toLocaleString("en-US")}{" "}
            eligible days
          </span>
        </div>

        <div
          className="overflow-x-auto"
          tabIndex={0}
          role="region"
          aria-label="5-Quintile Composite Zone Backtest vs Unconditional Base Rate"
        >
          <table className="font-mono-tabular w-full min-w-[540px] border-collapse text-xs">
            <thead>
              <tr
                className="border-b text-left text-[11px]"
                style={{
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-muted)",
                }}
              >
                <th scope="col" className="py-2 pr-2 font-semibold">
                  Quintile Zone
                </th>
                <th scope="col" className="px-1.5 py-2 font-semibold">
                  Share
                </th>
                <th scope="col" className="px-1.5 py-2 font-semibold">
                  1Y Med · Δ vs Base
                </th>
                <th scope="col" className="px-1.5 py-2 font-semibold">
                  2Y Med · Δ vs Base
                </th>
                <th scope="col" className="pl-1.5 py-2 font-semibold">
                  4Y Med · Δ vs Base
                </th>
              </tr>
            </thead>
            <tbody>
              <tr
                className="border-b"
                style={{
                  borderColor: "var(--border-strong)",
                  backgroundColor: "var(--bg-surface)",
                }}
                data-testid="zone-backtest-base-rate"
              >
                <th
                  scope="row"
                  className="py-2.5 pr-2 text-left font-semibold whitespace-nowrap"
                  style={{ color: "var(--text-primary)" }}
                >
                  Unconditional BTC Base Rate
                  <div
                    className="text-[10px] font-normal"
                    style={{ color: "var(--text-dim)" }}
                  >
                    Buy any day (
                    {zoneBacktestData.baseRate.startDate.slice(0, 4)}–
                    {zoneBacktestData.baseRate.endDate.slice(0, 4)})
                  </div>
                </th>
                <td
                  className="px-1.5 py-2.5 whitespace-nowrap"
                  style={{ color: "var(--text-muted)" }}
                >
                  100%
                </td>
                {zoneBacktestData.baseRate.horizons.map(
                  (h: BacktestHorizonStats) => (
                    <td
                      key={h.horizonYears}
                      className="px-1.5 py-2.5 whitespace-nowrap"
                    >
                      <div
                        className="font-bold"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {h.dayCount > 0
                          ? `${Math.round(h.medianReturnPct) > 0 ? "+" : ""}${Math.round(h.medianReturnPct).toLocaleString("en-US")}%`
                          : "—"}
                      </div>
                      <div
                        className="text-[10px]"
                        style={{ color: "var(--text-dim)" }}
                        title={`All-days win rate ${Math.round(h.winRate * 100)}% (${h.dayCount}d) · Independent episode median ${Math.round(h.independentEpisodeMedian)}%`}
                      >
                        epN={h.episodeCount} · W90{" "}
                        {Math.round(h.wilson90Lower * 100)}% · epMed{" "}
                        {Math.round(h.independentEpisodeMedian) > 0 ? "+" : ""}
                        {Math.round(h.independentEpisodeMedian)}%
                      </div>
                    </td>
                  ),
                )}
              </tr>

              {zoneBacktestData.zones.map((z) => {
                const spec = COMPOSITE_ZONES.find((c) => c.id === z.zoneId);
                const zColor = spec
                  ? getZoneColorVar(spec.tone)
                  : "var(--text-primary)";
                return (
                  <tr
                    key={z.zoneId}
                    className="border-b last:border-b-0"
                    style={{ borderColor: "var(--border-subtle)" }}
                    data-testid={`zone-backtest-row-${z.zoneId}`}
                  >
                    <th
                      scope="row"
                      className="py-2 pr-2 text-left font-semibold whitespace-nowrap"
                      style={{ color: zColor }}
                    >
                      {z.label}
                      {spec ? (
                        <span
                          className="ml-1.5 text-[10px] font-normal"
                          style={{ color: "var(--text-dim)" }}
                        >
                          ({spec.minScore}–{spec.maxScore})
                        </span>
                      ) : null}
                    </th>
                    <td
                      className="px-1.5 py-2 whitespace-nowrap"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {z.sharePct.toFixed(1)}%
                      <span
                        className="block text-[10px]"
                        style={{ color: "var(--text-dim)" }}
                      >
                        {z.daysInZone}d
                      </span>
                    </td>
                    {z.horizons.map((h) => {
                      const med = Math.round(h.medianReturnPct);
                      const delta = Math.round(h.deltaVsBaseRatePct);
                      const epMed = Math.round(h.independentEpisodeMedian);
                      return (
                        <td
                          key={h.horizonYears}
                          className="px-1.5 py-2 whitespace-nowrap"
                        >
                          <div className="flex items-baseline gap-1.5">
                            <span
                              className="font-bold"
                              style={{
                                color:
                                  h.dayCount === 0
                                    ? "var(--text-dim)"
                                    : med >= 0
                                      ? "var(--text-primary)"
                                      : "var(--tone-rose)",
                              }}
                            >
                              {h.dayCount > 0
                                ? `${med > 0 ? "+" : ""}${med.toLocaleString("en-US")}%`
                                : "—"}
                            </span>
                            {h.dayCount > 0 ? (
                              <span
                                className="text-[10px] font-semibold"
                                style={{
                                  color:
                                    delta >= 0
                                      ? "var(--tone-emerald)"
                                      : "var(--tone-rose)",
                                }}
                              >
                                ({delta > 0 ? "+" : ""}
                                {delta.toLocaleString("en-US")}pp)
                              </span>
                            ) : null}
                          </div>
                          <div
                            className="text-[10px]"
                            style={{ color: "var(--text-dim)" }}
                            title={`All-days win rate ${Math.round(h.winRate * 100)}% (${h.dayCount}d) · Independent episode median ${epMed > 0 ? "+" : ""}${epMed}% (epN=${h.episodeCount}, epWins=${h.winCount})`}
                          >
                            epN={h.episodeCount} · W90{" "}
                            {h.episodeCount > 0
                              ? `${Math.round(h.wilson90Lower * 100)}%`
                              : "—"}{" "}
                            · epMed{" "}
                            {h.episodeCount > 0
                              ? `${epMed > 0 ? "+" : ""}${epMed}%`
                              : "—"}
                            {h.lowSample && h.dayCount > 0 ? (
                              <span
                                className="ml-1 rounded px-1 py-0.25 text-[9px] font-semibold uppercase"
                                style={{
                                  backgroundColor: "var(--tone-amber-soft)",
                                  color: "var(--tone-amber)",
                                }}
                              >
                                Low Sample
                              </span>
                            ) : null}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
