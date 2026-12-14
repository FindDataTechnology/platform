// The page rail's open/closed persistence (openspec: shell-space-ownership, D2).
//
// Kept apart from the hook so the storage contract is testable without React:
// the two ways a localStorage toggle goes wrong in production are storage that
// throws (private mode, quota) and a key that leaks between rails.

export const RAIL_KEY_PREFIX = "rail.collapsed.";

/** Read the stored state. Missing / unreadable storage ⇒ expanded. */
export function readRailCollapsed(key: string, storage: Pick<Storage, "getItem"> | null): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(RAIL_KEY_PREFIX + key) === "true";
  } catch {
    // Private-mode / quota errors are non-fatal: fall back to expanded.
    return false;
  }
}

/** Persist the state. A failing write must not break the toggle. */
export function writeRailCollapsed(key: string, collapsed: boolean, storage: Pick<Storage, "setItem"> | null): void {
  if (!storage) return;
  try {
    storage.setItem(RAIL_KEY_PREFIX + key, String(collapsed));
  } catch {
    // Same as above — the in-memory state still toggles.
  }
}
