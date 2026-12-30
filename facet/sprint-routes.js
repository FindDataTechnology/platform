// ── Tide fast-sprint read face ──────────────────────────────────────────────
//
// GET /api/tide/sprint — one read-only projection over the live fast-sprint
// store (~/.facet/sprint/*.json) + dispatch runtime (~/.facet/dispatch).
//
// Built for two readers at once:
//   - humans: the /sprint board renders the same payload (cards, pipeline, runtime)
//   - agents: the JSON is stable, self-describing, and carries `pipeline` (how a
//     packet moves), `runtime` (supervisor/runner/heartbeat/disk), and all
//     packets so they can decide what is running and what to do next.
//
// No writes here. The sprint runner owns every mutation of the record/store.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sprintStoreDir, resolveSprintName, readSprintRecord, saveSprintRecord, decideSprintGate, packetEffectiveDocuments } from "../lib/facet-sprint.js";
import { summarizeMethod } from "../lib/development-methods.js";
import { initialGateResults, deriveStageProgress, deriveStageResponsibility, summarizeGateResults, summarizeDocumentResults } from "../lib/development-gates.js";
import { aggregateModeStats, loadModeHistoryRecords } from "../lib/development-mode-stats.js";
import { defaultExperimentsFile, experimentReport, experimentStatus, loadExperiments, saveExperiments, startExperiment, stopExperiment } from "../lib/development-mode-experiments.js";
import { decideSprintOwnership } from "../lib/sprint-ownership.js";
import { A2A_EVENTS, buildPackInventory, resolveAbilityBinding } from "../lib/development-bindings.js";
import { findDefaultDevModeId, listDevModes, loadDevModeSnapshot, resolveDevModeSelection, summarizeDevMode } from "../lib/development-modes.js";
import { recommendDevModes } from "../lib/development-mode-recommend.js";
import { explainDevMode, diffDevModeFromDefault } from "../lib/development-mode-explain.js";
import { loadModeHistory } from "../lib/development-mode-stats.js";
import { notifyPacketA2A } from "../lib/development-a2a.js";
import { recordStageOverride } from "../lib/development-stage-overrides.js";
import { buildDocumentLedger } from "../lib/development-document-ledger.js";
import { migratePacketDocuments } from "../lib/development-document-upgrade.js";
import {
  listWorkstreams,
  summarizeWorkstream,
  createWorkstream,
  readWorkstream,
  editWorkstream,
  cloneWorkstream,
  archiveWorkstream,
  pauseWorkstream,
  resumeWorkstream,
  removeWorkstream,
  findRecoverableWorkstreamRun,
  recoverWorkstreamRun,
  cancelWorkstreamRun,
  autoRecoverWorkstreamRuns,
  workstreamRunDetail,
  canMutateWorkstream,
} from "../lib/tide-workstreams.js";
import { globalSlotStatus, landLockStatus, resolveDispatchDir as resolveSlotDispatchDir } from "../lib/tide-slot-pool.js";
import { readTideEvents, resolveTideTelemetryFile, summarizeTideEvents } from "../lib/tide-telemetry.js";
import { buildModeScorecards, evaluateRun, latestBatchCi } from "../lib/tide-evaluation.js";
import { ackAlert, buildTideHealth, clearAlertAck, runTimeline, summarizeRun } from "../lib/tide-monitoring.js";
import { notifyTideAlerts } from "../lib/tide-alert-notify.js";
import { loadDispatchHealth } from "../lib/tide-dispatch-health.js";
import { listWorkstreamModeDrifts, migrateWorkstreamMode, resolveModeEvaluationProfile, validateModeContract } from "../lib/tide-mode-lifecycle.js";
import { recommendModesForTask } from "../lib/tide-mode-router.js";
import { evaluateBenchmarkReport, validateBenchmarkPlan } from "../lib/tide-mode-benchmark.js";
import { listBenchmarkPlans, loadBenchmarkRecords, loadBenchmarkReport } from "../lib/tide-benchmark-runner.js";
import { inferTaskProfile, normalizeTaskProfile } from "../lib/tide-task-profile.js";

const SPRINT_SCHEMA = "facet-sprint/1";

const DONE_STATUSES = new Set(["integrated", "no_changes"]);
const ACTIVE_STATUSES = new Set(["running", "awaiting_integration"]);
const QUEUED_STATUSES = new Set(["queued"]);
const ATTENTION_STATUSES = new Set([
  "blocked",
  "failed",
  "merge_conflict",
  "verify_failed",
  "interrupted",
  "needs_attention",
]);

export const SPRINT_STATUS_LABELS = Object.freeze({
  queued: "排队中",
  running: "运行中",
  awaiting_integration: "待集成",
  integrated: "已集成",
  no_changes: "无需变更",
  blocked: "阻塞",
  failed: "失败",
  merge_conflict: "合并冲突",
  verify_failed: "验证失败",
  interrupted: "已中断",
  needs_attention: "需关注",
  unknown: "未知状态",
});

export const SPRINT_PIPELINE = Object.freeze([
  Object.freeze({
    id: "scan",
    title: "扫描缺口",
    description:
      "扫描 product-blueprints 的草稿/就绪故事与 openspec 活跃 change；跳过其它 sprint 已覆盖候选，保留 interrupted 以便新批次重试。",
    source: "facet goal scan --repo . --include-changes",
  }),
  Object.freeze({
    id: "plan",
    title: "规划批次",
    description:
      "最多 200 个包；每个包写清 objective、evidence、scope、acceptance，并生成独立分支与 worktree，避免互相改到同一文件。",
    source: "facet sprint plan / runLoop",
  }),
  Object.freeze({
    id: "run",
    title: "18 槽并发执行",
    description:
      "每个包在独立 worktree 跑 doubao-acp 会话；额度用完自动同会话发送「继续」续跑；瞬态错误重试；单包 30 分钟无进展标记 interrupted。",
    source: "facet sprint run --capacity 18",
  }),
  Object.freeze({
    id: "integrate",
    title: "集成与验证",
    description:
      "包完成后提交到自己的分支并进入等待集成；批次统一合入 sprint 集成分支并 git diff --check，记录集成 headSha，不逐包完整验证；冲突自动重试一次。",
    source: "facet sprint integrate",
  }),
  Object.freeze({
    id: "release",
    title: "批次 CI 留证、显式发布与续批",
    description:
      "facet sprint ci 在精确集成 SHA 上留批次 CI 回执；facet sprint release --approve --by <name> [--land] 经门禁审批后 fetch 最新远端 main 合并并 push；run/loop 不再自动落地，终态 worktree 租约由 worktree sweep 与清理回收；无新缺口则冷却等待。",
    source: "facet sprint ci / facet sprint release",
  }),
]);

export function sprintStatusColumn(status) {
  if (ACTIVE_STATUSES.has(status)) return "running";
  if (QUEUED_STATUSES.has(status)) return "queued";
  if (DONE_STATUSES.has(status)) return "done";
  if (ATTENTION_STATUSES.has(status)) return "attention";
  return "attention";
}

export function sprintStatusLabel(status) {
  return SPRINT_STATUS_LABELS[status] || status || "unknown";
}

function resolveDispatchDir(env = process.env) {
  const raw = typeof env.TIDE_DISPATCH_DIR === "string" ? env.TIDE_DISPATCH_DIR.trim() : "";
  return raw ? path.resolve(raw) : path.join(os.homedir(), ".facet", "dispatch");
}

function activeModeFile(env = process.env) {
  return path.join(resolveDispatchDir(env), "dev-mode");
}

function readActiveModeSafe(env = process.env) {
  return (readTextSafe(activeModeFile(env)) || "").trim() || null;
}

function writeActiveModeAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${value}\n`, "utf8");
  fs.renameSync(tmp, file);
}

function resolveModeRepoRoot({ requested = null, env = process.env } = {}) {
  const raw = typeof requested === "string" ? requested.trim() : "";
  if (raw) return path.resolve(raw);
  const heartbeat = readJsonSafe(path.join(resolveDispatchDir(env), "sprint.heartbeat"));
  if (heartbeat && typeof heartbeat.repo === "string" && heartbeat.repo.trim()) return path.resolve(heartbeat.repo);
  if (typeof env.FACET_REPO_ROOT === "string" && env.FACET_REPO_ROOT.trim()) return path.resolve(env.FACET_REPO_ROOT);
  return process.cwd();
}

function enrichModeAbilities(mode, inventory) {
  if (!mode || mode.ok === false) return mode;
  const bindings = mode.method?.bindings ?? null;
  if (!bindings?.abilities) return mode;
  return { ...mode, abilityBinding: resolveAbilityBinding(bindings, { inventory }) };
}

export function buildModesPayload({ repoRoot = null, env = process.env, writeEnabled = false, now = Date.now() } = {}) {
  const root = resolveModeRepoRoot({ requested: repoRoot, env });
  const listed = listDevModes({ repoRoot: root });
  const inventory = buildPackInventory(root);
  const defaultInfo = findDefaultDevModeId({ repoRoot: root, env });
  const defaultSnapshot = defaultInfo?.id ? loadDevModeSnapshot(defaultInfo.id, { repoRoot: root }) : null;
  const modes = listed.modes.map((m) => {
    const enriched = enrichModeAbilities(m, inventory);
    if (!enriched || enriched.ok === false) return enriched;
    const explain = explainDevMode(enriched, { abilityBinding: enriched.abilityBinding ?? null });
    const evaluationProfile = resolveModeEvaluationProfile(enriched.id, { repoRoot: root, env });
    const contract = validateModeContract(enriched, { repoRoot: root, env });
    return {
      ...enriched,
      isDefault: Boolean(defaultInfo?.id && enriched.id === defaultInfo.id),
      readiness: explain.readiness,
      explain,
      diffFromDefault: diffDevModeFromDefault(enriched, defaultSnapshot),
      evaluationProfile,
      contract,
    };
  });
  const validModes = modes.filter((m) => m && m.ok !== false);
  const notReady = validModes.filter((m) => !m.readiness?.ok);
  const selection = resolveDevModeSelection({ repoRoot: root, env });
  const workstreamModeDrifts = listWorkstreamModeDrifts({ env, dispatchDir: resolveSlotDispatchDir(env), repoRoot: root });
  return {
    ok: true,
    schema: "tide-development-modes/1",
    generatedAt: now,
    repoRoot: root,
    directory: listed.dir,
    active: readActiveModeSafe(env),
    activeFile: activeModeFile(env),
    defaultMode: defaultInfo?.id ?? null,
    defaultSource: defaultInfo?.source ?? null,
    effective: { id: selection.id, source: selection.source, selector: selection.selector },
    count: validModes.length,
    readiness: {
      ok: notReady.length === 0,
      ready: validModes.length - notReady.length,
      total: validModes.length,
      notReady: notReady.map((m) => ({ id: m.id, failedChecks: m.readiness?.failedChecks ?? [] })),
    },
    workstreamModeDrifts: { count: workstreamModeDrifts.length, items: workstreamModeDrifts },
    modes,
    capabilities: { use: Boolean(writeEnabled) },
  };
}

export function buildExperimentsPayload({ repoRoot = null, env = process.env, writeEnabled = false, now = Date.now() } = {}) {
  const root = resolveModeRepoRoot({ requested: repoRoot, env });
  const file = defaultExperimentsFile(env);
  const history = loadModeHistoryRecords({ env });
  const status = experimentStatus(loadExperiments(file), { records: history.records });
  return {
    ok: true,
    viewSchema: "tide-mode-experiments-view/1",
    experimentSchema: status.schema,
    generatedAt: now,
    repoRoot: root,
    file,
    historyDir: history.dir,
    historyRecords: history.records.length,
    active: readActiveModeSafe(env),
    capabilities: { write: Boolean(writeEnabled) },
    defaults: {
      minSamples: 3,
      strategy: "balanced",
      guardrail: { minCompletionRate: 0.5, maxRetryRate: 0.8, maxAttentionRate: 0.6, fallbackMode: null },
    },
    activeExperimentId: status.activeExperimentId,
    experiments: status.experiments,
  };
}

export function buildModeStatsPayload({ env = process.env, now = Date.now() } = {}) {
  const history = loadModeHistoryRecords({ env });
  const aggregated = aggregateModeStats(history.records);
  return {
    ok: true,
    schema: "tide-mode-stats/1",
    generatedAt: now,
    historyDir: history.dir,
    exists: history.exists,
    errors: history.errors,
    ...aggregated,
  };
}

export function buildModeScorecardsPayload({ env = process.env, now = Date.now(), repoRoot = null } = {}) {
  const history = loadModeHistoryRecords({ env });
  const events = readTideEvents({ env, limit: 10_000 });
  const scorecards = buildModeScorecards(history.records, { events, generatedAt: now });
  const root = resolveModeRepoRoot({ requested: repoRoot, env });
  const modes = listDevModes({ repoRoot: root }).modes ?? [];
  const profiles = {};
  const contracts = {};
  for (const mode of modes) {
    if (!mode?.id || mode.ok === false) continue;
    profiles[mode.id] = resolveModeEvaluationProfile(mode.id, { repoRoot: root, env });
    contracts[mode.id] = validateModeContract(mode, { repoRoot: root, env });
  }
  return {
    ok: true,
    ...scorecards,
    historyDir: history.dir,
    telemetryFile: resolveTideTelemetryFile({ env }),
    telemetry: summarizeTideEvents(events),
    profiles,
    contracts,
    definitions: {
      verifiedSuccess: "integrated or landed packet AND batch CI passed on exact integration head SHA",
      noChange: "reported as no_change; excluded from success",
      canceled: "aborted; not counted as completion",
      firstPass: "verified success without retry/recovery",
      humanIntervention: "manual retries + human gate approvals + human recoveries/cancels",
    },
  };
}

export function buildTideMonitorPayload({ env = process.env, now = Date.now(), repoRoot = null } = {}) {
  const history = loadModeHistoryRecords({ env });
  const dispatchDir = resolveSlotDispatchDir(env);
  const events = readTideEvents({ env, limit: 10_000 });
  const workstreams = listWorkstreams({ dispatchDir });
  const modeDrifts = listWorkstreamModeDrifts({ env, dispatchDir, repoRoot });
  const dispatch = loadDispatchHealth({ now, env });
  const health = buildTideHealth({ records: history.records, events, workstreams, modeDrifts, now, alertState: undefined, dispatch, env });
  const scorecards = buildModeScorecards(history.records, { events, generatedAt: now });
  return {
    ok: true,
    schema: "tide-monitor/1",
    generatedAt: now,
    historyDir: history.dir,
    telemetryFile: resolveTideTelemetryFile({ env }),
    eventSummary: summarizeTideEvents(events),
    recentEvents: events.slice(-80),
    health,
    dispatch,
    scorecards,
    modeDrifts,
    workstreams: workstreams.map((ws) => ({
      id: ws.id,
      name: ws.name ?? ws.id,
      mode: ws.mode,
      status: ws.status ?? "active",
      maxItems: ws.maxItems ?? null,
      maxSlots: ws.maxSlots ?? null,
      repo: ws.repo ?? null,
    })),
  };
}

export function buildModeRouterPayload({
  goal = "",
  profile = null,
  strategy = "balanced",
  noHistory = false,
  repoRoot = null,
  env = process.env,
} = {}) {
  const repo = resolveModeRepoRoot({ requested: repoRoot, env });
  const listed = listDevModes({ repoRoot: repo });
  const history = noHistory ? { records: [] } : loadModeHistoryRecords({ env });
  const events = noHistory ? [] : readTideEvents({ env, limit: 10_000 });
  const inputProfile = profile && typeof profile === "object" && Object.keys(profile).length
    ? normalizeTaskProfile(profile)
    : inferTaskProfile({ goal });
  const picked = recommendModesForTask({
    profile: inputProfile,
    goal,
    modes: listed.modes,
    repoRoot: repo,
    env,
    records: history.records,
    events,
    strategy,
  });
  return { ok: true, repoRoot: repo, active: readActiveModeSafe(env), historyDir: history.dir, ...picked };
}

export function buildRunEvalPayload({ runId = null, env = process.env, now = Date.now() } = {}) {
  const id = String(runId ?? "").trim();
  if (!id) return { ok: false, error: "run_id_required" };
  const record = readSprintRecord(id, { env });
  if (!record) return { ok: false, error: "run_not_found", runId: id };
  const allEvents = readTideEvents({ env, limit: 10_000 });
  const events = allEvents.filter((event) => event?.payload?.runId === id || event?.payload?.sprintId === id);
  const evaluation = evaluateRun(record, { events });
  return {
    ok: true,
    schema: "tide-run-eval-view/1",
    generatedAt: now,
    evaluation,
    summary: summarizeRun(record, evaluation),
    timeline: runTimeline(record, { events }),
    latestCi: latestBatchCi(record),
    eventCount: events.length,
  };
}

export function buildBenchmarkPayload({ planFile = null, env = process.env, now = Date.now() } = {}) {
  let resolved = planFile && fs.existsSync(planFile) ? path.resolve(planFile) : null;
  if (!resolved && !planFile) {
    const latest = listBenchmarkPlans({ env })[0];
    if (latest?.file) resolved = latest.file;
  }
  if (!resolved || !fs.existsSync(resolved)) {
    return { ok: true, schema: "tide-mode-benchmark-view/1", generatedAt: now, plan: null, report: null, error: "benchmark plan file not provided or missing" };
  }
  const plan = validateBenchmarkPlan(JSON.parse(fs.readFileSync(resolved, "utf8")));
  const history = loadModeHistoryRecords({ env });
  const benchRecords = loadBenchmarkRecords(plan.id, { env });
  const report = evaluateBenchmarkReport({ plan, records: [...history.records, ...benchRecords], now });
  return { ok: true, schema: "tide-mode-benchmark-view/1", generatedAt: now, planFile: resolved, plan, report };
}

export function buildBenchmarkCatalogPayload({ env = process.env, now = Date.now() } = {}) {
  const entries = [];
  const history = loadModeHistoryRecords({ env });
  for (const { file, plan: rawPlan, updatedAt } of listBenchmarkPlans({ env })) {
    try {
      const plan = validateBenchmarkPlan(rawPlan);
      const benchRecords = loadBenchmarkRecords(plan.id, { env });
      const report = evaluateBenchmarkReport({ plan, records: [...history.records, ...benchRecords], now });
      const savedReport = loadBenchmarkReport(plan.id, { env });
      entries.push({
        id: plan.id,
        title: plan.title || plan.description || plan.id,
        planFile: file,
        updatedAt,
        tasks: Array.isArray(plan.tasks) ? plan.tasks.length : 0,
        arms: Array.isArray(plan.arms) ? plan.arms.map((a) => ({ id: a.id, kind: a.kind, mode: a.mode ?? null })) : [],
        requiredSamplesPerCell: plan.sampleRequirements?.requiredSamplesPerCell ?? plan.requiredSamples ?? null,
        status: report.status,
        conclusionAllowed: report.conclusionAllowed,
        conclusion: report.conclusion,
        sampleRequirements: report.sampleRequirements,
        comparisons: report.comparisons ?? [],
        failureCases: (report.failureCases ?? []).length,
        savedReportAt: savedReport?.generatedAt ?? null,
        reportUrl: `/api/tide/modes/benchmark?plan=${encodeURIComponent(file)}`,
      });
    } catch (err) {
      entries.push({
        id: rawPlan?.id ?? null,
        planFile: file,
        updatedAt,
        status: "invalid",
        conclusionAllowed: false,
        error: String(err?.message ?? err).slice(0, 300),
      });
    }
  }
  return { ok: true, schema: "tide-mode-benchmark-catalog/1", generatedAt: now, count: entries.length, entries };
}

function experimentErrorStatus(code) {
  if (code === "MODE_EXPERIMENT_NOT_FOUND" || code === "DEV_MODE_NOT_FOUND") return 404;
  if (code === "MODE_EXPERIMENT_EXISTS") return 409;
  if (code === "MODE_EXPERIMENT_NO_DECISION") return 409;
  if (code === "MODE_EXPERIMENT_INVALID" || code === "DEV_MODE_INVALID" || code === "USAGE") return 400;
  return 500;
}

function parseExperimentModeIds(rawModes) {
  const items = typeof rawModes === "string" ? rawModes.split(",") : (Array.isArray(rawModes) ? rawModes : []);
  const ids = [];
  for (const item of items) {
    if (typeof item === "string") {
      const id = item.split(":")[0].trim();
      if (id) ids.push(id);
    } else if (item && typeof item === "object") {
      const id = String(item.mode ?? "").trim();
      if (id) ids.push(id);
    }
  }
  return ids;
}

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function readTextSafe(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isFinite(n) || n <= 0) return null;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function tailLines(file, { maxLines = 12, maxBytes = 16000, maxLineLen = 400 } = {}) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size === 0) return [];
    const start = Math.max(0, stat.size - maxBytes);
    const length = stat.size - start;
    const buf = Buffer.alloc(length);
    const fd = fs.openSync(file, "r");
    try {
      fs.readSync(fd, buf, 0, length, start);
    } finally {
      fs.closeSync(fd);
    }
    const lines = buf
      .toString("utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    return lines.slice(-maxLines).map((line) => (line.length > maxLineLen ? line.slice(0, maxLineLen) + "…" : line));
  } catch {
    return [];
  }
}

function toEpochMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function normalizePacket(packet, now, method = null, modeDocuments = []) {
  const status = typeof packet?.status === "string" && packet.status ? packet.status : "unknown";
  const startedAt = toEpochMs(packet?.startedAt);
  const finishedAt = toEpochMs(packet?.finishedAt);
  let durationMs = null;
  if (startedAt !== null) {
    const end = finishedAt ?? (ACTIVE_STATUSES.has(status) ? now : null);
    if (end !== null && end >= startedAt) durationMs = end - startedAt;
  }
  const gateResults = Array.isArray(packet?.gateResults) && packet.gateResults.length
    ? packet.gateResults
    : initialGateResults(method);
  const documentResults = Array.isArray(packet?.documentResults)
    ? packet.documentResults
    : ((Array.isArray(packet?.documents) && packet.documents.length ? packet.documents : modeDocuments).map((d) => ({
      id: d.id,
      title: d.title ?? d.id,
      stage: d.stage ?? null,
      required: Boolean(d.required),
      ...(d.when ? { when: d.when } : {}),
      path: d.path ?? null,
      template: d.template ?? null,
      status: d.path ? "pending" : "unverified",
      detail: "尚未执行",
    })));
  const withDerived = { ...packet, status, gateResults, documentResults };
  const stageProgress = deriveStageProgress(method, withDerived);
  return {
    ...withDerived,
    statusLabel: sprintStatusLabel(status),
    statusColumn: sprintStatusColumn(status),
    startedAt,
    finishedAt,
    durationMs,
    stageProgress,
    responsibility: deriveStageResponsibility(method, withDerived),
    stageSummary: { total: stageProgress.length, done: stageProgress.filter((s) => s.status === "done").length, current: stageProgress.find((s) => s.status === "current" || s.status === "blocked")?.id ?? null },
    gateProgress: summarizeGateResults(gateResults),
    documentProgress: summarizeDocumentResults(documentResults),
  };
}

function summarizePackets(packets, now = Date.now()) {
  const byStatus = {};
  let done = 0;
  let active = 0;
  let queued = 0;
  let attention = 0;
  let unknown = 0;
  let durationSum = 0;
  let durationCount = 0;
  let finishedLastHour = 0;
  for (const p of packets) {
    byStatus[p.status] = (byStatus[p.status] || 0) + 1;
    if (DONE_STATUSES.has(p.status)) done += 1;
    else if (ACTIVE_STATUSES.has(p.status)) active += 1;
    else if (QUEUED_STATUSES.has(p.status)) queued += 1;
    else {
      attention += 1;
      if (!ATTENTION_STATUSES.has(p.status)) unknown += 1;
    }
    if (Number.isFinite(p.durationMs) && DONE_STATUSES.has(p.status)) {
      durationSum += p.durationMs;
      durationCount += 1;
    }
    if (p.finishedAt && now - p.finishedAt >= 0 && now - p.finishedAt <= 3_600_000) finishedLastHour += 1;
  }
  const total = packets.length;
  return {
    total,
    byStatus,
    progress: {
      done,
      active,
      queued,
      attention,
      unknown,
      completedRatio: total > 0 ? Number((done / total).toFixed(4)) : 0,
      percent: total > 0 ? Math.round((done / total) * 100) : 0,
    },
    avgDurationMs: durationCount > 0 ? Math.round(durationSum / durationCount) : null,
    finishedLastHour,
  };
}

function documentsOf(source) {
  return Array.isArray(source?.documents)
    ? source.documents.map((d) => ({
      id: d.id,
      title: d.title ?? d.id,
      stage: d.stage ?? null,
      required: Boolean(d.required),
      ...(d.when ? { when: d.when } : {}),
      ...(d.path ? { path: d.path } : {}),
      template: d.template && typeof d.template === "object"
        ? { id: d.template.id ?? null, version: d.template.version ?? null, digest: d.template.digest ?? null }
        : null,
    }))
    : [];
}

function modePluginOf(record) {
  const plugin = record?.modePlugin;
  if (plugin && typeof plugin === "object") {
    return {
      ...plugin,
      materials: Array.isArray(plugin.materials)
        ? plugin.materials.map((m) => ({ id: m.id, title: m.title, file: m.file ?? null, chars: m.chars ?? null, sha256: m.sha256 ?? null }))
        : [],
      documents: documentsOf(plugin),
      method: summarizeMethod(plugin.method),
    };
  }
  const snapshot = record?.modeSnapshot;
  if (!snapshot || typeof snapshot !== "object") return null;
  return {
    id: snapshot.id ?? null,
    name: snapshot.name ?? null,
    description: snapshot.description ?? "",
    version: snapshot.version ?? null,
    manifestPath: snapshot.manifestPath ?? null,
    digest: snapshot.digest ?? null,
    planning: snapshot.planning ?? null,
    execution: snapshot.execution ?? null,
    materials: Array.isArray(snapshot.materials)
      ? snapshot.materials.map((m) => ({ id: m.id, title: m.title, file: m.file ?? null, chars: m.chars ?? (m.content ? m.content.length : null), sha256: m.sha256 ?? null }))
      : [],
    documents: documentsOf(snapshot),
    method: summarizeMethod(snapshot.method),
  };
}

function summarizeRecord(record, { file = null, mtimeMs = null, now = Date.now() } = {}) {
  const modePlugin = modePluginOf(record);
  const method = modePlugin?.method ?? null;
  const modeDocuments = modePlugin?.documents ?? [];
  const packets = Array.isArray(record?.packets) ? record.packets.map((p) => normalizePacket(p, now, method, modeDocuments)) : [];
  const derived = summarizePackets(packets, now);
  const resolvedName = resolveSprintName(record);
  return {
    sprintId: record.sprintId,
    name: resolvedName.name,
    nameSource: resolvedName.source,
    status: record.status || "unknown",
    mode: record.mode ?? modePlugin?.id ?? null,
    modeName: modePlugin?.name ?? null,
    ...(record.workstreamId ? { workstreamId: record.workstreamId } : {}),
    ...(record.runKind ? { runKind: record.runKind } : {}),
    ...(record.modeLabel ? { modeLabel: record.modeLabel } : {}),
    ...(record.orchestration ? { orchestration: record.orchestration } : {}),
    modePlugin,
    ...(record.modeExperiment ? { modeExperiment: record.modeExperiment } : {}),
    storyGroups: Array.isArray(record.storyGroups) ? record.storyGroups : [],
    createdAt: toEpochMs(record.createdAt),
    updatedAt: toEpochMs(record.updatedAt) ?? mtimeMs ?? toEpochMs(record.createdAt),
    baseSha: record.baseSha ?? null,
    repoRoot: record.repoRoot ?? null,
    worktreeRoot: record.worktreeRoot ?? null,
    capacity: record.capacity ?? null,
    scanStats: record.scanStats ?? null,
    integration: record.integration ?? null,
    ...derived,
    file,
    updatedAtMs: toEpochMs(record.updatedAt) ?? mtimeMs ?? null,
  };
}

function loadStore(dir, env) {
  const root = dir ? path.resolve(dir) : sprintStoreDir(env);
  const records = [];
  const messages = [];
  let names = [];
  try {
    names = fs.readdirSync(root).filter((name) => name.endsWith(".json"));
  } catch (err) {
    if (err?.code !== "ENOENT") messages.push(`sprint store unreadable: ${err?.message ?? err}`);
    return { root, records, messages };
  }
  for (const name of names) {
    const file = path.join(root, name);
    try {
      const stat = fs.statSync(file);
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!parsed || parsed.schema !== SPRINT_SCHEMA || typeof parsed.sprintId !== "string") {
        messages.push(`skipped non-sprint json: ${name}`);
        continue;
      }
      records.push({ record: parsed, file, mtimeMs: stat.mtimeMs });
    } catch (err) {
      messages.push(`skipped unreadable sprint json: ${name} (${err?.message ?? err})`);
    }
  }
  records.sort((a, b) => {
    const ta = toEpochMs(a.record.updatedAt) ?? toEpochMs(a.record.createdAt) ?? a.mtimeMs;
    const tb = toEpochMs(b.record.updatedAt) ?? toEpochMs(b.record.createdAt) ?? b.mtimeMs;
    return tb - ta;
  });
  return { root, records, messages };
}

function pickSelectedId(records, heartbeat, requestedId) {
  if (requestedId) return requestedId;
  const liveId = typeof heartbeat?.sprintId === "string" ? heartbeat.sprintId : null;
  if (liveId && records.some((entry) => entry.record.sprintId === liveId)) return liveId;
  const newestRunning = records.find((entry) => entry.record.status === "running");
  if (newestRunning) return newestRunning.record.sprintId;
  return records[0]?.record.sprintId ?? null;
}

function publicRuntime(env, now, selectedRecord) {
  const dispatchDir = resolveDispatchDir(env);
  const heartbeat = readJsonSafe(path.join(dispatchDir, "sprint.heartbeat"));
  const runnerState = readJsonSafe(path.join(dispatchDir, "sprint-runner.json"));
  const pumpMode = (readTextSafe(path.join(dispatchDir, "pump-mode")) || "").trim() || null;
  const devMode = heartbeat?.devMode || runnerState?.devMode || (readTextSafe(path.join(dispatchDir, "dev-mode")) || "").trim() || null;
  const supervisorPid = heartbeat?.supervisorPid ?? null;
  const runnerPid = runnerState?.pid ?? heartbeat?.runnerPid ?? null;
  const hbAt = toEpochMs(heartbeat?.at);
  const heartbeatAgeMs = hbAt !== null ? Math.max(0, now - hbAt) : null;
  const supervisorLog = env.TIDE_SPRINT_SUPERVISOR_LOG || "/tmp/tide-sprint-supervisor.log";
  const loopLog = runnerState?.logFile || env.TIDE_SPRINT_LOOP_LOG || "/tmp/tide-sprint-loop.log";
  const rawLoopLines = tailLines(loopLog, { maxLines: 80, maxLineLen: 260 });
  let loopLines = rawLoopLines.slice(-6);
  if (selectedRecord?.sprintId) {
    const forSprint = rawLoopLines.filter((line) => line.includes(selectedRecord.sprintId));
    if (forSprint.length) loopLines = forSprint.slice(-8);
  }
  return {
    storeDir: sprintStoreDir(env),
    dispatchDir,
    pumpMode,
    devMode,
    heartbeat,
    heartbeatAgeMs,
    heartbeatFresh: heartbeatAgeMs !== null ? heartbeatAgeMs <= 120_000 : false,
    phase: heartbeat?.phase ?? null,
    cooldownUntil: heartbeat?.cooldownUntil ?? null,
    lastSprintId: heartbeat?.sprintId ?? null,
    capacity: heartbeat?.capacity ?? selectedRecord?.capacity ?? null,
    limit: heartbeat?.limit ?? null,
    freeMb: heartbeat?.freeMb ?? null,
    minFreeMb: heartbeat?.minFreeMb ?? null,
    supervisor: { pid: supervisorPid, alive: pidAlive(supervisorPid) },
    runner: {
      pid: runnerPid,
      alive: pidAlive(runnerPid),
      state: runnerState,
    },
    logs: {
      supervisorFile: supervisorLog,
      loopFile: loopLog,
      supervisor: tailLines(supervisorLog, { maxLines: 10, maxLineLen: 260 }),
      loop: loopLines,
    },
  };
}

function publicGuide({ selectedId, repoRoot, env, writeEnabled = false }) {
  const cwd = repoRoot || readJsonSafe(path.join(resolveDispatchDir(env), "sprint.heartbeat"))?.repo || null;
  return {
    readOnly: true,
    endpoint: "/api/tide/sprint",
    approve: {
      enabled: Boolean(writeEnabled),
      method: "POST",
      endpoint: "/api/tide/sprint/approve",
      body: { sprintId: "sprintId", packetId: "pkt-001", gateId: "gateId", approved: true, by: "who（可选）", note: "备注（可选）" },
    },
    notify: {
      enabled: Boolean(writeEnabled),
      method: "POST",
      endpoint: "/api/tide/sprint/notify",
      events: A2A_EVENTS,
      body: { sprintId: "sprintId", packetId: "pkt-001", event: "A2A 生命周期事件" },
      rules: {
        local: "仅本地回环可写、要求同源；托管部署不注册该路由",
        behavior: "复用共享 A2A 内核：写 a2aLog、失败进入 packet.a2aOutbox 自动补偿队列，成功则消解对应待投条目",
      },
    },
    ownership: {
      enabled: Boolean(writeEnabled),
      method: "POST",
      endpoint: "/api/tide/sprint/ownership",
      actions: ["claim", "assign", "takeover", "release"],
      body: { sprintId: "sprintId", packetId: "pkt-001", action: "claim|assign|takeover|release", to: "who（assign 必填；takeover 省略默认本人）", by: "who（可选）", note: "备注（takeover 必填理由）" },
      rules: {
        claim: "认领无主包（默认认领给 --by 本人）；已被他人认领返回 409 OWNERSHIP_CONFLICT",
        assign: "当前负责人转交给 --to（必须有当前 owner；同人返回 409 OWNERSHIP_UNCHANGED）",
        takeover: "接管已有 owner 的包（--to 或 --by 本人，必须填写 --note 理由；原 owner 保留在审计 from）",
        release: "释放当前 owner 回无主状态",
      },
    },
    modeSelection: {
      read: { method: "GET", endpoint: "/api/tide/modes", query: { repo: "仓库根（可选，缺省心跳 repo / cwd）" } },
      recommend: { method: "GET", endpoint: "/api/tide/modes/recommend", query: { goal: "目标描述", strategy: "balanced|reliability|speed", noHistory: "1 可关闭历史统计", repo: "仓库根（可选）" } },
      use: {
        enabled: Boolean(writeEnabled),
        method: "POST",
        endpoint: "/api/tide/modes/use",
        body: { id: "fast-sprint|auto|recommend|none", repo: "仓库根（可选）" },
        rules: {
          local: "仅本地回环可写、要求同源；托管部署不注册该路由",
          behavior: "校验模式后原子写入 ~/.facet/dispatch/dev-mode；auto 表示每批按运行中实验或推荐器选择；下一次规划生效，已开始的 sprint 模式快照不变",
        },
      },
    },
    modeStats: { method: "GET", endpoint: "/api/tide/modes/stats" },
    modeExperiments: {
      read: { method: "GET", endpoint: "/api/tide/modes/experiments", query: { repo: "仓库根（可选）" } },
      report: { method: "GET", endpoint: "/api/tide/modes/experiments/report", query: { id: "实验 id（缺省 active 或最近）", download: "1 时带 Content-Disposition 附件名" } },
      start: {
        enabled: Boolean(writeEnabled),
        method: "POST",
        endpoint: "/api/tide/modes/experiments/start",
        body: { id: "实验 id", modes: "bdd:1,tdd:1 或 [{mode,weight}]", goal: "可选", strategy: "balanced|reliability|speed", minSamples: 3, fallbackMode: "可选", guardrail: "可选", activate: "true 时把 active 切为 auto" },
        rules: { local: "仅本地回环可写、要求同源；托管部署不注册写路由" },
      },
      stop: {
        enabled: Boolean(writeEnabled),
        method: "POST",
        endpoint: "/api/tide/modes/experiments/stop",
        body: { id: "实验 id（缺省用 active）", note: "停止原因", autoApply: "true 时若有 decision 则写回 active 模式" },
      },
      apply: {
        enabled: Boolean(writeEnabled),
        method: "POST",
        endpoint: "/api/tide/modes/experiments/apply",
        body: { id: "实验 id（缺省用 active）", repo: "仓库根（可选）" },
        rules: { failClosed: "无 verdict decision 时返回 409 MODE_EXPERIMENT_NO_DECISION；运行中实验先停止并保存 result 再写 active" },
      },
    },
    stageOverride: {
      enabled: Boolean(writeEnabled),
      method: "POST",
      endpoint: "/api/tide/sprint/stage-override",
      body: { sprintId: "sprintId", packetId: "pkt-001", stage: "stageId", method: "可选，当前阶段方法覆盖", role: "可选，必须已在 method.roles 声明", practices: "可选，字符串或字符串数组", exitCriteria: "可选，字符串或字符串数组", note: "备注（可选）", by: "who（可选）", clear: true },
      rules: {
        local: "仅本地回环可写、要求同源；托管部署不注册该路由",
        behavior: "覆盖写入 packet.stageOverrides 与 packet.stageOverrideLog；下一次阶段会话提示词、阶段责任和阶段进度投影使用覆盖值，门禁不删除、不绕过；integrated/landed 冻结",
      },
    },
    dashboardUrl: "/sprint",
    dashboardHubUrl: "/#/dashboards",
    query: {
      id: "sprintId（缺省=心跳里的当前 sprint，否则最新活跃 sprint）",
      status: "按 packet.status 过滤，支持逗号分隔多个状态",
      column: "按状态分组过滤：running | queued | done | attention",
      view: "summary 仅返回精简字段；默认返回完整 packet（含 objective/evidence/scope/acceptance）",
    },
    forAgents: [
      "GET 只读；响应包含 selected（当前 sprint 摘要 + packets）、sprints（所有历史/当前 sprint 摘要）、pipeline（任务如何运行）、runtime（supervisor/runner/heartbeat/磁盘/日志尾部）。",
"selected.sprintId 是稳定的机器批次 ID，selected.name（配合 selected.nameSource=explicit|auto）是看板主标题的人类可读名称；sprints[] 同样返回两者（显式 name 来自 sprint plan --name，否则由 storyGroups 动态推导）。",
      "selected.mode / modeName / modePlugin / storyGroups / modePlugin.materials / modePlugin.documents / modePlugin.method 描述本批使用的开发模式、story 分组、注入的辅助材料、文档交付物声明（固定 template id/version/digest）与方法层（阶段/门禁/角色/文档阶段绑定/记忆与 A2A 绑定，其中 a2a.ownerEndpoints 可按人工负责人路由通知、a2a.roleEndpoints 按阶段责任角色路由通知，owner 端点优先于 role）；继承自定义模式时 modePlugin 还带 extends/lineage 继承链。",
      "每个 packet 带 stageProgress（阶段完成/当前/阻塞）、gateResults + gateProgress（门禁通过/失败/待定）、documentResults + documentProgress（文档已产出/缺失/无效/待校验；format=object 的文档校验 object-template 实例结构与模板摘要）、gateApprovals/gateApprovalLog（人工/judge 裁决记录）、gateJudgeRuns（judge 评审记录）以及 memoryBinding（解析后的记忆 scope/key）。method.stageExecution=serial 时 packet 逐阶段执行：stageIndex 指向当前阶段、stageResults 记录每阶段提交与门禁结果；中间门禁通过后继续下一阶段，末阶段通过才进入 awaiting_integration。manual/judge 门禁用 `facet sprint approve --id <sprintId> --packet <pktId> --gate <gateId> [--by who] [--note text] [--revoke]` 批准/撤销，中间阶段批准后回到 queued 继续下一阶段，末阶段批准后回到 awaiting_integration；未集成串行包可用 `facet sprint reopen --id <sprintId> --packet <pktId> --stage <stageId> [--by who] [--note text] [--force]` 显式回退到指定阶段，旧结果进 packet.stageHistory（接口返回并投影），worktree 重置到该阶段前提交，默认要求干净，integrated/landed 冻结。",
      "本地模式（capabilities.approve=true）可在 /sprint 看板详情直接批准/撤销 manual/judge 门禁，或 POST /api/tide/sprint/approve（body: {sprintId, packetId, gateId, approved, by?, note?}）；托管/登录模式不注册该写路由，仅提供只读投影。",
      "A2A 生命周期事件（packet_blocked/packet_failed/verify_failed/packet_ready/packet_integrated）每次投递（含 skipped）都追加到 packet.a2aLog（最近 20 条经 API 返回：at/attempt/event/ok/skipped/source/outboxId/reason/status/routedBy/owner/roleId/endpoint/transportAttempts/error/reply/receipt；网络错误与 408/429/5xx 默认重试 2 次，4xx 不重试；成功响应可带 tide-a2a-receipt/1 结构化回执 ackId/status/assignee/note/at），packet.a2aNotification 保留最近一次非 skipped 投递结果；最终失败进入 packet.a2aOutbox 待补偿队列（pending/dead，最多 20 条；FACET_A2A_OUTBOX_MAX_ATTEMPTS 默认 3、FACET_A2A_OUTBOX_MAX_PER_CYCLE 默认 5，由 sprint run/loop 自动补偿并在超限标记 dead，手工成功消解条目）；投递失败或漏发可用 `facet sprint notify --id <sprintId> --packet <pktId> --event <event>` 或本地 POST /api/tide/sprint/notify（capabilities.notify，同源）手工补发并写入审计。",
      "阶段级动态覆盖：`facet sprint stage-override --id <sprintId> --packet <pktId> --stage <stageId> [--method text] [--role roleId] [--practices 'a;b'] [--exit-criteria 'a;b'] [--note text] [--by who] [--clear]`、本地 /sprint 看板包详情表单，或本地 POST /api/tide/sprint/stage-override（capabilities.stageOverride，同源）；覆盖写入 packet.stageOverrides/stageOverrideLog，影响下一次阶段提示词、阶段责任与进度投影，但不删除/绕过门禁；integrated/landed 冻结。",
      "每个 packet 可带 abilityBinding（bindings.abilities 解析出的 packs/skills 及计划期 available/missing 检查）和 memoryBinding；能力快照另注入执行环境 FACET_SPRINT_ABILITY_PACKS/FACET_SPRINT_ABILITY_SKILLS/FACET_SPRINT_ABILITY_NOTE。",
      "每个 packet 可带 ownership（assignee/assignedBy/assignedAt/action/note）与 ownershipLog（append-only 审计：at/action/from/to/by/note）；人工责任用 `facet sprint owner --id <sprintId> --packet <pktId> --action <claim|assign|takeover|release> [--to who] [--by who] [--note text]` 操作，本地看板详情直接认领/转交/接管/释放，或 POST /api/tide/sprint/ownership（body: {sprintId, packetId, action, to?, by?, note?}）；integrated/landed/no_changes 冻结，托管/登录模式不注册该写路由。",
      "选择开发模式：GET /api/tide/modes 返回 8 个内置/自定义模式目录（阶段链、门禁、角色、文档、能力装配与缺失提示、当前 active、readiness 就绪度与 explain 阶段契约）；GET /api/tide/modes/recommend?goal=...&strategy=balanced 返回排序建议与原因（默认附带历史完成率/重试率/耗时/门禁失败、自动评审通过/驳回/异常与 A2A 投递健康证据，noHistory=1 关闭）；本地 POST /api/tide/modes/use（capabilities.modeUse，同源）body {id:\"ddd\"|\"auto\"|\"none\"} 校验后写入 ~/.facet/dispatch/dev-mode，下一次规划生效；/sprint 看板提供「开发模式选择」面板（目标推荐 + 目录卡片 + 切换按钮）。CLI 等价：facet mode list/show/explain/compare/validate/recommend/use；tide-guide 的 tide-sprint 技能是同一套流程的人/智能体说明。",
      "跨 Sprint 模式对照实验：`facet mode experiment start <id> --modes bdd,tdd --min-samples 3 --fallback-mode fast-sprint [--activate] --repo .`、`status --sprint-dir <dir>`、`stop [<id>] [--auto-apply]`、`apply [<id>]`、`report [<id>] [--out file]`；HTTP/看板同样可操作：GET /api/tide/modes/experiments 读实验、POST /api/tide/modes/experiments/start 发起、/stop 停止（autoApply 可选）、/apply 按裁决显式切 active（无 decision fail-closed 409），仅本地同源写面；`--activate` 或 `facet mode use auto` 让 supervisor 传 `--mode auto`，运行中 `sprint plan --mode auto|recommend` 按 sprintId 确定性分流并写 sprint.modeExperiment，统计按实验隔离，护栏突破自动回退。verdict 在样本达标后给出 prefer/fallback/inconclusive 与 decision（默认只建议，apply 或 stop --auto-apply 才切 active 模式）；/sprint 看板与 GET /api/tide/sprint 顶层 modeExperiments 展示实验、样本、护栏、verdict 与最近分配记录。",
      "模式市场分发：`facet mode market publish <id> --out-dir <dir> [--key private.pem --key-id id]`、`list --registry <url|file>`、`install <id> --registry ... [--public-key pem --key-id id --require-signature]`、`check/update`；安装校验 sha256、Ed25519 签名、semver、模式继承与对象模板依赖，更新保留备份回滚。",
      "用 selected.packets[].status / statusColumn 判断哪些任务在跑、排队、完成或需要关注；lastError/summary/commitSha 给出结果。",
      "用 ?view=summary 拉轻量清单，用 ?id=<sprintId> 切换历史 sprint，用 ?status=... 或 ?column=... 过滤。",
      "pipeline 是固定流程说明；runtime.heartbeat.phase / freeMb / minFreeMb / cooldownUntil 解释泵当前节奏。",
    ],
    cli: {
      cwd,
      status: "node facet/cli/facet.js sprint status",
      show: selectedId
        ? `node facet/cli/facet.js sprint show --id ${selectedId}`
        : "node facet/cli/facet.js sprint show --id <sprintId>",
      modes: "node facet/cli/facet.js mode list --repo .",
      modeExplain: "node facet/cli/facet.js mode explain <id> --strict --repo .",
      modeCompare: "node facet/cli/facet.js mode compare --strict --repo .",
      modeRecommend: "node facet/cli/facet.js mode recommend --goal \"...\" --repo .",
      modeStats: "node facet/cli/facet.js mode stats",
      modeExperiment: "node facet/cli/facet.js mode experiment start <id> --modes bdd,tdd --min-samples 3 --fallback-mode fast-sprint --activate --repo .",
      modeExperimentApply: "node facet/cli/facet.js mode experiment apply <id> --repo .",
      modeExperimentReport: "node facet/cli/facet.js mode experiment report <id> --out experiment-report.json --sprint-dir <dir>",
      modeMarket: "node facet/cli/facet.js mode market publish|list|install|check|update ...",
      sprintStageOverride: "node facet/cli/facet.js sprint stage-override --id " + (selectedId || "<sprintId>") + " --packet <pktId> --stage <stageId> [--method text] [--role roleId] [--practices 'a;b'] [--add-documents <json|@file>] [--replace-documents <json|@file>] [--note text] [--clear]",
      sprintDocumentMigrate: "node facet/cli/facet.js sprint document-migrate --id " + (selectedId || "<sprintId>") + " --packet <pktId> [--doc <docId>] [--to <templateId@version>] [--fill] [--write] [--by who] [--note text]",
      modeUse: "node facet/cli/facet.js mode use <id|none> --repo .",
      modeValidate: "node facet/cli/facet.js mode validate --repo .",
      sprintApprove: selectedId
        ? `node facet/cli/facet.js sprint approve --id ${selectedId} --packet <pktId> --gate <gateId> [--by who] [--note text] [--revoke]`
        : "node facet/cli/facet.js sprint approve --id <sprintId> --packet <pktId> --gate <gateId> [--by who] [--note text] [--revoke]",
      owner: "node facet/cli/facet.js sprint owner --id " + (selectedId || "<sprintId>") + " --packet <pktId> --action <claim|assign|takeover|release> [--to who] [--by who] [--note text]",
      goalScan: "node facet/cli/facet.js goal scan --repo . --include-changes",
      list: "node facet/cli/facet.js sprint list",
    },
  };
}

function compactPacket(packet) {
  return {
    id: packet.id,
    title: packet.title,
    status: packet.status,
    statusLabel: packet.statusLabel,
    statusColumn: packet.statusColumn,
    source: packet.source ?? null,
    blueprint: packet.blueprint ?? null,
    group: packet.group ?? null,
    storyId: packet.storyId ?? null,
    changeId: packet.changeId ?? null,
    candidateId: packet.candidateId ?? null,
    attempts: packet.attempts ?? null,
    startedAt: packet.startedAt ?? null,
    finishedAt: packet.finishedAt ?? null,
    durationMs: packet.durationMs ?? null,
    lastError: packet.lastError ?? null,
    failureKind: packet.failureKind ?? null,
    failureRetryable: packet.failureRetryable ?? null,
    summary: packet.summary ?? null,
    commitSha: packet.commitSha ?? null,
    changedFiles: Array.isArray(packet.changedFiles) ? packet.changedFiles : [],
    ...(packet.name ? { name: packet.name } : {}),
    stageProgress: packet.stageProgress ?? [],
    ...(packet.responsibility !== undefined ? { responsibility: packet.responsibility } : {}),
    ...(packet.ownership !== undefined ? { ownership: packet.ownership } : {}),
    ...(Array.isArray(packet.ownershipLog) ? { ownershipLog: packet.ownershipLog.slice(-20) } : {}),
    ...(packet.stageIndex != null ? { stageIndex: packet.stageIndex } : {}),
    ...(Array.isArray(packet.stageResults) ? { stageResults: packet.stageResults } : {}),
    ...(Array.isArray(packet.stageHistory) ? { stageHistory: packet.stageHistory.slice(-10) } : {}),
    gateProgress: packet.gateProgress ?? null,
    documentProgress: packet.documentProgress ?? null,
    gateResults: Array.isArray(packet.gateResults) ? packet.gateResults : [],
    documentResults: Array.isArray(packet.documentResults) ? packet.documentResults : [],
    gateApprovals: packet.gateApprovals && typeof packet.gateApprovals === "object" ? packet.gateApprovals : {},
    ...(Array.isArray(packet.gateApprovalLog) ? { gateApprovalLog: packet.gateApprovalLog.slice(-20) } : {}),
    ...(Array.isArray(packet.gateJudgeRuns) ? { gateJudgeRuns: packet.gateJudgeRuns.slice(-10) } : {}),
    ...(packet.abilityBinding ? { abilityBinding: packet.abilityBinding } : {}),
    ...(packet.stageOverrides && Object.keys(packet.stageOverrides).length ? { stageOverrides: packet.stageOverrides } : {}),
    ...(Array.isArray(packet.stageOverrideLog) ? { stageOverrideLog: packet.stageOverrideLog.slice(-20) } : {}),
    ...(Array.isArray(packet.documentMigrations) ? { documentMigrations: packet.documentMigrations.slice(-10) } : {}),
    ...(packet.a2aNotification !== undefined ? { a2aNotification: packet.a2aNotification } : {}),
    ...(Array.isArray(packet.a2aLog) ? { a2aLog: packet.a2aLog.slice(-20) } : {}),
    ...(Array.isArray(packet.a2aOutbox) ? { a2aOutbox: packet.a2aOutbox.slice(-10) } : {}),
  };
}

export function buildWorkstreamsPayload({ env = process.env, repo = null, writeEnabled = false, ledgerFilters = {} } = {}) {
  const dispatchDir = resolveSlotDispatchDir(env);
  const repoFilter = typeof repo === "string" && repo.trim() ? path.resolve(repo.trim()) : null;
  const stored = listWorkstreams({ dispatchDir });
  const workstreams = stored
    .filter((ws) => !repoFilter || path.resolve(ws.repo) === repoFilter)
    .map((ws) => {
      const summary = summarizeWorkstream(ws, { env });
      return {
        ...summary,
        modeSnapshot: ws.modeSnapshot ?? null,
        orchestration: ws.modeSnapshot?.orchestration ?? null,
        strategy: ws.strategy,
        label: ws.label,
      };
    });
  const lf = ledgerFilters && typeof ledgerFilters === "object" ? ledgerFilters : {};
  const pick = (key, fallbackKey = key) => {
    const value = lf[key] ?? lf[fallbackKey];
    return typeof value === "string" && value.trim() ? value.trim() : null;
  };
  return {
    ok: true,
    schema: "tide-workstreams-view/1",
    generatedAt: Date.now(),
    readOnly: true,
    capabilities: {
      write: Boolean(writeEnabled),
      create: Boolean(writeEnabled),
      lifecycle: Boolean(writeEnabled),
      edit: Boolean(writeEnabled),
      clone: Boolean(writeEnabled),
      archive: Boolean(writeEnabled),
      cancel: Boolean(writeEnabled),
      recover: Boolean(writeEnabled),
      detail: true,
      autoRecover: Boolean(writeEnabled),
    },
    count: workstreams.length,
    workstreams,
    documentLedger: buildDocumentLedger({
      env,
      workstreamId: pick("workstreamId", "workstream"),
      mode: pick("mode"),
      template: pick("template"),
      status: pick("status"),
      action: pick("action"),
      sprintId: pick("sprintId"),
      packetId: pick("packetId"),
    }),
    globalSlots: globalSlotStatus({ dispatchDir }),
    landLocks: landLockStatus({ dispatchDir }),
    guide: {
      cli: "facet workstream create|edit|clone|list|show|tick|pause|resume|archive|remove|cancel|run|auto-recover|recover|retry",
      create: writeEnabled ? "POST /api/tide/workstreams/create" : null,
      action: writeEnabled ? "POST /api/tide/workstreams/action" : null,
      detail: "GET /api/tide/workstreams/run?id=<runId>",
      recover: writeEnabled ? "POST /api/tide/workstreams/action {action:\"recover\", id, run?, packets?, by?, note?}" : null,
      note: "一个 Workstream 固定一个 mode 快照与仓库范围；多个 Workstream 并行，共享全局 18 槽与串行落地锁。Sprint 仅是 batch 策略下 fast-sprint 的批次名称。",
    },
  };
}

export function readSprintSnapshot({
  env = process.env,
  dir = null,
  id = null,
  status = null,
  column = null,
  view = null,
  writeEnabled = false,
  now = Date.now(),
} = {}) {
  const { root, records, messages } = loadStore(dir, env);
  const modeStats = aggregateModeStats(records.map((entry) => entry.record));
  const modeExperiments = experimentStatus(loadExperiments(defaultExperimentsFile(env)), { records: records.map((entry) => entry.record) });
  const dispatchDir = resolveDispatchDir(env);
  const heartbeat = readJsonSafe(path.join(dispatchDir, "sprint.heartbeat"));
  const workstreams = listWorkstreams({ dispatchDir: resolveSlotDispatchDir(env) })
    .map((ws) => summarizeWorkstream(ws, { env }));
  const workstreamSlots = globalSlotStatus({ dispatchDir: resolveSlotDispatchDir(env) });
  const requestedId = typeof id === "string" && id.trim() ? id.trim() : null;
  const selectedId = pickSelectedId(records, heartbeat, requestedId);

  const sprints = records.map(({ record, file, mtimeMs }) => summarizeRecord(record, { file, mtimeMs, now }));

  if (requestedId && selectedId && !records.some((entry) => entry.record.sprintId === requestedId)) {
    return {
      ok: false,
      error: "sprint_not_found",
      requestedId,
      available: sprints.map((s) => s.sprintId),
      storeDir: root,
      generatedAt: now,
    };
  }

  const entry = selectedId ? records.find((item) => item.record.sprintId === selectedId) : null;
  if (!entry) {
    return {
      ok: true,
      service: "facet-tide-sprint",
      generatedAt: now,
      readOnly: true,
      capabilities: { approve: Boolean(writeEnabled), ownership: Boolean(writeEnabled), notify: Boolean(writeEnabled), stageOverride: Boolean(writeEnabled), documentMigrate: Boolean(writeEnabled), modeUse: Boolean(writeEnabled), modeExperiment: Boolean(writeEnabled) },
      selectedId: null,
      selected: null,
      sprints: [],
      messages: [...messages, "no sprint records in store"],
      modeStats,
      modeExperiments,
      workstreams,
      globalSlots: workstreamSlots,
      pipeline: SPRINT_PIPELINE,
      runtime: publicRuntime(env, now, null),
      guide: publicGuide({ selectedId: null, repoRoot: null, env, writeEnabled }),
    };
  }

  const record = entry.record;
  const summary = sprints.find((item) => item.sprintId === selectedId);
  const selectedMethod = summary?.modePlugin?.method ?? null;
  const selectedDocuments = summary?.modePlugin?.documents ?? [];
  const normalized = (Array.isArray(record.packets) ? record.packets : []).map((p) => normalizePacket(p, now, selectedMethod, selectedDocuments));

  const statuses = typeof status === "string" && status.trim()
    ? new Set(status.split(",").map((s) => s.trim()).filter(Boolean))
    : null;
  const columnFilter = typeof column === "string" && column.trim() ? column.trim() : null;
  const compact = view === "summary";

  let packets = normalized;
  if (statuses) packets = packets.filter((p) => statuses.has(p.status));
  if (columnFilter) packets = packets.filter((p) => p.statusColumn === columnFilter);

  const selected = {
    ...summary,
    packets: compact ? packets.map(compactPacket) : packets,
    filter: {
      status: statuses ? [...statuses] : null,
      column: columnFilter,
      view: compact ? "summary" : "full",
      returned: packets.length,
    },
    totalPackets: normalized.length,
  };

  return {
    ok: true,
    service: "facet-tide-sprint",
    generatedAt: now,
    readOnly: true,
    capabilities: { approve: Boolean(writeEnabled), ownership: Boolean(writeEnabled), notify: Boolean(writeEnabled), stageOverride: Boolean(writeEnabled), documentMigrate: Boolean(writeEnabled), modeUse: Boolean(writeEnabled), modeExperiment: Boolean(writeEnabled) },
    selectedId,
    selected,
    sprints,
    messages,
    modeStats,
    modeExperiments,
    workstreams,
    globalSlots: workstreamSlots,
    pipeline: SPRINT_PIPELINE,
    runtime: publicRuntime(env, now, record),
    guide: publicGuide({ selectedId, repoRoot: record.repoRoot || null, env, writeEnabled }),
  };
}

function corsHeaders(req) {
  const origin = String(req?.headers?.origin || "");
  const allow = origin || "*";
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    Vary: "Origin",
  };
}

function isCrossOriginRequest(req) {
  const origin = req?.headers?.origin;
  if (origin) {
    let originHost = "";
    try {
      originHost = new URL(origin).host.toLowerCase();
    } catch {
      return true;
    }
    const host = String(req?.headers?.host || "").trim().toLowerCase();
    if (!host || originHost !== host) return true;
  }
  const site = String(req?.headers?.["sec-fetch-site"] || "").toLowerCase();
  return site === "cross-site";
}

const APPROVE_ERROR_STATUS = Object.freeze({
  USAGE: 400,
  PACKET_NOT_FOUND: 404,
  GATE_NOT_FOUND: 404,
  GATE_NOT_APPROVABLE: 409,
  PACKET_ALREADY_INTEGRATED: 409,
});

const STAGE_OVERRIDE_ERROR_STATUS = Object.freeze({
  USAGE: 400,
  PACKET_NOT_FOUND: 404,
  STAGE_NOT_FOUND: 404,
  STAGE_OVERRIDE_INVALID: 400,
  STAGE_OVERRIDE_UNAVAILABLE: 400,
  PACKET_ALREADY_INTEGRATED: 409,
});

const OWNERSHIP_ERROR_STATUS = Object.freeze({
  USAGE: 400,
  TAKEOVER_NOTE_REQUIRED: 400,
  PACKET_NOT_FOUND: 404,
  PACKET_CLOSED: 409,
  OWNERSHIP_CONFLICT: 409,
  OWNERSHIP_NOT_CLAIMED: 409,
  OWNERSHIP_UNCHANGED: 409,
});

export function registerSprintRoutes(app, { resolveUser, writeEnabled = false } = {}) {
  if (typeof resolveUser !== "function") {
    throw new TypeError("registerSprintRoutes requires resolveUser(req)");
  }

  app.options("/api/tide/sprint", (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", String(req?.headers?.origin || "*"));
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.setHeader("Vary", "Origin");
    res.status(204).end();
  });

  app.get("/api/tide/sprint", (req, res) => {
    for (const [k, v] of Object.entries(corsHeaders(req))) res.setHeader(k, v);
    res.setHeader("Cache-Control", "no-store");
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    try {
      const snapshot = readSprintSnapshot({
        id: typeof req.query?.id === "string" ? req.query.id : null,
        status: typeof req.query?.status === "string" ? req.query.status : null,
        column: typeof req.query?.column === "string" ? req.query.column : null,
        view: typeof req.query?.view === "string" ? req.query.view : null,
        writeEnabled: Boolean(writeEnabled),
      });
      res.status(snapshot.ok === false ? 404 : 200).json(snapshot);
    } catch (err) {
      console.error("[tide-sprint] read failed:", err?.message ?? err);
      res.status(500).json({
        ok: false,
        error: "sprint_read_failed",
        detail: String(err?.message ?? err).slice(0, 240),
      });
    }
  });

  app.options("/api/tide/document-ledger", (req, res) => {
    for (const [k, v] of Object.entries(corsHeaders(req))) res.setHeader(k, v);
    res.status(204).end();
  });

  app.get("/api/tide/document-ledger", (req, res) => {
    for (const [k, v] of Object.entries(corsHeaders(req))) res.setHeader(k, v);
    res.setHeader("Cache-Control", "no-store");
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    try {
      const ledger = buildDocumentLedger({
        env: process.env,
        dispatchDir: resolveSlotDispatchDir(process.env),
        workstreamId: typeof req.query?.workstream === "string" ? req.query.workstream : null,
        mode: typeof req.query?.mode === "string" ? req.query.mode : null,
        template: typeof req.query?.template === "string" ? req.query.template : null,
        status: typeof req.query?.status === "string" ? req.query.status : null,
        action: typeof req.query?.action === "string" ? req.query.action : null,
        sprintId: typeof req.query?.sprintId === "string" ? req.query.sprintId : null,
        packetId: typeof req.query?.packetId === "string" ? req.query.packetId : null,
      });
      res.status(200).json({ ok: true, ...ledger });
    } catch (err) {
      console.error("[tide-document-ledger] read failed:", err?.message ?? err);
      res.status(500).json({ ok: false, error: "document_ledger_read_failed", detail: String(err?.message ?? err).slice(0, 240) });
    }
  });

  app.options("/api/tide/workstreams", (req, res) => {
    for (const [k, v] of Object.entries(corsHeaders(req))) res.setHeader(k, v);
    res.status(204).end();
  });

  app.get("/api/tide/workstreams", (req, res) => {
    for (const [k, v] of Object.entries(corsHeaders(req))) res.setHeader(k, v);
    res.setHeader("Cache-Control", "no-store");
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    try {
      const repo = typeof req.query?.repo === "string" ? req.query.repo : null;
      const ledgerFilters = {
        workstream: typeof req.query?.workstream === "string" ? req.query.workstream : null,
        mode: typeof req.query?.mode === "string" ? req.query.mode : null,
        template: typeof req.query?.template === "string" ? req.query.template : null,
        status: typeof req.query?.status === "string" ? req.query.status : null,
        action: typeof req.query?.action === "string" ? req.query.action : null,
        sprintId: typeof req.query?.sprintId === "string" ? req.query.sprintId : null,
        packetId: typeof req.query?.packetId === "string" ? req.query.packetId : null,
      };
      const payload = buildWorkstreamsPayload({ env: process.env, repo, writeEnabled: Boolean(writeEnabled), ledgerFilters });
      res.status(200).json(payload);
    } catch (err) {
      console.error("[tide-workstreams] read failed:", err?.message ?? err);
      res.status(500).json({ ok: false, error: "workstreams_read_failed", detail: String(err?.message ?? err).slice(0, 240) });
    }
  });

  app.get("/api/tide/workstreams/run", (req, res) => {
    for (const [k, v] of Object.entries(corsHeaders(req))) res.setHeader(k, v);
    res.setHeader("Cache-Control", "no-store");
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    try {
      const runId = typeof req.query?.id === "string" ? req.query.id.trim() : "";
      if (!runId) {
        res.status(400).json({ ok: false, error: "invalid_request", code: "WORKSTREAM_RUN_REQUIRED", detail: "id (runId) is required" });
        return;
      }
      const detail = workstreamRunDetail(runId, { env: process.env, dispatchDir: resolveSlotDispatchDir(process.env) });
      const expectedWorkstream = typeof req.query?.workstream === "string" ? req.query.workstream.trim() : "";
      if (expectedWorkstream && detail.workstreamId !== expectedWorkstream) {
        res.status(409).json({ ok: false, error: "workstream_run_mismatch", code: "WORKSTREAM_RUN_MISMATCH", detail: `run ${runId} belongs to workstream ${detail.workstreamId}` });
        return;
      }
      res.status(200).json(detail);
    } catch (err) {
      const code = err?.code ?? "WORKSTREAM_ERROR";
      const status = ["WORKSTREAM_RUN_NOT_FOUND", "WORKSTREAM_RUN_UNBOUND"].includes(code) ? 404 : (code === "WORKSTREAM_RUN_REQUIRED" ? 400 : 500);
      res.status(status).json({ ok: false, error: String(code).toLowerCase(), code, detail: String(err?.message ?? err).slice(0, 300) });
    }
  });

  if (writeEnabled) {
    app.post("/api/tide/workstreams/create", (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      if (isCrossOriginRequest(req)) {
        res.status(403).json({ ok: false, error: "cross_origin_forbidden", detail: "workstream writes are only available same-origin" });
        return;
      }
      const user = resolveUser(req);
      if (!user) {
        res.status(401).json({ ok: false, error: "Authentication required", loginUrl: "/auth/login" });
        return;
      }
      const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
      try {
        const repo = resolveModeRepoRoot({ requested: typeof body.repo === "string" ? body.repo : null, env: process.env });
        const ws = createWorkstream({
          id: body.id,
          mode: body.mode ?? "fast-sprint",
          repo,
          name: body.name,
          blueprint: body.blueprint,
          domain: body.domain,
          strategy: body.strategy,
          maxItems: body.maxItems !== undefined ? Number(body.maxItems) : undefined,
          maxSlots: body.maxSlots !== undefined ? Number(body.maxSlots) : undefined,
          priority: body.priority !== undefined ? Number(body.priority) : undefined,
          tags: body.tags,
          verifyCommand: body.verifyCommand,
          recoveryPolicy: body.recoveryPolicy,
          owner: typeof body.owner === "string" && body.owner.trim() ? body.owner.trim() : (user?.email ? String(user.email) : undefined),
          team: typeof body.team === "string" && body.team.trim() ? body.team.trim() : (Array.isArray(user?.groups) && user.groups.length ? String(user.groups[0]) : undefined),
          createdBy: user?.email ? String(user.email) : undefined,
          includeChanges: body.includeChanges === true,
          paused: body.paused === true,
        }, { env: process.env, dispatchDir: resolveSlotDispatchDir(process.env), overwrite: body.force === true });
        res.status(200).json({ ok: true, workstream: summarizeWorkstream(ws, { env: process.env }) });
      } catch (err) {
        const code = err?.code ?? "WORKSTREAM_ERROR";
        const status = code === "WORKSTREAM_EXISTS" ? 409 : (code === "WORKSTREAM_QUOTA_EXCEEDED" || code === "WORKSTREAM_USER_QUOTA_EXCEEDED" ? 429 : (code === "WORKSTREAM_REPO_NOT_FOUND" ? 404 : (["WORKSTREAM_ID_INVALID", "WORKSTREAM_STRATEGY_INVALID", "WORKSTREAM_VERIFY_COMMAND_INVALID", "USAGE", "DEV_MODE_INVALID", "DEV_MODE_NOT_FOUND"].includes(code) ? 400 : 500)));
        res.status(status).json({
          ok: false,
          error: String(code).toLowerCase(),
          code,
          detail: String(err?.message ?? err).slice(0, 300),
          ...(err?.details ? { details: err.details } : {}),
        });
      }
    });

    app.post("/api/tide/workstreams/action", (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      if (isCrossOriginRequest(req)) {
        res.status(403).json({ ok: false, error: "cross_origin_forbidden", detail: "workstream writes are only available same-origin" });
        return;
      }
      const user = resolveUser(req);
      if (!user) {
        res.status(401).json({ ok: false, error: "Authentication required", loginUrl: "/auth/login" });
        return;
      }
      const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
      const id = String(body.id ?? "").trim();
      const action = String(body.action ?? "").trim();
      if (!id || !["pause", "resume", "remove", "recover", "archive", "cancel", "auto-recover", "edit", "update", "clone", "mode-migrate"].includes(action)) {
        res.status(400).json({ ok: false, error: "invalid_request", code: "USAGE", detail: "id and action(pause|resume|archive|remove|edit|clone|cancel|auto-recover|recover|mode-migrate) are required" });
        return;
      }
      try {
        const dispatchDir = resolveSlotDispatchDir(process.env);
        if (action === "mode-migrate") {
          const existing = readWorkstream(id, { dispatchDir });
          if (!existing) {
            res.status(404).json({ ok: false, error: "workstream_not_found", code: "WORKSTREAM_NOT_FOUND", detail: `workstream not found: ${id}` });
            return;
          }
          if (!canMutateWorkstream(existing, user)) {
            res.status(403).json({ ok: false, error: "workstream_forbidden", code: "WORKSTREAM_FORBIDDEN", detail: "current user is not owner/team member of this workstream" });
            return;
          }
          const by = typeof body.by === "string" && body.by.trim() ? body.by.trim() : (user?.email ? String(user.email) : "dashboard");
          const result = migrateWorkstreamMode(id, {
            apply: body.apply === true,
            by,
            note: typeof body.note === "string" ? body.note : "",
            env: process.env,
            dispatchDir,
          });
          res.status(result.ok ? 200 : 409).json(result);
          return;
        }
        if (action === "recover") {
          const existing = readWorkstream(id, { dispatchDir });
          if (!existing) {
            res.status(404).json({ ok: false, error: "workstream_not_found", code: "WORKSTREAM_NOT_FOUND", detail: `workstream not found: ${id}` });
            return;
          }
          if (!canMutateWorkstream(existing, user)) {
            res.status(403).json({ ok: false, error: "workstream_forbidden", code: "WORKSTREAM_FORBIDDEN", detail: "current user is not owner/team member of this workstream" });
            return;
          }
          let runId = String(body.run ?? "").trim();
          if (!runId) {
            const latest = findRecoverableWorkstreamRun(id, { env: process.env });
            if (!latest) {
              res.status(404).json({ ok: false, error: "workstream_run_no_recoverable", code: "WORKSTREAM_RUN_NO_RECOVERABLE", detail: `no run with recoverable failed/blocked packets for workstream: ${id}` });
              return;
            }
            runId = latest.runId;
          }
          const result = recoverWorkstreamRun(runId, {
            workstreamId: id,
            packetIds: body.packets ?? null,
            by: typeof body.by === "string" && body.by.trim() ? body.by.trim() : (user?.email ? String(user.email) : "dashboard"),
            note: typeof body.note === "string" ? body.note : "",
            dryRun: body.dryRun === true,
            env: process.env,
            dispatchDir,
          });
          res.status(200).json({ ...result, workstream: summarizeWorkstream(existing, { env: process.env }) });
          return;
        }
        const by = typeof body.by === "string" && body.by.trim() ? body.by.trim() : (user?.email ? String(user.email) : "dashboard");
        if (action === "remove") {
          const removeExisting = readWorkstream(id, { dispatchDir });
          if (removeExisting && !canMutateWorkstream(removeExisting, user)) {
            res.status(403).json({ ok: false, error: "workstream_forbidden", code: "WORKSTREAM_FORBIDDEN", detail: "current user is not owner/team member of this workstream" });
            return;
          }
          const removed = removeWorkstream(id, { dispatchDir, force: body.force === true, env: process.env });
          if (!removed) {
            res.status(404).json({ ok: false, error: "workstream_not_found", code: "WORKSTREAM_NOT_FOUND", detail: `workstream not found: ${id}` });
            return;
          }
          res.status(200).json({ ok: true, id, removed: true });
          return;
        }
        if (action === "clone") {
          const cloneSource = readWorkstream(id, { dispatchDir });
          if (cloneSource && !canMutateWorkstream(cloneSource, user)) {
            res.status(403).json({ ok: false, error: "workstream_forbidden", code: "WORKSTREAM_FORBIDDEN", detail: "current user is not owner/team member of this workstream" });
            return;
          }
          const newId = String(body.newId ?? "").trim();
          const ws = cloneWorkstream(id, newId, {
            name: body.name,
            maxItems: body.maxItems !== undefined ? Number(body.maxItems) : undefined,
            maxSlots: body.maxSlots !== undefined ? Number(body.maxSlots) : undefined,
            priority: body.priority !== undefined ? Number(body.priority) : undefined,
            tags: body.tags,
            verifyCommand: body.verifyCommand,
            recoveryPolicy: body.recoveryPolicy,
            blueprint: body.blueprint,
            domain: body.domain,
            paused: body.paused === true,
          }, { dispatchDir });
          res.status(200).json({ ok: true, workstream: summarizeWorkstream(ws, { env: process.env }) });
          return;
        }
        const existing = readWorkstream(id, { dispatchDir });
        if (!existing) {
          res.status(404).json({ ok: false, error: "workstream_not_found", code: "WORKSTREAM_NOT_FOUND", detail: `workstream not found: ${id}` });
          return;
        }
        if (!canMutateWorkstream(existing, user)) {
          res.status(403).json({ ok: false, error: "workstream_forbidden", code: "WORKSTREAM_FORBIDDEN", detail: "current user is not owner/team member of this workstream" });
          return;
        }
        if (action === "edit" || action === "update") {
          const patch = {};
          for (const key of ["name", "mode", "repo", "strategy", "maxItems", "maxSlots", "priority", "tags", "verifyCommand", "recoveryPolicy", "scope", "blueprint", "domain", "includeChanges"]) {
            if (body[key] !== undefined) patch[key] = key === "maxItems" || key === "maxSlots" || key === "priority" ? Number(body[key]) : body[key];
          }
          const ws = editWorkstream(id, patch, { dispatchDir, env: process.env, by, note: typeof body.note === "string" ? body.note : "" });
          res.status(200).json({ ok: true, workstream: summarizeWorkstream(ws, { env: process.env }) });
          return;
        }
        if (action === "archive") {
          const ws = archiveWorkstream(id, { dispatchDir, by });
          res.status(200).json({ ok: true, workstream: summarizeWorkstream(ws, { env: process.env }) });
          return;
        }
        if (action === "pause") {
          const ws = pauseWorkstream(id, { dispatchDir, reason: typeof body.reason === "string" && body.reason.trim() ? body.reason.trim() : "paused", by });
          res.status(200).json({ ok: true, workstream: summarizeWorkstream(ws, { env: process.env }) });
          return;
        }
        if (action === "resume") {
          const ws = resumeWorkstream(id, { dispatchDir, by });
          res.status(200).json({ ok: true, workstream: summarizeWorkstream(ws, { env: process.env }) });
          return;
        }
        if (action === "cancel") {
          let runId = String(body.run ?? "").trim();
          if (!runId) {
            const latest = findRecoverableWorkstreamRun(id, { env: process.env });
            if (!latest) {
              res.status(404).json({ ok: false, error: "workstream_run_no_cancelable", code: "WORKSTREAM_RUN_NO_CANCELABLE", detail: `no cancelable run for workstream: ${id}` });
              return;
            }
            runId = latest.runId;
          }
          const result = cancelWorkstreamRun(runId, { workstreamId: id, by, note: typeof body.note === "string" ? body.note : "", env: process.env, dispatchDir });
          const latest = readWorkstream(id, { dispatchDir }) ?? existing;
          res.status(200).json({ ...result, workstream: summarizeWorkstream(latest, { env: process.env }) });
          return;
        }
        if (action === "auto-recover") {
          const result = autoRecoverWorkstreamRuns(id, { env: process.env, dispatchDir, dryRun: body.dryRun === true });
          const latest = readWorkstream(id, { dispatchDir }) ?? existing;
          res.status(200).json({ ...result, workstream: summarizeWorkstream(latest, { env: process.env }) });
          return;
        }
        const ws = resumeWorkstream(id, { dispatchDir, by });
        res.status(200).json({ ok: true, workstream: summarizeWorkstream(ws, { env: process.env }) });
      } catch (err) {
        const code = err?.code ?? "WORKSTREAM_ERROR";
        const status = ["WORKSTREAM_NOT_FOUND", "WORKSTREAM_RUN_NOT_FOUND", "WORKSTREAM_RUN_NO_RECOVERABLE", "WORKSTREAM_RUN_NO_CANCELABLE", "WORKSTREAM_RUN_UNBOUND"].includes(code)
          ? 404
          : (["WORKSTREAM_RUN_ACTIVE", "WORKSTREAM_RUN_MISMATCH", "WORKSTREAM_PACKET_NOT_RECOVERABLE", "WORKSTREAM_ACTIVE_RUNS", "WORKSTREAM_ARCHIVED", "WORKSTREAM_EXISTS", "WORKSTREAM_RUN_ACTIVE_CANCEL"].includes(code)
            ? 409
            : (["WORKSTREAM_ID_INVALID", "WORKSTREAM_FIELD_IMMUTABLE", "WORKSTREAM_NAME_INVALID", "WORKSTREAM_SLOTS_INVALID", "WORKSTREAM_ITEMS_INVALID", "WORKSTREAM_PRIORITY_INVALID", "WORKSTREAM_STRATEGY_INVALID", "WORKSTREAM_VERIFY_COMMAND_INVALID", "USAGE"].includes(code) ? 400 : 500));
        res.status(status).json({
          ok: false,
          error: String(code).toLowerCase(),
          code,
          detail: String(err?.message ?? err).slice(0, 300),
          ...(err?.details ? { details: err.details } : {}),
        });
      }
    });
  }

  app.options("/api/tide/modes", (req, res) => {
    for (const [k, v] of Object.entries(corsHeaders(req))) res.setHeader(k, v);
    res.status(204).end();
  });

  app.get("/api/tide/modes", (req, res) => {
    for (const [k, v] of Object.entries(corsHeaders(req))) res.setHeader(k, v);
    res.setHeader("Cache-Control", "no-store");
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    try {
      const repo = typeof req.query?.repo === "string" ? req.query.repo : null;
      const payload = buildModesPayload({ repoRoot: repo, env: process.env, writeEnabled: Boolean(writeEnabled) });
      res.status(200).json({ ...payload, guide: { read: "GET /api/tide/modes", recommend: "GET /api/tide/modes/recommend?goal=...&strategy=balanced", use: "/api/tide/modes/use" } });
    } catch (err) {
      console.error("[tide-modes] read failed:", err?.message ?? err);
      res.status(500).json({ ok: false, error: "mode_catalog_failed", detail: String(err?.message ?? err).slice(0, 240) });
    }
  });

  app.get("/api/tide/modes/recommend", (req, res) => {
    for (const [k, v] of Object.entries(corsHeaders(req))) res.setHeader(k, v);
    res.setHeader("Cache-Control", "no-store");
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    try {
      const repo = resolveModeRepoRoot({ requested: typeof req.query?.repo === "string" ? req.query.repo : null, env: process.env });
      const listed = listDevModes({ repoRoot: repo });
      const noHistory = req.query?.noHistory === "1" || req.query?.noHistory === "true";
      const history = noHistory ? null : loadModeHistory({ env: process.env });
      const strategy = typeof req.query?.strategy === "string" && req.query.strategy.trim() ? req.query.strategy.trim() : "balanced";
      const goal = typeof req.query?.goal === "string" ? req.query.goal : "";
      const picked = recommendDevModes({ goal, modes: listed.modes, history, strategy });
      res.status(200).json({
        ok: true,
        schema: "tide-mode-recommendation/1",
        generatedAt: Date.now(),
        repoRoot: repo,
        active: readActiveModeSafe(process.env),
        ...picked,
      });
    } catch (err) {
      console.error("[tide-modes] recommend failed:", err?.message ?? err);
      res.status(500).json({ ok: false, error: "mode_recommend_failed", detail: String(err?.message ?? err).slice(0, 240) });
    }
  });

  app.get("/api/tide/modes/stats", (req, res) => {
    for (const [k, v] of Object.entries(corsHeaders(req))) res.setHeader(k, v);
    res.setHeader("Cache-Control", "no-store");
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    try {
      res.status(200).json(buildModeStatsPayload({ env: process.env }));
    } catch (err) {
      console.error("[tide-modes] stats read failed:", err?.message ?? err);
      res.status(500).json({ ok: false, error: "mode_stats_read_failed", detail: String(err?.message ?? err).slice(0, 240) });
    }
  });

  app.get("/api/tide/modes/scorecards", (req, res) => {
    for (const [k, v] of Object.entries(corsHeaders(req))) res.setHeader(k, v);
    res.setHeader("Cache-Control", "no-store");
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    try {
      const repo = resolveModeRepoRoot({ requested: typeof req.query?.repo === "string" ? req.query.repo : null, env: process.env });
      res.status(200).json(buildModeScorecardsPayload({ env: process.env, repoRoot: repo }));
    } catch (err) {
      console.error("[tide-modes] scorecards failed:", err?.message ?? err);
      res.status(500).json({ ok: false, error: "mode_scorecards_failed", detail: String(err?.message ?? err).slice(0, 240) });
    }
  });

  app.get("/api/tide/modes/route", (req, res) => {
    for (const [k, v] of Object.entries(corsHeaders(req))) res.setHeader(k, v);
    res.setHeader("Cache-Control", "no-store");
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    try {
      const repo = resolveModeRepoRoot({ requested: typeof req.query?.repo === "string" ? req.query.repo : null, env: process.env });
      let profile = null;
      if (typeof req.query?.profile === "string" && req.query.profile.trim()) {
        try { profile = JSON.parse(req.query.profile); } catch { profile = null; }
      }
      const strategy = typeof req.query?.strategy === "string" && req.query.strategy.trim() ? req.query.strategy.trim() : "balanced";
      if (!["balanced", "reliability", "speed"].includes(strategy)) {
        res.status(400).json({ ok: false, error: "invalid_strategy", detail: "strategy must be balanced|reliability|speed" });
        return;
      }
      res.status(200).json(buildModeRouterPayload({
        goal: typeof req.query?.goal === "string" ? req.query.goal : "",
        profile,
        strategy,
        noHistory: req.query?.noHistory === "1" || req.query?.noHistory === "true",
        repoRoot: repo,
        env: process.env,
      }));
    } catch (err) {
      console.error("[tide-modes] route failed:", err?.message ?? err);
      res.status(500).json({ ok: false, error: "mode_route_failed", detail: String(err?.message ?? err).slice(0, 240) });
    }
  });

  app.get("/api/tide/modes/benchmarks", (req, res) => {
    for (const [k, v] of Object.entries(corsHeaders(req))) res.setHeader(k, v);
    res.setHeader("Cache-Control", "no-store");
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    try {
      res.status(200).json(buildBenchmarkCatalogPayload({ env: process.env }));
    } catch (err) {
      console.error("[tide-modes] benchmark catalog failed:", err?.message ?? err);
      res.status(500).json({ ok: false, error: "mode_benchmark_catalog_failed", detail: String(err?.message ?? err).slice(0, 240) });
    }
  });

  app.get("/api/tide/modes/benchmark", (req, res) => {
    for (const [k, v] of Object.entries(corsHeaders(req))) res.setHeader(k, v);
    res.setHeader("Cache-Control", "no-store");
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    try {
      const planFile = typeof req.query?.plan === "string" && req.query.plan.trim() ? path.resolve(req.query.plan) : null;
      res.status(200).json(buildBenchmarkPayload({ planFile, env: process.env }));
    } catch (err) {
      console.error("[tide-modes] benchmark failed:", err?.message ?? err);
      res.status(500).json({ ok: false, error: "mode_benchmark_failed", detail: String(err?.message ?? err).slice(0, 240) });
    }
  });

  const monitorHandler = (req, res) => {
    for (const [k, v] of Object.entries(corsHeaders(req))) res.setHeader(k, v);
    res.setHeader("Cache-Control", "no-store");
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    try {
      const repo = resolveModeRepoRoot({ requested: typeof req.query?.repo === "string" ? req.query.repo : null, env: process.env });
      res.status(200).json(buildTideMonitorPayload({ env: process.env, repoRoot: repo }));
    } catch (err) {
      console.error("[tide-monitor] read failed:", err?.message ?? err);
      res.status(500).json({ ok: false, error: "tide_monitor_failed", detail: String(err?.message ?? err).slice(0, 240) });
    }
  };
  app.get("/api/tide/monitor", monitorHandler);
  app.get("/api/tide/eval", monitorHandler);

  app.get("/api/tide/eval/run", (req, res) => {
    for (const [k, v] of Object.entries(corsHeaders(req))) res.setHeader(k, v);
    res.setHeader("Cache-Control", "no-store");
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    try {
      const runId = typeof req.query?.runId === "string" ? req.query.runId : (typeof req.query?.id === "string" ? req.query.id : "");
      const payload = buildRunEvalPayload({ runId, env: process.env });
      if (!payload.ok) {
        res.status(payload.error === "run_not_found" ? 404 : 400).json(payload);
        return;
      }
      res.status(200).json(payload);
    } catch (err) {
      console.error("[tide-eval] run read failed:", err?.message ?? err);
      res.status(500).json({ ok: false, error: "tide_run_eval_failed", detail: String(err?.message ?? err).slice(0, 240) });
    }
  });

  app.get("/api/tide/modes/experiments/report", (req, res) => {
    for (const [k, v] of Object.entries(corsHeaders(req))) res.setHeader(k, v);
    res.setHeader("Cache-Control", "no-store");
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    try {
      const history = loadModeHistoryRecords({ env: process.env });
      const report = experimentReport(loadExperiments(defaultExperimentsFile(process.env)), {
        experimentId: typeof req.query?.id === "string" ? req.query.id.trim() : "",
        records: history.records,
      });
      if (req.query?.download === "1" || req.query?.download === "true") {
        const safeId = String(report.experimentId || "latest").replace(/[^a-zA-Z0-9._-]/g, "_");
        res.setHeader("Content-Disposition", `attachment; filename="tide-mode-experiment-report-${safeId}.json"`);
      }
      res.status(200).json(report);
    } catch (err) {
      const status = experimentErrorStatus(err?.code);
      res.status(status).json({
        ok: false,
        error: err?.code ? String(err.code).toLowerCase() : "mode_experiment_report_failed",
        code: err?.code ?? "MODE_EXPERIMENT_REPORT_FAILED",
        detail: String(err?.message ?? err).slice(0, 300),
      });
    }
  });

  app.get("/api/tide/modes/experiments", (req, res) => {
    for (const [k, v] of Object.entries(corsHeaders(req))) res.setHeader(k, v);
    res.setHeader("Cache-Control", "no-store");
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    try {
      const repo = typeof req.query?.repo === "string" ? req.query.repo : null;
      res.status(200).json(buildExperimentsPayload({ repoRoot: repo, env: process.env, writeEnabled: Boolean(writeEnabled) }));
    } catch (err) {
      console.error("[tide-modes] experiments read failed:", err?.message ?? err);
      res.status(500).json({ ok: false, error: "mode_experiments_read_failed", detail: String(err?.message ?? err).slice(0, 240) });
    }
  });

  // Local-only write face: direct approval from the /sprint board. Mounted
  // ONLY when the process is in local loopback-no-login posture; hosted
  // deployments do not register the handler at all (route-not-present).
  if (writeEnabled) {
    app.post("/api/tide/monitor/ack", (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      if (isCrossOriginRequest(req)) {
        res.status(403).json({ ok: false, error: "cross_origin_forbidden", detail: "alert acknowledgements are only available same-origin" });
        return;
      }
      const user = resolveUser(req);
      if (!user) {
        res.status(401).json({ ok: false, error: "Authentication required", loginUrl: "/auth/login" });
        return;
      }
      const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
      const alertId = typeof body.id === "string" ? body.id.trim() : "";
      if (!alertId) {
        res.status(400).json({ ok: false, error: "invalid_request", code: "USAGE", detail: "id is required" });
        return;
      }
      try {
        const action = body.action === "unack" ? "unack" : "ack";
        if (action === "unack") {
          const out = clearAlertAck(alertId, { env: process.env });
          res.json({ ok: true, action, id: alertId, removed: out.removed });
          return;
        }
        const hours = body.hours === undefined ? 24 : Number(body.hours);
        const ack = ackAlert(alertId, {
          hours: Number.isFinite(hours) && hours > 0 ? hours : 24,
          note: typeof body.note === "string" ? body.note : "",
          by: typeof body.by === "string" && body.by.trim() ? body.by.trim() : (user.email || "dashboard"),
          env: process.env,
        });
        res.json({ ok: true, action, id: alertId, ack });
      } catch (err) {
        res.status(500).json({ ok: false, error: "tide_alert_ack_failed", detail: String(err?.message ?? err).slice(0, 240) });
      }
    });

    app.post("/api/tide/monitor/notify", async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      if (isCrossOriginRequest(req)) {
        res.status(403).json({ ok: false, error: "cross_origin_forbidden", detail: "alert notifications are only available same-origin" });
        return;
      }
      const user = resolveUser(req);
      if (!user) {
        res.status(401).json({ ok: false, error: "Authentication required", loginUrl: "/auth/login" });
        return;
      }
      const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
      try {
        const payload = buildTideMonitorPayload({ env: process.env, repoRoot: req.query?.repo || null });
        const out = await notifyTideAlerts({
          health: payload.health,
          env: process.env,
          channels: body.channels,
          dedupeHours: body.hours ?? 6,
          force: Boolean(body.force),
        });
        res.status(out.ok ? 200 : 500).json(out);
      } catch (err) {
        res.status(500).json({ ok: false, error: "tide_alert_notify_failed", detail: String(err?.message ?? err).slice(0, 240) });
      }
    });

    app.post("/api/tide/modes/experiments/start", (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      if (isCrossOriginRequest(req)) {
        res.status(403).json({ ok: false, error: "cross_origin_forbidden", detail: "mode experiments are only available same-origin" });
        return;
      }
      const user = resolveUser(req);
      if (!user) {
        res.status(401).json({ ok: false, error: "Authentication required", loginUrl: "/auth/login" });
        return;
      }
      const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
      const rawModes = body.modes ?? body.variants;
      if (rawModes === undefined || rawModes === null) {
        res.status(400).json({ ok: false, error: "invalid_request", code: "USAGE", detail: "modes is required (e.g. bdd:1,tdd:1 or [{mode,weight}])" });
        return;
      }
      try {
        const repo = resolveModeRepoRoot({ requested: typeof body.repo === "string" ? body.repo : null, env: process.env });
        for (const modeId of parseExperimentModeIds(rawModes)) {
          loadDevModeSnapshot(modeId, { repoRoot: repo });
        }
        const guardrailInput = body.guardrail && typeof body.guardrail === "object" && !Array.isArray(body.guardrail) ? body.guardrail : {};
        const fallbackMode = String(body.fallbackMode ?? guardrailInput.fallbackMode ?? "").trim();
        if (fallbackMode) loadDevModeSnapshot(fallbackMode, { repoRoot: repo });
        const file = defaultExperimentsFile(process.env);
        const state = loadExperiments(file);
        const { experiment, previousStopped } = startExperiment({
          id: String(body.id ?? body.experimentId ?? "").trim(),
          modes: rawModes,
          goal: typeof body.goal === "string" ? body.goal : "",
          strategy: typeof body.strategy === "string" && body.strategy.trim() ? body.strategy.trim() : "balanced",
          minSamples: body.minSamples,
          fallbackMode,
          createdBy: typeof body.createdBy === "string" && body.createdBy.trim() ? body.createdBy.trim() : (user.email || "operator"),
          guardrail: {
            minCompletionRate: body.minCompletionRate ?? guardrailInput.minCompletionRate,
            maxRetryRate: body.maxRetryRate ?? guardrailInput.maxRetryRate,
            maxAttentionRate: body.maxAttentionRate ?? guardrailInput.maxAttentionRate,
          },
        }, state);
        saveExperiments(state, file);
        let activated = false;
        const activeFile = activeModeFile(process.env);
        if (body.activate === true) {
          writeActiveModeAtomic(activeFile, "auto");
          activated = true;
        }
        const history = loadModeHistoryRecords({ env: process.env });
        const status = experimentStatus(loadExperiments(file), { records: history.records });
        const summary = status.experiments.find((e) => e.experimentId === experiment.id) ?? null;
        res.status(200).json({
          ok: true,
          file,
          experimentId: experiment.id,
          experiment: summary,
          previousStopped,
          ...(activated ? { activated: true, active: "auto", activeFile } : {}),
        });
      } catch (err) {
        const status = experimentErrorStatus(err?.code);
        res.status(status).json({
          ok: false,
          error: err?.code ? String(err.code).toLowerCase() : "mode_experiment_start_failed",
          code: err?.code ?? "MODE_EXPERIMENT_START_FAILED",
          detail: String(err?.message ?? err).slice(0, 300),
          ...(err?.details ? { details: err.details } : {}),
        });
      }
    });

    app.post("/api/tide/modes/experiments/stop", (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      if (isCrossOriginRequest(req)) {
        res.status(403).json({ ok: false, error: "cross_origin_forbidden", detail: "mode experiments are only available same-origin" });
        return;
      }
      const user = resolveUser(req);
      if (!user) {
        res.status(401).json({ ok: false, error: "Authentication required", loginUrl: "/auth/login" });
        return;
      }
      const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
      try {
        const repo = resolveModeRepoRoot({ requested: typeof body.repo === "string" ? body.repo : null, env: process.env });
        const file = defaultExperimentsFile(process.env);
        const state = loadExperiments(file);
        const history = loadModeHistoryRecords({ env: process.env });
        const stopped = stopExperiment(state, String(body.id ?? body.experimentId ?? "").trim(), {
          reason: typeof body.note === "string" && body.note.trim() ? body.note.trim() : "manual",
          records: history.records,
        });
        saveExperiments(state, file);
        let applied = null;
        const autoApply = body.autoApply === true;
        if (autoApply) {
          const decision = stopped.result?.decision ?? null;
          if (decision) {
            loadDevModeSnapshot(decision, { repoRoot: repo });
            const activeFile = activeModeFile(process.env);
            writeActiveModeAtomic(activeFile, decision);
            applied = { mode: decision, active: decision, activeFile };
          }
        }
        res.status(200).json({
          ok: true,
          file,
          experimentId: stopped.id,
          status: stopped.status,
          stoppedAt: stopped.stoppedAt,
          stoppedReason: stopped.stoppedReason,
          activeExperimentId: state.activeExperimentId,
          verdict: stopped.result ?? null,
          result: stopped.result ?? null,
          ...(autoApply ? { autoApply: true, applied } : {}),
        });
      } catch (err) {
        const status = experimentErrorStatus(err?.code);
        res.status(status).json({
          ok: false,
          error: err?.code ? String(err.code).toLowerCase() : "mode_experiment_stop_failed",
          code: err?.code ?? "MODE_EXPERIMENT_STOP_FAILED",
          detail: String(err?.message ?? err).slice(0, 300),
          ...(err?.details ? { details: err.details } : {}),
        });
      }
    });

    app.post("/api/tide/modes/experiments/apply", (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      if (isCrossOriginRequest(req)) {
        res.status(403).json({ ok: false, error: "cross_origin_forbidden", detail: "mode experiments are only available same-origin" });
        return;
      }
      const user = resolveUser(req);
      if (!user) {
        res.status(401).json({ ok: false, error: "Authentication required", loginUrl: "/auth/login" });
        return;
      }
      const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
      try {
        const repo = resolveModeRepoRoot({ requested: typeof body.repo === "string" ? body.repo : null, env: process.env });
        const file = defaultExperimentsFile(process.env);
        const state = loadExperiments(file);
        const targetId = String(body.id ?? body.experimentId ?? state.activeExperimentId ?? "").trim();
        const exp = targetId ? state.experiments?.[targetId] : null;
        if (!exp) {
          throw Object.assign(new Error("mode experiment not found: " + (targetId || "(none)")), { code: "MODE_EXPERIMENT_NOT_FOUND" });
        }
        const history = loadModeHistoryRecords({ env: process.env });
        const status = experimentStatus(loadExperiments(file), { records: history.records });
        const summary = status.experiments.find((e) => e.experimentId === exp.id);
        const decision = exp.status === "running" ? summary?.verdict?.decision ?? null : (exp.result?.decision ?? summary?.verdict?.decision ?? null);
        if (!decision) {
          throw Object.assign(new Error("experiment verdict has no decision yet: " + (summary?.verdict?.kind ?? "unknown")), {
            code: "MODE_EXPERIMENT_NO_DECISION",
            details: { verdict: summary?.verdict ?? null },
          });
        }
        loadDevModeSnapshot(decision, { repoRoot: repo });
        const wasRunning = exp.status === "running";
        const source = wasRunning ? "verdict" : "result";
        if (wasRunning) {
          stopExperiment(state, exp.id, { reason: `applied verdict: ${decision}`, records: history.records });
          saveExperiments(state, file);
        }
        const activeFile = activeModeFile(process.env);
        writeActiveModeAtomic(activeFile, decision);
        const after = experimentStatus(loadExperiments(file), { records: history.records });
        res.status(200).json({
          ok: true,
          file,
          experimentId: exp.id,
          decision,
          applied: true,
          active: decision,
          activeFile,
          stopped: wasRunning,
          source,
          verdict: summary?.verdict ?? null,
          activeExperimentId: after.activeExperimentId,
        });
      } catch (err) {
        const status = experimentErrorStatus(err?.code);
        res.status(status).json({
          ok: false,
          error: err?.code ? String(err.code).toLowerCase() : "mode_experiment_apply_failed",
          code: err?.code ?? "MODE_EXPERIMENT_APPLY_FAILED",
          detail: String(err?.message ?? err).slice(0, 300),
          ...(err?.details ? { details: err.details } : {}),
        });
      }
    });
    app.post("/api/tide/modes/use", (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      if (isCrossOriginRequest(req)) {
        res.status(403).json({ ok: false, error: "cross_origin_forbidden", detail: "mode use is only available same-origin" });
        return;
      }
      const user = resolveUser(req);
      if (!user) {
        res.status(401).json({ ok: false, error: "Authentication required", loginUrl: "/auth/login" });
        return;
      }
      const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
      const rawId = String(body.id ?? body.mode ?? body.selector ?? body.value ?? "").trim();
      if (!rawId) {
        res.status(400).json({ ok: false, error: "invalid_request", code: "USAGE", detail: "id is required (mode id, auto, recommend or none)" });
        return;
      }
      try {
        const repo = resolveModeRepoRoot({ requested: typeof body.repo === "string" ? body.repo : null, env: process.env });
        const selector = rawId === "auto" || rawId === "recommend" ? "auto" : null;
        let summary = null;
        if (selector) {
          const listed = listDevModes({ repoRoot: repo });
          if (!listed.modes.some((m) => m && m.ok !== false)) {
            throw Object.assign(new Error("no valid development modes available for auto selection"), { code: "DEV_MODE_NOT_FOUND" });
          }
        } else if (rawId !== "none") {
          const snapshot = loadDevModeSnapshot(rawId, { repoRoot: repo });
          summary = summarizeDevMode(snapshot);
        }
        const file = activeModeFile(process.env);
        writeActiveModeAtomic(file, selector ?? rawId);
        res.status(200).json({
          ok: true,
          schema: "tide-mode-use-result/1",
          active: selector ?? rawId,
          ...(selector ? { selector } : {}),
          file,
          repoRoot: repo,
          mode: summary,
        });
      } catch (err) {
        const code = err?.code ?? "DEV_MODE_ERROR";
        const status = code === "DEV_MODE_NOT_FOUND" ? 404 : (code === "DEV_MODE_INVALID" || code === "USAGE" || code === "DEV_MODE_ACTIVE_INVALID" ? 400 : 500);
        res.status(status).json({
          ok: false,
          error: code.toLowerCase(),
          code,
          detail: String(err?.message ?? err).slice(0, 300),
        });
      }
    });
    app.post("/api/tide/sprint/approve", (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      if (isCrossOriginRequest(req)) {
        res.status(403).json({ ok: false, error: "cross_origin_forbidden", detail: "approve is only available same-origin" });
        return;
      }
      const user = resolveUser(req);
      if (!user) {
        res.status(401).json({ ok: false, error: "Authentication required", loginUrl: "/auth/login" });
        return;
      }
      const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
      const sprintId = String(body.sprintId ?? body.id ?? "").trim();
      const packetId = String(body.packetId ?? body.packet ?? "").trim();
      const gateId = String(body.gateId ?? body.gate ?? "").trim();
      if (!sprintId || !packetId || !gateId) {
        res.status(400).json({
          ok: false,
          error: "invalid_request",
          code: "USAGE",
          detail: "sprintId, packetId and gateId are required",
        });
        return;
      }
      const record = readSprintRecord(sprintId);
      if (!record) {
        res.status(404).json({ ok: false, error: "sprint_not_found", code: "SPRINT_NOT_FOUND", detail: "sprint not found: " + sprintId });
        return;
      }
      const approved = body.revoke === true ? false : body.approved === undefined ? true : Boolean(body.approved);
      try {
        const decision = decideSprintGate(record, {
          packetId,
          gateId,
          approved,
          by: typeof body.by === "string" && body.by.trim() ? body.by : (user.email || "operator"),
          note: typeof body.note === "string" ? body.note : "",
        });
        saveSprintRecord(record);
        res.json({
          ok: true,
          sprintId,
          packetId: decision.packetId,
          gateId: decision.gateId,
          approved: decision.approved,
          approval: decision.approval,
          statusChanged: decision.statusChanged,
          packetStatus: decision.packetStatus,
          blocking: decision.blocking,
          gateResult: decision.gateResult,
          stats: record.stats,
        });
      } catch (err) {
        const status = APPROVE_ERROR_STATUS[err?.code] ?? 500;
        res.status(status).json({
          ok: false,
          error: err?.code ? String(err.code).toLowerCase() : "sprint_approve_failed",
          code: err?.code ?? "SPRINT_APPROVE_FAILED",
          detail: String(err?.message ?? err).slice(0, 300),
        });
      }
    });
    app.post("/api/tide/sprint/ownership", (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      if (isCrossOriginRequest(req)) {
        res.status(403).json({ ok: false, error: "cross_origin_forbidden", detail: "ownership is only available same-origin" });
        return;
      }
      const user = resolveUser(req);
      if (!user) {
        res.status(401).json({ ok: false, error: "Authentication required", loginUrl: "/auth/login" });
        return;
      }
      const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
      const sprintId = String(body.sprintId ?? body.id ?? "").trim();
      const packetId = String(body.packetId ?? body.packet ?? "").trim();
      const action = String(body.action ?? "").trim();
      if (!sprintId || !packetId || !action) {
        res.status(400).json({
          ok: false,
          error: "invalid_request",
          code: "USAGE",
          detail: "sprintId, packetId and action are required",
        });
        return;
      }
      const record = readSprintRecord(sprintId);
      if (!record) {
        res.status(404).json({ ok: false, error: "sprint_not_found", code: "SPRINT_NOT_FOUND", detail: "sprint not found: " + sprintId });
        return;
      }
      try {
        const decision = decideSprintOwnership(record, {
          packetId,
          action,
          to: typeof body.to === "string" ? body.to : "",
          by: typeof body.by === "string" && body.by.trim() ? body.by : (user.email || "operator"),
          note: typeof body.note === "string" ? body.note : "",
        });
        if (decision.changed) saveSprintRecord(record);
        res.json(decision);
      } catch (err) {
        const status = OWNERSHIP_ERROR_STATUS[err?.code] ?? 500;
        res.status(status).json({
          ok: false,
          error: err?.code ? String(err.code).toLowerCase() : "sprint_ownership_failed",
          code: err?.code ?? "SPRINT_OWNERSHIP_FAILED",
          detail: String(err?.message ?? err).slice(0, 300),
        });
      }
    });
    app.post("/api/tide/sprint/stage-override", (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      if (isCrossOriginRequest(req)) {
        res.status(403).json({ ok: false, error: "cross_origin_forbidden", detail: "stage-override is only available same-origin" });
        return;
      }
      const user = resolveUser(req);
      if (!user) {
        res.status(401).json({ ok: false, error: "Authentication required", loginUrl: "/auth/login" });
        return;
      }
      const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
      const sprintId = String(body.sprintId ?? body.id ?? "").trim();
      const packetId = String(body.packetId ?? body.packet ?? "").trim();
      const stageId = String(body.stage ?? body.stageId ?? "").trim();
      if (!sprintId || !packetId || !stageId) {
        res.status(400).json({ ok: false, error: "invalid_request", code: "USAGE", detail: "sprintId, packetId and stage are required" });
        return;
      }
      const record = readSprintRecord(sprintId);
      if (!record) {
        res.status(404).json({ ok: false, error: "sprint_not_found", code: "SPRINT_NOT_FOUND", detail: "sprint not found: " + sprintId });
        return;
      }
      const packet = (Array.isArray(record.packets) ? record.packets : []).find((p) => p.id === packetId);
      if (!packet) {
        res.status(404).json({ ok: false, error: "packet_not_found", code: "PACKET_NOT_FOUND", detail: "packet not found: " + packetId });
        return;
      }
      const method = record.modeSnapshot?.method ?? record.modePlugin?.method ?? null;
      if (!method || !Array.isArray(method.stages) || !method.stages.length) {
        res.status(400).json({ ok: false, error: "stage_override_unavailable", code: "STAGE_OVERRIDE_UNAVAILABLE", detail: "mode has no method stages" });
        return;
      }
      const input = { stage: stageId };
      if (body.method !== undefined) input.method = String(body.method);
      if (body.role !== undefined) input.role = String(body.role);
      if (body.practices !== undefined) input.practices = body.practices;
      if (body.exitCriteria !== undefined) input.exitCriteria = body.exitCriteria;
      if (body.addDocuments !== undefined) input.addDocuments = body.addDocuments;
      if (body.replaceDocuments !== undefined) input.replaceDocuments = body.replaceDocuments;
      if (body.note !== undefined) input.note = String(body.note);
      try {
        const outcome = recordStageOverride(packet, method, input, {
          by: typeof body.by === "string" && body.by.trim() ? body.by : (user.email || "operator"),
          clear: body.clear === true,
          repoRoot: record.repoRoot ?? null,
          documents: record.modeSnapshot?.documents ?? record.modePlugin?.documents ?? [],
          sprintId: record.sprintId,
        });
        saveSprintRecord(record);
        const effective = { ...packet };
        res.json({
          ok: true,
          sprintId,
          packetId,
          action: outcome.action,
          stageId: outcome.stageId,
          override: outcome.override,
          stageOverrides: outcome.stageOverrides,
          stageOverrideLog: outcome.stageOverrideLog,
          effectiveDocuments: outcome.effectiveDocuments ?? packetEffectiveDocuments(packet, {}),
          stageProgress: deriveStageProgress(method, effective),
          responsibility: deriveStageResponsibility(method, effective),
        });
      } catch (err) {
        const status = STAGE_OVERRIDE_ERROR_STATUS[err?.code] ?? 500;
        res.status(status).json({
          ok: false,
          error: err?.code ? String(err.code).toLowerCase() : "sprint_stage_override_failed",
          code: err?.code ?? "SPRINT_STAGE_OVERRIDE_FAILED",
          detail: String(err?.message ?? err).slice(0, 300),
        });
      }
    });
    app.post("/api/tide/sprint/document-migrate", (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      if (isCrossOriginRequest(req)) {
        res.status(403).json({ ok: false, error: "cross_origin_forbidden", detail: "document-migrate is only available same-origin" });
        return;
      }
      const user = resolveUser(req);
      if (!user) {
        res.status(401).json({ ok: false, error: "Authentication required", loginUrl: "/auth/login" });
        return;
      }
      const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
      const sprintId = String(body.sprintId ?? body.id ?? "").trim();
      const packetId = String(body.packetId ?? body.packet ?? "").trim();
      if (!sprintId || !packetId) {
        res.status(400).json({ ok: false, error: "invalid_request", code: "USAGE", detail: "sprintId and packetId are required" });
        return;
      }
      const record = readSprintRecord(sprintId);
      if (!record) {
        res.status(404).json({ ok: false, error: "sprint_not_found", code: "SPRINT_NOT_FOUND", detail: "sprint not found: " + sprintId });
        return;
      }
      const packet = (Array.isArray(record.packets) ? record.packets : []).find((p) => p.id === packetId);
      if (!packet) {
        res.status(404).json({ ok: false, error: "packet_not_found", code: "PACKET_NOT_FOUND", detail: "packet not found: " + packetId });
        return;
      }
      try {
        const outcome = migratePacketDocuments({
          sprint: record,
          packet,
          documents: packetEffectiveDocuments(packet, { sprint: record }),
          worktree: packet.worktree ?? null,
          toRef: body.to !== undefined && String(body.to).trim() ? String(body.to).trim() : null,
          docId: body.doc !== undefined && String(body.doc).trim() ? String(body.doc).trim() : null,
          fill: body.fill === true,
          write: body.write === true,
          by: typeof body.by === "string" && body.by.trim() ? body.by : (user.email || "operator"),
          note: typeof body.note === "string" ? body.note : "",
        });
        if (body.write === true && outcome.migrated > 0) saveSprintRecord(record);
        res.json({
          ...outcome,
          effectiveDocuments: packetEffectiveDocuments(packet, { sprint: record }),
          documentResults: Array.isArray(packet.documentResults) ? packet.documentResults : [],
          documentMigrations: Array.isArray(packet.documentMigrations) ? packet.documentMigrations.slice(-20) : [],
        });
      } catch (err) {
        const status = {
          USAGE: 400,
          PACKET_FROZEN: 409,
          WORKTREE_MISSING: 409,
          OBJECTS_REGISTRY_MISSING: 400,
          DOCUMENT_NOT_FOUND: 404,
          TARGET_TEMPLATE_DEPRECATED: 400,
          TEMPLATE_ID_MISMATCH: 400,
        }[err?.code] ?? 500;
        res.status(status).json({
          ok: false,
          error: err?.code ? String(err.code).toLowerCase() : "sprint_document_migrate_failed",
          code: err?.code ?? "SPRINT_DOCUMENT_MIGRATE_FAILED",
          detail: String(err?.message ?? err).slice(0, 300),
          ...(err?.details ? { details: err.details } : {}),
        });
      }
    });
    app.post("/api/tide/sprint/notify", async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      if (isCrossOriginRequest(req)) {
        res.status(403).json({ ok: false, error: "cross_origin_forbidden", detail: "notify is only available same-origin" });
        return;
      }
      const user = resolveUser(req);
      if (!user) {
        res.status(401).json({ ok: false, error: "Authentication required", loginUrl: "/auth/login" });
        return;
      }
      const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
      const sprintId = String(body.sprintId ?? body.id ?? "").trim();
      const packetId = String(body.packetId ?? body.packet ?? "").trim();
      const event = String(body.event ?? "").trim();
      if (!sprintId || !packetId || !event || !A2A_EVENTS.includes(event)) {
        res.status(400).json({
          ok: false,
          error: "invalid_request",
          code: "USAGE",
          detail: `sprintId, packetId and event (${A2A_EVENTS.join(", ")}) are required`,
        });
        return;
      }
      const record = readSprintRecord(sprintId);
      if (!record) {
        res.status(404).json({ ok: false, error: "sprint_not_found", code: "SPRINT_NOT_FOUND", detail: "sprint not found: " + sprintId });
        return;
      }
      const packet = (Array.isArray(record.packets) ? record.packets : []).find((p) => p.id === packetId);
      if (!packet) {
        res.status(404).json({ ok: false, error: "packet_not_found", code: "PACKET_NOT_FOUND", detail: "packet not found: " + packetId });
        return;
      }
      try {
        const note = await notifyPacketA2A({
          sprint: record,
          packet,
          event,
          env: process.env,
          fetchImpl: globalThis.fetch ? globalThis.fetch.bind(globalThis) : null,
          persist: () => saveSprintRecord(record),
        });
        saveSprintRecord(record);
        res.json({
          ok: true,
          sprintId,
          packetId,
          event,
          delivered: note?.ok === true,
          skipped: Boolean(note?.skipped),
          reason: note?.reason ?? null,
          notification: note,
          a2aLogCount: Array.isArray(packet.a2aLog) ? packet.a2aLog.length : 0,
          a2aOutboxPending: (Array.isArray(packet.a2aOutbox) ? packet.a2aOutbox : []).filter((entry) => entry?.status === "pending").length,
        });
      } catch (err) {
        res.status(500).json({
          ok: false,
          error: "sprint_notify_failed",
          code: "SPRINT_NOTIFY_FAILED",
          detail: String(err?.message ?? err).slice(0, 300),
        });
      }
    });
  }
}
