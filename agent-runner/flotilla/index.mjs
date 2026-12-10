// ── flotilla: the multi-device session layer tide implementers execute on ────
//
// Three pieces, one entry point:
//   store.mjs          (tenant, cell, task address) rows + lease-version fence
//   lease-binding.mjs  lease events → session states (active/interrupted/resumed/closed)
//   adapter.mjs        the only acpx surface (seven methods + refuse-loud resume)
//
// This module is the ORCHESTRATION and the integration seam:
//   • `createFlotilla(...)` — the object a runner/CLI holds;
//   • `createTurnSessionBinder(...)` — what the worker pool calls per turn, with
//     a fail-open contract: a broken session layer must never fail a round that
//     otherwise ran (the pool records the absence instead);
//   • `flotillaConfigFromEnv(...)` — `FLOTILLA_ENABLED` + DB path + identity.
//
// Identity note: the tenant/cell pair comes from the deployment, the address
// from the task's four-segment turn ref. Nothing here reads `cwd` to decide
// WHICH session a task is — that is the whole point of the change.

import { createHash } from "node:crypto";
import { join } from "node:path";

import {
  FLOTILLA_ENABLED_ENV,
  credentialEnvFor,
  flotillaEnabled,
  flotillaLane,
  loadFlotillaManifest,
  pinMatches,
  profileArgvString,
  resolveProfile,
  validateFlotillaManifest,
} from "./manifest.mjs";
import {
  FlotillaStoreError,
  SESSION_STATES,
  createMemoryStore,
  createPgStore,
  createPostgresStore,
  createSqliteStore,
  exportSession,
  flotillaSessionIdFor,
  importSession,
  normalizeSessionRecord,
  parseSessionKey,
  parseTaskAddress,
  sessionKey,
  sessionKeyString,
} from "./store.mjs";
import { LEASE_EVENT_TO_STATE, createLeaseBinding, leaseFactsFromTask, recordFromTask, resumePlanFor } from "./lease-binding.mjs";
import {
  LEASE_EVENT_KINDS,
  LEASE_EVENT_NAMES,
  createLeaseEventListener,
  leaseEventKindOf,
  sessionKeyOfEvent,
  taskAddressOfEvent,
} from "./lease-events.mjs";
import {
  FLOTILLA_ADAPTER_METHODS,
  FlotillaAcpxAdapter,
  SessionResumeRequiredError,
  createFlotillaAdapter,
  openAcpxRuntime,
  permissionPolicyFromEnv,
  usageFromPromptResponse,
} from "./adapter.mjs";

export {
  FLOTILLA_ADAPTER_METHODS,
  FLOTILLA_ENABLED_ENV,
  FlotillaAcpxAdapter,
  FlotillaStoreError,
  LEASE_EVENT_KINDS,
  LEASE_EVENT_NAMES,
  LEASE_EVENT_TO_STATE,
  SESSION_STATES,
  SessionResumeRequiredError,
  createFlotillaAdapter,
  createLeaseBinding,
  createLeaseEventListener,
  createMemoryStore,
  createPgStore,
  createPostgresStore,
  createSqliteStore,
  credentialEnvFor,
  exportSession,
  flotillaEnabled,
  flotillaLane,
  flotillaSessionIdFor,
  importSession,
  leaseEventKindOf,
  leaseFactsFromTask,
  loadFlotillaManifest,
  normalizeSessionRecord,
  openAcpxRuntime,
  parseSessionKey,
  parseTaskAddress,
  permissionPolicyFromEnv,
  pinMatches,
  profileArgvString,
  recordFromTask,
  resolveProfile,
  resumePlanFor,
  sessionKey,
  sessionKeyOfEvent,
  sessionKeyString,
  taskAddressOfEvent,
  usageFromPromptResponse,
  validateFlotillaManifest,
};

// ── address + identity ──────────────────────────────────────────────────────

/** The four-segment address of a task card, or null when the card has none. */
export function resolveTaskAddress(task = {}) {
  for (const candidate of [task.turnRef, task.turn_ref, task.address, task.taskAddress]) {
    if (candidate && parseTaskAddress(candidate)) return String(candidate);
  }
  const { driver, source, runId, turnId } = task;
  if (driver && source && runId && turnId) return [driver, source, runId, turnId].join("|");
  return null;
}

const CELL_SHAPE = /^cell:([0-9a-f]{8,})$/;

/** `cell:<hex>` → `<hex>`; anything else → null (no invented identities). */
export function cellIdOf(source) {
  const m = CELL_SHAPE.exec(String(source ?? ""));
  return m ? m[1] : null;
}

/**
 * Tenant + cell for a task. One cell per customer is the deployment shape, so
 * the cell source is the tenant fallback; `local` is the honest key for a
 * single-tenant box (the same key `cellSourceFor` uses).
 */
export function sessionIdentityFor({ task = {}, tenantId = null, cellId = null, env = process.env } = {}) {
  const source = String(task.source ?? task.sourceTag?.source ?? task.driverSource ?? "");
  const hex = cellIdOf(source);
  // Tenant precedence: explicit → env → the carrier itself (a cell or a crew
  // project is the isolation boundary) → "local" for a single-tenant box.
  const carrier = source && (cellIdOf(source) || source.startsWith("project:")) ? source : null;
  const tenant = String(tenantId ?? env?.FLOTILLA_TENANT_ID ?? carrier ?? "local").trim();
  const cell = String(cellId ?? env?.FLOTILLA_CELL_ID ?? hex ?? "local").trim();
  return { tenantId: tenant, cellId: cell };
}

/** Full key for a task card, or a structured refusal when it has no address. */
export function sessionKeyForTask(task, { tenantId = null, cellId = null, env = process.env } = {}) {
  const taskAddress = resolveTaskAddress(task);
  if (!taskAddress) {
    return {
      ok: false,
      code: "no_task_address",
      error: "task carries no four-segment turn address; flotilla will not key a session on cwd",
    };
  }
  const identity = sessionIdentityFor({ task, tenantId, cellId, env });
  return { ok: true, key: sessionKey({ ...identity, taskAddress }), identity, taskAddress };
}

// ── turn evidence ───────────────────────────────────────────────────────────

/**
 * What a settled turn records so "执行确为真进程" is auditable: the session ids
 * that only a real flotilla session can produce, the lease it was bound to, and
 * where its event stream lives. Absent facts stay absent (never fabricated).
 */
export function flotillaEvidence(record, { extra = null } = {}) {
  if (!record) return null;
  const evidence = {
    sessionId: record.flotillaSessionId,
    acpSessionId: record.acpSessionId ?? null,
    acpxRecordId: record.acpxRecordId ?? null,
    taskAddress: record.taskAddress,
    leaseId: record.leaseId ?? null,
    leaseVersion: record.leaseVersion ?? 0,
    status: record.status,
    eventLogPointer: record.eventLogPointer ?? null,
  };
  return extra ? { ...evidence, ...extra } : evidence;
}

// ── the layer ───────────────────────────────────────────────────────────────

export function createFlotilla({ store, adapter = null, now = () => Date.now(), host = null, log = null } = {}) {
  if (!store?.getSession) throw new Error("createFlotilla needs a flotilla store");
  const lease = createLeaseBinding(store, { now, host, log });

  return {
    store,
    adapter,
    lease,
    /** Open (or take over) one task's session; returns the resume plan too. */
    async openTurn(task, { tenantId = null, cellId = null, leaseId = null, leaseVersion = null, record = {}, env = process.env } = {}) {
      const keyed = sessionKeyForTask(task, { tenantId, cellId, env });
      if (!keyed.ok) return keyed;
      const facts = leaseFactsFromTask(task);
      // The event-log pointer is part of the record from birth, not at settle:
      // a new host must be able to name the stream of a session it has not run
      // yet (it is how "what already happened" is read before resuming).
      const pointer = eventLogPointerFor(flotillaSessionIdFor(keyed.key));
      const base = recordFromTask(task, { ...keyed.identity, taskAddress: keyed.taskAddress, host });
      const bound = await lease.bindSessionToLease(keyed.key, {
        leaseId: leaseId ?? facts.leaseId,
        leaseVersion: leaseVersion ?? facts.leaseVersion,
        record: { ...base, eventLogPointer: base.eventLogPointer ?? pointer, ...record },
      });
      if (!bound.ok) return { ...bound, key: keyed.key };
      return { ...bound, key: keyed.key, evidence: flotillaEvidence(bound.record) };
    },
    async heartbeatTurn(key, facts) {
      const res = await lease.heartbeat(key, facts);
      return res.ok ? { ...res, evidence: flotillaEvidence(res.record) } : res;
    },
    async expireTurn(key, facts = {}) {
      const res = await lease.onLeaseExpired(key, facts);
      return res.ok ? { ...res, evidence: flotillaEvidence(res.record) } : res;
    },
    async takeoverTurn(key, facts) {
      const res = await lease.onLeaseTakenOver(key, facts);
      return res.ok ? { ...res, evidence: flotillaEvidence(res.record) } : res;
    },
    async closeTurn(key, facts = {}) {
      const res = await lease.onLeaseClosed(key, facts);
      return res.ok ? { ...res, evidence: flotillaEvidence(res.record) } : res;
    },
    async exportTurn(key) {
      return exportSession(store, key);
    },
    async importTurn(archive, targetKey) {
      return importSession(store, archive, targetKey);
    },
  };
}

/**
 * The worker-pool seam. Deliberately NOT a class: the pool calls `begin()` at
 * the top of a round and `settle()` in its single settle latch, and everything
 * here is fail-open — a throw is caught by the caller and recorded as
 * `flotilla: {ok:false, code}` while the round continues.
 */
export function createTurnSessionBinder({ store, now = () => Date.now(), host = null, log = null, env = process.env } = {}) {
  const flotilla = createFlotilla({ store, adapter: null, now, host, log });
  return {
    store,
    host,
    /** Bind this round's session. Returns `{ok, sessionId, evidence, resumePlan}`. */
    async begin(task, { tenantId = null, cellId = null, leaseId = null, leaseVersion = null } = {}) {
      // The pool passes the claim's CURRENT attempt: a takeover arrives with a
      // greater version, which is what makes it a takeover and not a re-bind.
      const opened = await flotilla.openTurn(task, { tenantId, cellId, leaseId, leaseVersion, env });
      if (!opened.ok) return { ok: false, code: opened.code ?? "flotilla_open_failed", error: opened.error ?? "flotilla could not open a session" };
      return {
        ok: true,
        sessionId: opened.record.flotillaSessionId,
        key: opened.key,
        reused: opened.reused === true,
        resumed: opened.resumed === true,
        resumePlan: opened.resumePlan,
        evidence: opened.evidence,
        record: opened.record,
      };
    },
    /** Round outcome → session state. `interrupted` keeps the record resumable. */
    async settle(bound, { ok = true, interrupted = false, reason = null } = {}) {
      if (!bound?.ok || !bound.key) return { ok: false, code: "not_bound" };
      try {
        if (interrupted) {
          const res = await flotilla.expireTurn(bound.key, { leaseId: bound.record?.leaseId ?? null });
          return res.ok ? { ok: true, status: res.record.status, evidence: res.evidence } : res;
        }
        if (ok) {
          const beat = await flotilla.heartbeatTurn(bound.key, { leaseId: bound.record?.leaseId ?? null, leaseVersion: bound.record?.leaseVersion ?? 0 });
          return beat.ok ? { ok: true, status: beat.record.status, evidence: beat.evidence } : beat;
        }
        const closed = await flotilla.closeTurn(bound.key, { reason: reason ?? "turn_failed", leaseId: bound.record?.leaseId ?? null });
        return closed.ok ? { ok: true, status: closed.record.status, evidence: closed.evidence } : closed;
      } catch (e) {
        log?.warn?.(`[flotilla] settle failed: ${e?.message || e}`);
        return { ok: false, code: "settle_failed", error: e?.message || String(e) };
      }
    },
    planResume(key) {
      return flotilla.lease.planResume(key);
    },
  };
}

// ── environment wiring (FLOTILLA_ENABLED + store location + identity) ────────

export function flotillaConfigFromEnv(env = process.env) {
  let enabled = false;
  let laneError = null;
  try {
    enabled = flotillaEnabled(env);
  } catch (e) {
    // A malformed switch is a boot-time configuration error, but a worker pool
    // must not die on it: report the lane as legacy and carry the reason.
    laneError = e?.message || String(e);
    enabled = false;
  }
  return {
    enabled,
    lane: enabled ? "flotilla" : "legacy",
    laneError,
    dbPath: env?.FLOTILLA_DB ? String(env.FLOTILLA_DB) : null,
    tenantId: env?.FLOTILLA_TENANT_ID ? String(env.FLOTILLA_TENANT_ID) : null,
    cellId: env?.FLOTILLA_CELL_ID ? String(env.FLOTILLA_CELL_ID) : null,
    host: env?.FLOTILLA_HOST ? String(env.FLOTILLA_HOST) : null,
  };
}

let defaultStore = null;
let defaultStoreKey = null;

/**
 * Process-wide store for the enabled lane. `FLOTILLA_DB` names the file;
 * without it the caller supplies one (the fleet db in production). Returns null
 * when the lane is off — callers then keep today's behavior untouched.
 */
export function openFlotillaStore({ env = process.env, file = null, db = null } = {}) {
  const cfg = flotillaConfigFromEnv(env);
  if (!cfg.enabled) return null;
  const path = file ?? cfg.dbPath;
  const cacheKey = path ?? (db ? "injected" : null);
  if (defaultStore && cacheKey && defaultStoreKey === cacheKey) return defaultStore;
  if (db) {
    defaultStore = createSqliteStore({ db });
  } else if (path) {
    defaultStore = createSqliteStore({ file: path });
  } else {
    throw new FlotillaStoreError("FLOTILLA_ENABLED=1 requires FLOTILLA_DB (or an injected db handle) for the session store", {
      code: "FLOTILLA_DB_REQUIRED",
    });
  }
  defaultStoreKey = cacheKey;
  return defaultStore;
}

/** Test seam: forget the cached store. */
export function resetFlotillaStore() {
  defaultStore = null;
  defaultStoreKey = null;
}

/** The pool's default binder, or null when the lane is off (byte-identical path). */
export function defaultTurnSessionBinder(env = process.env, { host = null, log = console } = {}) {
  let store = null;
  try {
    store = openFlotillaStore({ env });
  } catch (e) {
    log?.warn?.(`[flotilla] session store unavailable, lane degrades to legacy recording: ${e?.message || e}`);
    return null;
  }
  if (!store) return null;
  return createTurnSessionBinder({ store, host: host ?? flotillaConfigFromEnv(env).host, log });
}

/**
 * Deterministic per-round event-log pointer: the event stream is what a new
 * host reads to know what already happened, so its name must be derivable from
 * the session id alone (no host, no pid, no clock).
 */
export function eventLogPointerFor(sessionId, { dir = "flotilla-events" } = {}) {
  const digest = createHash("sha256").update(String(sessionId)).digest("hex").slice(0, 16);
  return join(dir, `${digest}.jsonl`);
}

// ── ACP session journal: the durability seam acp.js reads/writes ─────────────
//
// acp.js keeps a per-cwd `.facet-acp-sessions.json` map (context id → agent
// uuid). That file dies with the volume, which is the exact gap the change
// names. A journal is the same map held in the flotilla store, addressed by
// (tenant, cell, task address), so the next host reads the SAME map.
//
// Multi-context note: one task may open several contexts (a round's child
// session id is not stable), so the map lives in `record.preferences.
// acpSessions`, and the newest id is mirrored onto `acpSessionId` — that mirror
// is what a resume plan hands to the new queue owner.
export function createSessionJournal({ store, key, now = () => Date.now(), log = null } = {}) {
  const k = sessionKey(key);
  const id = flotillaSessionIdFor(k);

  async function load() {
    return store.getSession(k);
  }

  return {
    key: k,
    flotillaSessionId: id,
    /** The persisted agent-side id for one context, or null. */
    async read(sessionId) {
      const record = await load();
      if (!record) return null;
      const map = record.preferences?.acpSessions ?? {};
      const acpSessionId = map[sessionId] ?? record.acpSessionId ?? null;
      if (!acpSessionId) return null;
      return { acpSessionId, record, eventLogPointer: record.eventLogPointer ?? null };
    },
    /** Record the agent-issued uuid for one context (bookkeeping, not a lease write). */
    async write(sessionId, { acpSessionId, cwd = null, model = null } = {}) {
      if (!acpSessionId) return { ok: false, code: "no_acp_session_id" };
      const record = await load();
      if (!record) {
        // No lease-bound record yet: create one at version 0 so the id survives
        // even if the writer is a plain harness adapter (no lease in sight).
        const seeded = normalizeSessionRecord(k, {
          flotillaSessionId: id,
          acpSessionId,
          cwd,
          preferences: { acpSessions: { [sessionId]: acpSessionId }, ...(model ? { model } : {}) },
          heartbeatTs: now(),
        }, { now: now() });
        const written = await store.upsertSession(k, seeded, 0);
        return written.ok ? { ok: true, record: written.record } : written;
      }
      const map = { ...(record.preferences?.acpSessions ?? {}), [sessionId]: acpSessionId };
      const next = {
        ...record,
        acpSessionId,
        cwd: cwd ?? record.cwd,
        preferences: { ...(record.preferences ?? {}), acpSessions: map, ...(model ? { model } : {}) },
        heartbeatTs: now(),
      };
      const written = await store.upsertSession(k, next, record.leaseVersion, { allowEqual: true });
      if (!written.ok) log?.warn?.(`[flotilla] journal write refused (${written.code}) for ${sessionKeyString(k)}`);
      return written;
    },
  };
}
