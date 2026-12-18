import { useEffect, useMemo, useRef, useState } from "react";
import { DYNAMIC_DCA_MULTIPLIERS } from "../../shared/backtest.ts";
import {
  applyRegimeBreakToPostures,
  getCompositeZone,
  getCompositeZoneById,
} from "../../shared/composite.ts";
import { clamp, roundTo } from "../../shared/math.ts";
import {
  COMPOSITE_ZONES,
  type CompositeZoneId,
  type LiveDocument,
} from "../../shared/types.ts";
import {
  formatUsd,
  getZoneColorVar,
  getZoneSoftVar,
} from "../lib/format.ts";
import {
  DEFAULT_LOCAL_SIZING,
  clearLocalSizingStorage,
  loadLocalSizingFromStorage,
  saveLocalSizingToStorage,
  type BudgetCadence,
  type LocalSizingPrefs,
} from "../lib/prefs.ts";

export interface PersonalDrawerProps {
  live: LiveDocument;
  customCompositeScore?: number | null;
  defaultOpen?: boolean;
  simulatorWeeklyUsd?: number;
  onSyncSimulatorWeeklyUsd?: (nextWeeklyUsd: number) => void;
  externalSyncRequest?: {
    id: number;
    weeklyUsd: number;
    activateCustomScore: boolean;
  } | null;
}

export interface SizingPreview {
  zoneId: LiveDocument["composite"]["zoneId"];
  zoneLabel: string;
  multiplier: number;
  baselineBudgetUsd: number;
  targetDeploymentUsd: number;
  effectiveDeploymentUsd: number;
  dryPowderDeltaUsd: number; // positive = banked to dry powder, negative = drawn from reserve
  estimatedBtcPerPeriod: number;
  allocationGapPct: number | null;
  allocationGuidance: string;
}

export function computeSizingPreview(
  sizing: LocalSizingPrefs,
  score: number,
  spotPriceUsd: number,
  heldCoinsPosture: string,
  explicitZoneId?: CompositeZoneId,
  newCashPostureOverride?: string,
): SizingPreview {
  const displayScore = roundTo(clamp(score, 0, 100), 1);
  const zone =
    (explicitZoneId ? getCompositeZoneById(explicitZoneId) : undefined) ??
    getCompositeZone(displayScore);
  const multiplier = DYNAMIC_DCA_MULTIPLIERS[zone.id];
  const baselineBudgetUsd = Math.max(0, sizing.budgetUsd);
  const targetDeploymentUsd = baselineBudgetUsd * multiplier;

  let effectiveDeploymentUsd = targetDeploymentUsd;
  let dryPowderDeltaUsd = 0;

  if (multiplier > 1) {
    const extraWanted = targetDeploymentUsd - baselineBudgetUsd;
    if (sizing.dryPowderUsd !== null) {
      const availableReserve = Math.max(0, sizing.dryPowderUsd);
      const drawn = Math.min(availableReserve, extraWanted);
      effectiveDeploymentUsd = baselineBudgetUsd + drawn;
      dryPowderDeltaUsd = drawn > 0 ? -drawn : 0;
    } else {
      // No dry powder cap entered (null): show unconstrained accelerated target deployment
      effectiveDeploymentUsd = targetDeploymentUsd;
      dryPowderDeltaUsd = 0;
    }
  } else if (multiplier < 1) {
    effectiveDeploymentUsd = targetDeploymentUsd;
    dryPowderDeltaUsd = baselineBudgetUsd - targetDeploymentUsd;
  }

  const estimatedBtcPerPeriod =
    spotPriceUsd > 0 ? effectiveDeploymentUsd / spotPriceUsd : 0;

  let allocationGapPct: number | null = null;
  let allocationGuidance = heldCoinsPosture;

  if (
    sizing.targetAllocationPct !== null &&
    sizing.currentAllocationPct !== null
  ) {
    allocationGapPct = roundTo(
      sizing.currentAllocationPct - sizing.targetAllocationPct,
      1,
    );
    if (allocationGapPct < -0.5) {
      allocationGuidance = `Under target by ${Math.abs(allocationGapPct).toFixed(1)} pp — ${newCashPostureOverride ?? zone.newCashPosture}`;
    } else if (allocationGapPct > 0.5) {
      allocationGuidance =
        zone.minScore >= 80
          ? `Over target by +${allocationGapPct.toFixed(1)} pp in an overheated zone — ${heldCoinsPosture}`
          : `Over target by +${allocationGapPct.toFixed(1)} pp, but macro zone is ${zone.label} — ${heldCoinsPosture}`;
    } else {
      allocationGuidance = `On target (${sizing.targetAllocationPct.toFixed(1)}%) — ${heldCoinsPosture}`;
    }
  } else if (sizing.targetAllocationPct !== null) {
    allocationGuidance = `Target ${sizing.targetAllocationPct.toFixed(1)}% BTC weight — ${heldCoinsPosture}`;
  }

  return {
    zoneId: zone.id,
    zoneLabel: zone.label,
    multiplier,
    baselineBudgetUsd,
    targetDeploymentUsd,
    effectiveDeploymentUsd,
    dryPowderDeltaUsd,
    estimatedBtcPerPeriod,
    allocationGapPct,
    allocationGuidance,
  };
}

function parseNonNegativeInput(raw: string, max: number): number {
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return 0;
  return roundTo(clamp(num, 0, max), 2);
}

function parseNullableNonNegativeInput(
  raw: string,
  max: number,
): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return null;
  return roundTo(clamp(num, 0, max), 2);
}

function parseNullablePctInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return null;
  return roundTo(clamp(num, 0, 100), 1);
}

function formatWholeOrUsd(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) {
    return "—";
  }
  const rounded = roundTo(amount, 2);
  if (Number.isInteger(rounded)) {
    return formatUsd(rounded, { decimals: 0 });
  }
  return formatUsd(rounded, { decimals: 2 });
}

export function formatZoneStripAmounts(
  budgetUsd: number,
): Record<CompositeZoneId, string> {
  const safeBudget = Number.isFinite(budgetUsd) ? Math.max(0, budgetUsd) : 0;
  const rawAmounts = COMPOSITE_ZONES.map((z) => ({
    id: z.id,
    amount: roundTo(safeBudget * DYNAMIC_DCA_MULTIPLIERS[z.id], 2),
  }));
  const hasFractionalCents = rawAmounts.some(
    (entry) =>
      entry.amount < 1000 &&
      Math.abs(entry.amount - Math.round(entry.amount)) > 1e-6,
  );
  const out = {} as Record<CompositeZoneId, string>;
  for (const { id, amount } of rawAmounts) {
    out[id] =
      amount >= 1000
        ? formatUsd(amount, { compact: true })
        : formatUsd(amount, { decimals: hasFractionalCents ? 2 : 0 });
  }
  return out;
}

export function PersonalDrawer({
  live,
  customCompositeScore = null,
  defaultOpen = false,
  simulatorWeeklyUsd,
  onSyncSimulatorWeeklyUsd,
  externalSyncRequest = null,
}: PersonalDrawerProps) {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [sizing, setSizing] = useState<LocalSizingPrefs>(() =>
    loadLocalSizingFromStorage(),
  );
  const [hasUserEdited, setHasUserEdited] = useState(false);
  const [budgetDraft, setBudgetDraft] = useState<string>(() =>
    String(sizing.budgetUsd),
  );
  const [dryPowderDraft, setDryPowderDraft] = useState<string>(() =>
    sizing.dryPowderUsd === null ? "" : String(sizing.dryPowderUsd),
  );
  const [useCustomScore, setUseCustomScore] = useState(false);
  const lastHandledSyncIdRef = useRef<number>(0);

  useEffect(() => {
    if (!hasUserEdited) return;
    saveLocalSizingToStorage(sizing);
  }, [hasUserEdited, sizing]);

  useEffect(() => {
    if (customCompositeScore === null) {
      setUseCustomScore(false);
    }
  }, [customCompositeScore]);

  useEffect(() => {
    if (!externalSyncRequest || externalSyncRequest.id <= 0) return;
    if (externalSyncRequest.id === lastHandledSyncIdRef.current) return;
    lastHandledSyncIdRef.current = externalSyncRequest.id;
    const nextBudget = roundTo(
      clamp(externalSyncRequest.weeklyUsd, 0, 1_000_000),
      2,
    );
    setIsOpen(true);
    setUseCustomScore(
      externalSyncRequest.activateCustomScore && customCompositeScore !== null,
    );
    setHasUserEdited(true);
    setSizing((prev) => ({
      ...prev,
      cadence: "weekly",
      budgetUsd: nextBudget,
    }));
    setBudgetDraft(String(nextBudget));
  }, [externalSyncRequest, customCompositeScore]);

  const updateSizing = (
    updater: (prev: LocalSizingPrefs) => LocalSizingPrefs,
  ) => {
    setHasUserEdited(true);
    setSizing(updater);
  };

  const usingCustomScore =
    useCustomScore &&
    customCompositeScore !== null &&
    Number.isFinite(customCompositeScore);
  const effectiveScore = roundTo(
    clamp(
      usingCustomScore ? customCompositeScore! : live.composite.score,
      0,
      100,
    ),
    1,
  );

  const activeZone = useMemo(
    () =>
      (!usingCustomScore
        ? getCompositeZoneById(live.composite.zoneId)
        : undefined) ?? getCompositeZone(effectiveScore),
    [usingCustomScore, live.composite.zoneId, effectiveScore],
  );
  const toneVar = getZoneColorVar(activeZone.tone);
  const toneSoftVar = getZoneSoftVar(activeZone.tone);

  const regimeBreak = live.composite.regimeBreak;
  const effectivePostures = useMemo(
    () =>
      !usingCustomScore
        ? {
            newCashPosture: live.composite.newCashPosture,
            heldCoinsPosture: live.composite.heldCoinsPosture,
          }
        : regimeBreak?.active
          ? applyRegimeBreakToPostures(activeZone, regimeBreak)
          : {
              newCashPosture: activeZone.newCashPosture,
              heldCoinsPosture: activeZone.heldCoinsPosture,
            },
    [
      usingCustomScore,
      live.composite.newCashPosture,
      live.composite.heldCoinsPosture,
      regimeBreak,
      activeZone,
    ],
  );

  const preview = useMemo(
    () =>
      computeSizingPreview(
        sizing,
        effectiveScore,
        live.spot.priceUsd,
        effectivePostures.heldCoinsPosture,
        activeZone.id,
        effectivePostures.newCashPosture,
      ),
    [
      sizing,
      effectiveScore,
      live.spot.priceUsd,
      effectivePostures.heldCoinsPosture,
      effectivePostures.newCashPosture,
      activeZone.id,
    ],
  );

  const periodNoun = sizing.cadence === "monthly" ? "month" : "week";
  const zoneStripAmounts = useMemo(
    () => formatZoneStripAmounts(sizing.budgetUsd),
    [sizing.budgetUsd],
  );

  const handleClear = () => {
    clearLocalSizingStorage();
    setHasUserEdited(false);
    setSizing({ ...DEFAULT_LOCAL_SIZING });
    setBudgetDraft(String(DEFAULT_LOCAL_SIZING.budgetUsd));
    setDryPowderDraft(
      DEFAULT_LOCAL_SIZING.dryPowderUsd === null
        ? ""
        : String(DEFAULT_LOCAL_SIZING.dryPowderUsd),
    );
  };

  return (
    <section
      id="personal-drawer"
      aria-label="Local-Only Portfolio Sizing Drawer"
      className="btc-card overflow-hidden rounded-2xl"
      data-testid="personal-drawer"
    >
      {/* Collapsible Header Bar */}
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls="personal-sizing-panel"
        onClick={() => setIsOpen((prev) => !prev)}
        data-testid="personal-drawer-toggle"
        className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left transition-colors sm:px-6"
        style={{
          backgroundColor: isOpen ? "var(--bg-inset)" : "transparent",
          cursor: "pointer",
        }}
      >
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="text-sm font-semibold tracking-tight"
              style={{ color: "var(--text-primary)" }}
            >
              Local-Only Portfolio Sizing Preview
            </span>
            <span
              className="font-mono-tabular rounded-full border px-2 py-0.5 text-[10px] font-semibold"
              style={{
                backgroundColor: "var(--tone-emerald-soft)",
                borderColor: "var(--tone-emerald)",
                color: "var(--tone-emerald)",
              }}
            >
              Browser-Local Only · Never Sent
            </span>
          </div>
          <p
            className="text-xs"
            style={{ color: "var(--text-muted)" }}
          >
            Optional calculator mapping a hypothetical weekly/monthly budget or
            target BTC allocation to today&apos;s {activeZone.label} zone (
            {preview.multiplier.toFixed(1)}×).
          </p>
        </div>

        <span
          className="font-mono-tabular shrink-0 rounded-lg border px-2.5 py-1 text-xs font-medium"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-subtle)",
            color: "var(--text-secondary)",
          }}
        >
          {isOpen ? "Collapse −" : "Open Drawer +"}
        </span>
      </button>

      {/* Expanded Drawer Content */}
      {isOpen ? (
        <div
          id="personal-sizing-panel"
          className="space-y-5 border-t p-4 sm:p-6"
          style={{ borderColor: "var(--border-subtle)" }}
          data-testid="personal-drawer-content"
        >
          {/* Privacy Assurance & Optional Custom Score Switch */}
          {regimeBreak?.active ? (
            <div
              role="alert"
              data-testid="sizing-regime-break-notice"
              className="font-mono-tabular rounded-xl border px-3 py-2 text-[11px]"
              style={{
                backgroundColor: "var(--tone-amber-soft)",
                borderColor: "var(--tone-amber)",
                color: "var(--text-primary)",
              }}
            >
              <strong style={{ color: "var(--tone-amber)" }}>
                Regime-Break Caution Active:
              </strong>{" "}
              {regimeBreak.caveat}
            </div>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p
              className="font-mono-tabular text-[11px]"
              style={{ color: "var(--text-dim)" }}
            >
              Stored solely in localStorage (<code>btc-insights:sizing:v1</code>
              ). Excluded from shareable URL hashes and zero network calls.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {customCompositeScore !== null ? (
                <button
                  type="button"
                  aria-pressed={useCustomScore}
                  onClick={() => setUseCustomScore((p) => !p)}
                  data-testid="sizing-use-custom-score"
                  className="btc-btn min-h-[44px] rounded-lg px-2.5 py-1 text-[11px] font-medium"
                >
                  {useCustomScore
                    ? `Using Custom Weights (${customCompositeScore.toFixed(1)})`
                    : `Preview Custom Weights (${customCompositeScore.toFixed(1)})`}
                </button>
              ) : null}
              <button
                type="button"
                onClick={handleClear}
                data-testid="clear-sizing-btn"
                className="btc-btn min-h-[44px] rounded-lg px-2.5 py-1 text-[11px] font-medium"
              >
                Clear Local Sizing
              </button>
            </div>
          </div>

          {/* Inputs + Live Zone Output */}
          <div className="grid gap-4 lg:grid-cols-12">
            {/* Inputs */}
            <div className="btc-inset min-w-0 space-y-3 rounded-xl p-4 lg:col-span-5">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="sizing-budget-usd"
                    className="font-mono-tabular block text-[11px] font-medium"
                    style={{ color: "var(--text-muted)" }}
                  >
                    Hypothetical Budget (USD)
                  </label>
                  <input
                    id="sizing-budget-usd"
                    data-testid="sizing-budget-input"
                    type="number"
                    min={0}
                    max={1000000}
                    step="any"
                    value={budgetDraft}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setBudgetDraft(raw);
                      updateSizing((prev) => ({
                        ...prev,
                        budgetUsd: parseNonNegativeInput(raw, 1_000_000),
                      }));
                    }}
                    onBlur={() => {
                      setBudgetDraft(String(sizing.budgetUsd));
                    }}
                    className="font-mono-tabular mt-1 w-full rounded-lg border px-2.5 py-1.5 text-sm font-semibold"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  />
                </div>

                <div>
                  <span
                    className="font-mono-tabular block text-[11px] font-medium"
                    style={{ color: "var(--text-muted)" }}
                  >
                    DCA Cadence
                  </span>
                  <div
                    className="mt-1 grid grid-cols-2 gap-1 rounded-lg border p-0.5"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-subtle)",
                    }}
                    role="group"
                    aria-label="Budget cadence"
                  >
                    {(["weekly", "monthly"] as const).map(
                      (cad: BudgetCadence) => (
                        <button
                          key={cad}
                          type="button"
                          aria-pressed={sizing.cadence === cad}
                          onClick={() =>
                            updateSizing((prev) => ({ ...prev, cadence: cad }))
                          }
                          data-testid={`sizing-cadence-${cad}`}
                          className="btc-btn min-h-[44px] rounded-md border-0 py-1 text-xs font-medium capitalize sm:min-h-[36px]"
                        >
                          {cad}
                        </button>
                      ),
                    )}
                  </div>
                </div>
              </div>

              {simulatorWeeklyUsd !== undefined ? (
                <div
                  className="flex flex-wrap items-center gap-2 rounded-lg border px-2.5 py-2"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    borderColor: "var(--border-subtle)",
                  }}
                  data-testid="sizing-simulator-link"
                >
                  {sizing.cadence === "weekly" &&
                  Math.abs(sizing.budgetUsd - simulatorWeeklyUsd) < 0.01 ? (
                    <span
                      data-testid="sizing-budget-linked-badge"
                      className="font-mono-tabular inline-flex items-center rounded-full border px-2.5 py-1 text-[11px] font-semibold"
                      style={{
                        backgroundColor: "var(--tone-emerald-soft)",
                        borderColor: "var(--tone-emerald)",
                        color: "var(--tone-emerald)",
                      }}
                    >
                      Synced with Simulator ({formatWholeOrUsd(simulatorWeeklyUsd)}/wk)
                    </span>
                  ) : (
                    <>
                      <button
                        type="button"
                        data-testid="sizing-sync-simulator-budget"
                        onClick={() => {
                          const next = roundTo(
                            clamp(simulatorWeeklyUsd, 0, 1_000_000),
                            2,
                          );
                          updateSizing((prev) => ({
                            ...prev,
                            cadence: "weekly",
                            budgetUsd: next,
                          }));
                          setBudgetDraft(String(next));
                        }}
                        className="btc-btn font-mono-tabular min-h-[44px] rounded-lg px-2.5 py-1.5 text-[11px] font-medium"
                      >
                        Match Simulator ({formatWholeOrUsd(simulatorWeeklyUsd)}/wk)
                      </button>
                      {sizing.cadence === "weekly" &&
                      sizing.budgetUsd > 0 &&
                      onSyncSimulatorWeeklyUsd
                        ? (() => {
                            const simulatorTargetBudget = Math.min(
                              100_000,
                              Math.max(1, Math.round(sizing.budgetUsd)),
                            );
                            return (
                              <button
                                type="button"
                                data-testid="sizing-push-budget-to-sim"
                                onClick={() =>
                                  onSyncSimulatorWeeklyUsd(simulatorTargetBudget)
                                }
                                className="btc-btn font-mono-tabular min-h-[44px] rounded-lg px-2.5 py-1.5 text-[11px] font-medium"
                              >
                                Update Simulator to $
                                {simulatorTargetBudget.toLocaleString("en-US")}
                                /wk
                              </button>
                            );
                          })()
                        : null}
                    </>
                  )}
                </div>
              ) : null}

              <div>
                <label
                  htmlFor="sizing-dry-powder"
                  className="font-mono-tabular block text-[11px] font-medium"
                  style={{ color: "var(--text-muted)" }}
                >
                  Optional Dry-Powder Cash Reserve (USD)
                </label>
                <input
                  id="sizing-dry-powder"
                  data-testid="sizing-dry-powder-input"
                  type="number"
                  min={0}
                  max={10000000}
                  step={100}
                  placeholder="Unconstrained (blank)"
                  value={dryPowderDraft}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setDryPowderDraft(raw);
                    updateSizing((prev) => ({
                      ...prev,
                      dryPowderUsd: parseNullableNonNegativeInput(
                        raw,
                        10_000_000,
                      ),
                    }));
                  }}
                  onBlur={() => {
                    setDryPowderDraft(
                      sizing.dryPowderUsd === null
                        ? ""
                        : String(sizing.dryPowderUsd),
                    );
                  }}
                  className="font-mono-tabular mt-1 w-full rounded-lg border px-2.5 py-1.5 text-sm"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="sizing-target-pct"
                    className="font-mono-tabular block text-[11px] font-medium"
                    style={{ color: "var(--text-muted)" }}
                  >
                    Target BTC Allocation (%)
                  </label>
                  <input
                    id="sizing-target-pct"
                    data-testid="sizing-target-pct-input"
                    type="number"
                    min={0}
                    max={100}
                    step={0.5}
                    placeholder="e.g. 10"
                    value={sizing.targetAllocationPct ?? ""}
                    onChange={(e) =>
                      updateSizing((prev) => ({
                        ...prev,
                        targetAllocationPct: parseNullablePctInput(
                          e.target.value,
                        ),
                      }))
                    }
                    className="font-mono-tabular mt-1 w-full rounded-lg border px-2.5 py-1.5 text-sm"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  />
                </div>
                <div>
                  <label
                    htmlFor="sizing-current-pct"
                    className="font-mono-tabular block text-[11px] font-medium"
                    style={{ color: "var(--text-muted)" }}
                  >
                    Current BTC Allocation (%)
                  </label>
                  <input
                    id="sizing-current-pct"
                    data-testid="sizing-current-pct-input"
                    type="number"
                    min={0}
                    max={100}
                    step={0.5}
                    placeholder="Optional"
                    value={sizing.currentAllocationPct ?? ""}
                    onChange={(e) =>
                      updateSizing((prev) => ({
                        ...prev,
                        currentAllocationPct: parseNullablePctInput(
                          e.target.value,
                        ),
                      }))
                    }
                    className="font-mono-tabular mt-1 w-full rounded-lg border px-2.5 py-1.5 text-sm"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  />
                </div>
              </div>
            </div>

            {/* Live Zone Mapping Readout */}
            <div className="btc-inset flex min-w-0 flex-col justify-between gap-3 rounded-xl p-4 lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p
                    className="font-mono-tabular text-[10px] font-semibold uppercase tracking-wider"
                    style={{ color: "var(--text-muted)" }}
                  >
                    Current Live Zone Mapping
                  </p>
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <span
                      className="inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold"
                      style={{
                        backgroundColor: toneSoftVar,
                        borderColor: toneVar,
                        color: toneVar,
                      }}
                    >
                      {preview.zoneLabel} ({roundTo(effectiveScore, 1)}/100)
                    </span>
                    <span
                      className="font-mono-tabular text-xs font-bold"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {preview.multiplier.toFixed(1)}× Multiplier
                    </span>
                  </div>
                </div>

                <div className="text-right">
                  <div
                    className="font-mono-tabular text-[10px] uppercase"
                    style={{ color: "var(--text-muted)" }}
                  >
                    Suggested / {periodNoun}
                  </div>
                  <div
                    className="font-mono-tabular text-xl font-bold"
                    style={{ color: toneVar }}
                    data-testid="sizing-suggested-usd"
                  >
                    {formatWholeOrUsd(preview.effectiveDeploymentUsd)}
                  </div>
                  <div
                    className="font-mono-tabular text-[11px]"
                    style={{ color: "var(--text-dim)" }}
                  >
                    ≈ {preview.estimatedBtcPerPeriod.toFixed(6)} BTC @{" "}
                    {formatUsd(live.spot.priceUsd)}
                  </div>
                </div>
              </div>

              <div
                className="font-mono-tabular rounded-lg border p-2.5 text-xs"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-secondary)",
                }}
              >
                {preview.dryPowderDeltaUsd < 0 ? (
                  <span>
                    {preview.effectiveDeploymentUsd <
                    preview.targetDeploymentUsd ? (
                      <>
                        Capped by your{" "}
                        <strong>{formatWholeOrUsd(sizing.dryPowderUsd)}</strong>{" "}
                        dry-powder reserve — draws{" "}
                        <strong>
                          {formatWholeOrUsd(Math.abs(preview.dryPowderDeltaUsd))}
                        </strong>{" "}
                        above your {formatWholeOrUsd(preview.baselineBudgetUsd)}/
                        {periodNoun} base budget (full{" "}
                        {preview.multiplier.toFixed(1)}× target:{" "}
                        {formatWholeOrUsd(preview.targetDeploymentUsd)}).
                      </>
                    ) : (
                      <>
                        Draws{" "}
                        <strong>
                          {formatWholeOrUsd(Math.abs(preview.dryPowderDeltaUsd))}
                        </strong>{" "}
                        from your {formatWholeOrUsd(sizing.dryPowderUsd)} dry-powder
                        reserve above your{" "}
                        {formatWholeOrUsd(preview.baselineBudgetUsd)}/{periodNoun} base
                        budget (target {formatWholeOrUsd(preview.targetDeploymentUsd)}
                        ).
                      </>
                    )}
                  </span>
                ) : preview.dryPowderDeltaUsd > 0 ? (
                  <span>
                    Parks{" "}
                    <strong>{formatWholeOrUsd(preview.dryPowderDeltaUsd)}</strong>/
                    {periodNoun} into dry powder while deploying{" "}
                    {formatWholeOrUsd(preview.effectiveDeploymentUsd)}.
                  </span>
                ) : preview.multiplier > 1 && sizing.dryPowderUsd === null ? (
                  <span>
                    No dry-powder cap entered — showing unconstrained{" "}
                    {preview.multiplier.toFixed(1)}× target (
                    {formatWholeOrUsd(preview.targetDeploymentUsd)}, or{" "}
                    {formatWholeOrUsd(
                      preview.targetDeploymentUsd - preview.baselineBudgetUsd,
                    )}{" "}
                    above your {formatWholeOrUsd(preview.baselineBudgetUsd)}/
                    {periodNoun} base budget).
                  </span>
                ) : preview.multiplier > 1 && sizing.dryPowderUsd === 0 ? (
                  <span>
                    Capped by your <strong>{formatUsd(0)}</strong> dry-powder
                    reserve — deploying your{" "}
                    {formatWholeOrUsd(preview.baselineBudgetUsd)}/{periodNoun} base
                    budget (full {preview.multiplier.toFixed(1)}× target:{" "}
                    {formatWholeOrUsd(preview.targetDeploymentUsd)}).
                  </span>
                ) : (
                  <span>
                    Target deployment is {preview.multiplier.toFixed(1)}× your{" "}
                    {formatWholeOrUsd(preview.baselineBudgetUsd)}/{periodNoun} base
                    budget ({formatWholeOrUsd(preview.targetDeploymentUsd)}).
                  </span>
                )}
                <div
                  className="mt-1.5 border-t pt-1.5"
                  style={{ borderColor: "var(--border-subtle)" }}
                >
                  {preview.allocationGuidance}
                </div>
              </div>

              {/* Full 5-Zone Quintile Schedule Preview */}
              <div
                className="grid grid-cols-2 gap-1.5 sm:grid-cols-5"
                data-testid="sizing-zone-strip"
              >
                {COMPOSITE_ZONES.map((z) => {
                  const mult = DYNAMIC_DCA_MULTIPLIERS[z.id];
                  const isCurrent = z.id === activeZone.id;
                  const zColor = getZoneColorVar(z.tone);
                  return (
                    <div
                      key={z.id}
                      data-testid={`sizing-zone-tile-${z.id}`}
                      className="font-mono-tabular flex flex-col justify-center rounded-lg border px-1.5 py-2 text-center text-[10px] last:col-span-2 sm:last:col-span-1"
                      style={{
                        backgroundColor: isCurrent
                          ? getZoneSoftVar(z.tone)
                          : "var(--bg-surface)",
                        borderColor: isCurrent
                          ? zColor
                          : "var(--border-subtle)",
                      }}
                    >
                      <div
                        className="font-semibold leading-tight"
                        style={{
                          color: isCurrent ? zColor : "var(--text-muted)",
                        }}
                        data-testid={`sizing-zone-label-${z.id}`}
                        title={z.label}
                      >
                        {z.label}
                      </div>
                      <div
                        className="mt-0.5 font-bold"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {mult.toFixed(1)}×
                      </div>
                      <div
                        style={{ color: "var(--text-dim)" }}
                        data-testid={`sizing-zone-amount-${z.id}`}
                      >
                        {zoneStripAmounts[z.id]}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
