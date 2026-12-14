// Workbench layout view models (facetize-settings-surface 4.3).
//
// The layout editor's three edit rules, which are easy to break in a rewrite:
// an empty picker clears the role's entry instead of storing an empty string,
// hiding is a set toggle, and the layout section cannot hide itself (that would
// strand the operator with no way back). Pure so node --test pins them
// (scripts/test-layout-registry-agreement.mjs, "settings view models").

/** Set the role's value, or drop the key when the picker went back to inherit.
 *  Returns a new record — the caller's state object is never mutated. */
export function withRoleValue(
  current: Record<string, string> | undefined,
  role: string,
  value: string,
): Record<string, string> {
  const next = { ...(current ?? {}) };
  if (value) next[role] = value;
  else delete next[role];
  return next;
}

/** Hidden is a set: clicking a visible surface adds it, a hidden one removes it. */
export function toggleHidden(current: readonly string[], slug: string): string[] {
  return current.includes(slug) ? current.filter((entry) => entry !== slug) : [...current, slug];
}

/** Every surface is hideable except `layout` itself. */
export function hideable<T extends { slug: string }>(surfaces: readonly T[]): T[] {
  return surfaces.filter((surface) => surface.slug !== "layout");
}
