// Shared A2A lifecycle kernel for Tide sprints: event payloads, delivery audit,
// persistent pending outbox with automatic compensation, and manual resend.

import { maybeNotifyA2A } from "./development-bindings.js";
import { deriveStageResponsibility } from "./development-gates.js";

function clampInt(value, fallback, min, max) {
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function retryConfig(env) {
  return {
    retries: clampInt(env?.FACET_A2A_RETRY_ATTEMPTS ?? 2, 2, 0, 5),
    retryDelayMs: clampInt(env?.FACET_A2A_RETRY_DELAY_MS ?? 500, 500, 0, 10000),
  };
}

function outboxConfig(env) {
  return {
    maxAttempts: clampInt(env?.FACET_A2A_OUTBOX_MAX_ATTEMPTS ?? 3, 3, 1, 10),
    maxPerCycle: clampInt(env?.FACET_A2A_OUTBOX_MAX_PER_CYCLE ?? 5, 5, 1, 50),
  };
}

function pushA2ALog(packet, entry) {
  if (!packet || !entry) return;
  const history = Array.isArray(packet.a2aLog) ? packet.a2aLog : [];
  packet.a2aLog = [...history, entry].slice(-50);
}

export function packetEventPayload(sprint, packet, responsibility, ownership) {
  const blockingGates = (Array.isArray(packet.gateResults) ? packet.gateResults : [])
    .filter((g) => g && g.required && g.blocking && g.status !== "passed" && g.status !== "skipped")
    .map((g) => g.id);
  return {
    sprintId: sprint.sprintId,
    packetId: packet.id,
    title: packet.title,
    status: packet.status,
    error: String(packet.lastError ?? "").slice(-500),
    branch: packet.branch ?? null,
    commitSha: packet.commitSha ?? null,
    stage: responsibility?.stage ?? null,
    stageTitle: responsibility?.stageTitle ?? null,
    stageStatus: responsibility?.stageStatus ?? null,
    stageRole: responsibility?.role ?? null,
    stageRoleTitle: responsibility?.roleTitle ?? null,
    stageResponsibility: responsibility?.responsibility ?? null,
    owner: ownership?.assignee ?? null,
    ownership,
    blockingGates,
    ...(packet.integratedAt ? { integratedAt: packet.integratedAt } : {}),
    ...(sprint.integration?.branch ? { integrationBranch: sprint.integration.branch } : {}),
    ...(sprint.integration?.head ? { integrationHead: sprint.integration.head } : {}),
  };
}

export function a2aLogEntry(note, packet, extra = {}) {
  if (!note || typeof note !== "object") return null;
  return {
    at: Number.isFinite(note.at) ? note.at : Date.now(),
    attempt: packet?.attempts ?? null,
    event: note.event ?? null,
    ok: note.ok === true,
    skipped: note.skipped === true,
    ...(extra.source ? { source: extra.source } : {}),
    ...(extra.outboxId ? { outboxId: extra.outboxId } : {}),
    ...(note.reason ? { reason: String(note.reason) } : {}),
    ...(note.status != null ? { status: note.status } : {}),
    ...(note.routedBy ? { routedBy: String(note.routedBy) } : {}),
    ...(note.owner ? { owner: String(note.owner) } : {}),
    ...(note.roleId ? { roleId: String(note.roleId) } : {}),
    ...(note.endpoint ? { endpoint: String(note.endpoint) } : {}),
    ...(Number.isFinite(note.transportAttempts) ? { transportAttempts: note.transportAttempts } : {}),
    ...(note.error ? { error: String(note.error).slice(0, 300) } : {}),
    ...(note.reply ? { reply: String(note.reply).slice(0, 300) } : {}),
    ...(note.receipt ? { receipt: note.receipt } : {}),
  };
}

function appendFailureOutbox(packet, { event, note, payload, role, owner }) {
  const now = Date.now();
  const outbox = Array.isArray(packet.a2aOutbox) ? packet.a2aOutbox : [];
  const entry = {
    id: `a2a-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    event,
    status: "pending",
    createdAt: now,
    updatedAt: now,
    attempts: 1,
    transportAttempts: Number.isFinite(note?.transportAttempts) ? note.transportAttempts : 1,
    lastError: String(note?.error ?? note?.reason ?? "a2a_delivery_failed").slice(0, 300),
    payload,
    role: role ?? null,
    owner: owner ?? null,
  };
  packet.a2aOutbox = [...outbox, entry].slice(-20);
  return entry;
}

function resolvePendingOutbox(packet, event) {
  const outbox = Array.isArray(packet.a2aOutbox) ? packet.a2aOutbox : [];
  const idx = outbox.findIndex((entry) => entry && entry.event === event && (entry.status === "pending" || entry.status === "dead"));
  if (idx < 0) return null;
  const [removed] = outbox.splice(idx, 1);
  packet.a2aOutbox = outbox;
  return removed;
}

export async function notifyPacketA2A({
  sprint,
  packet,
  event,
  modeMethod = null,
  env = process.env,
  fetchImpl = null,
  persist = null,
} = {}) {
  if (!sprint || !packet || !event) return null;
  const method = modeMethod ?? sprint.modeSnapshot?.method ?? sprint.modePlugin?.method ?? null;
  const responsibility = deriveStageResponsibility(method, packet);
  const ownership = packet.ownership && packet.ownership.assignee
    ? {
      assignee: packet.ownership.assignee,
      assignedBy: packet.ownership.assignedBy ?? null,
      assignedAt: packet.ownership.assignedAt ?? null,
      action: packet.ownership.action ?? null,
    }
    : null;
  const payload = packetEventPayload(sprint, packet, responsibility, ownership);
  const { retries, retryDelayMs } = retryConfig(env);
  const note = await maybeNotifyA2A({
    bindings: method?.bindings,
    event,
    role: responsibility?.role ?? null,
    owner: ownership?.assignee ?? null,
    payload,
    env,
    fetchImpl: fetchImpl ?? (globalThis.fetch ? globalThis.fetch.bind(globalThis) : null),
    retries,
    retryDelayMs,
  });
  if (note) {
    pushA2ALog(packet, a2aLogEntry(note, packet));
    if (note.ok === true) {
      resolvePendingOutbox(packet, event);
      if (!note.skipped || !packet.a2aNotification) packet.a2aNotification = note;
    } else if (note.skipped) {
      if (!packet.a2aNotification) packet.a2aNotification = note;
    } else {
      packet.a2aNotification = note;
      appendFailureOutbox(packet, {
        event,
        note,
        payload,
        role: responsibility?.role ?? null,
        owner: ownership?.assignee ?? null,
      });
    }
    if (typeof persist === "function") persist();
  }
  return note;
}

export async function flushA2APending({
  sprint,
  modeMethod = null,
  env = process.env,
  fetchImpl = null,
  persist = null,
} = {}) {
  if (!sprint) return { ok: true, flushed: 0, delivered: 0, failed: 0, skipped: 0, dead: 0, remaining: 0 };
  const method = modeMethod ?? sprint.modeSnapshot?.method ?? sprint.modePlugin?.method ?? null;
  const { retries, retryDelayMs } = retryConfig(env);
  const { maxAttempts, maxPerCycle } = outboxConfig(env);
  const summary = { ok: true, flushed: 0, delivered: 0, failed: 0, skipped: 0, dead: 0, remaining: 0 };
  let budget = maxPerCycle;
  for (const packet of Array.isArray(sprint.packets) ? sprint.packets : []) {
    if (budget <= 0) break;
    const outbox = Array.isArray(packet.a2aOutbox) ? packet.a2aOutbox : [];
    const pending = outbox.filter((entry) => entry && entry.status === "pending");
    for (const entry of pending) {
      if (budget <= 0) break;
      budget -= 1;
      summary.flushed += 1;
      const note = await maybeNotifyA2A({
        bindings: method?.bindings,
        event: entry.event,
        role: entry.role ?? null,
        owner: entry.owner ?? null,
        payload: entry.payload ?? packetEventPayload(sprint, packet, deriveStageResponsibility(method, packet), packet.ownership ?? null),
        env,
        fetchImpl: fetchImpl ?? (globalThis.fetch ? globalThis.fetch.bind(globalThis) : null),
        retries,
        retryDelayMs,
      });
      const now = Date.now();
      entry.attempts = (Number(entry.attempts) || 0) + 1;
      entry.transportAttempts = (Number(entry.transportAttempts) || 0) + (Number(note?.transportAttempts) || 0);
      entry.updatedAt = now;
      pushA2ALog(packet, a2aLogEntry(note ?? { event: entry.event, ok: false, error: "a2a_delivery_failed" }, packet, {
        source: "outbox",
        outboxId: entry.id,
      }));
      if (note?.ok === true) {
        packet.a2aNotification = note;
        packet.a2aOutbox = (Array.isArray(packet.a2aOutbox) ? packet.a2aOutbox : []).filter((item) => item !== entry);
        summary.delivered += 1;
      } else {
        const reason = String(note?.error ?? note?.reason ?? "a2a_delivery_failed").slice(0, 300);
        entry.lastError = reason;
        if (note?.skipped) summary.skipped += 1;
        else summary.failed += 1;
        if (entry.attempts >= maxAttempts) {
          entry.status = "dead";
          entry.deadAt = now;
          summary.dead += 1;
        }
      }
      if (typeof persist === "function") persist();
    }
  }
  for (const packet of Array.isArray(sprint.packets) ? sprint.packets : []) {
    for (const entry of Array.isArray(packet.a2aOutbox) ? packet.a2aOutbox : []) {
      if (entry?.status === "pending") summary.remaining += 1;
    }
  }
  return summary;
}
