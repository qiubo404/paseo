import type { TFunction } from "i18next";
import { i18n } from "@/i18n/i18next";
import { formatTimeOfDay, localCalendarDaysBetween } from "@/utils/time";
import type { UsageDisplayAs } from "./preferences";
import type { UsageBalanceUnit, UsageReportEntry } from "./types";
import { usageCopy } from "./copy";

const providerUsageLabels = {
  session: { label: "Session", key: "providerUsage.labels.session" },
  weekly: { label: "Weekly", key: "providerUsage.labels.weekly" },
  monthly: { label: "Monthly", key: "providerUsage.labels.monthly" },
  code_review: { label: "Code review", key: "providerUsage.labels.codeReview" },
  credits: { label: "Credits", key: "providerUsage.labels.credits" },
  monthly_credits: { label: "Monthly credits", key: "providerUsage.labels.monthlyCredits" },
} as const;

/** The source, with the account when the report names one: "Claude (work)". */
export function formatUsageAccountName(entry: UsageReportEntry): string {
  return entry.account.label ? `${entry.sourceLabel} (${entry.account.label})` : entry.sourceLabel;
}

export function formatProviderUsageLabel(id: string, label: string, t: TFunction = i18n.t): string {
  const reviewPrefix = "Code review · ";
  if (id.startsWith("code_review:") && label.startsWith(reviewPrefix)) {
    const periodId = id.slice("code_review:".length);
    const periodLabel = label.slice(reviewPrefix.length);
    return `${t(providerUsageLabels.code_review.key)} · ${formatProviderUsageLabel(periodId, periodLabel, t)}`;
  }
  const standard =
    providerUsageLabels[id as keyof typeof providerUsageLabels] ??
    (id === "five_hour" ? providerUsageLabels.session : undefined);
  return standard?.label === label ? t(standard.key) : label;
}

export function clampPct(value: number): number {
  return Math.max(0, Math.min(100, value));
}

export function formatPct(value: number, locale?: string): string {
  const resolvedLocale = locale ?? i18n.resolvedLanguage;
  return new Intl.NumberFormat(resolvedLocale, {
    style: "percent",
    maximumFractionDigits: 0,
  }).format(clampPct(value) / 100);
}

/** A localized percentage that says whether it is used or remaining. */
export function formatDisplayPct(
  value: number,
  displayAs: UsageDisplayAs,
  locale?: string,
  t: TFunction = i18n.t,
): string {
  const percentage = formatPct(value, locale);
  return displayAs === "used"
    ? t("providerUsage.values.used", { percentage })
    : t("providerUsage.values.remaining", { amount: percentage });
}

/** Shared reset countdown; a passed timestamp cannot tell us when the next cycle starts. */
export function formatResetCountdown(
  iso: string | null | undefined,
  now: number = Date.now(),
): string | null {
  if (!iso) return null;
  const remainingMs = Date.parse(iso) - now;
  if (!Number.isFinite(remainingMs)) return null;
  if (remainingMs <= 0) return usageCopy.pendingReset;
  const minutes = Math.floor(remainingMs / 60_000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) return `${days}d ${hours % 24}h ${minutes % 60}m`;
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  return minutes > 0 ? `${minutes}m` : "<1m";
}

type DurationUnit = "minutes" | "hours" | "days";
interface DurationPart {
  unit: DurationUnit;
  count: number;
}
const MINUTE_MS = 60_000;

function formatCount(value: number): string {
  return new Intl.NumberFormat(i18n.resolvedLanguage).format(value);
}

function formatDurationPart(part: DurationPart, t: TFunction): string {
  return t(`providerUsage.duration.${part.unit}`, {
    count: part.count,
    value: formatCount(part.count),
  });
}

export function formatResetLabel(
  iso: string | null | undefined,
  retained = false,
  now = Date.now(),
  t: TFunction = i18n.t,
): string | null {
  if (!iso) return null;
  const remainingMs = Date.parse(iso) - now;
  if (!Number.isFinite(remainingMs)) return null;
  if (remainingMs <= 0)
    return retained
      ? t("providerUsage.timing.resetTimePassed")
      : t("providerUsage.timing.resettingNow");
  return t("providerUsage.timing.resetsIn", { duration: formatRemainingDuration(remainingMs, t) });
}

function formatRemainingDuration(remainingMs: number, t: TFunction): string {
  const minutes = Math.floor(remainingMs / MINUTE_MS);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const dayLabel = formatDurationPart({ unit: "days", count: days }, t);
  const hourLabel = formatDurationPart({ unit: "hours", count: hours % 24 }, t);
  const minuteLabel = formatDurationPart({ unit: "minutes", count: minutes % 60 }, t);
  const separator = /^(zh|ja|ko)(-|$)/.test(i18n.resolvedLanguage ?? "") ? "" : " ";
  let duration: string;
  if (days > 0) duration = [dayLabel, hourLabel].join(separator);
  else if (hours > 0) duration = [hourLabel, minuteLabel].join(separator);
  else
    duration =
      minutes > 0 ? minuteLabel : `<${formatDurationPart({ unit: "minutes", count: 1 }, t)}`;
  return duration;
}

/** How long until a failed report is retried; nothing once that time has come. */
export function formatRetryLabel(iso: string, now: number, t: TFunction = i18n.t): string | null {
  const remainingMs = Date.parse(iso) - now;
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return null;
  return t("providerUsage.timing.retryingIn", {
    duration: formatRemainingDuration(remainingMs, t),
  });
}

/** Muted inline notice shown after an explicit Refresh hits a transient deferred cooldown. */
export function formatDeferredRetryLabel(
  iso: string,
  now: number,
  t: TFunction = i18n.t,
): string | null {
  const remainingMs = Date.parse(iso) - now;
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return null;
  return t("providerUsage.timing.deferredRetry", {
    duration: formatRemainingDuration(remainingMs, t),
  });
}

/**
 * A clock time today, a weekday for the next six calendar days, and a weekday plus date after that.
 * Names follow the app language. The clock uses the device's 12/24h preference.
 * Nothing for a time that has passed, where the countdown already says so.
 */
export function formatResetTime(
  iso: string | null | undefined,
  now = Date.now(),
  t: TFunction = i18n.t,
): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  const diffMs = at.getTime() - now;
  if (!Number.isFinite(diffMs) || diffMs <= 0) return null;
  const time = formatTimeOfDay(at);
  const locale = i18n.resolvedLanguage;
  const dayDiff = localCalendarDaysBetween(new Date(now), at);
  if (dayDiff === 0) return time;
  if (dayDiff <= 6) {
    const weekday = at.toLocaleDateString(locale, { weekday: "short" });
    return t("providerUsage.timing.resetsAtWeekday", { weekday, time });
  }
  const date = at.toLocaleDateString(locale, { weekday: "short", month: "short", day: "numeric" });
  return t("providerUsage.timing.resetsAtDate", { date, time });
}

export function formatRunsOutLabel(
  iso: string | null | undefined,
  now = Date.now(),
  t: TFunction = i18n.t,
): string | null {
  const time = formatResetTime(iso, now, t);
  return time ? t("providerUsage.timing.runsOutAt", { time }) : null;
}

export function formatAgo(
  iso: string | null | undefined,
  now = Date.now(),
  t: TFunction = i18n.t,
): string | null {
  if (!iso) return null;
  const diffMs = now - new Date(iso).getTime();
  if (!Number.isFinite(diffMs)) return null;
  if (diffMs < 60_000) return t("providerUsage.timing.justNow");
  const diffMinutes = Math.floor(diffMs / 60_000);
  const diffHours = Math.floor(diffMinutes / 60);
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays > 0) {
    return t("providerUsage.timing.daysAgo", {
      count: diffDays,
      value: formatCount(diffDays),
    });
  }
  if (diffHours > 0) {
    return t("providerUsage.timing.hoursAgo", {
      count: diffHours,
      value: formatCount(diffHours),
    });
  }
  return t("providerUsage.timing.minutesAgo", {
    count: diffMinutes,
    value: formatCount(diffMinutes),
  });
}

/** A balance amount as the app's language writes it: "$1,234.50", "12,345". */
export function formatAmount(
  value: number,
  unit: UsageBalanceUnit,
  locale: string | undefined = i18n.resolvedLanguage,
): string {
  switch (unit) {
    case "usd":
      return new Intl.NumberFormat(locale, {
        style: "currency",
        currency: "USD",
        // A spend under a dollar keeps the cents rounding would erase: "$0.0123".
        maximumFractionDigits: value !== 0 && Math.abs(value) < 1 ? 4 : 2,
      }).format(value);
    case "tokens":
      return new Intl.NumberFormat(locale, {
        notation: "compact",
        maximumFractionDigits: 1,
      }).format(value);
    default:
      return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value);
  }
}

/**
 * A balance amount in a few characters, for the sidebar: "$14", "$12.50", "$1.2K", "420", "12K".
 * Thousands are abbreviated, and whole dollars drop their cents.
 */
export function formatShortAmount(
  value: number,
  unit: UsageBalanceUnit,
  locale: string | undefined = i18n.resolvedLanguage,
): string {
  const currency: Intl.NumberFormatOptions =
    unit === "usd" ? { style: "currency", currency: "USD" } : {};
  if (unit === "tokens" || Math.abs(value) >= 1000) {
    return new Intl.NumberFormat(locale, {
      ...currency,
      notation: "compact",
      maximumFractionDigits: 1,
    }).format(value);
  }
  const fractionDigits = Number.isInteger(value) ? 0 : 2;
  return new Intl.NumberFormat(locale, {
    ...currency,
    minimumFractionDigits: unit === "usd" ? fractionDigits : 0,
    maximumFractionDigits: fractionDigits,
  }).format(value);
}
