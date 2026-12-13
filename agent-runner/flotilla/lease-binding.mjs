// ── lease binding: the session lifecycle IS the lease lifecycle ──────────────
//
// Spec (`flotilla-session-layer`): "会话生命周期绑定 work-claim-lease，租约过期
// 即会话中断" and "Stale-owner fencing 防双写". This module is the one place that
// maps lease facts onto session states, so the mapping cannot drift between the
// worker pool, the CLI and the tests:
//
//   lease bound        → session active
//   heartbeat          → session active (heartbeat_ts advances)
//   lease expired      → session interrupted  (record + acpSessionId + event log KEPT)
//   lease taken over   → session resumed      (new host; resume plan handed back)
//   lease closed       → session closed       (terminal)
//
// Fencing is not re-implemented here: every write carries the lease version and
// the store arbitrates (`stale_owner`). This layer only decides WHICH version a
// transition carries — and the rule is honest to the lease: a status-only
// transition (expiry / close) does not invent a new version, while a takeover
// must carry the new holder's greater version or the store refuses it.
//
// Pure orchestration over a store; the only I/O is the store's.

import { flotillaSessionIdFor, normalizeSessionRecord, sessionKey, sessionKeyString } from "./store.mjs";

export const LEASE_EVENT_TO_STATE = Object.freeze({
  bound: "active",
  heartbeat: "active",
  expired: "interrupted",
  taken_over: "resumed",
  closed: "closed",
});

/** The replay set a new host needs to continue the same conversation. */
export function resumePlanFor(record) {
  if (!record) return { resume: false, reason: "no_session_record" };
  const base = {
    sessionId: record.flotillaSessionId,
    acpSessionId: record.acpSessionId,
    acpxRecordId: record.acpxRecordId,
    cwd: record.cwd,
    agentCommand: record.agentCommand,
    agentProfile: record.agentProfile,
    preferences: { ...(record.preferences ?? {}) },
    eventLogPointer: record.eventLogPointer,
    leaseId: record.leaseId,
    leaseVersion: record.leaseVersion,
    status: record.status,
  };
  if (!record.acpSessionId) {
    // A record without an agent-side session id means the queue owner never got
    // far enough to create one — resuming is impossible, and pretending
    // otherwise would fabricate a conversation. The caller starts a fresh
    // session ON PURPOSE (create: true), not by falling through.
    return { ...base, resume: false, reason: "no_acp_session_id" };
  }
  return { ...base, resume: true, reason: "acp_session_id_present" };
}

/**
 * Merge a fresh record over an existing one WITHOUT erasing facts the new host
 * does not know. A takeover writes metadata (host, cwd, lease) but must carry
 * the conversation forward: `acpSessionId`, `acpxRecordId`, the event-log
 * pointer and the preference set are exactly what the resume plan reads, and a
 * null from a fresh record would otherwise wipe them.
 */
export function mergeSessionFacts(existing, incoming) {
  if (!existing) return { ...incoming };
  const merged = { ...existing, ...incoming };
  for (const key of ["acpSessionId", "acpxRecordId", "eventLogPointer", "flotillaSessionId", "createdAt"]) {
    if (incoming?.[key] == null && existing?.[key] != null) merged[key] = existing[key];
  }
  const prefs = { ...(existing.preferences ?? {}), ...(incoming?.preferences ?? {}) };
  merged.preferences = prefs;
  return merged;
}

export function createLeaseBinding(store, { now = () => Date.now(), host = null, log = null, onEvent = null } = {}) {
  if (!store?.getSession || !store?.upsertSession) throw new Error("createLeaseBinding needs a flotilla store");

  const write = (key, record, version, opts) => store.upsertSession(key, record, version, opts);

  function conflict(key, written, attempted) {
    log?.warn?.(`[flotilla] stale owner refused on ${sessionKeyString(key)}: tried v${attempted}, record is v${written?.current?.leaseVersion}`);
    return {
      ok: false,
      code: "stale_owner",
      key: sessionKey(key),
      attempted,
      current: written?.current ?? null,
      error: written?.error ?? "stale owner",
    };
  }

  return {
    /**
     * Bind (or take over) one session slot. Idempotent for the SAME holder at
     * the SAME version — that is the worker-restart case: the restarted worker
     * re-binds its own interrupted session and gets the resume plan, instead of
     * being treated as an intruder.
     */
    async bindSessionToLease(key, { leaseId, leaseVersion, record = {}, reopen = false } = {}) {
      const k = sessionKey(key);
      const version = Number(leaseVersion);
      const existing = await store.getSession(k);
      if (existing && existing.status === "closed" && !reopen) {
        return { ok: false, code: "session_closed", closeReason: existing.closeReason ?? null, record: existing };
      }
      if (existing && existing.status === "closed" && reopen) {
        const event = { event: "flotilla.session_reopened", sessionId: existing.flotillaSessionId, leaseId, leaseVersion: version, closeReason: existing.closeReason, timestamp: now() };
        log?.warn?.(JSON.stringify(event));
        console.warn(JSON.stringify(event));
        // Durable trail: the event sink is injected (index.mjs owns
        // appendSessionEvent and already imports this module — importing it
        // back would cycle). Absent sink = console trail only, said aloud.
        if (typeof onEvent === "function") {
          try { onEvent("flotilla.session_reopened", event); } catch (e) { log?.warn?.(`[flotilla] reopen event sink threw: ${e?.message || e}`); }
        }
        const rewritten = await write(k, { ...existing, status: "active", heartbeatTs: now(), closeReason: null }, version, { allowEqual: true });
        if (!rewritten.ok) return conflict(k, rewritten, version);
        return { ok: true, reused: true, resumed: false, record: rewritten.record, resumePlan: resumePlanFor(rewritten.record) };
      }
      if (existing && existing.leaseId === leaseId && existing.leaseVersion === version) {
        const revived = existing.status === "interrupted";
        if (revived) {
          const rewritten = await write(k, { ...existing, status: "active", heartbeatTs: now() }, version, { allowEqual: true });
          if (!rewritten.ok) return conflict(k, rewritten, version);
          return { ok: true, reused: true, resumed: true, record: rewritten.record, resumePlan: resumePlanFor(rewritten.record) };
        }
        return { ok: true, reused: true, resumed: false, record: existing, resumePlan: resumePlanFor(existing) };
      }
      const takeover = Boolean(existing) && version > existing.leaseVersion;
      const next = {
        ...mergeSessionFacts(existing, record),
        flotillaSessionId: existing?.flotillaSessionId ?? record.flotillaSessionId ?? flotillaSessionIdFor(k),
        leaseId,
        leaseVersion: version,
        status: takeover ? "resumed" : "active",
        heartbeatTs: now(),
        host,
        closeReason: null,
      };
      const written = await write(k, next, version);
      if (!written.ok) return conflict(k, written, version);
      return {
        ok: true,
        reused: false,
        resumed: takeover,
        record: written.record,
        resumePlan: takeover ? resumePlanFor(written.record) : resumePlanFor(written.record),
      };
    },

    /**
     * Renew: only the current holder's id may heartbeat.
     *
     * `heartbeatAt` is the CLAIM's heartbeat (`task_claims.heartbeat_at`) when
     * the caller has it — the lease lane owns that clock, so the session stores
     * the same value instead of a second observation time (task 14.5: one
     * write, two readers). Absent → `now()`, the pre-projection behavior.
     */
    async heartbeat(key, { leaseId, leaseVersion, heartbeatAt = null } = {}) {
      const k = sessionKey(key);
      const version = Number(leaseVersion);
      const existing = await store.getSession(k);
      if (!existing) return { ok: false, code: "not_found", error: "no session to heartbeat" };
      // closed is terminal on EVERY path (finddata-17 reproduction: a late
      // heartbeat with a higher attempt revived a harvested session). A
      // heartbeat must never resurrect; reopening is an explicit operator act.
      if (existing.status === "closed") return { ok: true, unchanged: true, record: existing, code: "session_closed" };
      if (existing.leaseId !== leaseId) {
        return {
          ok: false,
          code: "not_holder",
          holder: existing.leaseId,
          attempted: leaseId,
          error: `session ${existing.flotillaSessionId} is held by lease ${existing.leaseId}`,
        };
      }
      if (version < existing.leaseVersion) return conflict(k, { current: existing }, version);
      let projectedAt = now();
      if (heartbeatAt != null) {
        const n = Number(heartbeatAt);
        if (!Number.isFinite(n)) {
          return { ok: false, code: "invalid_heartbeat_at", error: `heartbeatAt must be a finite ms timestamp (got ${JSON.stringify(heartbeatAt)})` };
        }
        projectedAt = n;
      }
      const written = await write(k, { ...existing, status: "active", heartbeatTs: projectedAt }, version, { allowEqual: version === existing.leaseVersion });
      if (!written.ok) return conflict(k, written, version);
      return { ok: true, record: written.record, heartbeatAt: projectedAt };
    },

    /** Lease lapsed: keep everything needed to resume, change only the state. */
    async onLeaseExpired(key, { leaseId = null } = {}) {
      const k = sessionKey(key);
      const existing = await store.getSession(k);
      if (!existing) return { ok: false, code: "not_found", error: "no session to expire" };
      if (existing.status === "closed") return { ok: true, unchanged: true, record: existing, code: "session_closed" };
      if (leaseId && existing.leaseId && leaseId !== existing.leaseId) {
        return { ok: false, code: "not_holder", holder: existing.leaseId, attempted: leaseId };
      }
      const written = await write(k, { ...existing, status: "interrupted" }, existing.leaseVersion, { allowEqual: true });
      if (!written.ok) return conflict(k, written, existing.leaseVersion);
      return { ok: true, record: written.record, resumePlan: resumePlanFor(written.record) };
    },

    /** A different host took the lease: the session continues THERE. */
    async onLeaseTakenOver(key, { leaseId, leaseVersion, host: newHost = null } = {}) {
      const k = sessionKey(key);
      const version = Number(leaseVersion);
      const existing = await store.getSession(k);
      if (!existing) return { ok: false, code: "not_found", error: "no session to take over" };
      // closed is terminal (finddata-17, 4-path audit): a takeover must not
      // resurrect a harvested session, whatever its version. Reopening is an
      // explicit operator act (bindSessionToLease reopen), never a side effect.
      if (existing.status === "closed") return { ok: true, unchanged: true, record: existing, code: "session_closed" };
      if (version <= existing.leaseVersion) return conflict(k, { current: existing }, version);
      const written = await write(
        k,
        { ...existing, leaseId, leaseVersion: version, status: "resumed", heartbeatTs: now(), host: newHost ?? host, closeReason: null },
        version,
      );
      if (!written.ok) return conflict(k, written, version);
      return { ok: true, record: written.record, resumePlan: resumePlanFor(written.record) };
    },

    /** Terminal: the lease completed or was cancelled. */
    async onLeaseClosed(key, { reason = "lease_closed", leaseId = null } = {}) {
      const k = sessionKey(key);
      const existing = await store.getSession(k);
      if (!existing) return { ok: false, code: "not_found", error: "no session to close" };
      if (existing.status === "closed") return { ok: true, unchanged: true, record: existing, code: "session_closed" };
      if (leaseId && existing.leaseId && leaseId !== existing.leaseId) {
        return { ok: false, code: "not_holder", holder: existing.leaseId, attempted: leaseId };
      }
      const written = await write(
        k,
        { ...existing, status: "closed", closeReason: reason, heartbeatTs: now() },
        existing.leaseVersion,
        { allowEqual: true },
      );
      if (!written.ok) return conflict(k, written, existing.leaseVersion);
      return { ok: true, record: written.record };
    },

    /** Read-only: what would a resume do for this slot right now? */
    async planResume(key) {
      const record = await store.getSession(key);
      return { ok: Boolean(record), record, plan: resumePlanFor(record) };
    },

    /**
     * Heal a record left `active` by a host that died without a lease event:
     * a heartbeat older than `staleMs` is not proof of life, so the sweeper
     * marks it `interrupted` — the same terminal state an expiry event writes.
     *
     * The authoritative heartbeat for staleness comes from `task_claims.heartbeat_at`
     * (the claim's heartbeat), not `flotilla_sessions.heartbeat_ts` (which is only
     * the last write observation time). Pass `claimHeartbeatAt` when the caller
     * has access to the claim ledger; otherwise it falls back to the session's
     * heartbeatTs (legacy behavior, may drift).
     */
    async reapStale(key, { staleMs = 300_000, claimHeartbeatAt = null } = {}) {
      const record = await store.getSession(key);
      if (!record || record.status !== "active") return { ok: true, unchanged: true, record };
      const authoritativeHeartbeat = claimHeartbeatAt ?? Number(record.heartbeatTs ?? 0);
      const age = now() - authoritativeHeartbeat;
      if (!(age > staleMs)) return { ok: true, unchanged: true, record };
      return this.onLeaseExpired(key, { leaseId: record.leaseId });
    },
  };
}

/**
 * Bind a turn's session record from the tide task + claim facts. This is the
 * adapter the worker pool calls: it takes the task card and the claim row, not
 * a hand-built record, so the identity is derived in ONE place.
 */
export function leaseFactsFromTask(task = {}) {
  const claim = task.claim ?? null;
  const leaseId = String(task.claimId ?? claim?.claimId ?? claim?.id ?? "") || null;
  const leaseVersion = Number(task.attempt ?? claim?.attempt ?? 0);
  // The claim row owns the heartbeat clock (task 14.5). Carry its timestamp for
  // readers that need "when was this claim last alive" — but do NOT feed it back
  // into settle(): it is the task snapshot taken at claim time, so settling a
  // long round on it backdates the session heartbeat (see index.mjs settle()).
  // `task.heartbeatAt` is the real shape: lib/wave-ledger.js rowToTask() lifts
  // `task_claims.heartbeat_at` onto the task, not under `claim`.
  const claimHeartbeatRaw = task.claimHeartbeatAt ?? task.claim_heartbeat_at
    ?? task.heartbeatAt ?? task.heartbeat_at
    ?? claim?.heartbeatAt ?? claim?.heartbeat_at ?? null;
  const claimHeartbeatAt = claimHeartbeatRaw == null ? null : Number(claimHeartbeatRaw);
  return {
    leaseId,
    leaseVersion: Number.isFinite(leaseVersion) ? leaseVersion : 0,
    claimHeartbeatAt: Number.isFinite(claimHeartbeatAt) ? claimHeartbeatAt : null,
  };
}

export function recordFromTask(task = {}, { tenantId, cellId, taskAddress, host = null } = {}) {
  const key = sessionKey({ tenantId, cellId, taskAddress });
  const cwd = typeof task.cwd === "string" ? task.cwd : task.workbench?.cwd ?? null;
  const agentCommand = task.harnessCommand ?? task.command ?? null;
  return normalizeSessionRecord(key, {
    // The ledger's task id, so a session write can stamp task_claims (12.2).
    taskId: task.id ?? task.taskId ?? task.card?.taskId ?? null,
    cwd,
    agentCommand,
    agentProfile: task.harnessProfile ?? null,
    host,
    eventLogPointer: task.eventLogPointer ?? null,
    preferences: task.preferences ?? {},
  });
}
