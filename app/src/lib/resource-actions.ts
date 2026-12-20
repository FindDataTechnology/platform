// Resource row actions (openspec: wire-app-resource-actions).
//
// The screen owns the modal, the network call and the toast; this module owns
// the two things worth pinning down without a renderer:
//
//   1. which actions a row actually offers — return-to-session is only live
//      when the source session still exists (miniapp's `sessionId && has()`),
//      so a row whose session is gone must show the action disabled instead of
//      jumping somewhere nonexistent;
//   2. what the list looks like after a mutation — and only after the server
//      confirmed it. Patches are pure functions of the previous page, so the
//      failure path (keep the row, keep the count) is the identity function.

/** The row fields the action logic reads; a core `Resource` satisfies it. */
export interface ResourceRow {
  id: string;
  title: string;
  sessionId: string | null;
}

export type ResourceActionId = "open_session" | "rename" | "delete";

/** Why an action is disabled — the screen localizes, never this module. */
export type ActionBlockedReason = "no_session" | "session_gone" | "missing_id";

export interface ResourceAction {
  id: ResourceActionId;
  enabled: boolean;
  reason: ActionBlockedReason | null;
}

/** A page of the library: the rows loaded so far and the server's total. */
export interface ResourcePage<T extends ResourceRow> {
  items: T[];
  total: number;
}

function action(id: ResourceActionId, reason: ActionBlockedReason | null): ResourceAction {
  return { id, enabled: reason === null, reason };
}

/** The ids of sessions the client still knows about (chat store `sessions`). */
export function sessionIdSet(sessions: readonly { id: string }[]): ReadonlySet<string> {
  return new Set(sessions.map((s) => s.id));
}

/**
 * The session id "return to source" may switch to, or null when it must not:
 * a resource with no source session, or whose source session left the store,
 * routes nowhere. Both read as unavailable, with distinct reasons.
 */
export function returnableSessionId(row: ResourceRow, liveSessionIds: ReadonlySet<string>): string | null {
  if (!row.sessionId) return null;
  return liveSessionIds.has(row.sessionId) ? row.sessionId : null;
}

/** The action set rendered for one row, in display order. */
export function resourceActions(row: ResourceRow, liveSessionIds: ReadonlySet<string>): ResourceAction[] {
  const sessionId = returnableSessionId(row, liveSessionIds);
  const openReason: ActionBlockedReason | null = sessionId
    ? null
    : row.sessionId
      ? "session_gone"
      : "no_session";
  const hasId = typeof row.id === "string" && row.id.length > 0;
  return [
    action("open_session", openReason),
    action("rename", hasId ? null : "missing_id"),
    action("delete", hasId ? null : "missing_id"),
  ];
}

/**
 * The title to PATCH with, or null when there is nothing to send: blank input
 * and an unchanged title are both refused (the miniapp's rule), so a rename
 * submission can never carry an empty name to the server.
 */
export function normalizeRenameTitle(input: string, current: string): string | null {
  const title = input.trim();
  if (!title || title === current) return null;
  return title;
}

/**
 * The page after the server confirmed a delete: the row leaves, the total
 * drops by one. An unknown id is a no-op — a stray confirmation must not
 * decrement a count it never owned.
 */
export function afterResourceDelete<T extends ResourceRow>(page: ResourcePage<T>, id: string): ResourcePage<T> {
  if (!page.items.some((r) => r.id === id)) return page;
  return { items: page.items.filter((r) => r.id !== id), total: Math.max(0, page.total - 1) };
}

/**
 * The page after the server confirmed a rename: the row takes the server's
 * returned shape (title and everything else), in place, and the total is
 * unchanged — a rename moves nothing out of the library.
 */
export function afterResourceRename<T extends ResourceRow>(page: ResourcePage<T>, updated: T): ResourcePage<T> {
  const index = page.items.findIndex((r) => r.id === updated.id);
  if (index < 0) return page;
  const items = page.items.slice();
  items[index] = updated;
  return { items, total: page.total };
}
