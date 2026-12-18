import { useEffect, useState } from "react";
import type { LiveDocument, TrafficDocument } from "../../shared/types.ts";
import {
  formatRelativeAge,
  formatUtcTime,
  isFeedStale,
} from "../lib/format.ts";
import type { ThemeMode } from "../lib/prefs.ts";

const GITHUB_REPO_URL = "https://github.com/rkalla/btc-insights";

export interface HeaderProps {
  activeRoute: "dashboard" | "simulator" | "insights";
  theme: ThemeMode;
  onToggleTheme: () => void;
  live?: LiveDocument | null;
  traffic?: TrafficDocument | null;
  feedError?: boolean;
  isRefreshing?: boolean;
  nowMs?: number;
}

export function Header({
  activeRoute,
  theme,
  onToggleTheme,
  live = null,
  traffic = null,
  feedError = false,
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

  const trafficAsOf = traffic?.generatedAt ?? null;
  const trafficStale = trafficAsOf ? isFeedStale(trafficAsOf, nowMs, 30) : false;
  const trafficTitle = trafficAsOf
    ? `Traffic rollup as of ${trafficAsOf} (5-min zero-PII nginx rollup)${trafficStale ? " · Stale: rollup >30m" : ""}`
    : undefined;

  return (
    <header
      className="sticky top-0 z-40 border-b backdrop-blur-md"
      style={{
        backgroundColor: "var(--bg-header)",
        borderColor: "var(--border-subtle)",
      }}
    >
      <div className="mx-auto flex max-w-7xl flex-nowrap items-center justify-between gap-1 px-2 py-2 sm:gap-3 sm:px-6 sm:py-2.5">
        <div className="flex min-w-0 items-center gap-0.5 sm:gap-6">
          <a
            href="/"
            className="inline-flex min-h-[32px] min-w-[32px] items-center justify-center gap-1 whitespace-nowrap text-[11px] font-semibold tracking-tight no-underline sm:min-h-[36px] sm:justify-start sm:gap-2.5 sm:text-base"
            style={{ color: "var(--text-primary)" }}
          >
            <span
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded-lg border sm:h-7 sm:w-7"
              style={{
                backgroundColor: "var(--accent-brand-soft)",
                borderColor: "var(--border-accent)",
              }}
              aria-hidden="true"
            >
              <svg
                className="h-3.5 w-3.5 sm:h-4 sm:w-4"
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
            <span className="sr-only sm:not-sr-only">BTC Insights</span>
          </a>

          <nav aria-label="Primary" className="flex items-center gap-0 sm:gap-1">
            <a
              href="/"
              aria-current={activeRoute === "dashboard" ? "page" : undefined}
              className="inline-flex min-h-[32px] items-center whitespace-nowrap rounded-md px-1 py-1 text-[10.5px] font-medium no-underline transition-colors sm:min-h-[36px] sm:px-2.5 sm:py-1.5 sm:text-sm"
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
              href="/simulator/"
              aria-current={activeRoute === "simulator" ? "page" : undefined}
              className="inline-flex min-h-[32px] items-center whitespace-nowrap rounded-md px-1 py-1 text-[10.5px] font-medium no-underline transition-colors sm:min-h-[36px] sm:px-2.5 sm:py-1.5 sm:text-sm"
              style={{
                color:
                  activeRoute === "simulator"
                    ? "var(--text-primary)"
                    : "var(--text-muted)",
                backgroundColor:
                  activeRoute === "simulator"
                    ? "var(--bg-hover)"
                    : "transparent",
              }}
            >
              Simulator
            </a>
            <a
              href="/insights/"
              aria-current={activeRoute === "insights" ? "page" : undefined}
              className="inline-flex min-h-[32px] items-center whitespace-nowrap rounded-md px-1 py-1 text-[10.5px] font-medium no-underline transition-colors sm:min-h-[36px] sm:px-2.5 sm:py-1.5 sm:text-sm"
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

        <div className="flex shrink-0 items-center gap-1 sm:gap-2.5">
          {live && spotAsOf ? (
            <div
              className="font-mono-tabular flex items-center gap-1 whitespace-nowrap rounded-full border px-1.5 py-1 text-[10px] sm:gap-2 sm:px-2.5 sm:text-xs"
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
                className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full sm:h-2 sm:w-2 ${
                  isStale ? "" : "animate-pulse-live"
                }`}
                style={{
                  backgroundColor: isStale
                    ? "var(--tone-amber)"
                    : "var(--tone-emerald)",
                }}
                aria-hidden="true"
              />
              {!isStale ? (
                <span className="sm:hidden">
                  {isRefreshing ? "Sync" : "Live"}
                </span>
              ) : null}
              <span className="hidden sm:inline">
                {isStale ? "Feed Stale" : isRefreshing ? "Syncing" : "Live"}
              </span>
              <span
                className="hidden sm:inline"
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
                  className="rounded px-1 py-0.5 text-[9px] font-semibold uppercase tracking-wide sm:px-1.5 sm:text-[10px]"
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
          ) : activeRoute === "insights" ? (
            traffic && trafficAsOf ? (
              <div
                className="font-mono-tabular flex items-center gap-1 whitespace-nowrap rounded-full border px-1.5 py-1 text-[10px] sm:gap-2 sm:px-2.5 sm:text-xs"
                style={{
                  backgroundColor: trafficStale
                    ? "var(--tone-amber-soft)"
                    : "var(--bg-inset)",
                  borderColor: trafficStale
                    ? "var(--tone-amber)"
                    : "var(--border-subtle)",
                  color: trafficStale
                    ? "var(--tone-amber)"
                    : "var(--text-secondary)",
                }}
                data-testid="live-status-pill"
                title={trafficTitle}
              >
                <span
                  className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full sm:h-2 sm:w-2 ${
                    trafficStale ? "" : "animate-pulse-live"
                  }`}
                  style={{
                    backgroundColor: trafficStale
                      ? "var(--tone-amber)"
                      : "var(--tone-emerald)",
                  }}
                  aria-hidden="true"
                />
                {!trafficStale ? (
                  <span className="sm:hidden">
                    {isRefreshing ? "Sync" : "Live"}
                  </span>
                ) : null}
                <span className="hidden sm:inline">
                  {trafficStale ? "Feed Stale" : isRefreshing ? "Syncing" : "Live · 5m"}
                </span>
                <span
                  className="hidden sm:inline"
                  style={{
                    color: trafficStale
                      ? "var(--text-primary)"
                      : "var(--text-secondary)",
                  }}
                >
                  {formatUtcTime(trafficAsOf)}
                </span>
                <span
                  className="hidden md:inline"
                  style={{
                    color: trafficStale
                      ? "var(--text-secondary)"
                      : "var(--text-muted)",
                  }}
                >
                  ({formatRelativeAge(trafficAsOf, nowMs)})
                </span>
                {trafficStale ? (
                  <span
                    className="rounded px-1 py-0.5 text-[9px] font-semibold uppercase tracking-wide sm:px-1.5 sm:text-[10px]"
                    style={{
                      backgroundColor: "var(--tone-amber)",
                      color: "var(--bg-canvas)",
                    }}
                    data-testid="stale-badge"
                  >
                    Stale &gt;30m
                  </span>
                ) : null}
              </div>
            ) : feedError ? (
              <div
                className="font-mono-tabular flex items-center gap-1 whitespace-nowrap rounded-full border px-1.5 py-1 text-[10px] sm:gap-2 sm:px-2.5 sm:text-xs"
                style={{
                  backgroundColor: "var(--tone-rose-soft)",
                  borderColor: "var(--tone-rose)",
                  color: "var(--tone-rose)",
                }}
                data-testid="live-status-pill"
              >
                <span
                  className="inline-block h-1.5 w-1.5 shrink-0 rounded-full sm:h-2 sm:w-2"
                  style={{ backgroundColor: "var(--tone-rose)" }}
                  aria-hidden="true"
                />
                <span>Feed Offline</span>
              </div>
            ) : (
              <div
                className="font-mono-tabular flex items-center gap-1 whitespace-nowrap rounded-full border px-1.5 py-1 text-[10px] sm:gap-2 sm:px-2.5 sm:text-xs"
                style={{
                  backgroundColor: "var(--bg-inset)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-secondary)",
                }}
                data-testid="live-status-pill"
              >
                <span
                  className="inline-block h-1.5 w-1.5 shrink-0 rounded-full sm:h-2 sm:w-2 animate-pulse-live"
                  style={{ backgroundColor: "var(--tone-emerald)" }}
                  aria-hidden="true"
                />
                <span>5m Rollup</span>
              </div>
            )
          ) : (
            <div
              className="font-mono-tabular flex items-center gap-1 whitespace-nowrap rounded-full border px-1.5 py-1 text-[10px] sm:gap-2 sm:px-2.5 sm:text-xs"
              style={{
                backgroundColor: "var(--bg-inset)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-muted)",
              }}
            >
              <span
                className="inline-block h-1.5 w-1.5 shrink-0 rounded-full sm:h-2 sm:w-2"
                style={{ backgroundColor: "var(--text-dim)" }}
                aria-hidden="true"
              />
              <span>Static Feed</span>
            </div>
          )}

          <button
            type="button"
            onClick={onToggleTheme}
            className="btc-btn min-h-[32px] min-w-[32px] rounded-lg p-1.5 text-xs font-medium sm:min-h-[36px] sm:min-w-[36px] sm:px-2.5 sm:py-1.5"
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

          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="btc-btn min-h-[32px] min-w-[32px] rounded-lg p-1.5 no-underline sm:min-h-[36px] sm:min-w-[36px] sm:p-2"
            aria-label="View BTC Insights on GitHub"
            title="View BTC Insights on GitHub"
            data-testid="github-repo-link"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
            </svg>
          </a>
        </div>
      </div>
    </header>
  );
}
