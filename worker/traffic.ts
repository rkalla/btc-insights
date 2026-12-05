import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import type {
  TrafficBucket,
  TrafficDocument,
  TrafficRankedItem,
  TrafficStatusCounts,
} from "../shared/types.ts";
import {
  LockContentionError,
  readJsonIfExists,
  withLockfile,
  writeAtomicFileWithGzip,
  writeAtomicJson,
} from "./vendors.ts";

const MONTHS: Readonly<Record<string, number>> = {
  Jan: 0,
  Feb: 1,
  Mar: 2,
  Apr: 3,
  May: 4,
  Jun: 5,
  Jul: 6,
  Aug: 7,
  Sep: 8,
  Oct: 9,
  Nov: 10,
  Dec: 11,
};

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const TOP_LIST_LIMIT = 12;

/**
 * Matches btc_insights log_format:
 *   $remote_addr - $remote_user [$time_local] "$request" $status $body_bytes_sent "$http_referer" "$http_user_agent" "$http_x_forwarded_for" "$host"
 * Also matches standard nginx combined logs (without the last two quoted fields).
 * Quoted groups support backslash-escaped quotes so malformed/hostile UAs do not break parsing.
 */
const NGINX_LINE_RE =
  /^(\S+)\s+\S+\s+\S+\s+\[([^\]]+)\]\s+"((?:[^"\\]|\\.)*)"\s+(\d{3})\s+\S+\s+"((?:[^"\\]|\\.)*)"\s+"((?:[^"\\]|\\.)*)"(?:\s+"((?:[^"\\]|\\.)*)"(?:\s+"((?:[^"\\]|\\.)*)")?)?$/;

const NGINX_STAMP_RE =
  /^(\d{2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2})\s+([+-])(\d{2})(\d{2})$/;

const ACCESS_LOG_FILE_RE = /^access\.log(?:\.\d+(?:\.gz)?)?$/;

const SELF_HOSTS = new Set<string>([
  "btcinsights.app",
  "www.btcinsights.app",
  "localhost",
  "127.0.0.1",
]);

const FEED_PATHS = new Set<string>([
  "/data/live.json",
  "/data/summary.json",
  "/data/history.json",
  "/data/models.json",
  "/data/traffic.json",
  "/llms.txt",
]);

const CANONICAL_PAGE_ALIASES: Readonly<Record<string, string>> = {
  "/": "/",
  "/index.html": "/",
  "/insights": "/insights",
  "/insights/": "/insights",
  "/insights/index.html": "/insights",
  "/visitors": "/visitors/",
  "/visitors/": "/visitors/",
  "/visitors/index.html": "/visitors/",
  "/this-week": "/this-week/",
  "/this-week/": "/this-week/",
  "/this-week/index.html": "/this-week/",
  "/evidence": "/evidence/",
  "/evidence/": "/evidence/",
  "/evidence/index.html": "/evidence/",
  "/settings.html": "/settings.html",
};

const CRAWLER_META_PATHS = new Set<string>(["/robots.txt", "/sitemap.xml"]);

const STATIC_ASSET_PREFIXES = ["/assets/", "/fonts/"];

const STATIC_ASSET_EXT_RE =
  /\.(?:js|mjs|css|woff2?|ttf|eot|png|jpe?g|gif|webp|avif|ico|svg|map|webmanifest|gz)$/i;

const SCANNER_PATH_RE =
  /(?:^|\/)(?:wp-admin|wp-login(?:\.php)?|wp-content|wp-includes|xmlrpc\.php|phpmyadmin|pma|myadmin|cgi-bin|boaform|vendor\/phpunit|admin\.php|setup\.php|phpinfo(?:\.php)?|config\.php|shell\.php|eval-stdin\.php|actuator|solr|manager\/html|autodiscover|owa|ecp|etc\/passwd)(?:$|\/|\?)|(?:^|\/)\.(?!well-known(?:\/|$))[^/]+|(?:\.\.(?:\/|\\|$))/i;

const SCANNER_UA_RE =
  /^https?:\/\/|\b(?:nikto|sqlmap|nmap|masscan|zgrab|nuclei|acunetix|nessus|openvas|gobuster|dirbuster|feroxbuster|ffuf|wpscan|censys|shodan|expanse|paloaltonetworks|internetmeasurement|l9explore|l9tcpid|zmeu|morfeus|jorgee)\b/i;

const AI_AGENT_UA_RE =
  /gptbot|oai-searchbot|chatgpt-user|claudebot|claude-web|claude-searchbot|claude-user|anthropic|perplexitybot|perplexity-user|bytespider|ccbot|meta-externalagent|meta-externalfetcher|amazonbot|applebot-extended|cohere-ai|diffbot|youbot|mistralai-user|deepseek|groq|curl\/|wget\/|python-requests|python-urllib|aiohttp|httpx|go-http-client|node-fetch|undici|axios\/|got\/|libwww|okhttp|scrapy|headlesschrome|playwright|puppeteer|phantomjs|^java\/|apache-httpclient|httpie|insomnia|postman|ruby|php\//i;

const SEARCH_BOT_UA_RE =
  /googlebot|google-inspectiontool|adsbot-google|mediapartners-google|bingbot|msnbot|duckduckbot|applebot(?!-extended)|yandex(?:bot|images|mobilebot)?|baiduspider|sogou|yahoo!\s*slurp|\bslurp\b|qwantify|seznambot|petalbot|naverbot|mojeekbot|kagibot/i;

const GENERIC_BOT_UA_RE =
  /bot\b|crawler|spider|ahrefs|semrush|mj12bot|dotbot|screaming frog|uptime|monitoring|check_http|statuscake|pingdom|datadog|newrelic|betterstack|btc-friday-check|domainmonitor|coincreator/i;

const BROWSER_UA_RE = /Mozilla\/|Opera\/|Safari\//i;

const HOSTNAME_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

const IPV4_LITERAL_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

export type TrafficCategory =
  | "human"
  | "ai_agent"
  | "search_bot"
  | "scanner"
  | "feed"
  | "asset"
  | "other";

export interface ParsedNginxLogEntry {
  remoteAddr: string;
  timestamp: Date;
  method: string;
  rawPath: string;
  path: string;
  status: number;
  referer: string;
  userAgent: string;
  forwardedFor: string;
  host: string;
}

export interface TrafficClassification {
  category: TrafficCategory;
  canonicalPath: string | null;
}

export interface RollupOptions {
  priorDaily?: readonly TrafficBucket[];
  selfHosts?: Iterable<string>;
}

export interface TrafficJobOptions {
  dataDir?: string;
  stateDir?: string;
  logDir?: string;
  now?: Date;
}

interface TrafficHistoryState {
  schemaVersion: 2;
  daily: TrafficBucket[];
}

interface MutableBucket {
  humans: number;
  uniqueSet: Set<string>;
  aiAgents: number;
  searchBots: number;
  blockedScanners: number;
  feedHits: number;
}

function createMutableBucket(): MutableBucket {
  return {
    humans: 0,
    uniqueSet: new Set<string>(),
    aiAgents: 0,
    searchBots: 0,
    blockedScanners: 0,
    feedHits: 0,
  };
}

function createEmptyStatuses(): TrafficStatusCounts {
  return { s2xx: 0, s3xx: 0, s4xx: 0, s5xx: 0 };
}

export function createEmptyTrafficDocument(
  generatedAt: string = new Date().toISOString(),
): TrafficDocument {
  const emptyStatuses = createEmptyStatuses();

  return {
    schemaVersion: 2,
    generatedAt,
    zeroPii: true,
    windowHours24: [],
    daily: [],
    totals24h: {
      humans: 0,
      uniqueVisitors: 0,
      aiAgents: 0,
      searchBots: 0,
      blockedScanners: 0,
      feedHits: 0,
    },
    totals30d: {
      humans: 0,
      uniqueVisitors: 0,
      aiAgents: 0,
      searchBots: 0,
      blockedScanners: 0,
      feedHits: 0,
    },
    topPages: [],
    topReferrers: [],
    feedBreakdown: [],
    statusCodes24h: { ...emptyStatuses },
    statusCodesAll: { ...emptyStatuses },
  };
}

function unescapeNginxField(value: string): string {
  if (!value.includes("\\")) return value;
  return value.replace(/\\"/g, '"').replace(/\\\\/g, "\\");
}

function safeDecodePath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function normalizePath(rawTarget: string): string {
  if (!rawTarget) return "";
  const stripped = rawTarget.split(/[?#]/, 1)[0] ?? "";
  if (!stripped) return "";
  return stripped.replace(/\/{2,}/g, "/");
}

export function parseNginxTimestamp(stamp: string): Date | null {
  const match = NGINX_STAMP_RE.exec(stamp.trim());
  if (!match) return null;

  const day = Number(match[1]);
  const month = MONTHS[match[2] ?? ""];
  const year = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const sign = match[7] === "-" ? -1 : 1;
  const tzHours = Number(match[8]);
  const tzMinutes = Number(match[9]);

  if (
    month === undefined ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    tzHours > 14 ||
    tzMinutes > 59
  ) {
    return null;
  }

  // Verify calendar validity (e.g. reject 30/Feb/2026) before applying timezone offset.
  const localAsUtc = new Date(
    Date.UTC(year, month, day, hour, minute, second),
  );
  if (
    localAsUtc.getUTCFullYear() !== year ||
    localAsUtc.getUTCMonth() !== month ||
    localAsUtc.getUTCDate() !== day
  ) {
    return null;
  }

  const offsetMs = sign * (tzHours * 60 + tzMinutes) * 60_000;
  return new Date(localAsUtc.getTime() - offsetMs);
}

export function parseNginxLogLine(line: string): ParsedNginxLogEntry | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  const match = NGINX_LINE_RE.exec(trimmed);
  if (!match) return null;

  const timestamp = parseNginxTimestamp(match[2] ?? "");
  if (!timestamp) return null;

  const status = Number(match[4]);
  if (!Number.isInteger(status) || status < 100 || status > 599) return null;

  const request = unescapeNginxField(match[3] ?? "").trim();
  let method = "";
  let rawPath = "";
  if (request && request !== "-") {
    const reqParts = request.split(/\s+/);
    if (reqParts.length >= 2 && /^[A-Z]+$/.test(reqParts[0] ?? "")) {
      method = reqParts[0] ?? "";
      rawPath = reqParts[1] ?? "";
    }
  }

  const path = normalizePath(rawPath);

  return {
    remoteAddr: match[1] ?? "",
    timestamp,
    method,
    rawPath,
    path,
    status,
    referer: unescapeNginxField(match[5] ?? ""),
    userAgent: unescapeNginxField(match[6] ?? ""),
    forwardedFor: unescapeNginxField(match[7] ?? ""),
    host: unescapeNginxField(match[8] ?? ""),
  };
}

function normalizeIpLiteral(raw: string): string {
  let cleaned = raw.trim().toLowerCase();
  if (cleaned.startsWith("[") && cleaned.endsWith("]")) {
    cleaned = cleaned.slice(1, -1);
  }
  if (cleaned.startsWith("::ffff:")) {
    cleaned = cleaned.slice("::ffff:".length);
  }
  return cleaned;
}

function isPublicIpAddress(raw: string): boolean {
  const ip = normalizeIpLiteral(raw);
  if (!ip || ip === "-") return false;

  if (ip.includes(":")) {
    if (!/^[0-9a-f:]+$/.test(ip)) return false;
    const colonCount = (ip.match(/:/g) ?? []).length;
    if (colonCount < 2) return false;
    if (
      ip === "::" ||
      ip === "::1" ||
      /^fe[89ab][0-9a-f]:/.test(ip) ||
      ip.startsWith("fc") ||
      ip.startsWith("fd") ||
      ip.startsWith("ff")
    ) {
      return false;
    }
    return true;
  }

  const parts = ip.split(".");
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => Number(p));
  if (
    nums.some(
      (n, idx) =>
        !/^\d{1,3}$/.test(parts[idx] ?? "") ||
        !Number.isInteger(n) ||
        n < 0 ||
        n > 255,
    )
  ) {
    return false;
  }

  const [a, b] = nums as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
  if (a === 169 && b === 254) return false; // Link-local
  if (a === 172 && b >= 16 && b <= 31) return false; // RFC 1918
  if (a === 192 && b === 168) return false; // RFC 1918
  if (a >= 224) return false; // Multicast & reserved
  return true;
}

/**
 * Extracts a forwarded public client address strictly for in-memory per-bucket
 * deduplication (Set<string>). Walks X-Forwarded-For from right to left so
 * untrusted client-prepended hops cannot spoof the proxy-appended client IP.
 */
export function extractPublicClientKey(
  forwardedFor: string | undefined,
  remoteAddr?: string,
): string | null {
  if (forwardedFor && forwardedFor !== "-") {
    const hops = forwardedFor
      .split(",")
      .map((hop) => hop.trim())
      .filter((hop) => hop.length > 0 && hop !== "-");
    for (let i = hops.length - 1; i >= 0; i -= 1) {
      const candidate = hops[i] ?? "";
      if (isPublicIpAddress(candidate)) {
        return normalizeIpLiteral(candidate);
      }
    }
  }

  if (remoteAddr && isPublicIpAddress(remoteAddr)) {
    return normalizeIpLiteral(remoteAddr);
  }

  return null;
}

/**
 * Strips paths, query strings, ports, and credentials from HTTP Referer headers,
 * returning only a validated lowercase public hostname or "direct".
 * Self-referrers, localhost, and raw IP literals are normalized to "direct".
 */
export function extractReferrerDomain(
  referer: string | undefined,
  extraSelfHosts?: ReadonlySet<string>,
): string {
  if (!referer) return "direct";
  const trimmed = referer.trim();
  if (!trimmed || trimmed === "-") return "direct";

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "direct";
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "direct";
  }

  let host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (host.startsWith("www.")) {
    host = host.slice(4);
  }

  if (!host || host.length > 253) return "direct";
  if (IPV4_LITERAL_RE.test(host) || host.includes(":")) return "direct";
  if (!HOSTNAME_RE.test(host)) return "direct";
  if (SELF_HOSTS.has(host) || SELF_HOSTS.has(`www.${host}`)) return "direct";
  if (extraSelfHosts && (extraSelfHosts.has(host) || extraSelfHosts.has(`www.${host}`))) {
    return "direct";
  }

  return host;
}

export function classifyTrafficRequest(entry: {
  method: string;
  path: string;
  status: number;
  userAgent: string;
}): TrafficClassification {
  const { method, path, status, userAgent } = entry;
  const decodedPath = safeDecodePath(path);
  const ua = userAgent.trim();

  // 1. Blocked / Automated Scanners (checked first across all methods & statuses)
  if (
    SCANNER_PATH_RE.test(path) ||
    SCANNER_PATH_RE.test(decodedPath) ||
    SCANNER_UA_RE.test(ua) ||
    (status === 403 && /^\/\./.test(decodedPath))
  ) {
    return { category: "scanner", canonicalPath: null };
  }

  const isDeliverableRead =
    (method === "GET" || method === "HEAD") &&
    (status === 200 || status === 304);

  // 2. Structured Data / API Feed Hits
  if (FEED_PATHS.has(path)) {
    if (isDeliverableRead) {
      return { category: "feed", canonicalPath: path };
    }
    return { category: "other", canonicalPath: null };
  }

  // 3. Static Asset Subresources (excluded from visit counts; still counted in HTTP status health)
  if (
    STATIC_ASSET_PREFIXES.some((prefix) => path.startsWith(prefix)) ||
    STATIC_ASSET_EXT_RE.test(path)
  ) {
    return { category: "asset", canonicalPath: null };
  }

  if (!isDeliverableRead) {
    return { category: "other", canonicalPath: null };
  }

  const canonicalPage = CANONICAL_PAGE_ALIASES[path] ?? null;
  const isCrawlerMeta = CRAWLER_META_PATHS.has(path);

  // 4. Search Crawlers vs AI Agents & Programmatic Fetchers vs Human Page Visits
  if (SEARCH_BOT_UA_RE.test(ua)) {
    if (canonicalPage || isCrawlerMeta) {
      return {
        category: "search_bot",
        canonicalPath: canonicalPage ?? path,
      };
    }
    return { category: "search_bot", canonicalPath: null };
  }

  if (
    !ua ||
    ua === "-" ||
    AI_AGENT_UA_RE.test(ua) ||
    GENERIC_BOT_UA_RE.test(ua)
  ) {
    if (canonicalPage || isCrawlerMeta) {
      return {
        category: "ai_agent",
        canonicalPath: canonicalPage ?? path,
      };
    }
    return { category: "ai_agent", canonicalPath: null };
  }

  if (canonicalPage && BROWSER_UA_RE.test(ua)) {
    return { category: "human", canonicalPath: canonicalPage };
  }

  return { category: "other", canonicalPath: null };
}

function floorToUtcHourMs(date: Date): number {
  return Math.floor(date.getTime() / HOUR_MS) * HOUR_MS;
}

function utcHourKeyFromMs(ms: number): string {
  const d = new Date(ms);
  const datePart = d.toISOString().slice(0, 13); // YYYY-MM-DDTHH
  return `${datePart}:00Z`;
}

function utcDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function recordStatus(counts: TrafficStatusCounts, status: number): void {
  if (status >= 200 && status < 300) {
    counts.s2xx += 1;
  } else if (status >= 300 && status < 400) {
    counts.s3xx += 1;
  } else if (status >= 400 && status < 500) {
    counts.s4xx += 1;
  } else if (status >= 500 && status < 600) {
    counts.s5xx += 1;
  }
}

function incrementMap(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function toRankedList(
  map: Map<string, number>,
  limit = TOP_LIST_LIMIT,
): TrafficRankedItem[] {
  return [...map.entries()]
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([key, count]) => ({ key, count }));
}

function isValidPriorBucket(item: unknown): item is TrafficBucket {
  if (!item || typeof item !== "object") return false;
  const b = item as Partial<TrafficBucket>;
  return (
    typeof b.bucket === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(b.bucket) &&
    typeof b.humans === "number" &&
    Number.isFinite(b.humans) &&
    b.humans >= 0 &&
    typeof b.uniqueVisitors === "number" &&
    Number.isFinite(b.uniqueVisitors) &&
    b.uniqueVisitors >= 0 &&
    typeof b.aiAgents === "number" &&
    Number.isFinite(b.aiAgents) &&
    b.aiAgents >= 0 &&
    typeof b.searchBots === "number" &&
    Number.isFinite(b.searchBots) &&
    b.searchBots >= 0 &&
    typeof b.blockedScanners === "number" &&
    Number.isFinite(b.blockedScanners) &&
    b.blockedScanners >= 0 &&
    typeof b.feedHits === "number" &&
    Number.isFinite(b.feedHits) &&
    b.feedHits >= 0
  );
}

function applyCategoryToBucket(
  bucket: MutableBucket,
  category: TrafficCategory,
  publicClientKey: string | null,
): void {
  switch (category) {
    case "human":
      bucket.humans += 1;
      if (publicClientKey) bucket.uniqueSet.add(publicClientKey);
      break;
    case "ai_agent":
      bucket.aiAgents += 1;
      break;
    case "search_bot":
      bucket.searchBots += 1;
      break;
    case "scanner":
      bucket.blockedScanners += 1;
      break;
    case "feed":
      bucket.feedHits += 1;
      break;
    default:
      break;
  }
}

export function rollupNginxLogs(
  logInput: string | Iterable<string>,
  now: Date = new Date(),
  options: RollupOptions = {},
): TrafficDocument {
  const lines: Iterable<string> =
    typeof logInput === "string" ? logInput.split(/\r?\n/) : logInput;

  const currentHourMs = floorToUtcHourMs(now);
  const window24StartMs = currentHourMs - 23 * HOUR_MS;
  const window24EndExclusiveMs = currentHourMs + HOUR_MS;

  const todayKey = utcDateKey(now);
  const todayUtcStartMs = Date.parse(`${todayKey}T00:00:00Z`);
  const window30StartKey = utcDateKey(new Date(todayUtcStartMs - 29 * DAY_MS));

  const extraSelfHosts = new Set<string>();
  if (options.selfHosts) {
    for (const host of options.selfHosts) {
      const normalized = host.trim().toLowerCase().replace(/^www\./, "");
      if (normalized) extraSelfHosts.add(normalized);
    }
  }

  const hourlyMap = new Map<string, MutableBucket>();
  const dailyMap = new Map<string, MutableBucket>();
  const uniques24h = new Set<string>();
  const uniques30d = new Set<string>();

  const pageCounts = new Map<string, number>();
  const referrerCounts = new Map<string, number>();
  const feedCounts = new Map<string, number>();

  const statusCodes24h = createEmptyStatuses();
  const statusCodesAll = createEmptyStatuses();

  let earliestLogDate: string | null = null;

  for (const rawLine of lines) {
    const entry = parseNginxLogLine(rawLine);
    if (!entry) continue;

    const tsMs = entry.timestamp.getTime();
    const dateKey = utcDateKey(entry.timestamp);
    if (earliestLogDate === null || dateKey < earliestLogDate) {
      earliestLogDate = dateKey;
    }

    const in24h = tsMs >= window24StartMs && tsMs < window24EndExclusiveMs;
    const in30d = dateKey >= window30StartKey && dateKey <= todayKey;

    recordStatus(statusCodesAll, entry.status);
    if (in24h) {
      recordStatus(statusCodes24h, entry.status);
    }

    const classification = classifyTrafficRequest({
      method: entry.method,
      path: entry.path,
      status: entry.status,
      userAgent: entry.userAgent,
    });

    if (
      classification.category === "asset" ||
      classification.category === "other"
    ) {
      continue;
    }

    const publicClientKey =
      classification.category === "human"
        ? extractPublicClientKey(entry.forwardedFor, entry.remoteAddr)
        : null;

    let dayBucket = dailyMap.get(dateKey);
    if (!dayBucket) {
      dayBucket = createMutableBucket();
      dailyMap.set(dateKey, dayBucket);
    }
    applyCategoryToBucket(dayBucket, classification.category, publicClientKey);

    if (in24h) {
      const hourKey = utcHourKeyFromMs(floorToUtcHourMs(entry.timestamp));
      let hourBucket = hourlyMap.get(hourKey);
      if (!hourBucket) {
        hourBucket = createMutableBucket();
        hourlyMap.set(hourKey, hourBucket);
      }
      applyCategoryToBucket(hourBucket, classification.category, publicClientKey);
      if (classification.category === "human" && publicClientKey) {
        uniques24h.add(publicClientKey);
      }
    }

    if (in30d && classification.category === "human" && publicClientKey) {
      uniques30d.add(publicClientKey);
    }

    if (classification.canonicalPath) {
      incrementMap(pageCounts, classification.canonicalPath);
    }

    if (classification.category === "feed" && classification.canonicalPath) {
      incrementMap(feedCounts, classification.canonicalPath);
    }

    if (classification.category === "human") {
      const entrySelfHosts = new Set(extraSelfHosts);
      if (entry.host && entry.host !== "-") {
        const normalizedHost = entry.host
          .split(":", 1)[0]
          ?.trim()
          .toLowerCase()
          .replace(/^www\./, "");
        if (normalizedHost) entrySelfHosts.add(normalizedHost);
      }
      const refDomain = extractReferrerDomain(entry.referer, entrySelfHosts);
      incrementMap(referrerCounts, refDomain);
    }
  }

  // Build exact 24 contiguous UTC hourly buckets ending at current UTC hour.
  const windowHours24: TrafficBucket[] = [];
  let humans24h = 0;
  let aiAgents24h = 0;
  let searchBots24h = 0;
  let blockedScanners24h = 0;
  let feedHits24h = 0;

  for (let i = 0; i < 24; i += 1) {
    const hourMs = window24StartMs + i * HOUR_MS;
    const key = utcHourKeyFromMs(hourMs);
    const b = hourlyMap.get(key);
    const bucket: TrafficBucket = {
      bucket: key,
      humans: b?.humans ?? 0,
      uniqueVisitors: b ? b.uniqueSet.size : 0,
      aiAgents: b?.aiAgents ?? 0,
      searchBots: b?.searchBots ?? 0,
      blockedScanners: b?.blockedScanners ?? 0,
      feedHits: b?.feedHits ?? 0,
    };
    windowHours24.push(bucket);
    humans24h += bucket.humans;
    aiAgents24h += bucket.aiAgents;
    searchBots24h += bucket.searchBots;
    blockedScanners24h += bucket.blockedScanners;
    feedHits24h += bucket.feedHits;
  }

  // Merge prior zero-PII daily history for dates rotated out of nginx logs.
  const priorByDate = new Map<string, TrafficBucket>();
  if (options.priorDaily) {
    for (const item of options.priorDaily) {
      if (isValidPriorBucket(item)) {
        priorByDate.set(item.bucket, {
          bucket: item.bucket,
          humans: Math.round(item.humans),
          uniqueVisitors: Math.round(item.uniqueVisitors),
          aiAgents: Math.round(item.aiAgents),
          searchBots: Math.round(item.searchBots),
          blockedScanners: Math.round(item.blockedScanners),
          feedHits: Math.round(item.feedHits),
        });
      }
    }
  }

  const allDates = new Set<string>([...dailyMap.keys(), ...priorByDate.keys()]);
  const daily: TrafficBucket[] = [];

  if (allDates.size > 0) {
    const sortedDates = [...allDates].sort();
    const firstDate = sortedDates[0]!;
    const lastDate =
      sortedDates[sortedDates.length - 1]! > todayKey
        ? sortedDates[sortedDates.length - 1]!
        : todayKey;

    const cursor = new Date(`${firstDate}T00:00:00Z`);
    const end = new Date(`${lastDate}T00:00:00Z`);
    while (cursor.getTime() <= end.getTime()) {
      const dateKey = utcDateKey(cursor);
      const current = dailyMap.get(dateKey);
      const prior = priorByDate.get(dateKey);

      if (earliestLogDate !== null && dateKey < earliestLogDate && prior) {
        daily.push(prior);
      } else if (
        earliestLogDate !== null &&
        dateKey === earliestLogDate &&
        prior &&
        current
      ) {
        // Boundary day may be partially rotated out; keep the high-water mark.
        daily.push({
          bucket: dateKey,
          humans: Math.max(prior.humans, current.humans),
          uniqueVisitors: Math.max(prior.uniqueVisitors, current.uniqueSet.size),
          aiAgents: Math.max(prior.aiAgents, current.aiAgents),
          searchBots: Math.max(prior.searchBots, current.searchBots),
          blockedScanners: Math.max(
            prior.blockedScanners,
            current.blockedScanners,
          ),
          feedHits: Math.max(prior.feedHits, current.feedHits),
        });
      } else if (current) {
        daily.push({
          bucket: dateKey,
          humans: current.humans,
          uniqueVisitors: current.uniqueSet.size,
          aiAgents: current.aiAgents,
          searchBots: current.searchBots,
          blockedScanners: current.blockedScanners,
          feedHits: current.feedHits,
        });
      } else if (prior && earliestLogDate === null) {
        daily.push(prior);
      } else {
        daily.push({
          bucket: dateKey,
          humans: 0,
          uniqueVisitors: 0,
          aiAgents: 0,
          searchBots: 0,
          blockedScanners: 0,
          feedHits: 0,
        });
      }

      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
  }

  // Compute trailing 30-day totals from daily buckets + deduplicated 30d unique set.
  let humans30d = 0;
  let aiAgents30d = 0;
  let searchBots30d = 0;
  let blockedScanners30d = 0;
  let feedHits30d = 0;
  let priorArchivedUniques30d = 0;

  for (const row of daily) {
    if (row.bucket < window30StartKey || row.bucket > todayKey) continue;
    humans30d += row.humans;
    aiAgents30d += row.aiAgents;
    searchBots30d += row.searchBots;
    blockedScanners30d += row.blockedScanners;
    feedHits30d += row.feedHits;
    if (earliestLogDate === null || row.bucket < earliestLogDate) {
      priorArchivedUniques30d += row.uniqueVisitors;
    } else if (row.bucket === earliestLogDate) {
      const currentDayUniques = dailyMap.get(earliestLogDate)?.uniqueSet.size ?? 0;
      if (row.uniqueVisitors > currentDayUniques) {
        priorArchivedUniques30d += row.uniqueVisitors - currentDayUniques;
      }
    }
  }

  const uniqueVisitors24h = uniques24h.size;
  const uniqueVisitors30d = uniques30d.size + priorArchivedUniques30d;

  // Explicitly drop in-memory IP sets before returning.
  uniques24h.clear();
  uniques30d.clear();
  for (const b of hourlyMap.values()) b.uniqueSet.clear();
  for (const b of dailyMap.values()) b.uniqueSet.clear();

  return {
    schemaVersion: 2,
    generatedAt: now.toISOString(),
    zeroPii: true,
    windowHours24,
    daily,
    totals24h: {
      humans: humans24h,
      uniqueVisitors: uniqueVisitors24h,
      aiAgents: aiAgents24h,
      searchBots: searchBots24h,
      blockedScanners: blockedScanners24h,
      feedHits: feedHits24h,
    },
    totals30d: {
      humans: humans30d,
      uniqueVisitors: uniqueVisitors30d,
      aiAgents: aiAgents30d,
      searchBots: searchBots30d,
      blockedScanners: blockedScanners30d,
      feedHits: feedHits30d,
    },
    topPages: toRankedList(pageCounts),
    topReferrers: toRankedList(referrerCounts),
    feedBreakdown: toRankedList(feedCounts, FEED_PATHS.size),
    statusCodes24h,
    statusCodesAll,
  };
}

export function listNginxAccessLogFiles(logDir: string): string[] {
  return readdirSync(logDir)
    .filter((name) => ACCESS_LOG_FILE_RE.test(name))
    .sort((a, b) => a.localeCompare(b));
}

export function* iterNginxAccessLogLines(logDir: string): Generator<string> {
  const files = listNginxAccessLogFiles(logDir);
  for (const name of files) {
    const fullPath = join(logDir, name);
    let raw: Buffer;
    try {
      raw = readFileSync(fullPath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") {
        // Rotated file vanished between readdirSync and readFileSync.
        continue;
      }
      throw err;
    }

    let text: string;
    if (name.endsWith(".gz")) {
      try {
        text = gunzipSync(raw).toString("utf8");
      } catch (err) {
        console.warn(
          `btc-insights traffic worker: skipping unreadable archive ${name}: ${(err as Error).message}`,
        );
        continue;
      }
    } else {
      text = raw.toString("utf8");
    }

    for (const line of text.split(/\r?\n/)) {
      if (line.length > 0) yield line;
    }
  }
}

export function readNginxAccessLogs(logDir: string): string[] {
  return [...iterNginxAccessLogLines(logDir)];
}

export async function runTrafficJob(
  options: TrafficJobOptions = {},
): Promise<TrafficDocument> {
  const dataDir = resolve(options.dataDir ?? process.env.DATA_DIR ?? "./dist/data");
  const stateDir = resolve(options.stateDir ?? process.env.STATE_DIR ?? "./state");
  const logDir = resolve(
    options.logDir ?? process.env.NGINX_LOG_DIR ?? "/var/log/nginx",
  );
  const now = options.now ?? new Date();

  return await withLockfile(stateDir, "traffic", async () => {
    const historyPath = join(stateDir, "traffic-history.json");
    const savedState = readJsonIfExists<TrafficHistoryState>(historyPath);
    const priorDaily =
      savedState?.schemaVersion === 2 && Array.isArray(savedState.daily)
        ? savedState.daily
        : [];

    const doc = rollupNginxLogs(iterNginxAccessLogLines(logDir), now, {
      priorDaily,
    });

    const targetPath = join(dataDir, "traffic.json");
    writeAtomicFileWithGzip(targetPath, `${JSON.stringify(doc)}\n`);

    writeAtomicJson(historyPath, {
      schemaVersion: 2,
      daily: doc.daily,
    } satisfies TrafficHistoryState);

    return doc;
  });
}

function parseTrafficCliArgs(argv: string[]): TrafficJobOptions {
  const options: TrafficJobOptions = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--data-dir" && argv[i + 1]) {
      options.dataDir = argv[i + 1];
      i += 1;
    } else if (arg === "--state-dir" && argv[i + 1]) {
      options.stateDir = argv[i + 1];
      i += 1;
    } else if (arg === "--log-dir" && argv[i + 1]) {
      options.logDir = argv[i + 1];
      i += 1;
    }
  }
  return options;
}

const isDirectRun =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  (process.argv[1].endsWith("traffic.ts") ||
    process.argv[1].endsWith("traffic.mjs"));

if (isDirectRun) {
  runTrafficJob(parseTrafficCliArgs(process.argv.slice(2)))
    .then((doc) => {
      console.log(
        `btc-insights traffic worker: generatedAt=${doc.generatedAt} humans24h=${doc.totals24h.humans} uniques24h=${doc.totals24h.uniqueVisitors} ai24h=${doc.totals24h.aiAgents} search24h=${doc.totals24h.searchBots} scanners24h=${doc.totals24h.blockedScanners} feeds24h=${doc.totals24h.feedHits}`,
      );
    })
    .catch((err) => {
      if (err instanceof LockContentionError) {
        console.warn(`btc-insights traffic worker: ${err.message}`);
        process.exit(0);
      }
      console.error(err);
      process.exit(1);
    });
}
