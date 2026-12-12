// Delegation section view models (facetize-settings-surface 4.2).
//
// The cell-level policy editor's rules that a rewrite can silently change:
// which categories start locked, what a locked row shows, and the two clamping
// rules the server would otherwise reject (an unlock with no revoke window; a
// budget or window outside its range). Pure so node --test pins them
// (scripts/test-layout-registry-agreement.mjs, "settings view models").

export type DelegationPolicy = {
  enabled: boolean;
  routes: Record<string, string>;
  maxSeverity: "low" | "normal" | "high";
  dailyBudget: number;
  digest: "daily" | "weekly" | "off";
  model: string | null;
  unlocked?: string[];
  revokeWindowMinutes?: number | null;
};

export const DELEGATION_CATEGORIES = ["routine-ops", "infra-ticket", "config-change", "hr", "spend"] as const;
/** High-impact categories: locked until the person unlocks them by hand. */
export const LOCKED_CATEGORIES = ["config-change", "hr", "spend"] as const;
export const DEFAULT_REVOKE_WINDOW = 60;
export const MIN_REVOKE_WINDOW = 1;
export const MAX_REVOKE_WINDOW = 7 * 24 * 60;

/** What one route row shows. A locked row reports owner regardless of what is
 *  stored — the unlock checkbox is the only way to widen it. */
export function routeState(policy: DelegationPolicy, category: string) {
  const lockedByDefault = (LOCKED_CATEGORIES as readonly string[]).includes(category);
  const unlocked = (policy.unlocked ?? []).includes(category);
  const selectable = !lockedByDefault || unlocked;
  const value = selectable ? policy.routes[category] ?? policy.routes.default ?? "owner" : "owner";
  return { lockedByDefault, unlocked, selectable, value };
}

/** Unlocking seeds a revoke window: the server refuses an unlock with none, and
 *  the person should not have to know that rule to use the checkbox. */
export function toggleUnlocked(
  policy: DelegationPolicy,
  category: string,
  next: boolean,
): Pick<DelegationPolicy, "unlocked" | "revokeWindowMinutes"> {
  const set = new Set(policy.unlocked ?? []);
  if (next) set.add(category);
  else set.delete(category);
  const unlocked = [...set];
  return {
    unlocked,
    revokeWindowMinutes:
      unlocked.length > 0
        ? policy.revokeWindowMinutes ?? DEFAULT_REVOKE_WINDOW
        : policy.revokeWindowMinutes ?? null,
  };
}

export function clampRevokeWindow(raw: number): number {
  const n = Number(raw) || DEFAULT_REVOKE_WINDOW;
  return Math.min(MAX_REVOKE_WINDOW, Math.max(MIN_REVOKE_WINDOW, n));
}

export function clampDailyBudget(raw: number): number {
  return Math.max(1, Number(raw) || 1);
}

export function modelValue(raw: string): string | null {
  return raw.trim() || null;
}
