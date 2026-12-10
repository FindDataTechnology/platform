/**
 * Pagination arithmetic. Pure so the edge cases (0 rows, last page partially
 * full, a window that must not overflow) are tested without mounting a table.
 */

import type { SortDirection } from "../data-hooks/query";

export type PageItem = number | "ellipsis-start" | "ellipsis-end";

export function pageCount(total: number, pageSize: number): number {
  if (!Number.isFinite(total) || !Number.isFinite(pageSize) || pageSize <= 0) return 1;
  return Math.max(1, Math.ceil(total / pageSize));
}

export function clampPage(page: number, total: number, pageSize: number): number {
  const last = pageCount(total, pageSize);
  if (!Number.isFinite(page)) return 1;
  return Math.min(Math.max(1, Math.trunc(page)), last);
}

/** `{from: 21, to: 40}` — 1-based, inclusive; `{0,0}` when the list is empty. */
export function pageRange(page: number, pageSize: number, total: number): { from: number; to: number } {
  if (total <= 0) return { from: 0, to: 0 };
  const safePage = clampPage(page, total, pageSize);
  const from = (safePage - 1) * pageSize + 1;
  return { from, to: Math.min(from + pageSize - 1, total) };
}

/**
 * Page buttons for a paginated footer: always first and last, a window around
 * the current page, and at most two ellipses. `span` counts the numbered slots
 * between the ends, so `span=5` renders at most 7 slots.
 */
export function pageWindow(page: number, total: number, pageSize: number, span = 5): PageItem[] {
  const last = pageCount(total, pageSize);
  const current = clampPage(page, total, pageSize);
  const width = Math.max(3, Math.min(span, last));

  if (last <= width + 2) {
    return Array.from({ length: last }, (_, index) => index + 1);
  }

  const half = Math.floor(width / 2);
  let start = Math.max(2, current - half);
  let end = Math.min(last - 1, start + width - 1);
  start = Math.max(2, end - width + 1);

  const items: PageItem[] = [1];
  if (start > 2) items.push("ellipsis-start");
  for (let value = start; value <= end; value += 1) items.push(value);
  if (end < last - 1) items.push("ellipsis-end");
  items.push(last);
  return items;
}

/** Clicking a sortable header cycles asc → desc → none. */
export function nextSortDirection(
  current: SortDirection | null,
  isCurrentColumn: boolean
): SortDirection | null {
  if (!isCurrentColumn) return "asc";
  if (current === "asc") return "desc";
  if (current === "desc") return null;
  return "asc";
}

export function ariaSort(
  key: string,
  sortKey: string | null | undefined,
  direction: SortDirection | null | undefined
): "ascending" | "descending" | "none" {
  if (!sortKey || sortKey !== key || !direction) return "none";
  return direction === "asc" ? "ascending" : "descending";
}
