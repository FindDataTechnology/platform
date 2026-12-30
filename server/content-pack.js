// ── Content / video pack adapter for the FACET dispatch kernel ──────────────
//
// The second real pack on the generic dispatch kernel (Tide stays the coding
// pack). It owns content/video production semantics:
//   · prompt + continuation with the declared artifact path / video job id;
//   · deliverable probe (rendered artifact exists non-empty; optional video job
//     completion from lib/video-creation-job-queue.js);
//   · content gate: `artifact-exists` + `video-job-completed` (not_applicable
//     for direct-file tasks with no job queue job);
//   · default agent/role semantics (content-producer).
//
// The generic lifecycle (claim/heartbeat/converge/settle/slots/ledger) lives in
// packages/facet-runtime/src/dispatch.js. This module registers itself when
// loaded; FACET composition root imports it to expose the pack in /packs.

import fs from "node:fs";
import path from "node:path";
import { TASK_FIELDS, TASK_ID_FIELD } from "../packages/facet-runtime/src/task-fields.js";
import { registerDispatchPack } from "../packages/facet-runtime/src/dispatch.js";
import { defaultVideoGenerationJobQueue } from "../lib/video-creation-job-queue.js";

export const CONTENT_PACK_ID = "content";
export const CONTENT_PACK_ALIASES = Object.freeze(["video", "content-production", "video-creation"]);
export const CONTENT_GATE_CHECKS = Object.freeze(["artifact-exists", "video-job-completed"]);
export const CONTENT_DEFAULT_AGENT = "content-producer";
const DEFAULT_ROUNDS = 3;
const MAX_ROUNDS = 10;
const DEFAULT_TURN_DEADLINE_MS = 30 * 60 * 1000;

function inputOf(task) {
  return task?.card?.input && typeof task.card.input === "object" ? task.card.input : {};
}

function sourceContentOf(task) {
  return task?.card?.source?.content && typeof task.card.source.content === "object"
    ? task.card.source.content
    : (task?.card?.source?.video && typeof task.card.source.video === "object" ? task.card.source.video : {});
}

export function contentJobIdOf(task) {
  const input = inputOf(task);
  const source = sourceContentOf(task);
  const raw = input.videoJobId ?? input.jobId ?? source.jobId ?? task?.card?.videoJobId ?? null;
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

export function contentArtifactPathOf(task) {
  const input = inputOf(task);
  const source = sourceContentOf(task);
  const raw = input.artifactPath ?? input.outputPath ?? source.artifactPath ?? task?.card?.artifactPath ?? null;
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

function resolveArtifactFile(task, cwd, queue) {
  const jobId = contentJobIdOf(task);
  let job = null;
  if (jobId) {
    try { job = queue?.job?.(jobId) ?? null; } catch { job = null; }
  }
  const jobAssetPath = job?.status === "completed" && typeof job.asset?.file_path === "string"
    ? job.asset.file_path
    : null;
  const rawPath = jobAssetPath ?? contentArtifactPathOf(task);
  const base = typeof cwd === "string" && cwd.trim()
    ? cwd
    : (typeof task?.[TASK_FIELDS.repo] === "string" && task[TASK_FIELDS.repo].trim() ? task[TASK_FIELDS.repo] : process.cwd());
  const absPath = rawPath && !/^https?:\/\//i.test(rawPath)
    ? path.resolve(base, rawPath)
    : rawPath;
  return { jobId, job, rawPath, absPath, jobAssetPath };
}

function statOf(absPath) {
  if (!absPath || /^https?:\/\//i.test(absPath)) return null;
  try {
    const st = fs.statSync(absPath);
    if (!st.isFile()) return null;
    return { bytes: st.size, isFile: true };
  } catch {
    return null;
  }
}

export function contentDeliverableObservation(task, { cwd = null, queue = defaultVideoGenerationJobQueue } = {}) {
  const info = resolveArtifactFile(task, cwd, queue);
  if (info.jobId) {
    if (!info.job) return { observed: false, reason: "video_job_not_found", jobId: info.jobId, jobStatus: null, files: [] };
    if (info.job.status === "failed") {
      return { observed: false, reason: "video_job_failed", jobId: info.jobId, jobStatus: "failed", files: [], jobError: info.job.error?.message ?? null };
    }
    if (info.job.status !== "completed") {
      return { observed: false, reason: `video_job_${info.job.status}`, jobId: info.jobId, jobStatus: info.job.status, files: [] };
    }
  }
  if (!info.rawPath) {
    return { observed: false, reason: "artifact_path_not_declared", jobId: info.jobId, jobStatus: info.job?.status ?? null, files: [] };
  }
  const st = statOf(info.absPath);
  if (!st) {
    return { observed: false, reason: "artifact_missing", files: [], artifactPath: info.absPath, jobId: info.jobId, jobStatus: info.job?.status ?? null, assetId: info.job?.asset?.asset_id ?? null };
  }
  if (st.bytes <= 0) {
    return { observed: false, reason: "artifact_empty", files: [], artifactPath: info.absPath, jobId: info.jobId, jobStatus: info.job?.status ?? null, assetId: info.job?.asset?.asset_id ?? null };
  }
  return {
    observed: true,
    reason: null,
    files: [info.absPath],
    bytes: st.bytes,
    artifactPath: info.absPath,
    jobId: info.jobId,
    jobStatus: info.job?.status ?? null,
    assetId: info.job?.asset?.asset_id ?? null,
  };
}

function contentGateEventDetail(gate, evidence = {}, byRole = "implementer") {
  return {
    byRole,
    pack: CONTENT_PACK_ID,
    verdict: gate?.verdict ?? null,
    missing: gate?.missing ?? [],
    checks: Array.isArray(gate?.checks) ? gate.checks : [],
    evidence: {
      artifactPath: evidence?.deliverable?.artifactPath ?? evidence?.deliverable?.files?.[0] ?? null,
      jobId: evidence?.deliverable?.jobId ?? null,
      jobStatus: evidence?.deliverable?.jobStatus ?? null,
      text: typeof evidence?.text === "string" ? evidence.text.slice(0, 300) : null,
    },
  };
}

export function createContentPack({ queue = defaultVideoGenerationJobQueue, env = process.env } = {}) {
  const pack = {
    id: CONTENT_PACK_ID,
    aliases: [...CONTENT_PACK_ALIASES],
    defaultAgent: CONTENT_DEFAULT_AGENT,
    defaultConvergenceRounds: DEFAULT_ROUNDS,
    maxConvergenceRounds: MAX_ROUNDS,
    gateChecks: CONTENT_GATE_CHECKS,

    buildPrompt(task) {
      const input = inputOf(task);
      const base = String(input.prompt ?? task?.card?.prompt ?? task?.card?.title ?? task?.taskId ?? "");
      const lines = [base];
      const artifactPath = contentArtifactPathOf(task);
      const jobId = contentJobIdOf(task);
      if (artifactPath) lines.push(`交付物路径：${artifactPath}`);
      if (jobId) lines.push(`视频任务号：${jobId}`);
      return lines.filter(Boolean).join("\n");
    },

    buildContinuePrompt(task, { round = 1, verdict = null, priorText = null } = {}) {
      const parts = [pack.buildPrompt(task)];
      if (round > 1) parts.push(`\n继续第 ${round} 轮：请补齐并落盘可交付产物。`);
      if (verdict?.verdict || verdict?.reason) parts.push(`上一轮判定：${verdict.verdict ?? "unknown"}/${verdict.reason ?? "unknown"}`);
      if (priorText) parts.push(`上一轮末尾输出：\n${String(priorText).slice(-800)}`);
      return parts.filter(Boolean).join("\n");
    },

    declarationOf(task) {
      return {
        deliverable: task?.[TASK_FIELDS.deliverable] ?? "required",
        artifactPath: contentArtifactPathOf(task),
        jobId: contentJobIdOf(task),
      };
    },

    probeDeliverable({ task, cwd = null } = {}) {
      return contentDeliverableObservation(task, { cwd, queue });
    },

    classifyConvergence({ stopReason = null, deliverable = null, declaration = null } = {}) {
      if (deliverable?.observed === true) {
        return { verdict: "converged", reason: "artifact_observed", stopReason, declaration };
      }
      return {
        verdict: "not_converged",
        reason: deliverable?.reason ?? "artifact_missing",
        stopReason,
        declaration,
      };
    },

    turnDeadlineFromEnv() {
      const n = Number(env.FACET_CONTENT_TURN_DEADLINE_MS);
      return Number.isFinite(n) && n > 0 ? n : DEFAULT_TURN_DEADLINE_MS;
    },

    convergenceRoundsFromEnv() {
      const n = Number(env.FACET_CONTENT_CONVERGENCE_ROUNDS);
      return Number.isFinite(n) && n >= 0 ? Math.min(MAX_ROUNDS, Math.floor(n)) : DEFAULT_ROUNDS;
    },

    settleReasonLabel(reason) {
      if (reason === "incomplete") return "content_incomplete";
      if (reason === "turn_timeout") return "content_turn_timeout";
      return reason;
    },

    taskRoleOf(task) {
      const source = sourceContentOf(task);
      const raw = source.role ?? task?.card?.role ?? null;
      return typeof raw === "string" && raw.trim() ? raw.trim() : null;
    },

    gateWireEnabled() {
      return env.FACET_CONTENT_GATE_DISABLED !== "1" && env.GATE_WIRE_DISABLED !== "1";
    },

    collectGateEvidence({ result = null, deliverable = null, cwd = null } = {}) {
      return {
        result,
        text: typeof result?.text === "string" ? result.text : null,
        deliverable,
        cwd,
      };
    },

    gateProbesOf({ given = {} } = {}) {
      return { ...given };
    },

    runGate({ task } = {}) {
      const info = resolveArtifactFile(task, null, queue);
      const st = statOf(info.absPath);
      const artifactCheck = (() => {
        if (!info.rawPath) {
          return { id: "artifact-exists", status: "unknown", reason: "artifact_path_not_declared", evidence: { jobId: info.jobId } };
        }
        if (!st) {
          return { id: "artifact-exists", status: "fail", reason: "artifact_missing", evidence: { path: info.absPath, jobId: info.jobId, jobStatus: info.job?.status ?? null } };
        }
        if (st.bytes <= 0) {
          return { id: "artifact-exists", status: "fail", reason: "artifact_empty", evidence: { path: info.absPath, bytes: st.bytes } };
        }
        return { id: "artifact-exists", status: "pass", reason: "artifact_present", evidence: { path: info.absPath, bytes: st.bytes, assetId: info.job?.asset?.asset_id ?? null } };
      })();

      const jobCheck = (() => {
        if (!info.jobId) {
          return { id: "video-job-completed", status: "not_applicable", reason: "no_video_job_linked", evidence: null };
        }
        if (!info.job) {
          return { id: "video-job-completed", status: "unknown", reason: "video_job_not_found", evidence: { jobId: info.jobId } };
        }
        if (info.job.status === "failed") {
          return { id: "video-job-completed", status: "fail", reason: "video_job_failed", evidence: { jobId: info.jobId, error: info.job.error?.message ?? null } };
        }
        if (info.job.status !== "completed") {
          return { id: "video-job-completed", status: "unknown", reason: `video_job_${info.job.status}`, evidence: { jobId: info.jobId, status: info.job.status } };
        }
        return { id: "video-job-completed", status: "pass", reason: "video_job_completed", evidence: { jobId: info.jobId, assetId: info.job.asset?.asset_id ?? null } };
      })();

      const checks = [artifactCheck, jobCheck];
      const verdict = checks.some((c) => c.status === "fail")
        ? "block"
        : (checks.some((c) => c.status === "unknown") ? "unknown" : "pass");
      const missing = checks.filter((c) => c.status !== "pass" && c.status !== "not_applicable").map((c) => c.id);
      return {
        ok: verdict === "pass",
        verdict,
        checks,
        missing,
        taskId: task?.[TASK_ID_FIELD] ?? null,
        pack: CONTENT_PACK_ID,
      };
    },

    gateEventDetail: contentGateEventDetail,

    unjudgeableGate(task, err) {
      const reason = `gate run failed: ${String(err?.message ?? err)}`;
      const checks = CONTENT_GATE_CHECKS.map((id) => ({ id, status: "unknown", reason, evidence: null }));
      return {
        ok: false,
        verdict: "unknown",
        checks,
        missing: [...CONTENT_GATE_CHECKS],
        taskId: task?.[TASK_ID_FIELD] ?? null,
        pack: CONTENT_PACK_ID,
        error: reason,
      };
    },
  };
  return pack;
}

export const contentPack = createContentPack();

// Register at load, like the Tide coding pack. `clearDispatchPacks()` in tests
// can remove it; hosts re-import/re-register by loading this module.
registerDispatchPack(contentPack);
