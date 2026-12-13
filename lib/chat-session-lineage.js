// ── Chat-session fork lineage ───────────────────────────────────────────────
//
// conversation-editor-replay 5.1: a session that was forked out of another one
// records where it came from, so a reader can say 「来自 <会话名> 第 N 轮」
// instead of presenting a fork as an independent original session.
//
// The vocabulary is the one the other host already uses — chat-kit's
// `forkedFrom: {sessionId, turnId}` (packages/chat-kit/src/fork-replay.ts) and
// the facet kernel's lineage object. Same three words on every surface: a second
// spelling would be a second thing to keep in sync.
//
// Storage on `chat_sessions`:
//   forked_from          JSON, the authority (`{"sessionId":"…","turnId":"…"}`)
//   forked_from_session  the source session id as its own column, so the origin
//                        index below is a real B-tree instead of a JSON1
//                        expression index.
//
// Fail-closed, for the same reason chat-kit's forkPoint is: a fork with no
// source is not a fork. Blank or unparsable lineage writes NULL — never a row
// that claims to have been forked from nowhere.
//
// Kept dependency-free on purpose: db.js imports better-sqlite3 at module load,
// so the only way to prove the migration SQL on a real SQLite without installing
// the native driver is to hand the statements to a test from here.

/** The SQL the v155 migration applies. `db.js` owns the version literal. */
export const CHAT_SESSION_FORKED_FROM = {
  statements: [
    `ALTER TABLE chat_sessions ADD COLUMN forked_from TEXT`,
    `ALTER TABLE chat_sessions ADD COLUMN forked_from_session TEXT`,
  ],
  // Skipped by the migration's `apply()` when a legacy cell ledger never had a
  // chat_sessions table: CREATE INDEX on a missing table throws, and one throw
  // disables the whole database (harden-legacy-cell-migrations).
  index: `CREATE INDEX IF NOT EXISTS idx_chat_sessions_forked_from ON chat_sessions(forked_from_session)`,
};

function cleanId(value) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Normalize whatever a caller holds — the stored JSON string, or the object the
 * writer built — into `{sessionId, turnId}`, or null when it is not a usable
 * fork point. The one place the shape is decided; serialize/parse/index-id are
 * projections of it.
 */
export function normalizeForkPoint(candidate) {
  let value = candidate;
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) return null;
    try {
      value = JSON.parse(text);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const sessionId = cleanId(value.sessionId);
  const turnId = cleanId(value.turnId);
  if (!sessionId || !turnId) return null;
  return { sessionId, turnId };
}

/** The `forked_from` column value (JSON), or null. */
export function serializeForkedFrom(candidate) {
  const point = normalizeForkPoint(candidate);
  return point ? JSON.stringify(point) : null;
}

/** The `forked_from` column value read back as an object, or null. */
export function parseForkedFrom(value) {
  return normalizeForkPoint(value);
}

/** The `forked_from_session` column value (the indexed copy), or null. */
export function forkedFromSessionId(candidate) {
  return normalizeForkPoint(candidate)?.sessionId ?? null;
}
