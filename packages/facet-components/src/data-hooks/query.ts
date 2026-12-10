/**
 * URL ⇄ value codec for every hook and for FilterBar.
 *
 * One mental model: a filter value has a *kind*, and each kind owns its wire
 * form. Encoding and decoding live next to each other so a round-trip test is
 * meaningful, and nothing here touches `window` — the caller passes a search
 * string in and gets one out. That is what makes the sync logic testable
 * without a DOM.
 */

export type FilterKind =
  | "text"
  | "select"
  | "multi-select"
  | "date-range"
  | "number-range"
  | "boolean";

export interface DateRange {
  start: string | null;
  end: string | null;
}

export interface NumberRange {
  min: number | null;
  max: number | null;
}

export type SortDirection = "asc" | "desc";

export interface TableParams {
  page?: number;
  pageSize?: number;
  sortKey?: string | null;
  sortDirection?: SortDirection | null;
}

/** Query names are part of the contract; hosts may rename but not change shape. */
export const TABLE_PARAM_NAMES = {
  page: "page",
  pageSize: "pageSize",
  sort: "sort",
  dir: "dir",
} as const;

export type RawParams = Record<string, string | string[] | undefined | null>;

/** Parse `a=1&b=2&b=3` into repeated keys, dropping empty values. */
export function parseSearch(search: string): Record<string, string | string[]> {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const out: Record<string, string | string[]> = {};
  for (const [key, value] of params.entries()) {
    if (value === "") continue;
    const existing = out[key];
    if (existing === undefined) out[key] = value;
    else if (Array.isArray(existing)) existing.push(value);
    else out[key] = [existing, value];
  }
  return out;
}

function encodePair(key: string, value: string): string {
  return `${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
}

/** Build a query string (without `?`) from ordered pairs, skipping empties. */
export function toSearch(pairs: ReadonlyArray<readonly [string, string]>): string {
  return pairs
    .filter(([, value]) => value !== "")
    .map(([key, value]) => encodePair(key, value))
    .join("&");
}

function asArray(value: string | string[] | undefined): string[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

/** Encode one filter value into the pairs it owns. */
export function encodeFilter(
  key: string,
  kind: FilterKind,
  value: unknown
): Array<[string, string]> {
  if (value === undefined || value === null || value === "") return [];
  switch (kind) {
    case "multi-select": {
      const values = Array.isArray(value) ? value : [value];
      return values
        .filter((entry) => entry !== undefined && entry !== null && entry !== "")
        .map((entry) => [key, String(entry)] as [string, string]);
    }
    case "date-range": {
      const range = value as DateRange;
      const pairs: Array<[string, string]> = [];
      if (range?.start) pairs.push([`${key}.start`, toIsoOrRaw(range.start)]);
      if (range?.end) pairs.push([`${key}.end`, toIsoOrRaw(range.end)]);
      return pairs;
    }
    case "number-range": {
      const range = value as NumberRange;
      const pairs: Array<[string, string]> = [];
      if (range?.min !== null && range?.min !== undefined) pairs.push([`${key}.min`, String(range.min)]);
      if (range?.max !== null && range?.max !== undefined) pairs.push([`${key}.max`, String(range.max)]);
      return pairs;
    }
    case "boolean":
      return [[key, value ? "true" : "false"]];
    default:
      return [[key, String(value)]];
  }
}

/** Inverse of {@link encodeFilter}. Absent values decode to `undefined`. */
export function decodeFilter(
  key: string,
  kind: FilterKind,
  params: Record<string, string | string[]>
): unknown {
  switch (kind) {
    case "multi-select": {
      const values = asArray(params[key]);
      return values.length ? values : undefined;
    }
    case "date-range": {
      const start = params[`${key}.start`];
      const end = params[`${key}.end`];
      const one = (value: string | string[] | undefined) =>
        (Array.isArray(value) ? value[0] : value) ?? null;
      if (start === undefined && end === undefined) return undefined;
      return { start: one(start), end: one(end) } satisfies DateRange;
    }
    case "number-range": {
      const min = params[`${key}.min`];
      const max = params[`${key}.max`];
      if (min === undefined && max === undefined) return undefined;
      const num = (value: string | string[] | undefined): number | null => {
        const text = Array.isArray(value) ? value[0] : value;
        if (text === undefined || text === "") return null;
        const parsed = Number(text);
        return Number.isFinite(parsed) ? parsed : null;
      };
      return { min: num(min), max: num(max) } satisfies NumberRange;
    }
    case "boolean": {
      const raw = Array.isArray(params[key]) ? params[key][0] : params[key];
      if (raw === undefined) return undefined;
      return raw === "true" || raw === "1";
    }
    default: {
      const raw = params[key];
      if (raw === undefined) return undefined;
      return Array.isArray(raw) ? raw[0] : raw;
    }
  }
}

/** Dates become ISO strings; strings pass through untouched. */
export function toIsoOrRaw(value: string | Date): string {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "" : value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
}

/** `?page=2&pageSize=20&sort=createdAt&dir=desc` — the documented wire shape. */
export function appendTableParams(url: string, params: TableParams, names = TABLE_PARAM_NAMES): string {
  const pairs: Array<[string, string]> = [];
  if (params.page !== undefined) pairs.push([names.page, String(params.page)]);
  if (params.pageSize !== undefined) pairs.push([names.pageSize, String(params.pageSize)]);
  if (params.sortKey) pairs.push([names.sort, params.sortKey]);
  if (params.sortDirection) pairs.push([names.dir, params.sortDirection]);
  const query = toSearch(pairs);
  if (!query) return url;
  return `${url}${url.includes("?") ? "&" : "?"}${query}`;
}

export function parseTableParams(search: string, names = TABLE_PARAM_NAMES): TableParams {
  const params = parseSearch(search);
  const one = (key: string): string | undefined => {
    const value = params[key];
    return Array.isArray(value) ? value[0] : value;
  };
  const page = Number(one(names.page));
  const pageSize = Number(one(names.pageSize));
  const dir = one(names.dir);
  return {
    page: Number.isFinite(page) && page > 0 ? page : undefined,
    pageSize: Number.isFinite(pageSize) && pageSize > 0 ? pageSize : undefined,
    sortKey: one(names.sort) ?? null,
    sortDirection: dir === "asc" || dir === "desc" ? dir : null,
  };
}

/** Replace only the filter-owned keys, preserving unrelated query entries. */
export function mergeSearch(
  current: string,
  ownedKeys: readonly string[],
  pairs: ReadonlyArray<readonly [string, string]>
): string {
  const params = new URLSearchParams(current.startsWith("?") ? current.slice(1) : current);
  const owned = new Set<string>();
  for (const key of ownedKeys) {
    owned.add(key);
    owned.add(`${key}.start`);
    owned.add(`${key}.end`);
    owned.add(`${key}.min`);
    owned.add(`${key}.max`);
  }
  for (const key of [...params.keys()]) {
    if (owned.has(key)) params.delete(key);
  }
  for (const [key, value] of pairs) {
    if (value !== "") params.append(key, value);
  }
  const query = params.toString();
  return query ? `?${query}` : "";
}
