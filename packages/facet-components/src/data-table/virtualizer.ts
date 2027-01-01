/**
 * Row virtualisation in ~40 lines.
 *
 * The design rejected `@tanstack/react-virtual` to keep the zero-dependency
 * contract; a fixed row height makes the window arithmetic trivial, and a table
 * with a uniform row height is the only case this component supports anyway
 * (density is a table-level prop). The DOM therefore holds `visible + overscan`
 * rows regardless of whether the dataset has 20 or 100 000.
 */

export interface VisibleWindow {
  /** First rendered row index, inclusive. */
  start: number;
  /** Last rendered row index, exclusive. */
  end: number;
  /** Height of the spacer above the rendered rows. */
  offsetY: number;
  /** Height of the whole scrollable body. */
  totalHeight: number;
}

export const DEFAULT_OVERSCAN = 4;

export function visibleWindow(
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number,
  count: number,
  overscan = DEFAULT_OVERSCAN
): VisibleWindow {
  const safeRow = rowHeight > 0 ? rowHeight : 1;
  const totalHeight = Math.max(0, count) * safeRow;
  if (count <= 0) return { start: 0, end: 0, offsetY: 0, totalHeight: 0 };

  const scrolled = Number.isFinite(scrollTop) && scrollTop > 0 ? scrollTop : 0;
  const viewport = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : safeRow;

  const first = Math.floor(scrolled / safeRow);
  const visible = Math.ceil(viewport / safeRow);
  const start = Math.max(0, first - overscan);
  const end = Math.min(count, first + visible + overscan);

  return { start, end, offsetY: start * safeRow, totalHeight };
}

/** Row index that a keyboard move should land on, clamped to the data. */
export function clampRowIndex(index: number, count: number): number {
  if (count <= 0) return -1;
  if (!Number.isFinite(index)) return 0;
  return Math.min(Math.max(0, Math.trunc(index)), count - 1);
}
