// Retention policy (openspec: customer-data-custody P2).
//
// The rule this replaces: one global `CHAT_RETENTION_DAYS=90` deleted everything
// older than 90 days, silently. A customer's cron runs filled 93% of the space
// and nobody could choose otherwise.
//
// Now: nothing is deleted unless a policy says so. Policies live per kind
// (cron / bot / chat), may be overridden per cron job, and every apply is
// preceded by a preview and followed by an audit row.
import fs from "node:fs";
import path from "node:path";
import { getDb } from "../db.js";

export const KINDS = ["cron", "bot", "chat"];
const DAY_MS = 86_400_000;

/** Where dsh keeps per-session transcripts for this cell. */
export function transcriptSessionsRoot(env = process.env) {
  if (env.DSH_HOME) return path.join(env.DSH_HOME, "sessions");
  if (env.PLATFORM_DATA_DIR) return path.join(path.dirname(env.PLATFORM_DATA_DIR), "dsh", "sessions");
  return path.join(process.cwd(), "dsh", "sessions");
}

/**
 * Remove the transcript directories belonging to `ids`, across every scope dir.
 * Returns `{ removed, failed }`; `failed` names ids whose directory still exists
 * afterwards, so a caller that must keep the index consistent (delete rows only
 * after the transcripts are really gone) can refuse to proceed.
 *
 * Transcripts are the store of record, so deleting them is deliberate: a policy
 * sweep that only dropped the index would let `rebuild-chat-index` resurrect the
 * conversation and never free the disk. A missing root is "nothing to remove".
 */
export function removeTranscriptDirs(ids, { sessionsRoot = transcriptSessionsRoot() } = {}) {
  let removed = 0;
  const failed = [];
  let scopes;
  try {
    scopes = fs.readdirSync(sessionsRoot);
  } catch {
    return { removed, failed };
  }
  const rootAbs = path.resolve(sessionsRoot) + path.sep;
  for (const id of ids ?? []) {
    let leftover = false;
    for (const ws of scopes) {
      const dir = path.resolve(sessionsRoot, ws, id);
      // Containment: a hostile session id must never address a path outside.
      if (!dir.startsWith(rootAbs)) {
        leftover = true;
        continue;
      }
      try {
        if (!fs.existsSync(dir)) continue;
        fs.rmSync(dir, { recursive: true, force: true });
        removed += 1;
      } catch { /* recorded below */ }
      if (fs.existsSync(dir)) leftover = true;
    }
    if (leftover) failed.push(id);
  }
  return { removed, failed };
}

/** Which kind a session belongs to (by id prefix, the only marker we have). */
export function kindOf(sessionId) {
  const id = String(sessionId ?? "");
  if (id.startsWith("cron-job")) return "cron";
  if (id.startsWith("bot-")) return "bot";
  return "chat";
}

function ensureTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS data_policies (
    kind TEXT PRIMARY KEY,
    window_days INTEGER NOT NULL DEFAULT 0,   -- 0 = keep forever
    keep_last INTEGER NOT NULL DEFAULT 0,     -- 0 = no per-job floor
    updated_at INTEGER NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS cron_overrides (
    job_id TEXT PRIMARY KEY,
    window_days INTEGER NOT NULL DEFAULT 0,
    keep_last INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS retention_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    actor TEXT,
    kind TEXT NOT NULL,
    scope TEXT,
    sessions INTEGER NOT NULL,
    messages INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    note TEXT
  )`);
}

/** Effective policy per kind; missing rows mean "keep forever". */
export function readPolicy(db = getDb()) {
  const out = Object.fromEntries(KINDS.map((k) => [k, { windowDays: 0, keepLast: 0 }]));
  if (!db) return out;
  ensureTables(db);
  for (const r of db.prepare("SELECT kind, window_days, keep_last FROM data_policies").all()) {
    if (out[r.kind]) out[r.kind] = { windowDays: Number(r.window_days), keepLast: Number(r.keep_last) };
  }
  out.overrides = new Map(
    db.prepare("SELECT job_id, window_days, keep_last FROM cron_overrides").all()
      .map((r) => [r.job_id, { windowDays: Number(r.window_days), keepLast: Number(r.keep_last) }]),
  );
  return out;
}

export function writePolicy({ kind, windowDays, keepLast = 0, jobId = null }, db = getDb()) {
  if (!db) throw new Error("database unavailable");
  ensureTables(db);
  const now = Date.now();
  if (jobId) {
    db.prepare(
      `INSERT INTO cron_overrides (job_id, window_days, keep_last, updated_at) VALUES (?,?,?,?)
       ON CONFLICT(job_id) DO UPDATE SET window_days=excluded.window_days, keep_last=excluded.keep_last, updated_at=excluded.updated_at`,
    ).run(String(jobId), Number(windowDays) || 0, Number(keepLast) || 0, now);
    return;
  }
  if (!KINDS.includes(kind)) throw new Error(`unknown kind "${kind}"`);
  db.prepare(
    `INSERT INTO data_policies (kind, window_days, keep_last, updated_at) VALUES (?,?,?,?)
     ON CONFLICT(kind) DO UPDATE SET window_days=excluded.window_days, keep_last=excluded.keep_last, updated_at=excluded.updated_at`,
  ).run(kind, Number(windowDays) || 0, Number(keepLast) || 0, now);
}

/**
 * Which sessions a policy would delete right now.
 *
 * keepLast is a per-job floor: the newest N runs of each cron job survive even
 * when they are older than the window. Without it a slow cadence (weekly) loses
 * its only history to a 7-day window.
 */
export function planPrune(policy, db = getDb(), now = Date.now()) {
  const empty = { byKind: {}, sessions: [], transcripts: [] };
  if (!db) return empty;
  ensureTables(db);
  const sessions = db.prepare("SELECT id, title, updated_at FROM chat_sessions").all();
  const keepIds = new Set();

  // newest-first per job, keep the floor
  const byJob = new Map();
  for (const s of sessions) {
    if (kindOf(s.id) !== "cron") continue;
    const job = String(s.id).split("--")[0];
    if (!byJob.has(job)) byJob.set(job, []);
    byJob.get(job).push(s);
  }
  for (const [job, list] of byJob) {
    const eff = policy.overrides?.get(job) ?? policy.cron ?? { windowDays: 0, keepLast: 0 };
    const floor = Math.max(0, eff.keepLast || 0);
    list.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
    for (const s of list.slice(0, floor)) keepIds.add(s.id);
  }

  const doomed = [];
  for (const s of sessions) {
    const kind = kindOf(s.id);
    if (kind === "cron") {
      const job = String(s.id).split("--")[0];
      const eff = policy.overrides?.get(job) ?? policy.cron ?? { windowDays: 0 };
      if (!eff.windowDays) continue;
      if (keepIds.has(s.id)) continue;
      if (Date.parse(s.updated_at) < now - eff.windowDays * DAY_MS) doomed.push({ ...s, kind });
    } else {
      const eff = policy[kind] ?? { windowDays: 0 };
      if (!eff.windowDays) continue;
      if (Date.parse(s.updated_at) < now - eff.windowDays * DAY_MS) doomed.push({ ...s, kind });
    }
  }

  // message volume per doomed session, for the preview number the operator sees
  const byKind = {};
  let messages = 0;
  let bytes = 0;
  for (const s of doomed) {
    const agg = db.prepare(
      "SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(content)) + SUM(LENGTH(COALESCE(blocks,''))),0) AS b FROM chat_messages WHERE session_id = ?",
    ).get(s.id);
    const n = Number(agg?.n ?? 0);
    const b = Number(agg?.b ?? 0);
    messages += n;
    bytes += b;
    byKind[s.kind] ??= { sessions: 0, messages: 0, bytes: 0 };
    byKind[s.kind].sessions += 1;
    byKind[s.kind].messages += n;
    byKind[s.kind].bytes += b;
  }
  return { byKind, sessions: doomed, transcripts: doomed.filter((s) => s.kind === "cron").map((s) => s.id), messages, bytes };
}

/**
 * Apply a plan. The caller must have shown the preview first — this function
 * does not prompt; it deletes what the policy says, and records what it did.
 */
export function applyPrune(plan, { actor = null, note = null, db = getDb(), now = Date.now() } = {}) {
  if (!db) throw new Error("database unavailable");
  ensureTables(db);
  const del = db.prepare("DELETE FROM chat_sessions WHERE id = ?");
  let sessions = 0;
  const tx = db.transaction(() => {
    for (const s of plan.sessions) sessions += del.run(s.id).changes;
  });
  tx();
  for (const [kind, agg] of Object.entries(plan.byKind ?? {})) {
    db.prepare(
      "INSERT INTO retention_audit (at, actor, kind, scope, sessions, messages, bytes, note) VALUES (?,?,?,?,?,?,?,?)",
    ).run(now, actor, kind, "policy", agg.sessions, agg.messages, agg.bytes, note);
  }
  return { sessions, transcripts: plan.transcripts ?? [] };
}

export function readAudit(db = getDb(), limit = 50) {
  if (!db) return [];
  ensureTables(db);
  return db.prepare("SELECT * FROM retention_audit ORDER BY id DESC LIMIT ?").all(limit);
}
