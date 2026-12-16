import { useCallback, useEffect, useRef, useState } from "react";
import {
  decodeHistoryDocument,
  isValidWireHistoryDocument,
} from "../../shared/history.ts";
import type {
  HistoryDocument,
  ISODate,
  ISOTimestamp,
  LiveDocument,
  ModelsDocument,
  WireHistoryDocument,
} from "../../shared/types.ts";

export const LIVE_POLL_INTERVAL_MS = 60_000;
export const MARKET_FEED_SCHEMA_VERSION = 3;
export const HISTORY_FEED_URL = `/data/history.json?v=${MARKET_FEED_SCHEMA_VERSION}`;
export const MODELS_FEED_URL = `/data/models.json?v=${MARKET_FEED_SCHEMA_VERSION}`;
export const LIVE_FEED_URL = `/data/live.json?v=${MARKET_FEED_SCHEMA_VERSION}`;

export interface MarketDataState {
  history: HistoryDocument | null;
  models: ModelsDocument | null;
  live: LiveDocument | null;
  loading: boolean;
  liveLoading: boolean;
  dailyLoading: boolean;
  error: string | null;
  liveError: string | null;
  dailyError: string | null;
  pollError: string | null;
  lastPollAt: number | null;
  isRefreshing: boolean;
  refresh: () => Promise<void>;
}

export function isValidHistoryDocument(doc: unknown): doc is WireHistoryDocument {
  return isValidWireHistoryDocument(doc);
}

function parseHistoryDocument(raw: WireHistoryDocument): HistoryDocument {
  const decoded = decodeHistoryDocument(raw);
  if (!decoded) {
    throw new Error("Malformed /data/history.json");
  }
  return decoded;
}

export function isValidModelsDocument(doc: unknown): doc is ModelsDocument {
  if (!doc || typeof doc !== "object") return false;
  const d = doc as Partial<ModelsDocument>;
  const mf = d.minerFloor as Partial<ModelsDocument["minerFloor"]> | undefined;
  return (
    d.schemaVersion === MARKET_FEED_SCHEMA_VERSION &&
    Array.isArray(d.projections2027To2040) &&
    Array.isArray(d.cowenRoadmap) &&
    Boolean(
      mf &&
        typeof mf === "object" &&
        mf.assumptions &&
        typeof mf.assumptions === "object" &&
        mf.latest &&
        typeof mf.latest === "object" &&
        mf.floorStats &&
        typeof mf.floorStats === "object" &&
        mf.puellStats &&
        typeof mf.puellStats === "object" &&
        mf.puellStats.below050x &&
        typeof mf.puellStats.below050x === "object",
    )
  );
}

export function isValidLiveDocument(doc: unknown): doc is LiveDocument {
  if (!doc || typeof doc !== "object") return false;
  const d = doc as Partial<LiveDocument>;
  return (
    d.schemaVersion === MARKET_FEED_SCHEMA_VERSION &&
    typeof d.spot?.priceUsd === "number" &&
    typeof d.composite?.score === "number" &&
    Array.isArray(d.signals)
  );
}

/**
 * Checks whether a polled live.json matches the currently held snapshot so
 * unchanged 60s polls skip redundant React/ECharts re-renders.
 */
export function isSameLiveSnapshot(
  a: LiveDocument | null,
  b: LiveDocument,
): boolean {
  return (
    a !== null &&
    a.generatedAt === b.generatedAt &&
    a.spot.priceUsd === b.spot.priceUsd &&
    a.spot.stale === b.spot.stale &&
    a.blockHeight.height === b.blockHeight.height &&
    a.gold.priceUsd === b.gold.priceUsd &&
    a.composite.score === b.composite.score &&
    a.asOf.btcSpot === b.asOf.btcSpot &&
    a.asOf.onchainDaily === b.asOf.onchainDaily
  );
}

/**
 * Determines whether a newer live.json poll indicates that daily feeds
 * (history.json and models.json) should be refreshed.
 */
export function shouldRefreshDailyFeeds(
  prevOnchainAsOf: ISOTimestamp | null,
  nextOnchainAsOf: ISOTimestamp | null | undefined,
  historyEndDate: ISODate | null,
): boolean {
  if (!nextOnchainAsOf) return false;
  const nextMs = Date.parse(nextOnchainAsOf);
  if (!Number.isFinite(nextMs)) return false;

  if (prevOnchainAsOf) {
    const prevMs = Date.parse(prevOnchainAsOf);
    if (Number.isFinite(prevMs) && nextMs > prevMs) {
      return true;
    }
  }

  if (historyEndDate) {
    const nextDate = nextOnchainAsOf.slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(nextDate) && nextDate > historyEndDate) {
      return true;
    }
  }

  return false;
}

async function fetchJson<T>(
  url: string,
  options: { signal?: AbortSignal; cache?: RequestCache } = {},
): Promise<T> {
  const res = await fetch(url, {
    signal: options.signal,
    cache: options.cache ?? "default",
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} loading ${url}`);
  }
  return (await res.json()) as T;
}

/**
 * Fetches and validates a JSON feed, automatically retrying once with
 * `cache: "reload"` if a cached response fails schema validation or JSON
 * parsing (e.g., stale pre-bump cache or truncated body).
 */
export async function fetchValidatedJson<T>(
  url: string,
  validate: (doc: unknown) => doc is T,
  errorMessage: string,
  options: { signal?: AbortSignal; cache?: RequestCache } = {},
): Promise<T> {
  const initialCache: RequestCache = options.cache ?? "default";
  try {
    const first = await fetchJson<unknown>(url, {
      signal: options.signal,
      cache: initialCache,
    });
    if (validate(first)) {
      return first;
    }
  } catch (err) {
    if (!(err instanceof SyntaxError) || initialCache === "reload") {
      throw err;
    }
  }

  if (initialCache === "reload") {
    throw new Error(errorMessage);
  }

  const retried = await fetchJson<unknown>(url, {
    signal: options.signal,
    cache: "reload",
  });
  if (!validate(retried)) {
    throw new Error(errorMessage);
  }
  return retried;
}

export function useMarketData(
  options: { pollIntervalMs?: number } = {},
): MarketDataState {
  const pollIntervalMs = options.pollIntervalMs ?? LIVE_POLL_INTERVAL_MS;

  const [history, setHistory] = useState<HistoryDocument | null>(null);
  const [models, setModels] = useState<ModelsDocument | null>(null);
  const [live, setLive] = useState<LiveDocument | null>(null);
  const [liveLoading, setLiveLoading] = useState(true);
  const [dailyLoading, setDailyLoading] = useState(true);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [dailyError, setDailyError] = useState<string | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [lastPollAt, setLastPollAt] = useState<number | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const mountedRef = useRef(true);
  const liveInFlightRef = useRef(false);
  const dailyInFlightRef = useRef(false);
  const hasLiveRef = useRef(false);
  const hasDailyRef = useRef(false);
  const lastPollAtRef = useRef<number>(0);
  const lastOnchainAsOfRef = useRef<ISOTimestamp | null>(null);
  const historyEndDateRef = useRef<ISODate | null>(null);

  const refreshDailyFeeds = useCallback(
    async (signal?: AbortSignal, targetOnchainAsOf?: ISOTimestamp | null) => {
      if (dailyInFlightRef.current) return;
      dailyInFlightRef.current = true;
      try {
        const [rawHistory, nextModels] = await Promise.all([
          fetchJson<WireHistoryDocument>(HISTORY_FEED_URL, {
            signal,
            cache: "no-cache",
          }),
          fetchJson<ModelsDocument>(MODELS_FEED_URL, {
            signal,
            cache: "no-cache",
          }),
        ]);
        if (!mountedRef.current) return;
        const nextHistory = decodeHistoryDocument(rawHistory);
        const validModels = isValidModelsDocument(nextModels);
        if (nextHistory) {
          hasDailyRef.current = validModels;
          setHistory(nextHistory);
          historyEndDateRef.current = nextHistory.endDate;
        }
        if (validModels) {
          setModels(nextModels);
        }
        if (nextHistory && validModels) {
          if (targetOnchainAsOf) {
            lastOnchainAsOfRef.current = targetOnchainAsOf;
          }
          setDailyError(null);
        }
      } catch {
        // Keep existing daily data intact on background refresh failure;
        // lastOnchainAsOfRef intentionally stays unchanged so the next poll retries.
      } finally {
        dailyInFlightRef.current = false;
      }
    },
    [],
  );

  const pollLive = useCallback(
    async (signal?: AbortSignal) => {
      if (liveInFlightRef.current) return;
      liveInFlightRef.current = true;
      setIsRefreshing(true);
      try {
        const nextLive = await fetchValidatedJson(
          LIVE_FEED_URL,
          isValidLiveDocument,
          "Invalid live.json schema",
          { signal, cache: "no-cache" },
        );
        if (!mountedRef.current) return;

        const needsDailyRefresh =
          historyEndDateRef.current === null ||
          shouldRefreshDailyFeeds(
            lastOnchainAsOfRef.current,
            nextLive.asOf.onchainDaily,
            historyEndDateRef.current,
          );

        lastPollAtRef.current = Date.now();
        setLive((prev) => (isSameLiveSnapshot(prev, nextLive) ? prev : nextLive));
        setLastPollAt(lastPollAtRef.current);
        setPollError(null);

        if (needsDailyRefresh) {
          void refreshDailyFeeds(signal, nextLive.asOf.onchainDaily);
        } else {
          lastOnchainAsOfRef.current = nextLive.asOf.onchainDaily;
        }
      } catch (err) {
        if (!mountedRef.current) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setPollError(
          err instanceof Error ? err.message : "Failed to refresh live feed",
        );
      } finally {
        liveInFlightRef.current = false;
        if (mountedRef.current) {
          setIsRefreshing(false);
        }
      }
    },
    [refreshDailyFeeds],
  );

  const loadAll = useCallback(
    async (
      signal?: AbortSignal,
      options: { forceReload?: boolean } = {},
    ) => {
      const dailyCache: RequestCache = options.forceReload
        ? "reload"
        : "default";
      const liveCache: RequestCache = options.forceReload
        ? "reload"
        : "no-cache";

      if (options.forceReload || !hasLiveRef.current) {
        setLiveLoading(true);
        setLiveError(null);
      }
      if (options.forceReload || !hasDailyRef.current) {
        setDailyLoading(true);
        setDailyError(null);
      }

      const livePromise = fetchValidatedJson(
        LIVE_FEED_URL,
        isValidLiveDocument,
        "Malformed /data/live.json",
        { signal, cache: liveCache },
      )
        .then((nextLive) => {
          if (!mountedRef.current) return null;
          hasLiveRef.current = true;
          lastPollAtRef.current = Date.now();
          setLive(nextLive);
          setLastPollAt(lastPollAtRef.current);
          setPollError(null);
          setLiveError(null);
          setLiveLoading(false);
          return nextLive;
        })
        .catch((err) => {
          if (!mountedRef.current) return null;
          if (err instanceof DOMException && err.name === "AbortError") {
            return null;
          }
          setLiveError(
            err instanceof Error ? err.message : "Unable to load live market data",
          );
          setLiveLoading(false);
          return null;
        });

      dailyInFlightRef.current = true;
      const dailyPromise = Promise.all([
        fetchValidatedJson(
          HISTORY_FEED_URL,
          isValidHistoryDocument,
          "Malformed /data/history.json",
          { signal, cache: dailyCache },
        ),
        fetchValidatedJson(
          MODELS_FEED_URL,
          isValidModelsDocument,
          "Malformed /data/models.json",
          { signal, cache: dailyCache },
        ),
      ])
        .then(([rawHistory, nextModels]) => {
          const nextHistory = parseHistoryDocument(rawHistory);
          if (!mountedRef.current) return null;
          hasDailyRef.current = true;
          historyEndDateRef.current = nextHistory.endDate;
          setHistory(nextHistory);
          setModels(nextModels);
          setDailyError(null);
          setDailyLoading(false);
          return nextHistory;
        })
        .catch((err) => {
          if (!mountedRef.current) return null;
          if (err instanceof DOMException && err.name === "AbortError") {
            return null;
          }
          setDailyError(
            err instanceof Error ? err.message : "Unable to load market data",
          );
          setDailyLoading(false);
          return null;
        })
        .finally(() => {
          dailyInFlightRef.current = false;
        });

      const [resolvedLive, resolvedHistory] = await Promise.all([
        livePromise,
        dailyPromise,
      ]);
      if (!mountedRef.current) return;

      // If browser cache returned an older history.json than live.asOf.onchainDaily,
      // immediately revalidate daily feeds with cache: "no-cache".
      if (resolvedLive && resolvedHistory) {
        if (
          shouldRefreshDailyFeeds(
            null,
            resolvedLive.asOf.onchainDaily,
            resolvedHistory.endDate,
          )
        ) {
          void refreshDailyFeeds(signal, resolvedLive.asOf.onchainDaily);
        } else {
          lastOnchainAsOfRef.current = resolvedLive.asOf.onchainDaily;
        }
      }
    },
    [refreshDailyFeeds],
  );

  // Initial parallel fetch of static /data/*.json
  useEffect(() => {
    mountedRef.current = true;
    const controller = new AbortController();
    void loadAll(controller.signal);
    return () => {
      mountedRef.current = false;
      controller.abort();
    };
  }, [loadAll]);

  // Visibility-aware 60s polling of /data/live.json (pauses when tab is hidden)
  useEffect(() => {
    if (typeof document === "undefined") return;

    let timerId: ReturnType<typeof setInterval> | null = null;
    const controller = new AbortController();

    const stopTimer = () => {
      if (timerId !== null) {
        clearInterval(timerId);
        timerId = null;
      }
    };

    const startTimer = () => {
      stopTimer();
      timerId = setInterval(() => {
        if (document.visibilityState === "visible") {
          void pollLive(controller.signal);
        }
      }, pollIntervalMs);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        const elapsed = Date.now() - lastPollAtRef.current;
        if (elapsed >= pollIntervalMs) {
          void pollLive(controller.signal);
        }
        startTimer();
      } else {
        stopTimer();
      }
    };

    if (document.visibilityState === "visible") {
      startTimer();
    }
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      stopTimer();
      controller.abort();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [pollIntervalMs, pollLive]);

  const refresh = useCallback(async () => {
    if (!history || !models || !live) {
      await loadAll(undefined, { forceReload: true });
      return;
    }
    await pollLive();
  }, [history, models, live, loadAll, pollLive]);

  const loading = liveLoading || dailyLoading;
  const error = liveError ?? dailyError;

  return {
    history,
    models,
    live,
    loading,
    liveLoading,
    dailyLoading,
    error,
    liveError,
    dailyError,
    pollError,
    lastPollAt,
    isRefreshing,
    refresh,
  };
}
