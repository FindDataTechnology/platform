// ── Artifact-driven Goal Loop gate (goal-loop-artifact-gate/1) ──────────────
//
// The thin bridge between the goal control plane and the Artifact Ledger:
//   · evaluateArtifactGate — pure: declared artifact requirements vs actual
//     artifact revisions, review state and file freshness;
//   · loadArtifactGate — reads the Artifact Ledger and runs the pure gate;
//   · registerGoalArtifactsFromRound — auto-registers path-backed artifacts
//     produced by a round (never fakes review/approval/publish);
//   · gap candidates turn missing/stale/request_change artifacts into normal
//     evidence-backed goal candidates so the next round can act on them.
//
// Honesty rules: an artifact in_review / approved never counts as published; a
// missing or modified file never counts as fresh; the loop never auto-approves.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  ARTIFACT_CONTENT_MAX_CHARS,
  annotateArtifactFreshness,
  deriveArtifactReviewState,
} from "./artifact-ledger.js";
import { probeArtifactPath } from "./artifact-freshness.js";
import { normalizeCandidate } from "./goal-loop.js";

export const GOAL_ARTIFACT_GATE_SCHEMA = "goal-loop-artifact-gate/1";

const STATUS_RANK = Object.freeze({ draft: 1, in_review: 2, approved: 3, published: 4 });
const TEXT_CONTENT_EXTENSIONS = new Set([
  "html",
  "htm",
  "md",
  "mdx",
  "markdown",
  "txt",
  "mmd",
  "mermaid",
  "puml",
  "plantuml",
  "d2",
  "dot",
  "svg",
  "json",
  "yaml",
  "yml",
  "js",
  "mjs",
  "cjs",
  "ts",
  "tsx",
  "jsx",
  "css",
  "csv",
]);

function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function boundedCandidateId(raw) {
  let id = String(raw ?? "")
    .trim()
    .replace(/[^A-Za-z0-9._:-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!id) id = "artifact-gap";
  if (!/^[A-Za-z0-9]/.test(id)) id = `a-${id}`;
  if (id.length <= 80) return id;
  const hash = crypto.createHash("sha1").update(id).digest("hex").slice(0, 6);
  return `${id.slice(0, 73)}-${hash}`;
}

function statusSatisfies(actualStatus, requiredStatus) {
  if (actualStatus === "archived" || actualStatus === "changes_requested") return false;
  if (requiredStatus === "draft") return Boolean(STATUS_RANK[actualStatus]);
  return (STATUS_RANK[actualStatus] ?? 0) >= (STATUS_RANK[requiredStatus] ?? 99);
}

function mapById(items) {
  const out = new Map();
  if (!items) return out;
  if (items instanceof Map) {
    for (const [key, value] of items.entries()) if (value) out.set(key, value);
    return out;
  }
  if (Array.isArray(items)) {
    for (const item of items) {
      const id = nonEmpty(item?.id ?? item?.artifactId);
      if (id) out.set(id, item);
    }
    return out;
  }
  if (typeof items === "object") {
    for (const [key, value] of Object.entries(items)) {
      if (!value) continue;
      out.set(nonEmpty(value.id ?? value.artifactId) ?? key, value);
    }
  }
  return out;
}

function reviewNotes(reviews, artifact) {
  if (!Array.isArray(reviews) || !artifact) return [];
  const revision = Number(artifact.revision ?? 0);
  const version = artifact.version ?? "";
  return reviews
    .filter((r) => r && r.artifactId === artifact.id)
    .filter((r) => Number(r.revision) === revision && (!r.version || r.version === version))
    .filter((r) => r.decision === "request_change" || r.decision === "reject")
    .slice()
    .sort((a, b) => Number(a.createdAt ?? 0) - Number(b.createdAt ?? 0));
}

function candidateForGap({ requirement, artifact, state, reviewState, freshness, notes, checkedAt }) {
  const revision = artifact?.revision ?? 0;
  const latest = reviewState?.latestDecision ?? null;
  const reviewSuffix = latest?.decision === "request_change" || latest?.decision === "reject" ? `:${latest.reviewId ?? latest.createdAt ?? ""}` : "";
  const id = boundedCandidateId(`artifact:${requirement.id}:${state}:r${revision}${reviewSuffix}`);
  const titleByState = {
    missing: `补齐产出物：${requirement.title || requirement.id}`,
    archived: `恢复或替代已归档产出物：${requirement.title || requirement.id}`,
    rejected: `按驳回意见重做产出物：${requirement.title || requirement.id}`,
    changes_requested: `按评审意见修订产出物：${requirement.title || requirement.id}`,
    revision_too_low: `推进产出物修订到 r${requirement.minRevision}：${requirement.title || requirement.id}`,
    missing_file: `补齐产出物文件并登记：${requirement.title || requirement.id}`,
    stale: `更新已漂移的产出物文件：${requirement.title || requirement.id}`,
    draft: `将产出物提交评审：${requirement.title || requirement.id}`,
    status_below_required: `推进产出物到 ${requirement.requiredStatus}：${requirement.title || requirement.id}`,
  };
  const [value, riskReduction, cost] =
    state === "changes_requested" || state === "rejected"
      ? [9, 6, 2]
      : state === "missing"
        ? [8, 5, 2]
        : state === "stale" || state === "missing_file"
          ? [7, 4, 1]
          : state === "archived"
            ? [7, 5, 2]
            : [6, 3, 1];
  const evidence = [
    `产出物要求：${requirement.id} 必须达到 ${requirement.requiredStatus}${requirement.requireFresh ? " 且文件新鲜" : ""}${requirement.minRevision > 1 ? `，revision >= ${requirement.minRevision}` : ""}`,
    artifact
      ? `当前状态：status=${artifact.status} revision=${artifact.revision}${artifact.path ? ` path=${artifact.path}` : ""}`
      : "当前状态：账本中尚未登记",
  ];
  if (freshness?.state) evidence.push(`新鲜度：${freshness.state}${freshness.reason ? `（${freshness.reason}）` : ""}`);
  for (const note of notes.slice(-3)) {
    evidence.push(`评审意见（${note.decision} by ${note.actor ?? "unknown"}）：${note.note || "(无说明)"}`);
  }
  if (requirement.description) evidence.push(`目标说明：${requirement.description}`);
  if (requirement.path) evidence.push(`目标文件（相对仓库）：${requirement.path}`);
  evidence.push(`gate 检查时间：${checkedAt}`);
  return normalizeCandidate({
    id,
    title: titleByState[state] ?? `处理产出物缺口：${requirement.title || requirement.id}`,
    evidence,
    value,
    riskReduction,
    cost,
    ...(requirement.path ? { scope: [requirement.path] } : {}),
    metadata: {
      source: "artifact_requirement",
      artifactId: requirement.id,
      state,
      requiredStatus: requirement.requiredStatus,
      revision: artifact?.revision ?? null,
      reviewId: latest?.reviewId ?? null,
      reviewDecision: latest?.decision ?? null,
    },
  });
}

function unavailableRequirementResult(requirement, message) {
  return {
    id: requirement.id,
    title: requirement.title ?? null,
    ok: false,
    state: "unchecked",
    actionable: false,
    waiting: false,
    message,
    requiredStatus: requirement.requiredStatus,
    actualStatus: null,
    revision: null,
    reviewState: null,
    freshness: null,
    reviewNotes: [],
    path: requirement.path ?? null,
    candidateId: null,
  };
}

/**
 * Pure artifact gate. Callers pass preloaded artifacts/reviews and a probe
 * callback `(filePath, requirement) => { exists, mtimeMs?, ... }`.
 */
export function evaluateArtifactGate({
  requirements = [],
  artifacts = {},
  reviews = {},
  probeArtifact = null,
  checkedAt = new Date().toISOString(),
} = {}) {
  const reqs = Array.isArray(requirements) ? requirements : [];
  const byId = mapById(artifacts);
  const reviewMap = reviews instanceof Map ? reviews : new Map(Object.entries(reviews ?? {}));
  const results = [];
  const gaps = [];

  for (const requirement of reqs) {
    const artifact = byId.get(requirement.id) ?? null;
    const reviewsFor = artifact ? reviewMap.get(requirement.id) ?? [] : [];
    const notes = reviewNotes(reviewsFor, artifact);
    const reviewState = artifact ? deriveArtifactReviewState(artifact, reviewsFor) : null;
    let freshness = null;
    if (artifact) {
      freshness = annotateArtifactFreshness(
        artifact,
        typeof probeArtifact === "function" ? (filePath, art) => probeArtifact(filePath, requirement, art) : null,
        checkedAt,
      ).freshness;
    }
    const latestDecision = reviewState?.latestDecision ?? null;
    const revision = Number(artifact?.revision ?? 0);
    let state = "satisfied";
    let actionable = false;
    let waiting = false;
    let message = "已达到要求状态且通过评审/新鲜度检查";

    if (!artifact) {
      state = "missing";
      actionable = true;
      message = "产出物尚未登记到 Artifact Ledger";
    } else if (artifact.status === "archived") {
      state = "archived";
      actionable = true;
      message = "产出物已归档，不能继续满足目标要求";
    } else if (latestDecision?.decision === "reject") {
      state = "rejected";
      actionable = true;
      message = `当前修订被驳回：${latestDecision.note || "(无说明)"}`;
    } else if (latestDecision?.decision === "request_change") {
      state = "changes_requested";
      actionable = true;
      message = `评审要求修改：${latestDecision.note || "(无说明)"}`;
    } else if (revision < Number(requirement.minRevision ?? 1)) {
      state = "revision_too_low";
      actionable = true;
      message = `当前 revision ${revision} 低于要求 r${requirement.minRevision}`;
    } else if (requirement.requireFresh && artifact.path && freshness?.state === "missing") {
      state = "missing_file";
      actionable = true;
      message = "产出物声明的文件不存在";
    } else if (requirement.requireFresh && artifact.path && freshness?.state !== "ok") {
      state = "stale";
      actionable = true;
      message = "产出物文件与账本记录不一致（内容漂移或登记后被修改）";
    } else if (!statusSatisfies(artifact.status, requirement.requiredStatus)) {
      if (artifact.status === "in_review" && requirement.requiredStatus !== "draft") {
        state = "awaiting_review";
        waiting = true;
        message = "产出物已提交评审，等待评审决定";
      } else if (artifact.status === "approved" && requirement.requiredStatus === "published") {
        state = "awaiting_publish";
        waiting = true;
        message = "产出物已通过评审，等待发布";
      } else if (artifact.status === "draft") {
        state = "draft";
        actionable = true;
        message = `产出物仍是 draft，需要达到 ${requirement.requiredStatus}`;
      } else {
        state = "status_below_required";
        actionable = true;
        message = `产出物状态 ${artifact.status} 未达到 ${requirement.requiredStatus}`;
      }
    }

    const ok = state === "satisfied";
    const candidate = actionable
      ? candidateForGap({ requirement, artifact, state, reviewState, freshness, notes, checkedAt })
      : null;
    if (candidate) gaps.push(candidate);
    results.push({
      id: requirement.id,
      title: requirement.title ?? artifact?.title ?? null,
      ok,
      state,
      actionable,
      waiting,
      message,
      requiredStatus: requirement.requiredStatus,
      actualStatus: artifact?.status ?? null,
      revision: artifact?.revision ?? null,
      reviewState: reviewState?.state ?? null,
      freshness: freshness?.state ?? null,
      freshnessReason: freshness?.reason ?? null,
      reviewNotes: notes.map((n) => ({ decision: n.decision, note: n.note ?? "", actor: n.actor ?? null, reviewId: n.reviewId ?? null })),
      path: artifact?.path ?? requirement.path ?? null,
      candidateId: candidate?.id ?? null,
    });
  }

  const satisfied = results.filter((r) => r.ok).length;
  const actionable = results.filter((r) => r.actionable).length;
  const waiting = results.filter((r) => r.waiting).length;
  const waitingStates = new Set(results.filter((r) => r.waiting).map((r) => r.state));
  let waitingReason = null;
  if (waiting > 0) waitingReason = "awaiting_artifacts_review";
  if (waitingStates.has("awaiting_publish") && waitingStates.size === 1) waitingReason = "awaiting_artifacts_publish";
  const declared = results.length;
  return {
    schema: GOAL_ARTIFACT_GATE_SCHEMA,
    ok: declared === 0 || satisfied === declared,
    declared,
    satisfied,
    waiting,
    actionable,
    unchecked: 0,
    waitingReason,
    checkedAt,
    requirements: results,
    gaps,
  };
}

function unavailableGate(requirements, reason, error = null) {
  const reqs = Array.isArray(requirements) ? requirements : [];
  return {
    schema: GOAL_ARTIFACT_GATE_SCHEMA,
    ok: false,
    declared: reqs.length,
    satisfied: 0,
    waiting: 0,
    actionable: 0,
    unchecked: reqs.length,
    waitingReason: reason,
    ...(error ? { error: String(error) } : {}),
    checkedAt: new Date().toISOString(),
    requirements: reqs.map((req) => unavailableRequirementResult(req, reason)),
    gaps: [],
  };
}

export async function loadArtifactGate({
  goal,
  artifactStore = null,
  tenantId = "default",
  baseDir = null,
  probe = probeArtifactPath,
  now = Date.now,
} = {}) {
  const requirements = goal?.contract?.artifacts ?? [];
  if (!Array.isArray(requirements) || requirements.length === 0) {
    return evaluateArtifactGate({ requirements: [], checkedAt: new Date(typeof now === "function" ? now() : now).toISOString() });
  }
  if (!artifactStore) return unavailableGate(requirements, "artifact_gate_unavailable", "artifact_store_unavailable");
  try {
    const artifacts = {};
    const reviews = {};
    for (const requirement of requirements) {
      const artifact = await artifactStore.getArtifact({ tenantId, artifactId: requirement.id });
      if (!artifact) continue;
      artifacts[requirement.id] = artifact;
      reviews[requirement.id] = await artifactStore.listReviews({ tenantId, artifactId: requirement.id });
    }
    const checkedAt = new Date(typeof now === "function" ? now() : now).toISOString();
    return evaluateArtifactGate({
      requirements,
      artifacts,
      reviews,
      probeArtifact: (filePath) => probe(filePath, { baseDir }),
      checkedAt,
    });
  } catch (err) {
    return unavailableGate(requirements, "artifact_gate_unavailable", err?.message ?? String(err));
  }
}

function readTextContent(absPath, stat) {
  const ext = path.extname(absPath).slice(1).toLowerCase();
  if (!TEXT_CONTENT_EXTENSIONS.has(ext)) return null;
  if (!stat.isFile() || stat.size > ARTIFACT_CONTENT_MAX_CHARS) return null;
  try {
    return fs.readFileSync(absPath, "utf8");
  } catch {
    return null;
  }
}

/**
 * Register/update all path-backed artifacts declared by the goal after a work
 * round. New or changed artifacts move to `in_review`; unchanged published
 * artifacts keep their status. Never approves or publishes.
 */
export async function registerGoalArtifactsFromRound({
  goal,
  round = null,
  artifactStore = null,
  tenantId = "default",
  repoRoot = process.cwd(),
  actor = null,
  now = Date.now,
} = {}) {
  const requirements = goal?.contract?.artifacts ?? [];
  const registered = [];
  const missingFiles = [];
  const skipped = [];
  if (!Array.isArray(requirements) || requirements.length === 0) {
    return { registered, missingFiles, skipped, errors: [], ok: true };
  }
  if (!artifactStore) {
    return {
      registered,
      missingFiles,
      skipped,
      errors: [{ code: "ARTIFACT_STORE_REQUIRED", message: "artifactStore 不可用，无法登记声明产出物" }],
      ok: false,
    };
  }
  const ms = typeof now === "function" ? now() : Number(now);
  const effectiveActor = nonEmpty(actor) ?? (round ? `goal-loop:${goal.goalId}:r${round.roundNumber}` : `goal-loop:${goal.goalId}`);
  for (const requirement of requirements) {
    if (!requirement.path) {
      skipped.push({ artifactId: requirement.id, reason: "no_path_declared" });
      continue;
    }
    const absPath = path.isAbsolute(requirement.path)
      ? requirement.path
      : path.resolve(repoRoot, requirement.path);
    let stat;
    try {
      stat = fs.statSync(absPath);
      if (!stat.isFile()) throw new Error("not a file");
    } catch {
      missingFiles.push({ artifactId: requirement.id, path: requirement.path });
      continue;
    }
    try {
      const existing = await artifactStore.getArtifact({ tenantId, artifactId: requirement.id });
      const content = readTextContent(absPath, stat);
      const raw = { id: requirement.id, path: absPath };
      if (requirement.title) raw.title = requirement.title;
      else if (!existing) raw.title = requirement.id;
      if (requirement.kind) raw.kind = requirement.kind;
      else if (!existing) raw.kind = "document";
      if (requirement.audience) raw.audience = requirement.audience;
      if (requirement.description) raw.summary = requirement.description;
      if (Array.isArray(requirement.sources) && requirement.sources.length) {
        raw.sources = [...new Set([...requirement.sources, `goal:${goal.goalId}`])];
      } else if (!existing) {
        raw.sources = [`goal:${goal.goalId}`];
      }
      if (Array.isArray(requirement.evidence) && requirement.evidence.length) raw.evidence = requirement.evidence;
      if (Array.isArray(requirement.tags) && requirement.tags.length) raw.tags = requirement.tags;
      if (content !== null) raw.content = content;
      if (!existing) {
        raw.status = "in_review";
        raw.metadata = { declaredBy: "goal-loop", goalId: goal.goalId };
      } else if (content === null) {
        // Binary path-backed artifacts cannot use content fingerprints; file
        // size + mtime make a real file change observable as a new revision.
        raw.metadata = { ...(existing.metadata ?? {}), fileSize: stat.size, fileMtimeMs: Math.trunc(stat.mtimeMs) };
      }
      let saved = await artifactStore.saveArtifact({ tenantId, raw, actor: effectiveActor, now: ms });
      let promoted = false;
      if (existing && saved.status === "draft" && saved.revision > existing.revision) {
        saved = await artifactStore.saveArtifact({
          tenantId,
          raw: { id: requirement.id, status: "in_review" },
          actor: effectiveActor,
          now: ms,
        });
        promoted = true;
      }
      const changed = !existing || saved.revision !== existing.revision;
      registered.push({
        artifactId: requirement.id,
        revision: saved.revision,
        version: saved.version,
        status: saved.status,
        changed,
        promoted,
        path: absPath,
      });
    } catch (err) {
      return {
        registered,
        missingFiles,
        skipped,
        errors: [
          {
            artifactId: requirement.id,
            code: err?.code ?? "ARTIFACT_REGISTER_FAILED",
            message: err?.message ?? String(err),
          },
        ],
        ok: false,
      };
    }
  }
  return { registered, missingFiles, skipped, errors: [], ok: missingFiles.length === 0 };
}

export function summarizeArtifactGate(gate) {
  if (!gate) return null;
  return {
    ok: Boolean(gate.ok),
    declared: gate.declared ?? 0,
    satisfied: gate.satisfied ?? 0,
    waiting: gate.waiting ?? 0,
    actionable: gate.actionable ?? 0,
    unchecked: gate.unchecked ?? 0,
    waitingReason: gate.waitingReason ?? null,
    ...(gate.error ? { error: gate.error } : {}),
  };
}

export default {
  GOAL_ARTIFACT_GATE_SCHEMA,
  evaluateArtifactGate,
  loadArtifactGate,
  registerGoalArtifactsFromRound,
  summarizeArtifactGate,
};