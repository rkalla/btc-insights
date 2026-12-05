import { useCallback, useEffect, useState } from "react";
import { Header } from "../components/Header.tsx";
import {
  loadPrefsFromStorage,
  savePrefsToStorage,
  updatePrefs,
  type UserPrefs,
} from "../lib/prefs.ts";
import { InsightsPage } from "../pages/InsightsPage.tsx";

export function InsightsApp() {
  const [prefs, setPrefs] = useState<UserPrefs>(() => loadPrefsFromStorage());

  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.classList.remove("dark", "light");
    document.documentElement.classList.add(prefs.theme);
  }, [prefs.theme]);

  useEffect(() => {
    savePrefsToStorage(prefs);
  }, [prefs]);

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
      />

      <InsightsPage theme={prefs.theme} />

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
          <div className="flex flex-wrap items-center gap-4">
            <a
              href="/"
              className="no-underline hover:underline"
              style={{ color: "var(--text-muted)" }}
            >
              Dashboard
            </a>
            <a
              href="/data/traffic.json"
              className="no-underline hover:underline"
              style={{ color: "var(--text-muted)" }}
            >
              traffic.json
            </a>
            <a
              href="/data/summary.json"
              className="no-underline hover:underline"
              style={{ color: "var(--text-muted)" }}
            >
              summary.json
            </a>
            <a
              href="/llms.txt"
              className="no-underline hover:underline"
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
