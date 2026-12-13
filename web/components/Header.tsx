import { useEffect, useState } from "react";
import type { LiveDocument } from "../../shared/types.ts";
import {
  formatRelativeAge,
  formatUtcTime,
  isFeedStale,
} from "../lib/format.ts";
import type { ThemeMode } from "../lib/prefs.ts";

export interface HeaderProps {
  activeRoute: "dashboard" | "insights";
  theme: ThemeMode;
  onToggleTheme: () => void;
  live?: LiveDocument | null;
  isRefreshing?: boolean;
  nowMs?: number;
}

export function Header({
  activeRoute,
  theme,
  onToggleTheme,
  live = null,
  isRefreshing = false,
  nowMs: injectedNowMs,
}: HeaderProps) {
  const [clockMs, setClockMs] = useState<number>(() => injectedNowMs ?? Date.now());
  const nowMs = injectedNowMs ?? clockMs;

  useEffect(() => {
    if (injectedNowMs !== undefined) return;
    const tick = () => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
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

  const spotAsOf = live?.asOf.btcSpot ?? live?.generatedAt ?? null;
  const staleByAge = spotAsOf ? isFeedStale(spotAsOf, nowMs, 30) : false;
  const onchainDailyStale = live?.asOf.onchainDaily
    ? isFeedStale(live.asOf.onchainDaily, nowMs, 48 * 60)
    : false;
  const blockHeightStale = Boolean(live && live.blockHeight.stale);
  const goldStale = Boolean(live && live.gold.stale);
  const isStale = Boolean(
    live &&
      (live.spot.stale ||
        staleByAge ||
        blockHeightStale ||
        goldStale ||
        onchainDailyStale),
  );

  const staleReasons: string[] = [];
  if (live) {
    if (staleByAge) staleReasons.push("spot >30m");
    else if (live.spot.stale) staleReasons.push("spot");
    if (blockHeightStale) staleReasons.push("block height");
    if (goldStale) staleReasons.push("gold");
    if (onchainDailyStale) staleReasons.push("daily >48h");
  }

  const staleBadgeLabel = staleByAge
    ? "Stale >30m"
    : onchainDailyStale &&
        !live?.spot.stale &&
        !blockHeightStale &&
        !goldStale
      ? "Daily >48h"
      : "Stale";

  const statusTitle = live && spotAsOf
    ? `Spot as of ${spotAsOf} (${live.spot.source}) · Daily as of ${live.asOf.onchainDaily.slice(0, 10)} · Gold ${live.gold.sourceDate}${staleReasons.length > 0 ? ` · Stale: ${staleReasons.join(", ")}` : ""}`
    : undefined;

  return (
    <header
      className="sticky top-0 z-40 border-b backdrop-blur-md"
      style={{
        backgroundColor: "var(--bg-header)",
        borderColor: "var(--border-subtle)",
      }}
    >
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div className="flex items-center gap-6">
          <a
            href="/"
            className="flex items-center gap-2.5 text-sm font-semibold tracking-tight no-underline sm:text-base"
            style={{ color: "var(--text-primary)" }}
          >
            <span
              className="flex h-7 w-7 items-center justify-center rounded-lg border"
              style={{
                backgroundColor: "var(--accent-brand-soft)",
                borderColor: "var(--border-accent)",
              }}
              aria-hidden="true"
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 16 16"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
              >
                <path
                  d="M2 11.5L5.4 7.8L8.2 9.8L13.8 3.8"
                  stroke="var(--accent-brand)"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <circle cx="13.8" cy="3.8" r="1.7" fill="var(--accent-brand)" />
              </svg>
            </span>
            <span>BTC Insights</span>
          </a>

          <nav aria-label="Primary" className="flex items-center gap-1 text-sm">
            <a
              href="/"
              aria-current={activeRoute === "dashboard" ? "page" : undefined}
              className="rounded-md px-2.5 py-1.5 font-medium no-underline transition-colors"
              style={{
                color:
                  activeRoute === "dashboard"
                    ? "var(--text-primary)"
                    : "var(--text-muted)",
                backgroundColor:
                  activeRoute === "dashboard"
                    ? "var(--bg-hover)"
                    : "transparent",
              }}
            >
              Dashboard
            </a>
            <a
              href="/insights/"
              aria-current={activeRoute === "insights" ? "page" : undefined}
              className="rounded-md px-2.5 py-1.5 font-medium no-underline transition-colors"
              style={{
                color:
                  activeRoute === "insights"
                    ? "var(--text-primary)"
                    : "var(--text-muted)",
                backgroundColor:
                  activeRoute === "insights"
                    ? "var(--bg-hover)"
                    : "transparent",
              }}
            >
              Traffic
            </a>
          </nav>
        </div>

        <div className="flex items-center gap-2.5">
          {live && spotAsOf ? (
            <div
              className="font-mono-tabular flex items-center gap-2 rounded-full border px-2.5 py-1 text-xs"
              style={{
                backgroundColor: isStale
                  ? "var(--tone-amber-soft)"
                  : "var(--bg-inset)",
                borderColor: isStale
                  ? "var(--tone-amber)"
                  : "var(--border-subtle)",
                color: isStale ? "var(--tone-amber)" : "var(--text-secondary)",
              }}
              data-testid="live-status-pill"
              title={statusTitle}
            >
              <span
                className={`inline-block h-2 w-2 rounded-full ${
                  isStale ? "" : "animate-pulse-live"
                }`}
                style={{
                  backgroundColor: isStale
                    ? "var(--tone-amber)"
                    : "var(--tone-emerald)",
                }}
                aria-hidden="true"
              />
              <span className="hidden sm:inline">
                {isStale ? "Feed Stale" : isRefreshing ? "Syncing" : "Live"}
              </span>
              <span
                style={{
                  color: isStale
                    ? "var(--text-primary)"
                    : "var(--text-secondary)",
                }}
              >
                {formatUtcTime(spotAsOf)}
              </span>
              <span
                className="hidden md:inline"
                style={{
                  color: isStale
                    ? "var(--text-secondary)"
                    : "var(--text-muted)",
                }}
              >
                ({formatRelativeAge(spotAsOf, nowMs)})
              </span>
              {isStale ? (
                <span
                  className="rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide"
                  style={{
                    backgroundColor: "var(--tone-amber)",
                    color: "var(--bg-canvas)",
                  }}
                  data-testid="stale-badge"
                >
                  {staleBadgeLabel}
                </span>
              ) : null}
            </div>
          ) : (
            <div
              className="font-mono-tabular flex items-center gap-2 rounded-full border px-2.5 py-1 text-xs"
              style={{
                backgroundColor: "var(--bg-inset)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-muted)",
              }}
            >
              <span
                className="inline-block h-2 w-2 rounded-full"
                style={{ backgroundColor: "var(--text-dim)" }}
                aria-hidden="true"
              />
              <span>Static Feed</span>
            </div>
          )}

          <button
            type="button"
            onClick={onToggleTheme}
            className="btc-btn rounded-lg px-2.5 py-1.5 text-xs font-medium"
            aria-label={
              theme === "dark" ? "Switch to light mode" : "Switch to dark mode"
            }
            aria-pressed={theme === "light"}
            data-testid="theme-toggle"
          >
            {theme === "dark" ? (
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
              </svg>
            ) : (
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
              </svg>
            )}
            <span className="hidden sm:inline">
              {theme === "dark" ? "Light" : "Dark"}
            </span>
          </button>
        </div>
      </div>
    </header>
  );
}
