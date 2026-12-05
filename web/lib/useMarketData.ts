import { useCallback, useEffect, useRef, useState } from "react";
import type {
  HistoryDocument,
  ISODate,
  ISOTimestamp,
  LiveDocument,
  ModelsDocument,
} from "../../shared/types.ts";

export const LIVE_POLL_INTERVAL_MS = 60_000;

export interface MarketDataState {
  history: HistoryDocument | null;
  models: ModelsDocument | null;
  live: LiveDocument | null;
  loading: boolean;
  error: string | null;
  pollError: string | null;
  lastPollAt: number | null;
  isRefreshing: boolean;
  refresh: () => Promise<void>;
}

export function isValidHistoryDocument(doc: unknown): doc is HistoryDocument {
  if (!doc || typeof doc !== "object") return false;
  const d = doc as Partial<HistoryDocument>;
  return d.schemaVersion === 2 && Array.isArray(d.rows) && d.rows.length > 0;
}

export function isValidModelsDocument(doc: unknown): doc is ModelsDocument {
  if (!doc || typeof doc !== "object") return false;
  const d = doc as Partial<ModelsDocument>;
  return (
    d.schemaVersion === 2 &&
    Array.isArray(d.projections2027To2040) &&
    Array.isArray(d.cowenRoadmap)
  );
}

export function isValidLiveDocument(doc: unknown): doc is LiveDocument {
  if (!doc || typeof doc !== "object") return false;
  const d = doc as Partial<LiveDocument>;
  return (
    d.schemaVersion === 2 &&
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
  options: { signal?: AbortSignal; noCache?: boolean } = {},
): Promise<T> {
  const res = await fetch(url, {
    signal: options.signal,
    cache: options.noCache ? "no-cache" : "default",
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} loading ${url}`);
  }
  return (await res.json()) as T;
}

export function useMarketData(
  options: { pollIntervalMs?: number } = {},
): MarketDataState {
  const pollIntervalMs = options.pollIntervalMs ?? LIVE_POLL_INTERVAL_MS;

  const [history, setHistory] = useState<HistoryDocument | null>(null);
  const [models, setModels] = useState<ModelsDocument | null>(null);
  const [live, setLive] = useState<LiveDocument | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [lastPollAt, setLastPollAt] = useState<number | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const mountedRef = useRef(true);
  const liveInFlightRef = useRef(false);
  const dailyInFlightRef = useRef(false);
  const lastPollAtRef = useRef<number>(0);
  const lastOnchainAsOfRef = useRef<ISOTimestamp | null>(null);
  const historyEndDateRef = useRef<ISODate | null>(null);

  const refreshDailyFeeds = useCallback(
    async (signal?: AbortSignal, targetOnchainAsOf?: ISOTimestamp | null) => {
      if (dailyInFlightRef.current) return;
      dailyInFlightRef.current = true;
      try {
        const [nextHistory, nextModels] = await Promise.all([
          fetchJson<HistoryDocument>("/data/history.json", {
            signal,
            noCache: true,
          }),
          fetchJson<ModelsDocument>("/data/models.json", {
            signal,
            noCache: true,
          }),
        ]);
        if (!mountedRef.current) return;
        const validHistory = isValidHistoryDocument(nextHistory);
        const validModels = isValidModelsDocument(nextModels);
        if (validHistory) {
          setHistory(nextHistory);
          historyEndDateRef.current = nextHistory.endDate;
        }
        if (validModels) {
          setModels(nextModels);
        }
        if (validHistory && validModels) {
          if (targetOnchainAsOf) {
            lastOnchainAsOfRef.current = targetOnchainAsOf;
          }
          setError(null);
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
        const nextLive = await fetchJson<LiveDocument>("/data/live.json", {
          signal,
          noCache: true,
        });
        if (!mountedRef.current) return;
        if (!isValidLiveDocument(nextLive)) {
          throw new Error("Invalid live.json schema");
        }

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
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const [nextHistory, nextModels, nextLive] = await Promise.all([
          fetchJson<HistoryDocument>("/data/history.json", { signal }),
          fetchJson<ModelsDocument>("/data/models.json", { signal }),
          fetchJson<LiveDocument>("/data/live.json", { signal, noCache: true }),
        ]);
        if (!mountedRef.current) return;

        if (!isValidHistoryDocument(nextHistory)) {
          throw new Error("Malformed /data/history.json");
        }
        if (!isValidModelsDocument(nextModels)) {
          throw new Error("Malformed /data/models.json");
        }
        if (!isValidLiveDocument(nextLive)) {
          throw new Error("Malformed /data/live.json");
        }

        historyEndDateRef.current = nextHistory.endDate;
        lastPollAtRef.current = Date.now();

        setHistory(nextHistory);
        setModels(nextModels);
        setLive(nextLive);
        setLastPollAt(lastPollAtRef.current);
        setPollError(null);

        // If browser cache returned an older history.json than live.asOf.onchainDaily,
        // immediately revalidate daily feeds with cache: "no-cache".
        if (
          shouldRefreshDailyFeeds(
            null,
            nextLive.asOf.onchainDaily,
            nextHistory.endDate,
          )
        ) {
          void refreshDailyFeeds(signal, nextLive.asOf.onchainDaily);
        } else {
          lastOnchainAsOfRef.current = nextLive.asOf.onchainDaily;
        }
      } catch (err) {
        if (!mountedRef.current) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(
          err instanceof Error ? err.message : "Unable to load market data",
        );
      } finally {
        if (mountedRef.current) {
          setLoading(false);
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
      await loadAll();
      return;
    }
    await pollLive();
  }, [history, models, live, loadAll, pollLive]);

  return {
    history,
    models,
    live,
    loading,
    error,
    pollError,
    lastPollAt,
    isRefreshing,
    refresh,
  };
}
