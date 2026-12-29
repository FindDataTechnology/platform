// Tide development-mode effectiveness statistics.
//
// Reads persisted sprint records (`~/.facet/sprint/*.json` or FACET_SPRINT_DIR)
// and aggregates per-mode packets: completion rate, attention rate, retry rate,
// average duration, document issues and gate failures. This is evidence for the
// caller (human or AI) to choose a mode — it never auto-switches a mode.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DONE_STATUSES = new Set(["integrated", "no_changes", "landed"]);
const ATTENTION_STATUSES = new Set([
  "verify_failed",
  "failed",
  "merge_conflict",
  "blocked",
  "interrupted",
  "needs_attention",
]);
const ACTIVE_STATUSES = new Set(["queued", "running", "awaiting_integration"]);

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function toEpochMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function round(value, digits = 4) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function resolveSprintDir({ dir = null, env = process.env } = {}) {
  if (dir) return path.resolve(dir);
  const raw = typeof env?.FACET_SPRINT_DIR === "string" ? env.FACET_SPRINT_DIR.trim() : "";
  return raw ? path.resolve(raw) : path.join(os.homedir(), ".facet", "sprint");
}

function emptyModeStats() {
  return {
    sprints: 0,
    packets: 0,
    completed: 0,
    attention: 0,
    active: 0,
    other: 0,
    retries: 0,
    durationSamples: 0,
    durationMsSum: 0,
    documentIssues: 0,
    gateFailures: {},
    stageMeta: {},
    stages: {},
    a2a: { attempts: 0, delivered: 0, failed: 0, skipped: 0, retried: 0, events: {}, failures: {}, receipts: {} },
    judge: { runs: 0, approved: 0, rejected: 0, errors: 0, byGate: {} },
    lastUpdatedAt: null,
  };
}

function emptyStageStats() {
  return {
    attempts: 0,
    passed: 0,
    blocked: 0,
    failed: 0,
    other: 0,
    durationSamples: 0,
    durationMsSum: 0,
    gateBlocking: {},
  };
}

function stageMetaOf(record) {
  const method = record?.modeSnapshot?.method ?? record?.modePlugin?.method ?? null;
  const stages = Array.isArray(method?.stages) ? method.stages : [];
  const meta = {};
  for (const stage of stages) {
    const id = text(stage?.id);
    if (!id) continue;
    meta[id] = {
      title: text(stage.title) || id,
      method: text(stage.method) || null,
      role: text(stage.role) || null,
    };
  }
  return meta;
}

function collectStageResults(packet) {
  const collected = [];
  if (Array.isArray(packet?.stageResults)) collected.push(...packet.stageResults);
  for (const history of Array.isArray(packet?.stageHistory) ? packet.stageHistory : []) {
    if (history && Array.isArray(history.stageResults)) collected.push(...history.stageResults);
  }
  return collected.filter((result) => result && typeof result === "object");
}

function accumulateA2AEntry(entry, logEntry) {
  if (!logEntry || typeof logEntry !== "object" || Array.isArray(logEntry)) return;
  const a2a = entry.a2a;
  const event = text(logEntry.event) || "unknown";
  const bucket = a2a.events[event] ?? { attempts: 0, delivered: 0, failed: 0, skipped: 0, retried: 0 };
  a2a.events[event] = bucket;
  a2a.attempts += 1;
  bucket.attempts += 1;
  if (Number(logEntry.transportAttempts) > 1) {
    a2a.retried += 1;
    bucket.retried += 1;
  }
  if (logEntry.receipt && typeof logEntry.receipt === "object") {
    const status = text(logEntry.receipt.status) || "accepted";
    a2a.receipts[status] = (a2a.receipts[status] || 0) + 1;
  }
  if (logEntry.ok === true) {
    a2a.delivered += 1;
    bucket.delivered += 1;
  } else if (logEntry.skipped === true) {
    a2a.skipped += 1;
    bucket.skipped += 1;
  } else {
    a2a.failed += 1;
    bucket.failed += 1;
    const reason = (text(logEntry.error) || text(logEntry.reason) || "unknown").slice(0, 120);
    const key = `${event}:${reason}`;
    a2a.failures[key] = (a2a.failures[key] || 0) + 1;
  }
}

function accumulateStageResult(entry, result) {
  const stageId = text(result?.stage);
  if (!stageId) return;
  const stage = entry.stages[stageId] ?? emptyStageStats();
  entry.stages[stageId] = stage;
  stage.attempts += 1;
  const status = text(result.status);
  if (status === "passed" || status === "done") stage.passed += 1;
  else if (status === "blocked") stage.blocked += 1;
  else if (status === "failed") stage.failed += 1;
  else stage.other += 1;
  const startedAt = toEpochMs(result.startedAt);
  const finishedAt = toEpochMs(result.finishedAt);
  if (startedAt !== null && finishedAt !== null && finishedAt >= startedAt) {
    stage.durationSamples += 1;
    stage.durationMsSum += finishedAt - startedAt;
  }
  const blocking = new Set();
  for (const gateId of Array.isArray(result.gateBlocking) ? result.gateBlocking : []) {
    const id = text(gateId);
    if (id) blocking.add(id);
  }
  for (const id of blocking) stage.gateBlocking[id] = (stage.gateBlocking[id] || 0) + 1;
}

function modeIdOf(record) {
  const explicit =
    text(record?.mode) ||
    text(record?.modePlugin?.id) ||
    text(record?.modeSnapshot?.id);
  if (explicit) return explicit;
  // The mode plugin mechanism is newer than the sprint store. Every legacy
  // `facet-sprint/1` record written before the `mode` field was added ran the
  // fast-sprint loop, so attribute it there instead of creating a permanent
  // `unknown` bucket in mode stats/recommendations.
  if (record?.schema === "facet-sprint/1" && Array.isArray(record?.packets)) return "fast-sprint";
  return "unknown";
}

/**
 * Aggregate sprint records into per-mode stats. Pure and deterministic; never
 * reads disk. Malformed entries are ignored rather than throwing.
 */
export function aggregateModeStats(records = []) {
  const raw = {};
  let totalSprints = 0;
  for (const record of Array.isArray(records) ? records : []) {
    if (!record || typeof record !== "object" || Array.isArray(record)) continue;
    const hasIdentity = Boolean(text(record.sprintId) || text(record.mode) || text(record.modePlugin?.id) || text(record.modeSnapshot?.id));
    if (!hasIdentity) continue;
    totalSprints += 1;
    const modeId = modeIdOf(record);
    const entry = raw[modeId] ?? emptyModeStats();
    raw[modeId] = entry;
    entry.sprints += 1;
    for (const [stageId, meta] of Object.entries(stageMetaOf(record))) {
      entry.stageMeta[stageId] = { ...(entry.stageMeta[stageId] ?? {}), ...meta };
    }
    const updated = toEpochMs(record.updatedAt) ?? toEpochMs(record.createdAt);
    if (updated !== null && (entry.lastUpdatedAt === null || updated > entry.lastUpdatedAt)) {
      entry.lastUpdatedAt = updated;
    }
    for (const packet of Array.isArray(record.packets) ? record.packets : []) {
      if (!packet || typeof packet !== "object") continue;
      entry.packets += 1;
      const status = text(packet.status) || "unknown";
      if (DONE_STATUSES.has(status)) entry.completed += 1;
      else if (ATTENTION_STATUSES.has(status)) entry.attention += 1;
      else if (ACTIVE_STATUSES.has(status)) entry.active += 1;
      else entry.other += 1;

      const attempts = Number(packet.attempts);
      if (Number.isFinite(attempts) && attempts > 1) entry.retries += 1;

      const startedAt = toEpochMs(packet.startedAt);
      const finishedAt = toEpochMs(packet.finishedAt);
      if (startedAt !== null && finishedAt !== null && finishedAt >= startedAt) {
        entry.durationSamples += 1;
        entry.durationMsSum += finishedAt - startedAt;
      }

      for (const doc of Array.isArray(packet.documentResults) ? packet.documentResults : []) {
        const docStatus = text(doc?.status);
        if (docStatus === "invalid" || docStatus === "missing" || docStatus === "unverified") {
          entry.documentIssues += 1;
        }
      }

      const failedGateIds = new Set();
      for (const gate of Array.isArray(packet.gateResults) ? packet.gateResults : []) {
        const gateId = text(gate?.id);
        if (gateId && text(gate?.status) === "failed") failedGateIds.add(gateId);
      }
      for (const gateId of failedGateIds) {
        entry.gateFailures[gateId] = (entry.gateFailures[gateId] || 0) + 1;
      }
      for (const run of Array.isArray(packet.gateJudgeRuns) ? packet.gateJudgeRuns : []) {
        if (!run || typeof run !== "object" || Array.isArray(run)) continue;
        const gateId = text(run.gateId) || "unknown";
        const bucket = entry.judge.byGate[gateId] ?? { runs: 0, approved: 0, rejected: 0, errors: 0 };
        entry.judge.byGate[gateId] = bucket;
        entry.judge.runs += 1;
        bucket.runs += 1;
        if (run.ok === true && run.approved === true) {
          entry.judge.approved += 1;
          bucket.approved += 1;
        } else if (run.ok === true && run.approved === false) {
          entry.judge.rejected += 1;
          bucket.rejected += 1;
        } else {
          entry.judge.errors += 1;
          bucket.errors += 1;
        }
      }
      for (const stageResult of collectStageResults(packet)) {
        accumulateStageResult(entry, stageResult);
      }
      for (const logEntry of Array.isArray(packet.a2aLog) ? packet.a2aLog : []) {
        accumulateA2AEntry(entry, logEntry);
      }
    }
  }

  const modes = {};
  for (const [modeId, entry] of Object.entries(raw)) {
    const finished = entry.completed + entry.attention;
    modes[modeId] = {
      sprints: entry.sprints,
      packets: entry.packets,
      completed: entry.completed,
      attention: entry.attention,
      active: entry.active,
      other: entry.other,
      finished,
      completionRate: finished > 0 ? round(entry.completed / finished) : null,
      attentionRate: finished > 0 ? round(entry.attention / finished) : null,
      retryRate: entry.packets > 0 ? round(entry.retries / entry.packets) : null,
      avgDurationSec: entry.durationSamples > 0 ? round(entry.durationMsSum / entry.durationSamples / 1000, 1) : null,
      documentIssues: entry.documentIssues,
      gateFailures: { ...entry.gateFailures },
      topGateFailures: Object.entries(entry.gateFailures)
        .map(([id, count]) => ({ id, count }))
        .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
        .slice(0, 5),
      a2a: {
        attempts: entry.a2a.attempts,
        delivered: entry.a2a.delivered,
        failed: entry.a2a.failed,
        skipped: entry.a2a.skipped,
        retried: entry.a2a.retried,
        deliveryRate: entry.a2a.delivered + entry.a2a.failed > 0
          ? round(entry.a2a.delivered / (entry.a2a.delivered + entry.a2a.failed))
          : null,
        events: Object.fromEntries(
          Object.entries(entry.a2a.events).map(([event, bucket]) => [
            event,
            {
              event,
              attempts: bucket.attempts,
              delivered: bucket.delivered,
              failed: bucket.failed,
              skipped: bucket.skipped,
              retried: bucket.retried,
              deliveryRate: bucket.delivered + bucket.failed > 0 ? round(bucket.delivered / (bucket.delivered + bucket.failed)) : null,
            },
          ]),
        ),
        receipts: { ...entry.a2a.receipts },
        topFailures: Object.entries(entry.a2a.failures)
          .map(([key, count]) => {
            const idx = key.indexOf(":");
            return { event: idx >= 0 ? key.slice(0, idx) : key, reason: idx >= 0 ? key.slice(idx + 1) : "unknown", count };
          })
          .sort((a, b) => b.count - a.count || a.event.localeCompare(b.event) || a.reason.localeCompare(b.reason))
          .slice(0, 5),
      },
      judge: {
        runs: entry.judge.runs,
        approved: entry.judge.approved,
        rejected: entry.judge.rejected,
        errors: entry.judge.errors,
        approvalRate: entry.judge.approved + entry.judge.rejected > 0
          ? round(entry.judge.approved / (entry.judge.approved + entry.judge.rejected))
          : null,
        errorRate: entry.judge.runs > 0 ? round(entry.judge.errors / entry.judge.runs) : null,
        byGate: Object.fromEntries(
          Object.entries(entry.judge.byGate).map(([gateId, bucket]) => [
            gateId,
            {
              gateId,
              runs: bucket.runs,
              approved: bucket.approved,
              rejected: bucket.rejected,
              errors: bucket.errors,
              approvalRate: bucket.approved + bucket.rejected > 0
                ? round(bucket.approved / (bucket.approved + bucket.rejected))
                : null,
            },
          ]),
        ),
        topRejectedGates: Object.entries(entry.judge.byGate)
          .map(([gateId, bucket]) => ({ id: gateId, rejected: bucket.rejected, errors: bucket.errors }))
          .filter((gate) => gate.rejected > 0 || gate.errors > 0)
          .sort((a, b) => (b.rejected + b.errors) - (a.rejected + a.errors) || a.id.localeCompare(b.id))
          .slice(0, 5),
      },
      stages: Object.fromEntries(
        Object.entries(entry.stages).map(([stageId, stage]) => {
          const meta = entry.stageMeta[stageId] ?? { title: stageId, method: null, role: null };
          const resolved = stage.passed + stage.blocked + stage.failed;
          const topGateBlocking = Object.entries(stage.gateBlocking)
            .map(([id, count]) => ({ id, count }))
            .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
            .slice(0, 5);
          return [
            stageId,
            {
              id: stageId,
              title: meta.title || stageId,
              ...(meta.method ? { method: meta.method } : {}),
              ...(meta.role ? { role: meta.role } : {}),
              attempts: stage.attempts,
              passed: stage.passed,
              blocked: stage.blocked,
              failed: stage.failed,
              other: stage.other,
              resolved,
              passRate: resolved > 0 ? round(stage.passed / resolved) : null,
              blockRate: resolved > 0 ? round(stage.blocked / resolved) : null,
              failRate: resolved > 0 ? round(stage.failed / resolved) : null,
              avgDurationSec: stage.durationSamples > 0 ? round(stage.durationMsSum / stage.durationSamples / 1000, 1) : null,
              gateBlocking: { ...stage.gateBlocking },
              topGateBlocking,
            },
          ];
        }),
      ),
      lastUpdatedAt: entry.lastUpdatedAt,
    };
  }
  return { totalSprints, modes };
}

/** Load and aggregate sprint records from the local sprint store. */
export function loadModeHistoryRecords({ dir = null, env = process.env } = {}) {
  const root = resolveSprintDir({ dir, env });
  const errors = [];
  let names = [];
  try {
    names = fs.readdirSync(root).filter((name) => name.endsWith(".json"));
  } catch (err) {
    if (err?.code !== "ENOENT") errors.push(`sprint store unreadable: ${err?.message ?? err}`);
    return { dir: root, exists: false, errors, records: [] };
  }
  const records = [];
  for (const name of names) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(root, name), "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      if (typeof parsed.sprintId !== "string" && typeof parsed.mode !== "string") continue;
      records.push(parsed);
    } catch (err) {
      errors.push(`skipped unreadable sprint json: ${name} (${err?.message ?? err})`);
    }
  }
  return { dir: root, exists: true, errors, records };
}

export function loadModeHistory({ dir = null, env = process.env } = {}) {
  const loaded = loadModeHistoryRecords({ dir, env });
  if (!loaded.exists) return { dir: loaded.dir, exists: false, errors: loaded.errors, totalSprints: 0, modes: {} };
  return { dir: loaded.dir, exists: true, errors: loaded.errors, ...aggregateModeStats(loaded.records) };
}

export default { aggregateModeStats, loadModeHistory, loadModeHistoryRecords };