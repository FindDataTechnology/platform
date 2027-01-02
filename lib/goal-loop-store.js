// ── Goal Loop PostgreSQL store (goal-loop/1) ────────────────────────────────
//
// Durable state for the goal-driven self-iteration control plane. PG-only by
// design: the shared 5432 instance is the single database on this machine
// (logical isolation by database `facet` + these tables). No SQLite fallback —
// a missing PG target fails closed with GOAL_LOOP_PG_REQUIRED.
//
// Two tables:
//   goal_loops  — one row per goal contract + status/decision
//   goal_rounds — one row per round (candidate snapshot, local/CI counters,
//                 immutable event log); a partial unique index allows at most
//                 ONE open round per goal, which makes concurrent ticks safe.

import { pgUrl } from "./tide-pg-url.js";
import { GoalLoopError } from "./goal-loop.js";

export const GOAL_LOOP_TABLE = "goal_loops";
export const GOAL_LOOP_ROUND_TABLE = "goal_rounds";
export const GOAL_NODE_QUARANTINE_TABLE = "goal_node_quarantines";
// Two-int4 advisory-lock namespace for goal continuation (serializes
// `facet goal continue` across processes sharing the same PG database).
export const GOAL_ADVISORY_LOCK_NAMESPACE = 7101;

export const GOAL_LOOP_DDL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS ${GOAL_LOOP_TABLE} (
    goal_id       VARCHAR(80) PRIMARY KEY,
    schema        VARCHAR(32) NOT NULL,
    space         VARCHAR(64) NOT NULL,
    status        VARCHAR(16) NOT NULL CHECK (status IN ('active', 'paused', 'completed', 'archived')),
    contract      JSONB NOT NULL,
    pause_reason  TEXT,
    decision      JSONB,
    created_at    BIGINT NOT NULL,
    updated_at    BIGINT NOT NULL,
    completed_at  BIGINT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_goal_loops_space_status ON ${GOAL_LOOP_TABLE} (space, status)`,
  `CREATE TABLE IF NOT EXISTS ${GOAL_LOOP_ROUND_TABLE} (
    round_id       VARCHAR(160) PRIMARY KEY,
    goal_id        VARCHAR(80) NOT NULL REFERENCES ${GOAL_LOOP_TABLE}(goal_id) ON DELETE CASCADE,
    round_number   INTEGER NOT NULL,
    candidate_id   VARCHAR(120) NOT NULL,
    candidate      JSONB NOT NULL,
    status         VARCHAR(24) NOT NULL CHECK (status IN ('local_converging', 'ci_pending', 'deploy_pending', 'verified', 'paused', 'abandoned', 'cancelled')),
    local_attempts INTEGER NOT NULL DEFAULT 1,
    ci_retries     INTEGER NOT NULL DEFAULT 0,
    pause_reason   TEXT,
    events         JSONB NOT NULL DEFAULT '[]',
    execution      JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at     BIGINT NOT NULL,
    updated_at     BIGINT NOT NULL,
    finished_at    BIGINT
  )`,
  // Additive migration for goal_rounds rows created before execution metadata
  // existed (shared facet DB may already hold the v1 table).
  `ALTER TABLE ${GOAL_LOOP_ROUND_TABLE} ADD COLUMN IF NOT EXISTS execution JSONB NOT NULL DEFAULT '{}'::jsonb`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_goal_rounds_number ON ${GOAL_LOOP_ROUND_TABLE} (goal_id, round_number)`,
  // Existing databases created before L4 carry the 6-value status check.
  `ALTER TABLE ${GOAL_LOOP_ROUND_TABLE} DROP CONSTRAINT IF EXISTS goal_rounds_status_check`,
  `ALTER TABLE ${GOAL_LOOP_ROUND_TABLE} ADD CONSTRAINT goal_rounds_status_check CHECK (status IN ('local_converging', 'ci_pending', 'deploy_pending', 'verified', 'paused', 'abandoned', 'cancelled'))`,
  // Parallel goals may keep several rounds open at once, so this is a plain
  // index now; the old partial UNIQUE index (one open round per goal) is dropped
  // below. Round-number uniqueness still guards against double-starting.
  `DROP INDEX IF EXISTS idx_goal_rounds_one_open`,
  `DROP INDEX IF EXISTS idx_goal_rounds_open`,
  `CREATE INDEX IF NOT EXISTS idx_goal_rounds_open ON ${GOAL_LOOP_ROUND_TABLE} (goal_id) WHERE status IN ('local_converging', 'ci_pending', 'deploy_pending')`,
  `CREATE INDEX IF NOT EXISTS idx_goal_rounds_goal ON ${GOAL_LOOP_ROUND_TABLE} (goal_id, round_number)`,
  // Retiring an obsolete goal (its pinned machine is gone, or it was an
  // operator dead end) must not destroy the evidence row: `archived` keeps the
  // goal and its rounds readable while taking it out of the live ledger.
  // Existing databases still carry the original 3-value check constraint.
  `ALTER TABLE ${GOAL_LOOP_TABLE} DROP CONSTRAINT IF EXISTS goal_loops_status_check`,
  `ALTER TABLE ${GOAL_LOOP_TABLE} ADD CONSTRAINT goal_loops_status_check CHECK (status IN ('active', 'paused', 'completed', 'archived'))`,
  // Node health ledger: a machine whose harness could not even open a session is
  // parked for a cooldown so later goals stop starting on it. Shared across goals
  // on purpose — one sick host poisons every goal that rotates onto it.
  `CREATE TABLE IF NOT EXISTS ${GOAL_NODE_QUARANTINE_TABLE} (
    node_id           VARCHAR(120) PRIMARY KEY,
    quarantined_until BIGINT NOT NULL,
    failures          INTEGER NOT NULL DEFAULT 1,
    reason            TEXT,
    updated_at        BIGINT NOT NULL
  )`,
]);

function nonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

/**
 * Resolve the PG URL for Goal Loop state.
 * Priority: explicit option > FACET_GOAL_DATABASE_URL / FACET_GOAL_PG_URL >
 * FACET_PG_URI/FACET_PG_URL (the facet process's own role/database) >
 * the shared ledger PG URL (TIDE_PG_* / ~/.facet/tide-pg.env), with database
 * `facet` (FACET_GOAL_PG_DATABASE overrides). Returns null if none configured.
 *
 * Why prefer FACET_PG_URI: when Facet runs in production, both FACET_PG_URI
 * (role=facet, db=facet) and TIDE_PG_URI (role=tide, db=tide) are injected.
 * Reusing TIDE_PG_URI's credentials while forcing the database to `facet`
 * asks role=tide to connect to db=facet, which PostgreSQL rejects with
 * "permission denied for database facet".
 */
export function resolveGoalLoopPgUrl({ url = null, env = process.env } = {}) {
  return resolveGoalLoopPgLedger({ url, env }).url;
}

/**
 * Same resolution as resolveGoalLoopPgUrl, but also reports WHERE the target
 * came from. `facet goal` surfaces this so an operator can never mistake an
 * empty ledger for "no goals": a stale FACET_PG_URI (e.g. a retired tunnel
 * kept in ~/.facet/core-env.json) reads a different database and silently
 * shows nothing, and the source label is what makes that visible.
 */
export function resolveGoalLoopPgLedger({ url = null, env = process.env } = {}) {
  if (nonEmptyString(url)) return { url: url.trim(), source: "option:--url" };
  if (nonEmptyString(env?.FACET_GOAL_DATABASE_URL)) {
    return { url: env.FACET_GOAL_DATABASE_URL.trim(), source: "env:FACET_GOAL_DATABASE_URL" };
  }
  if (nonEmptyString(env?.FACET_GOAL_PG_URL)) {
    return { url: env.FACET_GOAL_PG_URL.trim(), source: "env:FACET_GOAL_PG_URL" };
  }
  let base = null;
  let source = "none";
  try {
    if (nonEmptyString(env?.FACET_PG_URI)) {
      base = env.FACET_PG_URI.trim();
      source = "env:FACET_PG_URI";
    } else if (nonEmptyString(env?.FACET_PG_URL)) {
      base = env.FACET_PG_URL.trim();
      source = "env:FACET_PG_URL";
    } else {
      const tideEnvKeys = ["TIDE_PG_URI", "TIDE_PG_URL", "TIDE_PG_HOST", "TIDE_PG_DATABASE", "TIDE_PG_PORT", "TIDE_PG_USER"];
      source = tideEnvKeys.some((key) => nonEmptyString(env?.[key]))
        ? "env:TIDE_PG_*"
        : "file:~/.facet/tide-pg.env";
      base = pgUrl(env);
    }
  } catch {
    base = null;
  }
  if (!base) return { url: null, source: "none" };
  try {
    const u = new URL(base);
    const database = nonEmptyString(env?.FACET_GOAL_PG_DATABASE) ? env.FACET_GOAL_PG_DATABASE.trim() : "facet";
    u.pathname = "/" + encodeURIComponent(database);
    return { url: u.toString(), source };
  } catch {
    return { url: null, source: "none" };
  }
}

/** Credential-free description of a ledger target, safe to print. */
export function describeGoalLedger(url) {
  if (!nonEmptyString(url)) return null;
  try {
    const u = new URL(url);
    return {
      host: u.hostname,
      port: u.port ? Number(u.port) : 5432,
      database: decodeURIComponent(u.pathname.replace(/^\//, "")),
    };
  } catch {
    return null;
  }
}

function parseJson(value, fallback) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return fallback;
    }
  }
  return value;
}

function decodeGoalRow(row) {
  if (!row) return null;
  return {
    schema: row.schema,
    goalId: row.goal_id,
    space: row.space,
    status: row.status,
    contract: parseJson(row.contract, null),
    pauseReason: row.pause_reason ?? null,
    decision: parseJson(row.decision, null),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    completedAt: row.completed_at == null ? null : Number(row.completed_at),
  };
}

function decodeRoundRow(row) {
  if (!row) return null;
  return {
    schema: "goal-loop-round/1",
    roundId: row.round_id,
    goalId: row.goal_id,
    roundNumber: Number(row.round_number),
    candidateId: row.candidate_id,
    candidate: parseJson(row.candidate, null),
    status: row.status,
    localAttempts: Number(row.local_attempts),
    ciRetries: Number(row.ci_retries),
    pauseReason: row.pause_reason ?? null,
    events: parseJson(row.events, []),
    execution: parseJson(row.execution, {}),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    finishedAt: row.finished_at == null ? null : Number(row.finished_at),
  };
}

function isUniqueViolation(err) {
  return err?.code === "23505" || /duplicate key|unique constraint/i.test(String(err?.message ?? ""));
}

/**
 * Open a Goal Loop store. Tests may inject `query: async (sql, params) => ({ rows })`.
 * Without injection a private pg Pool is created and owned by this store
 * (call close() when done).
 */
function rowToQuarantine(row) {
  if (!row) return null;
  return {
    nodeId: row.node_id,
    quarantinedUntil: Number(row.quarantined_until),
    failures: Number(row.failures ?? 0),
    reason: row.reason ?? null,
    updatedAt: Number(row.updated_at),
  };
}

export function createGoalLoopStore({ url = null, env = process.env, query = null, pool = null } = {}) {
  const configuredConnectTimeout = Number(env?.FACET_NARRATIVE_CONNECT_TIMEOUT_MS ?? env?.TIDE_PG_CONNECT_TIMEOUT_MS);
  const connectionTimeoutMillis = Number.isFinite(configuredConnectTimeout) && configuredConnectTimeout >= 1000
    ? Math.trunc(configuredConnectTimeout)
    : 15_000;
  let ownPool = null;
  let runQuery = query;
  if (!runQuery) {
    const resolved = resolveGoalLoopPgUrl({ url, env });
    if (!resolved) {
      throw new GoalLoopError(
        "GOAL_LOOP_PG_REQUIRED",
        "Goal Loop 需要 PostgreSQL（共享 5432 实例）：请设置 FACET_GOAL_DATABASE_URL，或配置 TIDE_PG_* / ~/.facet/tide-pg.env",
      );
    }
    runQuery = async (sql, params) => {
      if (!ownPool) {
        const { default: pg } = await import("pg");
        ownPool = pool ?? new pg.Pool({
          connectionString: resolved,
          max: 4,
          idleTimeoutMillis: 30_000,
          connectionTimeoutMillis,
          keepAlive: true,
        });
      }
      return ownPool.query(sql, params);
    };
  }

  let schemaReady = null;

  async function ensureSchema() {
    if (!schemaReady) {
      schemaReady = (async () => {
        for (const ddl of GOAL_LOOP_DDL) await runQuery(ddl, []);
      })().catch((err) => {
        schemaReady = null;
        throw err;
      });
    }
    return schemaReady;
  }

  async function insertGoal(goal) {
    await ensureSchema();
    const res = await runQuery(
      `INSERT INTO ${GOAL_LOOP_TABLE}
        (goal_id, schema, space, status, contract, pause_reason, decision, created_at, updated_at, completed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (goal_id) DO NOTHING
       RETURNING *`,
      [
        goal.goalId,
        goal.schema,
        goal.space,
        goal.status,
        JSON.stringify(goal.contract),
        goal.pauseReason ?? null,
        goal.decision == null ? null : JSON.stringify(goal.decision),
        goal.createdAt,
        goal.updatedAt,
        goal.completedAt ?? null,
      ],
    );
    const row = res?.rows?.[0];
    if (!row) throw new GoalLoopError("GOAL_ALREADY_EXISTS", `goal 已存在：${goal.goalId}`, { goalId: goal.goalId });
    return decodeGoalRow(row);
  }

  async function saveGoal(goal) {
    await ensureSchema();
    const res = await runQuery(
      `UPDATE ${GOAL_LOOP_TABLE}
       SET status = $2, contract = $3, pause_reason = $4, decision = $5,
           updated_at = $6, completed_at = $7
       WHERE goal_id = $1
       RETURNING *`,
      [
        goal.goalId,
        goal.status,
        JSON.stringify(goal.contract),
        goal.pauseReason ?? null,
        goal.decision == null ? null : JSON.stringify(goal.decision),
        goal.updatedAt,
        goal.completedAt ?? null,
      ],
    );
    const row = res?.rows?.[0];
    if (!row) throw new GoalLoopError("GOAL_NOT_FOUND", `goal 不存在：${goal.goalId}`, { goalId: goal.goalId });
    return decodeGoalRow(row);
  }

  async function getGoal(goalId) {
    await ensureSchema();
    const res = await runQuery(`SELECT * FROM ${GOAL_LOOP_TABLE} WHERE goal_id = $1`, [String(goalId)]);
    return decodeGoalRow(res?.rows?.[0] ?? null);
  }

  async function listGoals({ space = null, status = null, includeArchived = false } = {}) {
    await ensureSchema();
    const where = [];
    const params = [];
    if (nonEmptyString(space)) {
      params.push(space.trim());
      where.push(`space = $${params.length}`);
    }
    if (nonEmptyString(status)) {
      params.push(status.trim());
      where.push(`status = $${params.length}`);
    } else if (!includeArchived) {
      where.push(`status <> 'archived'`);
    }
    const sql = `SELECT * FROM ${GOAL_LOOP_TABLE}${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY updated_at DESC, goal_id ASC`;
    const res = await runQuery(sql, params);
    return (res?.rows ?? []).map(decodeGoalRow);
  }

  async function deleteGoal(goalId) {
    await ensureSchema();
    const res = await runQuery(`DELETE FROM ${GOAL_LOOP_TABLE} WHERE goal_id = $1 RETURNING goal_id`, [String(goalId)]);
    return Boolean(res?.rows?.[0]);
  }

  async function insertRound(round) {
    await ensureSchema();
    try {
      const res = await runQuery(
        `INSERT INTO ${GOAL_LOOP_ROUND_TABLE}
          (round_id, goal_id, round_number, candidate_id, candidate, status,
           local_attempts, ci_retries, pause_reason, events, execution, created_at, updated_at, finished_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         RETURNING *`,
        [
          round.roundId,
          round.goalId,
          round.roundNumber,
          round.candidateId,
          JSON.stringify(round.candidate),
          round.status,
          round.localAttempts,
          round.ciRetries,
          round.pauseReason ?? null,
          JSON.stringify(round.events ?? []),
          JSON.stringify(round.execution ?? {}),
          round.createdAt,
          round.updatedAt,
          round.finishedAt ?? null,
        ],
      );
      return decodeRoundRow(res?.rows?.[0] ?? null);
    } catch (err) {
      if (isUniqueViolation(err)) {
        // Same round number already exists — another tick won the race for this
        // slot. Parallel goals may still have other rounds open; the caller
        // re-reads and waits instead of double-starting.
        throw new GoalLoopError("GOAL_ROUND_OPEN_CONFLICT", `goal ${round.goalId} 的 round ${round.roundNumber} 已被占用（并发开轮冲突）`, { goalId: round.goalId, roundNumber: round.roundNumber });
      }
      throw err;
    }
  }

  async function saveRound(round, { expectedStatus = null } = {}) {
    await ensureSchema();
    const params = [
      round.roundId,
      round.status,
      round.localAttempts,
      round.ciRetries,
      round.pauseReason ?? null,
      JSON.stringify(round.events ?? []),
      round.updatedAt,
      round.finishedAt ?? null,
      JSON.stringify(round.execution ?? {}),
    ];
    let sql = `UPDATE ${GOAL_LOOP_ROUND_TABLE}
      SET status = $2, local_attempts = $3, ci_retries = $4, pause_reason = $5,
          events = $6, updated_at = $7, finished_at = $8, execution = $9
      WHERE round_id = $1`;
    if (expectedStatus) {
      params.push(expectedStatus);
      sql += ` AND status = $${params.length}`;
    }
    sql += " RETURNING *";
    const res = await runQuery(sql, params);
    const row = res?.rows?.[0];
    if (!row) {
      throw new GoalLoopError(
        expectedStatus ? "GOAL_ROUND_CONFLICT" : "GOAL_ROUND_NOT_FOUND",
        expectedStatus ? `round ${round.roundId} 状态已变化（期望 ${expectedStatus}）` : `round 不存在：${round.roundId}`,
        { roundId: round.roundId, expectedStatus },
      );
    }
    return decodeRoundRow(row);
  }

  async function getRound(roundId) {
    await ensureSchema();
    const res = await runQuery(`SELECT * FROM ${GOAL_LOOP_ROUND_TABLE} WHERE round_id = $1`, [String(roundId)]);
    return decodeRoundRow(res?.rows?.[0] ?? null);
  }

  async function listRounds(goalId) {
    await ensureSchema();
    const res = await runQuery(
      `SELECT * FROM ${GOAL_LOOP_ROUND_TABLE} WHERE goal_id = $1 ORDER BY round_number ASC`,
      [String(goalId)],
    );
    return (res?.rows ?? []).map(decodeRoundRow);
  }

  /**
   * Run `fn` while holding a session-level PG advisory lock for `key`.
   * Returns `{ locked: true, value }` or `{ locked: false }` when another
   * process holds the same key. Uses a dedicated pooled client so the lock
   * spans the whole async callback (ACP turn, local/CI verification, etc.).
   * Injected-query test stores without a real pool degrade to a no-op.
   */
  async function quarantineNode({ nodeId, until, reason = null, now = Date.now } = {}) {
    await ensureSchema();
    const id = String(nodeId ?? "").trim();
    if (!id) throw new GoalLoopError("GOAL_NODE_INVALID", "quarantineNode 需要 nodeId");
    const untilMs = Number(until);
    if (!Number.isFinite(untilMs)) throw new GoalLoopError("GOAL_NODE_INVALID", "quarantineNode 需要 until（毫秒时间戳）");
    const ms = typeof now === "function" ? now() : Number(now);
    const res = await runQuery(
      `INSERT INTO ${GOAL_NODE_QUARANTINE_TABLE} (node_id, quarantined_until, failures, reason, updated_at)
       VALUES ($1,$2,1,$3,$4)
       ON CONFLICT (node_id) DO UPDATE SET
         quarantined_until = GREATEST(${GOAL_NODE_QUARANTINE_TABLE}.quarantined_until, EXCLUDED.quarantined_until),
         failures = ${GOAL_NODE_QUARANTINE_TABLE}.failures + 1,
         reason = COALESCE(EXCLUDED.reason, ${GOAL_NODE_QUARANTINE_TABLE}.reason),
         updated_at = EXCLUDED.updated_at
       RETURNING *`,
      [id, Math.floor(untilMs), reason, ms],
    );
    return rowToQuarantine(res.rows[0]);
  }

  async function listNodeQuarantines({ now = Date.now } = {}) {
    await ensureSchema();
    const ms = typeof now === "function" ? now() : Number(now);
    const res = await runQuery(
      `SELECT * FROM ${GOAL_NODE_QUARANTINE_TABLE} WHERE quarantined_until > $1 ORDER BY node_id`,
      [ms],
    );
    return res.rows.map(rowToQuarantine);
  }

  async function clearNodeQuarantine(nodeId) {
    await ensureSchema();
    const id = String(nodeId ?? "").trim();
    if (!id) return 0;
    const res = await runQuery(`DELETE FROM ${GOAL_NODE_QUARANTINE_TABLE} WHERE node_id = $1`, [id]);
    return res.rowCount ?? 0;
  }

  async function withAdvisoryLock(key, fn) {
    if (typeof fn !== "function") throw new TypeError("withAdvisoryLock requires a function");
    await ensureSchema();
    if (!ownPool) {
      return { locked: true, injected: true, value: await fn() };
    }
    const client = await ownPool.connect();
    try {
      const res = await client.query(
        "SELECT pg_try_advisory_lock($1, hashtext($2)) AS locked",
        [GOAL_ADVISORY_LOCK_NAMESPACE, String(key)],
      );
      const locked = Boolean(res?.rows?.[0]?.locked);
      if (!locked) return { locked: false };
      try {
        return { locked: true, value: await fn() };
      } finally {
        try {
          await client.query(
            "SELECT pg_advisory_unlock($1, hashtext($2))",
            [GOAL_ADVISORY_LOCK_NAMESPACE, String(key)],
          );
        } catch {
          // Connection release closes the session and drops the lock anyway.
        }
      }
    } finally {
      client.release();
    }
  }

  async function close() {
    if (ownPool) {
      await ownPool.end();
      ownPool = null;
    }
  }

  return {
    ensureSchema,
    insertGoal,
    saveGoal,
    getGoal,
    listGoals,
    deleteGoal,
    insertRound,
    saveRound,
    getRound,
    listRounds,
    quarantineNode,
    listNodeQuarantines,
    clearNodeQuarantine,
    withAdvisoryLock,
    close,
  };
}