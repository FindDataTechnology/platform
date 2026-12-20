/**
 * Row selection. Selection is stored as ids, never as row objects, because a
 * refetch replaces every row instance while the user's selection must survive
 * it. Bulk handlers receive ids for the same reason.
 */

export type SelectionIds = readonly string[];

export function isSelected(ids: SelectionIds, id: string): boolean {
  return ids.includes(id);
}

export function toggleSelected(ids: SelectionIds, id: string): string[] {
  return ids.includes(id) ? ids.filter((entry) => entry !== id) : [...ids, id];
}

/** Select every row on the page, or clear the page if all are already on. */
export function togglePage(ids: SelectionIds, pageIds: readonly string[]): string[] {
  if (pageIds.length === 0) return [...ids];
  const allOn = pageIds.every((id) => ids.includes(id));
  if (allOn) {
    const drop = new Set(pageIds);
    return ids.filter((id) => !drop.has(id));
  }
  const next = new Set(ids);
  for (const id of pageIds) next.add(id);
  return [...next];
}

export function allSelected(ids: SelectionIds, pageIds: readonly string[]): boolean {
  return pageIds.length > 0 && pageIds.every((id) => ids.includes(id));
}

export function someSelected(ids: SelectionIds, pageIds: readonly string[]): boolean {
  return !allSelected(ids, pageIds) && pageIds.some((id) => ids.includes(id));
}

/** Drop ids that no longer exist (after a delete or a filtered refetch). */
export function reconcileSelection(ids: SelectionIds, available: readonly string[]): string[] {
  const set = new Set(available);
  return ids.filter((id) => set.has(id));
}
