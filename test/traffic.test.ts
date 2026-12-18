import assert from "node:assert/strict";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { describe, test } from "vitest";
import {
  classifyTrafficRequest,
  extractPublicClientKey,
  extractReferrerDomain,
  listNginxAccessLogFiles,
  parseNginxLogLine,
  parseNginxTimestamp,
  rollupNginxLogs,
  runTrafficJob,
} from "../worker/traffic.ts";
import { LockContentionError } from "../worker/vendors.ts";

function makeLogLine(opts: {
  remoteAddr?: string;
  stamp?: string;
  method?: string;
  path?: string;
  status?: number;
  bytes?: number;
  referer?: string;
  ua?: string;
  xff?: string;
  host?: string;
}): string {
  const remoteAddr = opts.remoteAddr ?? "127.0.0.1";
  const stamp = opts.stamp ?? "05/Dec/2026:14:30:00 +0000";
  const method = opts.method ?? "GET";
  const path = opts.path ?? "/";
  const status = opts.status ?? 200;
  const bytes = opts.bytes ?? 1234;
  const referer = opts.referer ?? "-";
  const ua =
    opts.ua ??
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
  const xff = opts.xff ?? "203.0.113.10";
  const host = opts.host ?? "btcinsights.app";

  return `${remoteAddr} - - [${stamp}] "${method} ${path} HTTP/1.1" ${status} ${bytes} "${referer}" "${ua}" "${xff}" "${host}"`;
}

describe("nginx log parsing & zero-PII helpers", () => {
  test("parseNginxTimestamp handles UTC and non-UTC offsets and rejects invalid dates", () => {
    const utc = parseNginxTimestamp("05/Dec/2026:15:00:00 +0000");
    assert.equal(utc?.toISOString(), "2026-12-05T15:00:00.000Z");

    const mst = parseNginxTimestamp("05/Dec/2026:08:00:00 -0700");
    assert.equal(mst?.toISOString(), "2026-12-05T15:00:00.000Z");

    const ist = parseNginxTimestamp("05/Dec/2026:20:30:00 +0530");
    assert.equal(ist?.toISOString(), "2026-12-05T15:00:00.000Z");

    assert.equal(parseNginxTimestamp("30/Feb/2026:12:00:00 +0000"), null);
    assert.equal(parseNginxTimestamp("not-a-timestamp"), null);
  });

  test("parseNginxLogLine supports btc_insights format, combined format, and escaped quotes", () => {
    const line = makeLogLine({
      path: "/insights/?foo=bar#sec",
      referer: "https://x.com/user/status/12345?s=20",
      ua: 'Mozilla/5.0 "quoted" Safari/537.36'.replaceAll('"', '\\"'),
      xff: "198.51.100.2, 203.0.113.44",
    });
    const parsed = parseNginxLogLine(line);
    assert.ok(parsed);
    assert.equal(parsed.method, "GET");
    assert.equal(parsed.path, "/insights/");
    assert.equal(parsed.status, 200);
    assert.equal(parsed.forwardedFor, "198.51.100.2, 203.0.113.44");

    const combined =
      '203.0.113.7 - - [05/Dec/2026:14:00:00 +0000] "GET / HTTP/1.1" 200 512 "-" "Mozilla/5.0"';
    const parsedCombined = parseNginxLogLine(combined);
    assert.ok(parsedCombined);
    assert.equal(parsedCombined.remoteAddr, "203.0.113.7");
    assert.equal(parsedCombined.forwardedFor, "");

    assert.equal(parseNginxLogLine(""), null);
    assert.equal(parseNginxLogLine("garbage log line"), null);

    // Nginx escape=default hex sequences (\x22, \x5C, control bytes) without double-unescaping \\x22
    const hexEscapedLine =
      '127.0.0.1 - - [05/Dec/2026:14:30:00 +0000] "GET /insights HTTP/1.1" 200 512 "https://x.com/a\\x22b" "Mozilla/5.0 \\x22test\\x22 \\\\x22 \\x00Safari/537.36" "203.0.113.10" "btcinsights.app"';
    const parsedHex = parseNginxLogLine(hexEscapedLine);
    assert.ok(parsedHex);
    assert.equal(parsedHex.userAgent, 'Mozilla/5.0 "test" \\x22 Safari/537.36');
  });

  test("extractPublicClientKey selects rightmost public IP and rejects private/loopback ranges", () => {
    // Spoofed leftmost IP ignored in favor of rightmost proxy-appended public IP
    assert.equal(
      extractPublicClientKey("192.0.2.99, 203.0.113.42", "127.0.0.1"),
      "203.0.113.42",
    );
    // Skips trailing internal proxy hop to find rightmost public hop
    assert.equal(
      extractPublicClientKey("203.0.113.42, 10.0.0.5", "127.0.0.1"),
      "203.0.113.42",
    );
    // Strips optional port suffixes on IPv4 and bracketed IPv6
    assert.equal(
      extractPublicClientKey("203.0.113.42:54321", "127.0.0.1"),
      "203.0.113.42",
    );
    assert.equal(
      extractPublicClientKey("[2001:db8::abcd]:54321", "127.0.0.1"),
      "2001:db8::abcd",
    );
    // Normalizes IPv4-mapped IPv6 (compressed, expanded, and hex forms)
    assert.equal(
      extractPublicClientKey("::ffff:198.51.100.17", "127.0.0.1"),
      "198.51.100.17",
    );
    assert.equal(
      extractPublicClientKey("0:0:0:0:0:ffff:198.51.100.17", "127.0.0.1"),
      "198.51.100.17",
    );
    assert.equal(
      extractPublicClientKey("::ffff:c633:6411", "127.0.0.1"),
      "198.51.100.17",
    );
    assert.equal(
      extractPublicClientKey("0:0:0:0:0:ffff:127.0.0.1", "127.0.0.1"),
      null,
    );
    assert.equal(
      extractPublicClientKey("::ffff:7f00:1", "127.0.0.1"),
      null,
    );
    // Canonicalizes compressed and expanded public IPv6 identically
    assert.equal(
      extractPublicClientKey("2001:db8::abcd", "127.0.0.1"),
      "2001:db8::abcd",
    );
    assert.equal(
      extractPublicClientKey("2001:0db8:0000:0000:0000:0000:0000:abcd", "127.0.0.1"),
      "2001:db8::abcd",
    );
    // Rejects malformed, uncompressed loopback/unspecified, zone-scoped, and private IPv6
    assert.equal(extractPublicClientKey(":::", "127.0.0.1"), null);
    assert.equal(extractPublicClientKey("2001::db8::1", "127.0.0.1"), null);
    assert.equal(extractPublicClientKey("0:0:0:0:0:0:0:1", "::1"), null);
    assert.equal(extractPublicClientKey("0:0:0:0:0:0:0:0", "::1"), null);
    assert.equal(extractPublicClientKey("fe80::1%eth0", "::1"), null);
    assert.equal(extractPublicClientKey("fe80::1", "::1"), null);
    assert.equal(extractPublicClientKey("fd12:3456::1", "::1"), null);
    // Rejects RFC1918, CGNAT, loopback, link-local
    assert.equal(extractPublicClientKey("192.168.1.10", "127.0.0.1"), null);
    assert.equal(extractPublicClientKey("100.64.10.2", "10.0.0.1"), null);
    assert.equal(extractPublicClientKey("172.20.0.1", "169.254.1.1"), null);
    // Falls back to public remoteAddr when XFF is absent
    assert.equal(extractPublicClientKey("-", "198.51.100.9"), "198.51.100.9");
  });

  test("extractReferrerDomain strips paths, queries, ports, www, self-hosts, and IP literals", () => {
    assert.equal(
      extractReferrerDomain("https://x.com/rkalla/status/123456?s=20&t=secret"),
      "x.com",
    );
    assert.equal(
      extractReferrerDomain("https://www.github.com/rkalla/btc-insights?tab=1"),
      "github.com",
    );
    assert.equal(
      extractReferrerDomain("https://www.google.com/search?q=bitcoin+power+law"),
      "google.com",
    );
    assert.equal(
      extractReferrerDomain("https://news.ycombinator.com:443/item?id=99"),
      "news.ycombinator.com",
    );
    // Does not strip www. when it would leave a single TLD label
    assert.equal(extractReferrerDomain("https://www.com/page"), "www.com");
    // Self-hosts, raw IPs, invalid schemes, and empty referers collapse to "direct"
    assert.equal(extractReferrerDomain("https://btcinsights.app/"), "direct");
    assert.equal(
      extractReferrerDomain("https://www.btcinsights.app/insights"),
      "direct",
    );
    assert.equal(
      extractReferrerDomain(
        "https://staging.example.test/insights",
        new Set(["staging.example.test"]),
      ),
      "direct",
    );
    assert.equal(extractReferrerDomain("https://203.0.113.5/foo"), "direct");
    assert.equal(extractReferrerDomain("http://localhost:4173/"), "direct");
    assert.equal(extractReferrerDomain("javascript:alert(1)"), "direct");
    assert.equal(extractReferrerDomain("-"), "direct");
    assert.equal(extractReferrerDomain(""), "direct");
  });
});

describe("traffic classification", () => {
  test("separates humans, AI agents, search bots, blocked scanners, feeds, and static assets", () => {
    // Humans
    assert.deepEqual(
      classifyTrafficRequest({
        method: "GET",
        path: "/",
        status: 200,
        userAgent:
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/132.0.0.0 Safari/537.36",
      }),
      { category: "human", canonicalPath: "/" },
    );
    assert.deepEqual(
      classifyTrafficRequest({
        method: "GET",
        path: "/simulator/",
        status: 200,
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1",
      }),
      { category: "human", canonicalPath: "/simulator" },
    );
    assert.deepEqual(
      classifyTrafficRequest({
        method: "GET",
        path: "/simulator",
        status: 200,
        userAgent:
          "Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)",
      }),
      { category: "ai_agent", canonicalPath: "/simulator" },
    );
    assert.deepEqual(
      classifyTrafficRequest({
        method: "GET",
        path: "/simulator/index.html",
        status: 200,
        userAgent:
          "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
      }),
      { category: "search_bot", canonicalPath: "/simulator" },
    );
    assert.deepEqual(
      classifyTrafficRequest({
        method: "GET",
        path: "/insights/",
        status: 200,
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1",
      }),
      { category: "human", canonicalPath: "/insights" },
    );

    // AI Agents & Programmatic Fetchers
    for (const ua of [
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.2; +https://openai.com/gptbot",
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot",
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot",
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)",
      "Anthropic-AI/1.0",
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)",
      "Mozilla/5.0 (compatible; Bytespider; spider-feedback@bytedance.com)",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15 (Applebot-Extended/0.1)",
      "curl/8.5.0",
      "python-requests/2.32.3",
      "python-httpx/0.27.2",
      "Go-http-client/2.0",
    ]) {
      assert.equal(
        classifyTrafficRequest({
          method: "GET",
          path: "/",
          status: 200,
          userAgent: ua,
        }).category,
        "ai_agent",
        `Expected ai_agent for UA: ${ua}`,
      );
    }

    // Search Crawlers
    for (const ua of [
      "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
      "DuckDuckBot/1.1; (+http://duckduckgo.com/duckduckbot.html)",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.1.1 Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)",
    ]) {
      assert.equal(
        classifyTrafficRequest({
          method: "GET",
          path: "/",
          status: 200,
          userAgent: ua,
        }).category,
        "search_bot",
        `Expected search_bot for UA: ${ua}`,
      );
    }

    // Blocked / Automated Scanners
    for (const probe of [
      { path: "/wp-admin/install.php", status: 404, ua: "Mozilla/5.0" },
      { path: "/wp-login.php", status: 404, ua: "Mozilla/5.0" },
      { path: "/.env", status: 403, ua: "curl/8.5.0" },
      { path: "/%2eenv", status: 404, ua: "curl/8.5.0" },
      { path: "/.git/config", status: 403, ua: "Mozilla/5.0" },
      { path: "/phpmyadmin/index.php", status: 404, ua: "Mozilla/5.0" },
      { path: "/", status: 200, ua: "https://evil-probe.example/scan" },
      { path: "/", status: 403, ua: "sqlmap/1.8.4" },
    ]) {
      assert.equal(
        classifyTrafficRequest({
          method: "GET",
          path: probe.path,
          status: probe.status,
          userAgent: probe.ua,
        }).category,
        "scanner",
        `Expected scanner for ${probe.path} / ${probe.ua}`,
      );
    }

    // Structured Data / API Feed Hits
    for (const feedPath of [
      "/data/live.json",
      "/data/summary.json",
      "/data/history.json",
      "/data/models.json",
      "/data/traffic.json",
      "/llms.txt",
    ]) {
      assert.deepEqual(
        classifyTrafficRequest({
          method: "GET",
          path: feedPath,
          status: 200,
          userAgent: "Mozilla/5.0 Chrome/131.0.0.0",
        }),
        { category: "feed", canonicalPath: feedPath },
      );
    }

    // HEAD probes with browser UA do not inflate human page visits
    assert.deepEqual(
      classifyTrafficRequest({
        method: "HEAD",
        path: "/",
        status: 200,
        userAgent:
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/132.0.0.0 Safari/537.36",
      }),
      { category: "other", canonicalPath: null },
    );

    // Static assets excluded from visit counts
    assert.equal(
      classifyTrafficRequest({
        method: "GET",
        path: "/assets/index-ABC123.js",
        status: 200,
        userAgent: "Mozilla/5.0 Chrome/131.0.0.0",
      }).category,
      "asset",
    );
  });
});

describe("rollupNginxLogs hourly/daily bucketing & zero-PII guarantees", () => {
  test("aggregates 24h hourly buckets, multi-day history, deduplicated uniques, referrers, feeds, statuses, and zero PII", () => {
    const now = new Date("2026-12-05T15:20:00Z");

    const lines = [
      // Earlier day (Dec 2, 2026) — outside 24h, inside 30d
      makeLogLine({
        stamp: "02/Dec/2026:10:15:00 +0000",
        path: "/",
        referer: "https://github.com/rkalla/btc-insights",
        xff: "203.0.113.10",
      }),
      makeLogLine({
        stamp: "02/Dec/2026:11:00:00 +0000",
        path: "/data/summary.json",
        ua: "curl/8.5.0",
        xff: "198.51.100.5",
      }),

      // Last 24h: Dec 5 13:00Z — same human IP visits twice (1 unique in hour, 2 human visits)
      makeLogLine({
        stamp: "05/Dec/2026:13:05:00 +0000",
        path: "/",
        referer: "https://x.com/bitcoin/status/999?s=20",
        xff: "203.0.113.10",
      }),
      makeLogLine({
        stamp: "05/Dec/2026:13:45:00 +0000",
        path: "/insights",
        referer: "https://btcinsights.app/",
        xff: "203.0.113.10",
      }),
      // Same visitor again at 14:10Z -> 1 unique in 14:00Z, STILL 1 unique across 24h when combined with 13:00Z
      makeLogLine({
        stamp: "05/Dec/2026:14:10:00 +0000",
        path: "/insights/",
        referer: "-",
        xff: "203.0.113.10",
      }),
      // Second distinct human visitor at 14:20Z (MST -0700 -> 14:20 UTC is 07:20 -0700)
      makeLogLine({
        stamp: "05/Dec/2026:07:20:00 -0700",
        path: "/index.html",
        referer: "https://www.google.com/search?q=btc+insights",
        xff: "198.51.100.88",
      }),
      // Static asset (should NOT count as human visit, SHOULD count in 2xx)
      makeLogLine({
        stamp: "05/Dec/2026:14:20:01 +0000",
        path: "/assets/main-HASH.js",
        status: 200,
        xff: "198.51.100.88",
      }),
      // 301 redirect from legacy /visitors/ -> /insights (counts in 3xx, not double-counted as human)
      makeLogLine({
        stamp: "05/Dec/2026:14:21:00 +0000",
        path: "/visitors/",
        status: 301,
        xff: "198.51.100.88",
      }),
      // AI agents
      makeLogLine({
        stamp: "05/Dec/2026:14:30:00 +0000",
        path: "/",
        ua: "Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)",
        xff: "192.0.2.50",
      }),
      makeLogLine({
        stamp: "05/Dec/2026:15:02:00 +0000",
        path: "/insights",
        ua: "Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)",
        xff: "192.0.2.51",
      }),
      // Search crawler
      makeLogLine({
        stamp: "05/Dec/2026:15:05:00 +0000",
        path: "/",
        ua: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
        xff: "192.0.2.60",
      }),
      // Blocked scanners (403 & 404)
      makeLogLine({
        stamp: "05/Dec/2026:15:08:00 +0000",
        path: "/.env",
        status: 403,
        ua: "curl/8.5.0",
        xff: "192.0.2.77",
      }),
      makeLogLine({
        stamp: "05/Dec/2026:15:09:00 +0000",
        path: "/wp-login.php",
        status: 404,
        ua: "Mozilla/5.0",
        xff: "192.0.2.78",
      }),
      makeLogLine({
        stamp: "05/Dec/2026:15:10:00 +0000",
        path: "/",
        status: 400,
        ua: "https://scanner-probe.example/check",
        xff: "192.0.2.79",
      }),
      // Structured feeds
      makeLogLine({
        stamp: "05/Dec/2026:15:12:00 +0000",
        path: "/data/live.json",
        status: 200,
        xff: "203.0.113.10",
      }),
      makeLogLine({
        stamp: "05/Dec/2026:15:14:00 +0000",
        path: "/llms.txt",
        status: 200,
        ua: "PerplexityBot/1.0",
        xff: "192.0.2.80",
      }),
      // 5xx error (counted in statusCodes5xx)
      makeLogLine({
        stamp: "05/Dec/2026:15:15:00 +0000",
        path: "/missing-backend",
        status: 502,
        xff: "192.0.2.90",
      }),
    ];

    const doc = rollupNginxLogs(lines.join("\n"), now);

    assert.equal(doc.schemaVersion, 2);
    assert.equal(doc.zeroPii, true);
    assert.equal(doc.generatedAt, "2026-12-05T15:20:00.000Z");

    // 24 contiguous UTC hourly buckets ending at 15:00Z
    assert.equal(doc.windowHours24.length, 24);
    assert.equal(doc.windowHours24[0]?.bucket, "2026-12-04T16:00Z");
    assert.equal(doc.windowHours24[23]?.bucket, "2026-12-05T15:00Z");

    const h13 = doc.windowHours24.find((b) => b.bucket === "2026-12-05T13:00Z");
    const h14 = doc.windowHours24.find((b) => b.bucket === "2026-12-05T14:00Z");
    const h15 = doc.windowHours24.find((b) => b.bucket === "2026-12-05T15:00Z");

    assert.deepEqual(h13, {
      bucket: "2026-12-05T13:00Z",
      humans: 2,
      uniqueVisitors: 1,
      aiAgents: 0,
      searchBots: 0,
      blockedScanners: 0,
      feedHits: 0,
    });
    assert.deepEqual(h14, {
      bucket: "2026-12-05T14:00Z",
      humans: 2,
      uniqueVisitors: 2,
      aiAgents: 1,
      searchBots: 0,
      blockedScanners: 0,
      feedHits: 0,
    });
    assert.deepEqual(h15, {
      bucket: "2026-12-05T15:00Z",
      humans: 0,
      uniqueVisitors: 0,
      aiAgents: 1,
      searchBots: 1,
      blockedScanners: 3,
      feedHits: 2,
    });

    // 24h totals deduplicate visitor 203.0.113.10 across 13:00Z and 14:00Z -> 2 uniques total
    assert.deepEqual(doc.totals24h, {
      humans: 4,
      uniqueVisitors: 2,
      aiAgents: 2,
      searchBots: 1,
      blockedScanners: 3,
      feedHits: 2,
    });

    // Contiguous daily history from Dec 2 through Dec 5 (including zero-filled Dec 3 & Dec 4)
    assert.deepEqual(
      doc.daily.map((d) => d.bucket),
      ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"],
    );
    assert.equal(doc.daily[0]?.humans, 1);
    assert.equal(doc.daily[0]?.feedHits, 1);
    assert.equal(doc.daily[1]?.humans, 0);

    // 30d totals deduplicate 203.0.113.10 across Dec 2 and Dec 5 -> still 2 uniques total!
    assert.deepEqual(doc.totals30d, {
      humans: 5,
      uniqueVisitors: 2,
      aiAgents: 2,
      searchBots: 1,
      blockedScanners: 3,
      feedHits: 3,
    });

    // Referrers stripped to hostname only (or "direct")
    const refMap = Object.fromEntries(
      doc.topReferrers.map((r) => [r.key, r.count]),
    );
    assert.deepEqual(refMap, {
      direct: 2,
      "github.com": 1,
      "google.com": 1,
      "x.com": 1,
    });

    // Feed breakdown
    const feedMap = Object.fromEntries(
      doc.feedBreakdown.map((f) => [f.key, f.count]),
    );
    assert.deepEqual(feedMap, {
      "/data/live.json": 1,
      "/data/summary.json": 1,
      "/llms.txt": 1,
    });

    // Status code health (includes assets, 301s, 4xx scanners, 502)
    assert.deepEqual(doc.statusCodes24h, {
      s2xx: 10,
      s3xx: 1,
      s4xx: 3,
      s5xx: 1,
    });
    assert.deepEqual(doc.statusCodesAll, {
      s2xx: 12,
      s3xx: 1,
      s4xx: 3,
      s5xx: 1,
    });

    // Strict Zero-PII assertions on serialized JSON output
    const serialized = JSON.stringify(doc);
    assert.equal(/\b\d{1,3}(?:\.\d{1,3}){3}\b/.test(serialized), false);
    assert.equal(serialized.includes("203.0.113"), false);
    assert.equal(serialized.includes("198.51.100"), false);
    assert.equal(serialized.includes("192.0.2"), false);
    assert.equal(serialized.includes("Mozilla/5.0"), false);
    assert.equal(serialized.includes("ClaudeBot"), false);
    assert.equal(serialized.includes("GPTBot"), false);
    assert.equal(serialized.includes("Googlebot"), false);
    assert.equal(serialized.includes("/wp-login.php"), false);
    assert.equal(serialized.includes("/.env"), false);
    assert.equal(serialized.includes("status/999"), false);
    assert.equal(serialized.includes("q=btc"), false);
  });

  test("aggregates /simulator, /simulator/, and /simulator/index.html into canonical /simulator in topPages", () => {
    const now = new Date("2026-12-05T15:20:00Z");
    const lines = [
      makeLogLine({
        stamp: "05/Dec/2026:14:00:00 +0000",
        path: "/simulator",
        xff: "203.0.113.10",
      }),
      makeLogLine({
        stamp: "05/Dec/2026:14:05:00 +0000",
        path: "/simulator/",
        xff: "203.0.113.11",
      }),
      makeLogLine({
        stamp: "05/Dec/2026:14:10:00 +0000",
        path: "/simulator/index.html",
        ua: "Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)",
        xff: "192.0.2.51",
      }),
    ];
    const doc = rollupNginxLogs(lines.join("\n"), now);
    assert.equal(doc.totals24h.humans, 2);
    assert.equal(doc.totals24h.aiAgents, 1);
    const pageMap = Object.fromEntries(doc.topPages.map((p) => [p.key, p.count]));
    assert.equal(pageMap["/simulator"], 3);
  });

  test("preserves rotated-out priorDaily history while letting live logs supersede current dates", () => {
    const now = new Date("2026-12-05T12:00:00Z");
    const priorDaily = [
      {
        bucket: "2026-11-10",
        humans: 42,
        uniqueVisitors: 18,
        aiAgents: 9,
        searchBots: 4,
        blockedScanners: 15,
        feedHits: 120,
      },
      {
        bucket: "2026-12-05",
        humans: 1,
        uniqueVisitors: 1,
        aiAgents: 0,
        searchBots: 0,
        blockedScanners: 0,
        feedHits: 0,
      },
    ];
    const log = [
      makeLogLine({
        stamp: "05/Dec/2026:11:00:00 +0000",
        path: "/",
        xff: "203.0.113.11",
      }),
      makeLogLine({
        stamp: "05/Dec/2026:11:10:00 +0000",
        path: "/insights",
        xff: "203.0.113.12",
      }),
    ].join("\n");

    const doc = rollupNginxLogs(log, now, { priorDaily });
    assert.equal(doc.daily[0]?.bucket, "2026-11-10");
    assert.equal(doc.daily[0]?.humans, 42);
    assert.equal(doc.daily[doc.daily.length - 1]?.bucket, "2026-12-05");
    assert.equal(doc.daily[doc.daily.length - 1]?.humans, 2);
    assert.equal(doc.daily[doc.daily.length - 1]?.uniqueVisitors, 2);
    // 30d totals include Nov 10 (within 30d of Dec 5) + Dec 5
    assert.equal(doc.totals30d.humans, 44);
    assert.equal(doc.totals30d.uniqueVisitors, 20);
  });

  test("preserves priorDaily when boundary day only has assets or an intermediate rotated archive is missing", () => {
    const now = new Date("2026-12-05T12:00:00Z");
    const priorDaily = [
      {
        bucket: "2026-12-02",
        humans: 50,
        uniqueVisitors: 30,
        aiAgents: 5,
        searchBots: 2,
        blockedScanners: 8,
        feedHits: 100,
      },
      {
        bucket: "2026-12-03",
        humans: 80,
        uniqueVisitors: 40,
        aiAgents: 7,
        searchBots: 3,
        blockedScanners: 11,
        feedHits: 140,
      },
    ];
    // Dec 2 only has a trailing static asset left in the oldest rotated log,
    // Dec 3 archive was corrupt/skipped, and Dec 5 has live human traffic
    // from compressed + expanded forms of the same IPv6 visitor.
    const log = [
      makeLogLine({
        stamp: "02/Dec/2026:23:59:59 +0000",
        path: "/assets/main-HASH.js",
        status: 200,
        xff: "203.0.113.11",
      }),
      makeLogLine({
        stamp: "05/Dec/2026:11:00:00 +0000",
        path: "/",
        xff: "2001:db8::abcd",
      }),
      makeLogLine({
        stamp: "05/Dec/2026:11:15:00 +0000",
        path: "/insights",
        xff: "2001:0db8:0000:0000:0000:0000:0000:abcd",
      }),
    ].join("\n");

    const doc = rollupNginxLogs(log, now, { priorDaily });
    const dec2 = doc.daily.find((d) => d.bucket === "2026-12-02");
    const dec3 = doc.daily.find((d) => d.bucket === "2026-12-03");
    const dec5 = doc.daily.find((d) => d.bucket === "2026-12-05");

    assert.equal(dec2?.humans, 50);
    assert.equal(dec2?.uniqueVisitors, 30);
    assert.equal(dec3?.humans, 80);
    assert.equal(dec3?.uniqueVisitors, 40);
    assert.equal(dec5?.humans, 2);
    assert.equal(dec5?.uniqueVisitors, 1);

    assert.equal(doc.totals30d.humans, 132);
    assert.equal(doc.totals30d.uniqueVisitors, 71);
  });
});

describe("runTrafficJob filesystem & atomic .json/.gz pipeline", () => {
  test("reads access.log, .1, and .gz archives, tolerates corrupt .gz, writes mode 0640 .json + .gz, and preserves rotated history", async () => {
    const base = mkdtempSync(join(tmpdir(), "btc-traffic-test-"));
    const logDir = join(base, "nginx");
    const dataDir = join(base, "data");
    const stateDir = join(base, "state");

    try {
      const fs = await import("node:fs");
      fs.mkdirSync(logDir, { recursive: true });

      const now = new Date("2026-12-05T15:10:00Z");

      // access.log (current)
      writeFileSync(
        join(logDir, "access.log"),
        `${makeLogLine({
          stamp: "05/Dec/2026:15:05:00 +0000",
          path: "/",
          xff: "203.0.113.21",
        })}\n`,
      );
      // access.log.1 (rotated plain)
      writeFileSync(
        join(logDir, "access.log.1"),
        `${makeLogLine({
          stamp: "04/Dec/2026:18:00:00 +0000",
          path: "/insights",
          xff: "203.0.113.22",
        })}\n`,
      );
      // access.log.2.gz (rotated gzip)
      writeFileSync(
        join(logDir, "access.log.2.gz"),
        gzipSync(
          `${makeLogLine({
            stamp: "03/Dec/2026:09:00:00 +0000",
            path: "/data/live.json",
            xff: "203.0.113.23",
          })}\n`,
        ),
      );
      // access.log.3.gz (corrupt archive — should warn and continue)
      writeFileSync(join(logDir, "access.log.3.gz"), Buffer.from("not-gzip"));
      // error.log (must be ignored)
      writeFileSync(join(logDir, "error.log"), "2026/12/05 [error] ignored\n");

      const doc = await runTrafficJob({ dataDir, stateDir, logDir, now });
      assert.equal(doc.totals30d.humans, 2);
      assert.equal(doc.totals30d.feedHits, 1);

      const jsonPath = join(dataDir, "traffic.json");
      const gzPath = join(dataDir, "traffic.json.gz");

      const rawText = readFileSync(jsonPath, "utf8");
      const gzText = gunzipSync(readFileSync(gzPath)).toString("utf8");
      assert.equal(rawText, gzText);

      // Verify mode 0640 on published traffic.json & traffic.json.gz
      assert.equal(statSync(jsonPath).mode & 0o777, 0o640);
      assert.equal(statSync(gzPath).mode & 0o777, 0o640);

      // Verify zero-PII history state file is mode 0600 and contains no IPs
      const historyPath = join(stateDir, "traffic-history.json");
      assert.equal(statSync(historyPath).mode & 0o777, 0o600);
      const historyRaw = readFileSync(historyPath, "utf8");
      assert.equal(/\b\d{1,3}(?:\.\d{1,3}){3}\b/.test(historyRaw), false);

      // Simulate logrotate dropping access.log.2.gz and running again next hour
      rmSync(join(logDir, "access.log.2.gz"));
      const doc2 = await runTrafficJob({
        dataDir,
        stateDir,
        logDir,
        now: new Date("2026-12-05T15:15:00Z"),
      });
      const dec3 = doc2.daily.find((d) => d.bucket === "2026-12-03");
      assert.ok(dec3);
      assert.equal(dec3.feedHits, 1);
      // Breakdowns & statusCodesAll must preserve rotated-out Dec 3 feed hit & 2xx count!
      assert.ok(
        doc2.feedBreakdown.some(
          (f) => f.key === "/data/live.json" && f.count === 1,
        ),
      );
      assert.equal(doc2.statusCodesAll.s2xx, 3);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("persists 30d topPages, topReferrers, feedBreakdown, and all-time statusCodesAll across 14d+ nginx logrotate", async () => {
    const base = mkdtempSync(join(tmpdir(), "btc-traffic-retention-"));
    const logDir = join(base, "nginx");
    const dataDir = join(base, "data");
    const stateDir = join(base, "state");

    try {
      const fs = await import("node:fs");
      fs.mkdirSync(logDir, { recursive: true });

      // Day 1 (Nov 15): traffic that will later be rotated out (>14d old, still within 30d of Dec 5).
      writeFileSync(
        join(logDir, "access.log"),
        [
          makeLogLine({
            stamp: "15/Nov/2026:10:00:00 +0000",
            path: "/insights",
            referer: "https://news.ycombinator.com/item?id=12345",
            xff: "203.0.113.55",
          }),
          makeLogLine({
            stamp: "15/Nov/2026:10:05:00 +0000",
            path: "/llms.txt",
            ua: "ClaudeBot/1.0",
            xff: "198.51.100.77",
          }),
          makeLogLine({
            stamp: "15/Nov/2026:10:06:00 +0000",
            path: "/.env",
            status: 403,
            ua: "curl/8.5.0",
            xff: "192.0.2.99",
          }),
        ].join("\n") + "\n",
      );

      await runTrafficJob({
        dataDir,
        stateDir,
        logDir,
        now: new Date("2026-11-15T12:00:00Z"),
      });

      // 20 days later (Dec 5): Nov 15 log was rotated out by nginx (14d retention); only Dec 5 log remains.
      writeFileSync(
        join(logDir, "access.log"),
        [
          makeLogLine({
            stamp: "05/Dec/2026:11:00:00 +0000",
            path: "/",
            referer: "https://github.com/rkalla/btc-insights",
            xff: "203.0.113.88",
          }),
        ].join("\n") + "\n",
      );

      const docAfterRotation = await runTrafficJob({
        dataDir,
        stateDir,
        logDir,
        now: new Date("2026-12-05T12:00:00Z"),
      });

      // All 30d breakdowns must include BOTH rotated-out Nov 15 AND active Dec 5.
      const pages = Object.fromEntries(docAfterRotation.topPages.map((p) => [p.key, p.count]));
      const refs = Object.fromEntries(docAfterRotation.topReferrers.map((r) => [r.key, r.count]));
      const feeds = Object.fromEntries(docAfterRotation.feedBreakdown.map((f) => [f.key, f.count]));

      assert.equal(pages["/insights"], 1);
      assert.equal(pages["/llms.txt"], 1);
      assert.equal(pages["/"], 1);
      assert.equal(refs["news.ycombinator.com"], 1);
      assert.equal(refs["github.com"], 1);
      assert.equal(feeds["/llms.txt"], 1);
      assert.equal(docAfterRotation.statusCodesAll.s2xx, 3);
      assert.equal(docAfterRotation.statusCodesAll.s4xx, 1);

      // Zero-PII invariant must hold on traffic-history.json too.
      const historyRaw = readFileSync(join(stateDir, "traffic-history.json"), "utf8");
      assert.equal(/\b\d{1,3}(?:\.\d{1,3}){3}\b/.test(historyRaw), false);
      assert.equal(historyRaw.includes("item?id=12345"), false);
      assert.equal(historyRaw.includes("ClaudeBot"), false);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("preserves prior dailyBreakdowns when an intermediate archive is corrupt and only an asset hit remains for that day", async () => {
    const base = mkdtempSync(join(tmpdir(), "btc-traffic-corrupt-asset-"));
    const logDir = join(base, "nginx");
    const dataDir = join(base, "data");
    const stateDir = join(base, "state");

    try {
      const fs = await import("node:fs");
      fs.mkdirSync(logDir, { recursive: true });

      // Run 1: healthy logs across Dec 04, Dec 05, Dec 06.
      writeFileSync(
        join(logDir, "access.log"),
        [
          makeLogLine({
            stamp: "04/Dec/2026:10:00:00 +0000",
            path: "/",
            xff: "203.0.113.10",
          }),
          makeLogLine({
            stamp: "05/Dec/2026:10:00:00 +0000",
            path: "/insights",
            referer: "https://news.ycombinator.com/item?id=999",
            xff: "203.0.113.11",
          }),
          makeLogLine({
            stamp: "05/Dec/2026:10:05:00 +0000",
            path: "/data/live.json",
            ua: "curl/8.5.0",
            xff: "203.0.113.12",
          }),
          makeLogLine({
            stamp: "06/Dec/2026:10:00:00 +0000",
            path: "/",
            xff: "203.0.113.13",
          }),
        ].join("\n") + "\n",
      );

      await runTrafficJob({
        dataDir,
        stateDir,
        logDir,
        now: new Date("2026-12-06T12:00:00Z"),
      });

      // Run 2: Dec 04 is still earliestLogDate, Dec 05 human/feed archive is corrupt,
      // and only a single Dec 05 /assets/app.js request remains in active logs!
      writeFileSync(
        join(logDir, "access.log.1"),
        makeLogLine({
          stamp: "04/Dec/2026:10:00:00 +0000",
          path: "/",
          xff: "203.0.113.10",
        }) + "\n",
      );
      writeFileSync(join(logDir, "access.log.2.gz"), Buffer.from("not-valid-gzip"));
      writeFileSync(
        join(logDir, "access.log"),
        [
          makeLogLine({
            stamp: "05/Dec/2026:23:59:59 +0000",
            path: "/assets/app.js",
            xff: "203.0.113.99",
          }),
          makeLogLine({
            stamp: "06/Dec/2026:10:00:00 +0000",
            path: "/",
            xff: "203.0.113.13",
          }),
        ].join("\n") + "\n",
      );

      const doc2 = await runTrafficJob({
        dataDir,
        stateDir,
        logDir,
        now: new Date("2026-12-06T12:05:00Z"),
      });

      const pages = Object.fromEntries(doc2.topPages.map((p) => [p.key, p.count]));
      const refs = Object.fromEntries(doc2.topReferrers.map((r) => [r.key, r.count]));
      const feeds = Object.fromEntries(doc2.feedBreakdown.map((f) => [f.key, f.count]));

      // Dec 05's /insights page, news.ycombinator.com referrer, /data/live.json feed, and 2xx count must survive!
      assert.equal(pages["/insights"], 1);
      assert.equal(refs["news.ycombinator.com"], 1);
      assert.equal(feeds["/data/live.json"], 1);
      assert.equal(doc2.statusCodesAll.s2xx, 4);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("rejects overlapping execution when active lockfile exists", async () => {
    const base = mkdtempSync(join(tmpdir(), "btc-traffic-lock-"));
    const logDir = join(base, "nginx");
    const dataDir = join(base, "data");
    const stateDir = join(base, "state");

    try {
      const fs = await import("node:fs");
      fs.mkdirSync(logDir, { recursive: true });
      fs.mkdirSync(stateDir, { recursive: true });
      const lockPath = join(stateDir, "traffic.lock");
      writeFileSync(lockPath, `${process.pid} active-token ${new Date().toISOString()}\n`);
      chmodSync(lockPath, 0o600);

      await assert.rejects(
        () => runTrafficJob({ dataDir, stateDir, logDir }),
        LockContentionError,
      );
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("listNginxAccessLogFiles deduplicates in-progress logrotate .gz companions", () => {
    const base = mkdtempSync(join(tmpdir(), "btc-traffic-dedup-"));
    try {
      writeFileSync(join(base, "access.log"), "");
      writeFileSync(join(base, "access.log.1"), "");
      writeFileSync(join(base, "access.log.2"), "");
      writeFileSync(join(base, "access.log.2.gz"), "");
      writeFileSync(join(base, "access.log.3.gz"), "");
      assert.deepEqual(listNginxAccessLogFiles(base), [
        "access.log",
        "access.log.1",
        "access.log.2",
        "access.log.3.gz",
      ]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
