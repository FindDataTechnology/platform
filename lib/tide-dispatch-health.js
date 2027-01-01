// FACET dispatch kernel ledger projection for Tide monitoring.
//
// After ADR-0034 the generic dispatch lifecycle lives in FACET
// (`packages/facet-runtime/src/dispatch.js`) and writes its task ledger and
// events through lib/wave-ledger.js. Tide monitoring still owns the operator
// facing health/alerts view, so it reads that ledger here instead of keeping a
// second dispatch state machine.

import { getWaveDb } from "./wave-ledger.js";
import { readWorkNodes } from "./facet-work-nodes.js";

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
    leaseOwner: text(row.lease_owner ?? row.leaseOwner) || null,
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
      `SELECT task_id, wave_id, repo, status, attempt, kind, assign_to, lease_owner, heartbeat_at, lease_expires_at, created_at, updated_at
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

function normalizeNode(raw, now) {
  const nodeId = text(raw?.nodeId ?? raw?.node) || null;
  if (!nodeId) return null;
  const status = text(raw?.status) || "unknown";
  const heartbeatAt = num(raw?.heartbeatAt);
  const staleAfterMs = num(raw?.staleAfterMs);
  return {
    nodeId,
    hostname: text(raw?.hostname) || null,
    os: text(raw?.os) || null,
    arch: text(raw?.arch) || null,
    status,
    online: status === "online",
    unregistered: false,
    harness: text(raw?.harness) || null,
    capabilities: Array.isArray(raw?.capabilities) ? raw.capabilities.map((c) => String(c)) : [],
    projects: Array.isArray(raw?.projects) ? raw.projects.map((p) => String(p)) : [],
    heartbeatAt,
    staleAfterMs,
    heartbeatAgeMs: heartbeatAt !== null ? Math.max(0, now - heartbeatAt) : null,
    tasksTotal: 0,
    activeTasks: 0,
    stalledTasks: 0,
    assignedTasks: 0,
    statusCounts: {},
  };
}

export function buildDispatchHealth({
  available = true,
  error = null,
  tasks = [],
  events = [],
  nodes = null,
  nodesAvailable = Array.isArray(nodes),
  nodesError = null,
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
      nodesAvailable: false,
      nodesError: nodesError ?? null,
      nodesTotal: 0,
      nodesOnline: 0,
      nodesOffline: 0,
      nodesWithWork: 0,
      nodes: [],
      offlineNodesWithWork: [],
    };
  }
  const since = now - Math.max(1, Number(windowMs) || 86_400_000);
  const statusCounts = {};
  const eventKindCounts = {};
  const activeList = [];
  const stalledList = [];
  const nodeMap = new Map();
  if (Array.isArray(nodes)) {
    for (const raw of nodes) {
      const node = normalizeNode(raw, now);
      if (node && !nodeMap.has(node.nodeId)) nodeMap.set(node.nodeId, node);
    }
  }
  const ensureNode = (nodeId) => {
    if (!nodeMap.has(nodeId)) {
      nodeMap.set(nodeId, {
        nodeId,
        hostname: null,
        os: null,
        arch: null,
        status: "unregistered",
        online: false,
        unregistered: true,
        harness: null,
        capabilities: [],
        projects: [],
        heartbeatAt: null,
        staleAfterMs: null,
        heartbeatAgeMs: null,
        tasksTotal: 0,
        activeTasks: 0,
        stalledTasks: 0,
        assignedTasks: 0,
        statusCounts: {},
      });
    }
    return nodeMap.get(nodeId);
  };
  let tasksActive24h = 0;
  let tasksCompleted24h = 0;
  for (const task of Array.isArray(tasks) ? tasks : []) {
    const status = task.status || "unknown";
    statusCounts[status] = (statusCounts[status] ?? 0) + 1;
    const lastTouched = Math.max(task.updatedAt ?? -Infinity, task.createdAt ?? -Infinity);
    if (Number.isFinite(lastTouched) && lastTouched >= since) tasksActive24h += 1;
    const ownerId = text(task.leaseOwner) || text(task.assignTo);
    let nodeEntry = ownerId ? ensureNode(ownerId) : null;
    if (nodeEntry) {
      nodeEntry.tasksTotal += 1;
      nodeEntry.statusCounts[status] = (nodeEntry.statusCounts[status] ?? 0) + 1;
      if (status === "offered" || status === "queued" || status === "ready") {
        if (task.assignTo === ownerId) nodeEntry.assignedTasks += 1;
      }
    }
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
      leaseOwner: task.leaseOwner,
      nodeId: ownerId,
      heartbeatAgeMs,
      updatedAgeMs,
      ageMs,
      leaseExpired,
      stalled,
    };
    activeList.push(item);
    if (stalled) stalledList.push(item);
    if (nodeEntry) {
      nodeEntry.activeTasks += 1;
      if (stalled) nodeEntry.stalledTasks += 1;
    }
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
  const nodeList = [...nodeMap.values()].sort((a, b) => Number(b.online) - Number(a.online) || a.nodeId.localeCompare(b.nodeId));
  const offlineNodesWithWork = nodeList.filter((node) => !node.online && (node.activeTasks > 0 || node.assignedTasks > 0));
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
    nodesAvailable: Boolean(nodesAvailable),
    nodesError: nodesError ?? null,
    nodesTotal: nodeList.length,
    nodesOnline: nodeList.filter((node) => node.online).length,
    nodesOffline: nodeList.filter((node) => !node.online).length,
    nodesWithWork: nodeList.filter((node) => node.activeTasks > 0 || node.assignedTasks > 0).length,
    nodes: nodeList,
    offlineNodesWithWork: offlineNodesWithWork.map((node) => ({
      nodeId: node.nodeId,
      status: node.status,
      activeTasks: node.activeTasks,
      assignedTasks: node.assignedTasks,
      stalledTasks: node.stalledTasks,
      heartbeatAgeMs: node.heartbeatAgeMs,
    })),
  };
}

export function loadDispatchHealth({
  now = Date.now(),
  db = null,
  limit = 1000,
  staleMs = 30 * 60 * 1000,
  windowMs = 24 * 60 * 60 * 1000,
  nodes = undefined,
  env = process.env,
} = {}) {
  const snapshot = readDispatchLedgerSnapshot({ db, now, limit, windowMs });
  let nodeList = Array.isArray(nodes) ? nodes : null;
  let nodesAvailable = Array.isArray(nodes);
  let nodesError = null;
  if (!nodesAvailable && nodes !== false) {
    try {
      nodeList = readWorkNodes({ env, now });
      nodesAvailable = true;
    } catch (err) {
      nodesError = String(err?.message ?? err).slice(0, 300);
      nodeList = [];
      nodesAvailable = false;
    }
  }
  return buildDispatchHealth({ ...snapshot, nodes: nodeList, nodesAvailable, nodesError, now, staleMs, windowMs });
}
