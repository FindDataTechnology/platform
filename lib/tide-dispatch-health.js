// FACET dispatch kernel ledger projection for Tide monitoring.
//
// After ADR-0034 the generic dispatch lifecycle lives in FACET
// (`packages/facet-runtime/src/dispatch.js`) and writes its task ledger and
// events through lib/wave-ledger.js. Tide monitoring still owns the operator
// facing health/alerts view, so it reads that ledger here instead of keeping a
// second dispatch state machine.

import { getWaveDb } from "./wave-ledger.js";

export const DISPATCH_HEALTH_SCHEMA = "tide-dispatch-health/1";

const TERMINAL_STATUSES = new Set([
  "completed", "complete", "done", "landed", "merged", "failed", "failed_final",
  "canceled", "cancelled", "aborted", "rejected", "skipped", "closed",
]);
const PENDING_STATUSES = new Set(["queued", "offered", "pending", "new", "ready", "planned", "blocked", "paused"]);

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function parseDetail(raw) {
  if (raw && typeof raw === "object") return raw;
  if (typeof raw !== "string" || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : { value: parsed };
  } catch {
    return { raw: raw.slice(0, 500) };
  }
}

function mapTaskRow(row = {}) {
  return {
    taskId: text(row.task_id ?? row.taskId) || null,
    waveId: text(row.wave_id ?? row.waveId) || null,
    repo: text(row.repo) || null,
    status: text(row.status) || "unknown",
    attempt: num(row.attempt),
    kind: text(row.kind) || null,
    assignTo: text(row.assign_to ?? row.assignTo) || null,
    heartbeatAt: num(row.heartbeat_at ?? row.heartbeatAt),
    leaseExpiresAt: num(row.lease_expires_at ?? row.leaseExpiresAt),
    createdAt: num(row.created_at ?? row.createdAt),
    updatedAt: num(row.updated_at ?? row.updatedAt),
  };
}

function mapEventRow(row = {}) {
  return {
    id: num(row.id),
    taskId: text(row.task_id ?? row.taskId) || null,
    attempt: num(row.attempt),
    kind: text(row.kind) || "unknown",
    detail: parseDetail(row.detail),
    at: num(row.at),
  };
}

/**
 * Read the latest FACET dispatch ledger rows. Never throws: monitoring must
 * stay available when the ledger database is not configured in a CLI process.
 */
export function readDispatchLedgerSnapshot({ db = null, now = Date.now(), limit = 1000, windowMs = 24 * 60 * 60 * 1000 } = {}) {
  const maxRows = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 10_000) : 1000;
  try {
    const conn = db ?? getWaveDb();
    if (!conn || typeof conn.prepare !== "function") {
      return { available: false, error: { code: "DISPATCH_DB_UNAVAILABLE", message: "ledger connection has no prepare()" }, tasks: [], events: [] };
    }
    const since = now - Math.max(1, Number(windowMs) || 86_400_000);
    const taskRows = conn.prepare(
      `SELECT task_id, wave_id, repo, status, attempt, kind, assign_to, heartbeat_at, lease_expires_at, created_at, updated_at
       FROM task_ledger ORDER BY updated_at DESC LIMIT ${maxRows}`,
    ).all();
    const eventRows = conn.prepare(
      `SELECT id, task_id, attempt, kind, detail, at
       FROM task_events WHERE at >= ${Math.trunc(since)} ORDER BY id DESC LIMIT ${maxRows}`,
    ).all();
    return {
      available: true,
      tasks: (Array.isArray(taskRows) ? taskRows : []).map(mapTaskRow),
      events: (Array.isArray(eventRows) ? eventRows : []).map(mapEventRow),
    };
  } catch (err) {
    return {
      available: false,
      error: { code: text(err?.code) || "DISPATCH_LEDGER_READ_FAILED", message: String(err?.message ?? err).slice(0, 300) },
      tasks: [],
      events: [],
    };
  }
}

export function buildDispatchHealth({
  available = true,
  error = null,
  tasks = [],
  events = [],
  now = Date.now(),
  staleMs = 30 * 60 * 1000,
  windowMs = 24 * 60 * 60 * 1000,
} = {}) {
  if (!available) {
    return {
      schema: DISPATCH_HEALTH_SCHEMA,
      generatedAt: now,
      available: false,
      error: error ?? null,
      tasks: 0,
      activeTasks: 0,
      stalledTasks: 0,
      statusCounts: {},
      tasksActive24h: 0,
      tasksCompleted24h: 0,
      taskEvents24h: 0,
      eventKindCounts: {},
      lastEventAt: null,
      active: [],
      stalled: [],
      recentEvents: [],
      recentErrors: [],
    };
  }
  const since = now - Math.max(1, Number(windowMs) || 86_400_000);
  const statusCounts = {};
  const eventKindCounts = {};
  const activeList = [];
  const stalledList = [];
  let tasksActive24h = 0;
  let tasksCompleted24h = 0;
  for (const task of Array.isArray(tasks) ? tasks : []) {
    const status = task.status || "unknown";
    statusCounts[status] = (statusCounts[status] ?? 0) + 1;
    const lastTouched = Math.max(task.updatedAt ?? -Infinity, task.createdAt ?? -Infinity);
    if (Number.isFinite(lastTouched) && lastTouched >= since) tasksActive24h += 1;
    if (TERMINAL_STATUSES.has(status)) {
      if ((task.updatedAt ?? 0) >= since) tasksCompleted24h += 1;
      continue;
    }
    if (PENDING_STATUSES.has(status)) continue;
    const heartbeatAgeMs = task.heartbeatAt !== null && task.heartbeatAt !== undefined ? Math.max(0, now - task.heartbeatAt) : null;
    const updatedAgeMs = task.updatedAt !== null && task.updatedAt !== undefined ? Math.max(0, now - task.updatedAt) : null;
    const lastProgressAt = Math.max(task.heartbeatAt ?? -Infinity, task.updatedAt ?? -Infinity, task.createdAt ?? -Infinity);
    const ageMs = Number.isFinite(lastProgressAt) ? Math.max(0, now - lastProgressAt) : null;
    const leaseExpired = task.leaseExpiresAt !== null && task.leaseExpiresAt !== undefined && task.leaseExpiresAt < now;
    const stalled = (ageMs !== null && ageMs > staleMs) || leaseExpired;
    const item = {
      taskId: task.taskId,
      waveId: task.waveId,
      repo: task.repo,
      status,
      attempt: task.attempt,
      kind: task.kind,
      assignTo: task.assignTo,
      heartbeatAgeMs,
      updatedAgeMs,
      ageMs,
      leaseExpired,
      stalled,
    };
    activeList.push(item);
    if (stalled) stalledList.push(item);
  }
  const recentEvents = [];
  const recentErrors = [];
  let lastEventAt = null;
  for (const event of Array.isArray(events) ? events : []) {
    const at = num(event.at);
    if (at !== null && at >= since) {
      const kind = text(event.kind) || "unknown";
      eventKindCounts[kind] = (eventKindCounts[kind] ?? 0) + 1;
      if (lastEventAt === null || at > lastEventAt) lastEventAt = at;
    }
    const item = { ...event, at };
    if (recentEvents.length < 20) recentEvents.push(item);
    const kind = text(event.kind).toLowerCase();
    const detailBlob = JSON.stringify(event.detail ?? {});
    if (recentErrors.length < 20 && (/fail|error|block|timeout|conflict|stalled/.test(kind) || /"verdict":"block"|"error":/.test(detailBlob))) {
      recentErrors.push(item);
    }
  }
  return {
    schema: DISPATCH_HEALTH_SCHEMA,
    generatedAt: now,
    available: true,
    error: null,
    tasks: Array.isArray(tasks) ? tasks.length : 0,
    activeTasks: activeList.length,
    stalledTasks: stalledList.length,
    statusCounts,
    tasksActive24h,
    tasksCompleted24h,
    taskEvents24h: Object.values(eventKindCounts).reduce((a, b) => a + b, 0),
    eventKindCounts,
    lastEventAt,
    active: activeList.slice(0, 50),
    stalled: stalledList.slice(0, 50),
    recentEvents,
    recentErrors,
  };
}

export function loadDispatchHealth({ now = Date.now(), db = null, limit = 1000, staleMs = 30 * 60 * 1000, windowMs = 24 * 60 * 60 * 1000 } = {}) {
  const snapshot = readDispatchLedgerSnapshot({ db, now, limit, windowMs });
  return buildDispatchHealth({ ...snapshot, now, staleMs, windowMs });
}
