// Connector bindings view models (facetize-settings-surface 3.1).
//
// `DataTable` has no row grouping (G3), so the panel renders one table per pack;
// this module decides what a pack is, which rows are history, and whether the
// role picker's data is worth a second round trip. Pure so node --test pins it
// (scripts/test-layout-registry-agreement.mjs, "settings view models").

export interface BindingRowLike {
  packId: string;
  key: string;
  status: string;
  role?: string | null;
}

export interface PackGroup<T> {
  packId: string;
  rows: T[];
}

/** `deprecated` rows name a binding key the pack no longer declares: history, not
 *  a requirement, and never rendered as one. */
export function visibleBindings<T extends BindingRowLike>(rows: readonly T[]): T[] {
  return rows.filter((row) => row.status !== "deprecated");
}

/** One group per pack, packs and rows in first-seen order — the order the flat
 *  list rendered, which is the ledger's own order. */
export function groupBindingsByPack<T extends BindingRowLike>(rows: readonly T[]): PackGroup<T>[] {
  const groups: PackGroup<T>[] = [];
  const byPack = new Map<string, PackGroup<T>>();
  for (const row of rows) {
    let group = byPack.get(row.packId);
    if (!group) {
      group = { packId: row.packId, rows: [] };
      byPack.set(row.packId, group);
      groups.push(group);
    }
    group.rows.push(row);
  }
  return groups;
}

/** Only a set that actually declares a role needs the picker data; asking every
 *  user for it would be one extra round trip that can only be empty. A
 *  `deprecated` role row does not count — it is not rendered. */
export function needsRoleMapping(rows: readonly BindingRowLike[]): boolean {
  return rows.some((row) => Boolean(row.role) && row.status !== "deprecated");
}
