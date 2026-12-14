// Roles section view models (facetize-settings-surface 2.2).
//
// The role editor's rules that can *change an answer* rather than its look:
// which chips a row offers, what a toggle produces, and the exact PUT body the
// server replaces wholesale. Kept pure so node --test pins them
// (scripts/test-layout-registry-agreement.mjs, "settings view models").

export interface AssignmentLike {
  email: string;
  primary: string;
  secondary: string[];
  admin: boolean;
  source?: string;
}

/** The PUT body `PUT /api/roles/assignments/:email` accepts. The server replaces
 *  the whole assignment, so all three fields must always travel — a payload that
 *  omits one silently resets it. */
export interface AssignmentPayload {
  primary: string;
  secondary: string[];
  admin: boolean;
}

export function mergeAssignment<T extends AssignmentLike>(
  row: T,
  patch: Partial<AssignmentLike>,
): T {
  return { ...row, ...patch };
}

export function assignmentPayload(
  row: AssignmentLike,
  patch: Partial<AssignmentLike> = {},
): AssignmentPayload {
  const merged = mergeAssignment(row, patch);
  return { primary: merged.primary, secondary: merged.secondary, admin: merged.admin };
}

/** Secondary chips offer every role except the row's current primary. */
export function secondaryChoices(roleSlugs: readonly string[], primary: string): string[] {
  return roleSlugs.filter((slug) => slug !== primary);
}

/** Add the slug when absent, drop it when present — one click flips one chip. */
export function toggleSecondary(secondary: readonly string[], slug: string): string[] {
  return secondary.includes(slug)
    ? secondary.filter((entry) => entry !== slug)
    : [...secondary, slug];
}
