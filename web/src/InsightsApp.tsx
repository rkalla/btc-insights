import { useCallback, useEffect, useState } from "react";
import { Header } from "../components/Header.tsx";
import {
  loadPrefsFromStorage,
  savePrefsToStorage,
  updatePrefs,
  type UserPrefs,
} from "../lib/prefs.ts";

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

      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
        <section className="btc-card rounded-2xl p-6">
          <p
            className="font-mono-tabular text-xs uppercase tracking-wider"
            style={{ color: "var(--tone-emerald)" }}
          >
            Zero-PII Traffic Analytics
          </p>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight">
            Public Traffic Insights (/insights)
          </h1>
          <p
            className="mt-2 max-w-2xl text-sm"
            style={{ color: "var(--text-muted)" }}
          >
            Scaffold route for zero-PII 5-minute nginx log analytics backed by
            /data/traffic.json. Full visual analytics land in Slice 5.
          </p>
        </section>
      </main>
    </div>
  );
}
