/**
 * Viewport-responsive column visibility for DataTable.
 *
 * A column with `hideBelow` is dropped when the viewport is narrower than the
 * threshold. `viewportWidth === null` means "unknown" (SSR / first render) and
 * keeps every column, so the table never disappears before a window exists.
 */
export function columnsForViewport<C extends { hideBelow?: number }>(
  columns: readonly C[],
  viewportWidth: number | null
): readonly C[] {
  if (viewportWidth === null) return columns;
  return columns.filter((column) => column.hideBelow === undefined || viewportWidth >= column.hideBelow);
}
