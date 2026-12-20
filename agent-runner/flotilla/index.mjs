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
import { appendFileSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, closeSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  FLOTILLA_ENABLED_ENV,
  credentialEnvFor,
  flotillaEnabled,
  flotillaLane,
  loadFlotillaManifest,
  pinMatches,
  profileArgvString,
  resolveProfile,
  validateConformanceRecord,
  validateFlotillaManifest,
} from "./manifest.mjs";
import {
  FlotillaStoreError,
  SESSION_STATES,
  STORE_CODE,
  createMemoryStore,
  createPgStore,
  createPostgresStore,
  createSqliteStore,
  EVENT_LOG_OUTSIDE_ROOT,
  exportSession,
  flotillaSessionIdFor,
  importSession,
  pruneEvents,
  normalizeSessionRecord,
  parseSessionKey,
  parseTaskAddress,
  resolveEventLogPointer,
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
  validateConformanceRecord,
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
    /**
     * Round outcome → session state. `interrupted` keeps the record resumable.
     *
     * `heartbeatAt` is the claim's CURRENT heartbeat when the caller has one
     * (task 14.5: project the claim clock, don't take a second one). It is NOT
     * read off the task captured at begin(): that snapshot is the round's START
     * time, and a 40-minute round settling on it would backdate `heartbeatTs`
     * past `reapStale`'s 300s window and mark a just-succeeded session
     * `interrupted`. Absent a current value, settle records the observation
     * time (`now()`); the claim row stays the authoritative clock either way.
     */
    async settle(bound, { ok = true, interrupted = false, reason = null, heartbeatAt = null } = {}) {
      if (!bound?.ok || !bound.key) return { ok: false, code: "not_bound" };
      try {
        if (interrupted) {
          const res = await flotilla.expireTurn(bound.key, { leaseId: bound.record?.leaseId ?? null });
          return res.ok ? { ok: true, status: res.record.status, evidence: res.evidence } : res;
        }
        if (ok) {
          const beat = await flotilla.heartbeatTurn(bound.key, {
            leaseId: bound.record?.leaseId ?? null,
            leaseVersion: bound.record?.leaseVersion ?? 0,
            heartbeatAt,
          });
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

// ── ledger mirror: session writes stamp task_claims (task 12.2) ──────────────
//
// `task_claims.flotilla_session` is the ledger's answer to "which session ran
// this attempt". The store reports every successful write (see store.mjs's write
// observer) and this factory turns such a report into `linkClaimSession(...)`.
//
// Deliberately NOT imported from lib/wave-ledger here: the session layer must
// stay importable by the contract executor and by tests with no better-sqlite3
// installed. The ledger function arrives as an argument — the host that owns the
// process-wide ledger closes over it, and this module only knows the shape.
//
// Refusals are honest, not retried: a record with no taskId cannot address a
// claim, and a lease version that does not match the active attempt is a writer
// that already lost the claim (linkClaimSession says `stale_claim`).
export function createClaimSessionObserver({ linkClaimSession, log = null } = {}) {
  if (typeof linkClaimSession !== "function") {
    throw new Error("createClaimSessionObserver needs linkClaimSession(taskId, facts) from lib/wave-ledger");
  }
  return async function mirrorSessionToClaim({ op = "upsert", record = null } = {}) {
    if (op !== "upsert" || !record) return { ok: false, code: "not_an_upsert" };
    const taskId = record.taskId ?? null;
    if (!taskId) return { ok: false, code: "no_task_id" };
    const linked = await linkClaimSession(taskId, {
      flotillaSessionId: record.flotillaSessionId,
      acpSessionId: record.acpSessionId ?? null,
      leaseVersion: record.leaseVersion ?? null,
    });
    if (!linked?.ok) {
      log?.warn?.(`[flotilla] claim mirror refused for ${taskId} (${linked?.code ?? "unknown"}): ${linked?.error ?? ""}`.trim());
    }
    return linked;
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

/**
 * Boot-time identity notice (task 16.2): the session layer is ON but the
 * tenant/cell env is missing, so every session would fall into the `local`
 * partition and two customers would share one. Returns the structured warn
 * payload for the boot log, or null when identity is configured / lane is off.
 *
 * The payload names WHICH variable is missing: "check the deployment" is not
 * actionable, `missing: ["FLOTILLA_TENANT_ID"]` is.
 */
export function flotillaIdentityBootNotice(env = process.env) {
  let enabled = false;
  try {
    enabled = flotillaEnabled(env);
  } catch {
    // A malformed switch is reported by flotillaConfigFromEnv as laneError;
    // this notice is only about identity, so it stays silent on a typo.
    return null;
  }
  if (!enabled) return null;
  const tenantId = env?.FLOTILLA_TENANT_ID ? String(env.FLOTILLA_TENANT_ID) : null;
  const cellId = env?.FLOTILLA_CELL_ID ? String(env.FLOTILLA_CELL_ID) : null;
  if (tenantId && cellId) return null;
  return {
    event: "flotilla.tenant_fallback",
    tenantId,
    cellId,
    missing: [!tenantId ? "FLOTILLA_TENANT_ID" : null, !cellId ? "FLOTILLA_CELL_ID" : null].filter(Boolean),
    message: "FLOTILLA_TENANT_ID/FLOTILLA_CELL_ID unset — sessions fall back to 'local' and multi-tenant isolation is OFF",
  };
}

let defaultStore = null;
let defaultStoreKey = null;

/**
 * Process-wide store for the enabled lane. `FLOTILLA_DB` names the file;
 * without it the caller supplies one (the fleet db in production). Returns null
 * when the lane is off — callers then keep today's behavior untouched.
 */
export function openFlotillaStore({ env = process.env, file = null, db = null, observe = null, log = null } = {}) {
  const cfg = flotillaConfigFromEnv(env);
  if (!cfg.enabled) return null;
  const path = file ?? cfg.dbPath;
  const cacheKey = path ?? (db ? "injected" : null);
  if (defaultStore && cacheKey && defaultStoreKey === cacheKey) return defaultStore;
  if (db) {
    defaultStore = createSqliteStore({ db, observe, log });
  } else if (path) {
    defaultStore = createSqliteStore({ file: path, observe, log });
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
export function defaultTurnSessionBinder(env = process.env, { host = null, log = console, observe = null } = {}) {
  let store = null;
  try {
    store = openFlotillaStore({ env, observe, log });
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

// ── the session event log (mid-turn observability; task 12.3) ────────────────
//
// The event stream is the "what is happening right now" channel tide needs, and
// its durable form is NDJSON at `record.eventLogPointer` — named from the session
// id alone (eventLogPointerFor), so a host that has never run the session can
// read what already happened before it resumes.
//
// Write and read live together because they must agree on that name:
//   • write — one JSON object per line, appended WHEN the event arrives, so a
//     killed worker leaves a readable prefix instead of nothing;
//   • read — the LAST N lines, read backwards from the end of the file: a long
//     transcript must not be loaded whole to answer "what just happened", and a
//     half-written first line is dropped rather than returned as a JSON error.
export const FLOTILLA_EVENT_DIR = "flotilla-events";

/** Pointer → absolute file; a pointer escaping `root` is refused before any open. */
export function resolveEventLogFile(pointer, { root = process.cwd() } = {}) {
  const resolved = resolveEventLogPointer(pointer, { root });
  if (!resolved.ok) throw new FlotillaStoreError(`event log pointer outside root: ${pointer}`, { code: EVENT_LOG_OUTSIDE_ROOT });
  return resolved.file;
}

/**
 * The last `limit` non-empty lines of an NDJSON file. Returns
 * `{ok:false, code:"event_log_missing"}` rather than an empty success, so a
 * caller can tell "no events yet" from "no log at all".
 */
export function readNdjsonTail(file, { limit = 20, chunkBytes = 64 * 1024 } = {}) {
  const want = Math.max(0, Number(limit) || 0);
  if (!file) return { ok: false, code: "event_log_missing", file: null, lines: [] };
  let fd = null;
  try {
    fd = openSync(file, "r");
  } catch {
    return { ok: false, code: "event_log_missing", file, lines: [] };
  }
  try {
    const size = fstatSync(fd).size;
    const chunks = [];
    let pos = size;
    let newlines = 0;
    // One extra newline beyond `want` is the terminator of the oldest line we
    // keep; counting to `want` exactly keeps that line whole.
    while (pos > 0 && newlines <= want) {
      const readSize = Math.min(chunkBytes, pos);
      pos -= readSize;
      const buf = Buffer.allocUnsafe(readSize);
      const n = readSync(fd, buf, 0, readSize, pos);
      const slice = buf.subarray(0, n);
      chunks.unshift(slice);
      for (let i = 0; i < n; i += 1) if (slice[i] === 10) newlines += 1;
    }
    const text = Buffer.concat(chunks).toString("utf8");
    let lines = text.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
    if (lines.length && lines[lines.length - 1] === "") lines.pop();
    const reachedStart = pos === 0;
    // A partial first line is not a record: drop it (the count stays honest via
    // truncatedStart) instead of returning half a JSON object.
    if (!reachedStart && lines.length) lines.shift();
    // Lines were dropped either because the read stopped early or because the
    // file holds more than `want` lines: either way what is returned is a TAIL.
    const dropped = !reachedStart || lines.length > want;
    if (lines.length > want) lines = lines.slice(lines.length - want);
    return { ok: true, file, bytes: size, lines, truncatedStart: dropped };
  } finally {
    closeSync(fd);
  }
}

/** The last `limit` events of a session, parsed, with the raw line kept. */
export function readSessionEvents(sessionId, { root = process.cwd(), dir = FLOTILLA_EVENT_DIR, limit = 20, pointer = null } = {}) {
  const id = String(sessionId ?? "").trim();
  if (!id && !pointer) return { ok: false, code: "no_session_id", events: [] };
  const ptr = pointer ?? eventLogPointerFor(id, { dir });
  const resolved = resolveEventLogPointer(ptr, { root });
  if (!resolved.ok) return { ...resolved, sessionId: id || null, file: null, events: [] };
  const file = resolved.file;
  const tail = readNdjsonTail(file, { limit });
  if (!tail.ok) return { ...tail, sessionId: id || null, pointer: ptr, events: [] };
  const events = tail.lines.map((raw) => {
    try {
      return { raw, event: JSON.parse(raw), parseError: null };
    } catch (e) {
      return { raw, event: null, parseError: e?.message || "invalid json" };
    }
  });
  return { ok: true, sessionId: id || null, pointer: ptr, file, count: events.length, truncatedStart: tail.truncatedStart, events };
}

/** Append one event to a session's NDJSON log. Sync by design (see header). */
export function appendSessionEvent(sessionId, event, { root = process.cwd(), dir = FLOTILLA_EVENT_DIR, now = () => Date.now() } = {}) {
  const id = String(sessionId ?? "").trim();
  if (!id) throw new FlotillaStoreError("appendSessionEvent needs a flotilla session id", { code: STORE_CODE.INVALID_KEY });
  const pointer = eventLogPointerFor(id, { dir });
  const file = resolveEventLogFile(pointer, { root });
  mkdirSync(dirname(file), { recursive: true });
  const body = typeof event === "object" && event !== null ? event : { event: String(event) };
  appendFileSync(file, `${JSON.stringify({ at: now(), ...body })}\n`);
  return { ok: true, sessionId: id, pointer, file };
}

/**
 * A recorder bound to one session. `tap(handler)` is the adapter seam: it
 * appends first (durability) and then forwards to the caller's handler, so a
 * handler that throws cannot lose the evidence.
 */
export function createSessionEventRecorder({ sessionId, root = process.cwd(), dir = FLOTILLA_EVENT_DIR, now = () => Date.now() } = {}) {
  const id = String(sessionId ?? "").trim();
  if (!id) throw new FlotillaStoreError("createSessionEventRecorder needs a flotilla session id", { code: STORE_CODE.INVALID_KEY });
  const pointer = eventLogPointerFor(id, { dir });
  return {
    sessionId: id,
    pointer,
    file: resolveEventLogFile(pointer, { root }),
    append(event) {
      return appendSessionEvent(id, event, { root, dir, now });
    },
    tap(handler) {
      return (event) => {
        try {
          this.append(event);
        } catch { /* a full disk must not break the turn */ }
        return handler?.(event);
      };
    },
    tail(limit = 20) {
      return readSessionEvents(id, { root, dir, limit });
    },
  };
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
    async write(sessionId, { acpSessionId, cwd = null, model = null, recordId = null, profile = null } = {}) {
      if (!acpSessionId) return { ok: false, code: "no_acp_session_id" };
      const record = await load();
      if (!record) {
        // No lease-bound record yet: create one at version 0 so the id survives
        // even if the writer is a plain harness adapter (no lease in sight).
        const seeded = normalizeSessionRecord(k, {
          flotillaSessionId: id,
          acpSessionId,
          acpxRecordId: recordId,
          agentProfile: profile,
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
        acpxRecordId: recordId ?? record.acpxRecordId ?? null,
        agentProfile: profile ?? record.agentProfile ?? null,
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

// ── CLI: `flotilla session export|import|events` (tasks 13.1 / 12.3) ─────────
//
// The session store is per-cell, so a cross-environment handoff ("this
// conversation continues in staging") is an explicit export → import, not a
// copy of a database file: the archive carries the key, the acp session id, the
// replay preferences and the event-log pointer, and the import is fenced by the
// same lease version as any other write.
//
//   flotilla session export <sessionKey> --output <file> [--db <file>]
//   flotilla session import <file> --target-key <sessionKey> [--db <file>]
//   flotilla session events <flotillaSessionId> [--limit N] [--root <dir>]
//
// Key spellings accepted by <sessionKey> (see parseKeyArg): the JSON form, the
// readable `tenant/cell/driver|source|run|turn`, or the NUL-separated form.
export function flotillaUsage() {
  return [
    "usage: flotilla session <command> [options]",
    "",
    "  export <sessionKey> --output <file>   write a portable archive (JSON)",
    "  import <file> --target-key <sessionKey>  resume the archive under a key",
    "  events <flotillaSessionId> [--limit N] [--root <dir>]  tail the NDJSON log",
    "  prune [--older-than <days>] [--dry-run] [--db <file>]  drop old closed/interrupted sessions + event lines",
    "",
    "  --db <file>    session store (default: $FLOTILLA_DB)",
    "  --help         this text",
    "",
    "  sessionKey: {\"tenantId\":\"t\",\"cellId\":\"c\",\"taskAddress\":\"d|s|r|t\"}",
    "              or t/c/d|s|r|t  (or the NUL-separated form)",
  ].join("\n");
}

/** Accept the three spellings a human or a script actually types. */
export function parseKeyArg(text) {
  const raw = String(text ?? "").trim();
  if (!raw) throw new FlotillaStoreError("session key is required", { code: STORE_CODE.INVALID_KEY });
  if (raw.startsWith("{")) {
    let body = null;
    try {
      body = JSON.parse(raw);
    } catch (e) {
      throw new FlotillaStoreError(`session key JSON is invalid: ${e?.message || e}`, { code: STORE_CODE.INVALID_KEY });
    }
    return sessionKey(body ?? {});
  }
  if (raw.includes(SEGMENT_SPLITTER)) return parseSessionKey(raw);
  const parts = raw.split("/");
  if (parts.length === 3) return sessionKey({ tenantId: parts[0], cellId: parts[1], taskAddress: parts[2] });
  throw new FlotillaStoreError(
    `session key must be JSON {tenantId,cellId,taskAddress} or tenant/cell/driver|source|run|turn (got ${JSON.stringify(raw)})`,
    { code: STORE_CODE.INVALID_KEY },
  );
}

// The NUL separator parseSessionKey uses, spelled once for the CLI check.
const SEGMENT_SPLITTER = "\u0000";

function parseCliFlags(argv = []) {
  const flags = Object.create(null);
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = String(argv[i]);
    if (a === "--help" || a === "-h") {
      flags.help = true;
    } else if (a.startsWith("--")) {
      const name = a.slice(2);
      const next = argv[i + 1];
      if (next == null || String(next).startsWith("--")) {
        flags[name] = true;
      } else {
        flags[name] = String(next);
        i += 1;
      }
    } else {
      positional.push(a);
    }
  }
  return { flags, positional };
}

/** The CLI's store: explicit `--db`, else `$FLOTILLA_DB`; never a guessed path. */
export function openCliStore({ db = null, env = process.env, observe = null, log = null } = {}) {
  const file = db ?? env?.FLOTILLA_DB ?? null;
  if (!file) throw new FlotillaStoreError("no session store: pass --db <file> or set FLOTILLA_DB", { code: "FLOTILLA_DB_REQUIRED" });
  return createSqliteStore({ file, observe, log });
}

/**
 * Run the CLI. Returns the process exit code instead of exiting, so tests call
 * it in-process; the entry guard at the bottom of this file (or a bin) decides
 * the exit status.
 */
export async function runFlotillaCli(argv = [], { env = process.env, out = (s) => process.stdout.write(s), err = (s) => process.stderr.write(s), openStore = openCliStore } = {}) {
  const [verb, sub, ...rest] = argv;
  if (!verb || verb === "--help" || verb === "-h" || verb === "help") {
    out(`${flotillaUsage()}\n`);
    return 0;
  }
  if (verb !== "session") {
    err(`unknown command: ${verb}\n\n${flotillaUsage()}\n`);
    return 2;
  }
  const { flags, positional } = parseCliFlags(rest);
  if (flags.help) {
    out(`${flotillaUsage()}\n`);
    return 0;
  }
  if (!sub) {
    err(`session needs a command (export|import|events)\n\n${flotillaUsage()}\n`);
    return 2;
  }

  try {
    if (sub === "export") {
      const keyArg = positional[0];
      if (!keyArg) {
        err("session export needs <sessionKey>\n");
        return 2;
      }
      const key = parseKeyArg(keyArg);
      const store = openStore({ db: flags.db ?? null, env });
      try {
        const res = await exportSession(store, key);
        if (!res.ok) {
          out(`${JSON.stringify({ ok: false, command: "session export", code: res.code, error: res.error })}\n`);
          return 1;
        }
        const payload = `${JSON.stringify(res.archive, null, 2)}\n`;
        if (flags.output && flags.output !== true) {
          const file = resolve(String(flags.output));
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, payload);
          out(`${JSON.stringify({ ok: true, command: "session export", file, key: res.archive.key, sessionId: res.archive.record?.flotillaSessionId ?? null })}\n`);
        } else {
          out(payload);
        }
        return 0;
      } finally {
        store.close?.();
      }
    }

    if (sub === "import") {
      const file = positional[0];
      const target = typeof flags["target-key"] === "string" ? flags["target-key"] : null;
      if (!file || !target) {
        err("session import needs <file> --target-key <sessionKey>\n");
        return 2;
      }
      const body = readFileSync(resolve(file), "utf8");
      const key = parseKeyArg(target);
      const store = openStore({ db: flags.db ?? null, env });
      try {
        const res = await importSession(store, body, key);
        if (!res.ok) {
          out(`${JSON.stringify({ ok: false, command: "session import", code: res.code, error: res.error })}\n`);
          return 1;
        }
        out(`${JSON.stringify({
          ok: true,
          command: "session import",
          key: res.key,
          sessionId: res.record?.flotillaSessionId ?? null,
          acpSessionId: res.record?.acpSessionId ?? null,
          status: res.record?.status ?? null,
          resume: resumePlanFor(res.record),
        })}\n`);
        return 0;
      } finally {
        store.close?.();
      }
    }

    if (sub === "prune") {
      // 15.2's reader surface (constraint closed-loop-must-have-probe-and-reader):
      // the GC functions existed with zero production callers — a tool, not a
      // closed loop. Retention defaults match the env knobs the store documents.
      const days = flags["older-than"] && flags["older-than"] !== true ? Number(flags["older-than"])
        : Number(env.FLOTILLA_SESSION_RETENTION_DAYS ?? 30);
      const eventDays = Number(env.FLOTILLA_EVENT_RETENTION_DAYS ?? 14);
      if (!Number.isFinite(days) || days <= 0) {
        err(`session prune: --older-than must be a positive number of days (got ${JSON.stringify(flags["older-than"])})\n`);
        return 2;
      }
      const nowMs = Date.now();
      const threshold = nowMs - days * 24 * 3600 * 1000;
      const eventThreshold = nowMs - eventDays * 24 * 3600 * 1000;
      const dryRun = flags["dry-run"] === true;
      const root = flags.root && flags.root !== true ? resolve(String(flags.root)) : process.cwd();
      const store = openStore({ db: flags.db ?? null, env });
      try {
        const sessions = await store.pruneSessions({ olderThan: threshold, now: nowMs, dryRun });
        const events = pruneEvents({ olderThan: eventThreshold, now: nowMs, dryRun, root });
        out(`${JSON.stringify({ ok: true, command: "session prune", dryRun, sessions, events, olderThanDays: days, eventRetentionDays: eventDays })}\n`);
        return 0;
      } finally {
        store.close?.();
      }
    }

    if (sub === "events") {
      const id = positional[0];
      if (!id) {
        err("session events needs <flotillaSessionId>\n");
        return 2;
      }
      const limit = flags.limit && flags.limit !== true ? Number(flags.limit) : 20;
      const root = flags.root && flags.root !== true ? resolve(String(flags.root)) : process.cwd();
      const res = readSessionEvents(id, { root, dir: typeof flags.dir === "string" ? flags.dir : FLOTILLA_EVENT_DIR, limit });
      if (!res.ok) {
        err(`${res.code}: ${res.file ?? id}\n`);
        return 1;
      }
      // Raw lines: the output IS an NDJSON fragment, so `| jq` composes.
      for (const e of res.events) out(`${e.raw}\n`);
      if (res.truncatedStart) err(`(last ${res.events.length} of ${res.file})\n`);
      return 0;
    }

    err(`unknown session command: ${sub}\n\n${flotillaUsage()}\n`);
    return 2;
  } catch (e) {
    err(`${e?.code ?? "error"}: ${e?.message || e}\n`);
    return 2;
  }
}

// Entry guard: importing this module must never run the CLI (worker pool and
// contracts import it), but `node agent-runner/flotilla/index.mjs ...` must.
// Bundled into facet's dist/facet.js, import.meta.url ALSO equals argv[1] —
// without the self-name check the flotilla CLI hijacks every facet command
// (measured 2026-12-10 on windows-admin: `facet chat` printed flotilla usage).
// Only a main whose own file is flotilla's index.mjs self-executes.
const invokedAsScript = (() => {
  const argv1 = process.argv?.[1];
  if (!argv1) return false;
  try {
    const self = fileURLToPath(import.meta.url);
    if (!/[\\/]flotilla[\\/]index\.mjs$/.test(self)) return false;
    return import.meta.url === pathToFileURL(argv1).href;
  } catch {
    return false;
  }
})();

if (invokedAsScript) {
  runFlotillaCli(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (e) => {
      process.stderr.write(`${e?.stack || e}\n`);
      process.exitCode = 1;
    },
  );
}
