import type {
  BtcDailySeedRow,
  ISODate,
  MinerFloorMilestone,
} from "../types.ts";

/**
 * Strictly causal, non-circular Bitcoin Miner Electrical Production Cost model.
 *
 * Commercial-safe & zero-look-ahead design (Issue #96):
 * - Zero reliance on Cambridge CBECI (CC BY-NC-SA 4.0) or any paid vendor.
 * - Derived solely from free Coin Metrics Community `HashRate` (TH/s),
 *   deterministic protocol issuance (`144 * 50 / 2^floor(blockHeight / 210_000)`),
 *   and a versioned, price-independent ASIC fleet efficiency curve (`J/TH`).
 * - Strictly causal: index `i` depends ONLY on `rows[0..i]` (trailing 14d SMA
 *   of HashRate) and calendar date `rows[i].date`.
 * - Non-circular: spot BTC price NEVER feeds into fleet efficiency `J/TH`,
 *   preventing the CBECI profitability-filter collapse during bear markets.
 * - Non-voting overlay only: never enters the 5-pillar composite score or DCA.
 */

export const MINER_COST_MODEL_VERSION = "2026-v1";
export const MINER_ASIC_ERA_START_DATE: ISODate = "2014-01-01";
export const MINER_HASHRATE_SMA_DAYS = 14;

/** Global institutional miner average electricity rate ($/kWh). */
export const DEFAULT_ELEC_RATE_USD = 0.05;
/** Power Usage Effectiveness (facility cooling & power distribution overhead). */
export const DEFAULT_PUE = 1.1;
/** Capriole ratio of electricity cost to all-in miner production cost (Elec / 0.60). */
export const ELEC_TO_TOTAL_COST_RATIO = 0.6;

export const BLOCKS_PER_HALVING = 210_000;
export const NOMINAL_BLOCKS_PER_DAY = 144;
export const INITIAL_BLOCK_SUBSIDY_BTC = 50;

/**
 * Versioned piecewise log-linear ASIC fleet efficiency milestones (J/TH).
 *
 * Calibrated to public ASIC hardware release specs with a realistic ~12-18 month
 * global fleet deployment lag (reflecting older rigs remaining online until retired)
 * and cross-checked against public miner filings (MARA, Riot, CleanSpark, IREN).
 *
 * Dates before `2014-01-01` return `null` (pre-ASIC CPU/GPU/FPGA era).
 * Dates after the latest milestone clamp to the latest verified value (never
 * extrapolated downward unverified; updated explicitly via PR as new hardware
 * generations reach fleet scale).
 *
 * Landmark sanity checks on 2014-2026 Coin Metrics HashRate ($0.05/kWh, 1.10 PUE):
 * - 2018-12-15 Bear Low   ($3,185 |  36.6 EH/s | 100.6 J/TH): Elec $2,700 | All-In $4,500  | 1.18x
 * - 2020-03-12 COVID Low  ($4,959 | 118.9 EH/s |  64.3 J/TH): Elec $5,602 | All-In $9,336  | 0.89x
 * - 2020-05-11 Halving 3  ($8,592 | 120.0 EH/s |  61.5 J/TH): Elec $10,815 (2x step-jump)  | 0.79x
 * - 2021-06-28 China Ban ($34,376 | 103.5 EH/s |  47.6 J/TH): Elec $7,225 (hashrate shock) | 4.76x
 * - 2022-11-09 FTX Low   ($15,758 | 267.7 EH/s |  35.9 J/TH): Elec $14,088 | All-In $23,480 | 1.12x
 * - 2024-04-19->20 Halv 4 ($63.8k->$64.9k | ~635 EH/s | 28.5 J/TH): Elec $26.7k -> $52.8k overnight
 * - 2025-10-06 Cycle ATH ($124,824|1032.5 EH/s |  20.5 J/TH): Elec $61,974 | All-In $103.3k| 2.01x
 * - 2026-12-12 Drawdown  ($47,568 | 968.8 EH/s |  17.5 J/TH): Elec $49,732 | All-In $82,886 | 0.96x
 */
export const FLEET_EFFICIENCY_MILESTONES: readonly MinerFloorMilestone[] = [
  {
    date: "2014-01-01",
    jPerTh: 2000,
    hardwareNote: "Gen-1 ASICs (Antminer S1 2000 J/TH, Avalon Gen1/2, KnC Jupiter)",
  },
  {
    date: "2015-01-01",
    jPerTh: 1000,
    hardwareNote: "Antminer S3 (770 J/TH) & S5 (510 J/TH) ramping over legacy S1/S2",
  },
  {
    date: "2016-07-01",
    jPerTh: 280,
    hardwareNote: "Antminer S7 (250 J/TH) fleet dominant; S9 (98 J/TH) initial shipments",
  },
  {
    date: "2017-12-01",
    jPerTh: 145,
    hardwareNote: "Antminer S9 (98 J/TH) & Avalon 741 (158 J/TH) + legacy S7 tail",
  },
  {
    date: "2018-12-01",
    jPerTh: 102,
    hardwareNote: "Antminer S9/S9i/S9j (93-98 J/TH) & WhatsMiner M3 fleet maturity",
  },
  {
    date: "2020-04-01",
    jPerTh: 63,
    hardwareNote: "Antminer S17 (45 J/TH) & WhatsMiner M20S (48 J/TH) + legacy S9 pre-halving",
  },
  {
    date: "2021-11-01",
    jPerTh: 44,
    hardwareNote: "Antminer S19/S19 Pro (29.5-34.5 J/TH) & M30S (38 J/TH) + S17/M20S",
  },
  {
    date: "2022-11-01",
    jPerTh: 36,
    hardwareNote: "S19j Pro (30.5 J/TH), M30S++ (31 J/TH) & early S19 XP (21.5 J/TH)",
  },
  {
    date: "2024-04-20",
    jPerTh: 28.5,
    hardwareNote: "Halving 4 fleet: S19 XP (21.5), S19k Pro (23), early S21 (17.5) & S19j Pro",
  },
  {
    date: "2025-10-01",
    jPerTh: 20.5,
    hardwareNote: "Antminer S21 (17.5), S21 Pro (15.0), S21 XP (13.5), M60S (18.5) + S19 XP",
  },
  {
    date: "2026-12-01",
    jPerTh: 17.5,
    hardwareNote: "S21 Pro/XP/S21+ & Sealminer A2/A3 fleet scale; post-halving S19j retirement",
  },
] as const;

const PARSED_MILESTONES = FLEET_EFFICIENCY_MILESTONES.map((m) => ({
  ...m,
  ms: Date.parse(`${m.date}T00:00:00Z`),
  lnJPerTh: Math.log(m.jPerTh),
}));

/**
 * Deterministic Bitcoin protocol block subsidy at a given chain height:
 * `50 / 2^floor(height / 210_000)`.
 */
export function computeBlockSubsidy(blockHeight: number): number {
  if (!Number.isFinite(blockHeight) || blockHeight < 0) {
    return INITIAL_BLOCK_SUBSIDY_BTC;
  }
  const halvings = Math.floor(blockHeight / BLOCKS_PER_HALVING);
  if (halvings >= 64) return 0;
  return INITIAL_BLOCK_SUBSIDY_BTC / 2 ** halvings;
}

/**
 * Nominal daily BTC issuance (`144 * blockSubsidy(blockHeight)`).
 * Avoids artificial daily noise from Poisson block-arrival variance.
 */
export function computeNominalDailyIssuance(blockHeight: number): number {
  return NOMINAL_BLOCKS_PER_DAY * computeBlockSubsidy(blockHeight);
}

/**
 * Evaluates the strictly causal, non-circular ASIC fleet efficiency (J/TH) on `date`.
 * - Returns `null` before `2014-01-01` (pre-ASIC era).
 * - Log-linearly interpolates between adjacent verified hardware milestones.
 * - Clamps to the latest verified milestone after `2026-12-01` (no unverified extrapolation).
 */
export function evaluateFleetEfficiencyJPerTh(date: ISODate): number | null {
  if (typeof date !== "string" || date.length < 10) return null;
  const iso = date.slice(0, 10);
  if (iso < MINER_ASIC_ERA_START_DATE) return null;

  const targetMs = Date.parse(`${iso}T00:00:00Z`);
  if (!Number.isFinite(targetMs)) return null;

  const first = PARSED_MILESTONES[0]!;
  if (targetMs <= first.ms) return first.jPerTh;

  const last = PARSED_MILESTONES[PARSED_MILESTONES.length - 1]!;
  if (targetMs >= last.ms) return last.jPerTh;

  for (let i = 0; i < PARSED_MILESTONES.length - 1; i += 1) {
    const a = PARSED_MILESTONES[i]!;
    const b = PARSED_MILESTONES[i + 1]!;
    if (targetMs >= a.ms && targetMs <= b.ms) {
      if (targetMs === a.ms) return a.jPerTh;
      if (targetMs === b.ms) return b.jPerTh;
      const frac = (targetMs - a.ms) / (b.ms - a.ms);
      return Math.exp(a.lnJPerTh + frac * (b.lnJPerTh - a.lnJPerTh));
    }
  }

  return last.jPerTh;
}

export interface MinerCostDailyPoint {
  date: ISODate;
  sma14HashRateThs: number | null;
  hashRateEh: number | null;
  fleetEfficiencyJPerTh: number | null;
  nominalDailyIssuanceBtc: number;
  dailyKwh: number | null;
  minerElecFloor: number | null;
  minerProdCost: number | null;
  minerElecRatio: number | null;
}

export interface MinerCostSeriesResult {
  points: MinerCostDailyPoint[];
  latest: MinerCostDailyPoint | null;
}

export function computeMinerCostPoint(params: {
  date: ISODate;
  priceUsd: number;
  blockHeight: number;
  sma14HashRateThs: number | null;
  elecRateUsdPerKwh?: number;
  pue?: number;
  elecToTotalCostRatio?: number;
}): MinerCostDailyPoint {
  const elecRate = params.elecRateUsdPerKwh ?? DEFAULT_ELEC_RATE_USD;
  const pue = params.pue ?? DEFAULT_PUE;
  const elecToTotal = params.elecToTotalCostRatio ?? ELEC_TO_TOTAL_COST_RATIO;

  const fleetEfficiencyJPerTh = evaluateFleetEfficiencyJPerTh(params.date);
  const nominalDailyIssuanceBtc = computeNominalDailyIssuance(params.blockHeight);
  const validHashRate =
    params.sma14HashRateThs !== null &&
    Number.isFinite(params.sma14HashRateThs) &&
    params.sma14HashRateThs > 0
      ? params.sma14HashRateThs
      : null;

  const hashRateEh = validHashRate !== null ? validHashRate / 1_000_000 : null;

  if (
    fleetEfficiencyJPerTh === null ||
    validHashRate === null ||
    !Number.isFinite(nominalDailyIssuanceBtc) ||
    nominalDailyIssuanceBtc <= 0 ||
    !Number.isFinite(elecRate) ||
    elecRate <= 0 ||
    !Number.isFinite(pue) ||
    pue <= 0 ||
    !Number.isFinite(elecToTotal) ||
    elecToTotal <= 0
  ) {
    return {
      date: params.date,
      sma14HashRateThs: validHashRate,
      hashRateEh,
      fleetEfficiencyJPerTh,
      nominalDailyIssuanceBtc,
      dailyKwh: null,
      minerElecFloor: null,
      minerProdCost: null,
      minerElecRatio: null,
    };
  }

  const dailyKwh = (validHashRate * fleetEfficiencyJPerTh * pue * 24) / 1_000;
  const minerElecFloor = (dailyKwh * elecRate) / nominalDailyIssuanceBtc;
  const minerProdCost = minerElecFloor / elecToTotal;
  const minerElecRatio =
    Number.isFinite(params.priceUsd) && params.priceUsd > 0 && minerElecFloor > 0
      ? params.priceUsd / minerElecFloor
      : null;

  return {
    date: params.date,
    sma14HashRateThs: validHashRate,
    hashRateEh,
    fleetEfficiencyJPerTh,
    nominalDailyIssuanceBtc,
    dailyKwh,
    minerElecFloor,
    minerProdCost,
    minerElecRatio,
  };
}

/**
 * Computes the strictly causal daily Miner Electrical Production Cost series.
 * Index `i` depends exclusively on `rows[0..i]` (14-day trailing SMA of HashRate,
 * blockHeight at `i`, priceUsd at `i`, and date at `i`).
 */
export function computeMinerCostSeries(
  rows: readonly Pick<
    BtcDailySeedRow,
    "date" | "priceUsd" | "blockHeight" | "hashRate"
  >[],
  options: {
    hashRateSmaDays?: number;
    elecRateUsdPerKwh?: number;
    pue?: number;
    elecToTotalCostRatio?: number;
  } = {},
): MinerCostSeriesResult {
  const rawWindowDays =
    typeof options.hashRateSmaDays === "number" &&
    Number.isFinite(options.hashRateSmaDays)
      ? options.hashRateSmaDays
      : MINER_HASHRATE_SMA_DAYS;
  const windowDays = Math.max(1, Math.floor(rawWindowDays));
  const points: MinerCostDailyPoint[] = new Array(rows.length);

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    const startIdx = Math.max(0, i - windowDays + 1);
    let hrSum = 0;
    let hrCount = 0;
    for (let j = startIdx; j <= i; j += 1) {
      const hr = rows[j]!.hashRate;
      if (typeof hr === "number" && Number.isFinite(hr) && hr > 0) {
        hrSum += hr;
        hrCount += 1;
      }
    }
    const sma14HashRateThs = hrCount > 0 ? hrSum / hrCount : null;

    points[i] = computeMinerCostPoint({
      date: row.date,
      priceUsd: row.priceUsd,
      blockHeight: row.blockHeight,
      sma14HashRateThs,
      elecRateUsdPerKwh: options.elecRateUsdPerKwh,
      pue: options.pue,
      elecToTotalCostRatio: options.elecToTotalCostRatio,
    });
  }

  return {
    points,
    latest: points.length > 0 ? points[points.length - 1]! : null,
  };
}
