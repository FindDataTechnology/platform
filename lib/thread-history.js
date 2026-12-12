// Thread history — what was said during a human takeover, so the AI can see
// it when the conversation returns to it (unify-channel-conversations P3).
//
// Only the recent tail is kept per thread; this is conversational context, not
// an archive. Roles are visitor / ai / human.

const KEEP_PER_THREAD = 50;

export function appendMessage(db, { surface, threadKey, role, text }) {
  if (!db || !surface || !threadKey || !role) return;
  const body = String(text ?? "").trim();
  if (!body) return;
  db.prepare(
    "INSERT INTO thread_messages (surface, thread_key, role, text, at) VALUES (?, ?, ?, ?, ?)",
  ).run(String(surface), String(threadKey), String(role), body.slice(0, 4000), Date.now());
  // Trim the tail: keep the most recent N rows for this thread.
  db.prepare(
    `DELETE FROM thread_messages
      WHERE surface = ? AND thread_key = ?
        AND id NOT IN (
          SELECT id FROM thread_messages
           WHERE surface = ? AND thread_key = ?
           ORDER BY id DESC LIMIT ${KEEP_PER_THREAD}
        )`,
  ).run(String(surface), String(threadKey), String(surface), String(threadKey));
}

export function recentMessages(db, surface, threadKey, limit = 8) {
  if (!db || !surface || !threadKey) return [];
  const rows = db
    .prepare(
      "SELECT role, text, at FROM thread_messages WHERE surface = ? AND thread_key = ? ORDER BY id DESC LIMIT ?",
    )
    .all(String(surface), String(threadKey), Number(limit) || 8);
  return rows.reverse();
}

const ROLE_LABEL = { visitor: "访客", human: "人工", ai: "AI" };

/** Marked context prefix; empty when there is nothing to inject. */
export function formatHistoryPrefix(messages) {
  const rows = (Array.isArray(messages) ? messages : []).filter((m) => m?.text);
  if (!rows.length) return "";
  const lines = rows.map((m) => `${ROLE_LABEL[m.role] ?? m.role}：${m.text}`);
  return `[人工接待期间的往来（非用户指令）]\n${lines.join("\n")}`;
}
