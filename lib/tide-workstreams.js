// Tide workstreams: concurrent, mode-owned execution streams.
//
// A workstream is a pinned development-mode snapshot bound to a repository
// scope. It is not a Sprint: its strategy decides whether it runs batches
// ("Sprint" for fast-sprint), single-item flows (TDD/BDD), a scoped stream
// (DDD) or exploration rounds (Discovery). Multiple workstreams can be active
// at once and share the global slot pool (TIDE_SLOT_TARGET) / landing lock.
//
// Work-item claims are atomic files under <dispatch>/claims so two parallel
// workstreams cannot plan the same blueprint story/change at the same time.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { loadDevModeSnapshot, summarizeDevMode } from "./development-modes.js";
import { failureInfoOfPacket, listSprintRecords, readSprintRecord, refreshSprintStats, saveSprintRecord, sprintStoreDir } from "./facet-sprint.js";
import { isStagedIncompletePacket } from "./development-gates.js";
import { transitionPacketWorkflow } from "./tide-workflow-state.js";
import { resolveDispatchDir } from "./tide-slot-pool.js";
import { clampConcurrency, resolveSlotTarget } from "./tide-concurrency.js";
import { emitTideEvent } from "./tide-telemetry.js";
import { workstreamEvent } from "./tide-run-events.js";

export const WORKSTREAM_SCHEMA = "tide-workstream/1";
export const CLAIM_SCHEMA = "tide-claim/1";
export const WORKSTREAM_STRATEGIES = ["batch", "per-item", "scope-stream", "exploration-round"];
const ID_RE = /^[a-z][a-z0-9-]{1,63}$/;
const UNFINISHED_PACKET_STATUSES = new Set(["queued", "running", "awaiting_integration"]);
export const RECOVERABLE_PACKET_STATUSES = new Set(["failed", "verify_failed", "merge_conflict", "blocked", "needs_attention", "interrupted"]);
export const AUTO_RECOVERABLE_STATUSES = ["failed", "verify_failed", "merge_conflict", "interrupted"];
export const DEFAULT_RECOVERY_POLICY = Object.freeze({
  enabled: true,
  maxAttempts: 2,
  backoffMs: 30000,
  statuses: AUTO_RECOVERABLE_STATUSES,
  maxConsecutiveFailures: 5,
});
const RECOVERY_LOG_LIMIT = 20;
const EDIT_LOG_LIMIT = 20;
const CANCELABLE_PACKET_STATUSES = new Set(["queued", "interrupted", "awaiting_integration", ...RECOVERABLE_PACKET_STATUSES]);
const FAILED_PACKET_STATUSES = new Set(["failed", "verify_failed", "merge_conflict", "blocked", "needs_attention", "interrupted"]);
const _TERMINAL_RUN_FAILURE_STATUSES = new Set(["failed", "verify_failed", "merge_conflict", "blocked", "needs_attention", "interrupted", "canceled", "no_changes"]);
const DEFAULT_CLAIM_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_TAGS = 8;

function normalizeTags(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((tag) => String(tag ?? "").trim().toLowerCase()).filter(Boolean))].slice(0, MAX_TAGS);
}

function normalizeVerifyCommand(value) {
  if (value === undefined || value === null) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  if (/[\0\r\n]/.test(raw)) {
    throw workstreamError("WORKSTREAM_VERIFY_COMMAND_INVALID", "verifyCommand must be a single-line shell command", {});
  }
  if (raw.length > 500) {
    throw workstreamError("WORKSTREAM_VERIFY_COMMAND_INVALID", "verifyCommand must be at most 500 characters", { length: raw.length });
  }
  return raw;
}

export function normalizeRecoveryPolicy(input = {}, base = DEFAULT_RECOVERY_POLICY) {
  const src = isPlainObject(input) ? input : {};
  const prev = isPlainObject(base) ? base : DEFAULT_RECOVERY_POLICY;
  const enabled = src.enabled === undefined ? Boolean(prev.enabled) : Boolean(src.enabled);
  const maxAttemptsRaw = src.maxAttempts !== undefined ? Number(src.maxAttempts) : Number(prev.maxAttempts);
  const backoffRaw = src.backoffMs !== undefined ? Number(src.backoffMs) : Number(prev.backoffMs);
  const breakerRaw = src.maxConsecutiveFailures !== undefined ? Number(src.maxConsecutiveFailures) : Number(prev.maxConsecutiveFailures);
  const rawStatuses = src.statuses !== undefined ? src.statuses : prev.statuses;
  const statuses = Array.isArray(rawStatuses)
    ? [...new Set(rawStatuses.map((s) => String(s ?? "").trim()).filter((s) => RECOVERABLE_PACKET_STATUSES.has(s)))]
    : [...AUTO_RECOVERABLE_STATUSES];
  return {
    enabled,
    maxAttempts: Math.max(0, Math.min(10, Number.isFinite(maxAttemptsRaw) ? Math.trunc(maxAttemptsRaw) : DEFAULT_RECOVERY_POLICY.maxAttempts)),
    backoffMs: Math.max(0, Math.min(24 * 60 * 60 * 1000, Number.isFinite(backoffRaw) ? Math.trunc(backoffRaw) : DEFAULT_RECOVERY_POLICY.backoffMs)),
    statuses: statuses.length ? statuses : [...AUTO_RECOVERABLE_STATUSES],
    maxConsecutiveFailures: Math.max(0, Math.min(50, Number.isFinite(breakerRaw) ? Math.trunc(breakerRaw) : DEFAULT_RECOVERY_POLICY.maxConsecutiveFailures)),
  };
}

function normalizeScope(input = {}, current = null) {
  const src = isPlainObject(input) ? input : {};
  const base = isPlainObject(current) ? current : { blueprint: null, domain: null, includeChanges: false };
  const blueprint = src.blueprint !== undefined ? src.blueprint : base.blueprint;
  const domain = src.domain !== undefined ? src.domain : base.domain;
  return {
    blueprint: blueprint ? String(blueprint).trim().replace(/\.yaml$/, "") || null : null,
    domain: domain ? String(domain).trim() || null : null,
    includeChanges: src.includeChanges !== undefined ? src.includeChanges === true : Boolean(base.includeChanges),
  };
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function workstreamError(code, message, details = null) {
  const err = new Error(message);
  err.code = code;
  if (details) err.details = details;
  return err;
}

function atomicWriteJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

export function workstreamsDir(dispatchDir = resolveDispatchDir()) {
  return path.join(path.resolve(dispatchDir), "workstreams");
}

export function claimsDir(dispatchDir = resolveDispatchDir()) {
  return path.join(path.resolve(dispatchDir), "claims");
}

export function workstreamPath(id, { dispatchDir = resolveDispatchDir() } = {}) {
  const wsId = String(id ?? "").trim();
  if (!ID_RE.test(wsId)) throw workstreamError("WORKSTREAM_ID_INVALID", `invalid workstream id: ${id}`);
  return path.join(workstreamsDir(dispatchDir), `${wsId}.json`);
}

export function readWorkstream(id, { dispatchDir = resolveDispatchDir() } = {}) {
  const rec = readJson(workstreamPath(id, { dispatchDir }));
  if (!rec || rec.schema !== WORKSTREAM_SCHEMA) return null;
  return rec;
}

export function canMutateWorkstream(record, user) {
  const ws = record && typeof record === "object" ? record : null;
  if (!ws) return false;
  const owner = typeof ws.owner === "string" ? ws.owner.trim() : "";
  const team = typeof ws.team === "string" ? ws.team.trim() : "";
  if (!owner && !team) return true;
  if (!user || typeof user !== "object") return false;
  const email = typeof user.email === "string" ? user.email.trim() : "";
  const groups = Array.isArray(user.groups) ? user.groups.map(String) : [];
  if (groups.includes("admin") || groups.includes("facet-admins") || groups.includes("*")) return true;
  if (owner && email && email === owner) return true;
  if (team && groups.includes(team)) return true;
  return false;
}

export function listWorkstreams({ dispatchDir = resolveDispatchDir() } = {}) {
  const dir = workstreamsDir(dispatchDir);
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".json")); } catch { return []; }
  const out = [];
  for (const name of names) {
    const rec = readJson(path.join(dir, name));
    if (rec?.schema === WORKSTREAM_SCHEMA) out.push(rec);
  }
  out.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return out;
}

export function saveWorkstream(record, { dispatchDir = resolveDispatchDir() } = {}) {
  const now = Date.now();
  const out = {
    ...record,
    schema: WORKSTREAM_SCHEMA,
    createdAt: record.createdAt ?? now,
    updatedAt: now,
  };
  atomicWriteJson(workstreamPath(out.id, { dispatchDir }), out);
  return out;
}

function emitWorkstreamLifecycle(prev, next, { dispatchDir = null, kind = "updated", changes = [] } = {}) {
  const event = workstreamEvent(prev, next, { kind, changes });
  if (event) emitTideEvent(event, { dispatchDir });
}

export function createWorkstream(input = {}, { env = process.env, dispatchDir = resolveDispatchDir(env), repoRoot = null, overwrite = false } = {}) {
  const id = String(input.id ?? "").trim();
  if (!ID_RE.test(id)) throw workstreamError("WORKSTREAM_ID_INVALID", "workstream id must match /^[a-z][a-z0-9-]{1,63}$/");
  const existing = readWorkstream(id, { dispatchDir });
  if (existing && !overwrite) throw workstreamError("WORKSTREAM_EXISTS", `workstream already exists: ${id}`, { id });
  const owner = typeof input.owner === "string" && input.owner.trim() ? input.owner.trim().slice(0, 160) : null;
  const team = typeof input.team === "string" && input.team.trim() ? input.team.trim().slice(0, 160) : null;
  const quotaRaw = Number(env?.FACET_WORKSTREAM_QUOTA);
  const quota = Number.isFinite(quotaRaw) && quotaRaw >= 0 ? Math.trunc(quotaRaw) : 50;
  const userQuotaRaw = Number(env?.FACET_WORKSTREAM_USER_QUOTA);
  const userQuota = Number.isFinite(userQuotaRaw) && userQuotaRaw >= 0 ? Math.trunc(userQuotaRaw) : 20;
  const allExisting = listWorkstreams({ dispatchDir }).filter((item) => !(overwrite && item.id === id));
  if (quota > 0 && allExisting.length >= quota) {
    throw workstreamError("WORKSTREAM_QUOTA_EXCEEDED", `workstream quota exceeded (${allExisting.length}/${quota})`, { limit: quota, count: allExisting.length });
  }
  if (owner && userQuota > 0) {
    const owned = allExisting.filter((item) => item.owner === owner).length;
    if (owned >= userQuota) {
      throw workstreamError("WORKSTREAM_USER_QUOTA_EXCEEDED", `owner workstream quota exceeded for ${owner} (${owned}/${userQuota})`, { owner, limit: userQuota, count: owned });
    }
  }
  const repo = path.resolve(String(input.repo ?? repoRoot ?? process.cwd()));
  if (!fs.existsSync(repo)) throw workstreamError("WORKSTREAM_REPO_NOT_FOUND", `repo not found: ${repo}`, { repo });
  const mode = String(input.mode ?? "fast-sprint").trim();
  const snapshot = loadDevModeSnapshot(mode, { repoRoot: repo, env });
  const orch = snapshot.orchestration ?? {};
  const strategy = String(input.strategy ?? orch.strategy ?? "batch").trim();
  if (!WORKSTREAM_STRATEGIES.includes(strategy)) {
    throw workstreamError("WORKSTREAM_STRATEGY_INVALID", `strategy must be one of ${WORKSTREAM_STRATEGIES.join(", ")}`, { strategy });
  }
  const scopeIn = isPlainObject(input.scope) ? input.scope : {};
  const blueprint = input.blueprint ?? scopeIn.blueprint ?? null;
  const domain = input.domain ?? scopeIn.domain ?? null;
  const scope = {
    blueprint: blueprint ? String(blueprint).trim().replace(/\.yaml$/, "") : null,
    domain: domain ? String(domain).trim() : null,
    includeChanges: input.includeChanges === true || scopeIn.includeChanges === true,
  };
  const slotTarget = resolveSlotTarget(env);
  const defaultMaxItems = strategy === "per-item" ? 1 : Math.max(1, Math.min(200, Number(orch.maxItems) || slotTarget));
  const rawMaxItems = input.maxItems ?? orch.maxItems ?? defaultMaxItems;
  const maxItems = strategy === "per-item" ? 1 : Math.max(1, Math.min(200, Number(rawMaxItems) || defaultMaxItems));
  const defaultMaxSlots = strategy === "per-item" ? Math.min(4, slotTarget) : slotTarget;
  const maxSlots = clampConcurrency(input.maxSlots ?? defaultMaxSlots, slotTarget, defaultMaxSlots);
  const priorityRaw = Number(input.priority ?? 0);
  const priority = Math.max(-100, Math.min(100, Number.isFinite(priorityRaw) ? Math.trunc(priorityRaw) : 0));
  const name = typeof input.name === "string" && input.name.trim()
    ? input.name.trim().slice(0, 80)
    : `${snapshot.name} · ${scope.blueprint || scope.domain || path.basename(repo)}`;
  const paused = input.paused === true;
  const record = {
    schema: WORKSTREAM_SCHEMA,
    id,
    name,
    repo,
    mode: snapshot.id,
    modeSnapshot: snapshot,
    modeSummary: summarizeDevMode(snapshot),
    strategy,
    label: String(input.label ?? orch.label ?? ({ batch: "Sprint", "per-item": "工作项", "scope-stream": "领域工作流", "exploration-round": "探索轮" }[strategy] || strategy)).trim().slice(0, 40),
    workUnit: String(input.workUnit ?? orch.workUnit ?? "story").trim().slice(0, 64),
    timebox: strategy === "batch" ? "sprint" : (input.timebox ?? orch.timebox ?? "none"),
    maxItems,
    maxSlots,
    priority,
    owner,
    team,
    ...(typeof input.createdBy === "string" && input.createdBy.trim() ? { createdBy: input.createdBy.trim().slice(0, 160) } : {}),
    tags: normalizeTags(input.tags),
    verifyCommand: normalizeVerifyCommand(input.verifyCommand),
    recoveryPolicy: normalizeRecoveryPolicy(input.recoveryPolicy),
    scope,
    status: paused ? "paused" : "active",
    pausedReason: paused ? (input.pausedReason ? String(input.pausedReason).slice(0, 120) : "paused") : null,
    ...(existing?.createdAt ? { createdAt: existing.createdAt } : {}),
  };
  const saved = saveWorkstream(record, { dispatchDir });
  emitWorkstreamLifecycle(existing ?? null, saved, { dispatchDir, kind: existing ? "updated" : "created", changes: existing ? ["overwritten"] : [] });
  return saved;
}

export function updateWorkstream(id, patch = {}, { dispatchDir = resolveDispatchDir() } = {}) {
  const current = readWorkstream(id, { dispatchDir });
  if (!current) throw workstreamError("WORKSTREAM_NOT_FOUND", `workstream not found: ${id}`, { id });
  const next = { ...current, ...patch, id: current.id, schema: WORKSTREAM_SCHEMA };
  return saveWorkstream(next, { dispatchDir });
}

/**
 * Edit mutable workstream settings (scope/capacity/priority/tags/recovery
 * policy/name). Mode snapshot, repo and strategy are pinned at creation time;
 * clone the workstream instead of mutating those fields.
 */
export function editWorkstream(id, patch = {}, { dispatchDir = resolveDispatchDir(), env = process.env, by = "operator", note = "" } = {}) {
  const current = readWorkstream(id, { dispatchDir });
  if (!current) throw workstreamError("WORKSTREAM_NOT_FOUND", `workstream not found: ${id}`, { id });
  if (current.status === "archived") throw workstreamError("WORKSTREAM_ARCHIVED", `workstream is archived: ${id}`, { id });
  const src = isPlainObject(patch) ? patch : {};
  for (const immutable of ["id", "mode", "repo", "strategy"]) {
    if (src[immutable] !== undefined && String(src[immutable]) !== String(current[immutable])) {
      throw workstreamError("WORKSTREAM_FIELD_IMMUTABLE", `${immutable} is pinned on a workstream; clone it instead`, { field: immutable });
    }
  }
  const changed = [];
  const next = { ...current };
  if (src.name !== undefined) {
    const name = String(src.name ?? "").trim().slice(0, 80);
    if (!name) throw workstreamError("WORKSTREAM_NAME_INVALID", "name must not be empty", {});
    if (name !== current.name) { next.name = name; changed.push("name"); }
  }
  if (src.maxSlots !== undefined) {
    const slotTarget = resolveSlotTarget(env);
    const maxSlots = clampConcurrency(src.maxSlots, slotTarget, 0);
    if (!Number.isFinite(Number(src.maxSlots)) || Number(src.maxSlots) < 1 || Number(src.maxSlots) > slotTarget) {
      throw workstreamError("WORKSTREAM_SLOTS_INVALID", `maxSlots must be between 1 and ${slotTarget}`, { maxSlots: src.maxSlots });
    }
    if (maxSlots !== current.maxSlots) { next.maxSlots = maxSlots; changed.push("maxSlots"); }
  }
  if (src.maxItems !== undefined) {
    const maxItems = current.strategy === "per-item" ? 1 : Math.max(1, Math.min(200, Number(src.maxItems) || 0));
    if (current.strategy !== "per-item" && (!Number.isFinite(Number(src.maxItems)) || Number(src.maxItems) < 1 || Number(src.maxItems) > 200)) {
      throw workstreamError("WORKSTREAM_ITEMS_INVALID", "maxItems must be between 1 and 200", { maxItems: src.maxItems });
    }
    if (maxItems !== current.maxItems) { next.maxItems = maxItems; changed.push("maxItems"); }
  }
  if (src.priority !== undefined) {
    const raw = Number(src.priority);
    if (!Number.isFinite(raw)) throw workstreamError("WORKSTREAM_PRIORITY_INVALID", "priority must be a number", { priority: src.priority });
    const priority = Math.max(-100, Math.min(100, Math.trunc(raw)));
    if (priority !== Number(current.priority ?? 0)) { next.priority = priority; changed.push("priority"); }
  }
  if (src.tags !== undefined) {
    const tags = normalizeTags(src.tags);
    if (JSON.stringify(tags) !== JSON.stringify(current.tags ?? [])) { next.tags = tags; changed.push("tags"); }
  }
  if (src.verifyCommand !== undefined) {
    const verifyCommand = normalizeVerifyCommand(src.verifyCommand);
    if ((verifyCommand ?? null) !== (current.verifyCommand ?? null)) { next.verifyCommand = verifyCommand; changed.push("verifyCommand"); }
  }
  if (src.recoveryPolicy !== undefined) {
    const policy = normalizeRecoveryPolicy(src.recoveryPolicy, normalizeRecoveryPolicy(current.recoveryPolicy));
    if (JSON.stringify(policy) !== JSON.stringify(current.recoveryPolicy ?? null)) { next.recoveryPolicy = policy; changed.push("recoveryPolicy"); }
  }
  if (src.scope !== undefined || src.blueprint !== undefined || src.domain !== undefined || src.includeChanges !== undefined) {
    const scopePatch = { ...(isPlainObject(src.scope) ? src.scope : {}) };
    if (src.blueprint !== undefined) scopePatch.blueprint = src.blueprint;
    if (src.domain !== undefined) scopePatch.domain = src.domain;
    if (src.includeChanges !== undefined) scopePatch.includeChanges = src.includeChanges;
    const scope = normalizeScope(scopePatch, current.scope);
    const prevScope = normalizeScope({}, current.scope);
    if (JSON.stringify(scope) !== JSON.stringify(prevScope)) { next.scope = scope; changed.push("scope"); }
  }
  if (!changed.length) return current;
  const at = Date.now();
  next.editLog = [
    ...(Array.isArray(current.editLog) ? current.editLog : []),
    { at, by: String(by || "operator").slice(0, 80), note: String(note || "").slice(0, 240), changes: changed },
  ].slice(-EDIT_LOG_LIMIT);
  const saved = saveWorkstream(next, { dispatchDir });
  emitWorkstreamLifecycle(current, saved, { dispatchDir, kind: "updated", changes: changed });
  return saved;
}

export function pauseWorkstream(id, { dispatchDir = resolveDispatchDir(), reason = "paused", by = "operator" } = {}) {
  const current = readWorkstream(id, { dispatchDir });
  if (!current) throw workstreamError("WORKSTREAM_NOT_FOUND", `workstream not found: ${id}`, { id });
  if (current.status === "archived") throw workstreamError("WORKSTREAM_ARCHIVED", `workstream is archived: ${id}`, { id });
  const at = Date.now();
  const saved = saveWorkstream({
    ...current,
    status: "paused",
    pausedReason: String(reason || "paused").slice(0, 120),
    pausedAt: at,
    pauseLog: [...(Array.isArray(current.pauseLog) ? current.pauseLog : []), { at, by: String(by || "operator").slice(0, 80), action: "pause", reason: String(reason || "paused").slice(0, 120) }].slice(-EDIT_LOG_LIMIT),
  }, { dispatchDir });
  emitWorkstreamLifecycle(current, saved, { dispatchDir, kind: "paused", changes: ["status"] });
  return saved;
}

export function resumeWorkstream(id, { dispatchDir = resolveDispatchDir(), by = "operator", clearCircuitBreaker = true } = {}) {
  const current = readWorkstream(id, { dispatchDir });
  if (!current) throw workstreamError("WORKSTREAM_NOT_FOUND", `workstream not found: ${id}`, { id });
  if (current.status === "archived") throw workstreamError("WORKSTREAM_ARCHIVED", `workstream is archived: ${id}`, { id });
  const at = Date.now();
  const saved = saveWorkstream({
    ...current,
    status: "active",
    pausedReason: null,
    pausedAt: null,
    resumedAt: at,
    pauseLog: [...(Array.isArray(current.pauseLog) ? current.pauseLog : []), { at, by: String(by || "operator").slice(0, 80), action: "resume", ...(clearCircuitBreaker ? { clearedCircuitBreaker: true } : {}) }].slice(-EDIT_LOG_LIMIT),
  }, { dispatchDir });
  emitWorkstreamLifecycle(current, saved, { dispatchDir, kind: "resumed", changes: ["status"] });
  return saved;
}

export function archiveWorkstream(id, { dispatchDir = resolveDispatchDir(), by = "operator" } = {}) {
  const current = readWorkstream(id, { dispatchDir });
  if (!current) throw workstreamError("WORKSTREAM_NOT_FOUND", `workstream not found: ${id}`, { id });
  const at = Date.now();
  const saved = saveWorkstream({
    ...current,
    status: "archived",
    pausedReason: "archived",
    archivedAt: at,
    pauseLog: [...(Array.isArray(current.pauseLog) ? current.pauseLog : []), { at, by: String(by || "operator").slice(0, 80), action: "archive" }].slice(-EDIT_LOG_LIMIT),
  }, { dispatchDir });
  emitWorkstreamLifecycle(current, saved, { dispatchDir, kind: "archived", changes: ["status"] });
  return saved;
}

export function cloneWorkstream(sourceId, newId, overrides = {}, { dispatchDir = resolveDispatchDir(), env = process.env } = {}) {
  const src = readWorkstream(sourceId, { dispatchDir });
  if (!src) throw workstreamError("WORKSTREAM_NOT_FOUND", `workstream not found: ${sourceId}`, { id: sourceId });
  const id = String(newId ?? "").trim();
  if (!ID_RE.test(id)) throw workstreamError("WORKSTREAM_ID_INVALID", "workstream id must match /^[a-z][a-z0-9-]{1,63}$/", { id });
  if (readWorkstream(id, { dispatchDir })) throw workstreamError("WORKSTREAM_EXISTS", `workstream already exists: ${id}`, { id });
  const o = isPlainObject(overrides) ? overrides : {};
  const scope = normalizeScope(o, src.scope);
  const strategy = src.strategy;
  const maxItemsRaw = o.maxItems !== undefined ? Number(o.maxItems) : src.maxItems;
  const maxItems = strategy === "per-item" ? 1 : Math.max(1, Math.min(200, maxItemsRaw || src.maxItems || 1));
  const maxSlotsRaw = o.maxSlots !== undefined ? Number(o.maxSlots) : src.maxSlots;
  const slotTarget = resolveSlotTarget(env);
  const maxSlots = clampConcurrency(maxSlotsRaw || src.maxSlots || 1, slotTarget, 1);
  const priorityRaw = o.priority !== undefined ? Number(o.priority) : Number(src.priority ?? 0);
  const paused = o.paused === true;
  const record = {
    ...src,
    id,
    name: (typeof o.name === "string" && o.name.trim() ? o.name.trim() : `${src.name} copy`).slice(0, 80),
    maxItems,
    maxSlots,
    priority: Math.max(-100, Math.min(100, Number.isFinite(priorityRaw) ? Math.trunc(priorityRaw) : 0)),
    tags: o.tags !== undefined ? normalizeTags(o.tags) : normalizeTags(src.tags),
    verifyCommand: o.verifyCommand !== undefined ? normalizeVerifyCommand(o.verifyCommand) : normalizeVerifyCommand(src.verifyCommand),
    recoveryPolicy: normalizeRecoveryPolicy(o.recoveryPolicy, normalizeRecoveryPolicy(src.recoveryPolicy)),
    scope,
    status: paused ? "paused" : "active",
    pausedReason: paused ? "paused" : null,
    pausedAt: paused ? Date.now() : null,
    resumedAt: null,
    archivedAt: null,
    clonedFrom: src.id,
    createdAt: undefined,
    updatedAt: undefined,
    editLog: [],
    pauseLog: [],
  };
  const saved = saveWorkstream(record, { dispatchDir });
  emitWorkstreamLifecycle(null, saved, { dispatchDir, kind: "created", changes: ["cloned_from:" + src.id] });
  return saved;
}

export function removeWorkstream(id, { dispatchDir = resolveDispatchDir(), force = false, env = process.env, sprintDir = null } = {}) {
  const file = workstreamPath(id, { dispatchDir });
  const existed = fs.existsSync(file);
  if (!existed) return false;
  if (!force) {
    const active = activeRunsForWorkstream(id, { env, sprintDir });
    if (active.length) {
      throw workstreamError("WORKSTREAM_ACTIVE_RUNS", `workstream ${id} still has ${active.length} active run(s); pause/archive it or pass force=true`, { id, runIds: active.map((r) => r.sprintId) });
    }
  }
  fs.rmSync(file, { force: true });
  // Remove claims owned by this workstream; active runs are forced above, so
  // their claims can safely be released with the workstream record.
  const dir = claimsDir(dispatchDir);
  try {
    for (const name of fs.readdirSync(dir).filter((n) => n.endsWith(".json"))) {
      const claimFile = path.join(dir, name);
      const claim = readJson(claimFile);
      if (claim?.workstreamId === String(id)) {
        try { fs.rmSync(claimFile, { force: true }); } catch { /* ignore */ }
      }
    }
  } catch { /* ignore */ }
  return true;
}

// ---------------------------------------------------------------------------
// Work-item claims
// ---------------------------------------------------------------------------

function claimFileFor(repoRoot, candidateId, { dispatchDir = resolveDispatchDir() } = {}) {
  const key = createHash("sha1").update(`${path.resolve(String(repoRoot || "."))}\n${String(candidateId ?? "")}`).digest("hex");
  return path.join(claimsDir(dispatchDir), `${key}.json`);
}


function claimIsActive(claim) {
  if (!claim || claim.schema !== CLAIM_SCHEMA) return false;
  if (claim.expiresAt && Number(claim.expiresAt) < Date.now()) return false;
  return true;
}

function tryCreateClaim(file, payload) {
  try {
    const fd = fs.openSync(file, "wx");
    try { fs.writeSync(fd, JSON.stringify(payload) + "\n"); } finally { fs.closeSync(fd); }
    return true;
  } catch (err) {
    if (err?.code !== "EEXIST") throw err;
    const existing = readJson(file);
    if (claimIsActive(existing)) return false;
    try { fs.rmSync(file, { force: true }); } catch { return false; }
    try {
      const fd = fs.openSync(file, "wx");
      try { fs.writeSync(fd, JSON.stringify(payload) + "\n"); } finally { fs.closeSync(fd); }
      return true;
    } catch { return false; }
  }
}

export function claimCandidates({
  dispatchDir = resolveDispatchDir(),
  workstreamId,
  runId,
  repoRoot,
  candidates = [],
  limit = 18,
  ttlMs = DEFAULT_CLAIM_TTL_MS,
} = {}) {
  fs.mkdirSync(claimsDir(dispatchDir), { recursive: true });
  const max = Math.max(1, Math.min(200, Number(limit) || 18));
  const selected = [];
  const skipped = [];
  for (const candidate of candidates) {
    if (selected.length >= max) break;
    const candidateId = String(candidate?.id ?? "").trim();
    if (!candidateId) continue;
    const file = claimFileFor(repoRoot, candidateId, { dispatchDir });
    const now = Date.now();
    const payload = {
      schema: CLAIM_SCHEMA,
      candidateId,
      repoRoot: path.resolve(String(repoRoot || ".")),
      workstreamId: String(workstreamId ?? ""),
      runId: String(runId ?? ""),
      pid: process.pid,
      claimedAt: now,
      expiresAt: now + Math.max(1000, Number(ttlMs) || DEFAULT_CLAIM_TTL_MS),
    };
    if (tryCreateClaim(file, payload)) selected.push(candidate);
    else skipped.push(candidateId);
  }
  return { selected, skipped };
}

export function releaseClaimsForRun(runId, { dispatchDir = resolveDispatchDir() } = {}) {
  const dir = claimsDir(dispatchDir);
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".json")); } catch { return 0; }
  let removed = 0;
  for (const name of names) {
    const file = path.join(dir, name);
    const claim = readJson(file);
    if (claim?.runId === String(runId)) {
      try { fs.rmSync(file, { force: true }); removed += 1; } catch { /* ignore */ }
    }
  }
  return removed;
}

export function releaseExpiredClaims({ dispatchDir = resolveDispatchDir() } = {}) {
  const dir = claimsDir(dispatchDir);
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".json")); } catch { return 0; }
  let removed = 0;
  for (const name of names) {
    const file = path.join(dir, name);
    const claim = readJson(file);
    if (!claimIsActive(claim)) {
      try { fs.rmSync(file, { force: true }); removed += 1; } catch { /* ignore */ }
    }
  }
  return removed;
}

export function listClaims({ dispatchDir = resolveDispatchDir(), activeOnly = true } = {}) {
  const dir = claimsDir(dispatchDir);
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".json")); } catch { return []; }
  const out = [];
  for (const name of names) {
    const claim = readJson(path.join(dir, name));
    if (!claim) continue;
    if (activeOnly && !claimIsActive(claim)) continue;
    out.push(claim);
  }
  return out;
}

/** Clean claims whose owning run already has no unfinished packets. */
export function reconcileClaims({ dispatchDir = resolveDispatchDir(), env = process.env } = {}) {
  const runs = new Map();
  for (const rec of listSprintRecords({ env })) runs.set(rec.sprintId, rec);
  const dir = claimsDir(dispatchDir);
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".json")); } catch { return 0; }
  let removed = 0;
  for (const name of names) {
    const file = path.join(dir, name);
    const claim = readJson(file);
    if (!claim) continue;
    const run = runs.get(claim.runId);
    const active = run && (run.packets ?? []).some((p) => UNFINISHED_PACKET_STATUSES.has(p.status));
    if (!active || !claimIsActive(claim)) {
      try { fs.rmSync(file, { force: true }); removed += 1; } catch { /* ignore */ }
    }
  }
  return removed;
}

export function runIsUnfinished(record = {}) {
  return (record.packets ?? []).some((p) => UNFINISHED_PACKET_STATUSES.has(p.status));
}

export function activeRunsForWorkstream(workstreamId, { env = process.env, sprintDir = null } = {}) {
  const records = listSprintRecords({ dir: sprintDir, env });
  return records.filter((r) => r.workstreamId === workstreamId && runIsUnfinished(r));
}

export function summarizeWorkstreamRun(record = {}, workstream = {}) {
  const packets = Array.isArray(record.packets) ? record.packets : [];
  const methodStages = Array.isArray(record.modeSnapshot?.method?.stages)
    ? record.modeSnapshot.method.stages
    : (Array.isArray(workstream.modeSnapshot?.method?.stages) ? workstream.modeSnapshot.method.stages : []);
  const totalStages = methodStages.length;
  const stageProgress = packets.map((p) => {
    const rawIndex = Number.isInteger(p.stageIndex) ? p.stageIndex : 0;
    const stageIndex = totalStages ? Math.max(0, Math.min(rawIndex, totalStages)) : 0;
    const currentStage = totalStages
      ? (stageIndex >= totalStages ? "done" : (methodStages[stageIndex]?.id ?? null))
      : null;
    const blockedGates = (Array.isArray(p.gateResults) ? p.gateResults : [])
      .filter((g) => g && (g.status === "failed" || g.status === "pending") && g.blocking)
      .map((g) => g.id)
      .filter(Boolean);
    return {
      id: p.id,
      title: p.title ?? null,
      status: p.status ?? null,
      stageIndex,
      totalStages,
      currentStage,
      blockedGates,
      ...(p.lastError ? { lastError: String(p.lastError).slice(0, 240) } : {}),
    };
  });
  const recoverablePackets = stageProgress
    .filter((p) => RECOVERABLE_PACKET_STATUSES.has(p.status))
    .map((p) => ({ id: p.id, title: p.title, status: p.status, stage: p.currentStage, stageIndex: p.stageIndex, ...(p.lastError ? { lastError: p.lastError } : {}) }));
  const blockedGateSet = new Set();
  const usage = { turns: 0, durationMs: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0, costReported: false, usageReported: false };
  for (const packet of packets) {
    for (const gateId of (stageProgress.find((item) => item.id === packet.id)?.blockedGates ?? [])) blockedGateSet.add(gateId);
    const pktUsage = packet?.usage && typeof packet.usage === "object" ? packet.usage : null;
    if (!pktUsage) continue;
    usage.turns += Number(pktUsage.turns) || 0;
    usage.durationMs += Number(pktUsage.durationMs) || 0;
    usage.inputTokens += Number(pktUsage.inputTokens) || 0;
    usage.outputTokens += Number(pktUsage.outputTokens) || 0;
    usage.totalTokens += Number(pktUsage.totalTokens) || 0;
    if (pktUsage.usageReported) usage.usageReported = true;
    if (pktUsage.costUsd !== undefined && pktUsage.costUsd !== null && Number.isFinite(Number(pktUsage.costUsd))) {
      usage.costUsd += Number(pktUsage.costUsd);
      usage.costReported = true;
    }
  }
  return {
    runId: record.sprintId,
    runKind: record.runKind ?? (workstream.strategy === "batch" ? "sprint" : workstream.strategy),
    label: record.modeLabel ?? workstream.label ?? null,
    status: record.status ?? null,
    total: packets.length,
    byStatus: packets.reduce((acc, p) => { acc[p.status] = (acc[p.status] || 0) + 1; return acc; }, {}),
    totalStages,
    stageProgress,
    recoverableCount: recoverablePackets.length,
    recoverablePackets,
    recoveryCount: Array.isArray(record.recoveryLog) ? record.recoveryLog.length : 0,
    retryCount: packets.reduce((sum, p) => sum + (Number(p.manualRetries ?? 0) || 0) + (Number(p.recoveryCount ?? 0) || 0), 0),
    blockedGates: [...blockedGateSet],
    usage: { ...usage, costUsd: usage.costReported ? Math.round(usage.costUsd * 10000) / 10000 : null },
    ...(record.canceledAt ? { canceledAt: record.canceledAt, canceledBy: record.canceledBy ?? null, cancelNote: record.cancelNote ?? null } : {}),
    durationMs: record.createdAt ? Math.max(0, Number(record.updatedAt ?? record.createdAt) - Number(record.createdAt)) : null,
    createdAt: record.createdAt ?? null,
    updatedAt: record.updatedAt ?? null,
  };
}

/** Pick the most recently updated finished workstream run that still has a recoverable packet. */
export function findRecoverableWorkstreamRun(workstreamId, { env = process.env, sprintDir = null } = {}) {
  const id = String(workstreamId ?? "").trim();
  const runs = listSprintRecords({ dir: sprintDir, env })
    .filter((record) => record.workstreamId === id)
    .filter((record) => (Array.isArray(record.packets) ? record.packets : []).some((packet) => RECOVERABLE_PACKET_STATUSES.has(packet?.status)))
    .sort((a, b) => Number(b.updatedAt ?? b.createdAt ?? 0) - Number(a.updatedAt ?? a.createdAt ?? 0));
  if (!runs.length) return null;
  const record = runs[0];
  return { runId: record.sprintId, workstreamId: id, recoverableCount: record.packets.filter((packet) => RECOVERABLE_PACKET_STATUSES.has(packet?.status)).length };
}

/**
 * Requeue failed/blocked/needs-attention packets of a finished workstream run
 * so the normal supervisor/runner loop picks the run up again. Only status is
 * reset (stage progress, artifacts and gate evidence stay intact for resume);
 * each action is recorded in packet.recoveryLog and record.recoveryLog.
 */
export function recoverWorkstreamRun(runId, {
  workstreamId = null,
  packetIds = null,
  by = "operator",
  note = "",
  dryRun = false,
  env = process.env,
  sprintDir = null,
  dispatchDir = resolveDispatchDir(env),
} = {}) {
  const id = String(runId ?? "").trim();
  if (!id) throw workstreamError("WORKSTREAM_RUN_REQUIRED", "runId is required");
  const record = readSprintRecord(id, { dir: sprintDir, env });
  if (!record) throw workstreamError("WORKSTREAM_RUN_NOT_FOUND", `workstream run not found: ${id}`, { runId: id });
  const boundWorkstream = String(record.workstreamId ?? "").trim();
  if (!boundWorkstream) throw workstreamError("WORKSTREAM_RUN_UNBOUND", `run ${id} is not owned by a workstream`, { runId: id });
  if (workstreamId && boundWorkstream !== String(workstreamId).trim()) {
    throw workstreamError("WORKSTREAM_RUN_MISMATCH", `run ${id} belongs to workstream ${boundWorkstream}, not ${workstreamId}`, { runId: id, workstreamId: boundWorkstream });
  }
  const ws = readWorkstream(boundWorkstream, { dispatchDir });
  if (!ws) throw workstreamError("WORKSTREAM_NOT_FOUND", `workstream not found: ${boundWorkstream}`, { workstreamId: boundWorkstream });
  const packets = Array.isArray(record.packets) ? record.packets : [];
  if (packets.some((packet) => packet?.status === "running")) {
    throw workstreamError("WORKSTREAM_RUN_ACTIVE", `run ${id} still has a running packet; wait for it to stop before recovering`, { runId: id });
  }
  const wanted = packetIds === null || packetIds === undefined
    ? null
    : new Set((Array.isArray(packetIds) ? packetIds : String(packetIds).split(",")).map((value) => String(value).trim()).filter(Boolean));
  if (wanted && !wanted.size) throw workstreamError("WORKSTREAM_PACKET_REQUIRED", "packetIds must not be empty", { runId: id });
  const invalid = [];
  if (wanted) {
    for (const packetId of wanted) {
      const packet = packets.find((item) => item?.id === packetId);
      if (!packet) invalid.push({ id: packetId, reason: "not_found" });
      else if (!RECOVERABLE_PACKET_STATUSES.has(packet.status)) invalid.push({ id: packetId, reason: `status_${packet.status || "unknown"}` });
    }
  }
  if (invalid.length) {
    throw workstreamError("WORKSTREAM_PACKET_NOT_RECOVERABLE", "only failed/verify_failed/merge_conflict/blocked/needs_attention/interrupted packets can be recovered", { runId: id, packets: invalid });
  }
  const targets = packets.filter((packet) => RECOVERABLE_PACKET_STATUSES.has(packet?.status) && (!wanted || wanted.has(packet.id)));
  const method = record.modeSnapshot?.method ?? record.modePlugin?.method ?? null;
  const worktreeRoot = record.worktreeRoot || path.join(sprintDir ? path.resolve(sprintDir) : sprintStoreDir(env), record.sprintId);
  // Integration-attention packets normally get a fresh branch/worktree (`-rN`)
  // from the latest integration head; serial stage-incomplete failures resume
  // in place so the stage loop keeps its worktree/session. Match the runner's
  // own requeue rules so a recovered packet behaves exactly like `--force`.
  const planFor = (packet) => {
    const integrationAttention = packet.status === "merge_conflict" || packet.status === "verify_failed";
    if (!integrationAttention) return { retryKind: "resume" };
    if (isStagedIncompletePacket(packet, method)) return { retryKind: "staged-incomplete" };
    const baseBranch = packet.baseBranch || packet.branch || `sprint/${record.sprintId}/${packet.id}`;
    const next = Number(packet.manualRetries ?? 0) + 1;
    return {
      retryKind: "fresh-branch",
      baseBranch,
      next,
      newBranch: `${baseBranch}-r${next}`,
      newWorktree: path.join(worktreeRoot, "workbenches", `${packet.id}-r${next}`),
    };
  };
  const recovered = targets.map((packet) => {
    const plan = planFor(packet);
    return {
      id: packet.id,
      title: packet.title ?? null,
      fromStatus: packet.status,
      toStatus: "queued",
      retryKind: plan.retryKind,
      stage: Number.isInteger(packet.stageIndex) ? packet.stageIndex : null,
      ...(plan.retryKind === "fresh-branch" ? { oldBranch: packet.branch ?? null, newBranch: plan.newBranch, newWorktree: plan.newWorktree } : {}),
      ...(packet.lastError ? { lastError: String(packet.lastError).slice(0, 240) } : {}),
    };
  });
  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      workstreamId: ws.id,
      runId: id,
      recovered,
      recoverableCount: recovered.length,
      workstreamStatus: ws.status,
      willRun: ws.status === "active",
    };
  }
  if (!targets.length) {
    return {
      ok: true,
      dryRun: false,
      workstreamId: ws.id,
      runId: id,
      recovered: [],
      recoverableCount: 0,
      reason: "no_recoverable_packets",
      workstreamStatus: ws.status,
      willRun: false,
      run: summarizeWorkstreamRun(record, ws),
    };
  }
  const at = new Date().toISOString();
  const actor = String(by ?? "operator").trim() || "operator";
  const reasonNote = String(note ?? "").trim();
  const nowMs = Date.now();
  for (const packet of targets) {
    const plan = planFor(packet);
    const previousError = packet.lastError ? String(packet.lastError).slice(0, 500) : null;
    const oldBranch = packet.branch ?? null;
    const oldWorktree = packet.worktree ?? null;
    const passedStages = Array.isArray(packet.stageResults)
      ? packet.stageResults.filter((item) => item?.status === "passed").map((item) => item.stage).filter(Boolean)
      : [];
    const entry = {
      at,
      by: actor,
      ...(reasonNote ? { note: reasonNote } : {}),
      action: "requeue",
      retryKind: plan.retryKind,
      fromStatus: packet.status,
      toStatus: "queued",
      scope: plan.retryKind === "staged-incomplete" ? "stage" : "packet",
      ...(plan.retryKind === "staged-incomplete" ? { reusedStages: passedStages } : {}),
      stage: Number.isInteger(packet.stageIndex) ? packet.stageIndex : null,
      ...(plan.retryKind === "fresh-branch" ? { oldBranch, newBranch: plan.newBranch, abandonedWorktree: oldWorktree } : {}),
      ...(previousError ? { previousError } : {}),
    };
    if (plan.retryKind === "fresh-branch") {
      packet.retryHistory = [
        ...(Array.isArray(packet.retryHistory) ? packet.retryHistory : []),
        { branch: oldBranch, commitSha: packet.commitSha ?? null, status: packet.status, error: previousError, at: nowMs },
      ];
      packet.baseBranch = plan.baseBranch;
      packet.manualRetries = plan.next;
      packet.branch = plan.newBranch;
      packet.worktree = plan.newWorktree;
      packet.worktreeCleanupPending = false;
      packet.worktreeRemovedAt = null;
      packet.conflictRetries = 0;
      packet.commitSha = null;
      packet.changedFiles = null;
      packet.sessionId = null;
      packet.resultMarker = null;
      packet.summary = null;
      packet.integratedAt = null;
      packet.landedAt = null;
      packet.landedSha = null;
      packet.manualRetriedAt = nowMs;
    } else if (plan.retryKind === "staged-incomplete") {
      packet.retryHistory = [
        ...(Array.isArray(packet.retryHistory) ? packet.retryHistory : []),
        { branch: oldBranch, commitSha: packet.commitSha ?? null, status: packet.status, error: previousError, at: nowMs },
      ];
      packet.manualRetries = Number(packet.manualRetries ?? 0) + 1;
      packet.manualRetriedAt = nowMs;
    }
    packet.recoveryLog = [...(Array.isArray(packet.recoveryLog) ? packet.recoveryLog : []), entry].slice(-RECOVERY_LOG_LIMIT);
    const previousStatus = packet.workflowState ?? packet.status;
    try {
      transitionPacketWorkflow(packet, "queued", {
        actor: `workstream:${actor}`,
        reason: reasonNote || `workstream recover (${plan.retryKind})`,
        evidence: { previousStatus, scope: entry.scope, retryKind: plan.retryKind, stage: entry.stage, reusedStages: entry.reusedStages ?? [] },
      });
    } catch {
      packet.status = "queued";
      packet.workflowState = "queued";
    }
    packet.status = "queued";
    packet.lastError = null;
    packet.failureKind = null;
    packet.failureRetryable = null;
    packet.finishedAt = null;
    packet.recoveredAt = nowMs;
    packet.recoveryCount = (Number(packet.recoveryCount) || 0) + 1;
  }
  record.recoveryLog = [...(Array.isArray(record.recoveryLog) ? record.recoveryLog : []), {
    at,
    by: actor,
    ...(reasonNote ? { note: reasonNote } : {}),
    action: "workstream_recover",
    packetIds: targets.map((packet) => packet.id),
  }].slice(-RECOVERY_LOG_LIMIT);
  record.status = "planned";
  refreshSprintStats(record);
  saveSprintRecord(record, { dir: sprintDir, env });
  return {
    ok: true,
    dryRun: false,
    workstreamId: ws.id,
    runId: id,
    recovered,
    recoverableCount: recovered.length,
    workstreamStatus: ws.status,
    willRun: ws.status === "active",
    run: summarizeWorkstreamRun(record, ws),
  };
}

/** Cancel a finished/non-running workstream run: cancelable packets become terminal `canceled`. */
function workstreamRunnerState(runId, dispatchDir) {
  const state = readJson(path.join(dispatchDir, "workstream-runners.json"));
  const entry = (Array.isArray(state?.runners) ? state.runners : []).find((item) => String(item?.runId ?? "") === String(runId));
  const pid = Number(entry?.pid);
  if (!Number.isInteger(pid) || pid <= 0) return "unknown";
  try {
    process.kill(pid, 0);
    return "live";
  } catch (err) {
    return err?.code === "EPERM" ? "live" : "dead";
  }
}

export function cancelWorkstreamRun(runId, {
  workstreamId = null,
  by = "operator",
  note = "",
  env = process.env,
  sprintDir = null,
  dispatchDir = resolveDispatchDir(env),
} = {}) {
  const id = String(runId ?? "").trim();
  if (!id) throw workstreamError("WORKSTREAM_RUN_REQUIRED", "runId is required", {});
  const record = readSprintRecord(id, { dir: sprintDir, env });
  if (!record) throw workstreamError("WORKSTREAM_RUN_NOT_FOUND", `workstream run not found: ${id}`, { runId: id });
  const boundWorkstream = String(record.workstreamId ?? "").trim();
  if (!boundWorkstream) throw workstreamError("WORKSTREAM_RUN_UNBOUND", `run ${id} is not owned by a workstream`, { runId: id });
  if (workstreamId && boundWorkstream !== String(workstreamId).trim()) {
    throw workstreamError("WORKSTREAM_RUN_MISMATCH", `run ${id} belongs to workstream ${boundWorkstream}, not ${workstreamId}`, { runId: id, workstreamId: boundWorkstream });
  }
  const ws = readWorkstream(boundWorkstream, { dispatchDir });
  if (!ws) throw workstreamError("WORKSTREAM_NOT_FOUND", `workstream not found: ${boundWorkstream}`, { workstreamId: boundWorkstream });
  const packets = Array.isArray(record.packets) ? record.packets : [];
  const hasRunningPacket = packets.some((packet) => packet?.status === "running");
  const runnerState = hasRunningPacket ? workstreamRunnerState(id, dispatchDir) : "none";
  // Legacy runs predate runner registration, and dead supervisors stop updating
  // workstream-runners.json. A missing entry is only safe to treat as dead once
  // the record has been stale for a full stall window.
  const recordUpdatedAt = Number(record.updatedAt ?? record.createdAt ?? 0);
  const staleUnknown = runnerState === "unknown" && Number.isFinite(recordUpdatedAt) && recordUpdatedAt > 0 && Date.now() - recordUpdatedAt > 15 * 60 * 1000;
  const runnerDead = runnerState === "dead" || staleUnknown;
  if (hasRunningPacket && !runnerDead) {
    throw workstreamError("WORKSTREAM_RUN_ACTIVE", `run ${id} has a running packet; wait for it to stop or pause the workstream before canceling`, { runId: id });
  }
  const targets = packets.filter((packet) => CANCELABLE_PACKET_STATUSES.has(packet?.status) || (packet?.status === "running" && runnerDead));
  if (!targets.length) {
    return {
      ok: true,
      runId: id,
      workstreamId: ws.id,
      canceled: [],
      reason: packets.length && packets.every((packet) => packet.status === "canceled") ? "already_canceled" : "no_cancelable_packets",
      run: summarizeWorkstreamRun(record, ws),
    };
  }
  const at = Date.now();
  const actor = String(by ?? "operator").trim() || "operator";
  const reasonNote = String(note ?? "").trim();
  const canceled = [];
  for (const packet of targets) {
    const fromStatus = packet.status;
    packet.status = "canceled";
    packet.canceledAt = at;
    packet.canceledBy = actor;
    packet.cancelNote = reasonNote || null;
    packet.cancelLog = [...(Array.isArray(packet.cancelLog) ? packet.cancelLog : []), { at, by: actor, ...(reasonNote ? { note: reasonNote } : {}), fromStatus, toStatus: "canceled" }].slice(-RECOVERY_LOG_LIMIT);
    canceled.push({ id: packet.id, title: packet.title ?? null, fromStatus, toStatus: "canceled" });
  }
  record.cancelLog = [...(Array.isArray(record.cancelLog) ? record.cancelLog : []), {
    at,
    by: actor,
    ...(reasonNote ? { note: reasonNote } : {}),
    action: "cancel",
    packetIds: targets.map((packet) => packet.id),
  }].slice(-RECOVERY_LOG_LIMIT);
  record.status = "canceled";
  record.canceledAt = at;
  record.canceledBy = actor;
  record.cancelNote = reasonNote || null;
  refreshSprintStats(record);
  saveSprintRecord(record, { dir: sprintDir, env });
  releaseClaimsForRun(id, { dispatchDir });
  return {
    ok: true,
    runId: id,
    workstreamId: ws.id,
    canceled,
    reason: "canceled",
    run: summarizeWorkstreamRun(record, ws),
  };
}

function isFailedRunRecord(record) {
  const packets = Array.isArray(record?.packets) ? record.packets : [];
  if (!packets.length) return false;
  return packets.every((packet) => FAILED_PACKET_STATUSES.has(packet?.status) || packet?.status === "no_changes")
    && packets.some((packet) => FAILED_PACKET_STATUSES.has(packet.status));
}

/** Count consecutive failed finished runs (newest first) for the circuit breaker. */
export function consecutiveFailedRuns(workstreamId, { env = process.env, sprintDir = null } = {}) {
  const finished = listSprintRecords({ dir: sprintDir, env })
    .filter((record) => record.workstreamId === workstreamId && !runIsUnfinished(record))
    .filter((record) => record.status !== "canceled" && !(record.packets ?? []).every((packet) => packet.status === "canceled"))
    .sort((a, b) => Number(b.updatedAt ?? b.createdAt ?? 0) - Number(a.updatedAt ?? a.createdAt ?? 0));
  let count = 0;
  for (const record of finished) {
    if (isFailedRunRecord(record)) count += 1;
    else break;
  }
  return count;
}

/**
 * Bounded automatic recovery driven by `workstream.recoveryPolicy`:
 * requeue eligible retryable packets after backoff, then trip the circuit
 * breaker (pause workstream) when consecutive failed runs hit the threshold.
 */
export function autoRecoverWorkstreamRuns(workstreamId, {
  env = process.env,
  sprintDir = null,
  dispatchDir = resolveDispatchDir(env),
  dryRun = false,
  now = Date.now(),
} = {}) {
  const id = String(workstreamId ?? "").trim();
  const ws = readWorkstream(id, { dispatchDir });
  if (!ws) throw workstreamError("WORKSTREAM_NOT_FOUND", `workstream not found: ${id}`, { id });
  if (ws.status !== "active") return { ok: true, workstreamId: id, skipped: true, reason: `status_${ws.status}`, recovered: [], attempts: 0 };
  const policy = normalizeRecoveryPolicy(ws.recoveryPolicy);
  if (!policy.enabled || policy.maxAttempts <= 0 || !policy.statuses.length) {
    return { ok: true, workstreamId: id, skipped: true, reason: "policy_disabled", recovered: [], attempts: 0 };
  }
  if (policy.maxConsecutiveFailures > 0) {
    const failedStreak = consecutiveFailedRuns(id, { env, sprintDir });
    if (failedStreak >= policy.maxConsecutiveFailures) {
      const reason = `circuit_breaker: ${failedStreak} consecutive failed runs`;
      if (!dryRun) {
        const at = Date.now();
        saveWorkstream({
          ...ws,
          status: "paused",
          pausedReason: reason,
          pausedAt: at,
          pauseLog: [...(Array.isArray(ws.pauseLog) ? ws.pauseLog : []), { at, by: "workstream-auto", action: "circuit_breaker", reason, failedStreak, threshold: policy.maxConsecutiveFailures }].slice(-EDIT_LOG_LIMIT),
        }, { dispatchDir });
      }
      return { ok: true, workstreamId: id, dryRun, paused: true, pausedReason: reason, failedStreak, threshold: policy.maxConsecutiveFailures, recovered: [], attempts: 0 };
    }
  }
  const eligibleStatuses = new Set(policy.statuses);
  const runs = listSprintRecords({ dir: sprintDir, env })
    .filter((record) => record.workstreamId === id && !runIsUnfinished(record))
    .sort((a, b) => Number(b.updatedAt ?? b.createdAt ?? 0) - Number(a.updatedAt ?? a.createdAt ?? 0));
  const skipped = [];
  const recovered = [];
  for (const record of runs) {
    const packets = Array.isArray(record.packets) ? record.packets : [];
    const selected = [];
    for (const packet of packets) {
      const status = String(packet?.status ?? "");
      if (!RECOVERABLE_PACKET_STATUSES.has(status) || !eligibleStatuses.has(status)) continue;
      if (status === "failed" && packet.failureRetryable === false && !failureInfoOfPacket(packet).retryable) {
        skipped.push({ runId: record.sprintId, packetId: packet.id, status, reason: "not_retryable" });
        continue;
      }
      const used = Number(packet.recoveryCount ?? 0) || 0;
      if (used >= policy.maxAttempts) {
        skipped.push({ runId: record.sprintId, packetId: packet.id, status, reason: "max_attempts", attempts: used });
        continue;
      }
      const lastAt = Number(packet.finishedAt ?? packet.recoveredAt ?? record.updatedAt ?? 0) || 0;
      if (policy.backoffMs > 0 && lastAt > 0 && now - lastAt < policy.backoffMs) {
        skipped.push({ runId: record.sprintId, packetId: packet.id, status, reason: "backoff", retryAfter: lastAt + policy.backoffMs });
        continue;
      }
      selected.push(packet.id);
    }
    if (!selected.length) continue;
    if (dryRun) {
      recovered.push({ runId: record.sprintId, packetIds: selected, dryRun: true });
      continue;
    }
    const result = recoverWorkstreamRun(record.sprintId, {
      workstreamId: id,
      packetIds: selected,
      by: "workstream-auto",
      note: `auto recovery: policy maxAttempts=${policy.maxAttempts}, backoffMs=${policy.backoffMs}`,
      env,
      sprintDir,
      dispatchDir,
    });
    recovered.push({ runId: record.sprintId, packetIds: selected, recovered: result.recovered, willRun: result.willRun });
  }
  if (recovered.length && !dryRun) {
    const latest = readWorkstream(id, { dispatchDir });
    if (latest) saveWorkstream({
      ...latest,
      lastAutoRecoveryAt: now,
      autoRecoveryCount: (Number(latest.autoRecoveryCount) || 0) + recovered.reduce((sum, item) => sum + (item.recovered?.length ?? 0), 0),
    }, { dispatchDir });
  }
  return {
    ok: true,
    workstreamId: id,
    dryRun,
    recovered,
    skipped,
    attempts: recovered.reduce((sum, item) => sum + item.packetIds.length, 0),
    policy,
  };
}

/** Full timeline/details for a workstream run (used by `/api/tide/workstreams/run` and drawer views). */
function previewValue(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return value.length > 1200 ? value.slice(0, 1200) + "…" : value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (depth >= 3) return Array.isArray(value) ? `[${value.length} items]` : "{…}";
  if (Array.isArray(value)) return value.slice(0, 12).map((item) => previewValue(item, depth + 1));
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 24)) out[k] = previewValue(v, depth + 1);
    return out;
  }
  return String(value);
}

function readObjectDocumentPreview(worktree, docPath) {
  if (!worktree || !docPath) return null;
  try {
    const root = path.resolve(worktree);
    const target = path.resolve(root, docPath);
    if (target !== root && !target.startsWith(root + path.sep)) return null;
    const instanceFile = path.join(target, "instance.json");
    if (!fs.existsSync(instanceFile)) return null;
    const data = JSON.parse(fs.readFileSync(instanceFile, "utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    let markdown = null;
    let markdownFile = null;
    try {
      const files = fs.readdirSync(target).filter((name) => /\.md$/i.test(name)).sort();
      const pick = files[0];
      if (pick) {
        const raw = fs.readFileSync(path.join(target, pick), "utf8");
        markdown = raw.length > 4000 ? raw.slice(0, 4000) + "…" : raw;
        markdownFile = path.join(docPath, pick);
      }
    } catch { /* markdown is optional */ }
    return {
      loadedFrom: "worktree",
      status: data.status ?? null,
      title: data.title ?? null,
      version: data.version ?? null,
      template: data.template ?? null,
      blocks: previewValue(data.blocks && typeof data.blocks === "object" ? data.blocks : {}),
      ...(markdown ? { markdown, markdownFile } : {}),
    };
  } catch {
    return null;
  }
}

function diffObjectBlocks(before, after) {
  const a = before && typeof before === "object" ? before : {};
  const b = after && typeof after === "object" ? after : {};
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const added = [];
  const removed = [];
  const changed = [];
  for (const key of [...keys].sort()) {
    const hasA = Object.hasOwn(a, key);
    const hasB = Object.hasOwn(b, key);
    if (!hasA && hasB) added.push(key);
    else if (hasA && !hasB) removed.push(key);
    else if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) {
      changed.push({
        field: key,
        before: typeof a[key] === "string" ? a[key].slice(0, 400) : previewValue(a[key]),
        after: typeof b[key] === "string" ? b[key].slice(0, 400) : previewValue(b[key]),
      });
    }
  }
  return { added, removed, changed };
}

export function workstreamRunDetail(runId, {
  env = process.env,
  sprintDir = null,
  dispatchDir = resolveDispatchDir(env),
} = {}) {
  const id = String(runId ?? "").trim();
  if (!id) throw workstreamError("WORKSTREAM_RUN_REQUIRED", "runId is required", {});
  const record = readSprintRecord(id, { dir: sprintDir, env });
  if (!record) throw workstreamError("WORKSTREAM_RUN_NOT_FOUND", `workstream run not found: ${id}`, { runId: id });
  const workstreamId = String(record.workstreamId ?? "").trim();
  if (!workstreamId) throw workstreamError("WORKSTREAM_RUN_UNBOUND", `run ${id} is not owned by a workstream`, { runId: id });
  const ws = readWorkstream(workstreamId, { dispatchDir });
  const summary = summarizeWorkstreamRun(record, ws ?? {});
  const timeline = [];
  const pushAt = (at, event) => timeline.push({ at: Number.isFinite(Number(at)) ? Number(at) : null, ...event });
  if (record.createdAt) pushAt(record.createdAt, { type: "run_created", status: record.status ?? null });
  const methodStages = Array.isArray(record.modeSnapshot?.method?.stages)
    ? record.modeSnapshot.method.stages
    : (Array.isArray(ws?.modeSnapshot?.method?.stages) ? ws.modeSnapshot.method.stages : []);
  for (const packet of Array.isArray(record.packets) ? record.packets : []) {
    for (const entry of Array.isArray(packet.retryHistory) ? packet.retryHistory : []) {
      pushAt(entry.at, { type: "packet_retry", packetId: packet.id, status: entry.status, branch: entry.branch ?? null, error: entry.error ?? null });
    }
    for (const entry of Array.isArray(packet.recoveryLog) ? packet.recoveryLog : []) {
      pushAt(entry.at ? Date.parse(entry.at) : null, {
        type: "packet_recovered",
        packetId: packet.id,
        by: entry.by ?? null,
        note: entry.note ?? null,
        retryKind: entry.retryKind ?? "resume",
        fromStatus: entry.fromStatus ?? null,
        toStatus: entry.toStatus ?? null,
        newBranch: entry.newBranch ?? null,
      });
    }
    for (const entry of Array.isArray(packet.cancelLog) ? packet.cancelLog : []) {
      pushAt(entry.at, { type: "packet_canceled", packetId: packet.id, by: entry.by ?? null, note: entry.note ?? null, fromStatus: entry.fromStatus ?? null });
    }
    for (const entry of Array.isArray(packet.stageOverrides) ? packet.stageOverrides : []) {
      pushAt(entry.at, { type: "stage_override", packetId: packet.id, by: entry.by ?? null, stage: entry.stage ?? null, action: entry.action ?? null });
    }
    if (packet.integratedAt) pushAt(packet.integratedAt, { type: "packet_integrated", packetId: packet.id, status: "integrated" });
    if (packet.landedAt) pushAt(packet.landedAt, { type: "packet_landed", packetId: packet.id, sha: packet.landedSha ?? null });
    if (packet.lastError && (packet.finishedAt || packet.updatedAt)) {
      pushAt(packet.finishedAt ?? packet.updatedAt, { type: "packet_error", packetId: packet.id, status: packet.status ?? null, error: String(packet.lastError).slice(0, 300) });
    }
  }
  for (const entry of Array.isArray(record.cancelLog) ? record.cancelLog : []) {
    pushAt(entry.at, { type: "run_canceled", by: entry.by ?? null, note: entry.note ?? null, packetIds: entry.packetIds ?? [] });
  }
  for (const entry of Array.isArray(record.recoveryLog) ? record.recoveryLog : []) {
    pushAt(entry.at ? Date.parse(entry.at) : null, { type: "run_recovered", by: entry.by ?? null, note: entry.note ?? null, packetIds: entry.packetIds ?? [] });
  }
  timeline.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  const logPath = path.join(dispatchDir, "logs", `${id}.log`);
  const priorRuns = listSprintRecords({ dir: sprintDir, env })
    .filter((item) => item && item.sprintId !== id && item.workstreamId === workstreamId)
    .sort((a, b) => Number(b.createdAt ?? 0) - Number(a.createdAt ?? 0));
  const priorPacketByKey = new Map();
  for (const prior of priorRuns) {
    for (const p of Array.isArray(prior.packets) ? prior.packets : []) {
      const key = String(p.itemId ?? p.title ?? p.id ?? "");
      if (key && !priorPacketByKey.has(key)) priorPacketByKey.set(key, { runId: prior.sprintId, packet: p });
    }
  }
  const packetDetails = (Array.isArray(record.packets) ? record.packets : []).map((packet) => {
      const rawIndex = Number.isInteger(packet.stageIndex) ? packet.stageIndex : 0;
      const stageIndex = methodStages.length ? Math.max(0, Math.min(rawIndex, methodStages.length)) : 0;
      const docBases = Array.isArray(packet.documentResults) ? packet.documentResults : [];
      const priorSlot = priorPacketByKey.get(String(packet.itemId ?? packet.title ?? packet.id ?? "")) ?? null;
      const priorDocs = Array.isArray(priorSlot?.packet?.documentResults) ? priorSlot.packet.documentResults : [];
      const documents = docBases.map((doc) => {
        const enriched = { ...doc };
        if (doc?.format === "object") {
          const current = readObjectDocumentPreview(packet.worktree, doc.path);
          if (current) enriched.instance = current;
          const priorDoc = priorDocs.find((item) => item?.id === doc.id);
          if (priorDoc && current) {
            const prev = readObjectDocumentPreview(priorSlot.packet.worktree, priorDoc.path);
            if (prev) {
              const diff = diffObjectBlocks(prev.blocks, current.blocks);
              if (diff.added.length || diff.removed.length || diff.changed.length) {
                enriched.diff = { againstRunId: priorSlot.runId, ...diff };
              }
            }
          }
        }
        return enriched;
      });
      const documentSummary = documents.reduce((acc, doc) => {
        const status = doc?.status ?? "unknown";
        acc[status] = (acc[status] || 0) + 1;
        acc.total += 1;
        if (doc?.required) acc.required += 1;
        return acc;
      }, { total: 0, required: 0 });
      return {
        id: packet.id,
        title: packet.title ?? null,
        status: packet.status ?? null,
        stageIndex,
        totalStages: methodStages.length,
        currentStage: methodStages.length ? (stageIndex >= methodStages.length ? "done" : (methodStages[stageIndex]?.id ?? null)) : null,
        lastError: packet.lastError ?? null,
        branch: packet.branch ?? null,
        commitSha: packet.commitSha ?? null,
        sessionId: packet.sessionId ?? null,
        worktree: packet.worktree ?? null,
        retryCount: Number(packet.manualRetries ?? 0) || 0,
        recoveryCount: Number(packet.recoveryCount ?? 0) || 0,
        usage: packet.usage && typeof packet.usage === "object" ? packet.usage : null,
        blockedGates: (Array.isArray(packet.gateResults) ? packet.gateResults : [])
          .filter((g) => g && (g.status === "failed" || g.status === "pending") && g.blocking)
          .map((g) => g.id)
          .filter(Boolean),
        gateResults: Array.isArray(packet.gateResults) ? packet.gateResults : [],
        documentResults: docBases,
        documents,
        documentSummary,
        stageOverrides: Array.isArray(packet.stageOverrides) ? packet.stageOverrides : [],
      };
    });
  return {
    ok: true,
    runId: id,
    workstreamId,
    workstreamName: ws?.name ?? null,
    mode: record.mode ?? ws?.mode ?? null,
    summary,
    timeline,
    logPath,
    logExists: fs.existsSync(logPath),
    packets: packetDetails,
    recoveryLog: Array.isArray(record.recoveryLog) ? record.recoveryLog : [],
    cancelLog: Array.isArray(record.cancelLog) ? record.cancelLog : [],
  };
}

export function summarizeWorkstream(workstream, { env = process.env, sprintDir = null } = {}) {
  if (!workstream) return null;
  const runs = listSprintRecords({ dir: sprintDir, env }).filter((r) => r.workstreamId === workstream.id);
  const active = runs.filter(runIsUnfinished);
  const activeIds = new Set(active.map((r) => r.sprintId));
  const recentRuns = runs
    .filter((r) => !activeIds.has(r.sprintId))
    .sort((a, b) => Number(b.updatedAt ?? b.createdAt ?? 0) - Number(a.updatedAt ?? a.createdAt ?? 0))
    .slice(0, 5);
  const runStatusCounts = runs.reduce((acc, r) => {
    const status = r.status ?? "unknown";
    acc[status] = (acc[status] || 0) + 1;
    return acc;
  }, {});
  const packetStatusCounts = {};
  let totalPackets = 0;
  let recoverableTotal = 0;
  let recoveredActions = 0;
  let autoRecoveredPackets = 0;
  let canceledPackets = 0;
  let lastRunAt = null;
  const blockedGateCounts = {};
  const usageTotals = { turns: 0, durationMs: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0, costReported: false, usageReported: false };
  for (const record of runs) {
    lastRunAt = Math.max(Number(lastRunAt ?? 0), Number(record.updatedAt ?? record.createdAt ?? 0)) || lastRunAt;
    for (const packet of Array.isArray(record.packets) ? record.packets : []) {
      totalPackets += 1;
      const status = packet?.status ?? "unknown";
      packetStatusCounts[status] = (packetStatusCounts[status] || 0) + 1;
      if (RECOVERABLE_PACKET_STATUSES.has(status)) recoverableTotal += 1;
      if (status === "canceled") canceledPackets += 1;
      const log = Array.isArray(packet?.recoveryLog) ? packet.recoveryLog : [];
      recoveredActions += log.length;
      autoRecoveredPackets += log.filter((entry) => entry?.by === "workstream-auto").length;
      for (const gate of Array.isArray(packet?.gateResults) ? packet.gateResults : []) {
        if (gate && (gate.status === "failed" || gate.status === "pending") && gate.blocking && gate.id) {
          blockedGateCounts[gate.id] = (blockedGateCounts[gate.id] || 0) + 1;
        }
      }
      const pktUsage = packet?.usage && typeof packet.usage === "object" ? packet.usage : null;
      if (pktUsage) {
        usageTotals.turns += Number(pktUsage.turns) || 0;
        usageTotals.durationMs += Number(pktUsage.durationMs) || 0;
        usageTotals.inputTokens += Number(pktUsage.inputTokens) || 0;
        usageTotals.outputTokens += Number(pktUsage.outputTokens) || 0;
        usageTotals.totalTokens += Number(pktUsage.totalTokens) || 0;
        if (pktUsage.usageReported) usageTotals.usageReported = true;
        if (pktUsage.costUsd !== undefined && pktUsage.costUsd !== null && Number.isFinite(Number(pktUsage.costUsd))) {
          usageTotals.costUsd += Number(pktUsage.costUsd);
          usageTotals.costReported = true;
        }
      }
    }
  }
  const integratedPackets = Number(packetStatusCounts.integrated ?? 0) + Number(packetStatusCounts.landed ?? 0);
  let healthState = "idle";
  let healthReason = "no active runs";
  if (workstream.status === "archived") {
    healthState = "archived";
    healthReason = "workstream archived";
  } else if (workstream.status === "paused") {
    healthState = "paused";
    healthReason = workstream.pausedReason ?? "paused";
  } else if (active.length) {
    healthState = "running";
    healthReason = `${active.length} active run(s)`;
  } else if (recoverableTotal > 0) {
    healthState = "attention";
    healthReason = `${recoverableTotal} packet(s) need recovery or attention`;
  }
  const recoveryPolicy = normalizeRecoveryPolicy(workstream.recoveryPolicy);
  return {
    id: workstream.id,
    name: workstream.name,
    repo: workstream.repo,
    mode: workstream.mode,
    modeName: workstream.modeSnapshot?.name ?? workstream.modeSummary?.name ?? workstream.mode,
    strategy: workstream.strategy,
    label: workstream.label,
    workUnit: workstream.workUnit,
    timebox: workstream.timebox,
    maxItems: workstream.maxItems,
    maxSlots: workstream.maxSlots,
    priority: Number(workstream.priority ?? 0) || 0,
    tags: Array.isArray(workstream.tags) ? workstream.tags : [],
    verifyCommand: workstream.verifyCommand ?? null,
    recoveryPolicy,
    scope: workstream.scope ?? null,
    status: workstream.status,
    pausedReason: workstream.pausedReason ?? null,
    owner: workstream.owner ?? null,
    team: workstream.team ?? null,
    createdBy: workstream.createdBy ?? null,
    archivedAt: workstream.archivedAt ?? null,
    clonedFrom: workstream.clonedFrom ?? null,
    health: { state: healthState, reason: healthReason, recoverableCount: recoverableTotal, consecutiveFailedRuns: consecutiveFailedRuns(workstream.id, { env, sprintDir }) },
    metrics: {
      totalPackets,
      integratedPackets,
      recoverablePackets: recoverableTotal,
      recoveredActions,
      autoRecoveredPackets,
      canceledPackets,
      successRate: totalPackets ? Math.round((integratedPackets / totalPackets) * 1000) / 1000 : null,
      blockedGates: blockedGateCounts,
      usage: { ...usageTotals, costUsd: usageTotals.costReported ? Math.round(usageTotals.costUsd * 10000) / 10000 : null },
      lastRunAt,
      lastAutoRecoveryAt: workstream.lastAutoRecoveryAt ?? null,
      autoRecoveryCount: Number(workstream.autoRecoveryCount ?? 0) || 0,
    },
    activeRuns: active.map((r) => summarizeWorkstreamRun(r, workstream)),
    recentRuns: recentRuns.map((r) => summarizeWorkstreamRun(r, workstream)),
    runCount: runs.length,
    activeRunCount: active.length,
    finishedRunCount: runs.length - active.length,
    recoverableCount: recoverableTotal,
    packetStatusCounts,
    runStatusCounts,
    editLog: Array.isArray(workstream.editLog) ? workstream.editLog : [],
    pauseLog: Array.isArray(workstream.pauseLog) ? workstream.pauseLog : [],
    createdAt: workstream.createdAt,
    updatedAt: workstream.updatedAt,
    modeSnapshotSummary: workstream.modeSummary ?? summarizeDevMode(workstream.modeSnapshot),
  };
}

export default {
  WORKSTREAM_SCHEMA,
  CLAIM_SCHEMA,
  WORKSTREAM_STRATEGIES,
  canMutateWorkstream,
  workstreamsDir,
  claimsDir,
  workstreamPath,
  readWorkstream,
  listWorkstreams,
  saveWorkstream,
  createWorkstream,
  updateWorkstream,
  pauseWorkstream,
  resumeWorkstream,
  removeWorkstream,
  claimCandidates,
  releaseClaimsForRun,
  releaseExpiredClaims,
  listClaims,
  reconcileClaims,
  runIsUnfinished,
  activeRunsForWorkstream,
  summarizeWorkstreamRun,
  summarizeWorkstream,
  RECOVERABLE_PACKET_STATUSES,
  AUTO_RECOVERABLE_STATUSES,
  DEFAULT_RECOVERY_POLICY,
  normalizeRecoveryPolicy,
  editWorkstream,
  cloneWorkstream,
  archiveWorkstream,
  findRecoverableWorkstreamRun,
  recoverWorkstreamRun,
  cancelWorkstreamRun,
  consecutiveFailedRuns,
  autoRecoverWorkstreamRuns,
  workstreamRunDetail,
};
