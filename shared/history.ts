import type {
  ColumnarHistoryDocument,
  HistoryColumns,
  HistoryDailyRow,
  HistoryDocument,
  WireHistoryDocument,
} from "./types.ts";

export const HISTORY_COLUMN_KEYS: readonly (keyof HistoryColumns)[] = [
  "date",
  "price",
  "mvrv",
  "realizedPrice",
  "blockHeight",
  "gold",
  "goldFilled",
  "sma200d",
  "sma200w",
  "vol90",
  "vol365",
  "netLiquidityMillions",
  "netLiquidityYoYPct",
  "nfci",
  "funding30dAnnPct",
  "compositeScore",
  "powerLawFair",
  "cycleLowsFloor",
  "logLogPeak",
  "logLogTrough",
  "linearCeiling",
  "linearFloor",
  "minerElecFloor",
  "minerProdCost",
  "powerLawPct",
  "cycleLowsPct",
  "logLogPeaksPct",
  "sma200wRatio",
  "mayerMultiple",
  "btcGoldZ4y",
  "minerElecRatio",
  "scorePowerLaw",
  "scoreOnchainMvrv",
  "scoreTechnicalSma",
  "scoreMacroLiquidity",
  "scoreDerivativesFunding",
  "overlayCycleLows",
  "overlayLogLogPeaks",
  "overlayBtcGold",
] as const;

/**
 * Lossless structural transpose from row-oriented HistoryDocument to
 * ColumnarHistoryDocument. Copies every number, null, boolean, and date
 * verbatim without rounding or arithmetic.
 */
export function encodeHistoryDocument(
  doc: HistoryDocument,
): ColumnarHistoryDocument {
  const n = doc.rows.length;
  const date = new Array<string>(n);
  const price = new Array<number>(n);
  const mvrv = new Array<number | null>(n);
  const realizedPrice = new Array<number | null>(n);
  const blockHeight = new Array<number>(n);
  const gold = new Array<number>(n);
  const goldFilled = new Array<boolean>(n);
  const sma200d = new Array<number | null>(n);
  const sma200w = new Array<number | null>(n);
  const vol90 = new Array<number | null>(n);
  const vol365 = new Array<number | null>(n);
  const netLiquidityMillions = new Array<number | null>(n);
  const netLiquidityYoYPct = new Array<number | null>(n);
  const nfci = new Array<number | null>(n);
  const funding30dAnnPct = new Array<number | null>(n);
  const compositeScore = new Array<number>(n);
  const powerLawFair = new Array<number>(n);
  const cycleLowsFloor = new Array<number | null>(n);
  const logLogPeak = new Array<number | null>(n);
  const logLogTrough = new Array<number | null>(n);
  const linearCeiling = new Array<number | null>(n);
  const linearFloor = new Array<number | null>(n);
  const minerElecFloor = new Array<number | null>(n);
  const minerProdCost = new Array<number | null>(n);
  const powerLawPct = new Array<number>(n);
  const cycleLowsPct = new Array<number | null>(n);
  const logLogPeaksPct = new Array<number | null>(n);
  const sma200wRatio = new Array<number | null>(n);
  const mayerMultiple = new Array<number | null>(n);
  const btcGoldZ4y = new Array<number | null>(n);
  const minerElecRatio = new Array<number | null>(n);
  const scorePowerLaw = new Array<number>(n);
  const scoreOnchainMvrv = new Array<number | null>(n);
  const scoreTechnicalSma = new Array<number | null>(n);
  const scoreMacroLiquidity = new Array<number | null>(n);
  const scoreDerivativesFunding = new Array<number | null>(n);
  const overlayCycleLows = new Array<number | null>(n);
  const overlayLogLogPeaks = new Array<number | null>(n);
  const overlayBtcGold = new Array<number | null>(n);

  for (let i = 0; i < n; i += 1) {
    const r = doc.rows[i]!;
    date[i] = r.date;
    price[i] = r.price;
    mvrv[i] = r.mvrv;
    realizedPrice[i] = r.realizedPrice;
    blockHeight[i] = r.blockHeight;
    gold[i] = r.gold;
    goldFilled[i] = r.goldFilled;
    sma200d[i] = r.sma200d;
    sma200w[i] = r.sma200w;
    vol90[i] = r.vol90;
    vol365[i] = r.vol365;
    netLiquidityMillions[i] = r.netLiquidityMillions;
    netLiquidityYoYPct[i] = r.netLiquidityYoYPct;
    nfci[i] = r.nfci;
    funding30dAnnPct[i] = r.funding30dAnnPct;
    compositeScore[i] = r.compositeScore;

    powerLawFair[i] = r.models.powerLawFair;
    cycleLowsFloor[i] = r.models.cycleLowsFloor;
    logLogPeak[i] = r.models.logLogPeak;
    logLogTrough[i] = r.models.logLogTrough;
    linearCeiling[i] = r.models.linearCeiling;
    linearFloor[i] = r.models.linearFloor;
    minerElecFloor[i] = r.models.minerElecFloor;
    minerProdCost[i] = r.models.minerProdCost;

    powerLawPct[i] = r.gaps.powerLawPct;
    cycleLowsPct[i] = r.gaps.cycleLowsPct;
    logLogPeaksPct[i] = r.gaps.logLogPeaksPct;
    sma200wRatio[i] = r.gaps.sma200wRatio;
    mayerMultiple[i] = r.gaps.mayerMultiple;
    btcGoldZ4y[i] = r.gaps.btcGoldZ4y;
    minerElecRatio[i] = r.gaps.minerElecRatio;

    scorePowerLaw[i] = r.signalScores["power-law"];
    scoreOnchainMvrv[i] = r.signalScores["onchain-mvrv"];
    scoreTechnicalSma[i] = r.signalScores["technical-sma"];
    scoreMacroLiquidity[i] = r.signalScores["macro-liquidity"];
    scoreDerivativesFunding[i] = r.signalScores["derivatives-funding"];

    overlayCycleLows[i] = r.overlayScores["cycle-lows"];
    overlayLogLogPeaks[i] = r.overlayScores["log-log-peaks"];
    overlayBtcGold[i] = r.overlayScores["btc-gold"];
  }

  return {
    schemaVersion: doc.schemaVersion,
    encoding: "columnar",
    generatedAt: doc.generatedAt,
    startDate: doc.startDate,
    endDate: doc.endDate,
    rowCount: n,
    columns: {
      date,
      price,
      mvrv,
      realizedPrice,
      blockHeight,
      gold,
      goldFilled,
      sma200d,
      sma200w,
      vol90,
      vol365,
      netLiquidityMillions,
      netLiquidityYoYPct,
      nfci,
      funding30dAnnPct,
      compositeScore,
      powerLawFair,
      cycleLowsFloor,
      logLogPeak,
      logLogTrough,
      linearCeiling,
      linearFloor,
      minerElecFloor,
      minerProdCost,
      powerLawPct,
      cycleLowsPct,
      logLogPeaksPct,
      sma200wRatio,
      mayerMultiple,
      btcGoldZ4y,
      minerElecRatio,
      scorePowerLaw,
      scoreOnchainMvrv,
      scoreTechnicalSma,
      scoreMacroLiquidity,
      scoreDerivativesFunding,
      overlayCycleLows,
      overlayLogLogPeaks,
      overlayBtcGold,
    },
  };
}

export function isValidColumnarHistoryDocument(
  doc: unknown,
): doc is ColumnarHistoryDocument {
  if (!doc || typeof doc !== "object") return false;
  const d = doc as Partial<ColumnarHistoryDocument>;
  if (
    d.schemaVersion !== 3 ||
    d.encoding !== "columnar" ||
    typeof d.generatedAt !== "string" ||
    typeof d.startDate !== "string" ||
    typeof d.endDate !== "string" ||
    typeof d.rowCount !== "number" ||
    !Number.isInteger(d.rowCount) ||
    d.rowCount <= 0 ||
    !d.columns ||
    typeof d.columns !== "object"
  ) {
    return false;
  }

  const cols = d.columns as unknown as Record<string, unknown>;
  for (const key of HISTORY_COLUMN_KEYS) {
    const arr = cols[key];
    if (!Array.isArray(arr) || arr.length !== d.rowCount) {
      return false;
    }
  }
  return true;
}

export function isValidRowHistoryDocument(
  doc: unknown,
): doc is HistoryDocument {
  if (!doc || typeof doc !== "object") return false;
  const d = doc as Partial<HistoryDocument>;
  return (
    d.schemaVersion === 3 &&
    Array.isArray(d.rows) &&
    d.rows.length > 0
  );
}

export function isValidWireHistoryDocument(
  doc: unknown,
): doc is WireHistoryDocument {
  return isValidColumnarHistoryDocument(doc) || isValidRowHistoryDocument(doc);
}

/**
 * Hydrates a columnar or row-oriented v3 WireHistoryDocument into the
 * canonical HistoryDocument (`rows: HistoryDailyRow[]`) without altering any values.
 */
export function decodeHistoryDocument(doc: unknown): HistoryDocument | null {
  if (isValidColumnarHistoryDocument(doc)) {
    const n = doc.rowCount;
    const c = doc.columns;
    const rows = new Array<HistoryDailyRow>(n);
    for (let i = 0; i < n; i += 1) {
      const z4y = c.btcGoldZ4y[i]!;
      rows[i] = {
        date: c.date[i]!,
        price: c.price[i]!,
        mvrv: c.mvrv[i]!,
        realizedPrice: c.realizedPrice[i]!,
        blockHeight: c.blockHeight[i]!,
        gold: c.gold[i]!,
        goldFilled: c.goldFilled[i]!,
        sma200d: c.sma200d[i]!,
        sma200w: c.sma200w[i]!,
        vol90: c.vol90[i]!,
        vol365: c.vol365[i]!,
        netLiquidityMillions: c.netLiquidityMillions[i]!,
        netLiquidityYoYPct: c.netLiquidityYoYPct[i]!,
        nfci: c.nfci[i]!,
        funding30dAnnPct: c.funding30dAnnPct[i]!,
        compositeScore: c.compositeScore[i]!,
        models: {
          powerLawFair: c.powerLawFair[i]!,
          cycleLowsFloor: c.cycleLowsFloor[i]!,
          logLogPeak: c.logLogPeak[i]!,
          logLogTrough: c.logLogTrough[i]!,
          linearCeiling: c.linearCeiling[i]!,
          linearFloor: c.linearFloor[i]!,
          minerElecFloor: c.minerElecFloor[i]!,
          minerProdCost: c.minerProdCost[i]!,
        },
        gaps: {
          powerLawPct: c.powerLawPct[i]!,
          cycleLowsPct: c.cycleLowsPct[i]!,
          logLogPeaksPct: c.logLogPeaksPct[i]!,
          sma200wRatio: c.sma200wRatio[i]!,
          mayerMultiple: c.mayerMultiple[i]!,
          btcGoldZ4y: z4y,
          btcGoldZ52w: z4y,
          minerElecRatio: c.minerElecRatio[i]!,
        },
        signalScores: {
          "power-law": c.scorePowerLaw[i]!,
          "onchain-mvrv": c.scoreOnchainMvrv[i]!,
          "technical-sma": c.scoreTechnicalSma[i]!,
          "macro-liquidity": c.scoreMacroLiquidity[i]!,
          "derivatives-funding": c.scoreDerivativesFunding[i]!,
        },
        overlayScores: {
          "cycle-lows": c.overlayCycleLows[i]!,
          "log-log-peaks": c.overlayLogLogPeaks[i]!,
          "btc-gold": c.overlayBtcGold[i]!,
        },
      };
    }

    return {
      schemaVersion: doc.schemaVersion,
      generatedAt: doc.generatedAt,
      startDate: doc.startDate,
      endDate: doc.endDate,
      rowCount: n,
      rows,
    };
  }

  if (isValidRowHistoryDocument(doc)) {
    return doc;
  }

  return null;
}
