// Tide workstreams: concurrent, mode-owned execution streams.
//
// A workstream is a pinned development-mode snapshot bound to a repository
// scope. It is not a Sprint: its strategy decides whether it runs batches
// ("Sprint" for fast-sprint), single-item flows (TDD/BDD), a scoped stream
// (DDD) or exploration rounds (Discovery). Multiple workstreams can be active
// at once and share the global 18-slot pool / landing lock.
//
// Work-item claims are atomic files under <dispatch>/claims so two parallel
// workstreams cannot plan the same blueprint story/change at the same time.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { loadDevModeSnapshot, summarizeDevMode } from "./development-modes.js";
import { listSprintRecords, readSprintRecord, refreshSprintStats, saveSprintRecord, sprintStoreDir } from "./facet-sprint.js";
import { isStagedIncompletePacket } from "./development-gates.js";
import { resolveDispatchDir } from "./tide-slot-pool.js";

export const WORKSTREAM_SCHEMA = "tide-workstream/1";
export const CLAIM_SCHEMA = "tide-claim/1";
export const WORKSTREAM_STRATEGIES = ["batch", "per-item", "scope-stream", "exploration-round"];
const ID_RE = /^[a-z][a-z0-9-]{1,63}$/;
const UNFINISHED_PACKET_STATUSES = new Set(["queued", "running", "awaiting_integration"]);
export const RECOVERABLE_PACKET_STATUSES = new Set(["failed", "verify_failed", "merge_conflict", "blocked", "needs_attention", "interrupted"]);
const RECOVERY_LOG_LIMIT = 20;
const DEFAULT_CLAIM_TTL_MS = 24 * 60 * 60 * 1000;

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

export function createWorkstream(input = {}, { env = process.env, dispatchDir = resolveDispatchDir(env), repoRoot = null, overwrite = false } = {}) {
  const id = String(input.id ?? "").trim();
  if (!ID_RE.test(id)) throw workstreamError("WORKSTREAM_ID_INVALID", "workstream id must match /^[a-z][a-z0-9-]{1,63}$/");
  const existing = readWorkstream(id, { dispatchDir });
  if (existing && !overwrite) throw workstreamError("WORKSTREAM_EXISTS", `workstream already exists: ${id}`, { id });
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
  const defaultMaxItems = strategy === "per-item" ? 1 : Math.max(1, Math.min(200, Number(orch.maxItems) || 18));
  const rawMaxItems = input.maxItems ?? orch.maxItems ?? defaultMaxItems;
  const maxItems = strategy === "per-item" ? 1 : Math.max(1, Math.min(200, Number(rawMaxItems) || defaultMaxItems));
  const defaultMaxSlots = strategy === "per-item" ? 4 : 18;
  const maxSlots = Math.max(1, Math.min(18, Number(input.maxSlots ?? defaultMaxSlots) || defaultMaxSlots));
  const name = typeof input.name === "string" && input.name.trim()
    ? input.name.trim().slice(0, 80)
    : `${snapshot.name} · ${scope.blueprint || scope.domain || path.basename(repo)}`;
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
    scope,
    status: input.paused === true ? "paused" : "active",
    ...(existing?.createdAt ? { createdAt: existing.createdAt } : {}),
  };
  return saveWorkstream(record, { dispatchDir });
}

export function updateWorkstream(id, patch = {}, { dispatchDir = resolveDispatchDir() } = {}) {
  const current = readWorkstream(id, { dispatchDir });
  if (!current) throw workstreamError("WORKSTREAM_NOT_FOUND", `workstream not found: ${id}`, { id });
  const next = { ...current, ...patch, id: current.id, schema: WORKSTREAM_SCHEMA };
  return saveWorkstream(next, { dispatchDir });
}

export function pauseWorkstream(id, { dispatchDir = resolveDispatchDir() } = {}) {
  return updateWorkstream(id, { status: "paused" }, { dispatchDir });
}

export function resumeWorkstream(id, { dispatchDir = resolveDispatchDir() } = {}) {
  return updateWorkstream(id, { status: "active" }, { dispatchDir });
}

export function removeWorkstream(id, { dispatchDir = resolveDispatchDir() } = {}) {
  const file = workstreamPath(id, { dispatchDir });
  const existed = fs.existsSync(file);
  if (existed) fs.rmSync(file, { force: true });
  return existed;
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
    const entry = {
      at,
      by: actor,
      ...(reasonNote ? { note: reasonNote } : {}),
      action: "requeue",
      retryKind: plan.retryKind,
      fromStatus: packet.status,
      toStatus: "queued",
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
    scope: workstream.scope ?? null,
    status: workstream.status,
    activeRuns: active.map((r) => summarizeWorkstreamRun(r, workstream)),
    recentRuns: recentRuns.map((r) => summarizeWorkstreamRun(r, workstream)),
    runCount: runs.length,
    activeRunCount: active.length,
    finishedRunCount: runs.length - active.length,
    runStatusCounts,
    createdAt: workstream.createdAt,
    updatedAt: workstream.updatedAt,
    modeSnapshotSummary: workstream.modeSummary ?? summarizeDevMode(workstream.modeSnapshot),
  };
}

export default {
  WORKSTREAM_SCHEMA,
  CLAIM_SCHEMA,
  WORKSTREAM_STRATEGIES,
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
  findRecoverableWorkstreamRun,
  recoverWorkstreamRun,
};
