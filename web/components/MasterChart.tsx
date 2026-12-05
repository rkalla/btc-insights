import { CustomChart, LineChart, ScatterChart } from "echarts/charts";
import {
  AxisPointerComponent,
  DataZoomComponent,
  GridComponent,
  MarkAreaComponent,
  MarkLineComponent,
  MarkPointComponent,
  TooltipComponent,
} from "echarts/components";
import * as echarts from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  ChartPresetId,
  HistoryDocument,
  ISODate,
  LiveDocument,
  ModelsDocument,
} from "../../shared/types.ts";
import {
  buildMasterChartOption,
  lookupHudSnapshot,
  prepareChartDataset,
  type HudSnapshot,
} from "../lib/chartData.ts";
import {
  formatBlockHeight,
  formatRatio,
  formatShortDate,
  formatSignedPct,
  formatUsd,
  formatZScore,
} from "../lib/format.ts";
import {
  DEFAULT_PREFS,
  MAX_CHART_DATE,
  MIN_CHART_DATE,
  SUB_PANEL_OPTIONS,
  applyPreset,
  buildShareableUrl,
  isCustomized,
  isOverlaySoloed,
  resolveTimeRangeDates,
  serializePrefsToHash,
  soloOverlay,
  toggleOverlay,
  updatePrefs,
  type ChartOverlayKey,
  type SubPanelChoice,
  type TimeRangePresetId,
  type UserPrefs,
  type VisibleOverlaysMap,
  type XAxisMode,
  type YAxisScale,
} from "../lib/prefs.ts";
import { OverlayControls } from "./OverlayControls.tsx";

echarts.use([
  LineChart,
  ScatterChart,
  CustomChart,
  GridComponent,
  TooltipComponent,
  DataZoomComponent,
  AxisPointerComponent,
  MarkLineComponent,
  MarkAreaComponent,
  MarkPointComponent,
  CanvasRenderer,
]);

export interface MasterChartProps {
  history: HistoryDocument;
  models: ModelsDocument;
  live: LiveDocument;
  prefs: UserPrefs;
  onChangePrefs: (next: UserPrefs | ((prev: UserPrefs) => UserPrefs)) => void;
  onResetPrefs: () => void;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return target.isContentEditable;
}

function msToClampedIsoDate(ms: number): ISODate | null {
  if (!Number.isFinite(ms)) return null;
  const iso = new Date(ms).toISOString().slice(0, 10);
  if (iso < MIN_CHART_DATE) return MIN_CHART_DATE;
  if (iso > MAX_CHART_DATE) return MAX_CHART_DATE;
  return iso;
}

function CrosshairHud({
  hud,
  subPanel,
}: {
  hud: HudSnapshot;
  subPanel: SubPanelChoice;
}) {
  return (
    <div
      className="border-b px-3.5 py-2.5 sm:px-4"
      style={{
        backgroundColor: "var(--bg-inset)",
        borderColor: "var(--border-subtle)",
      }}
      data-testid="crosshair-hud"
    >
      {/* Primary Crosshair Row */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span
            className="font-mono-tabular text-xs font-semibold"
            style={{ color: "var(--text-primary)" }}
            data-testid="hud-date"
          >
            {formatShortDate(hud.date)}
          </span>
          <span
            className="font-mono-tabular rounded px-1.5 py-0.5 text-[10px] font-medium"
            style={{
              backgroundColor: hud.isFuture
                ? "var(--accent-brand-soft)"
                : "var(--bg-elevated)",
              color: hud.isFuture
                ? "var(--accent-brand)"
                : "var(--text-muted)",
            }}
          >
            {hud.isFuture
              ? `Projected · Est. #${formatBlockHeight(hud.blockHeight, true)}`
              : hud.isToday
                ? `TODAY · #${formatBlockHeight(hud.blockHeight)}`
                : `Block #${formatBlockHeight(hud.blockHeight)}`}
          </span>

          <span className="font-mono-tabular flex items-baseline gap-1.5 text-xs">
            <span style={{ color: "var(--text-muted)" }}>BTC</span>
            <span
              className="font-semibold"
              style={{ color: "var(--text-primary)" }}
              data-testid="hud-btc-price"
            >
              {hud.btcPrice !== null ? formatUsd(hud.btcPrice) : "Projected"}
            </span>
          </span>

          {hud.compositeScore !== null ? (
            <span className="font-mono-tabular flex items-baseline gap-1.5 text-xs">
              <span style={{ color: "var(--text-muted)" }}>Composite</span>
              <span
                className="font-semibold"
                style={{ color: "var(--accent-brand)" }}
                data-testid="hud-composite-score"
              >
                {hud.compositeScore.toFixed(1)}
              </span>
              {hud.compositeZoneLabel ? (
                <span
                  className="hidden text-[11px] sm:inline"
                  style={{ color: "var(--text-dim)" }}
                >
                  ({hud.compositeZoneLabel})
                </span>
              ) : null}
            </span>
          ) : null}
        </div>

        {/* Synchronized Sub-Panel Readout */}
        {subPanel !== "hidden" ? (
          <div
            className="font-mono-tabular flex flex-wrap items-center gap-2 text-[11px]"
            style={{ color: "var(--text-secondary)" }}
            data-testid="hud-subpanel-readout"
          >
            {subPanel === "volatility" ? (
              hud.isFuture ? (
                <>
                  <span>
                    Decay Base:{" "}
                    <strong>
                      {hud.volDecayBase !== null ? `${hud.volDecayBase.toFixed(1)}%` : "—"}
                    </strong>
                  </span>
                  <span style={{ color: "var(--text-dim)" }}>·</span>
                  <span>
                    Upper:{" "}
                    <strong>
                      {hud.volDecayUpper !== null ? `${hud.volDecayUpper.toFixed(1)}%` : "—"}
                    </strong>
                  </span>
                  <span style={{ color: "var(--text-dim)" }}>·</span>
                  <span>
                    Raw:{" "}
                    <strong>
                      {hud.volDecayRaw !== null ? `${hud.volDecayRaw.toFixed(1)}%` : "—"}
                    </strong>
                  </span>
                </>
              ) : (
                <>
                  <span>
                    365d Vol:{" "}
                    <strong>
                      {hud.vol365 !== null ? `${hud.vol365.toFixed(1)}%` : "—"}
                    </strong>
                  </span>
                  <span style={{ color: "var(--text-dim)" }}>·</span>
                  <span>
                    90d Vol:{" "}
                    <strong>
                      {hud.vol90 !== null ? `${hud.vol90.toFixed(1)}%` : "—"}
                    </strong>
                  </span>
                </>
              )
            ) : subPanel === "mvrv" ? (
              <>
                <span>
                  MVRV:{" "}
                  <strong>{formatRatio(hud.mvrv, 2)}</strong>
                </span>
                <span style={{ color: "var(--text-dim)" }}>·</span>
                <span>
                  Realized Price:{" "}
                  <strong>{formatUsd(hud.realizedPrice)}</strong>
                </span>
              </>
            ) : subPanel === "btc-gold" ? (
              <>
                <span>
                  52w Z: <strong>{formatZScore(hud.btcGoldZ)}</strong>
                </span>
                <span style={{ color: "var(--text-dim)" }}>·</span>
                <span>
                  BTC Leg: <strong>{formatSignedPct(hud.btcLegPct, 1)}</strong>
                </span>
                <span style={{ color: "var(--text-dim)" }}>·</span>
                <span>
                  Gold Leg: <strong>{formatSignedPct(hud.goldLegPct, 1)}</strong>
                </span>
                {hud.goldDriven ? (
                  <span
                    className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
                    style={{
                      backgroundColor: "var(--tone-amber-soft)",
                      color: "var(--tone-amber)",
                    }}
                  >
                    Gold-Guard 50%
                  </span>
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Visible Model Values & % Gaps */}
      {hud.models.length > 0 ? (
        <div
          className="mt-2 flex flex-wrap items-center gap-x-3.5 gap-y-1 border-t pt-2"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          {hud.models.map((m) => (
            <div
              key={m.key}
              className="font-mono-tabular inline-flex items-center gap-1.5 text-[11px]"
            >
              <span
                className="inline-block h-2 w-2 rounded-full"
                style={{ backgroundColor: m.color }}
                aria-hidden="true"
              />
              <span style={{ color: "var(--text-muted)" }}>{m.label}</span>
              {m.primaryValue !== null ? (
                <span
                  className="font-medium"
                  style={{ color: "var(--text-primary)" }}
                >
                  {formatUsd(m.primaryValue, { compact: m.primaryValue >= 1000 })}
                </span>
              ) : m.secondaryLabel ? (
                <span
                  className="font-medium"
                  style={{ color: "var(--text-primary)" }}
                >
                  {m.secondaryLabel}
                </span>
              ) : (
                <span style={{ color: "var(--text-dim)" }}>—</span>
              )}
              {m.secondaryValue !== undefined && m.secondaryValue !== null ? (
                <span style={{ color: "var(--text-dim)" }}>
                  / {formatUsd(m.secondaryValue, { compact: m.secondaryValue >= 1000 })}
                </span>
              ) : null}
              {m.gapPct !== null ? (
                <span
                  className="text-[10px] font-medium"
                  style={{
                    color:
                      m.gapPct <= 0
                        ? "var(--tone-emerald)"
                        : "var(--tone-rose)",
                  }}
                >
                  ({formatSignedPct(m.gapPct, 1)})
                </span>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function MasterChart({
  history,
  models,
  live,
  prefs,
  onChangePrefs,
  onResetPrefs,
}: MasterChartProps) {
  const chartContainerRef = useRef<HTMLDivElement | null>(null);
  const chartInstanceRef = useRef<echarts.ECharts | null>(null);
  const preSoloOverlaysRef = useRef<VisibleOverlaysMap | null>(null);
  const recentToggleRef = useRef<{
    key: ChartOverlayKey;
    beforeOverlays: VisibleOverlaysMap;
    ts: number;
  } | null>(null);
  const isProgrammaticOptionRef = useRef(false);
  const zoomDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverRafRef = useRef<number | null>(null);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  const [spotlightOverlay, setSpotlightOverlay] =
    useState<ChartOverlayKey | null>(null);
  const [hoveredX, setHoveredX] = useState<number | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  const dataset = useMemo(
    () => prepareChartDataset(history, models, live),
    [history, models, live],
  );

  const chartOption = useMemo(
    () => buildMasterChartOption(dataset, prefs, spotlightOverlay),
    [dataset, prefs, spotlightOverlay],
  );

  const hud = useMemo(
    () => lookupHudSnapshot(dataset, hoveredX, prefs),
    [dataset, hoveredX, prefs],
  );

  const customized = useMemo(() => isCustomized(prefs), [prefs]);

  const activeSubPanelLabel = useMemo(
    () =>
      SUB_PANEL_OPTIONS.find((o) => o.id === prefs.subPanel)?.label ?? "",
    [prefs.subPanel],
  );

  // Handlers
  const handleSelectPreset = useCallback(
    (presetId: ChartPresetId) => {
      preSoloOverlaysRef.current = null;
      recentToggleRef.current = null;
      setSpotlightOverlay(null);
      onChangePrefs((prev) => applyPreset(prev, presetId));
    },
    [onChangePrefs],
  );

  const handleToggleOverlay = useCallback(
    (key: ChartOverlayKey) => {
      onChangePrefs((prev) => {
        recentToggleRef.current = {
          key,
          beforeOverlays: { ...prev.visibleOverlays },
          ts: Date.now(),
        };
        return toggleOverlay(prev, key);
      });
    },
    [onChangePrefs],
  );

  const handleSoloOverlay = useCallback(
    (key: ChartOverlayKey) => {
      onChangePrefs((prev) => {
        const recent = recentToggleRef.current;
        const baseOverlays =
          recent && recent.key === key && Date.now() - recent.ts < 500
            ? recent.beforeOverlays
            : prev.visibleOverlays;
        recentToggleRef.current = null;

        const basePrefs: UserPrefs = {
          ...prev,
          visibleOverlays: { ...baseOverlays },
        };

        if (!isOverlaySoloed(baseOverlays, key)) {
          preSoloOverlaysRef.current = { ...baseOverlays };
        }
        return soloOverlay(basePrefs, key, preSoloOverlaysRef.current);
      });
    },
    [onChangePrefs],
  );

  const handleChangeYAxis = useCallback(
    (yAxis: YAxisScale) => {
      onChangePrefs(updatePrefs(prefsRef.current, { yAxis }));
    },
    [onChangePrefs],
  );

  const handleChangeXAxis = useCallback(
    (xAxis: XAxisMode) => {
      setHoveredX(null);
      onChangePrefs(updatePrefs(prefsRef.current, { xAxis }));
    },
    [onChangePrefs],
  );

  const handleToggleFutureHorizon = useCallback(() => {
    const current = prefsRef.current;
    onChangePrefs(
      updatePrefs(current, { futureHorizon: !current.futureHorizon }),
    );
  }, [onChangePrefs]);

  const handleToggleCyclePhaseShading = useCallback(() => {
    const current = prefsRef.current;
    onChangePrefs(
      updatePrefs(current, {
        cyclePhaseShading: !current.cyclePhaseShading,
      }),
    );
  }, [onChangePrefs]);

  const handleToggleExtremeMarkers = useCallback(() => {
    const current = prefsRef.current;
    onChangePrefs(
      updatePrefs(current, { extremeMarkers: !current.extremeMarkers }),
    );
  }, [onChangePrefs]);

  const handleSelectTimeRange = useCallback(
    (rangeId: Exclude<TimeRangePresetId, "custom">) => {
      const resolved = resolveTimeRangeDates(rangeId, dataset.todayDate);
      onChangePrefs(
        updatePrefs(prefsRef.current, {
          timeRangePreset: rangeId,
          dateFrom: resolved.dateFrom,
          dateTo: resolved.dateTo,
          ...(resolved.futureHorizon !== undefined
            ? { futureHorizon: resolved.futureHorizon }
            : {}),
        }),
      );
    },
    [dataset.todayDate, onChangePrefs],
  );

  const handleChangeDateFrom = useCallback(
    (dateFrom: ISODate) => {
      onChangePrefs(
        updatePrefs(prefsRef.current, {
          timeRangePreset: "custom",
          dateFrom,
        }),
      );
    },
    [onChangePrefs],
  );

  const handleChangeDateTo = useCallback(
    (dateTo: ISODate) => {
      onChangePrefs(
        updatePrefs(prefsRef.current, {
          timeRangePreset: "custom",
          dateTo,
          ...(dateTo > dataset.todayDate ? { futureHorizon: true } : {}),
        }),
      );
    },
    [dataset.todayDate, onChangePrefs],
  );

  const handleChangeSubPanel = useCallback(
    (subPanel: SubPanelChoice) => {
      onChangePrefs(updatePrefs(prefsRef.current, { subPanel }));
    },
    [onChangePrefs],
  );

  const handleResetDefaults = useCallback(() => {
    preSoloOverlaysRef.current = null;
    setSpotlightOverlay(null);
    setHoveredX(null);
    onResetPrefs();
  }, [onResetPrefs]);

  const handleCopyShareLink = useCallback(() => {
    if (typeof window === "undefined") return;
    const shareUrl = buildShareableUrl(prefsRef.current, window.location.href);
    const hash = serializePrefsToHash(prefsRef.current);
    try {
      window.history.replaceState(null, "", hash);
    } catch {
      // Ignore history API restrictions
    }

    const markCopied = () => {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2200);
    };

    if (navigator.clipboard?.writeText) {
      navigator.clipboard
        .writeText(shareUrl)
        .then(markCopied)
        .catch(markCopied);
    } else {
      markCopied();
    }
  }, []);

  // Keyboard shortcuts: F (Fullscreen Focus Mode), R (Reset to Defaults), Esc (Exit Fullscreen)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (isEditableElement(e.target)) return;

      if (e.key === "Escape" && isFullscreen) {
        setIsFullscreen(false);
        return;
      }
      if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        setIsFullscreen((prev) => !prev);
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        handleResetDefaults();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleResetDefaults, isFullscreen]);

  // Body scroll lock while Fullscreen Focus Mode is active
  useEffect(() => {
    if (typeof document === "undefined") return;
    if (!isFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isFullscreen]);

  // Initialize Apache ECharts Canvas instance once
  useEffect(() => {
    const el = chartContainerRef.current;
    if (!el) return;

    const chart = echarts.init(el, undefined, { renderer: "canvas" });
    chartInstanceRef.current = chart;

    const handleAxisPointer = (event: unknown) => {
      const ev = event as {
        axesInfo?: Array<{ axisDim?: string; value?: number }>;
      };
      const xAxisInfo = ev.axesInfo?.find((a) => a.axisDim === "x");
      const val = xAxisInfo?.value;
      if (typeof val !== "number" || !Number.isFinite(val)) return;

      if (hoverRafRef.current !== null) {
        cancelAnimationFrame(hoverRafRef.current);
      }
      hoverRafRef.current = requestAnimationFrame(() => {
        setHoveredX(val);
        hoverRafRef.current = null;
      });
    };

    const handleGlobalOut = () => {
      if (hoverRafRef.current !== null) {
        cancelAnimationFrame(hoverRafRef.current);
        hoverRafRef.current = null;
      }
      setHoveredX(null);
    };

    const handleDataZoom = () => {
      if (isProgrammaticOptionRef.current) return;
      if (prefsRef.current.xAxis !== "time") return;

      if (zoomDebounceRef.current !== null) {
        clearTimeout(zoomDebounceRef.current);
      }
      zoomDebounceRef.current = setTimeout(() => {
        const opt = chart.getOption() as {
          dataZoom?: Array<{ startValue?: number; endValue?: number }>;
        };
        const dz = opt.dataZoom?.[0];
        if (
          !dz ||
          typeof dz.startValue !== "number" ||
          typeof dz.endValue !== "number"
        ) {
          return;
        }
        const nextFrom = msToClampedIsoDate(dz.startValue);
        const nextTo = msToClampedIsoDate(dz.endValue);
        if (!nextFrom || !nextTo || nextFrom >= nextTo) return;

        const cur = prefsRef.current;
        if (cur.dateFrom !== nextFrom || cur.dateTo !== nextTo) {
          onChangePrefs(
            updatePrefs(cur, {
              timeRangePreset: "custom",
              dateFrom: nextFrom,
              dateTo: nextTo,
            }),
          );
        }
      }, 240);
    };

    chart.on("updateAxisPointer", handleAxisPointer);
    chart.on("globalout", handleGlobalOut);
    chart.on("datazoom", handleDataZoom);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => {
        chart.resize();
      });
      resizeObserver.observe(el);
    }

    const handleWindowResize = () => chart.resize();
    window.addEventListener("resize", handleWindowResize);

    return () => {
      if (zoomDebounceRef.current !== null) {
        clearTimeout(zoomDebounceRef.current);
      }
      if (hoverRafRef.current !== null) {
        cancelAnimationFrame(hoverRafRef.current);
      }
      window.removeEventListener("resize", handleWindowResize);
      resizeObserver?.disconnect();
      chart.dispose();
      chartInstanceRef.current = null;
    };
  }, [onChangePrefs]);

  // Apply ECharts options whenever dataset, prefs, or spotlight changes
  useEffect(() => {
    const chart = chartInstanceRef.current;
    if (!chart) return;
    isProgrammaticOptionRef.current = true;
    chart.setOption(chartOption, { notMerge: true, lazyUpdate: false });
    const releaseId = requestAnimationFrame(() => {
      isProgrammaticOptionRef.current = false;
    });
    return () => cancelAnimationFrame(releaseId);
  }, [chartOption]);

  // Resize canvas smoothly when fullscreen toggles
  useEffect(() => {
    const chart = chartInstanceRef.current;
    if (!chart) return;
    const id = requestAnimationFrame(() => chart.resize());
    return () => cancelAnimationFrame(id);
  }, [isFullscreen]);

  const containerClass = isFullscreen
    ? "btc-fullscreen-overlay"
    : "btc-card rounded-2xl overflow-hidden";

  const chartHeightClass = isFullscreen
    ? "flex-1 min-h-[480px]"
    : prefs.subPanel === "hidden"
      ? "h-[460px] sm:h-[540px]"
      : "h-[540px] sm:h-[640px]";

  return (
    <section
      aria-label="Interactive Multi-Trend Chart"
      className={containerClass}
      data-testid="master-chart-section"
      data-fullscreen={isFullscreen ? "true" : "false"}
    >
      <div
        className={
          isFullscreen
            ? "btc-card flex h-full flex-col overflow-hidden rounded-2xl"
            : "flex flex-col"
        }
      >
        <OverlayControls
          prefs={prefs}
          customized={customized}
          isFullscreen={isFullscreen}
          copiedLink={copiedLink}
          spotlightOverlay={spotlightOverlay}
          onSelectPreset={handleSelectPreset}
          onToggleOverlay={handleToggleOverlay}
          onSoloOverlay={handleSoloOverlay}
          onSpotlightOverlay={setSpotlightOverlay}
          onChangeYAxis={handleChangeYAxis}
          onChangeXAxis={handleChangeXAxis}
          onToggleFutureHorizon={handleToggleFutureHorizon}
          onToggleCyclePhaseShading={handleToggleCyclePhaseShading}
          onToggleExtremeMarkers={handleToggleExtremeMarkers}
          onSelectTimeRange={handleSelectTimeRange}
          onChangeDateFrom={handleChangeDateFrom}
          onChangeDateTo={handleChangeDateTo}
          onChangeSubPanel={handleChangeSubPanel}
          onCopyShareLink={handleCopyShareLink}
          onToggleFullscreen={() => setIsFullscreen((prev) => !prev)}
          onResetDefaults={handleResetDefaults}
        />

        <CrosshairHud hud={hud} subPanel={prefs.subPanel} />

        {/* Canvas Container */}
        <div
          className="relative w-full"
          onMouseLeave={() => setHoveredX(null)}
        >
          {/* Subtle sub-panel title badge inside lower panel */}
          {prefs.subPanel !== "hidden" ? (
            <div
              className="font-mono-tabular pointer-events-none absolute left-[76px] z-10 text-[10px] font-semibold uppercase tracking-wider"
              style={{
                top: "64%",
                color: "var(--text-muted)",
              }}
              data-testid="active-subpanel-label"
            >
              {activeSubPanelLabel}
            </div>
          ) : null}

          <div
            ref={chartContainerRef}
            className={`w-full ${chartHeightClass}`}
            data-testid="master-chart-canvas-wrapper"
            role="img"
            aria-label={`Bitcoin interactive ${prefs.yAxis} chart from ${prefs.dateFrom} to ${prefs.dateTo}`}
          />
        </div>

        {/* Chart Footer Meta Strip */}
        <div
          className="font-mono-tabular flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2 text-[11px]"
          style={{
            borderColor: "var(--border-subtle)",
            color: "var(--text-dim)",
          }}
        >
          <span>
            {history.rowCount.toLocaleString("en-US")} daily bars (
            {history.startDate} → {history.endDate}) +{" "}
            {models.projections2027To2040.length} monthly projections to 2040
          </span>
          <span>
            Scroll to zoom · Drag to pan · Press{" "}
            <kbd
              className="rounded border px-1 py-0.5 text-[10px]"
              style={{ borderColor: "var(--border-subtle)" }}
            >
              F
            </kbd>{" "}
            focus ·{" "}
            <kbd
              className="rounded border px-1 py-0.5 text-[10px]"
              style={{ borderColor: "var(--border-subtle)" }}
            >
              R
            </kbd>{" "}
            reset ({DEFAULT_PREFS.preset})
          </span>
        </div>
      </div>
    </section>
  );
}
