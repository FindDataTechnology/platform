// ── Tide SQLite 快照 → PG 台账缺行回填（单 change）──────────────────────────
//
// 背景（2026-12-25 实测）：sqlite→PG 切换时有个别 wave 的 task_ledger /
// task_events 没进 PG，只留了 wave_ledger 与 wave_reviews 行。最典型的是
// `memory-bitemporal-links`（fd-memory）：PG 有它的 1 行 wave_reviews(pass)，
// 但 6 个 task_ledger 行与 97 条 task_events（含 3.1 的 task.gate pass）为 0 →
// 蓝图判词 `fd-memory::memory-bitemporal-links` 只有 review pass、gate=unknown，
// 挂它的两条永忆故事（us-ym-temporal-truth / us-ym-links-network）永远 ready。
//
// 这里只做「补齐缺失行」：源是冻结的 sqlite 快照（只读），目标是活的 PG 台账。
//   - 只在 task_id 在 PG 不存在时插入该 task 的 ledger 行；
//   - 只搬这些「新插入 task」的 task_events（id 重发，PG 序列随后自增）；
//   - 目标 wave 不在 PG wave_ledger → 跳过该 task（不造 wave 行）；
//   - 幂等：再跑一次 missing=0，不插任何行。
// 纯计划逻辑在本文件（单测不连 PG / sqlite），I/O 在 scripts/tide-pg-backfill.mjs。

/** 从 sqlite task_ledger 搬到 PG 的列（PG 的 id 类列由 PG 自己发）。 */
export const TASK_LEDGER_COPY_COLUMNS = Object.freeze([
  "task_id", "wave_id", "cluster_id", "change_id", "repo", "base_sha", "branch",
  "file_whitelist", "acceptance", "deliverable", "status", "attempt", "priority",
  "evidence_ref", "lease_owner", "lease_expires_at", "heartbeat_at", "assign_to",
  "assign_reason", "card", "created_at", "updated_at", "waiting_reason",
  "waiting_since", "kind", "needs",
]);

/** 从 sqlite task_events 搬到 PG 的列（id 由 PG 序列发）。 */
export const TASK_EVENT_COPY_COLUMNS = Object.freeze(["task_id", "attempt", "kind", "detail", "at"]);

const JSON_COLUMNS = new Set(["file_whitelist", "acceptance", "evidence_ref", "card", "needs"]);
const REQUIRED_TEXT = ["task_id", "wave_id", "repo", "base_sha", "branch"];
// PG 里 NOT NULL 且带默认值的列：sqlite 为 NULL 时按 PG 默认值补，不写 null 撞约束。
const NOT_NULL_DEFAULTS = Object.freeze({
  file_whitelist: "[]",
  acceptance: "[]",
  deliverable: "required",
  status: "queued",
  attempt: 0,
  priority: 0,
  card: "{}",
  kind: "implement",
  needs: "[]",
});

/** sqlite 的 json 列是 TEXT；PG 目标列是 jsonb。返回 {ok, value}。 */
function jsonbValue(value, fallback) {
  if (value === null || value === undefined) return { ok: true, value: fallback };
  if (typeof value === "string") {
    const s = value.trim();
    if (!s) return { ok: true, value: fallback };
    try {
      JSON.parse(s);
      return { ok: true, value: s };
    } catch {
      return { ok: false, value: null };
    }
  }
  return { ok: true, value: JSON.stringify(value) };
}

function jsNumber(value, fallback = null) {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Normalize one sqlite task_ledger row into a PG-insertable row.
 * @returns {{ok: true, row: object} | {ok: false, reason: string}}
 */
export function normalizeTaskRowForPg(row) {
  if (!row || typeof row !== "object") return { ok: false, reason: "not_a_row" };
  for (const col of REQUIRED_TEXT) {
    if (typeof row[col] !== "string" || !row[col].trim()) return { ok: false, reason: `missing_required:${col}` };
  }
  const out = {};
  for (const col of TASK_LEDGER_COPY_COLUMNS) {
    const raw = row[col];
    if (JSON_COLUMNS.has(col)) {
      const fallback = NOT_NULL_DEFAULTS[col];
      if (col === "evidence_ref") {
        // nullable jsonb: null stays null
        const j = jsonbValue(raw, null);
        if (!j.ok) return { ok: false, reason: `invalid_json:${col}` };
        out[col] = j.value;
        continue;
      }
      const j = jsonbValue(raw, fallback);
      if (!j.ok) return { ok: false, reason: `invalid_json:${col}` };
      out[col] = j.value;
      continue;
    }
    if (col in NOT_NULL_DEFAULTS && (raw === null || raw === undefined)) {
      out[col] = NOT_NULL_DEFAULTS[col];
      continue;
    }
    if (col === "attempt" || col === "priority") {
      out[col] = jsNumber(raw, NOT_NULL_DEFAULTS[col]);
      continue;
    }
    if (col === "lease_expires_at" || col === "heartbeat_at" || col === "created_at" || col === "updated_at" || col === "waiting_since") {
      out[col] = jsNumber(raw, null);
      if (col === "created_at" || col === "updated_at") {
        if (out[col] === null) return { ok: false, reason: `missing_required:${col}` };
      }
      continue;
    }
    out[col] = raw === undefined ? null : raw;
  }
  return { ok: true, row: out };
}

/** Normalize one sqlite task_events row into a PG-insertable row. */
export function normalizeEventRowForPg(row) {
  if (!row || typeof row !== "object") return { ok: false, reason: "not_a_row" };
  if (typeof row.task_id !== "string" || !row.task_id.trim()) return { ok: false, reason: "missing_required:task_id" };
  if (typeof row.kind !== "string" || !row.kind.trim()) return { ok: false, reason: "missing_required:kind" };
  const at = jsNumber(row.at, null);
  if (at === null) return { ok: false, reason: "missing_required:at" };
  const j = jsonbValue(row.detail, "{}");
  if (!j.ok) return { ok: false, reason: "invalid_json:detail" };
  return {
    ok: true,
    row: {
      task_id: row.task_id,
      attempt: jsNumber(row.attempt, null),
      kind: row.kind,
      detail: j.value,
      at,
      // 只用于排序（sqlite 原 id），不进 PG。
      _srcId: jsNumber(row.id, 0) ?? 0,
    },
  };
}

/** 从 sqlite wave_ledger 搬到 PG 的列。 */
export const WAVE_LEDGER_COPY_COLUMNS = Object.freeze([
  "wave_id", "started_at", "capacity", "wip_limit", "status", "escalation_config",
  "closed_at", "created_at", "updated_at", "fleet_id", "change_id", "change_ids",
]);

/** 从 sqlite task_claims 搬到 PG 的列（id 沿用 sqlite 值：PG 序列已高于快照最大值）。 */
export const TASK_CLAIM_COPY_COLUMNS = Object.freeze([
  "id", "task_id", "attempt", "agent", "role", "workbench_ref", "workbench_holder",
  "turn_ref", "status", "started_at", "heartbeat_at", "lease_expires_at", "closed_at",
  "close_reason", "flotilla_session", "flotilla_acp_session",
]);

const WAVE_NOT_NULL_DEFAULTS = Object.freeze({ status: "open", escalation_config: "{}", change_ids: "[]" });
const CLAIM_NOT_NULL_DEFAULTS = Object.freeze({ role: "worker", status: "active", attempt: 0 });

/** Normalize one sqlite wave_ledger row into a PG-insertable row. */
export function normalizeWaveRowForPg(row) {
  if (!row || typeof row !== "object") return { ok: false, reason: "not_a_row" };
  if (typeof row.wave_id !== "string" || !row.wave_id.trim()) return { ok: false, reason: "missing_required:wave_id" };
  const out = {};
  for (const col of WAVE_LEDGER_COPY_COLUMNS) {
    const raw = row[col];
    if (col === "escalation_config" || col === "change_ids") {
      const j = jsonbValue(raw, WAVE_NOT_NULL_DEFAULTS[col]);
      if (!j.ok) return { ok: false, reason: `invalid_json:${col}` };
      out[col] = j.value;
      continue;
    }
    if (col === "status") { out[col] = typeof raw === "string" && raw.trim() ? raw : WAVE_NOT_NULL_DEFAULTS.status; continue; }
    if (col === "started_at" || col === "created_at" || col === "updated_at" || col === "capacity" || col === "wip_limit") {
      const n = jsNumber(raw, null);
      if (n === null) return { ok: false, reason: `missing_required:${col}` };
      out[col] = n;
      continue;
    }
    if (col === "closed_at") { out[col] = jsNumber(raw, null); continue; }
    out[col] = raw === undefined ? null : raw;
  }
  return { ok: true, row: out };
}

/** Normalize one sqlite task_claims row into a PG-insertable row. */
export function normalizeClaimRowForPg(row) {
  if (!row || typeof row !== "object") return { ok: false, reason: "not_a_row" };
  const id = jsNumber(row.id, null);
  if (id === null) return { ok: false, reason: "missing_required:id" };
  if (typeof row.task_id !== "string" || !row.task_id.trim()) return { ok: false, reason: "missing_required:task_id" };
  if (typeof row.agent !== "string" || !row.agent.trim()) return { ok: false, reason: "missing_required:agent" };
  const startedAt = jsNumber(row.started_at, null);
  const leaseExpiresAt = jsNumber(row.lease_expires_at, null);
  if (startedAt === null) return { ok: false, reason: "missing_required:started_at" };
  if (leaseExpiresAt === null) return { ok: false, reason: "missing_required:lease_expires_at" };
  const out = {};
  for (const col of TASK_CLAIM_COPY_COLUMNS) {
    const raw = row[col];
    if (col === "id") { out[col] = id; continue; }
    if (col === "attempt") { out[col] = jsNumber(raw, CLAIM_NOT_NULL_DEFAULTS.attempt); continue; }
    if (col === "started_at") { out[col] = startedAt; continue; }
    if (col === "lease_expires_at") { out[col] = leaseExpiresAt; continue; }
    if (col === "heartbeat_at" || col === "closed_at") { out[col] = jsNumber(raw, null); continue; }
    if (col === "role" || col === "status") { out[col] = typeof raw === "string" && raw.trim() ? raw : CLAIM_NOT_NULL_DEFAULTS[col]; continue; }
    out[col] = raw === undefined ? null : raw;
  }
  return { ok: true, row: out };
}

/**
 * Full-ledger plan（sqlite 快照 → PG 缺行）：wave_ledger → task_ledger → task_events → task_claims。
 * Insert order matters（FK）：waves 先入，随后 tasks（含原先 wave 缺失的），events 与 claims 依赖 task 行。
 *
 * @param {object} opts
 * @param {"all"|"change"} [opts.scope]
 * @param {string|null} [opts.changeId]
 * @param {object[]} [opts.sqliteWaves]
 * @param {object[]} [opts.sqliteTasks]
 * @param {object[]} [opts.sqliteEvents]
 * @param {object[]} [opts.sqliteClaims]
 * @param {string[]} [opts.pgWaveIds]
 * @param {string[]} [opts.pgTaskIds]
 * @param {(string|number)[]} [opts.pgClaimIds]
 */
export function planLedgerBackfill({
  scope = "all",
  changeId = null,
  sqliteWaves = [],
  sqliteTasks = [],
  sqliteEvents = [],
  sqliteClaims = [],
  pgWaveIds = [],
  pgTaskIds = [],
  pgClaimIds = [],
} = {}) {
  const pgWaveSet = new Set(pgWaveIds);
  const pgTaskSet = new Set(pgTaskIds);
  const pgClaimSet = new Set((Array.isArray(pgClaimIds) ? pgClaimIds : []).map((v) => String(v)));
  const skipped = [];

  // 1) waves
  const waves = [];
  let wavesAlreadyInPg = 0;
  const srcWaves = Array.isArray(sqliteWaves) ? sqliteWaves : [];
  for (const raw of srcWaves) {
    const waveId = typeof raw?.wave_id === "string" ? raw.wave_id : "";
    if (!waveId) { skipped.push({ waveId: null, reason: "wave:missing_required:wave_id" }); continue; }
    if (pgWaveSet.has(waveId)) { wavesAlreadyInPg += 1; continue; }
    const norm = normalizeWaveRowForPg(raw);
    if (!norm.ok) { skipped.push({ waveId, reason: `wave:${norm.reason}` }); continue; }
    waves.push(norm.row);
  }
  const effectiveWaves = new Set([...pgWaveSet, ...waves.map((w) => w.wave_id)]);

  // 2) tasks
  const tasks = [];
  let tasksAlreadyInPg = 0;
  const srcTasks = Array.isArray(sqliteTasks) ? sqliteTasks : [];
  for (const raw of srcTasks) {
    const taskId = typeof raw?.task_id === "string" ? raw.task_id : "";
    if (!taskId) { skipped.push({ taskId: null, reason: "missing_required:task_id" }); continue; }
    if (pgTaskSet.has(taskId)) { tasksAlreadyInPg += 1; continue; }
    if (!effectiveWaves.has(raw.wave_id)) { skipped.push({ taskId, waveId: raw.wave_id ?? null, reason: "wave_not_in_pg" }); continue; }
    const norm = normalizeTaskRowForPg(raw);
    if (!norm.ok) { skipped.push({ taskId, reason: norm.reason }); continue; }
    tasks.push(norm.row);
  }
  const effectiveTasks = new Set([...pgTaskSet, ...tasks.map((t) => t.task_id)]);

  // 3) events for newly inserted tasks only
  const insertIds = new Set(tasks.map((t) => t.task_id));
  const events = [];
  let eventsForExistingTasks = 0;
  for (const raw of Array.isArray(sqliteEvents) ? sqliteEvents : []) {
    if (!raw || typeof raw !== "object") continue;
    if (!insertIds.has(raw.task_id)) { if (effectiveTasks.has(raw.task_id)) eventsForExistingTasks += 1; continue; }
    const norm = normalizeEventRowForPg(raw);
    if (!norm.ok) { skipped.push({ taskId: raw.task_id ?? null, reason: `event:${norm.reason}` }); continue; }
    events.push(norm.row);
  }
  events.sort((a, b) => a.at - b.at || (a._srcId ?? 0) - (b._srcId ?? 0));

  // 4) claims (closed historical rows only in practice; FK -> task_ledger)
  const claims = [];
  let claimsAlreadyInPg = 0;
  const srcClaims = Array.isArray(sqliteClaims) ? sqliteClaims : [];
  for (const raw of srcClaims) {
    if (!raw || typeof raw !== "object") continue;
    if (pgClaimSet.has(String(raw.id))) { claimsAlreadyInPg += 1; continue; }
    if (!effectiveTasks.has(raw.task_id)) { skipped.push({ claimId: raw.id ?? null, taskId: raw.task_id ?? null, reason: "task_not_in_pg" }); continue; }
    const norm = normalizeClaimRowForPg(raw);
    if (!norm.ok) { skipped.push({ claimId: raw.id ?? null, reason: `claim:${norm.reason}` }); continue; }
    claims.push(norm.row);
  }
  claims.sort((a, b) => a.id - b.id);

  return {
    scope,
    changeId,
    waves,
    tasks,
    events,
    claims,
    skipped,
    counts: {
      sqliteWaves: srcWaves.length,
      wavesAlreadyInPg,
      wavesToInsert: waves.length,
      sqliteTasks: srcTasks.length,
      tasksAlreadyInPg,
      tasksToInsert: tasks.length,
      eventsToInsert: events.length,
      eventsForExistingTasks,
      sqliteClaims: srcClaims.length,
      claimsAlreadyInPg,
      claimsToInsert: claims.length,
      skipped: skipped.length,
    },
  };
}

/**
 * Pure plan: which sqlite rows must be inserted into PG for one change.
 *
 * @param {object} opts
 * @param {string} opts.changeId
 * @param {object[]} opts.sqliteTasks  rows of sqlite task_ledger WHERE change_id = ?
 * @param {object[]} opts.sqliteEvents rows of sqlite task_events for those tasks
 * @param {string[]} opts.pgTaskIds    task_ids already present in PG (any wave)
 * @param {string[]} opts.pgWaveIds    wave_ids already present in PG wave_ledger
 */
export function planChangeBackfill({ changeId, sqliteTasks = [], sqliteEvents = [], pgTaskIds = [], pgWaveIds = [] } = {}) {
  const pgTaskSet = new Set(pgTaskIds);
  const pgWaveSet = new Set(pgWaveIds);
  const skipped = [];
  const tasks = [];
  let alreadyInPg = 0;
  for (const raw of Array.isArray(sqliteTasks) ? sqliteTasks : []) {
    const taskId = typeof raw?.task_id === "string" ? raw.task_id : "";
    if (!taskId) { skipped.push({ taskId: null, reason: "missing_required:task_id" }); continue; }
    if (pgTaskSet.has(taskId)) { alreadyInPg += 1; continue; }
    if (!pgWaveSet.has(raw.wave_id)) { skipped.push({ taskId, waveId: raw.wave_id ?? null, reason: "wave_not_in_pg" }); continue; }
    const norm = normalizeTaskRowForPg(raw);
    if (!norm.ok) { skipped.push({ taskId, reason: norm.reason }); continue; }
    tasks.push(norm.row);
  }
  const insertIds = new Set(tasks.map((t) => t.task_id));
  const events = [];
  let eventsForExistingTasks = 0;
  for (const raw of Array.isArray(sqliteEvents) ? sqliteEvents : []) {
    if (!raw || typeof raw !== "object") continue;
    if (!insertIds.has(raw.task_id)) { if (pgTaskSet.has(raw.task_id)) eventsForExistingTasks += 1; continue; }
    const norm = normalizeEventRowForPg(raw);
    if (!norm.ok) { skipped.push({ taskId: raw.task_id ?? null, reason: `event:${norm.reason}` }); continue; }
    events.push(norm.row);
  }
  events.sort((a, b) => a.at - b.at || (a._srcId ?? 0) - (b._srcId ?? 0));
  return {
    changeId,
    tasks,
    events,
    skipped,
    counts: {
      sqliteTasks: Array.isArray(sqliteTasks) ? sqliteTasks.length : 0,
      alreadyInPg,
      missing: tasks.length + skipped.filter((s) => s.reason !== "event:invalid_json:detail" && !String(s.reason).startsWith("event:")).length,
      toInsertTasks: tasks.length,
      toInsertEvents: events.length,
      eventsForExistingTasks,
      skipped: skipped.length,
    },
  };
}