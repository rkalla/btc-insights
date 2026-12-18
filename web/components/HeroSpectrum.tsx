import {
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
  formatBlockHeight,
  formatMonthYear,
  formatMonthsPostPeak,
  formatSignedPct,
  formatUsd,
  getZoneColorVar,
  getZoneSoftVar,
} from "../lib/format.ts";

export interface HeroSpectrumProps {
  live: LiveDocument;
}

export function formatConsensusHeadline(
  consensus: LiveDocument["composite"]["consensus"],
): string {
  const { valueCount, neutralCount, overheatedCount, totalSignals } = consensus;
  if (totalSignals <= 0) return "No Active Signals";
  if (valueCount >= overheatedCount && valueCount >= neutralCount && valueCount > 0) {
    return `${valueCount} of ${totalSignals} Core Signals in Value Zone`;
  }
  if (overheatedCount >= valueCount && overheatedCount >= neutralCount && overheatedCount > 0) {
    return `${overheatedCount} of ${totalSignals} Core Signals Overheated`;
  }
  return `${neutralCount} of ${totalSignals} Core Signals Neutral`;
}

function GaugeArc({
  score,
  activeZoneId,
  toneVar,
}: {
  score: number;
  activeZoneId: CompositeZoneId;
  toneVar: string;
}) {
  const clamped = clamp(score, 0, 100);
  const cx = 110;
  const cy = 104;
  const r = 82;

  const pointAt = (pct: number) => {
    const angleRad = Math.PI * (1 - pct / 100);
    return {
      x: cx + r * Math.cos(angleRad),
      y: cy - r * Math.sin(angleRad),
    };
  };

  const arcSegment = (startPct: number, endPct: number) => {
    const p1 = pointAt(startPct);
    const p2 = pointAt(endPct);
    return `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} A ${r} ${r} 0 0 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
  };

  const marker = pointAt(clamped);

  return (
    <div className="relative flex flex-col items-center">
      <svg
        viewBox="0 0 220 122"
        className="h-24 w-44 sm:h-28 sm:w-48 lg:h-24 lg:w-44"
        role="img"
        aria-label={`Composite signal score ${roundTo(clamped, 1)} out of 100`}
      >
        {/* Subtle track background */}
        <path
          d={arcSegment(0, 100)}
          fill="none"
          stroke="var(--border-subtle)"
          strokeWidth="12"
          strokeLinecap="round"
        />
        {/* 5 colored quintile zone arcs */}
        {COMPOSITE_ZONES.map((zone) => {
          const isActive = zone.id === activeZoneId;
          return (
            <path
              key={zone.id}
              d={arcSegment(zone.minScore + 0.6, zone.maxScore - 0.6)}
              fill="none"
              stroke={getZoneColorVar(zone.tone)}
              strokeWidth={isActive ? 12 : 8}
              strokeOpacity={isActive ? 1 : 0.35}
              strokeLinecap="butt"
            />
          );
        })}

        {/* Active score marker */}
        <circle
          cx={marker.x}
          cy={marker.y}
          r="7"
          fill={toneVar}
          stroke="var(--bg-surface)"
          strokeWidth="3"
        />

        {/* Score readout */}
        <text
          x={cx}
          y={cy - 16}
          textAnchor="middle"
          fill="var(--text-primary)"
          className="font-mono-tabular"
          fontSize="34"
          fontWeight="700"
        >
          {Math.round(clamped)}
        </text>
        <text
          x={cx}
          y={cy + 3}
          textAnchor="middle"
          fill="var(--text-muted)"
          className="font-mono-tabular"
          fontSize="11"
          letterSpacing="0.06em"
        >
          COMPOSITE / 100
        </text>
      </svg>
    </div>
  );
}

export function HeroSpectrum({ live }: HeroSpectrumProps) {
  const score = roundTo(clamp(live.composite.score, 0, 100), 1);
  const activeZone =
    getCompositeZoneById(live.composite.zoneId) ?? getCompositeZone(score);
  const toneVar = getZoneColorVar(activeZone.tone);
  const toneSoftVar = getZoneSoftVar(activeZone.tone);

  const change24h = live.spot.change24hPct;
  const changePositive = change24h !== null && change24h >= 0;

  const athMonthYear = formatMonthYear(live.cyclePhase.cycleAthDate);
  const athCompact = formatUsd(live.cyclePhase.cycleAthPrice, { compact: true });
  const monthsPostPeak = formatMonthsPostPeak(live.cyclePhase.daysSinceAth);
  const consensusHeadline = formatConsensusHeadline(live.composite.consensus);
  const regimeBreak = live.composite.regimeBreak;

  return (
    <section
      aria-label="Immediate Guidance Hero"
      className="btc-card rounded-2xl p-3.5 sm:p-4"
      data-testid="hero-spectrum"
    >
      <h1
        className="mb-2 text-base font-bold tracking-tight sm:text-lg"
        style={{ color: "var(--text-primary)" }}
      >
        Bitcoin Market Intelligence &amp; Composite Signal
      </h1>

      {/* Regime-Break / Structural Floor Breach Caution Banner */}
      {regimeBreak?.active ? (
        <div
          role="alert"
          data-testid="regime-break-banner"
          className="mb-2.5 rounded-xl border px-3 py-2"
          style={{
            backgroundColor: "var(--tone-amber-soft)",
            borderColor: "var(--tone-amber)",
            borderLeftWidth: "4px",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span
              className="font-mono-tabular text-xs font-bold uppercase tracking-wider"
              style={{ color: "var(--tone-amber)" }}
            >
              Regime-Break Caution · Structural Floor Breach (&gt;20% Below Floor)
            </span>
            <div className="flex flex-wrap gap-1.5">
              {regimeBreak.triggers.map((t) => (
                <span
                  key={t.benchmark}
                  className="font-mono-tabular rounded px-2 py-0.5 text-[11px] font-semibold"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    color: "var(--tone-rose)",
                  }}
                >
                  {t.label}: {t.gapPct.toFixed(1)}%
                </span>
              ))}
            </div>
          </div>
          <p
            className="mt-1 text-xs leading-snug"
            style={{ color: "var(--text-primary)" }}
          >
            {regimeBreak.caveat}
          </p>
        </div>
      ) : null}
      {/* Top Row: Gauge + Action Postures */}
      <div className="grid gap-3 lg:grid-cols-12 lg:items-center">
        {/* Composite Gauge & Active Zone */}
        <div className="btc-inset flex flex-col items-center justify-center rounded-xl border p-2.5 sm:p-3 lg:col-span-4">
          <GaugeArc
            score={score}
            activeZoneId={activeZone.id}
            toneVar={toneVar}
          />
          <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
            <span
              className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold tracking-tight"
              style={{
                backgroundColor: toneSoftVar,
                borderColor: toneVar,
                color: toneVar,
              }}
              data-testid="active-zone-badge"
            >
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: toneVar }}
                aria-hidden="true"
              />
              {live.composite.zoneLabel}
            </span>
            <span
              className="font-mono-tabular text-xs"
              style={{ color: "var(--text-muted)" }}
            >
              {roundTo(score, 1).toFixed(1)} / 100
            </span>
          </div>
        </div>

        {/* Two Separate Action Lines */}
        <div className="grid gap-2 lg:col-span-8">
          <div
            className="rounded-xl border p-2.5 sm:px-3.5 sm:py-2.5"
            style={{
              backgroundColor: "var(--bg-inset)",
              borderColor: "var(--border-subtle)",
              borderLeftWidth: "3px",
              borderLeftColor: toneVar,
            }}
            data-testid="new-cash-posture"
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className="font-mono-tabular text-[11px] font-semibold uppercase tracking-wider"
                style={{ color: toneVar }}
              >
                New Cash Posture
              </span>
              <span
                className="font-mono-tabular text-[11px]"
                style={{ color: "var(--text-dim)" }}
              >
                Fresh Capital &amp; DCA
              </span>
            </div>
            <p
              className="mt-0.5 text-sm font-semibold tracking-tight sm:text-base"
              style={{ color: "var(--text-primary)" }}
            >
              {live.composite.newCashPosture}
            </p>
          </div>

          <div
            className="rounded-xl border p-2.5 sm:px-3.5 sm:py-2.5"
            style={{
              backgroundColor: "var(--bg-inset)",
              borderColor: "var(--border-subtle)",
              borderLeftWidth: "3px",
              borderLeftColor: "var(--border-strong)",
            }}
            data-testid="held-coins-posture"
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className="font-mono-tabular text-[11px] font-semibold uppercase tracking-wider"
                style={{ color: "var(--text-secondary)" }}
              >
                Held Coins Posture
              </span>
              <span
                className="font-mono-tabular text-[11px]"
                style={{ color: "var(--text-dim)" }}
              >
                Existing Allocation
              </span>
            </div>
            <p
              className="mt-0.5 text-sm font-semibold tracking-tight sm:text-base"
              style={{ color: "var(--text-primary)" }}
            >
              {live.composite.heldCoinsPosture}
            </p>
          </div>
        </div>
      </div>

      {/* 5-Quintile Composite Spectrum Bar */}
      <div className="mt-3 lg:mt-2.5" data-testid="five-zone-spectrum">
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <span
            className="font-mono-tabular uppercase tracking-wider"
            style={{ color: "var(--text-muted)" }}
          >
            5-Quintile Composite Spectrum
          </span>
          <span
            className="font-mono-tabular"
            style={{ color: "var(--text-dim)" }}
          >
            0 Deep Value → 100 Overheated
          </span>
        </div>

        <div className="relative pt-1.5">
          {/* Precision marker needle scoped strictly to the h-8 bar */}
          <div
            className="pointer-events-none absolute top-1.5 bottom-0 z-10 flex -translate-x-1/2 flex-col items-center"
            style={{
              left: `clamp(2px, ${score}%, calc(100% - 2px))`,
            }}
            aria-hidden="true"
          >
            <span
              className="-mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full border-2"
              style={{
                backgroundColor: toneVar,
                borderColor: "var(--bg-surface)",
              }}
            />
            <span
              className="w-0.5 flex-1"
              style={{ backgroundColor: "var(--text-primary)" }}
            />
          </div>

          <div
            className="flex h-8 w-full overflow-hidden rounded-lg border lg:h-7"
            style={{ borderColor: "var(--border-subtle)" }}
            role="list"
            aria-label="Composite score zones"
          >
            {COMPOSITE_ZONES.map((zone) => {
              const widthPct = zone.maxScore - zone.minScore;
              const isActive = zone.id === activeZone.id;
              const zColor = getZoneColorVar(zone.tone);
              const zSoft = getZoneSoftVar(zone.tone);
              return (
                <div
                  key={zone.id}
                  role="listitem"
                  data-zone={zone.id}
                  data-active={isActive ? "true" : "false"}
                  title={`${zone.label} (${zone.minScore}–${zone.maxScore})`}
                  className="relative flex items-center justify-center border-r px-1 text-center transition-opacity last:border-r-0"
                  style={{
                    width: `${widthPct}%`,
                    backgroundColor: isActive ? zColor : zSoft,
                    borderColor: "var(--bg-surface)",
                  }}
                >
                  <span
                    className="font-mono-tabular hidden whitespace-nowrap text-[10px] font-semibold lg:inline xl:text-[11px]"
                    style={{
                      color: isActive ? "var(--bg-canvas)" : zColor,
                    }}
                  >
                    {zone.label.split(" / ")[0]}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Numeric boundary scale positioned at exact score percentages */}
        <div
          className="font-mono-tabular relative mt-1 h-4 text-[10px] sm:text-[11px]"
          style={{ color: "var(--text-dim)" }}
        >
          <span className="absolute left-0">0</span>
          <span className="absolute left-[20%] -translate-x-1/2">20</span>
          <span className="absolute left-[40%] -translate-x-1/2">40</span>
          <span className="absolute left-[60%] -translate-x-1/2">60</span>
          <span className="absolute left-[80%] -translate-x-1/2">80</span>
          <span className="absolute right-0">100</span>
        </div>

        {/* Compact < lg zone legend */}
        <div
          className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 lg:hidden"
          data-testid="spectrum-mobile-legend"
        >
          {COMPOSITE_ZONES.map((zone) => {
            const isActive = zone.id === activeZone.id;
            const zColor = getZoneColorVar(zone.tone);
            const zSoft = getZoneSoftVar(zone.tone);
            return (
              <span
                key={zone.id}
                className="font-mono-tabular inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px]"
                style={{
                  backgroundColor: isActive ? zSoft : "transparent",
                  borderColor: isActive ? zColor : "var(--border-subtle)",
                  color: isActive ? zColor : "var(--text-muted)",
                  fontWeight: isActive ? 600 : 400,
                }}
              >
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: zColor }}
                  aria-hidden="true"
                />
                <span>
                  {zone.minScore}–{zone.maxScore} {zone.label.split(" / ")[0]}
                </span>
              </span>
            );
          })}
        </div>
      </div>

      {/* Live Telemetry Strip */}
      <div
        className="mt-3 grid gap-2.5 border-t pt-3 sm:grid-cols-2 lg:mt-2.5 lg:pt-2.5 xl:grid-cols-4"
        style={{ borderColor: "var(--border-subtle)" }}
        data-testid="live-telemetry-strip"
      >
        {/* 1. BTC Spot + 24h Delta */}
        <div className="btc-inset rounded-xl p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span
              className="font-mono-tabular text-[11px] uppercase tracking-wider"
              style={{ color: "var(--text-muted)" }}
            >
              BTC Spot
            </span>
            <span
              className="font-mono-tabular text-[11px] uppercase"
              style={{ color: "var(--text-dim)" }}
            >
              {live.spot.source}
            </span>
          </div>
          <div className="mt-1 flex items-baseline gap-2.5">
            <span
              className="font-mono-tabular text-xl font-bold tracking-tight"
              style={{ color: "var(--text-primary)" }}
              data-testid="telemetry-spot-price"
            >
              {formatUsd(live.spot.priceUsd)}
            </span>
            <span
              className="font-mono-tabular rounded px-1.5 py-0.5 text-xs font-semibold"
              style={{
                backgroundColor:
                  change24h === null
                    ? "var(--bg-hover)"
                    : changePositive
                      ? "var(--tone-emerald-soft)"
                      : "var(--tone-rose-soft)",
                color:
                  change24h === null
                    ? "var(--text-muted)"
                    : changePositive
                      ? "var(--tone-emerald)"
                      : "var(--tone-rose)",
              }}
              data-testid="telemetry-24h-delta"
            >
              {change24h !== null ? `${formatSignedPct(change24h, 2)} 24h` : "24h —"}
            </span>
          </div>
          <p
            className="font-mono-tabular mt-1 text-[11px]"
            style={{ color: "var(--text-dim)" }}
          >
            Block #{formatBlockHeight(live.blockHeight.height)} · Gold{" "}
            {formatUsd(live.gold.priceUsd)}/oz
          </p>
        </div>

        {/* 2. ATH Drawdown */}
        {(() => {
          const isLiveIntradayAth =
            live.cyclePhase.daysSinceAth === 0 &&
            live.spot.priceUsd >= live.cyclePhase.cycleAthPrice;
          return (
            <div
              className="btc-inset rounded-xl p-2.5"
              title={
                isLiveIntradayAth
                  ? `Live spot is setting a new cycle high (${formatUsd(live.cyclePhase.cycleAthPrice)} on ${live.cyclePhase.cycleAthDate})`
                  : `Measured from the ${formatUsd(live.cyclePhase.cycleAthPrice)} daily-close ATH on ${live.cyclePhase.cycleAthDate} (Coin Metrics UTC daily close; intraday exchange wicks may be higher)`
              }
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className="font-mono-tabular text-[11px] uppercase tracking-wider"
                  style={{ color: "var(--text-muted)" }}
                >
                  ATH Drawdown
                </span>
                <span
                  className="font-mono-tabular text-[11px]"
                  style={{ color: "var(--text-dim)" }}
                >
                  {athMonthYear} {isLiveIntradayAth ? "Live High" : "Daily Close"}
                </span>
              </div>
              <div className="mt-1 flex items-baseline gap-2">
                <span
                  className="font-mono-tabular text-xl font-bold tracking-tight"
                  style={{
                    color:
                      live.cyclePhase.drawdownFromAthPct <= -35
                        ? "var(--tone-emerald)"
                        : live.cyclePhase.drawdownFromAthPct <= -15
                          ? "var(--tone-amber)"
                          : "var(--text-primary)",
                  }}
                  data-testid="telemetry-ath-drawdown"
                >
                  {formatSignedPct(live.cyclePhase.drawdownFromAthPct, 1)}
                </span>
                <span
                  className="font-mono-tabular text-xs"
                  style={{ color: "var(--text-muted)" }}
                >
                  off {athCompact} {isLiveIntradayAth ? "live ATH" : "daily-close ATH"}
                </span>
              </div>
              <p
                className="font-mono-tabular mt-1 text-[11px]"
                style={{ color: "var(--text-dim)" }}
              >
                {athMonthYear} {athCompact}{" "}
                {isLiveIntradayAth ? "high" : "close"} ·{" "}
                {live.cyclePhase.daysSinceAth}d elapsed
              </p>
            </div>
          );
        })()}

        {/* 3. Model Consensus Pill */}
        <div className="btc-inset rounded-xl p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span
              className="font-mono-tabular text-[11px] uppercase tracking-wider"
              style={{ color: "var(--text-muted)" }}
            >
              Model Consensus
            </span>
            <span
              className="font-mono-tabular text-[11px]"
              style={{ color: "var(--text-dim)" }}
            >
              60/20/20 Multi-Factor
            </span>
          </div>
          <div className="mt-1">
            <span
              className="inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-semibold"
              style={{
                backgroundColor: toneSoftVar,
                borderColor: toneVar,
                color: toneVar,
              }}
              data-testid="telemetry-consensus-pill"
            >
              {consensusHeadline}
            </span>
          </div>
          <p
            className="font-mono-tabular mt-1 text-[11px]"
            style={{ color: "var(--text-dim)" }}
          >
            {live.composite.consensus.summary}
          </p>
        </div>

        {/* 4. Cycle Phase Badge */}
        <div className="btc-inset rounded-xl p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span
              className="font-mono-tabular text-[11px] uppercase tracking-wider"
              style={{ color: "var(--text-muted)" }}
            >
              Cycle Phase
            </span>
            <span
              className="font-mono-tabular text-[11px]"
              style={{ color: "var(--text-dim)" }}
            >
              {monthsPostPeak}
            </span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <span
              className="font-mono-tabular inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-semibold"
              style={{
                backgroundColor: "var(--bg-elevated)",
                borderColor: "var(--border-strong)",
                color: "var(--text-primary)",
              }}
              data-testid="telemetry-cycle-badge"
            >
              Cycle {live.cyclePhase.currentCycle} · Day{" "}
              {live.cyclePhase.daysSinceHalving}
            </span>
            <span
              className="font-mono-tabular text-xs"
              style={{ color: "var(--text-muted)" }}
            >
              {live.cyclePhase.daysUntilNextHalving}d to next
            </span>
          </div>
          <p
            className="font-mono-tabular mt-1 truncate text-[11px]"
            style={{ color: "var(--text-dim)" }}
            title={`Last halving ${live.cyclePhase.lastHalvingDate}; next estimated ${live.cyclePhase.nextHalvingEstimateDate}`}
          >
            Halving {formatMonthYear(live.cyclePhase.lastHalvingDate)} → ~
            {formatMonthYear(live.cyclePhase.nextHalvingEstimateDate)}
          </p>
        </div>
      </div>
    </section>
  );
}
