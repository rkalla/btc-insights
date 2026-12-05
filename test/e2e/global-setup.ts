import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDailyArtifacts } from "../../worker/daily.ts";
import { loadSeedDataset } from "../../worker/run.ts";

const rootDir = fileURLToPath(new URL("../..", import.meta.url));
const distDir = resolve(rootDir, "dist");
const dataDir = resolve(distDir, "data");

export default async function globalSetup(): Promise<void> {
  if (!existsSync(resolve(distDir, "index.html"))) {
    throw new Error(
      "Missing dist/index.html. Run `npm run build` before `npm run test:e2e`.",
    );
  }

  const seed = loadSeedDataset();
  const nowIso = new Date().toISOString();
  const built = buildDailyArtifacts(seed.btc, seed.gold, nowIso);

  const live = {
    ...built.initialLive,
    generatedAt: nowIso,
    asOf: {
      ...built.initialLive.asOf,
      btcSpot: nowIso,
      blockHeight: nowIso,
    },
    spot: {
      ...built.initialLive.spot,
      stale: false,
    },
  };

  mkdirSync(dataDir, { recursive: true });
  writeFileSync(
    resolve(dataDir, "history.json"),
    JSON.stringify(built.history),
  );
  writeFileSync(resolve(dataDir, "models.json"), JSON.stringify(built.models));
  writeFileSync(resolve(dataDir, "live.json"), JSON.stringify(live));
  writeFileSync(
    resolve(dataDir, "summary.json"),
    JSON.stringify(built.initialSummary),
  );
}
