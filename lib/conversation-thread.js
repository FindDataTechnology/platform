// Conversation thread — the one address a window or an IM channel uses for a
// conversation (unify-channel-conversations P0).
//
// Ownership is a first-class fact: `human` / `ai` / `unassigned` /
// `unsupported`. Any surface that might speak reads it before a turn; a
// transition is recorded so "who took over, when" is answerable without
// reading a vendor's log.

const EMPTY = { ownerKind: "unassigned", ownerRef: null };

export function upsertThread(
  db,
  { surface, threadKey, ownerKind = null, ownerRef = null, window = null, historyRef = null },
) {
  if (!db || !surface || !threadKey) return null;
  const now = Date.now();
  const existing = getThread(db, surface, threadKey);
  if (!existing) {
    db.prepare(
      `INSERT INTO conversation_threads
         (surface, thread_key, owner_kind, owner_ref, window_json, history_ref, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      String(surface),
      String(threadKey),
      ownerKind ?? "unassigned",
      ownerRef ?? null,
      window == null ? null : typeof window === "string" ? window : JSON.stringify(window),
      historyRef ?? null,
      now,
      now,
    );
    return getThread(db, surface, threadKey);
  }
  if ((ownerKind && ownerKind !== existing.ownerKind) || (ownerRef && ownerRef !== existing.ownerRef)) {
    setOwnership(db, surface, threadKey, {
      toKind: ownerKind ?? existing.ownerKind,
      toRef: ownerRef ?? existing.ownerRef,
      actor: "system",
      reason: "upsert",
    });
  }
  db.prepare(
    `UPDATE conversation_threads
       SET window_json = COALESCE(?, window_json),
           history_ref = COALESCE(?, history_ref),
           updated_at = ?
     WHERE surface = ? AND thread_key = ?`,
  ).run(
    window == null ? null : typeof window === "string" ? window : JSON.stringify(window),
    historyRef ?? null,
    Date.now(),
    String(surface),
    String(threadKey),
  );
  return getThread(db, surface, threadKey);
}

function rowToThread(row) {
  if (!row) return null;
  let window = null;
  try {
    window = row.window_json ? JSON.parse(row.window_json) : null;
  } catch {
    window = null;
  }
  return {
    surface: row.surface,
    threadKey: row.thread_key,
    ownerKind: row.owner_kind,
    ownerRef: row.owner_ref,
    window,
    historyRef: row.history_ref,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function getThread(db, surface, threadKey) {
  if (!db || !surface || !threadKey) return null;
  return rowToThread(
    db
      .prepare("SELECT * FROM conversation_threads WHERE surface = ? AND thread_key = ?")
      .get(String(surface), String(threadKey)),
  );
}

export function ownershipOf(db, surface, threadKey) {
  const t = getThread(db, surface, threadKey);
  return t ? { ownerKind: t.ownerKind, ownerRef: t.ownerRef } : EMPTY;
}

export function setOwnership(db, surface, threadKey, { toKind, toRef = null, actor = "system", reason = "" } = {}) {
  if (!db || !surface || !threadKey || !toKind) return getThread(db, surface, threadKey);
  const from = ownershipOf(db, surface, threadKey);
  db.prepare(
    `INSERT INTO conversation_threads
       (surface, thread_key, owner_kind, owner_ref, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(surface, thread_key) DO UPDATE SET
       owner_kind = excluded.owner_kind,
       owner_ref = excluded.owner_ref,
       updated_at = excluded.updated_at`,
  ).run(String(surface), String(threadKey), toKind, toRef, Date.now(), Date.now());
  db.prepare(
    `INSERT INTO thread_ownership_events
       (surface, thread_key, from_kind, to_kind, to_ref, actor, reason, at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(String(surface), String(threadKey), from.ownerKind, toKind, toRef, actor, reason, Date.now());
  return getThread(db, surface, threadKey);
}

export function listOwnershipEvents(db, surface, threadKey, limit = 50) {
  if (!db || !surface || !threadKey) return [];
  return db
    .prepare(
      "SELECT * FROM thread_ownership_events WHERE surface = ? AND thread_key = ? ORDER BY at DESC, id DESC LIMIT ?",
    )
    .all(String(surface), String(threadKey), limit);
}
