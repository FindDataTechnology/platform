import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// Tide monitoring projections: active-run health, deterministic alerts and
// human-readable run summaries. Reads only record projections + the event
// ledger; writes nothing.

import { evaluateRun, latestBatchCi, integrationHead } from "./tide-evaluation.js";

export const TIDE_HEALTH_SCHEMA = "tide-health/1";

const TERMINAL_RUN_STATUSES = new Set(["integrated", "partially_integrated", "failed", "canceled", "blocked"]);
// planned/empty/queued records are backlog definitions, not executing runs; only
// records with a live execution status may be reported as active or stalled.
const NON_ACTIVE_RUN_STATUSES = new Set([...TERMINAL_RUN_STATUSES, "planned", "empty", "draft", "queued", "pending"]);

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function list(value) {
  return Array.isArray(value) ? value : [];
}

function timeMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const ms = Date.parse(String(value ?? ""));
  return Number.isFinite(ms) ? ms : null;
}


function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "未知";
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rest = sec % 60;
  if (min < 60) return rest ? `${min}m${rest}s` : `${min}m`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h}h${m}m` : `${h}h`;
}

function runEventMatch(event, runId) {
  const p = event?.payload ?? {};
  return p.runId === runId || p.sprintId === runId;
}

export function runTimeline(record = {}, { events = [], limit = 500 } = {}) {
  const runId = text(record.sprintId);
  const points = [];
  const push = (at, type, detail) => {
    const ms = timeMs(at);
    if (ms === null) return;
    points.push({ at: ms, atIso: new Date(ms).toISOString(), type, ...detail });
  };
  push(record.createdAt, "run_created", { status: record.status ?? null });
  for (const event of list(events)) {
    if (!runEventMatch(event, runId)) continue;
    push(event.at, event.type, { eventId: event.eventId, ...(event.payload ?? {}) });
  }
  // Legacy records may predate the event ledger; synthesize critical points
  // from the record so the timeline is useful immediately.
  if (!list(events).some((event) => runEventMatch(event, runId))) {
    for (const packet of list(record.packets)) {
      push(packet.startedAt, "packet_started", { packetId: packet.id ?? null, status: packet.status ?? null });
      for (const retry of list(packet.retryHistory)) push(retry.at, "packet_retry", { packetId: packet.id ?? null, status: retry.status ?? null, error: retry.error ?? null });
      for (const recovery of list(packet.recoveryLog)) push(recovery.at, "packet_recovered", { packetId: packet.id ?? null, by: recovery.by ?? null, note: recovery.note ?? null });
      for (const approval of list(packet.gateApprovalLog)) push(approval.at, "packet_gate", { packetId: packet.id ?? null, gateId: approval.gateId ?? null, approved: approval.approved === true, by: approval.by ?? null });
      push(packet.finishedAt ?? packet.integratedAt, "packet_finished", { packetId: packet.id ?? null, status: packet.status ?? null });
    }
    push(record.integration?.updatedAt, "integration_updated", { head: integrationHead(record) || null, landedSha: record.integration?.landedSha ?? null, error: record.integration?.lastLandError ?? null });
    for (const ci of list(record.ciRuns)) push(ci.finishedAt ?? ci.startedAt, "ci_run", { ciRunId: ci.id ?? null, provider: ci.provider ?? null, sha: ci.sha ?? null, status: ci.status ?? null });
    for (const release of list(record.releases)) push(release.approvedAt, "release_approved", { releaseId: release.id ?? null, by: release.approvedBy ?? null, sha: release.sha ?? null });
  }
  points.sort((a, b) => a.at - b.at);
  return points.length > limit ? points.slice(points.length - limit) : points;
}

export function summarizeRun(record = {}, evaluation = null) {
  const evalResult = evaluation ?? evaluateRun(record);
  const m = evalResult.metrics;
  const parts = [
    `${evalResult.mode}@${evalResult.modeVersion ?? "?"} ${evalResult.runId ?? "run"}`,
    `状态 ${evalResult.status}`,
    `${m.verifiedSuccess}/${evalResult.packets?.total ?? 0} 包严格有效完成`,
    m.ciPassed ? `批次 CI 已通过（${m.ciProvider ?? "unknown"}，SHA ${String(m.ciSha ?? "").slice(0, 12)}）` : "尚无绑定集成 SHA 的通过 CI",
  ];
  if (m.landedSuccess) parts.push(`${m.landedSuccess} 包已落地 ${String(m.landedSha ?? "").slice(0, 12)}`);
  if (m.integrationConflict) parts.push("落地冲突待人工处理");
  if (m.humanInterventionCount) parts.push(`人工介入 ${m.humanInterventionCount} 次`);
  if (Number.isFinite(m.durationMs)) parts.push(`耗时 ${formatDuration(m.durationMs)}`);
  if (m.tokensAvailable && Number.isFinite(m.totalTokens)) parts.push(`tokens ${m.totalTokens}`);
  return parts.join("；") + "。";
}

export const TIDE_ALERT_STATE_SCHEMA = "tide-alert-acks/1";

export function resolveAlertStateFile(env = process.env) {
  const explicit = text(env?.TIDE_ALERT_STATE_FILE);
  if (explicit) return path.resolve(explicit);
  const dispatchDir = text(env?.TIDE_DISPATCH_DIR) || path.join(env?.HOME || os.homedir(), ".facet", "dispatch");
  return path.join(dispatchDir, "telemetry", "alert-acks.json");
}

export function loadAlertState(file = resolveAlertStateFile()) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed && parsed.schema === TIDE_ALERT_STATE_SCHEMA && parsed.acks && typeof parsed.acks === "object") return parsed;
  } catch { /* missing or corrupt state is treated as empty */ }
  return { schema: TIDE_ALERT_STATE_SCHEMA, acks: {}, updatedAt: null };
}

export function saveAlertState(state, file = resolveAlertStateFile()) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const payload = { schema: TIDE_ALERT_STATE_SCHEMA, acks: state?.acks ?? {}, updatedAt: Date.now() };
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
  return payload;
}

export function ackAlert(alertId, { hours = 24, note = "", by = "operator", now = Date.now(), env = process.env } = {}) {
  const id = text(alertId);
  if (!id) throw new Error("alert id is required");
  const file = resolveAlertStateFile(env);
  const state = loadAlertState(file);
  const expiresAt = hours && Number(hours) > 0 ? now + Number(hours) * 60 * 60 * 1000 : null;
  state.acks[id] = { alertId: id, acknowledgedAt: now, expiresAt, note: text(note), by: text(by) || "operator" };
  saveAlertState(state, file);
  return state.acks[id];
}

export function clearAlertAck(alertId, { env = process.env } = {}) {
  const id = text(alertId);
  if (!id) throw new Error("alert id is required");
  const file = resolveAlertStateFile(env);
  const state = loadAlertState(file);
  const removed = Boolean(state.acks[id]);
  delete state.acks[id];
  saveAlertState(state, file);
  return { alertId: id, removed };
}

function activeAck(alertId, alertState, now) {
  const ack = alertState?.acks?.[alertId];
  if (!ack) return null;
  if (ack.expiresAt && Number(ack.expiresAt) <= now) return null;
  return ack;
}

export function buildTideHealth({
  records = [],
  events = [],
  workstreams = [],
  modeDrifts = [],
  now = Date.now(),
  staleRunMs = 15 * 60 * 1000,
  recentWindowMs = 24 * 60 * 60 * 1000,
  alertState = undefined,
  dispatch = null,
} = {}) {
  const alerts = [];
  const alert = (severity, code, message, details = {}) => alerts.push({
    id: `${code}:${details.runId ?? details.workstreamId ?? details.mode ?? "global"}`,
    severity,
    code,
    message,
    at: now,
    ...details,
  });
  const active = [];
  for (const record of list(records)) {
    const status = text(record.status) || "unknown";
    if (NON_ACTIVE_RUN_STATUSES.has(status)) continue;
    const updatedAt = Math.max(
      timeMs(record.heartbeatAt) ?? -Infinity,
      timeMs(record.updatedAt) ?? -Infinity,
      timeMs(record.createdAt) ?? -Infinity,
    );
    const ageMs = Number.isFinite(updatedAt) ? now - updatedAt : null;
    const packets = list(record.packets);
    const counts = {};
    for (const packet of packets) counts[text(packet.status) || "unknown"] = (counts[text(packet.status) || "unknown"] ?? 0) + 1;
    active.push({
      runId: text(record.sprintId) || null,
      workstreamId: text(record.workstreamId) || null,
      mode: text(record.mode) || null,
      status,
      updatedAt,
      ageMs,
      stale: ageMs !== null && ageMs > staleRunMs,
      packetCount: packets.length,
      packetStatusCounts: counts,
    });
    if (ageMs !== null && ageMs > staleRunMs) {
      alert("error", "RUN_STALLED", `运行 ${record.sprintId} 已 ${formatDuration(ageMs)} 未更新，可能卡在 ACP/门禁/排队`, { runId: record.sprintId, workstreamId: record.workstreamId ?? null, ageMs });
    }
  }

  const recentEvents = list(events).filter((event) => {
    const at = timeMs(event.at);
    return at !== null && now - at <= recentWindowMs;
  });
  const acpTimeouts = recentEvents.filter((event) => {
    const blob = `${event?.type ?? ""} ${JSON.stringify(event?.payload ?? {})}`;
    return /ACP initialized timed out|ACP initialize failed|ACP_STARTUP_TIMEOUT|initialize timed out/i.test(blob);
  });
  if (acpTimeouts.length) {
    alert("warning", "ACP_INIT_TIMEOUT", `最近 24h 有 ${acpTimeouts.length} 条 ACP 初始化失败/超时证据`, { count: acpTimeouts.length });
  }

  const evaluations = list(records).map((record) => evaluateRun(record, { events }));
  const missingCi = [];
  const conflictRuns = [];
  for (const record of list(records)) {
    const evalResult = evaluateRun(record, { events: list(events).filter((e) => runEventMatch(e, record.sprintId)) });
    const m = evalResult.metrics;
    const integrated = evalResult.packets?.integrated ?? 0;
    if (integrated > 0 && !m.ciPassed) {
      const anyCi = latestBatchCi(record);
      missingCi.push({
        runId: record.sprintId,
        workstreamId: record.workstreamId ?? null,
        status: evalResult.status,
        integrationHead: m.integrationHead,
        latestCiStatus: anyCi?.status ?? null,
        latestCiSha: anyCi?.sha ?? null,
      });
    }
    if (m.integrationConflict) {
      conflictRuns.push({
        runId: record.sprintId,
        workstreamId: record.workstreamId ?? null,
        error: String(record.integration?.lastLandError ?? "").slice(0, 800),
        active: !evalResult.final,
      });
    }
  }
  if (missingCi.length) {
    alert("warning", "INTEGRATED_WITHOUT_CI", `有 ${missingCi.length} 个 run 存在已集成包但没有绑定当前集成 SHA 的通过批次 CI`, {
      count: missingCi.length,
      runIds: missingCi.slice(0, 10).map((item) => item.runId),
      runs: missingCi.slice(0, 20),
    });
  }
  if (conflictRuns.length) {
    alert("error", "INTEGRATION_CONFLICT", `有 ${conflictRuns.length} 个 run 落地到 main 冲突`, {
      count: conflictRuns.length,
      runIds: conflictRuns.slice(0, 10).map((item) => item.runId),
      runs: conflictRuns.slice(0, 20),
    });
  }

  if (list(modeDrifts).length) {
    const severity = list(modeDrifts).some((drift) => drift.legacyGovernance) ? "error" : "warning";
    alert(severity, "MODE_SNAPSHOT_DRIFT", `有 ${list(modeDrifts).length} 个 workstream 冻结的 mode 快照与当前 manifest 不一致`, {
      count: list(modeDrifts).length,
      workstreamIds: list(modeDrifts).slice(0, 20).map((drift) => drift.workstreamId),
      drifts: list(modeDrifts).slice(0, 30),
    });
  }

  // Scorecard-derived alerts only activate with enough finalized packets.
  const byMode = new Map();
  for (const item of evaluations) {
    if (!item.final) continue;
    if (!byMode.has(item.mode)) byMode.set(item.mode, []);
    byMode.get(item.mode).push(item);
  }
  for (const [mode, items] of byMode) {
    const packets = items.reduce((sum, i) => sum + (i.packets?.total ?? 0), 0);
    const verified = items.reduce((sum, i) => sum + (i.metrics?.verifiedSuccess ?? 0), 0);
    if (packets >= 3 && verified / packets < 0.5) {
      alert("warning", "LOW_VERIFIED_COMPLETION", `mode ${mode} 严格有效完成率 ${verified}/${packets} < 50%（样本 ${items.length} 个已结束 run）`, { mode, verified, packets, runs: items.length });
    }
    const conflicts = items.filter((i) => i.metrics?.integrationConflict).length;
    if (items.length >= 2 && conflicts / items.length >= 0.5) {
      alert("warning", "HIGH_CONFLICT_RATE", `mode ${mode} 落地冲突率 ${conflicts}/${items.length}`, { mode, conflicts, runs: items.length });
    }
  }

  const dispatchHealth = dispatch && typeof dispatch === "object" ? dispatch : null;
  if (dispatchHealth?.available && (dispatchHealth.stalledTasks ?? 0) > 0) {
    alert("warning", "DISPATCH_TASK_STALLED", `FACET 派发台账有 ${dispatchHealth.stalledTasks} 个活跃任务超过心跳/租约窗口`, {
      count: dispatchHealth.stalledTasks,
      taskIds: (dispatchHealth.stalled ?? []).slice(0, 10).map((item) => item.taskId),
      tasks: (dispatchHealth.stalled ?? []).slice(0, 20),
    });
  }
  const offlineNodesWithWork = dispatchHealth?.available && Array.isArray(dispatchHealth.offlineNodesWithWork) ? dispatchHealth.offlineNodesWithWork : [];
  if (offlineNodesWithWork.length > 0) {
    alert("warning", "DISPATCH_NODE_OFFLINE", `FACET 节点注册表有 ${offlineNodesWithWork.length} 个离线/失联节点仍持有派发任务`, {
      count: offlineNodesWithWork.length,
      nodes: offlineNodesWithWork.slice(0, 20),
      nodeIds: offlineNodesWithWork.slice(0, 20).map((node) => node.nodeId),
    });
  }

  const ackState = alertState === undefined ? loadAlertState() : alertState;
  const acknowledged = [];
  for (const a of alerts) {
    const ack = activeAck(a.id, ackState, now);
    if (ack) {
      a.acknowledged = true;
      a.ack = ack;
      acknowledged.push(a.id);
    }
  }
  const openAlerts = alerts.filter((a) => !a.acknowledged);
  const severityRank = { error: 0, warning: 1, info: 2 };
  alerts.sort((a, b) => (severityRank[a.severity] ?? 9) - (severityRank[b.severity] ?? 9) || String(a.code).localeCompare(String(b.code)) || String(a.id).localeCompare(String(b.id)));
  const counts = { error: 0, warning: 0, info: 0 };
  for (const a of openAlerts) counts[a.severity] = (counts[a.severity] ?? 0) + 1;

  return {
    schema: TIDE_HEALTH_SCHEMA,
    generatedAt: now,
    status: counts.error ? "degraded" : counts.warning ? "attention" : "healthy",
    counts: {
      runs: list(records).length,
      activeRuns: active.length,
      stalledRuns: active.filter((r) => r.stale).length,
      events: list(events).length,
      events24h: recentEvents.length,
      workstreams: list(workstreams).length,
      alerts: openAlerts.length,
      acknowledgedAlerts: acknowledged.length,
      dispatchTasks: dispatchHealth?.tasks ?? 0,
      dispatchActiveTasks: dispatchHealth?.activeTasks ?? 0,
      dispatchStalledTasks: dispatchHealth?.stalledTasks ?? 0,
      dispatchNodesOnline: dispatchHealth?.nodesOnline ?? 0,
      dispatchNodesOffline: dispatchHealth?.nodesOffline ?? 0,
      ...counts,
    },
    dispatch: dispatchHealth,
    activeRuns: active,
    acknowledgedAlerts: acknowledged,
    alerts,
    evaluations: evaluations.map((e) => ({
      runId: e.runId,
      workstreamId: e.workstreamId,
      mode: e.mode,
      status: e.status,
      final: e.final,
      packets: e.packets,
      metrics: e.metrics,
      taskClass: e.taskProfile?.taskClass ?? "unknown",
    })),
  };
}