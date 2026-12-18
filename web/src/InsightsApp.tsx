import { useCallback, useEffect, useRef, useState } from "react";
import { Header } from "../components/Header.tsx";
import {
  PREFS_STORAGE_KEY,
  loadPrefsFromStorage,
  savePrefsPatchToStorage,
  updatePrefs,
  type UserPrefs,
} from "../lib/prefs.ts";
import { useTrafficData } from "../lib/useTrafficData.ts";
import { InsightsPage } from "../pages/InsightsPage.tsx";

export function InsightsApp() {
  const [prefs, setPrefs] = useState<UserPrefs>(() => loadPrefsFromStorage());
  const traffic = useTrafficData();

  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.classList.remove("dark", "light");
    document.documentElement.classList.add(prefs.theme);
  }, [prefs.theme]);

  const didMountRef = useRef(false);
  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true;
      return;
    }
    savePrefsPatchToStorage({ theme: prefs.theme });
  }, [prefs.theme]);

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

  return (
    <div
      className="min-h-screen"
      style={{
        backgroundColor: "var(--bg-canvas)",
        color: "var(--text-primary)",
      }}
    >
      <Header
        activeRoute="insights"
        theme={prefs.theme}
        onToggleTheme={handleToggleTheme}
        traffic={traffic.data}
        isRefreshing={traffic.isRefreshing}
        feedError={Boolean(traffic.error && !traffic.data)}
      />

      <InsightsPage theme={prefs.theme} trafficState={traffic} />

      <footer
        className="mt-8 border-t py-6"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div
          className="font-mono-tabular mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 text-xs sm:px-6"
          style={{ color: "var(--text-dim)" }}
        >
          <span>
            BTC Insights · Zero-PII public traffic analytics · Updated every 5
            min · Zero cookies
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
              href="/simulator/"
              className="inline-flex min-h-[28px] items-center py-1 no-underline hover:underline"
              style={{ color: "var(--text-muted)" }}
            >
              Simulator
            </a>
            <a
              href="/data/traffic.json"
              className="inline-flex min-h-[28px] items-center py-1 no-underline hover:underline"
              style={{ color: "var(--text-muted)" }}
            >
              traffic.json
            </a>
            <a
              href="/data/summary.json"
              className="inline-flex min-h-[28px] items-center py-1 no-underline hover:underline"
              style={{ color: "var(--text-muted)" }}
            >
              summary.json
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
