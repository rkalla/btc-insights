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

export function isValidTrafficDocument(doc: unknown): doc is TrafficDocument {
  if (!doc || typeof doc !== "object") return false;
  const d = doc as Partial<TrafficDocument>;
  return (
    d.schemaVersion === 2 &&
    d.zeroPii === true &&
    typeof d.generatedAt === "string" &&
    Array.isArray(d.windowHours24) &&
    Array.isArray(d.daily) &&
    typeof d.totals24h?.humans === "number" &&
    typeof d.totals30d?.humans === "number" &&
    Array.isArray(d.topPages) &&
    Array.isArray(d.topReferrers) &&
    Array.isArray(d.feedBreakdown) &&
    typeof d.statusCodes24h?.s2xx === "number" &&
    typeof d.statusCodesAll?.s2xx === "number"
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
  } = {},
): TrafficDataState {
  const url = options.url ?? "/data/traffic.json";
  const pollIntervalMs = options.pollIntervalMs ?? TRAFFIC_POLL_INTERVAL_MS;
  const hasInitialData = options.initialData != null;

  const [data, setData] = useState<TrafficDocument | null>(
    options.initialData ?? null,
  );
  const [loading, setLoading] = useState(!hasInitialData);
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
        setData(doc);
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
    if (hasInitialData) {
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
  }, [hasInitialData, load, pollIntervalMs]);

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
