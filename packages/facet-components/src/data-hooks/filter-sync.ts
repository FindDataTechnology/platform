/**
 * Filter state bound to the URL.
 *
 * The pure half (first section) turns specs + values into a search string and
 * back; the store half wires that to a history-like object. Splitting them is
 * what lets `useFilterSync` be tested for "back button restores filters" without
 * a browser: the test passes a fake history and calls `pop()`.
 */

import type { FilterKind } from "./query";
import { decodeFilter, encodeFilter, mergeSearch, parseSearch } from "./query";

export interface FilterSpec {
  key: string;
  kind: FilterKind;
  defaultValue?: unknown;
}

export type FilterValues = Record<string, unknown>;

/** Defaults for every spec; `undefined` when a spec declares none. */
export function defaultsOf(specs: readonly FilterSpec[]): FilterValues {
  const out: FilterValues = {};
  for (const spec of specs) out[spec.key] = spec.defaultValue;
  return out;
}

export function isEmptyValue(value: unknown): boolean {
  if (value === undefined || value === null || value === "") return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") {
    const range = value as Record<string, unknown>;
    return Object.values(range).every((entry) => entry === undefined || entry === null || entry === "");
  }
  return false;
}

/** True when the value carries no information beyond the declared default. */
export function isDefaultValue(spec: FilterSpec, value: unknown): boolean {
  if (isEmptyValue(value)) return isEmptyValue(spec.defaultValue);
  if (isEmptyValue(spec.defaultValue)) return false;
  return JSON.stringify(value) === JSON.stringify(spec.defaultValue);
}

/** Values from `?…`, falling back to each spec's default. */
export function readFilters(specs: readonly FilterSpec[], search: string): FilterValues {
  const raw = parseSearch(search);
  const out: FilterValues = {};
  for (const spec of specs) {
    const decoded = decodeFilter(spec.key, spec.kind, raw);
    out[spec.key] = decoded === undefined ? spec.defaultValue : decoded;
  }
  return out;
}

/** Encode values into the pairs they own (defaults are omitted). */
export function encodeFilters(
  specs: readonly FilterSpec[],
  values: FilterValues
): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  for (const spec of specs) {
    const value = values[spec.key];
    if (value === undefined) continue;
    if (isDefaultValue(spec, value)) continue;
    pairs.push(...encodeFilter(spec.key, spec.kind, value));
  }
  return pairs;
}

/** New search string with filter-owned keys replaced, others preserved. */
export function filtersToSearch(
  specs: readonly FilterSpec[],
  values: FilterValues,
  currentSearch = ""
): string {
  return mergeSearch(
    currentSearch,
    specs.map((spec) => spec.key),
    encodeFilters(specs, values)
  );
}

/** Keys whose value differs from their default. */
export function changedKeys(specs: readonly FilterSpec[], values: FilterValues): string[] {
  return specs.filter((spec) => !isDefaultValue(spec, values[spec.key])).map((spec) => spec.key);
}

/** Reset one key to its default (a pill's "✕"). */
export function withFilter(
  specs: readonly FilterSpec[],
  values: FilterValues,
  key: string,
  value: unknown
): FilterValues {
  const spec = specs.find((entry) => entry.key === key);
  const next = { ...values };
  if (!spec) {
    next[key] = value;
    return next;
  }
  next[key] = value === undefined ? spec.defaultValue : value;
  return next;
}

export function clearAll(specs: readonly FilterSpec[]): FilterValues {
  return defaultsOf(specs);
}

/* ─────────────────────────── history-bound store ───────────────────────── */

export interface HistoryLike {
  getSearch(): string;
  push(search: string): void;
  replace(search: string): void;
}

export interface FilterSyncStore {
  get(): FilterValues;
  subscribe(listener: () => void): () => void;
  setFilter(key: string, value: unknown): void;
  setFilters(patch: FilterValues): void;
  clearFilters(): void;
  resetFilters(): void;
  /** Adopt whatever the URL says now — used on `popstate`. */
  syncFromUrl(): void;
  /** Flush a debounced write immediately (blur, submit, unmount). */
  flush(): void;
}

export interface FilterSyncOptions {
  syncMode?: "push" | "replace";
  debounceMs?: number;
  /** Injected for tests; defaults to setTimeout/clearTimeout. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export function createFilterSync(
  specs: readonly FilterSpec[],
  history: HistoryLike,
  options: FilterSyncOptions = {}
): FilterSyncStore {
  const mode = options.syncMode ?? "replace";
  const debounceMs = options.debounceMs ?? 0;
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms) as unknown);
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  let filters = readFilters(specs, history.getSearch());
  let timer: unknown = null;
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of [...listeners]) listener();
  };

  const write = () => {
    const next = filtersToSearch(specs, filters, history.getSearch());
    if (next === history.getSearch()) return;
    if (mode === "push") history.push(next);
    else history.replace(next);
  };

  const schedule = (immediate: boolean) => {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
    if (immediate || debounceMs <= 0) {
      write();
      return;
    }
    timer = setTimer(() => {
      timer = null;
      write();
    }, debounceMs);
  };

  return {
    get: () => filters,

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    setFilter(key, value) {
      filters = withFilter(specs, filters, key, value);
      emit();
      const spec = specs.find((entry) => entry.key === key);
      // Typing should not push one history entry per keystroke; a pick should be
      // immediate, otherwise the URL lags the visible state.
      schedule(spec?.kind !== "text");
    },

    setFilters(patch) {
      filters = { ...filters, ...patch };
      emit();
      schedule(false);
    },

    clearFilters() {
      filters = clearAll(specs);
      emit();
      schedule(true);
    },

    resetFilters() {
      filters = defaultsOf(specs);
      emit();
      schedule(true);
    },

    syncFromUrl() {
      filters = readFilters(specs, history.getSearch());
      emit();
    },

    flush() {
      if (timer !== null) {
        clearTimer(timer);
        timer = null;
      }
      write();
    },
  };
}

/** Browser adapter; also used by `useServerTable` for page/sort in the URL. */
export function browserHistory(): HistoryLike {
  return {
    getSearch: () => (typeof window === "undefined" ? "" : window.location.search),
    push: (search) => {
      if (typeof window === "undefined") return;
      window.history.pushState(null, "", `${window.location.pathname}${search}${window.location.hash}`);
    },
    replace: (search) => {
      if (typeof window === "undefined") return;
      window.history.replaceState(null, "", `${window.location.pathname}${search}${window.location.hash}`);
    },
  };
}
