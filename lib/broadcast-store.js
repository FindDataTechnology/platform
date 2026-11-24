// ── Broadcast persistence + delivery (add-broadcast-and-notification-inbox 1.4) ─
//
// Two-phase, and the split is the whole design:
//
//   phase 1  record the broadcast  (an ACTION: who sent what, how many it hit)
//   phase 2  deliver per recipient (TODOs: one notification row each)
//
// They are separate because they answer different questions and fail
// differently. A broadcast that recorded itself but delivered 47/50 is a real
// outcome that must be representable — merging the two would either lose the
// 3 failures or roll back the 47 successes.
//
// Delivery here is LOCAL ONLY (write the notification row). External channels
// (email / IM) are phase P4 and hang off the same per-recipient loop; keeping
// them out of this file until then means the P1-P3 path has no external
// dependency at all.

/**
 * @param {object} deps
 * @param {object} deps.db            the cell database handle (better-sqlite3)
 * @param {() => string} [deps.now]   injectable clock (tests)
 * @param {() => string} [deps.newId] injectable id factory (tests)
 */
export function createBroadcastStore({ db, now = () => new Date().toISOString(), newId = randomId }) {
  const nextSeq = () => {
    const row = db.prepare("SELECT COALESCE(MAX(seq), 0) AS s FROM broadcasts").get();
    return (row?.s ?? 0) + 1;
  };

  /**
   * Phase 1: record the broadcast. Returns the row including its seq.
   * The hit count is decided by the CALLER (it already resolved the audience);
   * this function records, it does not decide.
   */
  function recordBroadcast({ actor, audience, title = "", body = "", hitCount, wake = "none" }) {
    const id = newId();
    const seq = nextSeq();
    db.prepare(
      `INSERT INTO broadcasts
         (id, seq, actor, audience_json, title, body, hit_count, ok_count, fail_count, wake, wake_count, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, 0, ?)`,
    ).run(id, seq, actor, JSON.stringify(audience ?? {}), title, body, hitCount, wake, now());
    return { id, seq, actor, audience, title, body, hitCount, wake };
  }

  /**
   * Phase 2: write one notification per recipient. Idempotent by the unique
   * (broadcast_id, recipient_id) index — a cell re-reading the same broadcast
   * after a restart inserts nothing the second time.
   *
   * Returns { ok, fail } counts. A per-recipient failure never aborts the rest.
   */
  function deliverToRecipients({ broadcastId, recipients, recipientKind = "user", source = "broadcast", title = "", body = "", ref = null, action = null }) {
    let ok = 0;
    const failures = [];
    const insert = db.prepare(
      `INSERT OR IGNORE INTO notifications
         (id, broadcast_id, recipient_kind, recipient_id, source, ref_json, action_json, title, body, state, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'unread', ?)`,
    );
    for (const recipientId of recipients) {
      // Refuse a non-addressable recipient BEFORE the insert: `String(null)` is
      // the literal "null", which would insert fine and become a notification
      // nobody can ever read (found by the per-recipient failure test). Bad
      // input is a failure of that recipient, not a silent success.
      if (typeof recipientId !== "string" || !recipientId.trim()) {
        failures.push({ recipientId, error: "recipient id must be a non-empty string" });
        continue;
      }
      try {
        insert.run(
          newId(),
          broadcastId,
          recipientKind,
          recipientId,
          source,
          ref ? JSON.stringify(ref) : null,
          action ? JSON.stringify(action) : null,
          title,
          body,
          now(),
        );
        ok += 1;
      } catch (err) {
        // Contain per-recipient failure: the other 49 people still get theirs.
        failures.push({ recipientId, error: err?.message ?? String(err) });
      }
    }
    return { ok, fail: failures.length, failures };
  }

  /** Update the broadcast's outcome counters after phase 2. */
  function finishBroadcast({ broadcastId, okCount, failCount }) {
    db.prepare("UPDATE broadcasts SET ok_count = ?, fail_count = ? WHERE id = ?").run(okCount, failCount, broadcastId);
  }

  /** Read broadcasts newer than a cursor — the pull path. */
  function pendingSince(seq, limit = 50) {
    return db
      .prepare(
        `SELECT id, seq, actor, audience_json, title, body, hit_count, wake, created_at
           FROM broadcasts WHERE seq > ? ORDER BY seq ASC LIMIT ?`,
      )
      .all(Number(seq) || 0, limit);
  }

  /** A recipient's notifications, newest first. */
  function listFor({ recipientKind, recipientId, state = null, limit = 100 }) {
    const rows = state
      ? db.prepare(
          `SELECT * FROM notifications WHERE recipient_kind = ? AND recipient_id = ? AND state = ?
             ORDER BY created_at DESC LIMIT ?`,
        ).all(recipientKind, String(recipientId), state, limit)
      : db.prepare(
          `SELECT * FROM notifications WHERE recipient_kind = ? AND recipient_id = ?
             ORDER BY created_at DESC LIMIT ?`,
        ).all(recipientKind, String(recipientId), limit);
    return rows.map(shapeNotification);
  }

  /** Count unread — the inbox badge reads this, never a stored counter. */
  function unreadCount({ recipientKind, recipientId }) {
    const row = db
      .prepare(
        "SELECT count(*) AS c FROM notifications WHERE recipient_kind = ? AND recipient_id = ? AND state = 'unread'",
      )
      .get(recipientKind, String(recipientId));
    return row?.c ?? 0;
  }

  function markActed({ id, actedBy }) {
    const r = db
      .prepare("UPDATE notifications SET state = 'acted', acted_at = ?, acted_by = ? WHERE id = ? AND state <> 'acted'")
      .run(now(), actedBy ?? null, id);
    return r.changes > 0;
  }

  function markRead({ id }) {
    const r = db.prepare("UPDATE notifications SET state = 'read' WHERE id = ? AND state = 'unread'").run(id);
    return r.changes > 0;
  }

  function getById(id) {
    const row = db.prepare("SELECT * FROM notifications WHERE id = ?").get(id);
    return row ? shapeNotification(row) : null;
  }

  return { recordBroadcast, deliverToRecipients, finishBroadcast, pendingSince, listFor, unreadCount, markActed, markRead, getById };
}

export function shapeNotification(row) {
  return {
    id: row.id,
    broadcastId: row.broadcast_id ?? null,
    recipientKind: row.recipient_kind,
    recipientId: row.recipient_id,
    source: row.source,
    ref: row.ref_json ? safeParse(row.ref_json) : null,
    action: row.action_json ? safeParse(row.action_json) : null,
    title: row.title,
    body: row.body,
    state: row.state,
    createdAt: row.created_at,
    actedAt: row.acted_at ?? null,
    actedBy: row.acted_by ?? null,
  };
}

function safeParse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

function randomId() {
  return `bc_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
}