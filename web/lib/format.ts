import { roundTo } from "../../shared/math.ts";
import type { CompositeZoneSpec, ISODate, ISOTimestamp } from "../../shared/types.ts";

const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export function formatUsd(
  value: number | null | undefined,
  options: { compact?: boolean; decimals?: number } = {},
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";

  if (options.compact) {
    if (abs === 0) {
      return "$0";
    }
    const formatMillions = (val: number): string => {
      const m = val / 1_000_000;
      return `${sign}$${roundTo(m, 2) >= 10 ? roundTo(m, 1).toFixed(1) : m.toFixed(2)}M`;
    };
    if (abs >= 1_000_000) {
      return formatMillions(abs);
    }
    if (abs >= 1_000) {
      const k = abs / 1_000;
      const decimals = options.decimals ?? (k >= 100 ? 1 : k >= 10 ? 1 : 2);
      const roundedK = roundTo(k, decimals);
      if (roundedK >= 1_000) {
        return formatMillions(abs);
      }
      if (options.decimals === undefined && k < 10 && roundedK >= 10) {
        return `${sign}$${roundTo(k, 1).toFixed(1)}k`;
      }
      return `${sign}$${roundedK.toFixed(decimals)}k`;
    }
    if (abs >= 1) {
      const rounded = Math.round(abs);
      if (rounded >= 1_000) {
        return `${sign}$1.00k`;
      }
      return `${sign}$${rounded.toLocaleString("en-US")}`;
    }
    if (abs >= 0.01) {
      return `${sign}$${abs.toFixed(2)}`;
    }
    const roundedSmallCompact = roundTo(abs, 3);
    return `${roundedSmallCompact > 0 ? sign : ""}$${roundedSmallCompact.toFixed(3)}`;
  }

  if (options.decimals !== undefined) {
    const rounded = roundTo(value, options.decimals);
    const normalized = Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
    const normSign = normalized < 0 ? "-" : "";
    return `${normSign}$${Math.abs(normalized).toLocaleString("en-US", {
      minimumFractionDigits: options.decimals,
      maximumFractionDigits: options.decimals,
    })}`;
  }

  if (abs === 0) {
    return "$0";
  }
  if (abs >= 100) {
    return `${sign}$${Math.round(abs).toLocaleString("en-US")}`;
  }
  if (abs >= 1) {
    return `${sign}$${abs.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }
  if (abs >= 0.01) {
    return `${sign}$${abs.toFixed(2)}`;
  }
  const roundedSmall = roundTo(abs, 4);
  return `${roundedSmall > 0 ? sign : ""}$${roundedSmall.toFixed(4)}`;
}

export function formatSignedPct(
  value: number | null | undefined,
  decimals = 1,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  const rounded = roundTo(value, decimals);
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  const prefix = normalized > 0 ? "+" : "";
  return `${prefix}${normalized.toFixed(decimals)}%`;
}

export function formatRatio(
  value: number | null | undefined,
  decimals = 2,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  return `${value.toFixed(decimals)}x`;
}

export function formatZScore(
  value: number | null | undefined,
  decimals = 2,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  const normalized = Object.is(roundTo(value, decimals), -0)
    ? 0
    : roundTo(value, decimals);
  const prefix = normalized > 0 ? "+" : "";
  return `${prefix}${normalized.toFixed(decimals)}σ`;
}

export function formatBlockHeight(
  height: number | null | undefined,
  compact = false,
): string {
  if (height === null || height === undefined || !Number.isFinite(height)) {
    return "—";
  }
  const rounded = Math.round(height);
  if (compact) {
    if (rounded >= 1_000_000) {
      return `${(rounded / 1_000_000).toFixed(2)}M`;
    }
    if (rounded >= 1_000) {
      return `${Math.round(rounded / 1_000)}k`;
    }
  }
  return rounded.toLocaleString("en-US");
}

export function formatMonthYear(isoDate: ISODate): string {
  const parts = isoDate.split("-");
  if (parts.length < 2) return isoDate;
  const year = parts[0];
  const monthIdx = Number(parts[1]) - 1;
  const monthName = MONTH_NAMES[monthIdx];
  if (!monthName) return isoDate;
  return `${monthName} ${year}`;
}

export function formatShortDate(isoDate: ISODate): string {
  const parts = isoDate.split("-");
  if (parts.length < 3) return isoDate;
  const year = parts[0];
  const monthIdx = Number(parts[1]) - 1;
  const day = Number(parts[2]);
  const monthName = MONTH_NAMES[monthIdx];
  if (!monthName || !Number.isFinite(day)) return isoDate;
  return `${monthName} ${day}, ${year}`;
}

export function formatUtcTime(isoTimestamp: ISOTimestamp): string {
  const ms = Date.parse(isoTimestamp);
  if (!Number.isFinite(ms)) return "—";
  const d = new Date(ms);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm} UTC`;
}

export function formatRelativeAge(
  isoTimestamp: ISOTimestamp,
  nowMs = Date.now(),
): string {
  const ms = Date.parse(isoTimestamp);
  if (!Number.isFinite(ms)) return "unknown";
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 48) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays}d ago`;
}

export const STALE_THRESHOLD_MINUTES = 30;

export function isFeedStale(
  isoTimestamp: ISOTimestamp | null | undefined,
  nowMs = Date.now(),
  thresholdMinutes = STALE_THRESHOLD_MINUTES,
): boolean {
  if (!isoTimestamp) return true;
  const ms = Date.parse(isoTimestamp);
  if (!Number.isFinite(ms)) return true;
  return nowMs - ms > thresholdMinutes * 60_000;
}

export function formatMonthsPostPeak(daysSinceAth: number): string {
  if (!Number.isFinite(daysSinceAth) || daysSinceAth <= 0) {
    return "At ATH";
  }
  const months = roundTo(daysSinceAth / 30.4375, 1);
  return `${months.toFixed(1)} mo post-peak`;
}

export function getZoneColorVar(tone: CompositeZoneSpec["tone"]): string {
  return `var(--tone-${tone})`;
}

export function getZoneSoftVar(tone: CompositeZoneSpec["tone"]): string {
  return `var(--tone-${tone}-soft)`;
}
