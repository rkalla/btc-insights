import {
  chmodSync,
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import type { ISODate, ISOTimestamp } from "../shared/types.ts";

export type FetchLike = typeof fetch;
export type SleepLike = (ms: number) => Promise<void>;

export interface VendorEnvConfig {
  coinGeckoApiKey?: string;
  coinMetricsBaseUrl?: string;
  goldQuoteUrl?: string;
  goldQuoteApiKey?: string;
}

export interface VendorDeps {
  fetchImpl?: FetchLike;
  sleepImpl?: SleepLike;
  timeoutMs?: number;
  maxRetries?: number;
}

export interface LiveSpotQuote {
  priceUsd: number;
  change24hPct: number | null;
  source: string;
  asOf: ISOTimestamp;
}

export interface LiveBlockHeightQuote {
  height: number;
  source: string;
  asOf: ISOTimestamp;
}

export interface LiveGoldQuote {
  priceUsd: number;
  sourceDate: ISODate;
  source: string;
  asOf: ISOTimestamp;
}

export interface CoinMetricsDailyBar {
  date: ISODate;
  priceUsd: number;
  mvrv: number | null;
  realizedPrice: number | null;
  blkCnt: number;
}

const DEFAULT_TIMEOUT_MS = 12_000;
const LOCK_STALE_MS = 15 * 60_000;

export const defaultSleep: SleepLike = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));

export class LockContentionError extends Error {
  constructor(lockPath: string) {
    super(`Worker lockfile active: ${lockPath}`);
    this.name = "LockContentionError";
  }
}

export async function withLockfile<T>(
  stateDir: string,
  lockName: string,
  fn: () => Promise<T>,
): Promise<T> {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const lockPath = join(stateDir, `${lockName}.lock`);

  const acquire = (): number => {
    const fd = openSync(lockPath, "wx", 0o600);
    writeFileSync(fd, `${process.pid} ${new Date().toISOString()}\n`, "utf8");
    return fd;
  };

  let fd: number;
  try {
    fd = acquire();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== "EEXIST") throw err;

    let isStale = false;
    try {
      const st = statSync(lockPath);
      if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
        isStale = true;
      }
    } catch {
      isStale = true;
    }

    if (!isStale) {
      throw new LockContentionError(lockPath);
    }

    try {
      unlinkSync(lockPath);
    } catch {
      // ignore race on stale unlink
    }
    fd = acquire();
  }

  try {
    closeSync(fd);
    return await fn();
  } finally {
    try {
      unlinkSync(lockPath);
    } catch {
      // ignore already-removed lockfile
    }
  }
}

/**
 * Atomically writes targetPath and `${targetPath}.gz` with mode 0640.
 * Temp files are placed in the same directory to preserve setgid group ownership
 * (e.g. exedev:www-data under /var/www/html/data) and ensure atomic rename.
 */
export function writeAtomicFileWithGzip(
  targetPath: string,
  content: string | Buffer,
): void {
  const dir = dirname(targetPath);
  mkdirSync(dir, { recursive: true });

  const rawBuf = typeof content === "string" ? Buffer.from(content, "utf8") : content;
  const gzBuf = gzipSync(rawBuf, { level: 9 });
  const suffix = `.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`;

  const tmpRaw = `${targetPath}${suffix}`;
  const tmpGz = `${targetPath}.gz${suffix}`;

  try {
    writeFileSync(tmpRaw, rawBuf, { mode: 0o640 });
    chmodSync(tmpRaw, 0o640);
    writeFileSync(tmpGz, gzBuf, { mode: 0o640 });
    chmodSync(tmpGz, 0o640);

    renameSync(tmpRaw, targetPath);
    renameSync(tmpGz, `${targetPath}.gz`);
  } catch (err) {
    for (const leftover of [tmpRaw, tmpGz]) {
      try {
        unlinkSync(leftover);
      } catch {
        // ignore cleanup failure
      }
    }
    throw err;
  }
}

export function writeAtomicJson(targetPath: string, payload: unknown): void {
  const dir = dirname(targetPath);
  mkdirSync(dir, { recursive: true });
  const tmp = `${targetPath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, `${JSON.stringify(payload)}\n`, { mode: 0o600 });
  renameSync(tmp, targetPath);
}

export function readJsonIfExists<T>(filePath: string): T | null {
  try {
    const raw = readFileSync(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

async function fetchTextWithRetry(
  url: string,
  headers: Record<string, string>,
  deps: VendorDeps = {},
): Promise<string> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleepImpl = deps.sleepImpl ?? defaultSleep;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRetries = deps.maxRetries ?? 2;

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (attempt > 0) {
      await sleepImpl(500 * 3 ** (attempt - 1));
    }
    try {
      const response = await fetchImpl(url, {
        headers: {
          "User-Agent": "btc-insights-worker/2.0",
          ...headers,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        const retryable = response.status === 429 || response.status >= 500;
        const err = new Error(`HTTP ${response.status} fetching ${url}`);
        if (!retryable || attempt === maxRetries) {
          throw err;
        }
        lastError = err;
        continue;
      }
      return await response.text();
    } catch (err) {
      lastError = err;
      if (attempt === maxRetries) {
        throw err;
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function fetchJsonWithRetry<T>(
  url: string,
  headers: Record<string, string> = {},
  deps: VendorDeps = {},
): Promise<T> {
  const text = await fetchTextWithRetry(
    url,
    { Accept: "application/json", ...headers },
    deps,
  );
  return JSON.parse(text) as T;
}

export async function fetchCoinbaseSpot(
  deps: VendorDeps = {},
): Promise<LiveSpotQuote> {
  try {
    const stats = await fetchJsonWithRetry<{ last?: string; open?: string }>(
      "https://api.exchange.coinbase.com/products/BTC-USD/stats",
      {},
      deps,
    );
    const priceUsd = Number(stats.last);
    if (!Number.isFinite(priceUsd) || priceUsd <= 0) {
      throw new Error(`Invalid Coinbase stats last price: ${stats.last}`);
    }
    const open = Number(stats.open);
    const change24hPct =
      Number.isFinite(open) && open > 0 ? ((priceUsd / open) - 1) * 100 : null;
    return {
      priceUsd,
      change24hPct,
      source: "coinbase",
      asOf: new Date().toISOString(),
    };
  } catch {
    const ticker = await fetchJsonWithRetry<{ price?: string; time?: string }>(
      "https://api.exchange.coinbase.com/products/BTC-USD/ticker",
      {},
      deps,
    );
    const priceUsd = Number(ticker.price);
    if (!Number.isFinite(priceUsd) || priceUsd <= 0) {
      throw new Error(`Invalid Coinbase ticker price: ${ticker.price}`);
    }
    return {
      priceUsd,
      change24hPct: null,
      source: "coinbase",
      asOf: new Date().toISOString(),
    };
  }
}

export async function fetchKrakenSpot(
  deps: VendorDeps = {},
): Promise<LiveSpotQuote> {
  const payload = await fetchJsonWithRetry<{
    error?: string[];
    result?: Record<string, { c?: [string, string]; o?: string }>;
  }>("https://api.kraken.com/0/public/Ticker?pair=XBTUSD", {}, deps);

  if (payload.error && payload.error.length > 0) {
    throw new Error(`Kraken API error: ${payload.error.join(", ")}`);
  }

  const pairData = payload.result?.XXBTZUSD ?? Object.values(payload.result ?? {})[0];
  const priceUsd = Number(pairData?.c?.[0]);
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) {
    throw new Error(`Invalid Kraken XBTUSD price: ${JSON.stringify(pairData)}`);
  }

  const open = Number(pairData?.o);
  const change24hPct =
    Number.isFinite(open) && open > 0 ? ((priceUsd / open) - 1) * 100 : null;

  return {
    priceUsd,
    change24hPct,
    source: "kraken",
    asOf: new Date().toISOString(),
  };
}

export async function fetchCoinGeckoSpot(
  env: VendorEnvConfig = {},
  deps: VendorDeps = {},
): Promise<LiveSpotQuote> {
  const headers: Record<string, string> = {};
  if (env.coinGeckoApiKey) {
    headers["x-cg-demo-api-key"] = env.coinGeckoApiKey;
  }
  const payload = await fetchJsonWithRetry<{
    bitcoin?: { usd?: number; usd_24h_change?: number };
  }>(
    "https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd&include_24hr_change=true",
    headers,
    deps,
  );

  const priceUsd = Number(payload.bitcoin?.usd);
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) {
    throw new Error(`Invalid CoinGecko price: ${JSON.stringify(payload)}`);
  }
  const rawChange = payload.bitcoin?.usd_24h_change;
  const change24hPct =
    typeof rawChange === "number" && Number.isFinite(rawChange) ? rawChange : null;

  return {
    priceUsd,
    change24hPct,
    source: "coingecko",
    asOf: new Date().toISOString(),
  };
}

/**
 * Live BTC spot failover chain: Coinbase Exchange -> Kraken -> CoinGecko.
 */
export async function fetchLiveBtcSpot(
  env: VendorEnvConfig = {},
  deps: VendorDeps = {},
): Promise<LiveSpotQuote> {
  const errors: string[] = [];

  for (const [name, fn] of [
    ["coinbase", () => fetchCoinbaseSpot(deps)],
    ["kraken", () => fetchKrakenSpot(deps)],
    ["coingecko", () => fetchCoinGeckoSpot(env, deps)],
  ] as const) {
    try {
      return await fn();
    } catch (err) {
      errors.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  throw new Error(`All BTC spot vendors failed (${errors.join("; ")})`);
}

export async function fetchMempoolBlockHeight(
  deps: VendorDeps = {},
): Promise<LiveBlockHeightQuote> {
  const text = await fetchTextWithRetry(
    "https://mempool.space/api/blocks/tip/height",
    {},
    deps,
  );
  const height = Number(text.trim());
  if (!Number.isInteger(height) || height <= 0) {
    throw new Error(`Invalid mempool.space block height: ${text}`);
  }
  return {
    height,
    source: "mempool.space",
    asOf: new Date().toISOString(),
  };
}

function extractNumericQuote(payload: unknown): number | null {
  if (typeof payload === "number" && Number.isFinite(payload) && payload > 0) {
    return payload;
  }
  if (!payload || typeof payload !== "object") return null;
  const obj = payload as Record<string, unknown>;

  for (const key of ["price", "last", "close", "xauusd", "XAUUSD", "usd", "value"]) {
    const val = Number(obj[key]);
    if (Number.isFinite(val) && val > 100) return val;
  }
  for (const nested of ["data", "result", "quote", "quotes", "rates"]) {
    if (obj[nested] && typeof obj[nested] === "object") {
      const found = extractNumericQuote(obj[nested]);
      if (found !== null) return found;
    }
  }
  return null;
}

export async function fetchLiveGoldQuote(
  env: VendorEnvConfig = {},
  deps: VendorDeps = {},
): Promise<LiveGoldQuote | null> {
  if (!env.goldQuoteUrl) return null;

  const headers: Record<string, string> = {};
  if (env.goldQuoteApiKey) {
    headers["X-API-Key"] = env.goldQuoteApiKey;
  }
  const payload = await fetchJsonWithRetry<unknown>(env.goldQuoteUrl, headers, deps);
  const priceUsd = extractNumericQuote(payload);
  if (priceUsd === null) {
    throw new Error("Could not extract valid gold price from GOLD_QUOTE_URL payload");
  }

  const nowIso = new Date().toISOString();
  return {
    priceUsd,
    sourceDate: nowIso.slice(0, 10),
    source: "gold-quote",
    asOf: nowIso,
  };
}

export async function fetchCoinMetricsDailySince(
  startDate: ISODate,
  env: VendorEnvConfig = {},
  deps: VendorDeps = {},
): Promise<CoinMetricsDailyBar[]> {
  const base = (
    env.coinMetricsBaseUrl || "https://community-api.coinmetrics.io"
  ).replace(/\/+$/, "");
  const sleepImpl = deps.sleepImpl ?? defaultSleep;

  const params = new URLSearchParams({
    assets: "btc",
    metrics: "PriceUSD,CapMVRVCur,BlkCnt",
    start_time: startDate,
    page_size: "10000",
  });

  let nextUrl: string | null = `${base}/v4/timeseries/asset-metrics?${params.toString()}`;
  const rawRows: Array<Record<string, unknown>> = [];
  let page = 0;

  while (nextUrl) {
    if (page > 0) await sleepImpl(650);
    const payload: {
      data?: Array<Record<string, unknown>>;
      next_page_url?: string | null;
    } = await fetchJsonWithRetry(nextUrl, {}, deps);

    if (!Array.isArray(payload.data)) {
      throw new Error("Unexpected Coin Metrics response shape");
    }
    rawRows.push(...payload.data);
    nextUrl = payload.next_page_url ?? null;
    page += 1;
  }

  const out: CoinMetricsDailyBar[] = [];
  for (const row of rawRows) {
    const date = String(row.time ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const priceUsd = Number(row.PriceUSD);
    if (!Number.isFinite(priceUsd) || priceUsd <= 0) continue;

    const rawMvrv = row.CapMVRVCur != null ? Number(row.CapMVRVCur) : null;
    const mvrv =
      rawMvrv !== null && Number.isFinite(rawMvrv) && rawMvrv > 0 ? rawMvrv : null;
    const realizedPrice = mvrv !== null ? priceUsd / mvrv : null;
    const blkCnt = Math.max(0, Math.round(Number(row.BlkCnt ?? 0)));

    out.push({
      date,
      priceUsd,
      mvrv,
      realizedPrice,
      blkCnt,
    });
  }

  out.sort((a, b) => a.date.localeCompare(b.date));
  return out;
}

export async function fetchYahooGoldDailySince(
  startDate: ISODate,
  deps: VendorDeps = {},
): Promise<Map<ISODate, number>> {
  const period1 = Math.floor(Date.parse(`${startDate}T00:00:00Z`) / 1000) - 7 * 86_400;
  const period2 = Math.floor(Date.now() / 1000) + 86_400;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/GC=F?period1=${period1}&period2=${period2}&interval=1d`;

  const payload = await fetchJsonWithRetry<{
    chart?: {
      result?: Array<{
        timestamp?: number[];
        indicators?: { quote?: Array<{ close?: Array<number | null> }> };
      }>;
    };
  }>(url, { "User-Agent": "Mozilla/5.0" }, deps);

  const result = payload.chart?.result?.[0];
  const timestamps = result?.timestamp;
  const closes = result?.indicators?.quote?.[0]?.close;
  if (!Array.isArray(timestamps) || !Array.isArray(closes)) {
    throw new Error("Unexpected Yahoo Finance GC=F response shape");
  }

  const nyFormatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
  });

  const goldByDate = new Map<ISODate, number>();
  for (let i = 0; i < timestamps.length; i += 1) {
    const close = closes[i];
    if (typeof close !== "number" || !Number.isFinite(close) || close <= 0) {
      continue;
    }
    const date = nyFormatter.format(new Date(timestamps[i] * 1000));
    goldByDate.set(date, Math.round(close * 10_000) / 10_000);
  }
  return goldByDate;
}
