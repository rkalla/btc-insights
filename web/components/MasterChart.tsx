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
import { addDays } from "../../shared/math.ts";
import type {
  ChartPresetId,
  HistoryDocument,
  ISODate,
  LiveDocument,
  ModelsDocument,
} from "../../shared/types.ts";
import {
  buildMasterChartOption,
  getDateForXValue,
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
  DEFAULT_FUTURE_END_DATE,
  DEFAULT_PREFS,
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
  sectionId?: string;
  spotlightOverlay?: ChartOverlayKey | null;
  onSpotlightOverlayChange?: (key: ChartOverlayKey | null) => void;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return target.isContentEditable;
}

function getStructuralChartSignature(
  prefs: UserPrefs,
  spotlightOverlay: ChartOverlayKey | null,
): string {
  return JSON.stringify([
    prefs.theme,
    prefs.yAxis,
    prefs.xAxis,
    prefs.futureHorizon,
    prefs.cyclePhaseShading,
    prefs.extremeMarkers,
    prefs.subPanel,
    prefs.visibleOverlays,
    spotlightOverlay,
  ]);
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
              ) : m.textValue ? (
                <span
                  className="font-medium"
                  style={{ color: "var(--text-primary)" }}
                >
                  {m.textValue}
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
  sectionId = "master-chart",
  spotlightOverlay: controlledSpotlight,
  onSpotlightOverlayChange,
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
  const isPointerDownRef = useRef(false);
  const pendingZoomFlushRef = useRef(false);
  const zoomDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverRafRef = useRef<number | null>(null);
  const lastAppliedSignatureRef = useRef<{
    structural: string;
    dataset: ReturnType<typeof prepareChartDataset>;
  } | null>(null);
  const zoomOriginatedWindowRef = useRef<{
    dateFrom: ISODate;
    dateTo: ISODate;
  } | null>(null);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  const [internalSpotlight, setInternalSpotlight] =
    useState<ChartOverlayKey | null>(null);
  const spotlightOverlay =
    controlledSpotlight !== undefined ? controlledSpotlight : internalSpotlight;
  const setSpotlightOverlay = useCallback(
    (key: ChartOverlayKey | null) => {
      if (onSpotlightOverlayChange) {
        onSpotlightOverlayChange(key);
      } else {
        setInternalSpotlight(key);
      }
    },
    [onSpotlightOverlayChange],
  );
  const [hoveredX, setHoveredX] = useState<number | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  const dataset = useMemo(
    () => prepareChartDataset(history, models, live),
    [history, models, live],
  );
  const datasetRef = useRef(dataset);
  datasetRef.current = dataset;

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
    [onChangePrefs, setSpotlightOverlay],
  );

  const handleToggleOverlay = useCallback(
    (key: ChartOverlayKey) => {
      if (spotlightOverlay === key && prefsRef.current.visibleOverlays[key]) {
        setSpotlightOverlay(null);
      }
      onChangePrefs((prev) => {
        recentToggleRef.current = {
          key,
          beforeOverlays: { ...prev.visibleOverlays },
          ts: Date.now(),
        };
        return toggleOverlay(prev, key);
      });
    },
    [onChangePrefs, setSpotlightOverlay, spotlightOverlay],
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
      onChangePrefs((prev) => updatePrefs(prev, { yAxis }));
    },
    [onChangePrefs],
  );

  const handleChangeXAxis = useCallback(
    (xAxis: XAxisMode) => {
      setHoveredX(null);
      onChangePrefs((prev) => updatePrefs(prev, { xAxis }));
    },
    [onChangePrefs],
  );

  const handleToggleFutureHorizon = useCallback(() => {
    const today = datasetRef.current.todayDate;
    onChangePrefs((prev) => {
      const nextFuture = !prev.futureHorizon;
      if (nextFuture) {
        const nextDateTo =
          prev.dateTo <= today ? DEFAULT_FUTURE_END_DATE : prev.dateTo;
        return updatePrefs(prev, {
          futureHorizon: true,
          timeRangePreset: "custom",
          dateTo: nextDateTo,
        });
      }
      const nextDateTo = prev.dateTo > today ? today : prev.dateTo;
      let nextDateFrom = prev.dateFrom;
      if (nextDateFrom >= nextDateTo) {
        const shifted = addDays(nextDateTo, -365);
        nextDateFrom = shifted < MIN_CHART_DATE ? MIN_CHART_DATE : shifted;
      }
      return updatePrefs(prev, {
        futureHorizon: false,
        timeRangePreset: "custom",
        dateFrom: nextDateFrom,
        dateTo: nextDateTo,
      });
    });
  }, [onChangePrefs]);

  const handleToggleCyclePhaseShading = useCallback(() => {
    onChangePrefs((prev) =>
      updatePrefs(prev, {
        cyclePhaseShading: !prev.cyclePhaseShading,
      }),
    );
  }, [onChangePrefs]);

  const handleToggleExtremeMarkers = useCallback(() => {
    onChangePrefs((prev) =>
      updatePrefs(prev, { extremeMarkers: !prev.extremeMarkers }),
    );
  }, [onChangePrefs]);

  const handleSelectTimeRange = useCallback(
    (rangeId: Exclude<TimeRangePresetId, "custom">) => {
      const resolved = resolveTimeRangeDates(rangeId, dataset.todayDate);
      onChangePrefs((prev) =>
        updatePrefs(prev, {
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
      onChangePrefs((prev) =>
        updatePrefs(prev, {
          timeRangePreset: "custom",
          dateFrom,
        }),
      );
    },
    [onChangePrefs],
  );

  const handleChangeDateTo = useCallback(
    (dateTo: ISODate) => {
      onChangePrefs((prev) =>
        updatePrefs(prev, {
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
      onChangePrefs((prev) => updatePrefs(prev, { subPanel }));
    },
    [onChangePrefs],
  );

  const handleResetDefaults = useCallback(() => {
    preSoloOverlaysRef.current = null;
    setSpotlightOverlay(null);
    setHoveredX(null);
    onResetPrefs();
  }, [onResetPrefs, setSpotlightOverlay]);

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
      if (copiedTimerRef.current !== null) {
        clearTimeout(copiedTimerRef.current);
      }
      setCopiedLink(true);
      copiedTimerRef.current = setTimeout(() => {
        setCopiedLink(false);
        copiedTimerRef.current = null;
      }, 2200);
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

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        clearTimeout(copiedTimerRef.current);
      }
    };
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

    const commitCurrentZoom = () => {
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
      const cur = prefsRef.current;
      const nextFrom = getDateForXValue(
        datasetRef.current,
        dz.startValue,
        cur.xAxis,
      );
      const nextTo = getDateForXValue(
        datasetRef.current,
        dz.endValue,
        cur.xAxis,
      );
      if (!nextFrom || !nextTo || nextFrom >= nextTo) return;

      if (cur.dateFrom !== nextFrom || cur.dateTo !== nextTo) {
        zoomOriginatedWindowRef.current = {
          dateFrom: nextFrom,
          dateTo: nextTo,
        };
        onChangePrefs((prev) =>
          updatePrefs(prev, {
            timeRangePreset: "custom",
            dateFrom: nextFrom,
            dateTo: nextTo,
          }),
        );
      }
    };

    const handleDataZoom = () => {
      if (isProgrammaticOptionRef.current) return;

      if (zoomDebounceRef.current !== null) {
        clearTimeout(zoomDebounceRef.current);
        zoomDebounceRef.current = null;
      }

      // Never commit React state while a drag gesture is actively held down
      if (isPointerDownRef.current) {
        pendingZoomFlushRef.current = true;
        return;
      }

      zoomDebounceRef.current = setTimeout(() => {
        zoomDebounceRef.current = null;
        commitCurrentZoom();
      }, 180);
    };

    const handlePointerDown = () => {
      isPointerDownRef.current = true;
    };

    const handlePointerRelease = () => {
      if (!isPointerDownRef.current) return;
      isPointerDownRef.current = false;
      if (pendingZoomFlushRef.current) {
        pendingZoomFlushRef.current = false;
        commitCurrentZoom();
      }
    };

    el.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("pointerup", handlePointerRelease);
    window.addEventListener("pointercancel", handlePointerRelease);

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
      el.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("pointerup", handlePointerRelease);
      window.removeEventListener("pointercancel", handlePointerRelease);
      window.removeEventListener("resize", handleWindowResize);
      resizeObserver?.disconnect();
      chart.dispose();
      chartInstanceRef.current = null;
      lastAppliedSignatureRef.current = null;
    };
  }, [onChangePrefs]);

  // Apply ECharts options whenever dataset, prefs, or spotlight changes
  useEffect(() => {
    const chart = chartInstanceRef.current;
    if (!chart) return;

    const structural = getStructuralChartSignature(prefs, spotlightOverlay);
    const prevSig = lastAppliedSignatureRef.current;
    const zoomOrigin = zoomOriginatedWindowRef.current;
    const isZoomOnlyRescale =
      prevSig !== null &&
      prevSig.dataset === dataset &&
      prevSig.structural === structural &&
      zoomOrigin !== null &&
      zoomOrigin.dateFrom === prefs.dateFrom &&
      zoomOrigin.dateTo === prefs.dateTo;

    zoomOriginatedWindowRef.current = null;

    if (isZoomOnlyRescale) {
      const nextYAxes = chartOption.yAxis as
        | Array<{ min?: number; max?: number }>
        | undefined;
      if (nextYAxes?.[0]) {
        chart.setOption(
          { yAxis: [{ min: nextYAxes[0].min, max: nextYAxes[0].max }] },
          { notMerge: false, lazyUpdate: true },
        );
      }
      return;
    }

    lastAppliedSignatureRef.current = { structural, dataset };
    isProgrammaticOptionRef.current = true;
    chart.setOption(chartOption, { notMerge: true, lazyUpdate: false });
    const releaseId = requestAnimationFrame(() => {
      isProgrammaticOptionRef.current = false;
    });
    return () => cancelAnimationFrame(releaseId);
  }, [chartOption, dataset, prefs, spotlightOverlay]);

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
      id={sectionId}
      aria-label="Interactive Multi-Trend Chart"
      className={containerClass}
      data-testid="master-chart-section"
      data-fullscreen={isFullscreen ? "true" : "false"}
      data-spotlight={spotlightOverlay ?? ""}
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
