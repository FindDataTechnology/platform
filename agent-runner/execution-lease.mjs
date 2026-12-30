// ── execution lease: explicit per-execution lease, zombie reclaim, idempotent
//    delivery, rerun/resume distinction, event-sourced table ───────────────────
//
// Story `us-wxr-lease-semantics` (wanxing-runtime):
//
//   A1  a serving lease whose heartbeat stops → reclaim marks it expired and
//       attempt+1; other leases on the same runner are untouched;
//   A2  a repeated delivery of the same lease_id+attempt does NOT run a second
//       time — it returns the existing terminal state;
//   A3  rebuilding the lease table from the event stream is idempotent and
//       matches the online table's terminal states, with no duplicate/missing
//       entries.
//
// Story `us-wxr-lease-durability` (wanxing-runtime): with `eventLogPath` set,
// every emitted event is appended to a JSONL file as it happens and a new table
// constructed with the same file rebuilds the exact pre-restart state (a torn
// trailing line from a crash is ignored, never fatal). A restarted runner
// therefore still answers a repeated `lease_id+attempt` with the recorded
// terminal state instead of executing it again, and delivers the next attempt
// as rerun/resume.
//
// Why this is its own module and not flotilla/lease-binding.mjs: flotilla binds
// a SESSION to a lease (active/interrupted/resumed/closed). This module is the
// operator-facing EXECUTION lease ledger: it owns the heartbeat timeout clock,
// the reclaim counter, the delivery idempotency key (`lease_id#attempt`) and
// the durable event log the table can be rebuilt from. It does not touch the
// facet kernel ledger (task_claims) and does not spawn processes.
//
// Shape
// -----
// A lease row is keyed by `leaseId` and carries:
//
//   status    serving | expired | completed | failed | cancelled
//   attempt   starts at 1; reclaim sets it to old+1 (the next attempt to run)
//   mode      initial | rerun | resume (how the latest attempt started)
//   attempts  per-attempt records: state / checkpoint / result / error
//
// Every mutation is written as an append-only event first and then applied by
// ONE pure reducer (`applyLeaseEvent`). The online table and
// `rebuildLeaseTable(events)` share that reducer, so a rebuilt table equals
// the live table by construction — there is no second implementation to drift.
//
// Rerun vs resume
// ---------------
// Both start the attempt AFTER an expired attempt (`attempt+1`):
//   rerun   previous attempt left no checkpoint → the new attempt starts fresh
//   resume  previous attempt recorded a checkpoint → the new attempt receives
//           `resumeFrom` and continues from it
// A duplicate delivery (same lease_id+attempt) never reaches this branch: it
// returns the existing terminal state without executing.

import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

export const EXECUTION_LEASE_STATUSES = Object.freeze(["serving", "expired", "completed", "failed", "cancelled"]);
export const EXECUTION_LEASE_TERMINAL_STATUSES = Object.freeze(["completed", "failed", "cancelled"]);
export const EXECUTION_LEASE_MODES = Object.freeze(["initial", "rerun", "resume"]);
export const EXECUTION_LEASE_EVENT_TYPES = Object.freeze([
  "lease.acquired",
  "lease.heartbeat",
  "lease.expired",
  "lease.attempt_started",
  "lease.checkpoint",
  "lease.settled",
]);

export const DEFAULT_HEARTBEAT_TIMEOUT_MS = 30_000;

function normalizeTimeout(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_HEARTBEAT_TIMEOUT_MS;
}

/**
 * Snapshot a value into plain JSON-ish shape so the event log and the live
 * table cannot drift when a caller mutates its result/checkpoint afterwards.
 * Non-cloneable values collapse to null instead of throwing mid-lease.
 */
function cloneValue(value) {
  if (value === undefined || value === null) return null;
  try {
    return structuredClone(value);
  } catch {
    try {
      return JSON.parse(JSON.stringify(value));
    } catch {
      return null;
    }
  }
}

function deliveryKey(leaseId, attempt) {
  return `${leaseId}#${attempt}`;
}

function isTerminalStatus(status) {
  return EXECUTION_LEASE_TERMINAL_STATUSES.includes(status);
}

/**
 * Normalize an event stream for replay: drop non-objects, dedupe repeated
 * `seq` (first delivery wins — idempotent replay), and order by `seq` when the
 * stream carries sequence numbers. A stream without seqs keeps its given order.
 */
function normalizeLeaseEvents(events) {
  const list = Array.isArray(events) ? events : [];
  const seen = new Set();
  const entries = [];
  let allSeq = true;
  for (let i = 0; i < list.length; i += 1) {
    const ev = list[i];
    if (!ev || typeof ev !== "object") continue;
    const seq = Number.isInteger(ev.seq) && ev.seq > 0 ? ev.seq : null;
    if (seq === null) allSeq = false;
    if (seq !== null) {
      if (seen.has(seq)) continue;
      seen.add(seq);
    }
    entries.push({ seq: seq ?? i + 1, order: i, ev });
  }
  if (allSeq) entries.sort((a, b) => a.seq - b.seq);
  else entries.sort((a, b) => a.order - b.order);
  return entries.map((e) => e.ev);
}

/**
 * Read the append-only lease event log. A missing file is an empty log; a
 * malformed line (e.g. a torn trailing write from a crash mid-append) is
 * skipped so the valid prefix still rebuilds the table.
 */
function readLeaseEventFile(file) {
  let raw;
  try {
    raw = readFileSync(file, "utf8");
  } catch (e) {
    if (e?.code === "ENOENT") return [];
    throw e;
  }
  const events = [];
  for (const line of raw.split("\n")) {
    const text = line.trim();
    if (!text) continue;
    try {
      const ev = JSON.parse(text);
      if (ev && typeof ev === "object" && !Array.isArray(ev)) events.push(ev);
    } catch { /* torn tail or stray line: ignore, keep the valid prefix */ }
  }
  return events;
}

function appendLeaseEventFile(file, event) {
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(event)}\n`, "utf8");
}

function writeLeaseEventFile(file, events) {
  mkdirSync(path.dirname(file), { recursive: true });
  const body = events.map((ev) => JSON.stringify(ev)).join("\n") + (events.length ? "\n" : "");
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, body, "utf8");
  renameSync(tmp, file);
}

/**
 * The ONE reducer. Applies one lease event to `state.leases` (Map keyed by
 * leaseId). Every guard makes duplicate application a no-op, which is what
 * makes rebuild idempotent even when the same event slips in twice.
 */
export function applyLeaseEvent(state, event) {
  if (!state?.leases || !event || typeof event !== "object") return state;
  const { leases } = state;
  const leaseId = String(event.leaseId ?? "").trim();
  if (!leaseId) return state;
  const at = Number(event.at ?? 0);

  switch (event.type) {
    case "lease.acquired": {
      if (leases.has(leaseId)) return state;
      const attempt = Number.isInteger(event.attempt) && event.attempt >= 1 ? event.attempt : 1;
      const heartbeatTimeoutMs = normalizeTimeout(event.heartbeatTimeoutMs);
      leases.set(leaseId, {
        leaseId,
        runnerId: event.runnerId ?? null,
        status: "serving",
        attempt,
        mode: "initial",
        heartbeatTimeoutMs,
        createdAt: at,
        updatedAt: at,
        heartbeatAt: at,
        expiresAt: at + heartbeatTimeoutMs,
        expiredAt: null,
        terminalAt: null,
        outcome: null,
        attempts: [
          {
            attempt,
            mode: "initial",
            state: "serving",
            startedAt: at,
            settledAt: null,
            resumedFrom: null,
            checkpoint: null,
            checkpointAt: null,
            result: null,
            error: null,
          },
        ],
      });
      return state;
    }
    case "lease.heartbeat": {
      const lease = leases.get(leaseId);
      if (!lease || lease.status !== "serving") return state;
      const attempt = Number(event.attempt);
      if (Number.isInteger(attempt) && attempt !== lease.attempt) return state;
      lease.heartbeatAt = at;
      lease.expiresAt = at + lease.heartbeatTimeoutMs;
      lease.updatedAt = at;
      return state;
    }
    case "lease.expired": {
      const lease = leases.get(leaseId);
      if (!lease || lease.status !== "serving") return state;
      const previousAttempt = Number(event.previousAttempt);
      const nextAttempt = Number(event.attempt);
      if (previousAttempt !== lease.attempt) return state;
      if (!Number.isInteger(nextAttempt) || nextAttempt !== previousAttempt + 1) return state;
      const rec = lease.attempts.find((a) => a.attempt === previousAttempt);
      if (rec) {
        rec.state = "expired";
        rec.settledAt = at;
      }
      lease.status = "expired";
      lease.attempt = nextAttempt;
      lease.expiredAt = at;
      lease.updatedAt = at;
      return state;
    }
    case "lease.attempt_started": {
      const lease = leases.get(leaseId);
      if (!lease || lease.status !== "expired") return state;
      const attempt = Number(event.attempt);
      if (attempt !== lease.attempt) return state;
      const mode = event.mode === "resume" ? "resume" : "rerun";
      if (event.runnerId != null) lease.runnerId = event.runnerId;
      lease.status = "serving";
      lease.mode = mode;
      lease.heartbeatAt = at;
      lease.expiresAt = at + lease.heartbeatTimeoutMs;
      lease.expiredAt = null;
      lease.terminalAt = null;
      lease.outcome = null;
      lease.updatedAt = at;
      lease.attempts.push({
        attempt,
        mode,
        state: "serving",
        startedAt: at,
        settledAt: null,
        resumedFrom: cloneValue(event.resumedFrom),
        checkpoint: null,
        checkpointAt: null,
        result: null,
        error: null,
      });
      return state;
    }
    case "lease.checkpoint": {
      const lease = leases.get(leaseId);
      if (!lease || lease.status !== "serving") return state;
      const attempt = Number(event.attempt);
      if (attempt !== lease.attempt) return state;
      const rec = lease.attempts.find((a) => a.attempt === attempt);
      if (!rec) return state;
      rec.checkpoint = cloneValue(event.checkpoint);
      rec.checkpointAt = at;
      lease.updatedAt = at;
      return state;
    }
    case "lease.settled": {
      const lease = leases.get(leaseId);
      if (!lease || lease.status !== "serving") return state;
      const attempt = Number(event.attempt);
      if (attempt !== lease.attempt) return state;
      const terminal = String(event.state ?? "");
      if (!isTerminalStatus(terminal)) return state;
      const rec = lease.attempts.find((a) => a.attempt === attempt);
      if (rec) {
        rec.state = terminal;
        rec.settledAt = at;
        rec.result = cloneValue(event.result);
        rec.error = event.error == null ? null : String(event.error);
      }
      lease.status = terminal;
      lease.outcome = terminal;
      lease.terminalAt = at;
      lease.updatedAt = at;
      return state;
    }
    default:
      // Unknown event types are ignored, never guessed (forward compatible).
      return state;
  }
}

function exportLease(lease) {
  return {
    leaseId: lease.leaseId,
    runnerId: lease.runnerId,
    status: lease.status,
    attempt: lease.attempt,
    mode: lease.mode,
    heartbeatTimeoutMs: lease.heartbeatTimeoutMs,
    createdAt: lease.createdAt,
    updatedAt: lease.updatedAt,
    heartbeatAt: lease.heartbeatAt,
    expiresAt: lease.expiresAt,
    expiredAt: lease.expiredAt,
    terminalAt: lease.terminalAt,
    outcome: lease.outcome,
    attempts: lease.attempts
      .slice()
      .sort((a, b) => a.attempt - b.attempt)
      .map((a) => ({
        attempt: a.attempt,
        mode: a.mode,
        state: a.state,
        startedAt: a.startedAt,
        settledAt: a.settledAt,
        resumedFrom: cloneValue(a.resumedFrom),
        checkpoint: cloneValue(a.checkpoint),
        checkpointAt: a.checkpointAt,
        result: cloneValue(a.result),
        error: a.error,
      })),
  };
}

function exportLeaseState(state) {
  const leases = [...state.leases.values()]
    .map(exportLease)
    .sort((a, b) => (a.leaseId < b.leaseId ? -1 : a.leaseId > b.leaseId ? 1 : 0));
  return { leases };
}

/**
 * Rebuild the lease table from scratch from an event stream.
 * Pure & deterministic: same stream → same table; repeated/duplicate events
 * (same `seq`) are idempotent; reversed input is ordered by `seq` first.
 */
export function rebuildLeaseTable(events = []) {
  const normalized = normalizeLeaseEvents(events);
  const state = { leases: new Map() };
  for (const ev of normalized) applyLeaseEvent(state, ev);
  return exportLeaseState(state);
}

/**
 * Create the execution lease table for one runner.
 *
 * @param {object} opts
 * @param {string} [opts.runnerId]             default runner holding new leases
 * @param {number} [opts.heartbeatTimeoutMs]   default heartbeat timeout
 * @param {() => number} [opts.now]            injectable clock (tests)
 * @param {string|null} [opts.eventLogPath]    JSONL event log persisted across restarts
 */
export function createExecutionLeaseTable({
  runnerId = "runner",
  heartbeatTimeoutMs = DEFAULT_HEARTBEAT_TIMEOUT_MS,
  now = () => Date.now(),
  eventLogPath = null,
} = {}) {
  const defaultRunnerId = String(runnerId ?? "runner");
  const defaultTimeoutMs = normalizeTimeout(heartbeatTimeoutMs);
  const logPath = eventLogPath ? String(eventLogPath) : null;
  const initialEvents = logPath ? normalizeLeaseEvents(readLeaseEventFile(logPath)) : [];
  let log = initialEvents.map((ev) => cloneValue(ev));
  let nextSeq = log.reduce((max, ev) => Math.max(max, Number.isInteger(ev?.seq) ? ev.seq : 0), 0) + 1;
  let state = { leases: new Map() };
  for (const ev of log) applyLeaseEvent(state, ev);
  const deliveries = new Map(); // `${leaseId}#${attempt}` → { promise, outcome }

  function emit(type, payload) {
    const event = { seq: nextSeq, type, ...payload };
    nextSeq += 1;
    if (logPath) appendLeaseEventFile(logPath, event);
    log.push(event);
    applyLeaseEvent(state, event);
    return event;
  }

  function getLease(leaseId) {
    const lease = state.leases.get(String(leaseId ?? "").trim());
    return lease ? exportLease(lease) : null;
  }

  function acquire({
    leaseId,
    runnerId: holder = defaultRunnerId,
    attempt = 1,
    at = now(),
    heartbeatTimeoutMs: ttl = defaultTimeoutMs,
  } = {}) {
    const id = String(leaseId ?? "").trim();
    if (!id) return { ok: false, code: "invalid_lease_id", error: "leaseId is required" };
    const holderId = String(holder ?? "").trim();
    if (!holderId) return { ok: false, code: "invalid_runner", error: "runnerId is required" };
    const n = Number(attempt);
    if (!Number.isInteger(n) || n < 1) {
      return { ok: false, code: "invalid_attempt", error: "attempt must be a positive integer" };
    }
    const existing = state.leases.get(id);
    if (existing) {
      const view = exportLease(existing);
      if (existing.status === "serving" && existing.runnerId === holderId && existing.attempt === n) {
        return { ok: true, reused: true, lease: view };
      }
      return { ok: false, code: "lease_exists", lease: view };
    }
    emit("lease.acquired", {
      leaseId: id,
      runnerId: holderId,
      attempt: n,
      heartbeatTimeoutMs: normalizeTimeout(ttl),
      at: Number(at),
    });
    return { ok: true, reused: false, lease: getLease(id) };
  }

  function heartbeat({ leaseId, attempt = null, at = now() } = {}) {
    const lease = state.leases.get(String(leaseId ?? "").trim());
    if (!lease) return { ok: false, code: "lease_not_found" };
    if (lease.status === "expired") {
      return { ok: false, code: "lease_expired", status: lease.status, leaseAttempt: lease.attempt };
    }
    if (lease.status !== "serving") {
      return { ok: false, code: "lease_terminal", status: lease.status, outcome: lease.outcome };
    }
    if (attempt != null && Number(attempt) !== lease.attempt) {
      return {
        ok: false,
        code: Number(attempt) < lease.attempt ? "lease_expired" : "attempt_mismatch",
        attempt: Number(attempt),
        leaseAttempt: lease.attempt,
      };
    }
    const t = Number(at);
    emit("lease.heartbeat", { leaseId: lease.leaseId, attempt: lease.attempt, at: t });
    return { ok: true, lease: getLease(lease.leaseId), heartbeatAt: t };
  }

  function checkpoint({ leaseId, attempt = null, checkpoint: value, at = now() } = {}) {
    const lease = state.leases.get(String(leaseId ?? "").trim());
    if (!lease) return { ok: false, code: "lease_not_found" };
    if (lease.status === "expired") {
      return { ok: false, code: "lease_expired", status: lease.status, leaseAttempt: lease.attempt };
    }
    if (lease.status !== "serving") {
      return { ok: false, code: "lease_terminal", status: lease.status, outcome: lease.outcome };
    }
    if (attempt != null && Number(attempt) !== lease.attempt) {
      return {
        ok: false,
        code: Number(attempt) < lease.attempt ? "lease_expired" : "attempt_mismatch",
        attempt: Number(attempt),
        leaseAttempt: lease.attempt,
      };
    }
    if (value === undefined) {
      return { ok: false, code: "invalid_checkpoint", error: "checkpoint payload is required" };
    }
    const t = Number(at);
    emit("lease.checkpoint", {
      leaseId: lease.leaseId,
      attempt: lease.attempt,
      checkpoint: cloneValue(value),
      at: t,
    });
    return { ok: true, lease: getLease(lease.leaseId), checkpointAt: t };
  }

  function settle({
    leaseId,
    attempt = null,
    state: terminal = "completed",
    result = null,
    error = null,
    at = now(),
  } = {}) {
    const lease = state.leases.get(String(leaseId ?? "").trim());
    if (!lease) return { ok: false, code: "lease_not_found" };
    if (lease.status === "expired") {
      return { ok: false, code: "lease_expired", status: lease.status, leaseAttempt: lease.attempt };
    }
    if (lease.status !== "serving") {
      return { ok: false, code: "lease_terminal", status: lease.status, outcome: lease.outcome };
    }
    const n = attempt == null ? lease.attempt : Number(attempt);
    if (n !== lease.attempt) {
      return {
        ok: false,
        code: n < lease.attempt ? "lease_expired" : "attempt_mismatch",
        attempt: n,
        leaseAttempt: lease.attempt,
      };
    }
    if (!isTerminalStatus(terminal)) {
      return { ok: false, code: "invalid_state", state: terminal };
    }
    const t = Number(at);
    emit("lease.settled", {
      leaseId: lease.leaseId,
      attempt: n,
      state: terminal,
      result: terminal === "failed" ? null : cloneValue(result),
      error: error == null ? null : String(error),
      at: t,
    });
    return { ok: true, lease: getLease(lease.leaseId) };
  }

  /**
   * Reclaim stale serving leases. Only a lease whose heartbeat is STRICTLY
   * older than the timeout is expired; with `runnerId` set, only that runner's
   * leases are inspected — other runners' leases (and the same runner's fresh
   * leases) are untouched. Reclaim is idempotent: an already-expired lease is
   * no longer `serving` and is never incremented twice.
   */
  function reclaim({ runnerId: scopeRunner = null, heartbeatTimeoutMs: timeoutOverride = null, at = now() } = {}) {
    const t = Number(at);
    const scope = scopeRunner == null ? null : String(scopeRunner);
    const override = timeoutOverride == null ? null : normalizeTimeout(timeoutOverride);
    const ids = [...state.leases.keys()].sort();
    const reclaimed = [];
    for (const id of ids) {
      const lease = state.leases.get(id);
      if (!lease || lease.status !== "serving") continue;
      if (scope !== null && lease.runnerId !== scope) continue;
      const timeoutMs = override ?? lease.heartbeatTimeoutMs;
      if (!(t - lease.heartbeatAt > timeoutMs)) continue;
      const previousAttempt = lease.attempt;
      const nextAttempt = previousAttempt + 1;
      emit("lease.expired", {
        leaseId: lease.leaseId,
        runnerId: lease.runnerId,
        previousAttempt,
        attempt: nextAttempt,
        reason: "heartbeat_timeout",
        at: t,
      });
      reclaimed.push({
        leaseId: lease.leaseId,
        runnerId: lease.runnerId,
        previousAttempt,
        attempt: nextAttempt,
        heartbeatAt: lease.heartbeatAt,
        timedOutAfterMs: timeoutMs,
      });
    }
    return { ok: true, at: t, reclaimed };
  }

  /**
   * Execution-side delivery of `(lease_id, attempt)`.
   *
   * - First delivery runs `run(...)` once, settles the lease (completed /
   *   cancelled / failed) and records the terminal state under the delivery
   *   key.
   * - A second delivery of the SAME `lease_id+attempt` never calls `run`
   *   again — in-flight duplicates await the first promise, finished ones
   *   return the recorded terminal state (`duplicate: true, executed: false`).
   * - A delivery for the attempt AFTER reclaim (`attempt+1`) starts a new
   *   attempt: mode `resume` when the previous attempt checkpointed, else
   *   `rerun`.
   * - A delivery for an older attempt returns `lease_expired` (the attempt's
   *   terminal state), never a second execution.
   */
  async function deliver({ leaseId, attempt = 1, runnerId: executor = null, run, at = now() } = {}) {
    const id = String(leaseId ?? "").trim();
    const n = Number(attempt);
    if (!id) return { ok: false, code: "invalid_lease_id", executed: false, duplicate: false };
    if (!Number.isInteger(n) || n < 1) {
      return { ok: false, code: "invalid_attempt", executed: false, duplicate: false };
    }
    if (typeof run !== "function") {
      return { ok: false, code: "invalid_run", executed: false, duplicate: false };
    }

    const key = deliveryKey(id, n);
    let lease = state.leases.get(id);

    // A reclaimed attempt is dead: answer `expired` immediately instead of
    // waiting on the old execution's promise (a zombie process may never
    // resolve). This before anything else is also what makes a redelivery of
    // the expired attempt non-executing even if the first delivery is stuck.
    if (lease && n < lease.attempt) {
      const rec = lease.attempts.find((a) => a.attempt === n);
      return {
        ok: false,
        code: "lease_expired",
        state: "expired",
        leaseId: id,
        attempt: n,
        leaseAttempt: lease.attempt,
        mode: rec?.mode ?? null,
        executed: false,
        duplicate: true,
      };
    }

    const existing = deliveries.get(key);
    if (existing) {
      const outcome = existing.outcome ?? (await existing.promise);
      return { ...outcome, duplicate: true, executed: false };
    }

    const holder = executor == null ? null : String(executor);
    if (!lease) {
      if (n !== 1) {
        return { ok: false, code: "lease_not_found", leaseId: id, attempt: n, executed: false, duplicate: false };
      }
      const acquired = acquire({ leaseId: id, runnerId: holder ?? defaultRunnerId, attempt: 1, at });
      if (!acquired.ok) return { ...acquired, executed: false, duplicate: false };
      lease = state.leases.get(id);
    }

    let mode = lease.mode ?? "initial";
    let resumeFrom = null;

    if (lease.status === "serving" && lease.attempt === n) {
      if (holder && lease.runnerId && holder !== lease.runnerId) {
        return {
          ok: false,
          code: "not_holder",
          holder: lease.runnerId,
          leaseId: id,
          attempt: n,
          executed: false,
          duplicate: false,
        };
      }
      const rec = lease.attempts.find((a) => a.attempt === n);
      mode = rec?.mode ?? "initial";
    } else if (lease.status === "expired" && lease.attempt === n) {
      const prev = lease.attempts.find((a) => a.attempt === n - 1);
      resumeFrom = prev?.checkpoint ?? null;
      mode = resumeFrom != null ? "resume" : "rerun";
      emit("lease.attempt_started", {
        leaseId: id,
        attempt: n,
        mode,
        runnerId: holder ?? lease.runnerId,
        resumedFrom: cloneValue(resumeFrom),
        at: Number(at),
      });
      lease = state.leases.get(id);
    } else if (n > lease.attempt) {
      return {
        ok: false,
        code: "attempt_mismatch",
        leaseId: id,
        attempt: n,
        leaseAttempt: lease.attempt,
        executed: false,
        duplicate: false,
      };
    } else {
      // Lease is already terminal for this attempt (settled outside deliver, or
      // a durable delivery key from before this process started): return the
      // existing terminal state instead of executing again.
      const rec = lease.attempts.find((a) => a.attempt === n);
      if (n === lease.attempt) {
        return {
          ok: lease.status === "completed",
          code: "lease_terminal",
          state: lease.status,
          leaseId: id,
          attempt: n,
          mode: rec?.mode ?? lease.mode,
          executed: false,
          duplicate: true,
          result: rec?.result ?? null,
          ...(rec?.error != null ? { error: rec.error } : {}),
        };
      }
      return {
        ok: false,
        code: "lease_terminal",
        state: lease.status,
        leaseId: id,
        attempt: n,
        leaseAttempt: lease.attempt,
        executed: false,
        duplicate: true,
      };
    }

    const delivery = { promise: null, outcome: null };
    deliveries.set(key, delivery);
    const runAt = Number(at);
    const promise = (async () => {
      let outcome;
      try {
        const result = await run({
          leaseId: id,
          attempt: n,
          mode,
          resumeFrom: cloneValue(resumeFrom),
          runnerId: holder ?? lease.runnerId,
          at: runAt,
        });
        const cancelled = result?.cancelled === true;
        const terminal = cancelled ? "cancelled" : "completed";
        const settled = settle({ leaseId: id, attempt: n, state: terminal, result, at: now() });
        if (settled.ok) {
          outcome = {
            ok: true,
            leaseId: id,
            attempt: n,
            mode,
            state: terminal,
            executed: true,
            duplicate: false,
            result: cloneValue(result),
          };
        } else {
          outcome = {
            ok: false,
            leaseId: id,
            attempt: n,
            mode,
            state: "stale",
            code: settled.code,
            leaseStatus: settled.status ?? settled.lease?.status ?? null,
            executed: true,
            duplicate: false,
          };
        }
      } catch (e) {
        const error = e?.message || String(e);
        const settled = settle({ leaseId: id, attempt: n, state: "failed", error, at: now() });
        outcome = settled.ok
          ? {
              ok: false,
              leaseId: id,
              attempt: n,
              mode,
              state: "failed",
              executed: true,
              duplicate: false,
              error,
            }
          : {
              ok: false,
              leaseId: id,
              attempt: n,
              mode,
              state: "stale",
              code: settled.code,
              executed: true,
              duplicate: false,
              error,
            };
      }
      delivery.outcome = outcome;
      return outcome;
    })();
    delivery.promise = promise;
    return await promise;
  }

  function list({ runnerId: filter = null } = {}) {
    const { leases } = exportLeaseState(state);
    if (filter == null) return leases;
    const scope = String(filter);
    return leases.filter((l) => l.runnerId === scope);
  }

  function events() {
    return log.map((ev) => cloneValue(ev));
  }

  /** Replace the table from an event stream (idempotent, same reducer as rebuild). */
  function replay(stream = []) {
    const normalized = normalizeLeaseEvents(stream);
    const nextLog = normalized.map((ev) => cloneValue(ev));
    if (logPath) writeLeaseEventFile(logPath, nextLog);
    state = { leases: new Map() };
    log = nextLog;
    nextSeq = log.reduce((max, ev) => Math.max(max, Number.isInteger(ev.seq) ? ev.seq : 0), 0) + 1;
    for (const ev of log) applyLeaseEvent(state, ev);
    deliveries.clear();
    return exportLeaseState(state);
  }

  return {
    acquire,
    heartbeat,
    checkpoint,
    settle,
    reclaim,
    deliver,
    get: getLease,
    list,
    export: () => exportLeaseState(state),
    events,
    replay,
    get runnerId() {
      return defaultRunnerId;
    },
    get heartbeatTimeoutMs() {
      return defaultTimeoutMs;
    },
    get eventLogPath() {
      return logPath;
    },
  };
}