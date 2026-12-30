// Tide run/packet evaluation and mode scorecards.
//
// "Effective success" is deliberately strict: a packet counts only when it is
// integrated (or landed) AND a batch CI run passed on the exact integration
// commit. no_changes / canceled / failed / integrated-without-CI are never
// folded into completion.

import { profileFromRecord } from "./tide-task-profile.js";

export const TIDE_EVAL_SCHEMA = "tide-eval-result/1";
export const TIDE_SCORECARDS_SCHEMA = "tide-eval-scorecards/1";

const TERMINAL_RUN_STATUSES = new Set(["integrated", "partially_integrated", "failed", "canceled", "blocked"]);
const TERMINAL_PACKET_STATUSES = new Set(["integrated", "landed", "failed", "blocked", "verify_failed", "no_changes", "canceled"]);
const INTEGRATED_PACKET_STATUSES = new Set(["integrated", "landed"]);

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function list(value) {
  return Array.isArray(value) ? value : [];
}

function timeMs(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
}

export function wilsonInterval(successes, total, z = 1.96) {
  const n = Number(total) || 0;
  const k = Math.max(0, Math.min(n, Number(successes) || 0));
  if (!n) return { rate: null, low: null, high: null, n: 0 };
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return {
    rate: Number(p.toFixed(4)),
    low: Number(Math.max(0, centre - margin).toFixed(4)),
    high: Number(Math.min(1, centre + margin).toFixed(4)),
    n,
  };
}

export function integrationHead(record = {}) {
  return text(record?.integration?.head)
    || text(record?.integration?.headSha)
    || text(record?.integration?.mergeSha)
    || text(record?.integration?.commitSha)
    || "";
}

export function latestBatchCi(record = {}) {
  const head = integrationHead(record);
  const runs = list(record?.ciRuns).filter((run) => {
    const sha = text(run?.sha);
    const intSha = text(run?.integrationSha);
    return head ? (sha === head || intSha === head) : Boolean(sha || intSha);
  });
  runs.sort((a, b) => {
    const at = timeMs(b?.finishedAt) ?? timeMs(b?.startedAt) ?? 0;
    const bt = timeMs(a?.finishedAt) ?? timeMs(a?.startedAt) ?? 0;
    return at - bt;
  });
  return runs[0] ?? null;
}

function isHumanActor(by) {
  const actor = text(by).toLowerCase();
  if (!actor) return false;
  return !/^(judge:|auto|system|runtime|evaluator|workstream-auto|recover-auto)/.test(actor);
}

function packetRetries(packet = {}) {
  const retryHistory = list(packet.retryHistory).length;
  const attempts = Number.isFinite(Number(packet.attempts)) && Number(packet.attempts) > 0 ? Number(packet.attempts) : 1;
  return Math.max(retryHistory, Math.max(0, attempts - 1));
}

function packetRecoveryCount(packet = {}) {
  return Math.max(Number(packet.recoveryCount) || 0, list(packet.recoveryLog).length);
}

function packetHumanIntervention(packet = {}) {
  const manualRetries = Number.isFinite(Number(packet.manualRetries)) ? Math.max(0, Number(packet.manualRetries)) : 0;
  const manualApprovals = list(packet.gateApprovalLog).filter((entry) => entry && entry.approved === true && isHumanActor(entry.by)).length;
  const manualRecoveries = list(packet.recoveryLog).filter((entry) => isHumanActor(entry.by)).length;
  const manualCancels = list(packet.cancelLog).filter((entry) => isHumanActor(entry.by)).length;
  return {
    count: manualRetries + manualApprovals + manualRecoveries + manualCancels,
    breakdown: { manualRetries, manualApprovals, manualRecoveries, manualCancels },
  };
}

function packetDurationMs(packet = {}) {
  const start = timeMs(packet.startedAt) ?? timeMs(packet.integratedAt) ?? null;
  const end = timeMs(packet.finishedAt) ?? timeMs(packet.integratedAt) ?? timeMs(packet.landedAt) ?? null;
  if (start === null || end === null || end < start) return null;
  return end - start;
}

function usageTotal(usage = null) {
  if (!usage || typeof usage !== "object") return null;
  const total = Number(usage.totalTokens ?? usage.total_tokens ?? usage.tokensTotal);
  if (Number.isFinite(total) && total > 0) return total;
  const inputRaw = usage.inputTokens ?? usage.input_tokens ?? usage.promptTokens ?? usage.tokensIn;
  const outputRaw = usage.outputTokens ?? usage.output_tokens ?? usage.completionTokens ?? usage.tokensOut;
  const input = Number(inputRaw);
  const output = Number(outputRaw);
  const hasInput = inputRaw != null && Number.isFinite(input);
  const hasOutput = outputRaw != null && Number.isFinite(output);
  if (hasInput || hasOutput) {
    const sum = (hasInput ? input : 0) + (hasOutput ? output : 0);
    if (sum > 0) return sum;
  }
  return null;
}

function runTokens(record = {}) {
  let total = 0;
  let known = false;
  for (const packet of list(record.packets)) {
    const n = usageTotal(packet?.usage);
    if (n !== null) {
      total += n;
      known = true;
    }
  }
  if (!known) {
    const top = usageTotal(record?.usage);
    if (top !== null) return { totalTokens: top, tokensAvailable: true };
  }
  return { totalTokens: known ? total : null, tokensAvailable: known };
}

export function evaluatePacket(packet = {}, record = {}, { ci = null } = {}) {
  const status = text(packet.status) || "unknown";
  const integrated = INTEGRATED_PACKET_STATUSES.has(status);
  const landed = status === "landed"
    || Boolean(text(packet.landedSha))
    || Boolean(text(record?.integration?.landedSha) && integrated);
  const head = integrationHead(record);
  const ciEntry = ci ?? latestBatchCi(record);
  const ciPassed = Boolean(ciEntry && text(ciEntry.status) === "passed" && (!head || text(ciEntry.sha) === head || text(ciEntry.integrationSha) === head));
  const retries = packetRetries(packet);
  const recoveries = packetRecoveryCount(packet);
  const interventions = packetHumanIntervention(packet);
  const durationMs = packetDurationMs(packet);
  let outcome;
  if (status === "canceled") outcome = "aborted";
  else if (status === "no_changes") outcome = "no_change";
  else if (integrated) {
    if (!ciPassed) outcome = "integrated_unverified";
    else outcome = landed ? "landed_success" : "verified_success";
  } else if (TERMINAL_PACKET_STATUSES.has(status)) outcome = "failed";
  else outcome = "in_progress";
  const verifiedSuccess = outcome === "verified_success" || outcome === "landed_success";
  const landedSuccess = outcome === "landed_success";
  const firstPass = verifiedSuccess && retries === 0 && recoveries === 0;
  return {
    packetId: text(packet.id) || null,
    status,
    outcome,
    terminal: TERMINAL_PACKET_STATUSES.has(status),
    integrated,
    landed,
    verifiedSuccess,
    landedSuccess,
    firstPass,
    retries,
    recoveries,
    humanIntervention: interventions.count,
    humanInterventionBreakdown: interventions.breakdown,
    durationMs,
    attempts: packet.attempts ?? null,
    stageCount: list(packet.stageResults).length,
    gateCount: list(packet.gateResults).length,
    gateApprovals: list(packet.gateApprovalLog).length,
    changedFiles: list(packet.changedFiles).length,
    commitSha: text(packet.commitSha) || null,
    landedSha: text(packet.landedSha) || null,
    failureKind: packet.failureKind ?? null,
    error: text(packet.lastError) || null,
  };
}

export function evaluateRun(record = {}, { events = [] } = {}) {
  const status = text(record.status) || "unknown";
  const final = TERMINAL_RUN_STATUSES.has(status);
  const ci = latestBatchCi(record);
  const head = integrationHead(record);
  const packets = list(record.packets).map((packet) => evaluatePacket(packet, record, { ci }));
  const outcomes = {};
  for (const item of packets) outcomes[item.outcome] = (outcomes[item.outcome] ?? 0) + 1;
  const total = packets.length;
  const terminalPackets = packets.filter((p) => p.terminal).length;
  const verified = packets.filter((p) => p.verifiedSuccess).length;
  const landed = packets.filter((p) => p.landedSuccess).length;
  const firstPass = packets.filter((p) => p.firstPass).length;
  const retried = packets.filter((p) => p.retries > 0 || p.recoveries > 0).length;
  const interventionCount = packets.reduce((sum, p) => sum + p.humanIntervention, 0);
  const interventionPackets = packets.filter((p) => p.humanIntervention > 0).length;
  const ciPassed = Boolean(ci && text(ci.status) === "passed" && (!head || text(ci.sha) === head || text(ci.integrationSha) === head));
  const integrationConflict = Boolean(text(record?.integration?.lastLandError));
  const conflictEvents = list(events).filter((e) => e?.type === "tide.integration.conflict" && (!record.sprintId || e?.payload?.runId === record.sprintId));
  const runStart = timeMs(record.createdAt);
  const runEnd = timeMs(record.finishedAt) ?? timeMs(record.updatedAt);
  const durationMs = runStart !== null && runEnd !== null && runEnd >= runStart ? runEnd - runStart : null;
  const tokens = runTokens(record);
  const integratedPackets = packets.filter((p) => p.integrated).length;
  const artifactDenominator = total - (outcomes.no_change ?? 0);
  const verifiedRate = wilsonInterval(verified, total);
  const landedRate = wilsonInterval(landed, total);
  const firstPassRate = wilsonInterval(firstPass, total);
  const qualityScore = total
    ? Math.round(((verified / total) * 60 + (firstPass / total) * 20 + (1 - interventionPackets / total) * 10 + (ciPassed ? 10 : 0)))
    : null;
  return {
    schema: TIDE_EVAL_SCHEMA,
    evaluatedAt: Date.now(),
    runId: text(record.sprintId) || null,
    workstreamId: text(record.workstreamId) || null,
    mode: text(record.mode) || text(record.modeSnapshot?.id) || "unknown",
    modeVersion: record.modeSnapshot?.version ?? null,
    snapshotDigest: text(record.modeSnapshot?.digest) || null,
    taskProfile: profileFromRecord(record),
    status,
    final,
    packets: { total, integrated: integratedPackets, terminal: terminalPackets },
    outcomes,
    metrics: {
      verifiedSuccess: verified,
      verifiedSuccessRate: verifiedRate.rate,
      verifiedSuccessInterval: verifiedRate,
      landedSuccess: landed,
      landedSuccessRate: landedRate.rate,
      landedSuccessInterval: landedRate,
      firstPass,
      firstPassRate: firstPassRate.rate,
      firstPassInterval: firstPassRate,
      retryRate: total ? Number((retried / total).toFixed(4)) : null,
      humanInterventionCount: interventionCount,
      humanInterventionPackets: interventionPackets,
      humanInterventionRate: total ? Number((interventionPackets / total).toFixed(4)) : null,
      integrationConflict,
      integrationConflictCount: Math.max(integrationConflict ? 1 : 0, conflictEvents.length),
      durationMs,
      totalTokens: tokens.totalTokens,
      tokensAvailable: tokens.tokensAvailable,
      ciPassed,
      ciRunId: ci?.id ?? null,
      ciProvider: ci?.provider ?? null,
      ciSha: text(ci?.sha) || null,
      ciShaMatchesHead: ci ? Boolean(head && (text(ci.sha) === head || text(ci.integrationSha) === head)) : false,
      landedAll: total > 0 && landed === total,
      landedSha: text(record?.integration?.landedSha) || null,
      integrationHead: head || null,
      artifactDenominator,
      qualityScore,
    },
    evidence: {
      packetOutcomes: packets.map((p) => ({
        packetId: p.packetId,
        status: p.status,
        outcome: p.outcome,
        verifiedSuccess: p.verifiedSuccess,
        landedSuccess: p.landedSuccess,
        firstPass: p.firstPass,
        retries: p.retries,
        recoveries: p.recoveries,
        humanIntervention: p.humanIntervention,
        durationMs: p.durationMs,
        commitSha: p.commitSha,
        landedSha: p.landedSha,
        error: p.error ? p.error.slice(0, 300) : null,
      })),
      eventsConsidered: list(events).length,
    },
  };
}


function summarizeGroup(evaluations = []) {
  const finalized = evaluations.filter((e) => e.final);
  const packetsTotal = finalized.reduce((sum, e) => sum + (e.packets?.total ?? 0), 0);
  const verified = finalized.reduce((sum, e) => sum + (e.metrics?.verifiedSuccess ?? 0), 0);
  const landed = finalized.reduce((sum, e) => sum + (e.metrics?.landedSuccess ?? 0), 0);
  const firstPass = finalized.reduce((sum, e) => sum + (e.metrics?.firstPass ?? 0), 0);
  const interventionPackets = finalized.reduce((sum, e) => sum + (e.metrics?.humanInterventionPackets ?? 0), 0);
  const interventionCount = finalized.reduce((sum, e) => sum + (e.metrics?.humanInterventionCount ?? 0), 0);
  const conflicts = finalized.filter((e) => e.metrics?.integrationConflict).length;
  const abortedRuns = finalized.filter((e) => e.status === "canceled").length;
  const integratedRuns = finalized.filter((e) => e.status === "integrated").length;
  const durationValues = finalized.map((e) => e.metrics?.durationMs).filter((n) => Number.isFinite(n) && n > 0);
  const tokenValues = finalized.map((e) => e.metrics?.totalTokens).filter((n) => Number.isFinite(n) && n > 0);
  const outcomes = {};
  for (const e of finalized) for (const [key, value] of Object.entries(e.outcomes ?? {})) outcomes[key] = (outcomes[key] ?? 0) + value;
  const avg = (values) => (values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null);
  return {
    runs: evaluations.length,
    finalizedRuns: finalized.length,
    activeRuns: evaluations.length - finalized.length,
    integratedRuns,
    canceledRuns: abortedRuns,
    packets: packetsTotal,
    outcomes,
    verifiedSuccess: verified,
    verifiedSuccessRate: wilsonInterval(verified, packetsTotal),
    landedSuccess: landed,
    landedSuccessRate: wilsonInterval(landed, packetsTotal),
    firstPass,
    firstPassRate: wilsonInterval(firstPass, packetsTotal),
    retryRate: packetsTotal ? Number(((packetsTotal - firstPass) / packetsTotal).toFixed(4)) : null,
    humanInterventionCount: interventionCount,
    humanInterventionRate: packetsTotal ? Number((interventionPackets / packetsTotal).toFixed(4)) : null,
    conflictRate: finalized.length ? Number((conflicts / finalized.length).toFixed(4)) : null,
    avgDurationMs: avg(durationValues),
    avgTotalTokens: avg(tokenValues),
    tokensSamples: tokenValues.length,
  };
}

export function buildModeScorecards(records = [], { events = [], generatedAt = Date.now() } = {}) {
  const evaluations = list(records).map((record) => evaluateRun(record, {
    events: events.filter((e) => e?.payload?.runId === record?.sprintId || e?.payload?.sprintId === record?.sprintId),
  }));
  const byMode = new Map();
  for (const evaluation of evaluations) {
    const mode = evaluation.mode || "unknown";
    if (!byMode.has(mode)) byMode.set(mode, []);
    byMode.get(mode).push(evaluation);
  }
  const modes = [...byMode.entries()].map(([mode, items]) => {
    const classes = new Map();
    for (const item of items) {
      const cls = item.taskProfile?.taskClass ?? "unknown";
      if (!classes.has(cls)) classes.set(cls, []);
      classes.get(cls).push(item);
    }
    return {
      mode,
      overall: summarizeGroup(items),
      byTaskClass: [...classes.entries()].map(([taskClass, group]) => ({ taskClass, ...summarizeGroup(group) })).sort((a, b) => a.taskClass.localeCompare(b.taskClass)),
      modesVersions: [...new Set(items.map((i) => `${i.mode}@${i.modeVersion ?? "?"}`))].sort(),
    };
  }).sort((a, b) => b.overall.runs - a.overall.runs || a.mode.localeCompare(b.mode));
  return {
    schema: TIDE_SCORECARDS_SCHEMA,
    generatedAt,
    totalRecords: evaluations.length,
    finalizedRecords: evaluations.filter((e) => e.final).length,
    modes,
  };
}

export function evaluateRuns(records = [], { events = [] } = {}) {
  return list(records).map((record) => evaluateRun(record, {
    events: events.filter((e) => e?.payload?.runId === record?.sprintId || e?.payload?.sprintId === record?.sprintId),
  }));
}