// server/usage-telemetry.js — per-turn pack usage rows for supply feedback.
//
// The marketplace's M1 feedback lane (add-pack-usage-telemetry): every
// completed turn lands one row in the main app db (`pack_usage_events`,
// migration 24) so "which pack did whom use, how many turns" is answerable —
// the weekly-active-pack gate and the next-vertical content decisions both
// read from here. Everything is failure-isolated (trace.js discipline): a
// telemetry failure logs and never breaks the chat turn.
//
// Storage is bounded by a RECURRING prune (not boot-only — the 2026-10-10
// trace incident taught that lesson): rows older than the retention window
// (default 180 days) go on a daily timer, and the db runs
// auto_vacuum=INCREMENTAL so pruned volume actually returns to the fs.

import { getDb, isDbReady } from "../db.js";
import * as dbModule from "../db.js";
import { getChatAgentEntries } from "../catalog.js";
import { attributionForSession } from "../lib/usage-attribution.js";

const RETENTION_DAYS = Number(process.env.PACK_USAGE_RETENTION_DAYS) || 180;
const PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;
let pruneTimer = null;

// Record one completed turn. Resolves the pack origin from the catalog at
// record time; local personas and custom presets (no catalog entry — or an
// entry with no packId) record NULL rather than dropping the row — losing the
// dimension is acceptable, losing the fact is not.
export function recordPackUsage({ userEmail, sessionId, agentId, packId: explicitPackId = undefined, outcome, durationMs, startedAt }) {
  try {
    if (!isDbReady()) return { ok: false, error: "db not ready" };
    // An explicit pack id (the runner path carries the descriptor's own
    // packId) wins over the catalog lookup: the receive process need not
    // have that pack installed to attribute the spend correctly.
    let packId = typeof explicitPackId === "string" && explicitPackId ? explicitPackId : null;
    if (!packId && agentId && agentId !== "local") {
      const entry = getChatAgentEntries().find((e) => e.id === agentId);
      packId = entry?.packId ?? null;
    }
    const duration = Number.isFinite(startedAt)
      ? Math.max(0, Date.now() - startedAt)
      : Math.max(0, Number(durationMs) || 0);
    // Channel-identity attribution (unify-im-solution 1.6): resolve which room/
    // conversation this bot session's chat belongs to, under failure isolation.
    // A non-bot or unmapped session yields nulls (plain 1:1 — pre-change shape).
    let roomId = null;
    let conversationId = null;
    try {
      const a = attributionForSession(
        { getBot: dbModule.getBot, listBotChats: dbModule.listBotChats, rawDb: getDb() },
        sessionId,
      );
      roomId = a.roomId ?? null;
      conversationId = a.conversationId ?? null;
    } catch {
      /* attribution is advisory — never break the usage row */
    }
    // Channel-identity attribution (unify-im-solution 1.6): the resolvable归属
    // this turn belongs to, or nulls for a plain 1:1 / non-bot turn. Written on
    // the same row so a mapped chat's usage can be read by room/conversation.
    getDb()
      .prepare(
        `INSERT INTO pack_usage_events (ts, user_email, session_id, agent_id, pack_id, outcome, duration_ms, room_id, conversation_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        Date.now(),
        userEmail ?? null,
        String(sessionId ?? ""),
        String(agentId ?? "local"),
        packId,
        String(outcome ?? "ok"),
        duration,
        roomId ?? null,
        conversationId ?? null,
      );
    return { ok: true };
  } catch (e) {
    console.warn(`[usage-telemetry] record failed (turn unaffected): ${e?.message || e}`);
    return { ok: false, error: e?.message || String(e) };
  }
}

// ── Subagent child-turn metering (runtime-profile-tiers-and-subagents D6) ──
//
// One row per completed child turn, back-linked to the parent turn. The parent
// turn's own pack_usage_events row counts ONLY the parent session's tokens;
// the child's spend lives here, so a fan-out sums as Σ(child rows) + parent
// row. Failure-isolated like the pack usage lane: a write failure logs and
// never breaks the parent turn or the subagent run.

export function recordSubagentUsage({
  childSessionId,
  parentSessionId = null,
  parentTurnId = null,
  agentId,
  packId: explicitPackId = undefined,
  outcome = "ok",
  model = null,
  attributionSource = "none",
  promptTokens = 0,
  completionTokens = 0,
  startedAt,
} = {}) {
  try {
    if (!isDbReady()) return { ok: false, error: "db not ready" };
    // Descriptor packId (runner lane) wins over the catalog lookup, so the
    // runner path writes the SAME `(agent_id, pack_id)` pair the cell path
    // resolves for the same agent — never the runner's mount-path slug.
    let packId = typeof explicitPackId === "string" && explicitPackId ? explicitPackId : null;
    if (!packId && agentId && agentId !== "local") {
      const entry = getChatAgentEntries().find((e) => e.id === agentId);
      packId = entry?.packId ?? null;
    }
    const prompt = Number(promptTokens) || 0;
    const completion = Number(completionTokens) || 0;
    const duration = Number.isFinite(startedAt) ? Math.max(0, Date.now() - startedAt) : 0;
    getDb()
      .prepare(
        `INSERT INTO subagent_usage_events
           (ts, parent_session_id, parent_turn_id, child_session_id, agent_id, pack_id,
            outcome, model, attribution_source, prompt_tokens, completion_tokens, total_tokens)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        Date.now(),
        parentSessionId,
        parentTurnId,
        String(childSessionId ?? ""),
        String(agentId ?? "local"),
        packId,
        String(outcome ?? "ok"),
        model ?? null,
        String(attributionSource ?? "none"),
        prompt,
        completion,
        prompt + completion,
      );
    void duration;
    return { ok: true };
  } catch (e) {
    console.warn(`[usage-telemetry] subagent row failed (turn unaffected): ${e?.message || e}`);
    return { ok: false, error: e?.message || String(e) };
  }
}

// Read-back for the fan-out reconciliation check (spec: Σ child + parent ==
// model true count). Returns the child rows pointing at one parent turn.
export function subagentUsageByParent({ parentSessionId = null, parentTurnId = null } = {}) {
  if (!isDbReady()) return [];
  const rows = getDb()
    .prepare(
      `SELECT id, ts, parent_session_id AS parentSessionId, parent_turn_id AS parentTurnId,
              child_session_id AS childSessionId, agent_id AS agentId, pack_id AS packId,
              outcome, model, attribution_source AS attributionSource,
              prompt_tokens AS promptTokens, completion_tokens AS completionTokens,
              total_tokens AS totalTokens
         FROM subagent_usage_events
         WHERE (CAST(? AS TEXT) IS NULL OR parent_session_id = CAST(? AS TEXT))
           AND (CAST(? AS TEXT) IS NULL OR parent_turn_id = CAST(? AS TEXT))
         ORDER BY ts ASC`,
    )
    .all(parentSessionId, parentSessionId, parentTurnId, parentTurnId);
  return rows;
}

// Prune rows past the retention window. Exported for tests; the recurring
// timer in startUsagePruneTimer is what keeps a long-resident cell bounded.
export function prunePackUsage() {
  try {
    if (!isDbReady()) return 0;
    const cutoff = Date.now() - RETENTION_DAYS * 86_400_000;
    const r = getDb().prepare(`DELETE FROM pack_usage_events WHERE ts < ?`).run(cutoff);
    return r.changes;
  } catch (e) {
    console.warn(`[usage-telemetry] prune failed: ${e?.message || e}`);
    return 0;
  }
}

export function startUsagePruneTimer() {
  if (pruneTimer) return;
  pruneTimer = setInterval(() => {
    prunePackUsage();
    prunePackInstallChecks();
  }, PRUNE_INTERVAL_MS);
  pruneTimer.unref?.();
}

// Aggregate per pack origin over the window (default 7 days — the
// weekly-active gate): turns, distinct active users, last-used. The packless
// bucket (local / custom presets) is its own line and never inflates a pack.
export function packUsageAggregate(days = 7) {
  const windowDays = Math.min(Math.max(Number(days) || 7, 1), 365);
  const since = Date.now() - windowDays * 86_400_000;
  const rows = getDb()
    .prepare(
      `SELECT pack_id AS packId,
          COUNT(*) AS turns,
          COUNT(DISTINCT user_email) AS activeUsers,
          MAX(ts) AS lastUsedAt
       FROM pack_usage_events
       WHERE ts >= ?
       GROUP BY pack_id
       ORDER BY turns DESC`,
    )
    .all(since);
  const weeklyActivePacks = rows.filter((r) => r.packId && r.activeUsers >= 1).length;
  return { windowDays, weeklyActivePacks, rows };
}

// One pack's usage over a window (surface-abilities-and-deeds): the SAME rows
// and same bounds as packUsageAggregate, scoped to one pack_id. Returns null
// when the pack has no turns in the window — the deeds projection must see
// "no reading" as absence, not as zero.
export function packUsageWindow(packId, days = 30) {
  if (!packId) return null;
  const windowDays = Math.min(Math.max(Number(days) || 30, 1), 365);
  const since = Date.now() - windowDays * 86_400_000;
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS turns,
          COUNT(DISTINCT user_email) AS activeUsers,
          MAX(ts) AS lastUsedAt
       FROM pack_usage_events
       WHERE ts >= ? AND pack_id = ?`,
    )
    .get(since, packId);
  if (!row || !row.turns) return null;
  return { turns: row.turns, activeUsers: row.activeUsers, lastUsedAt: row.lastUsedAt, windowDays };
}

// Per-agent aggregate for the role's own owner (add-agent-roster-management D6):
// the same rows, grouped by agent_id, scoped to ONE requester. `ownerEmail` null
// means the auth-off requester IS the machine owner, so the whole table is
// theirs — the same branch agent-catalog's role visibility takes. Same window
// bounds and same table as packUsageAggregate, so the two can never count
// different things (spec: pack-usage-telemetry「The ops per-pack aggregate keeps
// its gate and grouping」).
export function agentUsageAggregate({ days = 7, ownerEmail = null } = {}) {
  const windowDays = Math.min(Math.max(Number(days) || 7, 1), 365);
  const since = Date.now() - windowDays * 86_400_000;
  const scoped = ownerEmail ? "AND user_email = ?" : "";
  const params = ownerEmail ? [since, ownerEmail] : [since];
  const rows = getDb()
    .prepare(
      `SELECT agent_id AS agentId,
          COUNT(*) AS turns,
          MAX(ts) AS lastUsedAt
       FROM pack_usage_events
       WHERE ts >= ? ${scoped}
       GROUP BY agent_id
       ORDER BY turns DESC`,
    )
    .all(...params);
  return { windowDays, rows };
}

// ── Assembly-time reference check facts (give-capability-warn-mode-a-reader) ──
//
// `CAPABILITY_CHECK_MODE=warn` used to leave only `[packs] capability check
// (warn): …` in the pod log, so the warn→enforce decision had no machine
// criterion. Two bounded tables answer it: a row per warn hit / enforce refusal
// (`pack_install_checks`) and a row per check the ACTIVE mode actually evaluated
// (`pack_install_check_attempts`). The attempt row is the denominator: a clean
// window over zero attempts reads as `undecidable`, never as "safe".

const CHECK_RETENTION_DAYS = 90;

export function recordPackInstallCheckAttempt({ mode }) {
  try {
    if (!isDbReady()) return;
    getDb()
      .prepare(`INSERT INTO pack_install_check_attempts (at, mode) VALUES (?, ?)`)
      .run(Date.now(), String(mode || "unknown"));
  } catch (e) {
    console.warn(`[usage-telemetry] check-attempt record failed (install unaffected): ${e?.message || e}`);
  }
}

export function recordPackInstallCheck({ packId = null, version = null, mode, verdict, missing = [] }) {
  try {
    if (!isDbReady()) return;
    getDb()
      .prepare(
        `INSERT INTO pack_install_checks (at, pack_id, version, mode, verdict, missing_json)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        Date.now(),
        packId ?? null,
        Number.isInteger(version) ? version : null,
        String(mode || "unknown"),
        String(verdict),
        JSON.stringify(Array.isArray(missing) ? missing : []),
      );
  } catch (e) {
    console.warn(`[usage-telemetry] check-fact record failed (install unaffected): ${e?.message || e}`);
  }
}

// Pure aggregation over the two tables. `attempts` counts active-mode
// evaluations; warn/enforce are counted separately (a refusal is never folded
// into a hit). byPack carries the deduped (server, tool) pairs behind each
// pack's warn hits so the graduation reader can compare against known history.
export function summarizeCheckFacts({ attempts = 0, factRows = [] }) {
  let warnHits = 0;
  let enforceRefused = 0;
  const byPack = new Map();
  for (const row of factRows) {
    const packId = row.packId ?? row.pack_id ?? "(unnamed)";
    if (!byPack.has(packId)) byPack.set(packId, { packId, hits: 0, missing: [] });
    const entry = byPack.get(packId);
    if (row.verdict === "warn_hit") {
      warnHits++;
      entry.hits++;
    } else if (row.verdict === "enforce_refused") {
      enforceRefused++;
    }
    let missing = [];
    try {
      missing = JSON.parse(row.missingJson ?? row.missing_json ?? "[]");
    } catch {
      missing = [];
    }
    for (const pair of Array.isArray(missing) ? missing : []) {
      const s = Array.isArray(pair) ? pair[0] : pair?.server;
      const t = Array.isArray(pair) ? pair[1] : pair?.tool;
      if (!entry.missing.some(([es, et]) => es === s && et === t)) entry.missing.push([s, t]);
    }
  }
  return { attempts: Number(attempts) || 0, warnHits, enforceRefused, byPack: [...byPack.values()] };
}

// The summary read face (GET /api/packs/check-summary). `sinceMs` opens the
// window; callers pass 0 for "all retained rows".
export function packInstallCheckSummary({ sinceMs = 0 } = {}) {
  if (!isDbReady()) {
    return { attempts: 0, warnHits: 0, enforceRefused: 0, byPack: [] };
  }
  const attemptsRow = getDb()
    .prepare(`SELECT COUNT(*) AS n FROM pack_install_check_attempts WHERE at >= ?`)
    .get(sinceMs);
  const factRows = getDb()
    .prepare(
      `SELECT pack_id AS packId, verdict, missing_json AS missingJson
       FROM pack_install_checks WHERE at >= ? ORDER BY at ASC`,
    )
    .all(sinceMs);
  return summarizeCheckFacts({ attempts: attemptsRow?.n ?? 0, factRows });
}

export function prunePackInstallChecks() {
  try {
    if (!isDbReady()) return 0;
    const cutoff = Date.now() - CHECK_RETENTION_DAYS * 86_400_000;
    const a = getDb().prepare(`DELETE FROM pack_install_checks WHERE at < ?`).run(cutoff);
    const b = getDb().prepare(`DELETE FROM pack_install_check_attempts WHERE at < ?`).run(cutoff);
    return (a.changes || 0) + (b.changes || 0);
  } catch (e) {
    console.warn(`[usage-telemetry] check-fact prune failed: ${e?.message || e}`);
    return 0;
  }
}

