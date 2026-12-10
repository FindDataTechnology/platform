/**
 * Filter definitions and the pure derivations FilterBar needs: specs for URL
 * sync, active pills, the basic/advanced split, and readable value formatting.
 * React lives in `./index.tsx`; everything here is testable on its own.
 */

import type { ReactNode } from "react";
import type { FilterKind } from "../data-hooks/query";
import type { FilterSpec, FilterValues } from "../data-hooks/filter-sync";
import { isEmptyValue, isDefaultValue } from "../data-hooks/filter-sync";

export type FilterType = FilterKind;

export interface FilterOption {
  label: ReactNode;
  value: string;
  disabled?: boolean;
  /** Optional facet count, rendered beside the label. */
  count?: number;
  testId?: string;
}

export type PresetToken =
  | "today"
  | "yesterday"
  | "last-7d"
  | "last-30d"
  | "this-week"
  | "last-week"
  | "this-month"
  | "last-month"
  | "custom";

export interface FilterPreset {
  label: ReactNode;
  /** A preset token, or a literal value for that filter type. */
  value: PresetToken | unknown;
}

export interface FilterDef {
  key: string;
  label: ReactNode;
  type: FilterType;
  options?: FilterOption[];
  placeholder?: string;
  defaultValue?: unknown;
  /** Rendered only inside the collapsible advanced section. */
  advanced?: boolean;
  /** Fetch options for select/multi-select; cached per search term. */
  asyncOptions?: (search: string) => Promise<FilterOption[]>;
  presets?: FilterPreset[];
  /** Per-filter debounce for text inputs; defaults to the bar's `debounceMs`. */
  debounceMs?: number;
  width?: number | string;
  help?: ReactNode;
  trueLabel?: ReactNode;
  falseLabel?: ReactNode;
  testId?: string;
}

/** Specs handed to `useFilterSync` — one per definition, in order. */
export function filterSpecsOf(defs: readonly FilterDef[]): FilterSpec[] {
  return defs.map((def) => ({ key: def.key, kind: def.type, defaultValue: def.defaultValue }));
}

export function defaultsOf(defs: readonly FilterDef[]): FilterValues {
  const out: FilterValues = {};
  for (const def of defs) out[def.key] = def.defaultValue;
  return out;
}

/** Definitions split for the collapsible section. */
export function splitAdvanced(defs: readonly FilterDef[]): {
  basic: FilterDef[];
  advanced: FilterDef[];
} {
  return {
    basic: defs.filter((def) => !def.advanced),
    advanced: defs.filter((def) => Boolean(def.advanced)),
  };
}

export function hasValue(def: FilterDef, value: unknown): boolean {
  return !isEmptyValue(value) && !isDefaultValue({ key: def.key, kind: def.type, defaultValue: def.defaultValue }, value);
}

export function optionLabel(def: FilterDef, value: string): string {
  const option = def.options?.find((entry) => entry.value === value);
  if (!option) return value;
  return typeof option.label === "string" ? option.label : value;
}

function formatDate(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Readable text for a pill or a summary line. */
export function displayValue(def: FilterDef, value: unknown): string {
  if (isEmptyValue(value)) return "";
  switch (def.type) {
    case "multi-select": {
      const list = Array.isArray(value) ? value : [value];
      return list.map((entry) => optionLabel(def, String(entry))).join("、");
    }
    case "select":
      return optionLabel(def, String(value));
    case "date-range": {
      const range = value as { start?: string | null; end?: string | null };
      const start = formatDate(range.start ?? null);
      const end = formatDate(range.end ?? null);
      if (start && end) return `${start} ~ ${end}`;
      return start ? `${start} 起` : end ? `至 ${end}` : "";
    }
    case "number-range": {
      const range = value as { min?: number | null; max?: number | null };
      const min = range.min ?? null;
      const max = range.max ?? null;
      if (min !== null && max !== null) return `${min} ~ ${max}`;
      return min !== null ? `≥ ${min}` : max !== null ? `≤ ${max}` : "";
    }
    case "boolean":
      return value ? (typeof def.trueLabel === "string" ? def.trueLabel : "是") : typeof def.falseLabel === "string" ? def.falseLabel : "否";
    default:
      return String(value);
  }
}

export interface ActivePill {
  key: string;
  label: ReactNode;
  text: string;
  testId?: string;
}

/** One removable pill per non-default filter, in definition order. */
export function activePills(defs: readonly FilterDef[], values: FilterValues): ActivePill[] {
  const pills: ActivePill[] = [];
  for (const def of defs) {
    const value = values[def.key];
    if (!hasValue(def, value)) continue;
    const text = displayValue(def, value);
    if (!text) continue;
    pills.push({
      key: def.key,
      label: def.label,
      text,
      testId: def.testId ? `${def.testId}-pill` : undefined,
    });
  }
  return pills;
}

/* ─────────────────────── session cache for async options ───────────────── */

export interface AsyncOptionCache {
  get(key: string): FilterOption[] | undefined;
  set(key: string, options: FilterOption[]): void;
  clear(): void;
  size(): number;
}

/** Options do not change mid-session; re-opening a select must be instant. */
export function createAsyncOptionCache(): AsyncOptionCache {
  const store = new Map<string, FilterOption[]>();
  return {
    get: (key) => store.get(key),
    set: (key, options) => {
      store.set(key, options);
    },
    clear: () => store.clear(),
    size: () => store.size,
  };
}

export const sessionOptionCache: AsyncOptionCache = createAsyncOptionCache();

export function optionCacheKey(filterKey: string, search: string): string {
  return `${filterKey}::${search.trim().toLowerCase()}`;
}

/** Apply a preset's literal value to a filter, resolving tokens elsewhere. */
export function resolvePresetValue(
  def: FilterDef,
  preset: FilterPreset,
  resolvedTokens: (token: PresetToken) => unknown
): unknown {
  if (typeof preset.value === "string") {
    const token = preset.value as PresetToken;
    if (["today", "yesterday", "last-7d", "last-30d", "this-week", "last-week", "this-month", "last-month"].includes(token)) {
      return resolvedTokens(token);
    }
  }
  if (def.type === "number-range" && typeof preset.value === "number") {
    return { min: preset.value, max: null };
  }
  return preset.value;
}
