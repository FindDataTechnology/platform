// Tide method gate execution + document completion checks.
//
// The method layer in `development-methods.js` is declarative. This module is
// the runtime evaluator: it turns `method.gates` into per-packet gate results
// and checks required document deliverables against the packet worktree.
//
// Gates remain part of the single sprint kernel:
//   - packet completion evaluates `result-done`, `documents-required`,
//     `verify-command` and optional shell `command` gates;
//   - the existing serial integration path evaluates `integration-verify`;
//   - manual/judge gates stay pending unless `packet.gateApprovals[gateId]`
//     records an approval; required pending gates block fail-closed.
//
// Document templates are owned by the object-template engine. File documents
// keep the lightweight path/non-empty check; object documents (`format: "object"`)
// are validated as real object instances (template pin, blocks schema, checks,
// refs and review status) through `development-doc-objects.js`.

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { isObjectDocument, validateObjectDocument } from "./development-doc-objects.js";
import { resolvePacketConditions } from "./development-conditions.js";
import { effectiveMethod } from "./development-stage-overrides.js";
import { packetCompletionEvidence } from "./tide-workflow-state.js";

export const GATE_CHECKS = Object.freeze([
  "result-done",
  "documents-required",
  "documents-stage",
  "verify-command",
  "integration-verify",
]);

/** True when a method opts into stage-breakpoint serial execution. */
export function isSerialStageExecution(method = null) {
  return method?.stageExecution === "serial" && Array.isArray(method?.stages) && method.stages.length > 0;
}

/** Packet stage cursor clamped to the declared method stages. */
export function stageIndexForPacket(packet = {}, method = null) {
  const stages = Array.isArray(method?.stages) ? method.stages : [];
  const raw = Number(packet?.stageIndex);
  if (!Number.isInteger(raw)) return 0;
  return Math.max(0, Math.min(stages.length, raw));
}

/** True when a serial-method packet has not yet completed all its stages. */
export function isStagedIncompletePacket(packet = {}, method = null) {
  if (!isSerialStageExecution(method)) return false;
  const stages = Array.isArray(method?.stages) ? method.stages : [];
  const status = String(packet?.status ?? "");
  if (status === "integrated" || status === "landed" || status === "no_changes") return false;
  return stageIndexForPacket(packet, method) < stages.length;
}

/** Merge evaluated gate results into the packet's existing per-gate projection. */
export function mergeGateResults(existing = null, evaluated = []) {
  const base = Array.isArray(existing) ? existing.map((g) => ({ ...g })) : [];
  const next = Array.isArray(evaluated) ? evaluated : [];
  const byId = new Map(next.map((g) => [g.id, g]));
  const merged = base.map((g) => {
    const upd = byId.get(g.id);
    if (!upd) return g;
    byId.delete(g.id);
    return {
      ...g,
      ...upd,
      ...(g.judge && !upd.judge ? { judge: g.judge } : {}),
    };
  });
  for (const g of byId.values()) merged.push({ ...g });
  return merged;
}

const DEFAULT_GATE_CHECK = "result-done";
const MAX_OUTPUT = 800;

function fillTemplate(template, ctx = {}) {
  return String(template ?? "").replace(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g, (_, key) => {
    const value = ctx[key];
    return value === undefined || value === null || value === "" ? "-" : String(value);
  });
}

function tailText(value, max = MAX_OUTPUT) {
  const raw = String(value ?? "").trim();
  return raw.length > max ? raw.slice(-max) : raw;
}

/** Resolve `{sprintId}` / `{packetId}` placeholders in declared document paths. */
export function resolveDocumentPlan(documents = [], ctx = {}) {
  return (Array.isArray(documents) ? documents : []).map((doc) => ({
    id: doc.id,
    title: doc.title ?? doc.id,
    stage: doc.stage ?? null,
    scope: doc.scope ?? "packet",
    required: Boolean(doc.required),
    ...(doc.when ? { when: doc.when } : {}),
    format: doc.format ?? "file",
    template: doc.template ?? null,
    ...(doc.path ? { path: fillTemplate(doc.path, ctx) } : {}),
  }));
}

function whenApplies(doc, packet) {
  if (!doc?.when) return true;
  return resolvePacketConditions(packet).includes(String(doc.when));
}

/** File-level document completion status for one packet worktree. */
export function documentResultsFor({ documents = [], packet = {}, worktree = null } = {}) {
  const root = worktree ? path.resolve(worktree) : null;
  return (Array.isArray(documents) ? documents : []).map((doc) => {
    const applicable = whenApplies(doc, packet);
    const base = {
      id: doc.id,
      title: doc.title ?? doc.id,
      stage: doc.stage ?? null,
      scope: doc.scope ?? "packet",
      required: Boolean(doc.required),
      ...(doc.when ? { when: doc.when } : {}),
      format: doc.format ?? "file",
      path: doc.path ?? null,
      applicable,
      template: doc.template ?? null,
    };
    if (!applicable) return { ...base, status: "not_applicable", detail: `条件 ${doc.when} 未触发` };
    if (isObjectDocument(doc)) {
      const result = validateObjectDocument({ worktree: root, doc });
      return {
        ...base,
        status: result.status,
        detail: result.detail,
        ...(result.object ? { object: result.object } : {}),
      };
    }
    if (!doc.path) return { ...base, status: "unverified", detail: "未声明输出路径，无法做文件级校验" };
    if (!root) return { ...base, status: "missing", detail: "工作树不存在" };
    const target = path.resolve(root, doc.path);
    const inside = target === root || target.startsWith(root + path.sep);
    if (!inside) return { ...base, status: "missing", detail: "文档路径越出工作树" };
    try {
      const stat = fs.statSync(target);
      if (!stat.isFile()) return { ...base, status: "missing", detail: "目标不是文件" };
      if (stat.size <= 0) return { ...base, status: "missing", detail: "文件为空" };
      return { ...base, status: "present", detail: `已产出（${stat.size} bytes）` };
    } catch {
      return { ...base, status: "missing", detail: "文件不存在" };
    }
  });
}

export function summarizeDocumentResults(results = []) {
  const arr = Array.isArray(results) ? results : [];
  const counts = { present: 0, missing: 0, invalid: 0, pending: 0, unverified: 0, not_applicable: 0 };
  for (const r of arr) counts[r.status] = (counts[r.status] || 0) + 1;
  const required = arr.filter((r) => r.required && r.status !== "not_applicable");
  return {
    total: arr.length,
    ...counts,
    required: required.length,
    requiredPresent: required.filter((r) => r.status === "present").length,
    requiredMissing: required.filter((r) => r.status === "missing" || r.status === "invalid" || r.status === "unverified").length,
    allRequiredPresent: required.every((r) => r.status === "present"),
  };
}

export function initialGateResults(method = null) {
  return (Array.isArray(method?.gates) ? method.gates : []).map((gate) => ({
    id: gate.id,
    stage: gate.stage,
    title: gate.title,
    type: gate.type,
    required: Boolean(gate.required),
    ...(gate.check ? { check: gate.check } : {}),
    ...(gate.command ? { command: gate.command } : {}),
    status: "pending",
    blocking: false,
    detail: "等待执行",
  }));
}

function runShellCommand(command, cwd, timeoutMs, executeCommand) {
  if (typeof executeCommand === "function") return executeCommand(command, cwd);
  const res = spawnSync("/bin/sh", ["-c", command], {
    cwd,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
  });
  return { status: res.status, stdout: tailText(res.stdout), stderr: tailText(res.stderr), error: res.error?.message ?? null };
}

function gateCheckOf(gate) {
  if (gate?.type !== "auto") return null;
  return gate.check || DEFAULT_GATE_CHECK;
}

function evaluateAutoGate({
  gate,
  check,
  packet,
  method = null,
  stage = null,
  commit = null,
  documentResults,
  worktree,
  verifyCommand,
  executeCommand,
  timeoutMs,
}) {
  if (check === "integration-verify") {
    return {
      status: "pending",
      blocking: false,
      detail: "等待批次集成器合并并记录集成证据（批次 CI 在 `facet sprint ci` 执行）",
    };
  }
  if (gate.command) {
    if (!worktree || !fs.existsSync(worktree)) {
      return { status: "failed", blocking: Boolean(gate.required), detail: "工作树不存在，无法执行 gate command" };
    }
    const res = runShellCommand(gate.command, worktree, timeoutMs, executeCommand);
    const ok = res.status === 0;
    return {
      status: ok ? "passed" : "failed",
      blocking: Boolean(gate.required) && !ok,
      exitCode: res.status ?? null,
      detail: ok ? `command passed: ${gate.command}` : `command failed (exit ${res.status ?? "?"}): ${tailText((res.stderr || "") + "\n" + (res.stdout || ""))}`,
    };
  }
  if (check === "result-done") {
    // Runtime evidence only. `SPRINT_RESULT: DONE` is advisory and never
    // sufficient by itself: stage completion, committed diff and gate evidence
    // must be present. BLOCKED remains authoritative.
    const mergedCommit = commit ?? {
      ok: true,
      changed: Boolean(packet?.changedFiles?.length || packet?.commitSha),
      commitSha: packet?.commitSha ?? null,
      changedFiles: Array.isArray(packet?.changedFiles) ? packet.changedFiles : [],
    };
    const evidence = packetCompletionEvidence(packet, { method, stage, commit: mergedCommit });
    const blocked = packet?.resultMarker === "BLOCKED" || packet?.status === "blocked";
    const issues = [...evidence.issues];
    if (packet?.resultMarker === "BLOCKED") issues.unshift("packet reported BLOCKED");
    if (blocked && !issues.length) issues.push("packet is blocked");
    if (blocked) {
      // BLOCKED is always a failure regardless of partial evidence.
      if (!issues.includes("packet reported BLOCKED") && !issues.includes("packet is blocked")) issues.push("packet is blocked");
    }
    const ok = !blocked && evidence.ok && issues.length === 0;
    return {
      status: ok ? "passed" : "failed",
      blocking: Boolean(gate.required) && !ok,
      detail: ok
        ? `runtime completion evidence satisfied (marker=${packet?.resultMarker ?? "none"}; evidence=${JSON.stringify(evidence.evidence)})`
        : `completion evidence insufficient: ${issues.join("; ")}`,
      evidence: evidence.evidence,
    };
  }
  if (check === "documents-stage") {
    const stageDocs = (Array.isArray(documentResults) ? documentResults : []).filter(
      (d) => d.required && d.stage === gate.stage && d.status !== "not_applicable",
    );
    if (!stageDocs.length) {
      return { status: "skipped", blocking: false, detail: `阶段 ${gate.stage} 未声明必选文档` };
    }
    const missing = stageDocs.filter((d) => d.status !== "present");
    const ok = missing.length === 0;
    return {
      status: ok ? "passed" : "failed",
      blocking: Boolean(gate.required) && !ok,
      detail: ok
        ? `阶段 ${gate.stage} 必选文档已产出：${stageDocs.map((d) => `${d.id}@${d.path}`).join(", ")}`
        : `阶段 ${gate.stage} 缺少必选文档：${missing.map((d) => `${d.id}${d.path ? `@${d.path}` : "(无 path)"}`).join(", ")}`,
    };
  }
  if (check === "documents-required") {
    const required = (Array.isArray(documentResults) ? documentResults : []).filter((d) => d.required && d.status !== "not_applicable");
    const missing = required.filter((d) => d.status !== "present");
    if (!required.length) {
      return { status: "passed", blocking: false, detail: "模式未声明必选文档" };
    }
    const ok = missing.length === 0;
    return {
      status: ok ? "passed" : "failed",
      blocking: Boolean(gate.required) && !ok,
      detail: ok
        ? `必选文档已产出：${required.map((d) => `${d.id}@${d.path}`).join(", ")}`
        : `缺少必选文档：${missing.map((d) => `${d.id}${d.path ? `@${d.path}` : "(无 path)"}`).join(", ")}`,
    };
  }
  if (check === "verify-command") {
    if (!verifyCommand) return { status: "skipped", blocking: false, detail: "未配置 verify command" };
    if (!worktree || !fs.existsSync(worktree)) {
      return { status: "failed", blocking: Boolean(gate.required), detail: "工作树不存在，无法执行 verify command" };
    }
    const res = runShellCommand(verifyCommand, worktree, timeoutMs, executeCommand);
    const ok = res.status === 0;
    return {
      status: ok ? "passed" : "failed",
      blocking: Boolean(gate.required) && !ok,
      exitCode: res.status ?? null,
      detail: ok ? `verify command passed: ${verifyCommand}` : `verify command failed (exit ${res.status ?? "?"}): ${tailText((res.stderr || "") + "\n" + (res.stdout || ""))}`,
    };
  }
  return { status: "failed", blocking: Boolean(gate.required), detail: `unknown gate check: ${check}` };
}

/** Normalize a stored manual/judge gate approval (supports legacy boolean true). */
export function gateApprovalInfo(packet, gateId) {
  const raw = packet?.gateApprovals?.[gateId];
  if (raw === true) return { approved: true, by: null, note: null, at: null };
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return {
      approved: raw.approved !== false,
      by: raw.by ?? null,
      note: raw.note ?? null,
      at: raw.at ?? null,
    };
  }
  return { approved: false, by: null, note: null, at: null };
}

/** Required non-integration gates that are still failed/pending/blocking. */
export function hasBlockingGateFailures(packet, { ignoreIds = ["integration"] } = {}) {
  const ignore = new Set(ignoreIds);
  const gates = Array.isArray(packet?.gateResults) ? packet.gateResults : [];
  return gates.some((g) => {
    if (!g || ignore.has(g.id)) return false;
    if (g.status === "passed" || g.status === "skipped") return false;
    return Boolean(g.required ?? g.blocking);
  });
}

/**
 * Record a human/judge decision for a manual/judge gate and update the packet's
 * stored gate result + status. Approving the last blocking gate moves a
 * `verify_failed` packet back to `awaiting_integration`; revoking a required
 * approval moves an `awaiting_integration` packet back to `verify_failed`.
 * Auto gates cannot be manually approved, and integrated/landed packets are
 * frozen so audit history cannot diverge from shipped code.
 */
export function applyGateDecision({
  packet,
  method,
  gateId,
  approved,
  by = "operator",
  note = "",
  now = Date.now(),
} = {}) {
  const id = String(gateId ?? "").trim();
  const gates = Array.isArray(method?.gates) ? method.gates : [];
  const gate = gates.find((g) => g.id === id);
  if (!gate) {
    throw Object.assign(new Error(`gate not found: ${id}`), { code: "GATE_NOT_FOUND", details: { gateId: id } });
  }
  if (gate.type === "auto") {
    throw Object.assign(new Error(`gate ${id} is auto and cannot be manually approved`), {
      code: "GATE_NOT_APPROVABLE",
      details: { gateId: id, type: gate.type },
    });
  }
  if (!packet || typeof packet !== "object") {
    throw Object.assign(new Error("packet is required"), { code: "PACKET_NOT_FOUND" });
  }
  if (packet.status === "integrated" || packet.status === "landed") {
    throw Object.assign(new Error(`packet ${packet.id ?? ""} is already ${packet.status}; approvals are frozen`), {
      code: "PACKET_ALREADY_INTEGRATED",
      details: { packetId: packet.id ?? null, status: packet.status },
    });
  }
  const approvedBool = Boolean(approved);
  const at = new Date(Number.isFinite(Number(now)) ? Number(now) : Date.now()).toISOString();
  const actor = String(by ?? "").trim().slice(0, 80) || "operator";
  const message = String(note ?? "").trim().slice(0, 500);
  const entry = { approved: approvedBool, by: actor, note: message, at };
  packet.gateApprovals = { ...(packet.gateApprovals ?? {}), [id]: entry };
  packet.gateApprovalLog = [
    ...(Array.isArray(packet.gateApprovalLog) ? packet.gateApprovalLog : []),
    { gateId: id, ...entry },
  ].slice(-100);

  let gateResult = null;
  if (Array.isArray(packet.gateResults)) {
    packet.gateResults = packet.gateResults.map((g) => {
      if (g.id !== id) return g;
      gateResult = {
        ...g,
        status: approvedBool ? "passed" : "pending",
        blocking: approvedBool ? false : Boolean(gate.required),
        detail: approvedBool
          ? `已由 ${actor} 批准${message ? `：${message}` : ""}`
          : `需要 ${gate.type} 裁决，等待 gateApprovals.${id}`,
      };
      return gateResult;
    });
  }

  const blocking = (Array.isArray(packet.gateResults) ? packet.gateResults : []).filter(
    (g) => g && g.required && g.blocking && g.status !== "passed" && g.status !== "skipped",
  );
  let statusChanged = false;
  if (Array.isArray(packet.gateResults) && packet.gateResults.length) {
    const stages = Array.isArray(method?.stages) ? method.stages : [];
    const midStages = isSerialStageExecution(method) && stageIndexForPacket(packet, method) < stages.length - 1;
    if (approvedBool && blocking.length === 0 && packet.status === "verify_failed" && packet.resultMarker !== "BLOCKED") {
      // Serial staged packets resume the next stage instead of jumping straight
      // to integration when only an intermediate gate was blocking them.
      packet.status = midStages ? "queued" : "awaiting_integration";
      packet.lastError = null;
      if (!midStages && isSerialStageExecution(method)) {
        const lastIdx = stages.length - 1;
        packet.stageIndex = stages.length;
        const results = Array.isArray(packet.stageResults) ? [...packet.stageResults] : [];
        if (results[lastIdx]) results[lastIdx] = { ...results[lastIdx], status: "passed", gateBlocking: [] };
        packet.stageResults = results;
      }
      statusChanged = true;
    } else if (!approvedBool && blocking.length > 0 && packet.status === "awaiting_integration") {
      packet.status = "verify_failed";
      packet.lastError = "method gate failed: " + blocking.map((g) => `${g.id} (${g.detail})`).join("; ").slice(-800);
      statusChanged = true;
    }
  }
  return {
    ok: true,
    gateId: id,
    approved: approvedBool,
    approval: entry,
    gateResult,
    statusChanged,
    packetStatus: packet.status,
    blocking: blocking.map((g) => g.id),
  };
}

/**
 * Evaluate all method gates for one packet at completion time.
 * Returns both document and gate results; callers persist them on the packet.
 */
export function evaluatePacketGates({
  method = null,
  documents = [],
  packet = {},
  worktree = null,
  verifyCommand = null,
  executeCommand = null,
  timeoutMs = 120_000,
  stage = null,
  commit = null,
} = {}) {
  const documentResults = documentResultsFor({ documents, packet, worktree });
  const allGates = Array.isArray(method?.gates) ? method.gates : [];
  const stageFilter = typeof stage === "string" && stage.trim() ? stage.trim() : null;
  const gates = stageFilter ? allGates.filter((gate) => gate.stage === stageFilter) : allGates;
  const gateResults = gates.map((gate) => {
    const base = {
      id: gate.id,
      stage: gate.stage,
      title: gate.title,
      type: gate.type,
      required: Boolean(gate.required),
      ...(gate.check ? { check: gate.check } : {}),
      ...(gate.command ? { command: gate.command } : {}),
    };
    if (gate.type !== "auto") {
      const approval = gateApprovalInfo(packet, gate.id);
      const approved = approval.approved === true;
      return {
        ...base,
        status: approved ? "passed" : "pending",
        blocking: Boolean(gate.required) && !approved,
        detail: approved
          ? `已由 ${approval.by || "人工/judge"} 批准${approval.note ? `：${approval.note}` : ""}`
          : `需要 ${gate.type} 裁决，等待 gateApprovals.${gate.id}`,
      };
    }
    const check = gateCheckOf(gate);
    const evaluated = evaluateAutoGate({
      gate,
      check,
      packet,
      method,
      stage: stageFilter,
      commit,
      documentResults,
      worktree,
      verifyCommand,
      executeCommand,
      timeoutMs,
    });
    return { ...base, check, ...evaluated };
  });
  const blocking = gateResults.filter((g) => g.required && g.blocking);
  return {
    ok: blocking.length === 0,
    documentResults,
    gateResults,
    blocking,
    ...(stageFilter ? { stage: stageFilter } : {}),
  };
}

/** Update integration-stage gates after the serial integration path ran. */
export function applyIntegrationGateResults({ method = null, packet, passed = false, pending = false, status = null, detail = "" } = {}) {
  if (!packet || typeof packet !== "object") return null;
  const gateStatus = status ?? (pending ? "pending" : passed ? "passed" : "failed");
  const existing = Array.isArray(packet.gateResults) && packet.gateResults.length
    ? packet.gateResults
    : initialGateResults(method);
  const next = existing.map((gate) => {
    const isIntegration = gate.check === "integration-verify" || gate.id === "integration";
    if (!isIntegration) return gate;
    return {
      ...gate,
      status: gateStatus,
      blocking: Boolean(gate.required) && gateStatus === "failed",
      detail: detail || (gateStatus === "passed" ? "串行集成与验证通过" : gateStatus === "pending" ? "合并进集成分支，等待集中验证" : "串行集成或验证失败"),
      updatedAt: Date.now(),
    };
  });
  packet.gateResults = next;
  return next;
}

export function summarizeGateResults(results = []) {
  const arr = Array.isArray(results) ? results : [];
  const counts = { passed: 0, failed: 0, pending: 0, skipped: 0, declared: 0 };
  for (const r of arr) counts[r.status] = (counts[r.status] || 0) + 1;
  const required = arr.filter((r) => r.required);
  return {
    total: arr.length,
    ...counts,
    required: required.length,
    requiredPassed: required.filter((r) => r.status === "passed" || r.status === "skipped").length,
    requiredFailed: required.filter((r) => r.status === "failed").length,
    requiredPending: required.filter((r) => r.status === "pending").length,
    blocking: required.filter((r) => r.blocking).map((r) => r.id),
  };
}

const DONE_PACKET_STATUSES = new Set(["integrated", "no_changes"]);
const BLOCKED_PACKET_STATUSES = new Set(["blocked", "failed", "verify_failed", "merge_conflict", "needs_attention"]);

function stageResultProjection(res) {
  if (!res || typeof res !== "object") return {};
  return {
    ...(res.marker ? { marker: res.marker } : {}),
    ...(res.summary ? { summary: String(res.summary).slice(0, 300) } : {}),
    ...(res.commitSha ? { commitSha: res.commitSha } : {}),
    ...(Array.isArray(res.gateBlocking) && res.gateBlocking.length ? { gateBlocking: [...res.gateBlocking] } : {}),
    ...(res.detail ? { detail: String(res.detail).slice(0, 500) } : {}),
  };
}

/**
 * Derive a per-stage progress view from the packet status and gate results.
 * This is a read-side projection; it never mutates the packet.
 */
export function deriveStageProgress(method = null, packet = {}) {
  const effective = effectiveMethod(method, packet?.stageOverrides);
  const stages = Array.isArray(effective?.stages) ? effective.stages : [];
  if (!stages.length) return [];
  const status = String(packet?.status ?? "queued");
  const results = Array.isArray(packet?.stageResults) ? packet.stageResults : [];
  if (DONE_PACKET_STATUSES.has(status)) {
    return stages.map((s, i) => ({
      id: s.id,
      title: s.title,
      status: "done",
      ...(s.method ? { method: s.method } : {}),
      ...(Array.isArray(s.practices) && s.practices.length ? { practices: [...s.practices] } : {}),
      ...(s.role ? { role: s.role } : {}),
      ...(s.overrideNote ? { overrideNote: s.overrideNote } : {}),
      ...stageResultProjection(results[i]),
    }));
  }
  if (isSerialStageExecution(method)) {
    const idx = stageIndexForPacket(packet, method);
    return stages.map((s, i) => {
      let stageStatus = "pending";
      if (i < idx || idx >= stages.length) {
        stageStatus = "done";
      } else if (i === idx) {
        const res = results[i];
        const resBlocked = Boolean(res && (res.status === "blocked" || res.status === "failed"));
        if (status === "verify_failed" || status === "blocked" || status === "failed") stageStatus = "blocked";
        else if (status === "queued" || status === "interrupted" || status === "running") stageStatus = resBlocked ? "blocked" : "current";
        else stageStatus = "current";
      }
      return {
        id: s.id,
        title: s.title,
        status: stageStatus,
        ...(s.method ? { method: s.method } : {}),
        ...(Array.isArray(s.practices) && s.practices.length ? { practices: [...s.practices] } : {}),
        ...(s.role ? { role: s.role } : {}),
        ...(s.overrideNote ? { overrideNote: s.overrideNote } : {}),
        ...stageResultProjection(results[i]),
      };
    });
  }
  let currentIndex = 0;
  let currentStatus = "current";
  if (status === "queued") {
    currentIndex = 0;
  } else if (status === "running") {
    currentIndex = Math.min(1, stages.length - 1);
  } else if (status === "awaiting_integration") {
    currentIndex = stages.length - 1;
  } else if (BLOCKED_PACKET_STATUSES.has(status) || status === "interrupted") {
    const failedGate = (Array.isArray(packet?.gateResults) ? packet.gateResults : []).find((g) => g.status === "failed" || (g.status === "pending" && g.blocking));
    const byId = failedGate ? stages.findIndex((s) => s.id === failedGate.stage) : -1;
    currentIndex = byId >= 0 ? byId : Math.min(1, stages.length - 1);
    currentStatus = status === "interrupted" ? "current" : "blocked";
  }
  return stages.map((s, i) => ({
    id: s.id,
    title: s.title,
    status: i < currentIndex ? "done" : i === currentIndex ? currentStatus : "pending",
    ...(s.method ? { method: s.method } : {}),
    ...(Array.isArray(s.practices) && s.practices.length ? { practices: [...s.practices] } : {}),
    ...(s.role ? { role: s.role } : {}),
    ...(s.overrideNote ? { overrideNote: s.overrideNote } : {}),
    ...stageResultProjection(results[i]),
  }));
}

/**
 * Derive the stage/role currently responsible for a packet (blocked stage
 * first, otherwise the current stage). Read-side projection only.
 */
export function deriveStageResponsibility(method = null, packet = {}) {
  const effective = effectiveMethod(method, packet?.stageOverrides);
  const stages = Array.isArray(effective?.stages) ? effective.stages : [];
  if (!stages.length) return null;
  const progress = deriveStageProgress(method, packet);
  const active = progress.find((s) => s.status === "blocked") || progress.find((s) => s.status === "current");
  if (!active) return null;
  const stage = stages.find((s) => s.id === active.id) || null;
  const roleId = stage?.role ?? active.role ?? null;
  const role = roleId && Array.isArray(method?.roles) ? method.roles.find((r) => r.id === roleId) ?? null : null;
  return {
    stage: active.id,
    stageTitle: active.title ?? null,
    stageStatus: active.status,
    ...(roleId ? { role: roleId } : {}),
    ...(role ? { roleTitle: role.title ?? null, responsibility: role.responsibility ?? null } : {}),
  };
}

export function summarizeStageProgress(progress = []) {
  const arr = Array.isArray(progress) ? progress : [];
  const current = arr.find((s) => s.status === "current" || s.status === "blocked") || null;
  return {
    total: arr.length,
    done: arr.filter((s) => s.status === "done").length,
    current: current ? { id: current.id, title: current.title, status: current.status } : null,
    blocked: arr.filter((s) => s.status === "blocked").length,
  };
}

export default {
  GATE_CHECKS,
  isSerialStageExecution,
  stageIndexForPacket,
  isStagedIncompletePacket,
  mergeGateResults,
  resolveDocumentPlan,
  documentResultsFor,
  summarizeDocumentResults,
  initialGateResults,
  gateApprovalInfo,
  hasBlockingGateFailures,
  applyGateDecision,
  evaluatePacketGates,
  applyIntegrationGateResults,
  summarizeGateResults,
  deriveStageProgress,
  summarizeStageProgress,
};