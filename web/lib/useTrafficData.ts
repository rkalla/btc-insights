import { useCallback, useEffect, useRef, useState } from "react";
import type { TrafficDocument } from "../../shared/types.ts";

export const TRAFFIC_POLL_INTERVAL_MS = 60_000;

export interface TrafficDataState {
  data: TrafficDocument | null;
  loading: boolean;
  error: string | null;
  pollError: string | null;
  isRefreshing: boolean;
  refresh: () => Promise<void>;
}

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isValidTrafficTotals(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const t = value as Record<string, unknown>;
  return (
    isNonNegativeFinite(t.humans) &&
    isNonNegativeFinite(t.uniqueVisitors) &&
    isNonNegativeFinite(t.aiAgents) &&
    isNonNegativeFinite(t.searchBots) &&
    isNonNegativeFinite(t.blockedScanners) &&
    isNonNegativeFinite(t.feedHits)
  );
}

function isValidTrafficBucket(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const b = value as Record<string, unknown>;
  return typeof b.bucket === "string" && b.bucket.length > 0 && isValidTrafficTotals(b);
}

function isValidRankedItem(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return typeof item.key === "string" && isNonNegativeFinite(item.count);
}

function isValidStatusCounts(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const s = value as Record<string, unknown>;
  return (
    isNonNegativeFinite(s.s2xx) &&
    isNonNegativeFinite(s.s3xx) &&
    isNonNegativeFinite(s.s4xx) &&
    isNonNegativeFinite(s.s5xx)
  );
}

export function isValidTrafficDocument(doc: unknown): doc is TrafficDocument {
  if (!doc || typeof doc !== "object") return false;
  const d = doc as Partial<TrafficDocument>;
  return (
    d.schemaVersion === 2 &&
    d.zeroPii === true &&
    typeof d.generatedAt === "string" &&
    d.generatedAt.length > 0 &&
    Array.isArray(d.windowHours24) &&
    d.windowHours24.every(isValidTrafficBucket) &&
    Array.isArray(d.daily) &&
    d.daily.every(isValidTrafficBucket) &&
    isValidTrafficTotals(d.totals24h) &&
    isValidTrafficTotals(d.totals30d) &&
    Array.isArray(d.topPages) &&
    d.topPages.every(isValidRankedItem) &&
    Array.isArray(d.topReferrers) &&
    d.topReferrers.every(isValidRankedItem) &&
    Array.isArray(d.feedBreakdown) &&
    d.feedBreakdown.every(isValidRankedItem) &&
    isValidStatusCounts(d.statusCodes24h) &&
    isValidStatusCounts(d.statusCodesAll)
  );
}

/**
 * Checks whether a polled traffic.json matches the currently held snapshot so
 * unchanged 60s polls skip redundant React/ECharts re-renders.
 */
export function isSameTrafficSnapshot(
  a: TrafficDocument | null,
  b: TrafficDocument,
): boolean {
  return (
    a !== null &&
    a.generatedAt === b.generatedAt &&
    a.totals24h.humans === b.totals24h.humans &&
    a.totals24h.uniqueVisitors === b.totals24h.uniqueVisitors &&
    a.totals24h.feedHits === b.totals24h.feedHits &&
    a.totals24h.blockedScanners === b.totals24h.blockedScanners
  );
}

async function fetchTrafficJson(
  url: string,
  options: { signal?: AbortSignal; noCache?: boolean } = {},
): Promise<TrafficDocument> {
  const res = await fetch(url, {
    signal: options.signal,
    cache: options.noCache ? "no-cache" : "default",
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} loading ${url}`);
  }
  const parsed: unknown = await res.json();
  if (!isValidTrafficDocument(parsed)) {
    throw new Error(`Invalid traffic document schema from ${url}`);
  }
  return parsed;
}

export function useTrafficData(
  options: {
    url?: string;
    pollIntervalMs?: number;
    initialData?: TrafficDocument | null;
    disabled?: boolean;
  } = {},
): TrafficDataState {
  const url = options.url ?? "/data/traffic.json";
  const pollIntervalMs = options.pollIntervalMs ?? TRAFFIC_POLL_INTERVAL_MS;
  const hasInitialData = options.initialData != null;
  const disabled = options.disabled === true;

  const [data, setData] = useState<TrafficDocument | null>(
    options.initialData ?? null,
  );
  const [loading, setLoading] = useState(!hasInitialData && !disabled);
  const [error, setError] = useState<string | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const hasLoadedRef = useRef(hasInitialData);
  const lastFetchedAtRef = useRef(0);

  const load = useCallback(
    async (opts: { background?: boolean; signal?: AbortSignal } = {}) => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      if (mountedRef.current) {
        if (opts.background && hasLoadedRef.current) {
          setIsRefreshing(true);
        } else if (!hasLoadedRef.current) {
          setLoading(true);
        }
      }

      try {
        const doc = await fetchTrafficJson(url, {
          signal: opts.signal,
          noCache: opts.background === true,
        });
        if (!mountedRef.current) return;
        hasLoadedRef.current = true;
        lastFetchedAtRef.current = Date.now();
        setData((prev) => (isSameTrafficSnapshot(prev, doc) ? prev : doc));
        setError(null);
        setPollError(null);
      } catch (err) {
        if (!mountedRef.current) return;
        if ((err as Error)?.name === "AbortError") return;
        const msg = err instanceof Error ? err.message : String(err);
        if (hasLoadedRef.current) {
          setPollError(msg);
        } else {
          setError(msg);
        }
      } finally {
        inFlightRef.current = false;
        if (mountedRef.current) {
          setLoading(false);
          setIsRefreshing(false);
        }
      }
    },
    [url],
  );

  useEffect(() => {
    mountedRef.current = true;
    if (hasInitialData || disabled) {
      return () => {
        mountedRef.current = false;
      };
    }

    const controller = new AbortController();
    void load({ signal: controller.signal });

    const intervalId = setInterval(() => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }
      void load({ background: true });
    }, pollIntervalMs);

    const handleVisibility = () => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "visible" &&
        Date.now() - lastFetchedAtRef.current >= pollIntervalMs / 2
      ) {
        void load({ background: true });
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibility);
    }

    return () => {
      mountedRef.current = false;
      controller.abort();
      clearInterval(intervalId);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibility);
      }
    };
  }, [disabled, hasInitialData, load, pollIntervalMs]);

  const refresh = useCallback(async () => {
    await load({ background: true });
  }, [load]);

  return {
    data,
    loading,
    error,
    pollError,
    isRefreshing,
    refresh,
  };
}
