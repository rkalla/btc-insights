import { useCallback, useEffect, useState } from "react";
import { Header } from "../components/Header.tsx";
import { HeroSpectrum } from "../components/HeroSpectrum.tsx";
import { MasterChart } from "../components/MasterChart.tsx";
import {
  DEFAULT_PREFS,
  clonePrefs,
  parsePrefsFromHash,
  resolveInitialPrefs,
  savePrefsToStorage,
  updatePrefs,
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
    <div className="space-y-6" aria-busy="true" aria-label="Loading market data">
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

export function App() {
  const [prefs, setPrefs] = useState<UserPrefs>(() => {
    const hash = typeof window !== "undefined" ? window.location.hash : "";
    return resolveInitialPrefs(hash).prefs;
  });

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
    setPrefs((prev) => ({
      ...clonePrefs(DEFAULT_PREFS),
      theme: prev.theme,
    }));
  }, []);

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

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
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
              className="underline underline-offset-2"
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
            />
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
          <div className="flex flex-wrap items-center gap-4">
            <a
              href="/data/summary.json"
              className="no-underline hover:underline"
              style={{ color: "var(--text-muted)" }}
            >
              summary.json
            </a>
            <a
              href="/data/live.json"
              className="no-underline hover:underline"
              style={{ color: "var(--text-muted)" }}
            >
              live.json
            </a>
            <a
              href="/llms.txt"
              className="no-underline hover:underline"
              style={{ color: "var(--text-muted)" }}
            >
              llms.txt
            </a>
            <a
              href="/insights/"
              className="no-underline hover:underline"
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
