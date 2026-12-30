// Project sprint-record diffs into append-only Tide events.
//
// Instrumenting the single persistence point (`saveSprintRecord`) gives us
// cross-process coverage without sprinkling emit calls through the scheduler.

import { TIDE_EVENT_SCHEMA } from "./tide-telemetry.js";

const TERMINAL_RUN_STATUSES = new Set(["integrated", "partially_integrated", "failed", "canceled", "blocked"]);
const TERMINAL_PACKET_STATUSES = new Set(["integrated", "landed", "failed", "blocked", "verify_failed", "no_changes", "canceled"]);

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function clip(value, limit = 800) {
  const s = text(value);
  return s.length > limit ? s.slice(0, limit) + "…" : s;
}

function list(value) {
  return Array.isArray(value) ? value : [];
}

function packetKey(packet, index = 0) {
  return text(packet?.id) || `pkt-${index}`;
}

function packetMap(record) {
  const map = new Map();
  if (!record) return map;
  for (const [index, packet] of list(record.packets).entries()) map.set(packetKey(packet, index), packet);
  return map;
}

function newEntries(prevList, nextList, keyFn) {
  const seen = new Map();
  for (const item of list(prevList)) seen.set(keyFn(item), JSON.stringify(item));
  const out = [];
  for (const item of list(nextList)) {
    const key = keyFn(item);
    const serialized = JSON.stringify(item);
    if (seen.get(key) !== serialized) out.push({ ...item, __key: key });
  }
  return out;
}

function keyForLogEntry(entry, index = 0) {
  if (!entry || typeof entry !== "object") return `idx:${index}`;
  return text(entry.id) || `${entry.at ?? entry.finishedAt ?? "na"}:${entry.gateId ?? ""}:${entry.releaseId ?? ""}:${entry.action ?? ""}:${entry.status ?? ""}`;
}

function ciKey(entry, index = 0) {
  return text(entry?.id) || `${text(entry?.provider)}:${text(entry?.sha)}:${entry?.startedAt ?? index}`;
}

function basePayload(record) {
  return {
    runId: text(record?.sprintId) || null,
    sprintId: text(record?.sprintId) || null,
    workstreamId: text(record?.workstreamId) || null,
    mode: text(record?.mode) || text(record?.modeSnapshot?.id) || "unknown",
    modeVersion: record?.modeSnapshot?.version ?? null,
    snapshotDigest: text(record?.modeSnapshot?.digest) || null,
  };
}

function runSummary(record) {
  const packets = list(record?.packets);
  const counts = {};
  for (const packet of packets) {
    const status = text(packet?.status) || "unknown";
    counts[status] = (counts[status] ?? 0) + 1;
  }
  return {
    packetCount: packets.length,
    packetStatusCounts: counts,
    integrationHead: text(record?.integration?.head) || null,
    landedSha: text(record?.integration?.landedSha) || null,
  };
}

export function deriveSprintEvents(prev, next, { now = Date.now() } = {}) {
  if (!next || typeof next !== "object") return [];
  const events = [];
  const at = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const push = (type, payload) => events.push({ schema: TIDE_EVENT_SCHEMA, at, type, source: "facet-sprint", payload });
  const base = basePayload(next);

  if (!prev) {
    push("tide.run.planned", {
      ...base,
      capacity: next.capacity ?? null,
      baseSha: text(next.baseSha) || null,
      ...runSummary(next),
    });
    for (const packet of list(next.packets)) {
      push("tide.packet.planned", {
        ...base,
        packetId: packetKey(packet),
        blueprint: packet?.blueprint ?? null,
        storyId: packet?.storyId ?? null,
        changeId: packet?.changeId ?? null,
        title: clip(packet?.title, 200) || null,
      });
    }
    return events;
  }

  if (text(prev.status) !== text(next.status)) {
    const from = text(prev.status) || null;
    const to = text(next.status) || null;
    const terminal = TERMINAL_RUN_STATUSES.has(to);
    push(terminal ? "tide.run.finished" : "tide.run.status", { ...base, from, to, ...runSummary(next) });
  }

  const prevPackets = packetMap(prev);
  const nextPackets = packetMap(next);
  for (const [packetId, packet] of nextPackets) {
    const before = prevPackets.get(packetId);
    const packetBase = { ...base, packetId };
    if (!before) {
      push("tide.packet.planned", {
        ...packetBase,
        blueprint: packet?.blueprint ?? null,
        storyId: packet?.storyId ?? null,
        changeId: packet?.changeId ?? null,
        title: clip(packet?.title, 200) || null,
      });
    }
    const prevStatus = text(before?.status) || null;
    const nextStatus = text(packet?.status) || null;
    if (prevStatus !== nextStatus) {
      push("tide.packet.status", {
        ...packetBase,
        from: prevStatus,
        to: nextStatus,
        terminal: TERMINAL_PACKET_STATUSES.has(nextStatus),
        attempts: packet?.attempts ?? 0,
        error: clip(packet?.lastError, 600) || null,
        failureKind: packet?.failureKind ?? null,
        commitSha: text(packet?.commitSha) || null,
        changedFiles: Array.isArray(packet?.changedFiles) ? packet.changedFiles.length : null,
      });
    }

    const prevStages = list(before?.stageResults);
    const nextStages = list(packet?.stageResults);
    if (nextStages.length > prevStages.length || Number(before?.stageIndex ?? -1) !== Number(packet?.stageIndex ?? -1)) {
      const fresh = nextStages.slice(prevStages.length);
      const latest = fresh[fresh.length - 1] ?? nextStages[nextStages.length - 1] ?? null;
      if (latest) {
        push("tide.packet.stage", {
          ...packetBase,
          stage: latest.stage ?? null,
          title: latest.title ?? null,
          index: latest.index ?? packet?.stageIndex ?? null,
          status: latest.status ?? null,
          marker: latest.marker ?? null,
          commitSha: text(latest.commitSha) || null,
          gateBlocking: list(latest.gateBlocking).map((g) => ({ gateId: g?.gateId ?? g?.id ?? null, status: g?.status ?? null })),
        });
      }
    }

    const newGateApprovals = newEntries(before?.gateApprovalLog, packet?.gateApprovalLog, keyForLogEntry).slice(-8);
    for (const entry of newGateApprovals) {
      push("tide.packet.gate", {
        ...packetBase,
        gateId: entry.gateId ?? null,
        approved: entry.approved === true,
        by: entry.by ?? null,
        automated: /^(judge:|auto|system)/i.test(text(entry.by)),
        note: clip(entry.note, 400) || null,
      });
    }
    const prevGateResults = JSON.stringify(list(before?.gateResults));
    if (prevGateResults !== JSON.stringify(list(packet?.gateResults))) {
      const prevIds = new Set(list(before?.gateResults).map((g) => `${g?.gateId ?? g?.id}:${g?.status}`));
      for (const gate of list(packet?.gateResults)) {
        const key = `${gate?.gateId ?? gate?.id}:${gate?.status}`;
        if (prevIds.has(key)) continue;
        push("tide.packet.gate", {
          ...packetBase,
          gateId: gate?.gateId ?? gate?.id ?? null,
          status: gate?.status ?? null,
          approved: gate?.status === "passed" || gate?.status === "approved",
          by: "evaluator",
          automated: true,
          note: clip(gate?.detail ?? gate?.reason ?? gate?.message, 400) || null,
        });
      }
    }

    const newRetries = newEntries(before?.retryHistory, packet?.retryHistory, (e, i) => keyForLogEntry(e, i)).slice(-4);
    for (const entry of newRetries) {
      push("tide.packet.retry", {
        ...packetBase,
        attempt: entry.attempt ?? packet?.attempts ?? null,
        status: entry.status ?? null,
        error: clip(entry.error, 500) || null,
        branch: entry.branch ?? null,
      });
    }
    const newRecoveries = newEntries(before?.recoveryLog, packet?.recoveryLog, (e, i) => keyForLogEntry(e, i)).slice(-4);
    for (const entry of newRecoveries) {
      push("tide.packet.recovery", {
        ...packetBase,
        by: entry.by ?? null,
        note: clip(entry.note, 400) || null,
        retryKind: entry.retryKind ?? "resume",
        fromStatus: entry.fromStatus ?? null,
        toStatus: entry.toStatus ?? null,
      });
    }
    const newCancels = newEntries(before?.cancelLog, packet?.cancelLog, (e, i) => keyForLogEntry(e, i)).slice(-4);
    for (const entry of newCancels) {
      push("tide.packet.cancel", { ...packetBase, by: entry.by ?? null, note: clip(entry.note, 400) || null });
    }
    if (Number(before?.manualRetries ?? 0) !== Number(packet?.manualRetries ?? 0)) {
      push("tide.human.intervention", {
        ...packetBase,
        kind: "manual_retry",
        by: text(packet?.manualRetriedBy) || "operator",
        from: before?.manualRetries ?? 0,
        to: packet?.manualRetries ?? 0,
      });
    }
    if (JSON.stringify(before?.ownership ?? null) !== JSON.stringify(packet?.ownership ?? null)) {
      push("tide.packet.ownership", {
        ...packetBase,
        action: packet?.ownership?.action ?? null,
        assignee: packet?.ownership?.assignee ?? null,
        by: packet?.ownership?.assignedBy ?? packet?.ownership?.by ?? null,
      });
    }
  }

  for (const [packetId, before] of prevPackets) {
    if (nextPackets.has(packetId)) continue;
    push("tide.packet.removed", { ...base, packetId, from: text(before?.status) || null });
  }

  const prevHead = text(prev.integration?.head) || null;
  const nextHead = text(next.integration?.head) || null;
  if (prevHead !== nextHead && nextHead) {
    push("tide.integration.merged", {
      ...base,
      sha: nextHead,
      previousHead: prevHead,
      results: list(next.integration?.results).map((r) => ({ id: r?.id ?? null, status: r?.status ?? null, head: r?.head ?? null })),
    });
  }
  const prevLandError = text(prev.integration?.lastLandError) || null;
  const nextLandError = text(next.integration?.lastLandError) || null;
  if (nextLandError && nextLandError !== prevLandError) {
    push("tide.integration.conflict", {
      ...base,
      error: clip(nextLandError, 800),
      head: nextHead,
      landedSha: text(next.integration?.landedSha) || null,
    });
  }
  const prevLandedSha = text(prev.integration?.landedSha) || null;
  const nextLandedSha = text(next.integration?.landedSha) || null;
  if (nextLandedSha && nextLandedSha !== prevLandedSha) {
    push("tide.integration.landed", {
      ...base,
      sha: nextLandedSha,
      previousSha: prevLandedSha,
      remote: next.integration?.landedRemote ?? null,
    });
  }

  const prevCis = new Map(list(prev.ciRuns).map((entry, index) => [ciKey(entry, index), JSON.stringify(entry)]));
  for (const [index, entry] of list(next.ciRuns).entries()) {
    const key = ciKey(entry, index);
    if (prevCis.get(key) === JSON.stringify(entry)) continue;
    const status = text(entry?.status) || "unknown";
    const terminal = ["passed", "failed", "canceled", "cancelled", "error"].includes(status);
    push(terminal ? "tide.ci.finished" : "tide.ci.started", {
      ...base,
      ciRunId: entry?.id ?? null,
      provider: entry?.provider ?? null,
      sha: text(entry?.sha) || null,
      integrationSha: text(entry?.integrationSha) || text(entry?.sha) || null,
      status,
      conclusion: entry?.conclusion ?? null,
      workflow: entry?.workflow ?? null,
      runId: entry?.runId ?? null,
      runUrl: entry?.runUrl ?? null,
      exitCode: entry?.exitCode ?? null,
    });
  }

  const newReleases = newEntries(prev.releases, next.releases, (e, i) => keyForLogEntry(e, i)).slice(-8);
  for (const entry of newReleases) {
    push("tide.release.approved", {
      ...base,
      releaseId: entry.id ?? null,
      by: entry.approvedBy ?? null,
      sha: text(entry.sha) || null,
      ciRunId: entry.ciRunId ?? null,
      ciProvider: entry.ciProvider ?? null,
    });
  }

  const newRunRecoveries = newEntries(prev.recoveryLog, next.recoveryLog, (e, i) => `${e?.at ?? i}:${e?.action ?? ""}`).slice(-4);
  for (const entry of newRunRecoveries) {
    push("tide.recovery", {
      ...base,
      action: entry?.action ?? "recover",
      runId: text(entry?.runId ?? next.sprintId) || null,
      packetIds: list(entry?.packetIds),
      by: entry?.by ?? null,
      note: clip(entry?.note, 400) || null,
    });
  }

  return events;
}

export function workstreamEvent(prev, next, { now = Date.now(), kind = "updated", changes = [] } = {}) {
  if (!next) return null;
  const at = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  return {
    schema: TIDE_EVENT_SCHEMA,
    at,
    type: prev ? `tide.workstream.${kind === "created" ? "created" : kind}` : "tide.workstream.created",
    source: "tide-workstreams",
    payload: {
      workstreamId: text(next.id) || null,
      mode: text(next.mode) || text(next.modeSnapshot?.id) || null,
      modeVersion: next.modeSnapshot?.version ?? null,
      snapshotDigest: text(next.modeSnapshot?.digest) || null,
      strategy: next.strategy ?? null,
      status: next.status ?? null,
      maxItems: next.maxItems ?? null,
      maxSlots: next.maxSlots ?? null,
      changes,
    },
  };
}