import { useCallback, useEffect, useMemo, useState } from "react";
import type { AllModelId } from "../../shared/types.ts";
import {
  BacktestLab,
  computeLiveCustomComposite,
} from "../components/BacktestLab.tsx";
import { Header } from "../components/Header.tsx";
import { HeroSpectrum } from "../components/HeroSpectrum.tsx";
import { MasterChart } from "../components/MasterChart.tsx";
import { PersonalDrawer } from "../components/PersonalDrawer.tsx";
import { SignalGrid } from "../components/SignalGrid.tsx";
import { VolatilityLab } from "../components/VolatilityLab.tsx";
import {
  DEFAULT_PREFS,
  DEFAULT_SIGNAL_WEIGHTS,
  applyPreset,
  clonePrefs,
  hasCustomSignalWeights,
  parsePrefsFromHash,
  resolveInitialPrefs,
  savePrefsToStorage,
  updatePrefs,
  type ChartOverlayKey,
  type SignalWeightsMap,
  type ThemeMode,
  type UserPrefs,
} from "../lib/prefs.ts";
import { useMarketData } from "../lib/useMarketData.ts";

function applyThemeToDocument(theme: ThemeMode): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.classList.remove("dark", "light");
  root.classList.add(theme);
}

function clearLocationHash(): void {
  if (typeof window === "undefined" || !window.location.hash) return;
  if (!parsePrefsFromHash(window.location.hash).hasChartConfig) return;
  try {
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${window.location.search}`,
    );
  } catch {
    // Ignore restricted history API contexts.
  }
}

function DashboardSkeleton() {
  return (
    <div
      className="space-y-6"
      role="status"
      aria-busy="true"
      aria-label="Loading market data"
    >
      <div className="btc-card h-72 animate-pulse rounded-2xl p-6">
        <div
          className="h-5 w-48 rounded"
          style={{ backgroundColor: "var(--bg-elevated)" }}
        />
        <div
          className="mt-4 h-24 w-full rounded-xl"
          style={{ backgroundColor: "var(--bg-elevated)" }}
        />
        <div className="mt-4 grid gap-3 sm:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-16 rounded-xl"
              style={{ backgroundColor: "var(--bg-elevated)" }}
            />
          ))}
        </div>
      </div>
      <div
        className="btc-card h-[580px] animate-pulse rounded-2xl p-6"
        style={{ backgroundColor: "var(--bg-surface)" }}
      />
    </div>
  );
}

export interface SizingSyncRequest {
  id: number;
  weeklyUsd: number;
  activateCustomScore: boolean;
}

export function App() {
  const [prefs, setPrefs] = useState<UserPrefs>(() => {
    const hash = typeof window !== "undefined" ? window.location.hash : "";
    return resolveInitialPrefs(hash).prefs;
  });
  const [spotlightOverlay, setSpotlightOverlay] =
    useState<ChartOverlayKey | null>(null);
  const [activeSpotlightModel, setActiveSpotlightModel] =
    useState<AllModelId | null>(null);
  const [simulatorWeeklyUsd, setSimulatorWeeklyUsd] = useState<number>(100);
  const [sizingSyncRequest, setSizingSyncRequest] =
    useState<SizingSyncRequest | null>(null);

  const { history, models, live, loading, error, pollError, isRefreshing, refresh } =
    useMarketData();

  // Apply dark/light theme class to <html>
  useEffect(() => {
    applyThemeToDocument(prefs.theme);
  }, [prefs.theme]);

  // Persist user preferences automatically to localStorage
  useEffect(() => {
    savePrefsToStorage(prefs);
  }, [prefs]);

  // Support browser navigation across shareable URL hashes
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleHashChange = () => {
      const resolved = resolveInitialPrefs(window.location.hash);
      if (resolved.fromHash) {
        setPrefs(resolved.prefs);
      }
    };
    window.addEventListener("hashchange", handleHashChange);
    return () => window.removeEventListener("hashchange", handleHashChange);
  }, []);

  useEffect(() => {
    if (activeSpotlightModel === "btc-gold" && prefs.subPanel !== "btc-gold") {
      setActiveSpotlightModel(null);
    }
    if (
      (activeSpotlightModel === "macro-liquidity" ||
        activeSpotlightModel === "derivatives-funding") &&
      prefs.subPanel !== "composite"
    ) {
      setActiveSpotlightModel(null);
    }
  }, [activeSpotlightModel, prefs.subPanel]);

  const handleToggleTheme = useCallback(() => {
    setPrefs((prev) =>
      updatePrefs(prev, { theme: prev.theme === "dark" ? "light" : "dark" }),
    );
  }, []);

  const handleChangePrefs = useCallback(
    (next: UserPrefs | ((prev: UserPrefs) => UserPrefs)) => {
      clearLocationHash();
      setPrefs((prev) => (typeof next === "function" ? next(prev) : next));
    },
    [],
  );

  const handleResetPrefs = useCallback(() => {
    clearLocationHash();
    setSpotlightOverlay(null);
    setActiveSpotlightModel(null);
    setPrefs((prev) => ({
      ...clonePrefs(DEFAULT_PREFS),
      theme: prev.theme,
      customSignalWeights: { ...prev.customSignalWeights },
    }));
  }, []);

  const scrollToElementAfterCommit = useCallback(
    (resolveTarget: () => HTMLElement | null) => {
      if (typeof document === "undefined") return;
      const run = () => {
        const el = resolveTarget();
        if (!el || typeof el.scrollIntoView !== "function") return;
        const reduced =
          typeof window !== "undefined" &&
          window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        el.scrollIntoView({
          behavior: reduced ? "auto" : "smooth",
          block: "start",
        });
      };
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          run();
        });
      } else {
        run();
      }
    },
    [],
  );

  const scrollToMasterChart = useCallback(() => {
    scrollToElementAfterCommit(() => {
      const isMobileViewport =
        typeof window !== "undefined" && window.innerWidth < 768;
      return isMobileViewport
        ? (document.getElementById("master-chart-hud") ??
            document.getElementById("master-chart"))
        : document.getElementById("master-chart");
    });
  }, [scrollToElementAfterCommit]);

  const scrollToPersonalDrawer = useCallback(() => {
    scrollToElementAfterCommit(
      () =>
        document.getElementById("personal-drawer-wrapper") ??
        document.getElementById("personal-drawer"),
    );
  }, [scrollToElementAfterCommit]);

  const handleClearSpotlight = useCallback(() => {
    setSpotlightOverlay(null);
    setActiveSpotlightModel(null);
  }, []);

  const handleSpotlightOverlayChange = useCallback(
    (key: ChartOverlayKey | null) => {
      setSpotlightOverlay(key);
      if (key === null) {
        setActiveSpotlightModel(null);
      }
    },
    [],
  );

  const handleSpotlightModel = useCallback(
    (modelId: AllModelId) => {
      clearLocationHash();
      setActiveSpotlightModel(modelId);

      const overlayByModel: Readonly<Record<AllModelId, ChartOverlayKey | null>> =
        {
          "power-law": "powerLaw",
          "onchain-mvrv": "realizedPrice",
          "technical-sma": "sma200w",
          "macro-liquidity": null,
          "derivatives-funding": null,
          "cycle-lows": "cycleLows",
          "log-log-peaks": "logLogPeaks",
          "btc-gold": null,
          "cycle-phase": "cowenMilestones",
          "linear-channel": "linearChannel",
          "vol-corridor": "volCorridor",
        };
      const targetOverlay = overlayByModel[modelId];

      setPrefs((prev) => {
        const nextOverlays = { ...prev.visibleOverlays };
        const patch: Partial<Omit<UserPrefs, "version" | "preset">> = {
          visibleOverlays: nextOverlays,
        };

        switch (modelId) {
          case "power-law":
            nextOverlays.powerLaw = true;
            break;
          case "onchain-mvrv":
            nextOverlays.realizedPrice = true;
            patch.subPanel = "mvrv";
            break;
          case "technical-sma":
            nextOverlays.sma200w = true;
            nextOverlays.sma200d = true;
            break;
          case "macro-liquidity":
          case "derivatives-funding":
            patch.subPanel = "composite";
            break;
          case "cycle-lows":
            nextOverlays.cycleLows = true;
            break;
          case "log-log-peaks":
            nextOverlays.logLogPeaks = true;
            break;
          case "btc-gold":
            patch.subPanel = "btc-gold";
            break;
          case "cycle-phase":
            nextOverlays.cowenMilestones = true;
            patch.cyclePhaseShading = true;
            break;
          case "linear-channel":
            nextOverlays.linearChannel = true;
            break;
          case "vol-corridor":
            nextOverlays.volCorridor = true;
            patch.yAxis = "log";
            patch.futureHorizon = true;
            patch.subPanel = "volatility";
            if (prev.dateTo < "2038-12-31") {
              patch.dateTo = "2040-12-31";
              patch.timeRangePreset = "custom";
            }
            break;
        }
        return updatePrefs(prev, patch);
      });

      setSpotlightOverlay(targetOverlay);
      scrollToMasterChart();
    },
    [scrollToMasterChart],
  );

  const handleOpenProjectionsPreset = useCallback(() => {
    clearLocationHash();
    setSpotlightOverlay(null);
    setActiveSpotlightModel(null);
    setPrefs((prev) => applyPreset(prev, "projections-vol"));
    scrollToMasterChart();
  }, [scrollToMasterChart]);

  const handleChangeCustomWeights = useCallback((next: SignalWeightsMap) => {
    setPrefs((prev) => updatePrefs(prev, { customSignalWeights: next }));
  }, []);

  const handleResetCustomWeights = useCallback(() => {
    setPrefs((prev) =>
      updatePrefs(prev, {
        customSignalWeights: { ...DEFAULT_SIGNAL_WEIGHTS },
      }),
    );
  }, []);

  const customCompositeScore = useMemo(() => {
    if (!live || !hasCustomSignalWeights(prefs.customSignalWeights)) {
      return null;
    }
    return computeLiveCustomComposite(live, prefs.customSignalWeights).score;
  }, [live, prefs.customSignalWeights]);

  const handleChangeSimulatorWeeklyUsd = useCallback(
    (nextWeeklyUsd: number) => {
      if (!Number.isFinite(nextWeeklyUsd)) return;
      const clamped = Math.min(100_000, Math.max(1, Math.round(nextWeeklyUsd)));
      setSimulatorWeeklyUsd(clamped);
    },
    [],
  );

  const handleUseInSizingCalculator = useCallback(
    ({
      weeklyUsd,
      useCustomScore,
    }: {
      weeklyUsd: number;
      useCustomScore: boolean;
    }) => {
      const sanitizedWeeklyUsd = Number.isFinite(weeklyUsd)
        ? Math.min(100_000, Math.max(1, Math.round(weeklyUsd)))
        : 100;
      handleChangeSimulatorWeeklyUsd(sanitizedWeeklyUsd);
      setSizingSyncRequest((prev) => ({
        id: (prev?.id ?? 0) + 1,
        weeklyUsd: sanitizedWeeklyUsd,
        activateCustomScore: useCustomScore,
      }));
      scrollToPersonalDrawer();
    },
    [handleChangeSimulatorWeeklyUsd, scrollToPersonalDrawer],
  );

  return (
    <div
      className="min-h-screen"
      style={{
        backgroundColor: "var(--bg-canvas)",
        color: "var(--text-primary)",
      }}
    >
      <Header
        activeRoute="dashboard"
        theme={prefs.theme}
        onToggleTheme={handleToggleTheme}
        live={live}
        isRefreshing={isRefreshing}
      />

      <main className="mx-auto max-w-7xl space-y-3 px-4 py-3 sm:space-y-4 sm:px-6 sm:py-3.5">
        {pollError && live ? (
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
              Live poll delayed ({pollError}). Showing last verified snapshot.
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

        {loading && (!history || !models || !live) ? (
          <DashboardSkeleton />
        ) : error && (!history || !models || !live) ? (
          <section
            role="alert"
            className="btc-card rounded-2xl p-6"
            data-testid="market-data-error"
          >
            <p
              className="font-mono-tabular text-xs font-semibold uppercase tracking-wider"
              style={{ color: "var(--tone-rose)" }}
            >
              Market Data Unavailable
            </p>
            <h1 className="mt-1.5 text-lg font-semibold">
              Unable to load static market feeds
            </h1>
            <p
              className="mt-1.5 text-sm"
              style={{ color: "var(--text-muted)" }}
            >
              {error}
            </p>
            <button
              type="button"
              onClick={() => void refresh()}
              className="btc-btn mt-4 rounded-lg px-3.5 py-2 text-xs font-medium"
            >
              Retry Feed Load
            </button>
          </section>
        ) : history && models && live ? (
          <>
            <HeroSpectrum live={live} />
            <MasterChart
              history={history}
              models={models}
              live={live}
              prefs={prefs}
              onChangePrefs={handleChangePrefs}
              onResetPrefs={handleResetPrefs}
              spotlightOverlay={spotlightOverlay}
              onSpotlightOverlayChange={handleSpotlightOverlayChange}
              activeSpotlightModel={activeSpotlightModel}
              onClearSpotlight={handleClearSpotlight}
            />
            <SignalGrid
              history={history}
              models={models}
              live={live}
              activeSpotlightModel={activeSpotlightModel}
              onSpotlightModel={handleSpotlightModel}
            />
            <VolatilityLab
              history={history}
              models={models}
              theme={prefs.theme}
              onOpenProjectionsPreset={handleOpenProjectionsPreset}
            />
            <BacktestLab
              history={history}
              models={models}
              live={live}
              theme={prefs.theme}
              customWeights={prefs.customSignalWeights}
              onChangeCustomWeights={handleChangeCustomWeights}
              onResetCustomWeights={handleResetCustomWeights}
              weeklyUsd={simulatorWeeklyUsd}
              onChangeWeeklyUsd={handleChangeSimulatorWeeklyUsd}
              onUseInSizingCalculator={handleUseInSizingCalculator}
            />
            <div
              id="personal-drawer-wrapper"
              className="scroll-mt-16 sm:scroll-mt-20"
            >
              <PersonalDrawer
                live={live}
                customCompositeScore={customCompositeScore}
                simulatorWeeklyUsd={simulatorWeeklyUsd}
                onSyncSimulatorWeeklyUsd={handleChangeSimulatorWeeklyUsd}
                externalSyncRequest={sizingSyncRequest}
              />
            </div>
          </>
        ) : null}
      </main>

      <footer
        className="mt-8 border-t py-6"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div
          className="font-mono-tabular mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 text-xs sm:px-6"
          style={{ color: "var(--text-dim)" }}
        >
          <span>
            BTC Insights · Quantitative market intelligence · Zero cookies · Zero
            third-party scripts
          </span>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <a
              href="/data/summary.json"
              className="inline-flex min-h-[28px] items-center py-1 no-underline hover:underline"
              style={{ color: "var(--text-muted)" }}
            >
              summary.json
            </a>
            <a
              href="/data/live.json"
              className="inline-flex min-h-[28px] items-center py-1 no-underline hover:underline"
              style={{ color: "var(--text-muted)" }}
            >
              live.json
            </a>
            <a
              href="/llms.txt"
              className="inline-flex min-h-[28px] items-center py-1 no-underline hover:underline"
              style={{ color: "var(--text-muted)" }}
            >
              llms.txt
            </a>
            <a
              href="/insights/"
              className="inline-flex min-h-[28px] items-center py-1 no-underline hover:underline"
              style={{ color: "var(--text-muted)" }}
            >
              Traffic
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
