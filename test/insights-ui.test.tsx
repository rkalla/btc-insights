import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, test } from "vitest";
import type { TrafficDocument } from "../shared/types.ts";
import { isValidTrafficDocument } from "../web/lib/useTrafficData.ts";
import {
  DEFAULT_SERIES_VISIBILITY,
  InsightsPage,
  buildTrafficChartOption,
  computeTrafficKpis,
  formatBucketLabel,
  sliceTrafficBuckets,
  summarizeStatusHealth,
} from "../web/pages/InsightsPage.tsx";

function buildSampleTrafficDoc(dayCount = 45): TrafficDocument {
  const windowHours24 = Array.from({ length: 24 }, (_, idx) => {
    const hour = String(idx).padStart(2, "0");
    return {
      bucket: `2026-12-05T${hour}:00Z`,
      humans: 10 + idx,
      uniqueVisitors: 6 + Math.floor(idx / 2),
      aiAgents: 4 + (idx % 5),
      searchBots: 2 + (idx % 3),
      blockedScanners: 8 + (idx % 4),
      feedHits: 20 + idx * 2,
    };
  });

  const daily = Array.from({ length: dayCount }, (_, idx) => {
    const d = new Date(Date.UTC(2026, 9, 22 + idx));
    const bucket = d.toISOString().slice(0, 10);
    return {
      bucket,
      humans: 100 + idx,
      uniqueVisitors: 60 + idx,
      aiAgents: 30 + (idx % 10),
      searchBots: 15 + (idx % 5),
      blockedScanners: 45 + (idx % 7),
      feedHits: 220 + idx * 3,
    };
  });

  const lastDate = daily[daily.length - 1]?.bucket ?? "2026-12-05";

  return {
    schemaVersion: 2,
    generatedAt: `${lastDate}T15:00:00.000Z`,
    zeroPii: true,
    windowHours24,
    daily,
    totals24h: {
      humans: 516,
      uniqueVisitors: 184,
      aiAgents: 140,
      searchBots: 72,
      blockedScanners: 228,
      feedHits: 1032,
    },
    totals30d: {
      humans: 3820,
      uniqueVisitors: 1410,
      aiAgents: 980,
      searchBots: 510,
      blockedScanners: 1490,
      feedHits: 8240,
    },
    topPages: [
      { key: "/data/live.json", count: 5200 },
      { key: "/", count: 3100 },
      { key: "/insights", count: 720 },
      { key: "/llms.txt", count: 410 },
    ],
    topReferrers: [
      { key: "direct", count: 2100 },
      { key: "x.com", count: 840 },
      { key: "github.com", count: 510 },
      { key: "google.com", count: 370 },
    ],
    feedBreakdown: [
      { key: "/data/live.json", count: 5200 },
      { key: "/data/summary.json", count: 1620 },
      { key: "/data/history.json", count: 680 },
      { key: "/data/models.json", count: 510 },
      { key: "/llms.txt", count: 410 },
    ],
    statusCodes24h: {
      s2xx: 1890,
      s3xx: 64,
      s4xx: 230,
      s5xx: 2,
    },
    statusCodesAll: {
      s2xx: 14200,
      s3xx: 520,
      s4xx: 1510,
      s5xx: 12,
    },
  };
}

describe("InsightsPage data transforms, chart builder, and SSR rendering", () => {
  test("isValidTrafficDocument validates schemaVersion=2 and zeroPii=true", () => {
    const doc = buildSampleTrafficDoc();
    assert.equal(isValidTrafficDocument(doc), true);
    assert.equal(isValidTrafficDocument({ ...doc, zeroPii: false }), false);
    assert.equal(isValidTrafficDocument({ ...doc, schemaVersion: 1 }), false);
    assert.equal(isValidTrafficDocument(null), false);
    // Rejects malformed nested counters, NaN, and malformed bucket/ranked rows
    assert.equal(
      isValidTrafficDocument({
        ...doc,
        totals24h: { ...doc.totals24h, aiAgents: Number.NaN },
      }),
      false,
    );
    assert.equal(
      isValidTrafficDocument({
        ...doc,
        statusCodes24h: { s2xx: 10 },
      }),
      false,
    );
    assert.equal(
      isValidTrafficDocument({
        ...doc,
        daily: [{ bucket: "", humans: 1 }],
      }),
      false,
    );
    assert.equal(
      isValidTrafficDocument({
        ...doc,
        topReferrers: [{ key: 123, count: 1 }],
      }),
      false,
    );
  });

  test("sliceTrafficBuckets slices 24h, 30d, 90d, and all cleanly", () => {
    const doc = buildSampleTrafficDoc(100);
    assert.equal(sliceTrafficBuckets(doc, "24h").length, 24);
    assert.equal(sliceTrafficBuckets(doc, "30d").length, 30);
    assert.equal(sliceTrafficBuckets(doc, "90d").length, 90);
    assert.equal(sliceTrafficBuckets(doc, "all").length, 100);
    assert.equal(formatBucketLabel("2026-12-05T14:00Z", "24h"), "14:00");
    assert.equal(formatBucketLabel("2026-12-05", "30d"), "Dec 5");
  });

  test("computeTrafficKpis and summarizeStatusHealth produce exact rollups", () => {
    const doc = buildSampleTrafficDoc();
    const kpis = computeTrafficKpis(doc);
    assert.equal(kpis.humans24h, 516);
    assert.equal(kpis.uniqueVisitors24h, 184);
    assert.equal(kpis.botsTotal24h, 212);
    assert.equal(kpis.total30dRequests, 3820 + 980 + 510 + 1490 + 8240);

    const status = summarizeStatusHealth(doc.statusCodes24h);
    assert.equal(status.total, 2186);
    assert.equal(status.validTotal, 1890 + 64 + 2);
    assert.ok(status.healthyPct > 89 && status.healthyPct < 90);
    assert.ok(status.originHealthPct !== null && status.originHealthPct > 99.8);

    // Scanner-dominated traffic (64.7% 4xx blocked probes, 0% 5xx) separates 100.0% origin delivery health from 35.3% all-traffic share
    const scannerHeavy = summarizeStatusHealth({
      s2xx: 340,
      s3xx: 13,
      s4xx: 647,
      s5xx: 0,
    });
    assert.equal(scannerHeavy.total, 1000);
    assert.equal(scannerHeavy.validTotal, 353);
    assert.equal(scannerHeavy.originHealthPct, 100);
    assert.ok(Math.abs(scannerHeavy.healthyPct - 35.3) < 1e-9);

    // 5xx degradation lowers originHealthPct
    const degradedOrigin = summarizeStatusHealth({
      s2xx: 90,
      s3xx: 5,
      s4xx: 50,
      s5xx: 5,
    });
    assert.equal(degradedOrigin.validTotal, 100);
    assert.equal(degradedOrigin.originHealthPct, 95);

    // 100% 4xx edge case -> originHealthPct is null
    const only4xx = summarizeStatusHealth({
      s2xx: 0,
      s3xx: 0,
      s4xx: 40,
      s5xx: 0,
    });
    assert.equal(only4xx.validTotal, 0);
    assert.equal(only4xx.originHealthPct, null);
    assert.equal(only4xx.healthyPct, 0);

    const emptyStatus = summarizeStatusHealth({
      s2xx: 0,
      s3xx: 0,
      s4xx: 0,
      s5xx: 0,
    });
    assert.equal(emptyStatus.total, 0);
    assert.equal(emptyStatus.healthyPct, 100);
    assert.equal(emptyStatus.originHealthPct, 100);

    // When doc.daily does not contain generatedAt's UTC date, todayHumans is 0 (not yesterday's count)
    const yesterdayDoc = {
      ...doc,
      generatedAt: "2026-12-06T00:05:00.000Z",
    };
    assert.equal(computeTrafficKpis(yesterdayDoc).todayHumans, 0);
  });

  test("buildTrafficChartOption switches between stacked bar and stacked area modes and honors series toggles", () => {
    const doc = buildSampleTrafficDoc();
    const barOpt = buildTrafficChartOption({
      buckets: doc.windowHours24,
      timeframe: "24h",
      chartMode: "bar",
      theme: "dark",
      visibleSeries: { ...DEFAULT_SERIES_VISIBILITY },
    });
    const barSeries = barOpt.series as Array<{ type: string; stack?: string }>;
    assert.equal(barSeries.length, 6);
    assert.equal(barSeries.filter((s) => s.type === "bar").length, 5);
    assert.equal(barSeries.filter((s) => s.type === "line").length, 1);

    const areaOpt = buildTrafficChartOption({
      buckets: doc.daily.slice(-30),
      timeframe: "30d",
      chartMode: "area",
      theme: "light",
      visibleSeries: {
        ...DEFAULT_SERIES_VISIBILITY,
        blockedScanners: false,
      },
    });
    const areaSeries = areaOpt.series as Array<{
      type: string;
      areaStyle?: unknown;
    }>;
    assert.equal(areaSeries.length, 5);
    assert.equal(areaSeries.filter((s) => s.type === "line").length, 5);
    assert.equal(areaSeries.filter((s) => Boolean(s.areaStyle)).length, 4);

    // Single-day daily view in Area mode shows symbols and centers on X-axis, with containLabel enabled
    const singleDayArea = buildTrafficChartOption({
      buckets: doc.daily.slice(-1),
      timeframe: "30d",
      chartMode: "area",
      theme: "dark",
      visibleSeries: { ...DEFAULT_SERIES_VISIBILITY },
    });
    const singleSeries = singleDayArea.series as Array<{
      showSymbol?: boolean;
      areaStyle?: unknown;
    }>;
    assert.equal(
      singleSeries.filter((s) => Boolean(s.areaStyle) && s.showSymbol === true)
        .length,
      5,
    );
    assert.equal(
      (singleDayArea.xAxis as { boundaryGap?: boolean }).boundaryGap,
      true,
    );
    assert.equal(
      (singleDayArea.grid as { containLabel?: boolean }).containLabel,
      true,
    );
  });

  test("InsightsPage renders badge, 6 KPIs, timeframe controls, breakdown tables, and HTTP status health", () => {
    const doc = buildSampleTrafficDoc();
    const html = renderToStaticMarkup(
      <InsightsPage
        theme="dark"
        initialData={doc}
        nowMs={Date.parse(doc.generatedAt) + 120_000}
      />,
    );

    assert.ok(html.includes("Updated every 5 min · Zero cookies or PII stored"));
    assert.ok(html.includes("Updated every 5m · Zero PII"));
    assert.ok(html.includes("Today&#x27;s Humans (UTC)"));
    assert.ok(html.includes("Unique Visitors (24h)"));
    assert.ok(html.includes("30D Total"));
    assert.ok(html.includes("AI Agents / Bots (24h)"));
    assert.ok(html.includes("Blocked Scanners (24h)"));
    assert.ok(html.includes("JSON Feed Hits (24h)"));
    assert.ok(html.includes("Valid-Request Delivery Health (excl. 4xx probes)"));
    assert.ok(html.includes("All-Traffic 2xx + 3xx Share"));
    assert.ok(html.includes("24h Hourly"));
    assert.ok(html.includes("30D Daily"));
    assert.ok(html.includes("90D Daily"));
    assert.ok(html.includes("All Daily"));
    assert.ok(html.includes("Top Pages &amp; Endpoints"));
    assert.ok(html.includes("Top Referrer Domains"));
    assert.ok(html.includes("Structured Data &amp; API Feeds"));
    assert.ok(html.includes("HTTP Status Code Health"));
    assert.ok(html.includes("x.com"));
    assert.ok(html.includes("github.com"));
    assert.ok(html.includes("/data/live.json"));
    assert.ok(html.includes("/llms.txt"));
  });
});
