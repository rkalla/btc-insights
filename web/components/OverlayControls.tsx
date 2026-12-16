import { useState, type MouseEvent } from "react";
import type { AllModelId, ChartPresetId, ISODate } from "../../shared/types.ts";
import {
  CHART_PRESETS,
  MAX_CHART_DATE,
  MIN_CHART_DATE,
  OVERLAY_SPECS,
  OVERLAY_SPEC_MAP,
  SUB_PANEL_OPTIONS,
  TIME_RANGE_BUTTONS,
  isOverlaySoloed,
  type ChartOverlayKey,
  type SubPanelChoice,
  type TimeRangePresetId,
  type UserPrefs,
  type XAxisMode,
  type YAxisScale,
} from "../lib/prefs.ts";

export function resolveSpotlightLabel(
  spotlightOverlay: ChartOverlayKey | null,
  activeSpotlightModel: AllModelId | null | undefined,
  prefs: UserPrefs,
): string | null {
  if (spotlightOverlay && prefs.visibleOverlays[spotlightOverlay]) {
    return OVERLAY_SPEC_MAP[spotlightOverlay].shortLabel;
  }
  if (activeSpotlightModel === "btc-gold" && prefs.subPanel === "btc-gold") {
    return "BTC/Gold Sub-Panel";
  }
  if (
    (activeSpotlightModel === "macro-liquidity" ||
      activeSpotlightModel === "derivatives-funding") &&
    prefs.subPanel === "composite"
  ) {
    return "Composite Sub-Panel";
  }
  return null;
}

export interface OverlayControlsProps {
  prefs: UserPrefs;
  customized: boolean;
  isFullscreen: boolean;
  copiedLink: boolean;
  spotlightOverlay: ChartOverlayKey | null;
  activeSpotlightModel?: AllModelId | null;
  onClearSpotlight?: () => void;
  forceExpanded?: boolean;
  onSelectPreset: (presetId: ChartPresetId) => void;
  onToggleOverlay: (key: ChartOverlayKey) => void;
  onSoloOverlay: (key: ChartOverlayKey) => void;
  onSpotlightOverlay: (key: ChartOverlayKey | null) => void;
  onChangeYAxis: (yAxis: YAxisScale) => void;
  onChangeXAxis: (xAxis: XAxisMode) => void;
  onToggleFutureHorizon: () => void;
  onToggleCyclePhaseShading: () => void;
  onToggleExtremeMarkers: () => void;
  onSelectTimeRange: (rangeId: Exclude<TimeRangePresetId, "custom">) => void;
  onChangeDateFrom: (date: ISODate) => void;
  onChangeDateTo: (date: ISODate) => void;
  onChangeSubPanel: (subPanel: SubPanelChoice) => void;
  onCopyShareLink: () => void;
  onToggleFullscreen: () => void;
  onResetDefaults: () => void;
}

export function OverlayControls({
  prefs,
  customized,
  isFullscreen,
  copiedLink,
  spotlightOverlay,
  activeSpotlightModel = null,
  onClearSpotlight,
  forceExpanded = false,
  onSelectPreset,
  onToggleOverlay,
  onSoloOverlay,
  onSpotlightOverlay,
  onChangeYAxis,
  onChangeXAxis,
  onToggleFutureHorizon,
  onToggleCyclePhaseShading,
  onToggleExtremeMarkers,
  onSelectTimeRange,
  onChangeDateFrom,
  onChangeDateTo,
  onChangeSubPanel,
  onCopyShareLink,
  onToggleFullscreen,
  onResetDefaults,
}: OverlayControlsProps) {
  const [mobileControlsOpen, setMobileControlsOpen] = useState(false);
  const expandedOnMobile = Boolean(forceExpanded) || mobileControlsOpen;
  const spotlightLabel = resolveSpotlightLabel(
    spotlightOverlay,
    activeSpotlightModel,
    prefs,
  );

  const handleOverlayClick = (
    e: MouseEvent<HTMLButtonElement>,
    key: ChartOverlayKey,
  ) => {
    if (e.altKey) {
      e.preventDefault();
      onSoloOverlay(key);
      return;
    }
    if (e.detail >= 2) {
      return;
    }
    onToggleOverlay(key);
  };

  return (
    <div
      className="flex flex-col gap-1.5 border-b p-2.5 sm:px-3.5 sm:py-2"
      style={{ borderColor: "var(--border-subtle)" }}
      data-testid="overlay-controls"
    >
      {/* Row 1: Presets + Power Actions */}
      <div className="order-1 flex flex-col gap-1.5 xl:flex-row xl:items-center xl:justify-between">
        <div
          className="flex flex-wrap items-center gap-1.5 sm:gap-1"
          role="group"
          aria-label="Chart presets"
        >
          {CHART_PRESETS.map((preset) => {
            const active = prefs.preset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => onSelectPreset(preset.id)}
                aria-pressed={active}
                aria-label={preset.label}
                data-active={active ? "true" : "false"}
                data-testid={`preset-${preset.id}`}
                title={preset.description}
                className="btc-btn min-h-[40px] rounded-lg px-2.5 py-1.5 text-xs font-medium sm:min-h-[26px] sm:px-2 sm:py-0.5"
              >
                <span className="2xl:hidden">{preset.shortLabel}</span>
                <span className="hidden 2xl:inline">{preset.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex min-h-[26px] shrink-0 flex-wrap items-center justify-between gap-1.5 sm:justify-end sm:gap-1">
          {!forceExpanded ? (
            <button
              type="button"
              onClick={() => setMobileControlsOpen((prev) => !prev)}
              aria-expanded={mobileControlsOpen}
              data-testid="customize-chart-toggle"
              className="btc-btn min-h-[40px] rounded-lg px-2.5 py-1.5 text-xs font-medium md:hidden sm:min-h-[26px] sm:py-0.5"
            >
              {mobileControlsOpen ? "Hide Controls" : "Customize Chart"}
            </button>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-1.5 sm:gap-1">
            {customized ? (
              <button
                type="button"
                onClick={onResetDefaults}
                className="font-mono-tabular inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors sm:min-h-[26px] sm:px-2 sm:py-0.5"
                style={{
                  backgroundColor: "var(--accent-brand-soft)",
                  borderColor: "var(--border-accent)",
                  color: "var(--accent-brand)",
                  cursor: "pointer",
                }}
                data-testid="customized-reset-indicator"
                title="Reset chart settings to Full Atlas defaults (Shortcut: R)"
              >
                <span>Customized</span>
                <span aria-hidden="true">·</span>
                <span className="underline underline-offset-2">Reset</span>
              </button>
            ) : null}

            <button
              type="button"
              onClick={onCopyShareLink}
              className={`${
                expandedOnMobile ? "inline-flex" : "hidden md:inline-flex"
              } btc-btn min-h-[40px] rounded-lg px-2.5 py-1.5 text-xs font-medium sm:min-h-[26px] sm:px-2 sm:py-0.5`}
              data-testid="copy-share-link"
              title="Copy a shareable URL encoding this exact chart view"
            >
              {copiedLink ? "Copied Link" : "Copy View Link"}
            </button>

            <button
              type="button"
              onClick={onToggleFullscreen}
              aria-pressed={isFullscreen}
              className="btc-btn font-mono-tabular min-h-[40px] rounded-lg px-2.5 py-1.5 text-xs font-medium sm:min-h-[26px] sm:px-2 sm:py-0.5"
              data-testid="fullscreen-toggle"
              title="Toggle Fullscreen Focus Mode (Shortcut: F)"
            >
              {isFullscreen ? (
                "Exit (Esc)"
              ) : (
                <>
                  Focus<span className="hidden md:inline"> (F)</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={onResetDefaults}
              className={`${
                expandedOnMobile ? "inline-flex" : "hidden md:inline-flex"
              } btc-btn font-mono-tabular min-h-[40px] rounded-lg px-2 py-1.5 text-xs font-medium sm:min-h-[26px] sm:py-0.5`}
              data-testid="reset-defaults-btn"
              title="Reset all chart settings to defaults (Shortcut: R)"
            >
              Reset<span className="hidden md:inline"> (R)</span>
            </button>
          </div>
        </div>
      </div>

      {/* Collapsible on < md: Axis Switches, Feature Toggles & 12 Overlay Pills */}
      <div
        className={
          expandedOnMobile
            ? "order-3 space-y-1.5 pt-0.5 md:order-2"
            : "order-3 hidden space-y-1.5 pt-0.5 md:order-2 md:block"
        }
      >
        {/* Row 2: Axis Switches + Feature Toggles */}
        <div className="flex flex-wrap items-center gap-2 text-xs sm:gap-1.5">
          {/* Y-Axis Switch */}
          <div
            className="btc-inset inline-flex items-center rounded-lg p-0.5"
            role="group"
            aria-label="Y-axis price scale"
          >
            <button
              type="button"
              onClick={() => onChangeYAxis("log")}
              aria-pressed={prefs.yAxis === "log"}
              data-testid="yaxis-log"
              className="min-h-[40px] rounded-md px-2 py-1 text-xs font-medium transition-colors sm:min-h-[26px] sm:py-0.5"
              style={{
                backgroundColor:
                  prefs.yAxis === "log" ? "var(--bg-elevated)" : "transparent",
                color:
                  prefs.yAxis === "log"
                    ? "var(--text-primary)"
                    : "var(--text-muted)",
                cursor: "pointer",
              }}
            >
              Log Price
            </button>
            <button
              type="button"
              onClick={() => onChangeYAxis("linear")}
              aria-pressed={prefs.yAxis === "linear"}
              data-testid="yaxis-linear"
              className="min-h-[40px] rounded-md px-2 py-1 text-xs font-medium transition-colors sm:min-h-[26px] sm:py-0.5"
              style={{
                backgroundColor:
                  prefs.yAxis === "linear"
                    ? "var(--bg-elevated)"
                    : "transparent",
                color:
                  prefs.yAxis === "linear"
                    ? "var(--text-primary)"
                    : "var(--text-muted)",
                cursor: "pointer",
              }}
            >
              Linear Price
            </button>
          </div>

          {/* X-Axis Switch */}
          <div
            className="btc-inset inline-flex items-center rounded-lg p-0.5"
            role="group"
            aria-label="X-axis mode"
          >
            <button
              type="button"
              onClick={() => onChangeXAxis("time")}
              aria-pressed={prefs.xAxis === "time"}
              data-testid="xaxis-time"
              className="min-h-[40px] rounded-md px-2 py-1 text-xs font-medium transition-colors sm:min-h-[26px] sm:py-0.5"
              style={{
                backgroundColor:
                  prefs.xAxis === "time"
                    ? "var(--bg-elevated)"
                    : "transparent",
                color:
                  prefs.xAxis === "time"
                    ? "var(--text-primary)"
                    : "var(--text-muted)",
                cursor: "pointer",
              }}
            >
              Calendar Time
            </button>
            <button
              type="button"
              onClick={() => onChangeXAxis("log-block-height")}
              aria-pressed={prefs.xAxis === "log-block-height"}
              data-testid="xaxis-block-height"
              className="min-h-[40px] rounded-md px-2 py-1 text-xs font-medium transition-colors sm:min-h-[26px] sm:py-0.5"
              style={{
                backgroundColor:
                  prefs.xAxis === "log-block-height"
                    ? "var(--bg-elevated)"
                    : "transparent",
                color:
                  prefs.xAxis === "log-block-height"
                    ? "var(--text-primary)"
                    : "var(--text-muted)",
                cursor: "pointer",
              }}
            >
              Log Block Height
            </button>
          </div>

          <span
            className="hidden h-4 w-px sm:inline-block"
            style={{ backgroundColor: "var(--border-subtle)" }}
            aria-hidden="true"
          />

          {/* Feature Toggles */}
          <button
            type="button"
            onClick={onToggleFutureHorizon}
            aria-pressed={prefs.futureHorizon}
            data-testid="toggle-future-horizon"
            className="btc-btn min-h-[40px] rounded-lg px-2.5 py-1 text-xs font-medium sm:min-h-[26px] sm:px-2 sm:py-0.5"
          >
            Future Horizon (to 2040)
          </button>
          <button
            type="button"
            onClick={onToggleCyclePhaseShading}
            aria-pressed={prefs.cyclePhaseShading}
            data-testid="toggle-cycle-phase"
            className="btc-btn min-h-[40px] rounded-lg px-2.5 py-1 text-xs font-medium sm:min-h-[26px] sm:px-2 sm:py-0.5"
          >
            Cycle Phase Shading
          </button>
          <button
            type="button"
            onClick={onToggleExtremeMarkers}
            aria-pressed={prefs.extremeMarkers}
            data-testid="toggle-extreme-markers"
            className="btc-btn min-h-[40px] rounded-lg px-2.5 py-1 text-xs font-medium sm:min-h-[26px] sm:px-2 sm:py-0.5"
          >
            Historical Extreme Markers
          </button>
        </div>

        {/* Row 3: Individual Overlay Toggle Pills (Hover spotlight · Alt/2x click solo) */}
        <div>
          <div className="mb-1 flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="font-mono-tabular text-[11px] uppercase tracking-wider"
                style={{ color: "var(--text-muted)" }}
              >
                Trend Lines &amp; Model Overlays
              </span>
              {spotlightLabel ? (
                <button
                  type="button"
                  onClick={() => {
                    onClearSpotlight?.();
                    onSpotlightOverlay(null);
                  }}
                  data-testid="clear-spotlight-btn"
                  className="font-mono-tabular inline-flex min-h-[28px] items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold transition-colors sm:min-h-[24px] sm:text-[10px]"
                  style={{
                    backgroundColor: "var(--accent-brand-soft)",
                    borderColor: "var(--border-accent)",
                    color: "var(--accent-brand)",
                    cursor: "pointer",
                  }}
                >
                  <span>Spotlight: {spotlightLabel}</span>
                  <span aria-hidden="true">×</span>
                </button>
              ) : null}
            </div>
            <span
              className="btc-hover-hint font-mono-tabular hidden text-[10px] md:inline"
              style={{ color: "var(--text-dim)" }}
            >
              Click toggle · Hover spotlight · Alt-click or double-click solo
            </span>
          </div>
          <div
            className="flex flex-wrap gap-1.5 sm:gap-1"
            role="group"
            aria-label="Chart overlays"
          >
            {OVERLAY_SPECS.map((spec) => {
              const enabled = prefs.visibleOverlays[spec.key];
              const soloed = isOverlaySoloed(prefs.visibleOverlays, spec.key);
              const isSpotlit = spotlightOverlay === spec.key;
              const swatchColor =
                prefs.theme === "dark" ? spec.colorDark : spec.colorLight;

              return (
                <button
                  key={spec.key}
                  type="button"
                  onClick={(e) => handleOverlayClick(e, spec.key)}
                  onDoubleClick={(e) => {
                    e.preventDefault();
                    onSoloOverlay(spec.key);
                  }}
                  onMouseEnter={() => {
                    if (enabled) onSpotlightOverlay(spec.key);
                  }}
                  onMouseLeave={() => {
                    if (spotlightOverlay === spec.key) {
                      onSpotlightOverlay(null);
                    }
                  }}
                  aria-pressed={enabled}
                  data-active={enabled ? "true" : "false"}
                  data-solo={soloed ? "true" : "false"}
                  data-testid={`overlay-pill-${spec.key}`}
                  title={`${spec.label}: ${spec.description} (Alt-click or double-click to solo)`}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-all sm:min-h-[26px] sm:gap-1 sm:px-2 sm:py-0.5"
                  style={{
                    backgroundColor: enabled
                      ? isSpotlit
                        ? "var(--bg-elevated)"
                        : "var(--bg-inset)"
                      : "transparent",
                    borderColor: enabled
                      ? isSpotlit || soloed
                        ? swatchColor
                        : "var(--border-strong)"
                      : "var(--border-subtle)",
                    color: enabled ? "var(--text-primary)" : "var(--text-muted)",
                    cursor: "pointer",
                  }}
                >
                  <span
                    className="inline-block h-2 w-2 rounded-full"
                    style={{
                      backgroundColor: swatchColor,
                      opacity: enabled ? 1 : 0.35,
                    }}
                    aria-hidden="true"
                  />
                  <span>{spec.shortLabel}</span>
                  {soloed ? (
                    <span
                      className="font-mono-tabular rounded px-1 text-[9px] uppercase"
                      style={{
                        backgroundColor: "var(--accent-brand-soft)",
                        color: "var(--accent-brand)",
                      }}
                    >
                      Solo
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Row 4: Time Range Bar (quick buttons always visible on < md) + Custom Dates & Sub-Panel */}
      <div className="order-2 flex flex-wrap items-center justify-between gap-1.5 pt-0.5 md:order-3 xl:flex-nowrap">
        {/* Time Range Quick Buttons + Custom From / To */}
        <div className="flex w-full flex-wrap items-center gap-1.5 md:w-auto xl:flex-nowrap">
          <div
            className="flex flex-wrap items-center gap-1"
            role="group"
            aria-label="Quick time range"
          >
            {TIME_RANGE_BUTTONS.map((btn) => {
              const active = prefs.timeRangePreset === btn.id;
              return (
                <button
                  key={btn.id}
                  type="button"
                  onClick={() => onSelectTimeRange(btn.id)}
                  aria-pressed={active}
                  data-testid={`range-${btn.id}`}
                  className="btc-btn font-mono-tabular min-h-[40px] rounded-md px-2 py-1 text-[11px] font-medium sm:min-h-[26px] sm:px-1.5 sm:py-0.5"
                >
                  {btn.label}
                </button>
              );
            })}
          </div>

          <div
            className={
              expandedOnMobile
                ? "grid w-full grid-cols-2 gap-2 text-xs sm:flex sm:w-auto sm:items-center sm:gap-1.5"
                : "hidden text-xs md:flex md:w-auto md:items-center md:gap-1.5"
            }
          >
            <label
              className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center"
              style={{ color: "var(--text-muted)" }}
            >
              <span className="font-mono-tabular text-[11px]">From</span>
              <input
                type="date"
                value={prefs.dateFrom}
                min={MIN_CHART_DATE}
                max={prefs.dateTo}
                onChange={(e) => {
                  if (e.target.value) onChangeDateFrom(e.target.value);
                }}
                data-testid="date-from-input"
                className="font-mono-tabular min-h-[40px] w-full min-w-0 rounded-md border px-1.5 py-0.5 text-[11px] sm:min-h-[26px] sm:w-auto sm:py-0"
                style={{
                  backgroundColor: "var(--bg-inset)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              />
            </label>
            <label
              className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center"
              style={{ color: "var(--text-muted)" }}
            >
              <span className="font-mono-tabular text-[11px]">To</span>
              <input
                type="date"
                value={prefs.dateTo}
                min={prefs.dateFrom}
                max={MAX_CHART_DATE}
                onChange={(e) => {
                  if (e.target.value) onChangeDateTo(e.target.value);
                }}
                data-testid="date-to-input"
                className="font-mono-tabular min-h-[40px] w-full min-w-0 rounded-md border px-1.5 py-0.5 text-[11px] sm:min-h-[26px] sm:w-auto sm:py-0"
                style={{
                  backgroundColor: "var(--bg-inset)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              />
            </label>
          </div>
        </div>

        {/* Synchronized Lower Sub-Panel Switcher */}
        <div
          className={
            expandedOnMobile
              ? "flex flex-wrap items-center gap-1 xl:flex-nowrap"
              : "hidden flex-wrap items-center gap-1 md:flex xl:flex-nowrap"
          }
          role="group"
          aria-label="Synchronized lower sub-panel"
        >
          <span
            className="font-mono-tabular mr-0.5 text-[11px] uppercase tracking-wider"
            style={{ color: "var(--text-dim)" }}
          >
            Sub-Panel:
          </span>
          {SUB_PANEL_OPTIONS.map((opt) => {
            const active = prefs.subPanel === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangeSubPanel(opt.id)}
                aria-pressed={active}
                data-testid={`subpanel-${opt.id}`}
                title={opt.label}
                className="btc-btn min-h-[40px] rounded-md px-2 py-1 text-[11px] font-medium sm:min-h-[26px] sm:px-1.5 sm:py-0.5"
              >
                {opt.shortLabel}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
