/**
 * Dashboard periods. A selector changes one token; every widget receives the
 * resolved range, so widgets never compute "this month" three different ways.
 */

export type PeriodToken = "today" | "this-week" | "this-month" | "custom";

export interface PeriodRange {
  /** ISO instant, inclusive. */
  start: string;
  /** ISO instant, inclusive. */
  end: string;
}

export const PERIOD_OPTIONS: ReadonlyArray<{ label: string; value: PeriodToken }> = [
  { label: "今天", value: "today" },
  { label: "本周", value: "this-week" },
  { label: "本月", value: "this-month" },
  { label: "自定义", value: "custom" },
];

function startOfDay(date: Date): Date {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

function endOfDay(date: Date): Date {
  const copy = new Date(date);
  copy.setHours(23, 59, 59, 999);
  return copy;
}

function startOfWeek(date: Date): Date {
  const copy = startOfDay(date);
  const day = copy.getDay();
  const delta = day === 0 ? -6 : 1 - day;
  copy.setDate(copy.getDate() + delta);
  return copy;
}

export function periodRange(token: PeriodToken, now: Date = new Date()): PeriodRange {
  switch (token) {
    case "this-week":
      return { start: startOfWeek(now).toISOString(), end: endOfDay(now).toISOString() };
    case "this-month": {
      const first = startOfDay(now);
      first.setDate(1);
      return { start: first.toISOString(), end: endOfDay(now).toISOString() };
    }
    case "custom":
      return { start: startOfDay(now).toISOString(), end: endOfDay(now).toISOString() };
    default:
      return { start: startOfDay(now).toISOString(), end: endOfDay(now).toISOString() };
  }
}

export function isPeriodToken(value: unknown): value is PeriodToken {
  return value === "today" || value === "this-week" || value === "this-month" || value === "custom";
}

export function periodLabel(token: PeriodToken | string | null | undefined): string {
  const found = PERIOD_OPTIONS.find((option) => option.value === token);
  return found ? found.label : "本月";
}

/** Resolve a token and an optional custom range into the range widgets receive. */
export function resolvePeriod(
  token: PeriodToken | null | undefined,
  custom: { start?: string | null; end?: string | null } | null | undefined,
  now: Date = new Date()
): PeriodRange {
  if (token === "custom" && (custom?.start || custom?.end)) {
    const fallback = periodRange("today", now);
    return { start: custom?.start ?? fallback.start, end: custom?.end ?? fallback.end };
  }
  return periodRange(isPeriodToken(token) ? token : "this-month", now);
}
