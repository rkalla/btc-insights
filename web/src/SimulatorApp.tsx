import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BacktestLab,
  computeLiveCustomComposite,
} from "../components/BacktestLab.tsx";
import { Header } from "../components/Header.tsx";
import { PersonalDrawer } from "../components/PersonalDrawer.tsx";
import {
  DEFAULT_SIGNAL_WEIGHTS,
  PREFS_STORAGE_KEY,
  hasCustomSignalWeights,
  loadPrefsFromStorage,
  savePrefsPatchToStorage,
  updatePrefs,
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

function SimulatorSkeleton() {
  return (
    <div
      className="space-y-6"
      role="status"
      aria-busy="true"
      aria-label="Loading simulator data"
    >
      <div className="btc-card h-[460px] animate-pulse rounded-2xl p-6">
        <div
          className="h-5 w-56 rounded"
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
              className="h-20 rounded-xl"
              style={{ backgroundColor: "var(--bg-elevated)" }}
            />
          ))}
        </div>
      </div>
      <div
        className="btc-card h-24 animate-pulse rounded-2xl p-6"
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

export function SimulatorApp() {
  const [prefs, setPrefs] = useState<UserPrefs>(() => loadPrefsFromStorage());
  const [simulatorWeeklyUsd, setSimulatorWeeklyUsd] = useState<number>(100);
  const [sizingSyncRequest, setSizingSyncRequest] =
    useState<SizingSyncRequest | null>(null);

  const { history, models, live, loading, error, pollError, isRefreshing, refresh } =
    useMarketData();

  useEffect(() => {
    applyThemeToDocument(prefs.theme);
  }, [prefs.theme]);

  const didMountRef = useRef(false);
  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true;
      return;
    }
    savePrefsPatchToStorage({
      theme: prefs.theme,
      customSignalWeights: prefs.customSignalWeights,
    });
  }, [prefs.theme, prefs.customSignalWeights]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleStorage = (e: StorageEvent) => {
      if (e.key !== null && e.key !== PREFS_STORAGE_KEY) return;
      setPrefs(loadPrefsFromStorage());
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);

  const handleToggleTheme = useCallback(() => {
    setPrefs((prev) =>
      updatePrefs(prev, { theme: prev.theme === "dark" ? "light" : "dark" }),
    );
  }, []);

  const scrollToPersonalDrawer = useCallback(() => {
    if (typeof document === "undefined") return;
    const run = () => {
      const el =
        document.getElementById("personal-drawer-wrapper") ??
        document.getElementById("personal-drawer");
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
  }, []);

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
        activeRoute="simulator"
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
          <SimulatorSkeleton />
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
            BTC Insights · 100% client-side Strategy Simulator · Zero cookies ·
            Zero third-party scripts
          </span>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <a
              href="/"
              className="inline-flex min-h-[28px] items-center py-1 no-underline hover:underline"
              style={{ color: "var(--text-muted)" }}
            >
              Dashboard
            </a>
            <a
              href="/insights/"
              className="inline-flex min-h-[28px] items-center py-1 no-underline hover:underline"
              style={{ color: "var(--text-muted)" }}
            >
              Traffic
            </a>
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
          </div>
        </div>
      </footer>
    </div>
  );
}
