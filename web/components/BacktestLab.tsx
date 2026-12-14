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
  computeCompositeZoneAndBaseRateBacktests,
  simulateDcaEquityCurve,
  type DcaSimulationResult,
} from "../../shared/backtest.ts";
import {
  CORE_SIGNAL_IDS,
  SIGNAL_LABELS,
  computeCompositeScore,
  getCompositeZone,
} from "../../shared/composite.ts";
import { clamp, parseUtcDateMs, roundTo } from "../../shared/math.ts";
import {
  COMPOSITE_ZONES,
  CORE_SIGNAL_WEIGHTS,
  type BacktestHorizonStats,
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
  | "custom";

export type BacktestChartMode = "btc" | "usd";

export interface BacktestLabProps {
  history: HistoryDocument;
  models?: ModelsDocument;
  live: LiveDocument;
  theme: ThemeMode;
  customWeights: SignalWeightsMap;
  onChangeCustomWeights: (next: SignalWeightsMap) => void;
  onResetCustomWeights: () => void;
}

const WINDOW_PRESETS: ReadonlyArray<{
  id: Exclude<BacktestWindowId, "custom">;
  label: string;
  startDate: ISODate;
}> = [
  { id: "2012", label: "2012–Present", startDate: "2012-01-01" },
  { id: "2015", label: "2015–Present", startDate: "2015-01-01" },
  { id: "2017", label: "2017–Present", startDate: "2017-01-01" },
  { id: "2018", label: "2018–Present", startDate: "2018-01-01" },
  { id: "2021", label: "2021–Present", startDate: "2021-01-01" },
];

export function computeLiveCustomComposite(
  live: LiveDocument,
  customWeights: Readonly<SignalWeightsMap>,
): { score: number; zoneLabel: string; zoneTone: ReturnType<typeof getCompositeZone>["tone"] } {
  const scores: DailySignalScores = {
    "power-law": 50,
    "onchain-mvrv": null,
    "technical-sma": null,
    "macro-liquidity": null,
    "derivatives-funding": null,
  };
  for (const s of live.signals) {
    if (s.effectiveWeight !== undefined && s.effectiveWeight <= 0) continue;
    scores[s.id] = s.score;
  }
  const result = computeCompositeScore(scores, {
    weights: customWeights,
  });
  return {
    score: roundTo(result.score, 1),
    zoneLabel: result.zone.label,
    zoneTone: result.zone.tone,
  };
}

export function buildBacktestChartOption(
  simulation: DcaSimulationResult,
  chartMode: BacktestChartMode,
  theme: ThemeMode,
): EChartsCoreOption {
  const isDark = theme === "dark";
  const textColor = isDark ? "#9fb0c7" : "#475569";
  const gridLine = isDark ? "rgba(255,255,255,0.08)" : "rgba(15,23,42,0.08)";
  const tooltipBg = isDark ? "rgba(15, 19, 27, 0.96)" : "rgba(255, 255, 255, 0.97)";
  const tooltipBorder = isDark ? "rgba(255,255,255,0.16)" : "rgba(15,23,42,0.16)";
  const tooltipText = isDark ? "#f3f6fb" : "#0f172a";

  const dynamicSeriesData: Array<[number, number]> = [];
  const steadySeriesData: Array<[number, number]> = [];
  const investedSeriesData: Array<[number, number]> = [];

  for (const pt of simulation.points) {
    const ts = parseUtcDateMs(pt.date);
    if (chartMode === "btc") {
      dynamicSeriesData.push([ts, roundTo(pt.dynamicEffectiveBtc, 6)]);
      steadySeriesData.push([ts, roundTo(pt.steadyBtc, 6)]);
    } else {
      dynamicSeriesData.push([ts, roundTo(pt.dynamicValueUsd, 2)]);
      steadySeriesData.push([ts, roundTo(pt.steadyValueUsd, 2)]);
      investedSeriesData.push([ts, roundTo(pt.totalInvestedUsd, 2)]);
    }
  }

  const series: Array<Record<string, unknown>> = [
    {
      id: "bt-dynamic",
      name:
        chartMode === "btc"
          ? "Dynamic DCA (Effective BTC)"
          : "Dynamic DCA Value (USD)",
      type: "line",
      showSymbol: false,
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
        chartMode === "btc"
          ? "Steady Weekly DCA (BTC)"
          : "Steady Weekly DCA Value (USD)",
      type: "line",
      showSymbol: false,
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
      name: "Cumulative Cash Invested",
      type: "line",
      showSymbol: false,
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

  return {
    animation: false,
    backgroundColor: "transparent",
    legend: {
      top: 0,
      left: 8,
      textStyle: {
        color: textColor,
        fontSize: 11,
        fontFamily: "Geist Mono, monospace",
      },
    },
    grid: {
      left: chartMode === "btc" ? 64 : 74,
      right: 20,
      top: 34,
      bottom: 32,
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
      valueFormatter: (v: unknown) => {
        if (typeof v !== "number") return "—";
        if (chartMode === "btc") {
          return `${v >= 10 ? v.toFixed(2) : v.toFixed(4)} BTC`;
        }
        return formatUsd(v);
      },
    },
    xAxis: {
      type: "time",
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
      axisLabel: {
        color: textColor,
        fontSize: 11,
        fontFamily: "Geist Mono, monospace",
        formatter: (val: number) =>
          chartMode === "btc"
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

function formatBtcAmount(btc: number): string {
  if (!Number.isFinite(btc)) return "—";
  if (btc >= 100) return `${btc.toFixed(2)} BTC`;
  if (btc >= 10) return `${btc.toFixed(3)} BTC`;
  return `${btc.toFixed(4)} BTC`;
}

export function BacktestLab({
  history,
  models,
  live,
  theme,
  customWeights,
  onChangeCustomWeights,
  onResetCustomWeights,
}: BacktestLabProps) {
  const chartContainerRef = useRef<HTMLDivElement | null>(null);
  const chartInstanceRef = useRef<echarts.ECharts | null>(null);
  const rememberedWeightsRef = useRef<Partial<Record<SignalId, number>>>({});

  const prevHistoryEndRef = useRef<ISODate>(history.endDate);

  const [windowId, setWindowId] = useState<BacktestWindowId>("2018");
  const [customStart, setCustomStart] = useState<ISODate>("2018-01-01");
  const [customEnd, setCustomEnd] = useState<ISODate>(history.endDate);
  const [weeklyUsd, setWeeklyUsd] = useState<number>(100);
  const [weeklyUsdDraft, setWeeklyUsdDraft] = useState<string>("100");
  const [chartMode, setChartMode] = useState<BacktestChartMode>("btc");

  useEffect(() => {
    if (prevHistoryEndRef.current !== history.endDate) {
      const prevEnd = prevHistoryEndRef.current;
      prevHistoryEndRef.current = history.endDate;
      setCustomEnd((cur) => (cur === prevEnd ? history.endDate : cur));
    }
  }, [history.endDate]);

  const zoneBacktestData = useMemo(() => {
    if (models?.backtest?.baseRate && models.backtest.zones.length === 5) {
      return {
        baseRate: models.backtest.baseRate,
        zones: models.backtest.zones,
      };
    }
    return computeCompositeZoneAndBaseRateBacktests(history.rows);
  }, [history.rows, models]);

  const activeStartDate: ISODate = useMemo(() => {
    if (windowId === "custom") return customStart;
    return (
      WINDOW_PRESETS.find((w) => w.id === windowId)?.startDate ?? "2018-01-01"
    );
  }, [windowId, customStart]);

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

  const { simulation, computeMs } = useMemo(() => {
    const t0 = typeof performance !== "undefined" ? performance.now() : 0;
    const sim = simulateDcaEquityCurve(history.rows, {
      startDate: activeStartDate,
      endDate: activeEndDate,
      weeklyUsd,
      weights: customWeights,
    });
    const t1 = typeof performance !== "undefined" ? performance.now() : 0;
    return {
      simulation: sim,
      computeMs: roundTo(Math.max(0.1, t1 - t0), 1),
    };
  }, [
    history.rows,
    activeStartDate,
    activeEndDate,
    weeklyUsd,
    customWeights,
  ]);

  const liveCustomComposite = useMemo(
    () => computeLiveCustomComposite(live, customWeights),
    [live, customWeights],
  );

  const chartOption = useMemo(
    () => buildBacktestChartOption(simulation, chartMode, theme),
    [simulation, chartMode, theme],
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
    const found = WINDOW_PRESETS.find((w) => w.id === id);
    setWindowId(id);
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
  const costReductionPct =
    summary.steadyAvgCostUsd > 0
      ? ((summary.dynamicAvgCostUsd / summary.steadyAvgCostUsd) - 1) * 100
      : 0;

  return (
    <section
      id="backtest-lab"
      aria-label="Client-Side Backtest and What-If Simulator"
      className="btc-card space-y-6 rounded-2xl p-4 sm:p-6"
      data-testid="backtest-lab"
    >
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p
            className="font-mono-tabular text-[11px] font-semibold uppercase tracking-widest"
            style={{ color: "var(--accent-brand)" }}
          >
            100% Client-Side Simulator
          </p>
          <h2
            className="mt-0.5 text-xl font-bold tracking-tight sm:text-2xl"
            style={{ color: "var(--text-primary)" }}
          >
            &ldquo;What-If&rdquo; Dynamic DCA &amp; Signal Weight Backtest Lab
          </h2>
          <p
            className="mt-1 max-w-3xl text-sm"
            style={{ color: "var(--text-muted)" }}
          >
            Runs the exact shared quantitative engine (
            <code className="font-mono-tabular text-xs">
              shared/composite.ts
            </code>{" "}
            +{" "}
            <code className="font-mono-tabular text-xs">
              shared/backtest.ts
            </code>
            ) directly in your browser with zero look-ahead bias, equal total
            capital, and zero API requests.
          </p>
        </div>

        <span
          className="font-mono-tabular inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-semibold"
          style={{
            backgroundColor: "var(--tone-emerald-soft)",
            borderColor: "var(--tone-emerald)",
            color: "var(--tone-emerald)",
          }}
          data-testid="backtest-compute-badge"
        >
          Zero API · {computeMs.toFixed(1)}ms client-side
        </span>
      </div>

      {/* Window & Weekly Budget Controls */}
      <div className="btc-inset flex flex-wrap items-center justify-between gap-3 rounded-xl p-3.5">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Historical backtest windows">
          {WINDOW_PRESETS.map((w) => (
            <button
              key={w.id}
              type="button"
              aria-pressed={windowId === w.id}
              onClick={() => handleSelectWindow(w.id)}
              data-testid={`bt-window-${w.id}`}
              className="btc-btn rounded-lg px-2.5 py-1.5 text-xs font-medium"
            >
              {w.label}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={windowId === "custom"}
            onClick={() => setWindowId("custom")}
            data-testid="bt-window-custom"
            className="btc-btn rounded-lg px-2.5 py-1.5 text-xs font-medium"
          >
            Custom
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {windowId === "custom" ? (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <label
                htmlFor="bt-start-date"
                className="font-mono-tabular"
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
                className="font-mono-tabular rounded-lg border px-2 py-1 text-xs"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              />
              <label
                htmlFor="bt-end-date"
                className="font-mono-tabular"
                style={{ color: "var(--text-muted)" }}
              >
                To
              </label>
              <input
                id="bt-end-date"
                data-testid="bt-end-date"
                type="date"
                min={customStart >= history.startDate ? customStart : history.startDate}
                max={history.endDate}
                value={customEnd}
                onChange={(e) => {
                  if (e.target.value) setCustomEnd(e.target.value);
                }}
                className="font-mono-tabular rounded-lg border px-2 py-1 text-xs"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              />
            </div>
          ) : null}

          <div className="flex items-center gap-2">
            <label
              htmlFor="bt-weekly-usd"
              className="font-mono-tabular text-xs"
              style={{ color: "var(--text-muted)" }}
            >
              Weekly DCA
            </label>
            <input
              id="bt-weekly-usd"
              data-testid="bt-weekly-usd"
              type="number"
              min={1}
              max={100000}
              step={25}
              value={weeklyUsdDraft}
              onChange={(e) => {
                const raw = e.target.value;
                setWeeklyUsdDraft(raw);
                if (raw.trim() === "") return;
                const v = Number(raw);
                if (Number.isFinite(v) && v >= 1) {
                  setWeeklyUsd(clamp(Math.round(v), 1, 100_000));
                }
              }}
              onBlur={() => {
                const v = Number(weeklyUsdDraft);
                const resolved =
                  weeklyUsdDraft.trim() !== "" && Number.isFinite(v) && v >= 1
                    ? clamp(Math.round(v), 1, 100_000)
                    : weeklyUsd;
                setWeeklyUsd(resolved);
                setWeeklyUsdDraft(String(resolved));
              }}
              className="font-mono-tabular w-24 rounded-lg border px-2.5 py-1 text-xs font-semibold"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            />
          </div>
        </div>
      </div>

      {/* Main Split: Output KPIs & Chart (Left 8 cols) + Custom Signal Weights (Right 4 cols) */}
      <div className="grid gap-5 lg:grid-cols-12">
        {/* Left: KPIs + Equity Curve */}
        <div className="min-w-0 space-y-4 lg:col-span-8">
          {/* KPI Grid */}
          <div
            className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
            data-testid="backtest-kpis"
          >
            {/* 1. BTC Alpha */}
            <div className="btc-inset rounded-xl p-3.5">
              <div
                className="font-mono-tabular text-[10px] font-semibold uppercase tracking-wider"
                style={{ color: "var(--text-muted)" }}
              >
                BTC Alpha vs Steady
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
                  ? `${summary.weeks} wks · ${formatUsd(summary.totalInvestedUsd, { compact: true })} equal capital`
                  : "Select From ≤ To date range"}
              </p>
            </div>

            {/* 2. Total BTC Accumulated */}
            <div className="btc-inset rounded-xl p-3.5">
              <div
                className="font-mono-tabular text-[10px] font-semibold uppercase tracking-wider"
                style={{ color: "var(--text-muted)" }}
              >
                BTC Accumulated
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
                  ? formatBtcAmount(summary.dynamicDcaBtc)
                  : "—"}
              </div>
              <p
                className="font-mono-tabular mt-1 text-[10px]"
                style={{ color: "var(--text-dim)" }}
                data-testid="bt-kpi-steady-btc"
              >
                Steady:{" "}
                {hasSimulationData
                  ? formatBtcAmount(summary.steadyDcaBtc)
                  : "—"}
              </p>
            </div>

            {/* 3. Average Cost Basis */}
            <div className="btc-inset rounded-xl p-3.5">
              <div
                className="font-mono-tabular text-[10px] font-semibold uppercase tracking-wider"
                style={{ color: "var(--text-muted)" }}
              >
                Avg Cost Basis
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
                {hasSimulationData ? formatUsd(summary.dynamicAvgCostUsd) : "—"}
              </div>
              <p
                className="font-mono-tabular mt-1 text-[10px]"
                style={{ color: "var(--text-dim)" }}
              >
                {hasSimulationData
                  ? `Steady: ${formatUsd(summary.steadyAvgCostUsd)} (${formatSignedPct(costReductionPct, 1)})`
                  : "Steady: —"}
              </p>
            </div>

            {/* 4. Max Portfolio Drawdown */}
            <div className="btc-inset rounded-xl p-3.5">
              <div
                className="font-mono-tabular text-[10px] font-semibold uppercase tracking-wider"
                style={{ color: "var(--text-muted)" }}
              >
                Max Drawdown
              </div>
              <div
                className="font-mono-tabular mt-1 text-lg font-bold tracking-tight"
                style={{
                  color: hasSimulationData
                    ? "var(--tone-rose)"
                    : "var(--text-dim)",
                }}
                data-testid="bt-kpi-max-dd"
              >
                {hasSimulationData
                  ? formatSignedPct(simulation.dynamicMaxDrawdownPct, 1)
                  : "—"}
              </div>
              <p
                className="font-mono-tabular mt-1 text-[10px]"
                style={{ color: "var(--text-dim)" }}
              >
                Steady:{" "}
                {hasSimulationData
                  ? formatSignedPct(simulation.steadyMaxDrawdownPct, 1)
                  : "—"}
              </p>
            </div>
          </div>

          {/* Chart Header & Mode Switch */}
          <div className="btc-inset space-y-2 rounded-xl p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-mono-tabular text-xs" style={{ color: "var(--text-secondary)" }}>
                {hasSimulationData ? (
                  <>
                    Window: <strong>{summary.startDate}</strong> →{" "}
                    <strong>{summary.endDate}</strong> · Final Value:{" "}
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
                className="inline-flex rounded-lg border p-0.5"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)",
                }}
                role="group"
                aria-label="Backtest chart display mode"
              >
                <button
                  type="button"
                  aria-pressed={chartMode === "btc"}
                  onClick={() => setChartMode("btc")}
                  data-testid="bt-chart-mode-btc"
                  className="btc-btn rounded-md border-0 px-2.5 py-1 text-[11px] font-medium"
                >
                  BTC Accumulated
                </button>
                <button
                  type="button"
                  aria-pressed={chartMode === "usd"}
                  onClick={() => setChartMode("usd")}
                  data-testid="bt-chart-mode-usd"
                  className="btc-btn rounded-md border-0 px-2.5 py-1 text-[11px] font-medium"
                >
                  Portfolio USD
                </button>
              </div>
            </div>

            <div className="relative">
              <div
                ref={chartContainerRef}
                className="h-[300px] w-full sm:h-[340px]"
                data-testid="backtest-chart"
                role="img"
                aria-label={`Backtest comparison chart showing Dynamic DCA vs Steady Weekly DCA in ${chartMode === "btc" ? "BTC accumulated" : "USD portfolio value"}`}
              />
              {simulation.points.length === 0 ? (
                <div
                  className="font-mono-tabular absolute inset-0 flex items-center justify-center rounded-lg text-xs"
                  style={{
                    backgroundColor: "var(--bg-inset)",
                    color: "var(--text-dim)",
                  }}
                >
                  No eligible weekly bars in selected date range. Adjust From / To
                  dates.
                </div>
              ) : null}
            </div>

            {/* Dynamic DCA Multipliers Legend */}
            <div
              className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t pt-2 text-[10px]"
              style={{
                borderColor: "var(--border-subtle)",
                color: "var(--text-dim)",
              }}
            >
              <span className="font-mono-tabular font-semibold uppercase">
                Causal Multipliers:
              </span>
              {COMPOSITE_ZONES.map((z) => (
                <span key={z.id} className="font-mono-tabular">
                  <span style={{ color: getZoneColorVar(z.tone) }}>●</span>{" "}
                  {z.label.split(" / ")[0]}{" "}
                  <strong>{DYNAMIC_DCA_MULTIPLIERS[z.id].toFixed(1)}×</strong>
                </span>
              ))}
            </div>
          </div>
        </div>

        {/* Right: Custom Signal Weighting Sliders & Toggles */}
        <div
          className="btc-inset flex min-w-0 flex-col justify-between gap-4 rounded-xl p-4 lg:col-span-4"
          data-testid="custom-weights-panel"
        >
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3
                  className="text-sm font-semibold tracking-tight"
                  style={{ color: "var(--text-primary)" }}
                >
                  Custom Signal Weights
                </h3>
                <p
                  className="mt-0.5 text-[11px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  Auto-normalized to 100% and saved in{" "}
                  <code className="font-mono-tabular">localStorage</code>.
                </p>
              </div>

              <button
                type="button"
                onClick={onResetCustomWeights}
                disabled={!weightsCustomized}
                data-testid="reset-weights-btn"
                className="btc-btn rounded-lg px-2.5 py-1 text-[11px] font-semibold disabled:cursor-not-allowed disabled:opacity-45"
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
                All signals disabled — composite falls back to Neutral (50.0).
                Enable at least one core signal.
              </div>
            ) : null}

            <div className="space-y-3">
              {CORE_SIGNAL_IDS.map((id) => {
                const rawWeight = customWeights[id];
                const enabled = rawWeight > 0;
                const sliderPct = Math.round(rawWeight * 100);
                const normPct =
                  weightSum > 0 ? roundTo((rawWeight / weightSum) * 100, 1) : 0;
                const defaultPct = Math.round(CORE_SIGNAL_WEIGHTS[id] * 100);

                return (
                  <div
                    key={id}
                    className="space-y-1.5 rounded-lg border p-2.5"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: enabled
                        ? "var(--border-subtle)"
                        : "var(--border-subtle)",
                      opacity: enabled ? 1 : 0.65,
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor={`weight-toggle-${id}`}
                        className="flex cursor-pointer items-center gap-2 text-xs font-medium"
                        style={{ color: "var(--text-primary)" }}
                      >
                        <input
                          id={`weight-toggle-${id}`}
                          data-testid={`weight-toggle-${id}`}
                          type="checkbox"
                          checked={enabled}
                          onChange={() => handleToggleSignal(id)}
                          className="h-3.5 w-3.5 accent-amber-500"
                        />
                        <span>{SIGNAL_LABELS[id]}</span>
                      </label>
                      <span
                        className="font-mono-tabular text-[11px] font-bold"
                        style={{
                          color: enabled
                            ? "var(--accent-brand)"
                            : "var(--text-dim)",
                        }}
                        data-testid={`weight-norm-${id}`}
                      >
                        {normPct.toFixed(1)}%
                      </span>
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
                        className="h-1.5 min-w-0 flex-1 cursor-pointer accent-amber-500"
                      />
                      <span
                        className="font-mono-tabular shrink-0 whitespace-nowrap text-right text-[10px]"
                        style={{ color: "var(--text-dim)" }}
                      >
                        raw {sliderPct}% (def {defaultPct}%)
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Live Re-Weighted Composite Preview */}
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
                style={{ color: getZoneColorVar(liveCustomComposite.zoneTone) }}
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
        </div>
      </div>

      {/* 5-Quintile Composite Regime Backtest vs Window-Matched Unconditional BTC Base Rate */}
      <div
        className="btc-inset space-y-2.5 rounded-xl p-4"
        data-testid="zone-backtest-table"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h3
              className="text-sm font-semibold tracking-tight"
              style={{ color: "var(--text-primary)" }}
            >
              5-Quintile Regime Returns vs. Unconditional BTC Base Rate (
              {zoneBacktestData.baseRate.startDate.slice(0, 4)}–Present)
            </h3>
            <p
              className="text-xs"
              style={{ color: "var(--text-muted)" }}
            >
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
          <table className="font-mono-tabular w-full min-w-[680px] border-collapse text-xs">
            <thead>
              <tr
                className="border-b text-left text-[11px]"
                style={{
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-muted)",
                }}
              >
                <th scope="col" className="py-2 pr-3 font-semibold">
                  Quintile Zone
                </th>
                <th scope="col" className="px-2 py-2 font-semibold">
                  Share
                </th>
                <th scope="col" className="px-2 py-2 font-semibold">
                  1Y Med · Δ vs Base
                </th>
                <th scope="col" className="px-2 py-2 font-semibold">
                  2Y Med · Δ vs Base
                </th>
                <th scope="col" className="pl-2 py-2 font-semibold">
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
                  className="py-2.5 pr-3 text-left font-semibold whitespace-nowrap"
                  style={{ color: "var(--text-primary)" }}
                >
                  Unconditional BTC Base Rate
                  <div
                    className="text-[10px] font-normal"
                    style={{ color: "var(--text-dim)" }}
                  >
                    Buy any day ({zoneBacktestData.baseRate.startDate.slice(0, 4)}
                    –{zoneBacktestData.baseRate.endDate.slice(0, 4)})
                  </div>
                </th>
                <td className="px-2 py-2.5 whitespace-nowrap" style={{ color: "var(--text-muted)" }}>
                  100%
                </td>
                {zoneBacktestData.baseRate.horizons.map((h: BacktestHorizonStats) => (
                  <td key={h.horizonYears} className="px-2 py-2.5 whitespace-nowrap">
                    <div className="font-bold" style={{ color: "var(--text-primary)" }}>
                      {h.dayCount > 0
                        ? `${Math.round(h.medianReturnPct) > 0 ? "+" : ""}${Math.round(h.medianReturnPct).toLocaleString("en-US")}%`
                        : "—"}
                    </div>
                    <div
                      className="text-[10px]"
                      style={{ color: "var(--text-dim)" }}
                      title={`All-days win rate ${Math.round(h.winRate * 100)}% (${h.dayCount}d) · Independent episode median ${Math.round(h.independentEpisodeMedian)}%`}
                    >
                      epN={h.episodeCount} · W90 {Math.round(h.wilson90Lower * 100)}% · epMed{" "}
                      {Math.round(h.independentEpisodeMedian) > 0 ? "+" : ""}
                      {Math.round(h.independentEpisodeMedian)}%
                    </div>
                  </td>
                ))}
              </tr>

              {zoneBacktestData.zones.map((z) => {
                const spec = COMPOSITE_ZONES.find((c) => c.id === z.zoneId);
                const zColor = spec ? getZoneColorVar(spec.tone) : "var(--text-primary)";
                return (
                  <tr
                    key={z.zoneId}
                    className="border-b last:border-b-0"
                    style={{ borderColor: "var(--border-subtle)" }}
                    data-testid={`zone-backtest-row-${z.zoneId}`}
                  >
                    <th
                      scope="row"
                      className="py-2 pr-3 text-left font-semibold whitespace-nowrap"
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
                      className="px-2 py-2 whitespace-nowrap"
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
                          className="px-2 py-2 whitespace-nowrap"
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
