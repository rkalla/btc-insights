import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  BtcDailySeedRow,
  FundingDailySeedRow,
  GoldDailySeedRow,
  HistoryDocument,
  LiveDocument,
  MacroDailySeedRow,
} from "../shared/types.ts";
import { runDailyWorker } from "./daily.ts";
import { runLiveWorker } from "./live.ts";
import { LockContentionError } from "./vendors.ts";

export interface SeedDataset {
  btc: BtcDailySeedRow[];
  gold: GoldDailySeedRow[];
  macro: MacroDailySeedRow[];
  funding: FundingDailySeedRow[];
}

export function loadSeedDataset(seedDir?: string): SeedDataset {
  const defaultSeedDir = fileURLToPath(new URL("../data/seed", import.meta.url));
  const dir = seedDir ?? defaultSeedDir;
  const btc = JSON.parse(
    readFileSync(resolve(dir, "btc-daily.json"), "utf8"),
  ) as BtcDailySeedRow[];
  const gold = JSON.parse(
    readFileSync(resolve(dir, "gold-daily.json"), "utf8"),
  ) as GoldDailySeedRow[];
  const macro = JSON.parse(
    readFileSync(resolve(dir, "macro-daily.json"), "utf8"),
  ) as MacroDailySeedRow[];
  const funding = JSON.parse(
    readFileSync(resolve(dir, "funding-daily.json"), "utf8"),
  ) as FundingDailySeedRow[];
  return { btc, gold, macro, funding };
}

export interface WorkerRunOptions {
  mode: "daily" | "live";
  seedOnly: boolean;
  dataDir: string;
  stateDir: string;
}

export function parseWorkerArgs(argv: string[]): WorkerRunOptions {
  const modeArg = argv[0];
  if (modeArg !== "daily" && modeArg !== "live") {
    throw new Error(`Usage: node job/run.mjs <daily|live> [--seed-only]`);
  }
  const seedOnly = argv.includes("--seed-only");
  return {
    mode: modeArg,
    seedOnly,
    dataDir: process.env.DATA_DIR || "./dist/data",
    stateDir: process.env.STATE_DIR || "./state",
  };
}

export function describeWorkerReadiness(options: WorkerRunOptions): {
  mode: "daily" | "live";
  seedRows: number;
  startDate: string;
  endDate: string;
  historySchemaVersion: HistoryDocument["schemaVersion"];
  liveSchemaVersion: LiveDocument["schemaVersion"];
} {
  const seed = loadSeedDataset();
  return {
    mode: options.mode,
    seedRows: seed.btc.length,
    startDate: seed.btc[0]?.date ?? "",
    endDate: seed.btc[seed.btc.length - 1]?.date ?? "",
    historySchemaVersion: 3,
    liveSchemaVersion: 3,
  };
}

async function main(): Promise<void> {
  const options = parseWorkerArgs(process.argv.slice(2));
  if (options.mode === "daily") {
    const res = await runDailyWorker(options);
    console.log(
      `btc-insights worker (daily): asOf=${res.asOfDate}, rows=${res.rowCount} (+${res.appendedCount}, goldBackfill=${res.backfilledGoldCount}), composite=${res.compositeScore} (${res.zoneLabel})${res.degraded ? ` [DEGRADED: ${res.degradedReason}]` : ""}`,
    );
    if (res.degraded) {
      process.exitCode = 1;
    }
  } else {
    const res = await runLiveWorker(options);
    console.log(
      `btc-insights worker (live, ${res.status}): spot=$${res.spotPriceUsd} (${res.spotSource}), composite=${res.compositeScore} (${res.zoneLabel})${res.degraded ? ` [DEGRADED: ${res.degradedReason}]` : ""}`,
    );
    if (res.status === "sustained-outage" || res.degraded) {
      process.exitCode = 1;
    }
  }
}

const isDirectRun =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  (process.argv[1].endsWith("run.ts") || process.argv[1].endsWith("run.mjs"));

if (isDirectRun) {
  main().catch((err) => {
    if (err instanceof LockContentionError) {
      console.warn(`btc-insights worker: ${err.message}`);
      process.exit(0);
    }
    console.error(err);
    process.exit(1);
  });
}
