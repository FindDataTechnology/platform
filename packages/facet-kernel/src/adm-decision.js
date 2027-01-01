// ── ADM decision record (adm-decision/1) ───────────────────────────────────
//
// 能力装配决策记录：把「目标 + 角色 + 预算 + 当时的 registry 版本 → 选中 /
// 延后 / 排除的能力集快照」固化成一条可 join、可去重、可进数据集的记录。
//
// 纪律（与 capability-assembly.js 同一条）：
//   · 纯函数：零 IO、零 DB；宿主用 work-store 的 `kind="decision"` 落账；
//   · 幂等：decisionId = sha256(taskId + snapshotDigest + registryDigest)；
//     同一工作卡在同一个快照与 registry 版本下重放只会有一条记录；
//   · 不改快照摘要算法：决策记录引用快照 digest，不重算也不覆盖它；
//   · ADM 默认关闭：mode=off/shadow 时 decision 仍是规则快照，proposal 只留痕。

import { createHash } from "node:crypto";
import { REGISTRY_VERSION_SCHEMA } from "./capability-assembly.js";

export const ADM_DECISION_SCHEMA = "adm-decision/1";
export const ADM_MODES = Object.freeze(["off", "shadow", "canary", "enforce"]);
// What actually produced the recorded snapshot: the deterministic rule kernel
// ("rule", the default/fallback) or a constraint-clean ADM proposal ("model",
// enforce only). record.mode keeps the configured FACET_ADM mode.
export const ADM_DECISION_MODES = Object.freeze(["rule", "model"]);
export const ADM_FALLBACK_REASONS = Object.freeze([
  "scorer_unavailable",
  "timeout",
  "invalid_proposal",
  "constraint_violation",
  "error",
]);

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

function sha256(text) {
  return `sha256:${createHash("sha256").update(String(text)).digest("hex")}`;
}

function decisionError(code, message) {
  return Object.assign(new Error(message), { code });
}

function normalizeIdList(rows) {
  return (Array.isArray(rows) ? rows : [])
    .map((row) => (row && typeof row === "object" ? row.id : null))
    .filter((id) => typeof id === "string" && id);
}

function normalizeReasonRows(rows) {
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    id: typeof row?.id === "string" ? row.id : null,
    reason: typeof row?.reason === "string" ? row.reason : null,
  }));
}

/** Stable decision id: same task + same snapshot + same registry ⇒ same id. */
export function admDecisionId({ taskId, snapshotDigest, registryDigest } = {}) {
  if (typeof taskId !== "string" || !taskId.trim()) {
    throw decisionError("INVALID_DECISION_ID_INPUT", "admDecisionId requires a non-empty taskId");
  }
  if (typeof snapshotDigest !== "string" || !snapshotDigest.startsWith("sha256:")) {
    throw decisionError("INVALID_DECISION_ID_INPUT", "admDecisionId requires snapshotDigest (sha256:…)");
  }
  if (typeof registryDigest !== "string" || !registryDigest.startsWith("sha256:")) {
    throw decisionError("INVALID_DECISION_ID_INPUT", "admDecisionId requires registryDigest (sha256:…)");
  }
  return sha256(canonicalJson({ v: 1, taskId, snapshotDigest, registryDigest }));
}

/**
 * Build an adm-decision/1 record from a capability-set/1 snapshot plus the
 * registry version it was assembled from. Throws on malformed inputs rather
 * than writing a record downstream tools cannot verify.
 */
export function buildAdmDecisionRecord({
  taskId,
  snapshot,
  registry,
  mode = "off",
  now = Date.now(),
  domain = "coding",
  admProposal = null,
  fallback = null,
  exploration = false,
  decisionMode = "rule",
} = {}) {
  if (typeof taskId !== "string" || !taskId.trim()) {
    throw decisionError("INVALID_TASK_ID", "adm decision record requires a non-empty taskId");
  }
  if (!isPlainObject(snapshot) || typeof snapshot.digest !== "string" || !snapshot.digest.startsWith("sha256:")) {
    throw decisionError("INVALID_SNAPSHOT", "adm decision record requires a capability-set snapshot with a sha256 digest");
  }
  if (!isPlainObject(registry) || typeof registry.digest !== "string" || !registry.digest.startsWith("sha256:")) {
    throw decisionError("INVALID_REGISTRY", "adm decision record requires a registry-version/1 with a sha256 digest");
  }
  const selectedIds = normalizeIdList(snapshot.selected);
  const goal = String(snapshot.goal ?? "");
  const normalizedMode = ADM_MODES.includes(mode) ? mode : "off";
  const normalizedDecisionMode = ADM_DECISION_MODES.includes(decisionMode) ? decisionMode : "rule";
  return {
    schema: ADM_DECISION_SCHEMA,
    decisionId: admDecisionId({ taskId, snapshotDigest: snapshot.digest, registryDigest: registry.digest }),
    taskId,
    at: Number.isFinite(Number(now)) ? Number(now) : Date.now(),
    domain: typeof domain === "string" && domain.trim() ? domain.trim() : "coding",
    mode: normalizedMode,
    state: {
      goal,
      goalHash: sha256(goal),
      role: typeof snapshot.role === "string" && snapshot.role ? snapshot.role : null,
      budget: { maxTokens: snapshot.budget?.maxTokens ?? null },
    },
    snapshot: {
      digest: snapshot.digest,
      catalogDigest: typeof snapshot.catalogDigest === "string" ? snapshot.catalogDigest : null,
      selectedIds,
    },
    registry: {
      schema: typeof registry.schema === "string" ? registry.schema : REGISTRY_VERSION_SCHEMA,
      digest: registry.digest,
      registryDigest: registry.digest,
      atomCount: Number.isInteger(registry.atomCount) ? registry.atomCount : 0,
    },
    decision: {
      mode: normalizedDecisionMode,
      selectedIds,
      snapshotDigest: snapshot.digest,
      deferred: normalizeReasonRows(snapshot.deferred),
      excluded: normalizeReasonRows(snapshot.excluded),
      exploration: Boolean(exploration),
    },
    admProposal: admProposal ?? null,
    fallback: fallback ?? null,
  };
}

/** Verify shape + decisionId integrity (never trusts a stored id blindly). */
export function validateAdmDecisionRecord(record) {
  const errors = [];
  if (!isPlainObject(record)) return { ok: false, errors: ["decision record must be an object"] };
  if (record.schema !== ADM_DECISION_SCHEMA) errors.push(`record.schema must be '${ADM_DECISION_SCHEMA}'`);
  if (typeof record.taskId !== "string" || !record.taskId.trim()) errors.push("record.taskId must be a non-empty string");
  if (!ADM_MODES.includes(record.mode)) errors.push(`record.mode must be one of ${ADM_MODES.join(" / ")}`);
  if (!Number.isFinite(record.at)) errors.push("record.at must be a finite timestamp");
  if (!isPlainObject(record.state) || typeof record.state.goal !== "string") {
    errors.push("record.state.goal must be a string");
  }
  if (!isPlainObject(record.snapshot) || typeof record.snapshot.digest !== "string" || !record.snapshot.digest.startsWith("sha256:")) {
    errors.push("record.snapshot.digest must be a sha256: string");
  }
  if (!Array.isArray(record.snapshot?.selectedIds)) errors.push("record.snapshot.selectedIds must be an array");
  if (!isPlainObject(record.registry) || typeof record.registry.digest !== "string" || !record.registry.digest.startsWith("sha256:")) {
    errors.push("record.registry.digest must be a sha256: string");
  } else if (record.registry.registryDigest !== undefined && record.registry.registryDigest !== record.registry.digest) {
    errors.push("record.registry.registryDigest must equal record.registry.digest");
  }
  if (!isPlainObject(record.decision)) {
    errors.push("record.decision must be an object");
  } else {
    if (!Array.isArray(record.decision.selectedIds)) errors.push("record.decision.selectedIds must be an array");
    if (record.decision.mode !== undefined && !ADM_DECISION_MODES.includes(record.decision.mode)) {
      errors.push(`record.decision.mode must be one of ${ADM_DECISION_MODES.join(" / ")}`);
    }
    if (record.decision.snapshotDigest !== undefined
      && (typeof record.decision.snapshotDigest !== "string" || record.decision.snapshotDigest !== record.snapshot?.digest)) {
      errors.push("record.decision.snapshotDigest must equal record.snapshot.digest");
    }
    if (!Array.isArray(record.decision.deferred)) errors.push("record.decision.deferred must be an array");
    if (!Array.isArray(record.decision.excluded)) errors.push("record.decision.excluded must be an array");
    if (record.decision.exploration !== undefined && typeof record.decision.exploration !== "boolean") {
      errors.push("record.decision.exploration must be a boolean");
    }
  }
  if (record.admProposal !== null && record.admProposal !== undefined && !isPlainObject(record.admProposal)) {
    errors.push("record.admProposal must be an object or null");
  }
  if (record.fallback !== null && record.fallback !== undefined) {
    if (!isPlainObject(record.fallback)) errors.push("record.fallback must be an object or null");
    else if (typeof record.fallback.reason !== "string" || !record.fallback.reason) {
      errors.push("record.fallback.reason must be a non-empty string");
    } else if (!ADM_FALLBACK_REASONS.includes(record.fallback.reason)) {
      errors.push(`record.fallback.reason must be one of ${ADM_FALLBACK_REASONS.join(" / ")}`);
    }
  }
  if (typeof record.decisionId !== "string" || !record.decisionId.startsWith("sha256:")) {
    errors.push("record.decisionId must be a sha256: string");
  }
  if (errors.length === 0) {
    try {
      const expected = admDecisionId({
        taskId: record.taskId,
        snapshotDigest: record.snapshot.digest,
        registryDigest: record.registry.digest,
      });
      if (expected !== record.decisionId) {
        errors.push("record.decisionId does not match its taskId + snapshot.digest + registry.digest");
      }
    } catch (err) {
      errors.push(`record.decisionId cannot be recomputed: ${err?.message ?? String(err)}`);
    }
  }
  return { ok: errors.length === 0, errors };
}