import { BarChart, LineChart } from "echarts/charts";
import { GridComponent, TooltipComponent } from "echarts/components";
import * as echarts from "echarts/core";
import type { EChartsCoreOption } from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  TrafficBucket,
  TrafficDocument,
  TrafficRankedItem,
  TrafficStatusCounts,
} from "../../shared/types.ts";
import {
  formatRelativeAge,
  formatShortDate,
  formatUtcTime,
} from "../lib/format.ts";
import type { ThemeMode } from "../lib/prefs.ts";
import { type TrafficDataState, useTrafficData } from "../lib/useTrafficData.ts";

echarts.use([
  BarChart,
  LineChart,
  GridComponent,
  TooltipComponent,
  CanvasRenderer,
]);

export type TrafficTimeframe = "24h" | "30d" | "90d" | "all";
export type TrafficChartMode = "bar" | "area";

export interface TrafficSeriesVisibility {
  humans: boolean;
  feedHits: boolean;
  aiAgents: boolean;
  searchBots: boolean;
  blockedScanners: boolean;
  uniqueVisitors: boolean;
}

export const DEFAULT_SERIES_VISIBILITY: Readonly<TrafficSeriesVisibility> = {
  humans: true,
  feedHits: true,
  aiAgents: true,
  searchBots: true,
  blockedScanners: true,
  uniqueVisitors: true,
};

export interface TrafficKpiSummary {
  todayHumans: number;
  humans24h: number;
  uniqueVisitors24h: number;
  uniqueVisitors30d: number;
  total30dRequests: number;
  humans30d: number;
  aiAgents24h: number;
  searchBots24h: number;
  botsTotal24h: number;
  blockedScanners24h: number;
  blockedScanners30d: number;
  feedHits24h: number;
  feedHits30d: number;
}

export interface StatusHealthSummary {
  total: number;
  validTotal: number;
  s2xx: number;
  s3xx: number;
  s4xx: number;
  s5xx: number;
  p2xx: number;
  p3xx: number;
  p4xx: number;
  p5xx: number;
  healthyPct: number;
  originHealthPct: number | null;
}

export interface InsightsPageProps {
  theme: ThemeMode;
  initialData?: TrafficDocument | null;
  trafficState?: TrafficDataState;
  nowMs?: number;
}

const MONTH_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function formatCount(value: number): string {
  if (!Number.isFinite(value)) return "0";
  return Math.round(value).toLocaleString("en-US");
}

function formatSharePct(part: number, total: number): string {
  if (total <= 0 || !Number.isFinite(part)) return "0.0%";
  return `${((part / total) * 100).toFixed(1)}%`;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function formatBucketLabel(
  bucket: string,
  timeframe: TrafficTimeframe,
): string {
  if (timeframe === "24h") {
    // YYYY-MM-DDTHH:00Z -> HH:00
    const timeIdx = bucket.indexOf("T");
    if (timeIdx !== -1 && bucket.length >= timeIdx + 6) {
      return bucket.slice(timeIdx + 1, timeIdx + 6);
    }
    return bucket;
  }
  // YYYY-MM-DD -> Mon D
  const parts = bucket.split("-");
  if (parts.length === 3) {
    const month = MONTH_SHORT[Number(parts[1]) - 1];
    const day = Number(parts[2]);
    if (month && Number.isFinite(day)) {
      return `${month} ${day}`;
    }
  }
  return bucket;
}

export function formatBucketTooltipTitle(
  bucket: string,
  timeframe: TrafficTimeframe,
): string {
  if (timeframe === "24h") {
    const [datePart, timePart] = bucket.split("T");
    if (datePart && timePart) {
      return `${formatShortDate(datePart)} · ${timePart.replace("Z", " UTC")}`;
    }
    return bucket;
  }
  return `${formatShortDate(bucket)} (UTC)`;
}

export function sliceTrafficBuckets(
  doc: TrafficDocument,
  timeframe: TrafficTimeframe,
): TrafficBucket[] {
  if (timeframe === "24h") {
    return doc.windowHours24;
  }
  if (timeframe === "30d") {
    return doc.daily.slice(-30);
  }
  if (timeframe === "90d") {
    return doc.daily.slice(-90);
  }
  return doc.daily;
}

export function computeTrafficKpis(doc: TrafficDocument): TrafficKpiSummary {
  const todayUtc = doc.generatedAt.slice(0, 10);
  const todayBucket = doc.daily.find((row) => row.bucket === todayUtc);
  const total30dRequests =
    doc.totals30d.humans +
    doc.totals30d.aiAgents +
    doc.totals30d.searchBots +
    doc.totals30d.blockedScanners +
    doc.totals30d.feedHits;

  return {
    todayHumans: todayBucket ? todayBucket.humans : 0,
    humans24h: doc.totals24h.humans,
    uniqueVisitors24h: doc.totals24h.uniqueVisitors,
    uniqueVisitors30d: doc.totals30d.uniqueVisitors,
    total30dRequests,
    humans30d: doc.totals30d.humans,
    aiAgents24h: doc.totals24h.aiAgents,
    searchBots24h: doc.totals24h.searchBots,
    botsTotal24h: doc.totals24h.aiAgents + doc.totals24h.searchBots,
    blockedScanners24h: doc.totals24h.blockedScanners,
    blockedScanners30d: doc.totals30d.blockedScanners,
    feedHits24h: doc.totals24h.feedHits,
    feedHits30d: doc.totals30d.feedHits,
  };
}

export function summarizeStatusHealth(
  counts: TrafficStatusCounts,
): StatusHealthSummary {
  const s2xx = Math.max(0, counts.s2xx);
  const s3xx = Math.max(0, counts.s3xx);
  const s4xx = Math.max(0, counts.s4xx);
  const s5xx = Math.max(0, counts.s5xx);
  const total = s2xx + s3xx + s4xx + s5xx;
  const validTotal = s2xx + s3xx + s5xx;

  if (total === 0) {
    return {
      total: 0,
      validTotal: 0,
      s2xx: 0,
      s3xx: 0,
      s4xx: 0,
      s5xx: 0,
      p2xx: 0,
      p3xx: 0,
      p4xx: 0,
      p5xx: 0,
      healthyPct: 100,
      originHealthPct: 100,
    };
  }

  return {
    total,
    validTotal,
    s2xx,
    s3xx,
    s4xx,
    s5xx,
    p2xx: (s2xx / total) * 100,
    p3xx: (s3xx / total) * 100,
    p4xx: (s4xx / total) * 100,
    p5xx: (s5xx / total) * 100,
    healthyPct: ((s2xx + s3xx) / total) * 100,
    originHealthPct:
      validTotal > 0 ? ((s2xx + s3xx) / validTotal) * 100 : null,
  };
}

interface SeriesSpec {
  key: keyof TrafficSeriesVisibility;
  label: string;
  colorDark: string;
  colorLight: string;
  isOverlayLine?: boolean;
}

const SERIES_SPECS: readonly SeriesSpec[] = [
  {
    key: "humans",
    label: "Human Visits",
    colorDark: "#34d399",
    colorLight: "#059669",
  },
  {
    key: "feedHits",
    label: "JSON Feeds",
    colorDark: "#22d3ee",
    colorLight: "#0284c7",
  },
  {
    key: "aiAgents",
    label: "AI Agents",
    colorDark: "#fbbf24",
    colorLight: "#d97706",
  },
  {
    key: "searchBots",
    label: "Search Bots",
    colorDark: "#a78bfa",
    colorLight: "#7c3aed",
  },
  {
    key: "blockedScanners",
    label: "Blocked Scanners",
    colorDark: "#fb7185",
    colorLight: "#e11d48",
  },
  {
    key: "uniqueVisitors",
    label: "Unique Visitors",
    colorDark: "#f8fafc",
    colorLight: "#0f172a",
    isOverlayLine: true,
  },
];

export function buildTrafficChartOption(params: {
  buckets: TrafficBucket[];
  timeframe: TrafficTimeframe;
  chartMode: TrafficChartMode;
  theme: ThemeMode;
  visibleSeries: TrafficSeriesVisibility;
}): EChartsCoreOption {
  const { buckets, timeframe, chartMode, theme, visibleSeries } = params;
  const isDark = theme === "dark";

  const axisColor = isDark ? "#94a3b8" : "#475569";
  const gridLineColor = isDark
    ? "rgba(255, 255, 255, 0.07)"
    : "rgba(15, 23, 42, 0.08)";
  const tooltipBg = isDark ? "#0f131b" : "#ffffff";
  const tooltipBorder = isDark
    ? "rgba(255, 255, 255, 0.14)"
    : "rgba(15, 23, 42, 0.14)";
  const tooltipText = isDark ? "#f3f6fb" : "#0f172a";

  const xLabels = buckets.map((b) => formatBucketLabel(b.bucket, timeframe));

  const series: Record<string, unknown>[] = [];
  for (const spec of SERIES_SPECS) {
    if (!visibleSeries[spec.key]) continue;
    const color = isDark ? spec.colorDark : spec.colorLight;
    const data = buckets.map((b) => b[spec.key]);

    if (spec.isOverlayLine) {
      series.push({
        name: spec.label,
        type: "line",
        data,
        smooth: 0.25,
        showSymbol: buckets.length <= 31,
        symbolSize: 5,
        z: 10,
        lineStyle: {
          color,
          width: 2,
          type: "dashed",
        },
        itemStyle: { color },
      });
    } else if (chartMode === "bar") {
      series.push({
        name: spec.label,
        type: "bar",
        stack: "traffic",
        barMaxWidth: timeframe === "24h" ? 24 : 20,
        data,
        itemStyle: {
          color,
          borderRadius: [1, 1, 0, 0],
        },
        emphasis: { focus: "series" },
      });
    } else {
      series.push({
        name: spec.label,
        type: "line",
        stack: "traffic",
        smooth: 0.2,
        showSymbol: buckets.length <= 1,
        symbolSize: 6,
        data,
        lineStyle: { width: 1.75, color },
        itemStyle: { color },
        areaStyle: {
          color,
          opacity: isDark ? 0.34 : 0.28,
        },
        emphasis: { focus: "series" },
      });
    }
  }

  return {
    animationDuration: 260,
    grid: {
      top: 18,
      right: 16,
      bottom: 20,
      left: 12,
      containLabel: true,
    },
    tooltip: {
      trigger: "axis",
      axisPointer: {
        type: chartMode === "bar" ? "shadow" : "line",
      },
      backgroundColor: tooltipBg,
      borderColor: tooltipBorder,
      borderWidth: 1,
      textStyle: {
        color: tooltipText,
        fontFamily: "Geist Mono, ui-monospace, monospace",
        fontSize: 12,
      },
      formatter(rawParams: unknown) {
        const list = Array.isArray(rawParams) ? rawParams : [];
        if (list.length === 0) return "";
        const first = list[0] as { dataIndex?: number };
        const idx = typeof first.dataIndex === "number" ? first.dataIndex : -1;
        const bucket = buckets[idx];
        const title = bucket
          ? formatBucketTooltipTitle(bucket.bucket, timeframe)
          : "";
        const rows = list
          .map((item) => {
            const p = item as {
              marker?: string;
              seriesName?: string;
              value?: number;
            };
            const name = escapeHtml(String(p.seriesName ?? ""));
            const val = formatCount(Number(p.value ?? 0));
            return `<div style="display:flex;justify-content:space-between;gap:16px;margin-top:3px;"><span>${p.marker ?? ""}${name}</span><strong>${val}</strong></div>`;
          })
          .join("");
        return `<div style="min-width:170px;"><div style="font-weight:600;margin-bottom:4px;">${escapeHtml(title)}</div>${rows}</div>`;
      },
    },
    xAxis: {
      type: "category",
      data: xLabels,
      boundaryGap: chartMode === "bar" || buckets.length <= 1,
      axisLine: { lineStyle: { color: gridLineColor } },
      axisTick: { show: false },
      axisLabel: {
        color: axisColor,
        fontFamily: "Geist Mono, ui-monospace, monospace",
        fontSize: 11,
        hideOverlap: true,
      },
    },
    yAxis: {
      type: "value",
      minInterval: 1,
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { lineStyle: { color: gridLineColor } },
      axisLabel: {
        color: axisColor,
        fontFamily: "Geist Mono, ui-monospace, monospace",
        fontSize: 11,
      },
    },
    series,
  };
}

function InsightsSkeleton() {
  return (
    <div
      className="space-y-6"
      role="status"
      aria-busy="true"
      aria-label="Loading traffic insights"
    >
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div
            key={i}
            className="btc-card h-24 animate-pulse rounded-xl p-4"
          />
        ))}
      </div>
      <div className="btc-card h-[380px] animate-pulse rounded-2xl p-6" />
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="btc-card h-64 animate-pulse rounded-2xl p-6" />
        <div className="btc-card h-64 animate-pulse rounded-2xl p-6" />
      </div>
    </div>
  );
}

interface RankedTableCardProps {
  title: string;
  subtitle: string;
  keyHeader: string;
  countHeader: string;
  items: TrafficRankedItem[];
  emptyText: string;
  barColorVar: string;
  testId: string;
  linkItems?: boolean;
}

function RankedTableCard({
  title,
  subtitle,
  keyHeader,
  countHeader,
  items,
  emptyText,
  barColorVar,
  testId,
  linkItems = false,
}: RankedTableCardProps) {
  const total = items.reduce((acc, item) => acc + item.count, 0);
  const maxCount = items.reduce((acc, item) => Math.max(acc, item.count), 0);

  return (
    <section
      className="btc-card min-w-0 rounded-2xl p-5"
      data-testid={testId}
      aria-label={title}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold tracking-tight">{title}</h2>
        <span
          className="font-mono-tabular text-xs"
          style={{ color: "var(--text-muted)" }}
        >
          {subtitle}
        </span>
      </div>

      {items.length === 0 ? (
        <p
          className="mt-4 rounded-xl border border-dashed px-4 py-6 text-center text-xs"
          style={{
            borderColor: "var(--border-subtle)",
            color: "var(--text-muted)",
          }}
        >
          {emptyText}
        </p>
      ) : (
        <div
          className="mt-4 overflow-x-auto"
          tabIndex={0}
          role="group"
          aria-label={`${title} table`}
        >
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr
                className="border-b"
                style={{
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-muted)",
                }}
              >
                <th scope="col" className="pb-2 pr-3 font-medium">
                  {keyHeader}
                </th>
                <th scope="col" className="pb-2 px-3 text-right font-medium">
                  {countHeader}
                </th>
                <th scope="col" className="pb-2 pl-3 text-right font-medium">
                  Share
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const barWidthPct =
                  maxCount > 0 ? Math.max(4, (item.count / maxCount) * 100) : 0;
                return (
                  <tr
                    key={item.key}
                    className="border-b last:border-b-0"
                    style={{ borderColor: "var(--border-subtle)" }}
                  >
                    <td className="min-w-0 py-1.5 pr-3">
                      <div className="flex min-w-0 flex-col gap-1">
                        {linkItems && item.key.startsWith("/") ? (
                          <a
                            href={item.key}
                            className="font-mono-tabular inline-flex min-h-[28px] items-center break-words py-1 font-medium no-underline [overflow-wrap:anywhere] hover:underline"
                            style={{ color: "var(--text-primary)" }}
                          >
                            {item.key}
                          </a>
                        ) : (
                          <span
                            className="font-mono-tabular inline-flex min-h-[28px] items-center break-words py-1 font-medium [overflow-wrap:anywhere]"
                            style={{ color: "var(--text-primary)" }}
                          >
                            {item.key}
                          </span>
                        )}
                        <div
                          className="h-1 w-full overflow-hidden rounded-full"
                          style={{ backgroundColor: "var(--bg-elevated)" }}
                          aria-hidden="true"
                        >
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${barWidthPct.toFixed(1)}%`,
                              backgroundColor: barColorVar,
                            }}
                          />
                        </div>
                      </div>
                    </td>
                    <td
                      className="font-mono-tabular whitespace-nowrap px-3 py-2.5 text-right font-semibold"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {formatCount(item.count)}
                    </td>
                    <td
                      className="font-mono-tabular whitespace-nowrap pl-3 py-2.5 text-right"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {formatSharePct(item.count, total)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function InsightsPage({
  theme,
  initialData = null,
  trafficState,
  nowMs: injectedNowMs,
}: InsightsPageProps) {
  const internalTraffic = useTrafficData({
    initialData,
    disabled: trafficState !== undefined,
  });
  const { data, loading, error, pollError, isRefreshing, refresh } =
    trafficState ?? internalTraffic;

  const [timeframe, setTimeframe] = useState<TrafficTimeframe>("24h");
  const [chartMode, setChartMode] = useState<TrafficChartMode>("bar");
  const [statusWindow, setStatusWindow] = useState<"24h" | "all">("24h");
  const [visibleSeries, setVisibleSeries] = useState<TrafficSeriesVisibility>({
    ...DEFAULT_SERIES_VISIBILITY,
  });
  const [clockMs, setClockMs] = useState<number>(
    () => injectedNowMs ?? Date.now(),
  );
  const nowMs = injectedNowMs ?? clockMs;

  const chartHostRef = useRef<HTMLDivElement | null>(null);
  const chartInstanceRef = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    if (injectedNowMs !== undefined) return;
    const tick = () => {
      if (
        typeof document === "undefined" ||
        document.visibilityState === "visible"
      ) {
        setClockMs(Date.now());
      }
    };
    const id = setInterval(tick, 30_000);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", tick);
    }
    return () => {
      clearInterval(id);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", tick);
      }
    };
  }, [injectedNowMs]);

  const buckets = useMemo(
    () => (data ? sliceTrafficBuckets(data, timeframe) : []),
    [data, timeframe],
  );

  const kpis = useMemo(() => (data ? computeTrafficKpis(data) : null), [data]);

  const statusSummary = useMemo(() => {
    if (!data) return null;
    return summarizeStatusHealth(
      statusWindow === "24h" ? data.statusCodes24h : data.statusCodesAll,
    );
  }, [data, statusWindow]);

  const chartOption = useMemo(
    () =>
      buildTrafficChartOption({
        buckets,
        timeframe,
        chartMode,
        theme,
        visibleSeries,
      }),
    [buckets, timeframe, chartMode, theme, visibleSeries],
  );

  useEffect(() => {
    const el = chartHostRef.current;
    if (!el || typeof window === "undefined") {
      if (chartInstanceRef.current) {
        chartInstanceRef.current.dispose();
        chartInstanceRef.current = null;
      }
      return;
    }

    let chart = chartInstanceRef.current;
    if (chart && chart.getDom() !== el) {
      chart.dispose();
      chart = null;
      chartInstanceRef.current = null;
    }
    if (!chart) {
      chart = echarts.init(el, undefined, { renderer: "canvas" });
      chartInstanceRef.current = chart;
    }

    chart.setOption(chartOption, { notMerge: true, lazyUpdate: true });
    chart.resize();

    const handleResize = () => chart?.resize();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => chart?.resize());
      observer.observe(el);
    }
    window.addEventListener("resize", handleResize);

    return () => {
      window.removeEventListener("resize", handleResize);
      observer?.disconnect();
    };
  }, [chartOption, data, buckets.length]);

  useEffect(() => {
    return () => {
      chartInstanceRef.current?.dispose();
      chartInstanceRef.current = null;
    };
  }, []);

  const toggleSeries = (key: keyof TrafficSeriesVisibility) => {
    setVisibleSeries((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      // Keep at least one series active so the chart never goes blank.
      if (!Object.values(next).some(Boolean)) {
        return prev;
      }
      return next;
    });
  };

  const timeframeOptions: ReadonlyArray<{
    id: TrafficTimeframe;
    label: string;
  }> = [
    { id: "24h", label: "24h Hourly" },
    { id: "30d", label: "30D Daily" },
    { id: "90d", label: "90D Daily" },
    { id: "all", label: "All Daily" },
  ];

  const statusRows = statusSummary
    ? [
        {
          label: "2xx Success",
          code: "2xx",
          count: statusSummary.s2xx,
          pct: statusSummary.p2xx,
          color: "var(--tone-emerald)",
        },
        {
          label: "3xx Redirect / Cache",
          code: "3xx",
          count: statusSummary.s3xx,
          pct: statusSummary.p3xx,
          color: "var(--tone-cyan)",
        },
        {
          label: "4xx Client / Blocked",
          code: "4xx",
          count: statusSummary.s4xx,
          pct: statusSummary.p4xx,
          color: "var(--tone-amber)",
        },
        {
          label: "5xx Server Error",
          code: "5xx",
          count: statusSummary.s5xx,
          pct: statusSummary.p5xx,
          color: "var(--tone-rose)",
        },
      ]
    : [];

  return (
    <main
      className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6"
      data-testid="insights-page"
    >
      {/* Hero Banner & Zero-PII Freshness Badge */}
      <section className="btc-card rounded-2xl p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p
              className="font-mono-tabular text-xs font-semibold uppercase tracking-wider"
              style={{ color: "var(--tone-emerald)" }}
            >
              Zero-PII Traffic Analytics
            </p>
            <h1 className="mt-1.5 text-2xl font-semibold tracking-tight sm:text-3xl">
              Public Traffic Insights
            </h1>
            <p
              className="mt-2 max-w-2xl text-sm"
              style={{ color: "var(--text-muted)" }}
            >
              Real-time 5-minute rollups straight from origin nginx access logs
              — separating human readers, AI agents, search crawlers, blocked
              scanners, and public JSON data feeds without authentication or
              tracking scripts.
            </p>
          </div>

          <div className="flex flex-col items-start gap-2 sm:items-end">
            <div
              className="font-mono-tabular inline-flex max-w-full items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-medium sm:rounded-full"
              style={{
                backgroundColor: "var(--tone-emerald-soft)",
                borderColor: "var(--tone-emerald)",
                color: "var(--tone-emerald)",
              }}
              data-testid="traffic-freshness-badge"
            >
              <span
                className="inline-block h-2 w-2 shrink-0 rounded-full animate-pulse-live"
                style={{ backgroundColor: "var(--tone-emerald)" }}
                aria-hidden="true"
              />
              <span className="sm:hidden">Updated every 5m · Zero PII</span>
              <span className="hidden sm:inline">
                Updated every 5 min · Zero cookies or PII stored
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              {data ? (
                <span
                  className="font-mono-tabular"
                  style={{ color: "var(--text-muted)" }}
                  data-testid="traffic-updated-at"
                >
                  Published {formatUtcTime(data.generatedAt)} (
                  {formatRelativeAge(data.generatedAt, nowMs)})
                </span>
              ) : null}
              <button
                type="button"
                onClick={() => void refresh()}
                disabled={isRefreshing}
                className="btc-btn min-h-[28px] rounded-lg px-2.5 py-1 text-xs font-medium"
                data-testid="traffic-refresh-btn"
              >
                {isRefreshing ? "Refreshing…" : "Refresh"}
              </button>
            </div>
          </div>
        </div>
      </section>

      {pollError && data ? (
        <div
          role="status"
          className="font-mono-tabular flex items-center justify-between gap-3 rounded-xl border px-4 py-2 text-xs"
          style={{
            backgroundColor: "var(--tone-amber-soft)",
            borderColor: "var(--tone-amber)",
            color: "var(--tone-amber)",
          }}
        >
          <span>
            Traffic refresh delayed ({pollError}). Showing last verified
            snapshot.
          </span>
          <button
            type="button"
            onClick={() => void refresh()}
            className="inline-flex min-h-[28px] items-center px-1 underline underline-offset-2"
            style={{ cursor: "pointer" }}
          >
            Retry
          </button>
        </div>
      ) : null}

      {loading && !data ? (
        <InsightsSkeleton />
      ) : error && !data ? (
        <section
          role="alert"
          className="btc-card rounded-2xl p-6"
          data-testid="traffic-error"
        >
          <p
            className="font-mono-tabular text-xs font-semibold uppercase tracking-wider"
            style={{ color: "var(--tone-rose)" }}
          >
            Traffic Feed Unavailable
          </p>
          <h2 className="mt-1.5 text-lg font-semibold">
            Unable to load /data/traffic.json
          </h2>
          <p className="mt-1.5 text-sm" style={{ color: "var(--text-muted)" }}>
            {error}
          </p>
          <button
            type="button"
            onClick={() => void refresh()}
            className="btc-btn mt-4 rounded-lg px-3.5 py-2 text-xs font-medium"
          >
            Retry Load
          </button>
        </section>
      ) : data && kpis && statusSummary ? (
        <>
          {/* Top KPI Summary Strip */}
          <section
            aria-label="Traffic summary metrics"
            className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6"
            data-testid="kpi-strip"
          >
            <div
              className="btc-card rounded-xl p-4"
              data-testid="kpi-today-humans"
            >
              <p
                className="text-xs font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                Today&apos;s Humans (UTC)
              </p>
              <p
                className="font-mono-tabular mt-1.5 text-2xl font-semibold tracking-tight"
                style={{ color: "var(--tone-emerald)" }}
              >
                {formatCount(kpis.todayHumans)}
              </p>
              <p
                className="font-mono-tabular mt-1 text-[11px]"
                style={{ color: "var(--text-dim)" }}
              >
                24h rolling: {formatCount(kpis.humans24h)}
              </p>
            </div>

            <div
              className="btc-card rounded-xl p-4"
              data-testid="kpi-unique-visitors"
              title="Exact deduplication across active nginx logs; rotated archive days sum zero-PII daily unique counts (upper bound without storing IPs or hashes)."
            >
              <p
                className="text-xs font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                Unique Visitors (24h)
              </p>
              <p
                className="font-mono-tabular mt-1.5 text-2xl font-semibold tracking-tight"
                style={{ color: "var(--text-primary)" }}
              >
                {formatCount(kpis.uniqueVisitors24h)}
              </p>
              <p
                className="font-mono-tabular mt-1 text-[11px]"
                style={{ color: "var(--text-dim)" }}
              >
                30d: {formatCount(kpis.uniqueVisitors30d)}
              </p>
            </div>

            <div className="btc-card rounded-xl p-4" data-testid="kpi-30d-total">
              <p
                className="text-xs font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                30D Total
              </p>
              <p
                className="font-mono-tabular mt-1.5 text-2xl font-semibold tracking-tight"
                style={{ color: "var(--accent-brand)" }}
              >
                {formatCount(kpis.total30dRequests)}
              </p>
              <p
                className="font-mono-tabular mt-1 text-[11px]"
                style={{ color: "var(--text-dim)" }}
              >
                {formatCount(kpis.humans30d)} human visits
              </p>
            </div>

            <div
              className="btc-card rounded-xl p-4"
              data-testid="kpi-ai-bots"
            >
              <p
                className="text-xs font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                AI Agents / Bots (24h)
              </p>
              <p
                className="font-mono-tabular mt-1.5 text-2xl font-semibold tracking-tight"
                style={{ color: "var(--tone-amber)" }}
              >
                {formatCount(kpis.botsTotal24h)}
              </p>
              <p
                className="font-mono-tabular mt-1 text-[11px]"
                style={{ color: "var(--text-dim)" }}
              >
                {formatCount(kpis.aiAgents24h)} AI ·{" "}
                {formatCount(kpis.searchBots24h)} search
              </p>
            </div>

            <div
              className="btc-card rounded-xl p-4"
              data-testid="kpi-blocked-scanners"
            >
              <p
                className="text-xs font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                Blocked Scanners (24h)
              </p>
              <p
                className="font-mono-tabular mt-1.5 text-2xl font-semibold tracking-tight"
                style={{ color: "var(--tone-rose)" }}
              >
                {formatCount(kpis.blockedScanners24h)}
              </p>
              <p
                className="font-mono-tabular mt-1 text-[11px]"
                style={{ color: "var(--text-dim)" }}
              >
                30d: {formatCount(kpis.blockedScanners30d)} probes
              </p>
            </div>

            <div
              className="btc-card rounded-xl p-4"
              data-testid="kpi-feed-hits"
            >
              <p
                className="text-xs font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                JSON Feed Hits (24h)
              </p>
              <p
                className="font-mono-tabular mt-1.5 text-2xl font-semibold tracking-tight"
                style={{ color: "var(--tone-cyan)" }}
              >
                {formatCount(kpis.feedHits24h)}
              </p>
              <p
                className="font-mono-tabular mt-1 text-[11px]"
                style={{ color: "var(--text-dim)" }}
              >
                30d: {formatCount(kpis.feedHits30d)} feed reqs
              </p>
            </div>
          </section>

          {/* Interactive Stacked Bar / Area Chart */}
          <section
            className="btc-card overflow-hidden rounded-2xl p-5 sm:p-6"
            data-testid="traffic-chart-section"
            aria-label="Traffic volume chart"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold tracking-tight sm:text-lg">
                  Traffic Composition Over Time
                </h2>
                <p
                  className="mt-0.5 text-xs"
                  style={{ color: "var(--text-muted)" }}
                >
                  {timeframe === "24h"
                    ? "Last 24 UTC hours · Stacked request categories with unique human visitor overlay"
                    : `Daily UTC rollups (${buckets.length} ${buckets.length === 1 ? "day" : "days"} shown) · Stacked categories with unique visitor line`}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div
                  role="group"
                  aria-label="Traffic timeframe"
                  className="inline-flex flex-wrap items-center gap-1"
                >
                  {timeframeOptions.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setTimeframe(opt.id)}
                      aria-pressed={timeframe === opt.id}
                      className="btc-btn rounded-lg px-2.5 py-1.5 text-xs font-medium"
                      data-testid={`timeframe-${opt.id}`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <div
                  role="group"
                  aria-label="Chart visualization mode"
                  className="inline-flex items-center gap-1"
                >
                  <button
                    type="button"
                    onClick={() => setChartMode("bar")}
                    aria-pressed={chartMode === "bar"}
                    className="btc-btn rounded-lg px-2.5 py-1.5 text-xs font-medium"
                    data-testid="chart-mode-bar"
                  >
                    Bars
                  </button>
                  <button
                    type="button"
                    onClick={() => setChartMode("area")}
                    aria-pressed={chartMode === "area"}
                    className="btc-btn rounded-lg px-2.5 py-1.5 text-xs font-medium"
                    data-testid="chart-mode-area"
                  >
                    Area
                  </button>
                </div>
              </div>
            </div>

            {/* Interactive Series Filter Pills */}
            <div
              role="group"
              aria-label="Traffic series filters"
              className="mt-4 flex flex-wrap items-center gap-2"
            >
              {SERIES_SPECS.map((spec) => {
                const active = visibleSeries[spec.key];
                const swatch =
                  theme === "dark" ? spec.colorDark : spec.colorLight;
                return (
                  <button
                    key={spec.key}
                    type="button"
                    onClick={() => toggleSeries(spec.key)}
                    aria-pressed={active}
                    className="btc-btn min-h-[28px] rounded-full px-2.5 py-1 text-xs font-medium"
                    data-testid={`series-toggle-${spec.key}`}
                  >
                    <span
                      className="inline-block h-2 w-2 rounded-full"
                      style={{
                        backgroundColor: swatch,
                        opacity: active ? 1 : 0.35,
                      }}
                      aria-hidden="true"
                    />
                    <span>{spec.label}</span>
                  </button>
                );
              })}
            </div>

            {buckets.length === 0 ? (
              <div
                key="traffic-chart-empty"
                className="mt-4 flex h-[320px] items-center justify-center rounded-xl border border-dashed text-xs"
                style={{
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-muted)",
                }}
              >
                No traffic buckets recorded for this timeframe yet.
              </div>
            ) : (
              <div
                key="traffic-chart-host"
                ref={chartHostRef}
                className="mt-4 h-[320px] w-full overflow-hidden sm:h-[360px]"
                data-testid="traffic-chart-canvas"
                role="img"
                aria-label={`Traffic ${chartMode === "bar" ? "stacked bar" : "stacked area"} chart for ${timeframe}`}
              />
            )}
          </section>

          {/* Breakdown Tables + HTTP Status Health */}
          <div className="grid gap-6 lg:grid-cols-2">
            <RankedTableCard
              title="Top Pages & Endpoints"
              subtitle="Clean canonical paths"
              keyHeader="Path"
              countHeader="Hits"
              items={data.topPages}
              emptyText="No page or endpoint hits recorded yet."
              barColorVar="var(--tone-emerald)"
              testId="table-top-pages"
              linkItems
            />

            <RankedTableCard
              title="Top Referrer Domains"
              subtitle="Paths & query strings stripped"
              keyHeader="Referrer Domain"
              countHeader="Human Visits"
              items={data.topReferrers}
              emptyText="No human referrer domains recorded yet."
              barColorVar="var(--accent-brand)"
              testId="table-top-referrers"
            />

            <RankedTableCard
              title="Structured Data & API Feeds"
              subtitle="Public zero-auth JSON & llms.txt"
              keyHeader="Feed Endpoint"
              countHeader="Requests"
              items={data.feedBreakdown}
              emptyText="No structured feed requests recorded yet."
              barColorVar="var(--tone-cyan)"
              testId="table-feed-breakdown"
              linkItems
            />

            {/* HTTP Status Code Health */}
            <section
              className="btc-card min-w-0 rounded-2xl p-5"
              data-testid="status-health-card"
              aria-label="HTTP status code health"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold tracking-tight">
                    HTTP Status Code Health
                  </h2>
                  <p
                    className="mt-0.5 text-xs"
                    style={{ color: "var(--text-muted)" }}
                  >
                    Origin nginx responses ({formatCount(statusSummary.total)}{" "}
                    total)
                  </p>
                </div>

                <div
                  role="group"
                  aria-label="Status code window"
                  className="inline-flex items-center gap-1"
                >
                  <button
                    type="button"
                    onClick={() => setStatusWindow("24h")}
                    aria-pressed={statusWindow === "24h"}
                    className="btc-btn min-h-[28px] rounded-lg px-2.5 py-1 text-xs font-medium"
                    data-testid="status-window-24h"
                  >
                    Last 24h
                  </button>
                  <button
                    type="button"
                    onClick={() => setStatusWindow("all")}
                    aria-pressed={statusWindow === "all"}
                    className="btc-btn min-h-[28px] rounded-lg px-2.5 py-1 text-xs font-medium"
                    data-testid="status-window-all"
                  >
                    All Logs
                  </button>
                </div>
              </div>

              <div className="mt-4">
                <div className="space-y-1">
                  <div className="flex items-baseline justify-between gap-2 text-xs">
                    <span style={{ color: "var(--text-muted)" }}>
                      Valid-Request Delivery Health (excl. 4xx probes)
                    </span>
                    <span
                      className="font-mono-tabular font-semibold"
                      style={{
                        color:
                          statusSummary.originHealthPct === null
                            ? "var(--text-muted)"
                            : statusSummary.originHealthPct >= 99
                              ? "var(--tone-emerald)"
                              : statusSummary.originHealthPct >= 95
                                ? "var(--tone-amber)"
                                : "var(--tone-rose)",
                      }}
                      data-testid="status-origin-health-pct"
                    >
                      {statusSummary.originHealthPct === null
                        ? "—"
                        : `${statusSummary.originHealthPct.toFixed(1)}%`}
                    </span>
                  </div>
                  <div className="flex items-baseline justify-between gap-2 text-[11px]">
                    <span style={{ color: "var(--text-dim)" }}>
                      All-Traffic 2xx + 3xx Share{" "}
                      {statusSummary.s4xx > 0
                        ? `(${statusSummary.p4xx.toFixed(1)}% 4xx blocked/client)`
                        : "(all origin responses)"}
                    </span>
                    <span
                      className="font-mono-tabular font-semibold"
                      style={{
                        color:
                          statusSummary.healthyPct >= 90
                            ? "var(--tone-emerald)"
                            : statusSummary.healthyPct >= 50
                              ? "var(--tone-amber)"
                              : "var(--text-secondary)",
                      }}
                      data-testid="status-healthy-pct"
                    >
                      {statusSummary.healthyPct.toFixed(1)}%
                    </span>
                  </div>
                </div>

                {/* Segmented health bar */}
                <div
                  className="mt-2 flex h-3 w-full overflow-hidden rounded-full"
                  style={{ backgroundColor: "var(--bg-elevated)" }}
                  aria-hidden="true"
                >
                  {statusRows.map((row) =>
                    row.pct > 0 ? (
                      <div
                        key={row.code}
                        style={{
                          width: `${row.pct.toFixed(2)}%`,
                          backgroundColor: row.color,
                        }}
                      />
                    ) : null,
                  )}
                </div>

                <div className="mt-4 grid grid-cols-2 gap-3">
                  {statusRows.map((row) => (
                    <div
                      key={row.code}
                      className="btc-inset rounded-xl p-3"
                      data-testid={`status-card-${row.code}`}
                    >
                      <div className="flex items-center justify-between text-xs">
                        <span
                          className="font-mono-tabular font-semibold"
                          style={{ color: row.color }}
                        >
                          {row.code}
                        </span>
                        <span
                          className="font-mono-tabular"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {row.pct.toFixed(1)}%
                        </span>
                      </div>
                      <p
                        className="font-mono-tabular mt-1.5 text-lg font-semibold"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {formatCount(row.count)}
                      </p>
                      <p
                        className="mt-0.5 text-[11px]"
                        style={{ color: "var(--text-dim)" }}
                      >
                        {row.label}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          </div>

          {/* Zero-PII Methodology Card */}
          <section
            className="btc-card rounded-2xl p-5"
            aria-label="Zero-PII architecture guarantee"
          >
            <h2 className="text-sm font-semibold tracking-tight">
              Strict Zero-PII &amp; Edge Privacy Guarantee
            </h2>
            <p
              className="mt-1.5 text-xs leading-relaxed"
              style={{ color: "var(--text-muted)" }}
            >
              Every 5 minutes, an unprivileged systemd timer parses local nginx
              access logs and atomically publishes static{" "}
              <a
                href="/data/traffic.json"
                className="font-mono-tabular inline-flex min-h-[24px] items-center py-0.5 underline underline-offset-2"
                style={{ color: "var(--text-primary)" }}
              >
                /data/traffic.json
              </a>
              . Unique human visitors are counted strictly in memory per bucket
              and discarded immediately after emitting integer counts. No IP
              addresses, IP hashes, cookies, tracking pixels, query strings, or
              user-agent strings are ever persisted or served.
            </p>
          </section>
        </>
      ) : null}
    </main>
  );
}
