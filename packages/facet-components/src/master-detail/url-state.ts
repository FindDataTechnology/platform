/**
 * Deep-linking for the detail pane.
 *
 * The spec asks for `/keys/key-123`. Real hosts mount pages under routers we do
 * not own, so the rule is: use the path form when a `basePath` is declared, and
 * fall back to `?id=` when it is not. Both are parseable from a plain
 * `pathname`/`search` pair, which keeps this module free of `window`.
 */

import { mergeSearch, parseSearch } from "../data-hooks/query";

export function normalizeBase(basePath: string): string {
  const trimmed = basePath.replace(/\/+$/, "");
  return trimmed === "" ? "" : trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

/** `/keys` + `key-123` → `/keys/key-123`; empty base → `/key-123`. */
export function detailPath(basePath: string, id: string): string {
  const base = normalizeBase(basePath);
  const encoded = encodeURIComponent(id);
  return base === "" ? `/${encoded}` : `${base}/${encoded}`;
}

/** Inverse of {@link detailPath}; `null` when the path is the list itself. */
export function idFromPath(pathname: string, basePath: string): string | null {
  const base = normalizeBase(basePath);
  if (base === "") return null;
  if (pathname === base || pathname === `${base}/`) return null;
  if (!pathname.startsWith(`${base}/`)) return null;
  const rest = pathname.slice(base.length + 1).split("/")[0] ?? "";
  if (!rest) return null;
  try {
    return decodeURIComponent(rest);
  } catch {
    return rest;
  }
}

/** Query-form selection (`?id=…`), used when no base path is declared. */
export function idFromSearch(search: string, param = "id"): string | null {
  const values = parseSearch(search);
  const raw = values[param];
  if (raw === undefined) return null;
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value ? value : null;
}

export interface SelectionSource {
  pathname: string;
  search: string;
}

export function readSelection(source: SelectionSource, basePath: string | undefined, param = "id"): string | null {
  if (basePath !== undefined && basePath !== "") {
    const fromPath = idFromPath(source.pathname, basePath);
    if (fromPath) return fromPath;
  }
  return idFromSearch(source.search, param);
}

/** The URL a selection should produce; `null` id returns the list URL. */
export function selectionUrl(
  source: SelectionSource,
  basePath: string | undefined,
  id: string | null,
  param = "id"
): string {
  const base = normalizeBase(basePath ?? "");
  if (base !== "" && basePath !== undefined) {
    const nextPath = id ? detailPath(base, id) : base;
    return `${nextPath}${source.search}`;
  }
  const search = mergeSearch(
    source.search,
    [param],
    id ? [[param, id]] : []
  );
  return `${source.pathname}${search}`;
}
