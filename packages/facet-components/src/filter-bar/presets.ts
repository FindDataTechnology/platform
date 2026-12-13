/**
 * Date and number presets.
 *
 * Presets are resolved against a *local* day boundary and then serialised as
 * ISO instants, which is what the URL contract wants: a user in UTC+8 picking
 * "今天" must get their today, not UTC's. `now` is a parameter so the tests can
 * pin a date instead of hoping the clock cooperates.
 */

import type { DateRange, NumberRange } from "../data-hooks/query";
import type { FilterPreset, PresetToken } from "./filters";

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

function addDays(date: Date, days: number): Date {
  const copy = new Date(date);
  copy.setDate(copy.getDate() + days);
  return copy;
}

/** Monday as the first day of the week (the family's locale). */
function startOfWeek(date: Date): Date {
  const copy = startOfDay(date);
  const day = copy.getDay();
  const delta = day === 0 ? -6 : 1 - day;
  return addDays(copy, delta);
}

function startOfMonth(date: Date): Date {
  const copy = startOfDay(date);
  copy.setDate(1);
  return copy;
}

function endOfMonth(date: Date): Date {
  const copy = startOfMonth(date);
  copy.setMonth(copy.getMonth() + 1);
  copy.setDate(0);
  return endOfDay(copy);
}

/** Resolve a preset token into the ISO range the URL stores. */
export function presetRange(token: PresetToken, now: Date = new Date()): DateRange {
  switch (token) {
    case "today":
      return { start: startOfDay(now).toISOString(), end: endOfDay(now).toISOString() };
    case "yesterday": {
      const day = addDays(now, -1);
      return { start: startOfDay(day).toISOString(), end: endOfDay(day).toISOString() };
    }
    case "last-7d":
      return { start: startOfDay(addDays(now, -6)).toISOString(), end: endOfDay(now).toISOString() };
    case "last-30d":
      return { start: startOfDay(addDays(now, -29)).toISOString(), end: endOfDay(now).toISOString() };
    case "this-week":
      return { start: startOfWeek(now).toISOString(), end: endOfDay(now).toISOString() };
    case "last-week": {
      const thisWeek = startOfWeek(now);
      return {
        start: addDays(thisWeek, -7).toISOString(),
        end: endOfDay(addDays(thisWeek, -1)).toISOString(),
      };
    }
    case "this-month":
      return { start: startOfMonth(now).toISOString(), end: endOfDay(now).toISOString() };
    case "last-month": {
      const first = startOfMonth(now);
      const lastMonth = new Date(first);
      lastMonth.setMonth(lastMonth.getMonth() - 1);
      return { start: startOfMonth(lastMonth).toISOString(), end: endOfMonth(lastMonth).toISOString() };
    }
    default:
      return { start: null, end: null };
  }
}

export const DEFAULT_DATE_PRESETS: FilterPreset[] = [
  { label: "今天", value: "today" },
  { label: "最近 7 天", value: "last-7d" },
  { label: "本月", value: "this-month" },
  { label: "上月", value: "last-month" },
  { label: "自定义", value: "custom" },
];

/** Number presets read as "at least N" — the shape dashboards ask for most. */
export function numberPreset(value: number, label?: string): FilterPreset {
  return { label: label ?? `≥ ${value}`, value: { min: value, max: null } satisfies NumberRange };
}

export const DEFAULT_NUMBER_PRESETS: FilterPreset[] = [
  numberPreset(0, "≥ 0"),
  numberPreset(10),
  numberPreset(100),
];

/** Strip the time part for `<input type="date">`: `2026-12-10T00:00:00.000Z` → `2026-12-10`. */
export function toDateInput(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** `<input type="date">` gives a bare day; the URL wants that day's local start/end. */
export function fromDateInput(value: string, edge: "start" | "end"): string | null {
  if (!value) return null;
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) return null;
  const date = new Date(year, month - 1, day);
  return (edge === "start" ? startOfDay(date) : endOfDay(date)).toISOString();
}
