import { randomBytes } from "node:crypto";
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
import {
  normalize8hFundingRateToAnnualizedPct,
  normalizeHourlyFundingRatesToAnnualizedPct,
} from "../shared/models/funding.ts";
import {
  FRED_PUBLICATION_LAGS,
  parseFredCsvWithPublicationLag,
  type FredObservation,
} from "../shared/models/macro-liquidity.ts";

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
  nowIso?: ISOTimestamp;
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
  hashRate?: number | null;
}

const DEFAULT_TIMEOUT_MS = 12_000;
const LIVE_FAILOVER_TIMEOUT_MS = 6_000;
const LIVE_FAILOVER_MAX_RETRIES = 1;
const LOCK_STALE_MS = 15 * 60_000;

function withLiveDefaults(deps: VendorDeps): VendorDeps {
  return {
    ...deps,
    timeoutMs: deps.timeoutMs ?? LIVE_FAILOVER_TIMEOUT_MS,
    maxRetries: deps.maxRetries ?? LIVE_FAILOVER_MAX_RETRIES,
  };
}

function parseStrictFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

class NonRetryableHttpError extends Error {
  readonly status: number;

  constructor(status: number, url: string) {
    super(`HTTP ${status} fetching ${url}`);
    this.name = "NonRetryableHttpError";
    this.status = status;
  }
}

export const defaultSleep: SleepLike = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));

export class LockContentionError extends Error {
  constructor(lockPath: string) {
    super(`Worker lockfile active: ${lockPath}`);
    this.name = "LockContentionError";
  }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    // EPERM means the process exists but belongs to another user.
    return code === "EPERM";
  }
}

function inspectStaleLock(lockPath: string): "missing" | "active" | "stale" {
  let st;
  let content: string;
  try {
    st = statSync(lockPath);
    content = readFileSync(lockPath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return "missing";
    }
    return "active";
  }

  if (Date.now() - st.mtimeMs <= LOCK_STALE_MS) {
    return "active";
  }

  const pidToken = content.trim().split(/\s+/)[0];
  const pid = Number(pidToken);
  if (Number.isInteger(pid) && pid > 0 && isPidAlive(pid)) {
    return "active";
  }

  return "stale";
}

function extractLockToken(content: string): string | null {
  const parts = content.trim().split(/\s+/);
  return parts.length >= 2 ? parts[1] : null;
}

function acquireExclusiveFile(filePath: string, payload: string): void {
  const fd = openSync(filePath, "wx", 0o600);
  try {
    writeFileSync(fd, payload, "utf8");
  } catch (writeErr) {
    try {
      closeSync(fd);
    } catch {
      // ignore close failure
    }
    try {
      unlinkSync(filePath);
    } catch {
      // ignore unlink failure
    }
    throw writeErr;
  }
  closeSync(fd);
}

function releaseOwnedLock(filePath: string, token: string): void {
  try {
    const current = readFileSync(filePath, "utf8");
    if (extractLockToken(current) === token) {
      unlinkSync(filePath);
    }
  } catch {
    // ignore already-removed or inaccessible lockfile
  }
}

export async function withLockfile<T>(
  stateDir: string,
  lockName: string,
  fn: () => Promise<T>,
): Promise<T> {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const lockPath = join(stateDir, `${lockName}.lock`);
  const recoverPath = `${lockPath}.recover`;
  const token = randomBytes(8).toString("hex");
  const payload = `${process.pid} ${token} ${new Date().toISOString()}\n`;

  const acquireOrContend = (): void => {
    try {
      acquireExclusiveFile(lockPath, payload);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "EEXIST") {
        throw new LockContentionError(lockPath);
      }
      throw err;
    }
  };

  try {
    acquireExclusiveFile(lockPath, payload);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== "EEXIST") throw err;

    const status = inspectStaleLock(lockPath);
    if (status === "active") {
      throw new LockContentionError(lockPath);
    }
    if (status === "missing") {
      acquireOrContend();
    } else {
      // Serialize stale-lock reclamation with an atomic, PID+token-owned recovery lock.
      const recoverToken = randomBytes(8).toString("hex");
      const recoverPayload = `${process.pid} ${recoverToken} ${new Date().toISOString()}\n`;

      const acquireRecover = (): boolean => {
        try {
          acquireExclusiveFile(recoverPath, recoverPayload);
          return true;
        } catch (recoverErr) {
          if ((recoverErr as NodeJS.ErrnoException)?.code !== "EEXIST") {
            throw recoverErr;
          }
          return false;
        }
      };

      if (!acquireRecover()) {
        const recoverStatus = inspectStaleLock(recoverPath);
        if (recoverStatus === "active") {
          throw new LockContentionError(lockPath);
        }
        if (recoverStatus === "stale") {
          try {
            unlinkSync(recoverPath);
          } catch {
            // ignore race if another process already unlinked it
          }
        }
        if (!acquireRecover()) {
          throw new LockContentionError(lockPath);
        }
      }

      try {
        const rechecked = inspectStaleLock(lockPath);
        if (rechecked === "active") {
          throw new LockContentionError(lockPath);
        }
        if (rechecked === "stale") {
          try {
            unlinkSync(lockPath);
          } catch {
            // ignore race if already removed
          }
        }
        acquireOrContend();
      } finally {
        releaseOwnedLock(recoverPath, recoverToken);
      }
    }
  }

  try {
    return await fn();
  } finally {
    releaseOwnedLock(lockPath, token);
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
  const suffix = `.tmp.${process.pid}.${Date.now()}.${randomBytes(4).toString("hex")}`;

  const tmpRaw = `${targetPath}${suffix}`;
  const tmpGz = `${targetPath}.gz${suffix}`;

  try {
    writeFileSync(tmpRaw, rawBuf, { mode: 0o640 });
    chmodSync(tmpRaw, 0o640);
    writeFileSync(tmpGz, gzBuf, { mode: 0o640 });
    chmodSync(tmpGz, 0o640);

    // Rename .gz first so nginx `gzip_static on` + `open_file_cache` never sees a
    // brand-new targetPath before its pre-compressed companion exists.
    renameSync(tmpGz, `${targetPath}.gz`);
    renameSync(tmpRaw, targetPath);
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
  const tmp = `${targetPath}.tmp.${process.pid}.${Date.now()}.${randomBytes(4).toString("hex")}`;
  try {
    writeFileSync(tmp, `${JSON.stringify(payload)}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, targetPath);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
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
        if (!retryable) {
          throw new NonRetryableHttpError(response.status, url);
        }
        const err = new Error(`HTTP ${response.status} fetching ${url}`);
        if (attempt === maxRetries) {
          throw err;
        }
        lastError = err;
        continue;
      }
      const maxResponseBytes = 16 * 1024 * 1024;
      const contentLengthHeader = response.headers?.get?.("content-length");
      if (contentLengthHeader) {
        const declaredBytes = Number(contentLengthHeader);
        if (Number.isFinite(declaredBytes) && declaredBytes > maxResponseBytes) {
          throw new Error(
            `Response Content-Length ${declaredBytes} exceeds ${maxResponseBytes}B limit for ${url}`,
          );
        }
      }
      const text = await response.text();
      if (Buffer.byteLength(text, "utf8") > maxResponseBytes) {
        throw new Error(
          `Response body exceeds ${maxResponseBytes}B limit for ${url}`,
        );
      }
      return text;
    } catch (err) {
      if (err instanceof NonRetryableHttpError) {
        throw err;
      }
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

export interface RollingCandlePoint {
  timeSec: number;
  open: number;
  close: number;
}

const ROLLING_24H_SEC = 86_400;
const ROLLING_24H_MAX_TOLERANCE_SEC = 3_600;
const ROLLING_CANDLE_INTERVAL_SEC = 900; // 15-minute candles

const NY_DATE_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York",
});
const NY_WEEKDAY_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  weekday: "short",
});

export function formatNyDate(ms: number): ISODate {
  return NY_DATE_FORMATTER.format(new Date(ms));
}

export function isNyWeekend(ms: number): boolean {
  const wd = NY_WEEKDAY_FORMATTER.format(new Date(ms));
  return wd === "Sat" || wd === "Sun";
}

/**
 * Accepts only finalized COMEX GC=F daily bars:
 * - Excludes Saturday/Sunday bars (Sunday 18:00 ET Globex opens)
 * - Excludes any bar whose America/New_York date >= current America/New_York date
 * - Excludes a live regularMarketTime bar < 6h old (guards NY midnight rollover skew)
 */
export function isFinalizedYahooGoldBar(
  barTimestampSec: number,
  nowMs: number,
  regularMarketTimeSec?: number,
): { finalized: boolean; nyDate: ISODate } {
  const barMs = barTimestampSec * 1000;
  const nyDate = formatNyDate(barMs);
  const currentNyDate = formatNyDate(nowMs);
  if (isNyWeekend(barMs)) {
    return { finalized: false, nyDate };
  }
  if (nyDate >= currentNyDate) {
    return { finalized: false, nyDate };
  }
  if (
    typeof regularMarketTimeSec === "number" &&
    Number.isFinite(regularMarketTimeSec) &&
    barTimestampSec === regularMarketTimeSec &&
    nowMs - barMs < 6 * 3_600_000
  ) {
    return { finalized: false, nyDate };
  }
  return { finalized: true, nyDate };
}

/**
 * Computes true rolling 24h percentage change against the closest valid
 * timestamped candle point within ±1h of `targetSec` (`nowSec - 86400`).
 */
export function computeRolling24hChangeFromCandles(
  currentPriceUsd: number,
  targetSec: number,
  candles: readonly RollingCandlePoint[],
  intervalSec: number,
): number | null {
  if (!Number.isFinite(currentPriceUsd) || currentPriceUsd <= 0) return null;
  let bestPrice: number | null = null;
  let bestDiff = Number.POSITIVE_INFINITY;

  for (const candle of candles) {
    if (!Number.isFinite(candle.timeSec)) continue;
    if (Number.isFinite(candle.open) && candle.open > 0) {
      const diff = Math.abs(candle.timeSec - targetSec);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestPrice = candle.open;
      }
    }
    if (Number.isFinite(candle.close) && candle.close > 0 && intervalSec > 0) {
      const diff = Math.abs(candle.timeSec + intervalSec - targetSec);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestPrice = candle.close;
      }
    }
  }

  if (bestPrice === null || bestDiff > ROLLING_24H_MAX_TOLERANCE_SEC) {
    return null;
  }
  return ((currentPriceUsd / bestPrice) - 1) * 100;
}

function resolveNowMs(nowIso?: ISOTimestamp): number {
  const parsed = nowIso ? Date.parse(nowIso) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : Date.now();
}

async function fetchCoinbaseRolling24hChange(
  priceUsd: number,
  nowMs: number,
  deps: VendorDeps,
): Promise<number | null> {
  const targetSec = Math.floor(nowMs / 1000) - ROLLING_24H_SEC;
  const startIso = new Date((targetSec - ROLLING_24H_MAX_TOLERANCE_SEC) * 1000).toISOString();
  const endIso = new Date((targetSec + ROLLING_24H_MAX_TOLERANCE_SEC) * 1000).toISOString();
  const url = `https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=${ROLLING_CANDLE_INTERVAL_SEC}&start=${encodeURIComponent(startIso)}&end=${encodeURIComponent(endIso)}`;

  try {
    const raw = await fetchJsonWithRetry<unknown>(url, {}, { ...deps, maxRetries: 0 });
    if (!Array.isArray(raw)) return null;
    const candles: RollingCandlePoint[] = [];
    for (const item of raw) {
      if (!Array.isArray(item) || item.length < 5) continue;
      const timeSec = parseStrictFiniteNumber(item[0]);
      const open = parseStrictFiniteNumber(item[3]);
      const close = parseStrictFiniteNumber(item[4]);
      if (timeSec !== null && open !== null && close !== null) {
        candles.push({ timeSec, open, close });
      }
    }
    return computeRolling24hChangeFromCandles(
      priceUsd,
      targetSec,
      candles,
      ROLLING_CANDLE_INTERVAL_SEC,
    );
  } catch {
    return null;
  }
}

async function fetchKrakenRolling24hChange(
  priceUsd: number,
  nowMs: number,
  deps: VendorDeps,
): Promise<number | null> {
  const targetSec = Math.floor(nowMs / 1000) - ROLLING_24H_SEC;
  const sinceSec = targetSec - ROLLING_24H_MAX_TOLERANCE_SEC;
  const url = `https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=15&since=${sinceSec}`;

  try {
    const payload = await fetchJsonWithRetry<{
      error?: string[];
      result?: Record<string, unknown>;
    }>(url, {}, { ...deps, maxRetries: 0 });
    if (payload.error && payload.error.length > 0) return null;
    const rawBars =
      payload.result?.XXBTZUSD ??
      Object.entries(payload.result ?? {}).find(([k]) => k !== "last")?.[1];
    if (!Array.isArray(rawBars)) return null;

    const candles: RollingCandlePoint[] = [];
    for (const item of rawBars) {
      if (!Array.isArray(item) || item.length < 5) continue;
      const timeSec = parseStrictFiniteNumber(item[0]);
      const open = parseStrictFiniteNumber(item[1]);
      const close = parseStrictFiniteNumber(item[4]);
      if (timeSec !== null && open !== null && close !== null) {
        candles.push({ timeSec, open, close });
      }
    }
    return computeRolling24hChangeFromCandles(
      priceUsd,
      targetSec,
      candles,
      ROLLING_CANDLE_INTERVAL_SEC,
    );
  } catch {
    return null;
  }
}

export async function fetchCoinbaseSpot(
  deps: VendorDeps = {},
): Promise<LiveSpotQuote> {
  const liveDeps = withLiveDefaults(deps);
  const nowIso = liveDeps.nowIso ?? new Date().toISOString();
  const nowMs = resolveNowMs(nowIso);
  try {
    // Coinbase Advanced Trade public product endpoint returns exact live price
    // AND true rolling 24h percentage change in a single request (unlike
    // Exchange /stats `open`, which resets at 00:00 UTC).
    const product = await fetchJsonWithRetry<{
      price?: string;
      price_percentage_change_24h?: string;
    }>(
      "https://api.coinbase.com/api/v3/brokerage/market/products/BTC-USD",
      {},
      liveDeps,
    );
    const priceUsd = parseStrictFiniteNumber(product.price);
    if (priceUsd === null || priceUsd <= 100 || priceUsd >= 100_000_000) {
      throw new Error(`Invalid Coinbase v3 product price: ${product.price}`);
    }
    const change24hPct =
      parseStrictFiniteNumber(product.price_percentage_change_24h) ??
      (await fetchCoinbaseRolling24hChange(priceUsd, nowMs, liveDeps));
    return {
      priceUsd,
      change24hPct,
      source: "coinbase",
      asOf: nowIso,
    };
  } catch {
    const ticker = await fetchJsonWithRetry<{ price?: string; time?: string }>(
      "https://api.exchange.coinbase.com/products/BTC-USD/ticker",
      {},
      liveDeps,
    );
    const priceUsd = parseStrictFiniteNumber(ticker.price);
    if (priceUsd === null || priceUsd <= 100 || priceUsd >= 100_000_000) {
      throw new Error(`Invalid Coinbase ticker price: ${ticker.price}`);
    }
    const change24hPct = await fetchCoinbaseRolling24hChange(
      priceUsd,
      nowMs,
      liveDeps,
    );
    return {
      priceUsd,
      change24hPct,
      source: "coinbase",
      asOf: nowIso,
    };
  }
}

export async function fetchKrakenSpot(
  deps: VendorDeps = {},
): Promise<LiveSpotQuote> {
  const liveDeps = withLiveDefaults(deps);
  const nowIso = liveDeps.nowIso ?? new Date().toISOString();
  const nowMs = resolveNowMs(nowIso);
  const payload = await fetchJsonWithRetry<{
    error?: string[];
    result?: Record<string, { c?: [string, string]; o?: string }>;
  }>("https://api.kraken.com/0/public/Ticker?pair=XBTUSD", {}, liveDeps);

  if (payload.error && payload.error.length > 0) {
    throw new Error(`Kraken API error: ${payload.error.join(", ")}`);
  }

  const pairData = payload.result?.XXBTZUSD ?? Object.values(payload.result ?? {})[0];
  const priceUsd = parseStrictFiniteNumber(pairData?.c?.[0]);
  if (priceUsd === null || priceUsd <= 100 || priceUsd >= 100_000_000) {
    throw new Error(`Invalid Kraken XBTUSD price: ${JSON.stringify(pairData)}`);
  }

  // Kraken Ticker `o` is today's 00:00 UTC open (intraday, not rolling 24h).
  // Compute true rolling 24h change from 15m OHLC candles instead.
  const change24hPct = await fetchKrakenRolling24hChange(
    priceUsd,
    nowMs,
    liveDeps,
  );

  return {
    priceUsd,
    change24hPct,
    source: "kraken",
    asOf: nowIso,
  };
}

export async function fetchCoinGeckoSpot(
  env: VendorEnvConfig = {},
  deps: VendorDeps = {},
): Promise<LiveSpotQuote> {
  const liveDeps = withLiveDefaults(deps);
  const nowIso = liveDeps.nowIso ?? new Date().toISOString();
  const headers: Record<string, string> = {};
  if (env.coinGeckoApiKey) {
    headers["x-cg-demo-api-key"] = env.coinGeckoApiKey;
  }
  const payload = await fetchJsonWithRetry<{
    bitcoin?: { usd?: number; usd_24h_change?: number };
  }>(
    "https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd&include_24hr_change=true",
    headers,
    liveDeps,
  );

  const priceUsd = Number(payload.bitcoin?.usd);
  if (!Number.isFinite(priceUsd) || priceUsd <= 100 || priceUsd >= 100_000_000) {
    throw new Error(`Invalid CoinGecko price: ${JSON.stringify(payload)}`);
  }
  const rawChange = payload.bitcoin?.usd_24h_change;
  const change24hPct =
    typeof rawChange === "number" && Number.isFinite(rawChange) ? rawChange : null;

  return {
    priceUsd,
    change24hPct,
    source: "coingecko",
    asOf: nowIso,
  };
}

/**
 * Live BTC spot failover chain: Coinbase Exchange -> Kraken -> CoinGecko.
 */
export async function fetchLiveBtcSpot(
  env: VendorEnvConfig = {},
  deps: VendorDeps = {},
): Promise<LiveSpotQuote> {
  const liveDeps = withLiveDefaults(deps);
  const errors: string[] = [];

  for (const [name, fn] of [
    ["coinbase", () => fetchCoinbaseSpot(liveDeps)],
    ["kraken", () => fetchKrakenSpot(liveDeps)],
    ["coingecko", () => fetchCoinGeckoSpot(env, liveDeps)],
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
  const liveDeps = withLiveDefaults(deps);
  const nowIso = liveDeps.nowIso ?? new Date().toISOString();
  const text = await fetchTextWithRetry(
    "https://mempool.space/api/blocks/tip/height",
    {},
    liveDeps,
  );
  const height = Number(text.trim());
  if (!Number.isInteger(height) || height <= 0) {
    throw new Error(`Invalid mempool.space block height: ${text}`);
  }
  return {
    height,
    source: "mempool.space",
    asOf: nowIso,
  };
}

function extractNumericQuote(payload: unknown): number | null {
  if (
    typeof payload === "number" &&
    Number.isFinite(payload) &&
    payload > 100 &&
    payload < 100_000
  ) {
    return payload;
  }
  if (!payload || typeof payload !== "object") return null;
  const obj = payload as Record<string, unknown>;

  for (const key of ["price", "last", "close", "xauusd", "XAUUSD", "usd", "value"]) {
    const val = Number(obj[key]);
    if (Number.isFinite(val) && val > 100 && val < 100_000) return val;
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
  const goldQuoteUrl = env.goldQuoteUrl?.trim();
  if (!goldQuoteUrl) return null;

  const liveDeps = withLiveDefaults(deps);
  const headers: Record<string, string> = {};
  if (env.goldQuoteApiKey) {
    headers["X-API-Key"] = env.goldQuoteApiKey;
  }
  const payload = await fetchJsonWithRetry<unknown>(
    goldQuoteUrl,
    headers,
    liveDeps,
  );
  const priceUsd = extractNumericQuote(payload);
  if (priceUsd === null) {
    throw new Error("Could not extract valid gold price from GOLD_QUOTE_URL payload");
  }

  const nowIso = liveDeps.nowIso ?? new Date().toISOString();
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
  const expectedOrigin = new URL(base).origin;
  const MAX_COINMETRICS_PAGES = 50;
  const sleepImpl = deps.sleepImpl ?? defaultSleep;

  const params = new URLSearchParams({
    assets: "btc",
    metrics: "PriceUSD,CapMVRVCur,BlkCnt,HashRate",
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
    page += 1;

    const rawNext = payload.next_page_url ?? null;
    if (rawNext) {
      if (page >= MAX_COINMETRICS_PAGES) {
        throw new Error(
          `Coin Metrics pagination exceeded ${MAX_COINMETRICS_PAGES} pages`,
        );
      }
      const parsedNext = new URL(rawNext, base);
      if (parsedNext.origin !== expectedOrigin) {
        throw new Error(
          `Refusing cross-origin Coin Metrics next_page_url: ${parsedNext.origin}`,
        );
      }
      nextUrl = parsedNext.toString();
    } else {
      nextUrl = null;
    }
  }

  const out: CoinMetricsDailyBar[] = [];
  for (const row of rawRows) {
    const date = String(row.time ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const priceUsd = parseStrictFiniteNumber(row.PriceUSD);
    if (priceUsd === null || priceUsd <= 0) continue;

    const rawMvrv = parseStrictFiniteNumber(row.CapMVRVCur);
    const mvrv = rawMvrv !== null && rawMvrv > 0 ? rawMvrv : null;
    const realizedPrice = mvrv !== null ? priceUsd / mvrv : null;
    const parsedBlkCnt = parseStrictFiniteNumber(row.BlkCnt);
    if (parsedBlkCnt === null || parsedBlkCnt < 0.5) {
      continue;
    }
    const blkCnt = Math.round(parsedBlkCnt);
    const rawHashRate = parseStrictFiniteNumber(row.HashRate);
    const hashRate = rawHashRate !== null && rawHashRate > 0 ? rawHashRate : null;

    out.push({
      date,
      priceUsd,
      mvrv,
      realizedPrice,
      blkCnt,
      hashRate,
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
  const parsedNowMs = deps.nowIso ? Date.parse(deps.nowIso) : Number.NaN;
  const nowMs = Number.isFinite(parsedNowMs) ? parsedNowMs : Date.now();
  const period2 = Math.floor(nowMs / 1000) + 86_400;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/GC=F?period1=${period1}&period2=${period2}&interval=1d`;

  const payload = await fetchJsonWithRetry<{
    chart?: {
      result?: Array<{
        meta?: { regularMarketTime?: number };
        timestamp?: number[];
        indicators?: { quote?: Array<{ close?: Array<number | null> }> };
      }>;
    };
  }>(url, { "User-Agent": "Mozilla/5.0" }, deps);

  const result = payload.chart?.result?.[0];
  const timestamps = result?.timestamp;
  const closes = result?.indicators?.quote?.[0]?.close;
  const regularMarketTime = result?.meta?.regularMarketTime;
  if (!Array.isArray(timestamps) || !Array.isArray(closes)) {
    throw new Error("Unexpected Yahoo Finance GC=F response shape");
  }

  const goldByDate = new Map<ISODate, number>();
  for (let i = 0; i < timestamps.length; i += 1) {
    const ts = timestamps[i];
    const close = closes[i];
    if (
      typeof ts !== "number" ||
      !Number.isFinite(ts) ||
      typeof close !== "number" ||
      !Number.isFinite(close) ||
      close <= 0
    ) {
      continue;
    }
    const { finalized, nyDate } = isFinalizedYahooGoldBar(
      ts,
      nowMs,
      regularMarketTime,
    );
    if (!finalized) continue;
    goldByDate.set(nyDate, Math.round(close * 10_000) / 10_000);
  }
  return goldByDate;
}

/* -------------------------------------------------------------------------- */
/* Zero-API-Key FRED Macro Liquidity Feed (WALCL, WTREGEN, RRPONTSYD, NFCI)   */
/* -------------------------------------------------------------------------- */

export interface FredMacroMaps {
  walclByRelease: Map<ISODate, FredObservation>;
  wtregenByRelease: Map<ISODate, FredObservation>;
  rrpByRelease: Map<ISODate, FredObservation>;
  nfciByRelease: Map<ISODate, FredObservation>;
}

/**
 * Fetches zero-API-key FRED public CSVs for Fed Net Liquidity + NFCI and shifts
 * historical observation dates forward by actual publication lags (+1d / +5d).
 */
export async function fetchFredMacroMaps(
  deps: VendorDeps = {},
): Promise<FredMacroMaps> {
  const fetchCsv = (id: string) =>
    fetchTextWithRetry(
      `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${encodeURIComponent(id)}`,
      { Accept: "text/csv,text/plain,*/*" },
      deps,
    );

  const [walclCsv, wtregenCsv, rrpCsv, nfciCsv] = await Promise.all([
    fetchCsv("WALCL"),
    fetchCsv("WTREGEN"),
    fetchCsv("RRPONTSYD"),
    fetchCsv("NFCI"),
  ]);

  const walclByRelease = parseFredCsvWithPublicationLag(
    walclCsv,
    FRED_PUBLICATION_LAGS.WALCL,
  );
  const wtregenByRelease = parseFredCsvWithPublicationLag(
    wtregenCsv,
    FRED_PUBLICATION_LAGS.WTREGEN,
  );
  const rrpByRelease = parseFredCsvWithPublicationLag(
    rrpCsv,
    FRED_PUBLICATION_LAGS.RRPONTSYD,
  );
  const nfciByRelease = parseFredCsvWithPublicationLag(
    nfciCsv,
    FRED_PUBLICATION_LAGS.NFCI,
  );

  if (
    walclByRelease.size === 0 ||
    wtregenByRelease.size === 0 ||
    rrpByRelease.size === 0 ||
    nfciByRelease.size === 0
  ) {
    throw new Error(
      `FRED CSV parsed 0 observations (WALCL=${walclByRelease.size}, WTREGEN=${wtregenByRelease.size}, RRPONTSYD=${rrpByRelease.size}, NFCI=${nfciByRelease.size})`,
    );
  }

  return {
    walclByRelease,
    wtregenByRelease,
    rrpByRelease,
    nfciByRelease,
  };
}

/* -------------------------------------------------------------------------- */
/* Non-US-Geoblocked BTC Perp Funding Feeds (Deribit Primary + Kraken Backup) */
/* -------------------------------------------------------------------------- */

export interface DailyFundingBar {
  annualizedPct: number;
  sampleHours: number;
  source: "deribit" | "kraken-futures";
}

export interface LiveFundingQuote {
  annualizedPct: number;
  source: "deribit" | "kraken-futures";
  asOf: ISOTimestamp;
}

export async function fetchDeribitDailyFundingSince(
  startDate: ISODate,
  endDate: ISODate,
  deps: VendorDeps = {},
): Promise<Map<ISODate, DailyFundingBar>> {
  const startMs = Date.parse(`${startDate}T00:00:00Z`);
  const endMs = Date.parse(`${endDate}T23:59:59Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    return new Map();
  }

  const sleepImpl = deps.sleepImpl ?? defaultSleep;
  const chunkMs = 28 * 86_400_000;
  const hourlyByDay = new Map<ISODate, number[]>();

  let cursor = startMs;
  let chunkIdx = 0;
  while (cursor <= endMs) {
    if (chunkIdx > 0) await sleepImpl(150);
    const chunkEnd = Math.min(endMs, cursor + chunkMs - 1);
    // Deribit treats `start_timestamp` as strictly exclusive (`timestamp > start_timestamp`),
    // so subtract 1ms to include the 00:00:00.000Z boundary print on startDate/chunk boundaries.
    const queryStart = Math.max(0, cursor - 1);
    const url = `https://www.deribit.com/api/v2/public/get_funding_rate_history?instrument_name=BTC-PERPETUAL&start_timestamp=${queryStart}&end_timestamp=${chunkEnd}`;
    const payload = await fetchJsonWithRetry<{
      result?: Array<{ timestamp?: number; interest_1h?: number }>;
    }>(url, {}, deps);

    const rows = Array.isArray(payload.result) ? payload.result : [];
    for (const r of rows) {
      if (
        typeof r.timestamp !== "number" ||
        !Number.isFinite(r.timestamp) ||
        r.timestamp < cursor ||
        r.timestamp > chunkEnd ||
        typeof r.interest_1h !== "number" ||
        !Number.isFinite(r.interest_1h)
      ) {
        continue;
      }
      const day = new Date(r.timestamp).toISOString().slice(0, 10);
      let list = hourlyByDay.get(day);
      if (!list) {
        list = [];
        hourlyByDay.set(day, list);
      }
      list.push(r.interest_1h);
    }

    cursor = chunkEnd + 1;
    chunkIdx += 1;
  }

  const out = new Map<ISODate, DailyFundingBar>();
  for (const [day, rates] of hourlyByDay.entries()) {
    if (rates.length < 12) continue;
    const annPct = normalizeHourlyFundingRatesToAnnualizedPct(rates);
    if (annPct !== null) {
      out.set(day, {
        annualizedPct: Math.round(annPct * 10_000) / 10_000,
        sampleHours: rates.length,
        source: "deribit",
      });
    }
  }
  return out;
}

export async function fetchKrakenDailyFundingSince(
  startDate: ISODate,
  deps: VendorDeps = {},
): Promise<Map<ISODate, DailyFundingBar>> {
  const url =
    "https://futures.kraken.com/derivatives/api/v4/historicalfundingrates?symbol=PF_XBTUSD";
  const payload = await fetchJsonWithRetry<{
    result?: string;
    rates?: Array<{ timestamp?: string; relativeFundingRate?: number }>;
  }>(url, {}, deps);

  const rates = Array.isArray(payload.rates) ? payload.rates : [];
  const hourlyByDay = new Map<ISODate, number[]>();
  for (const r of rates) {
    if (
      typeof r.timestamp !== "string" ||
      typeof r.relativeFundingRate !== "number" ||
      !Number.isFinite(r.relativeFundingRate)
    ) {
      continue;
    }
    const day = r.timestamp.slice(0, 10);
    if (day < startDate) continue;
    let list = hourlyByDay.get(day);
    if (!list) {
      list = [];
      hourlyByDay.set(day, list);
    }
    list.push(r.relativeFundingRate);
  }

  const out = new Map<ISODate, DailyFundingBar>();
  for (const [day, list] of hourlyByDay.entries()) {
    if (list.length < 12) continue;
    const annPct = normalizeHourlyFundingRatesToAnnualizedPct(list);
    if (annPct !== null) {
      out.set(day, {
        annualizedPct: Math.round(annPct * 10_000) / 10_000,
        sampleHours: list.length,
        source: "kraken-futures",
      });
    }
  }
  return out;
}

/**
 * Daily funding failover chain: Deribit BTC-PERPETUAL primary -> Kraken Futures PF_XBTUSD backup.
 */
export async function fetchDailyFundingSince(
  startDate: ISODate,
  endDate: ISODate,
  deps: VendorDeps = {},
): Promise<Map<ISODate, DailyFundingBar>> {
  try {
    const primary = await fetchDeribitDailyFundingSince(startDate, endDate, deps);
    if (primary.size > 0) return primary;
  } catch {
    // Fall through to Kraken Futures backup
  }
  return fetchKrakenDailyFundingSince(startDate, deps);
}

/**
 * Live 5-min funding failover chain: Deribit BTC-PERPETUAL ticker -> Kraken Futures PF_XBTUSD ticker.
 * Both are strictly normalized to identical annualized %/yr units.
 */
export async function fetchLiveFundingRate(
  deps: VendorDeps = {},
): Promise<LiveFundingQuote> {
  const liveDeps = withLiveDefaults(deps);
  const nowIso = liveDeps.nowIso ?? new Date().toISOString();
  const errors: string[] = [];

  try {
    const dPayload = await fetchJsonWithRetry<{
      result?: { funding_8h?: number; current_funding?: number };
    }>(
      "https://www.deribit.com/api/v2/public/ticker?instrument_name=BTC-PERPETUAL",
      {},
      liveDeps,
    );
    const rate8h = parseStrictFiniteNumber(dPayload.result?.funding_8h);
    const annPct =
      rate8h !== null ? normalize8hFundingRateToAnnualizedPct(rate8h) : null;
    if (annPct === null) {
      throw new Error(`Invalid Deribit funding_8h: ${dPayload.result?.funding_8h}`);
    }
    return {
      annualizedPct: Math.round(annPct * 10_000) / 10_000,
      source: "deribit",
      asOf: nowIso,
    };
  } catch (err) {
    errors.push(`deribit: ${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    const kPayload = await fetchJsonWithRetry<{
      tickers?: Array<{
        symbol?: string;
        fundingRate?: number;
        markPrice?: number;
      }>;
    }>("https://futures.kraken.com/derivatives/api/v3/tickers", {}, liveDeps);
    const pf = kPayload.tickers?.find((t) => t.symbol === "PF_XBTUSD");
    const fundingUsd = parseStrictFiniteNumber(pf?.fundingRate);
    const markPrice = parseStrictFiniteNumber(pf?.markPrice);
    if (fundingUsd === null || markPrice === null || markPrice <= 0) {
      throw new Error(`Invalid Kraken PF_XBTUSD fundingRate/markPrice`);
    }
    const hourlyRel = fundingUsd / markPrice;
    const annPct = normalizeHourlyFundingRatesToAnnualizedPct([hourlyRel]);
    if (annPct === null) {
      throw new Error("Could not normalize Kraken funding rate");
    }
    return {
      annualizedPct: Math.round(annPct * 10_000) / 10_000,
      source: "kraken-futures",
      asOf: nowIso,
    };
  } catch (err) {
    errors.push(
      `kraken-futures: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  throw new Error(`All BTC funding vendors failed (${errors.join("; ")})`);
}
