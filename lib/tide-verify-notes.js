// ── verify notes hygiene (us-tide-notes-evidence-hygiene) ────────────────────
//
// tide-regate --role verifier drops a `verify-<ts>.md` note next to the change
// (openspec/changes/<id>/notes/ or next to its archive copy). Deterministic
// regate runs repeat on the same passive card every few minutes; before this
// module each run wrote an identical note with a new timestamp — one lane
// collected 282 verify-*.md files.
//
// This module is the single implementation of:
//   renderVerifyNote()          canonical note body (tide-regate + tests share it)
//   normalizeVerifyNote()       drop wall-clock `- at:` → content identity
//   writeVerifyNoteOnce()       同卡同轮同内容不重复落盘（已有同内容 → 复用，不新增）
//   auditVerifyNotes()          every note has a matching ledger `task.gate` event
//                               (or is explicitly marked 历史存档); duplicate contents listed.

import fs from "node:fs";
import path from "node:path";

export const VERIFY_NOTE_PREFIX = "verify-";
export const HISTORICAL_MARKER = "历史存档";

/** One canonical note body. Keep byte-compatible with what tide-regate wrote. */
export function renderVerifyNote({ taskId, verdict, byRole = "verifier", at = new Date().toISOString(), checks = [] } = {}) {
  const lines = (checks ?? []).map((c) => `- ${c.id}: ${c.status}${c.reason ? ` — ${c.reason}` : ""}`).join("\n");
  return (
    `# Verifier evidence — ${taskId}\n\n` +
    `- verdict: **${verdict}**\n` +
    `- byRole: ${byRole} (deterministic tide-regate --role ${byRole})\n` +
    `- at: ${at}\n\n` +
    `## checks\n${lines}\n\n` +
    `## reproduce\n\`node scripts/tide-regate.mjs ${taskId} --role ${byRole}\`\n`
  );
}

/** Content identity: the `- at:` line is wall-clock noise; everything else is evidence. */
export function normalizeVerifyNote(text) {
  return String(text ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => !/^\s*-\s*at:\s/.test(line))
    .join("\n")
    .trim();
}

export function listVerifyNotes(notesDir, fsImpl = fs) {
  if (!notesDir || !fsImpl.existsSync(notesDir)) return [];
  return fsImpl
    .readdirSync(notesDir)
    .filter((n) => n.startsWith(VERIFY_NOTE_PREFIX) && n.endsWith(".md"))
    .sort();
}

export function findDuplicateVerifyNote({ notesDir, candidateText, fsImpl = fs } = {}) {
  const target = normalizeVerifyNote(candidateText);
  for (const name of listVerifyNotes(notesDir, fsImpl)) {
    const full = path.join(notesDir, name);
    let existing = "";
    try {
      existing = fsImpl.readFileSync(full, "utf8");
    } catch {
      continue;
    }
    if (normalizeVerifyNote(existing) === target) return { name, path: full };
  }
  return null;
}

/**
 * Write one verify note unless the same content is already on disk (same change
 * notes dir ⇒ same card & same verdict/checks). Returns
 * `{ path, written, duplicateOf }` — a duplicate run writes nothing.
 */
export function writeVerifyNoteOnce({
  notesDir,
  taskId,
  verdict,
  checks = [],
  at = new Date().toISOString(),
  byRole = "verifier",
  fsImpl = fs,
} = {}) {
  const text = renderVerifyNote({ taskId, verdict, byRole, at, checks });
  fsImpl.mkdirSync(notesDir, { recursive: true });
  const dup = findDuplicateVerifyNote({ notesDir, candidateText: text, fsImpl });
  if (dup) return { path: dup.path, written: false, duplicateOf: dup.path };
  let ts = Date.parse(at);
  if (!Number.isFinite(ts)) ts = Date.now();
  let out = path.join(notesDir, `${VERIFY_NOTE_PREFIX}${ts}.md`);
  let n = 1;
  while (fsImpl.existsSync(out)) {
    n += 1;
    out = path.join(notesDir, `${VERIFY_NOTE_PREFIX}${ts}-${n}.md`);
  }
  fsImpl.writeFileSync(out, text);
  return { path: out, written: true, duplicateOf: null };
}

/** Parse the header fields we judge against the ledger. */
export function parseVerifyNote(text) {
  const s = String(text ?? "");
  const title = s.match(/^# Verifier evidence — (.+)$/m);
  const verdict = s.match(/^- verdict: \*\*(.+?)\*\*/m);
  return { taskId: title ? title[1].trim() : null, verdict: verdict ? verdict[1].trim() : null };
}

/**
 * Audit a change's notes dir against its ledger `task.gate` events.
 * `gateEvents` entries: `{ taskId, verdict? }` (task_id also accepted).
 * A note is orphaned when no event matches its taskId (and verdict, if given)
 * unless the note explicitly marks 历史存档.
 */
export function auditVerifyNotes({ notesDir, gateEvents = [], fsImpl = fs } = {}) {
  const names = listVerifyNotes(notesDir, fsImpl);
  const notes = [];
  const duplicates = [];
  const orphans = [];
  const seen = new Map();
  for (const name of names) {
    const text = fsImpl.readFileSync(path.join(notesDir, name), "utf8");
    const parsed = parseVerifyNote(text);
    notes.push({ name, ...parsed });
    const norm = normalizeVerifyNote(text);
    if (seen.has(norm)) duplicates.push({ name, duplicateOf: seen.get(norm) });
    else seen.set(norm, name);
    if (String(text).includes(HISTORICAL_MARKER)) continue;
    const matched = (gateEvents ?? []).some((e) => {
      if (!e) return false;
      const evTask = e.taskId ?? e.task_id ?? null;
      if (!parsed.taskId || evTask !== parsed.taskId) return false;
      const evVerdict = e.verdict ?? null;
      return evVerdict == null || evVerdict === parsed.verdict;
    });
    if (!matched) orphans.push({ name, taskId: parsed.taskId, verdict: parsed.verdict });
  }
  return { ok: duplicates.length === 0 && orphans.length === 0, notes, duplicates, orphans };
}