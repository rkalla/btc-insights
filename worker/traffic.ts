import type { TrafficDocument, TrafficStatusCounts } from "../shared/types.ts";

export function createEmptyTrafficDocument(
  generatedAt: string = new Date().toISOString(),
): TrafficDocument {
  const emptyStatuses: TrafficStatusCounts = {
    s2xx: 0,
    s3xx: 0,
    s4xx: 0,
    s5xx: 0,
  };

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

const isDirectRun =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  (process.argv[1].endsWith("traffic.ts") ||
    process.argv[1].endsWith("traffic.mjs"));

if (isDirectRun) {
  const doc = createEmptyTrafficDocument();
  console.log(
    `btc-insights traffic worker scaffold: schemaVersion=${doc.schemaVersion}, zeroPii=${doc.zeroPii}`,
  );
}
