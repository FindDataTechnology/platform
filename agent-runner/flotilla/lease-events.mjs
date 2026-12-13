// ── lease events: work-claim-lease facts → the session state machine ────────
//
// Spec (`flotilla-session-layer`): "租约过期 ⇒ 会话 interrupted" and
// "host-B 接管 ⇒ 在新主机 resumed". The lease lane has two event surfaces
// today, both in this repo:
//
//   • lib/turn-claim-store.js::sweep() calls
//       emit({ kind: "lease.expired", turn_ref, source, run_id, turn_id, ... })
//   • server.js relays the same object over the websocket as
//       broadcast({ type: "fleet_claim", ...ev })
//
// Neither is an EventEmitter: one is a callback, one is a push. So this module
// accepts all the shapes a caller can have —
//
//   listener.asEmit()         the `emit` callback for createTurnClaimStore
//   listener.subscribe(bus)   bus.on(name, fn) / bus.addListener / bus.onAny
//   listener.handle(event)    one event, awaited, structured result
//
// It owns NO state and no SQL: every state transition goes through the lease
// binding from task 3.1, so the four-state machine has exactly one
// implementation. An event this lane does not know is a structured
// `unsupported_lease_event` — never a guessed transition.

import { sessionKey } from "./store.mjs";

/** Canonical state + the event names the lease lane uses for it. */
export const LEASE_EVENT_NAMES = Object.freeze({
  bound: Object.freeze(["bound", "lease.bound", "claim.claimed", "task.claimed"]),
  heartbeat: Object.freeze(["heartbeat", "lease.heartbeat", "claim.heartbeat"]),
  expired: Object.freeze(["expired", "lease.expired", "claim.expired"]),
  taken_over: Object.freeze(["taken_over", "lease.taken_over", "lease.takeover", "claim.taken_over"]),
  closed: Object.freeze(["closed", "lease.closed", "claim.closed", "task.settled"]),
});

export const LEASE_EVENT_KINDS = Object.freeze(Object.keys(LEASE_EVENT_NAMES));

const NAME_TO_KIND = new Map();
for (const [kind, names] of Object.entries(LEASE_EVENT_NAMES)) {
  for (const name of names) NAME_TO_KIND.set(name, kind);
}

/** `lease.expired` (or `fleet_claim`+kind, or a bare type) → canonical kind. */
export function leaseEventKindOf(event = {}) {
  const raw = String(event?.kind ?? event?.event ?? event?.name ?? "").trim().toLowerCase();
  if (raw) return NAME_TO_KIND.get(raw) ?? null;
  const type = String(event?.type ?? "").trim().toLowerCase();
  if (!type || type === "fleet_claim") return null;
  return NAME_TO_KIND.get(type) ?? null;
}

/** The four-segment address, from whichever spelling the emitter used. */
export function taskAddressOfEvent(event = {}) {
  const direct = event?.task_address ?? event?.taskAddress ?? event?.turn_ref ?? event?.turnRef ?? null;
  if (direct) return String(direct);
  const driver = event?.driver;
  const source = event?.source;
  const runId = event?.run_id ?? event?.runId;
  const turnId = event?.turn_id ?? event?.turnId;
  if (driver && source && runId && turnId) return [driver, source, runId, turnId].join("|");
  return null;
}

const CELL_SHAPE = /^cell:([0-9a-f]{8,})$/;

/**
 * Event → `(tenant, cell, task address)`. Identity precedence mirrors
 * `sessionIdentityFor` in index.mjs (explicit → env → the carrier in `source`
 * → "local"), so an event emitted by the turn-claim store — which carries only
 * `source` and `turn_ref` — keys the same session the worker pool opened.
 */
export function sessionKeyOfEvent(event = {}, { tenantId = null, cellId = null, env = process.env } = {}) {
  const taskAddress = taskAddressOfEvent(event);
  if (!taskAddress) {
    return {
      ok: false,
      code: "no_task_address",
      error: "lease event carries no four-segment address; refusing to key a session on a guess",
    };
  }
  const source = String(event?.source ?? "");
  const hex = CELL_SHAPE.exec(source)?.[1] ?? null;
  const carrier = source && (hex || source.startsWith("project:")) ? source : null;
  const tenant = String(event?.tenantId ?? event?.tenant_id ?? tenantId ?? env?.FLOTILLA_TENANT_ID ?? carrier ?? "local").trim();
  const cell = String(event?.cellId ?? event?.cell_id ?? cellId ?? env?.FLOTILLA_CELL_ID ?? hex ?? "local").trim();
  try {
    return { ok: true, key: sessionKey({ tenantId: tenant, cellId: cell, taskAddress }) };
  } catch (e) {
    return { ok: false, code: e?.code ?? "invalid_session_key", error: e?.message || String(e) };
  }
}

function leaseIdOf(event) {
  return event?.claimId ?? event?.claim_id ?? event?.leaseId ?? event?.lease_id ?? event?.holder?.claimId ?? null;
}

function leaseVersionOf(event) {
  const raw = event?.leaseVersion ?? event?.lease_version ?? event?.attempt ?? event?.claim?.attempt ?? event?.holder?.attempt;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : 0;
}

function hostOf(event) {
  return event?.host ?? event?.host_id ?? event?.newHost ?? event?.new_host ?? null;
}

/**
 * The claim's heartbeat, when the event carries one (task 14.5). `task_claims`
 * is the one owner of that clock; the session stores the SAME value instead of
 * taking its own observation time, so there is one write and two readers.
 * Absent → null, and the binding falls back to `now()` (legacy honesty, not a
 * fabricated claim timestamp).
 */
function heartbeatAtOf(event) {
  const raw = event?.heartbeat_at ?? event?.heartbeatAt ?? event?.claim_heartbeat_at ?? event?.claimHeartbeatAt;
  if (raw == null) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/**
 * Build the listener over an existing lease binding. `onError`/`log` only
 * report; a failed event must not take the process down (the sweeper that
 * emitted it has already written the lease fact — the session record heals on
 * the next event or the next `reapStale`).
 */
export function createLeaseEventListener({
  lease,
  tenantId = null,
  cellId = null,
  env = process.env,
  log = null,
  onError = null,
} = {}) {
  if (!lease?.onLeaseExpired || !lease?.onLeaseTakenOver || !lease?.onLeaseClosed) {
    throw new Error("createLeaseEventListener needs a lease binding (createLeaseBinding)");
  }

  function report(error, event) {
    if (onError) {
      try {
        onError(error, event);
        return;
      } catch { /* a broken error sink must not break the lane */ }
    }
    log?.warn?.(`[flotilla] lease event ${event?.kind ?? event?.type ?? "?"} failed: ${error?.message || error}`);
  }

  async function handle(event = {}) {
    const kind = leaseEventKindOf(event);
    if (!kind) {
      return {
        ok: false,
        code: "unsupported_lease_event",
        skipped: true,
        event: event?.kind ?? event?.type ?? null,
      };
    }
    const resolved = sessionKeyOfEvent(event, { tenantId, cellId, env });
    if (!resolved.ok) return { ...resolved, event: kind };

    const key = resolved.key;
    const leaseId = leaseIdOf(event);
    const leaseVersion = leaseVersionOf(event);
    let result;
    switch (kind) {
      case "bound":
        result = await lease.bindSessionToLease(key, { leaseId, leaseVersion, record: event.record ?? {} });
        break;
      case "heartbeat":
        result = await lease.heartbeat(key, { leaseId, leaseVersion, heartbeatAt: heartbeatAtOf(event) });
        break;
      case "expired":
        result = await lease.onLeaseExpired(key, { leaseId });
        break;
      case "taken_over":
        result = await lease.onLeaseTakenOver(key, { leaseId, leaseVersion, host: hostOf(event) });
        break;
      case "closed":
        result = await lease.onLeaseClosed(key, {
          leaseId,
          reason: event.reason ?? event.close_reason ?? "lease_closed",
        });
        break;
      default:
        return { ok: false, code: "unsupported_lease_event", skipped: true, event: kind };
    }
    return { ...result, event: kind, key };
  }

  const pending = new Set();

  /** Fire-and-forget, but returns the promise so a test can await one event. */
  function fire(event) {
    const p = handle(event)
      .catch((e) => {
        report(e, event);
        return { ok: false, code: "lease_event_failed", error: e?.message || String(e) };
      })
      .finally(() => pending.delete(p));
    pending.add(p);
    return p;
  }

  async function drain() {
    while (pending.size) await Promise.all([...pending]);
  }

  /**
   * Subscribe to an emitter-like bus. Registers every known lease event name
   * (plus `onAny` when the bus has one) and returns the unsubscribe function.
   */
  function subscribe(emitter) {
    if (!emitter) return () => {};
    if (typeof emitter.onAny === "function") {
      const handler = (event) => fire(event);
      emitter.onAny(handler);
      const offAny = emitter.offAny ?? emitter.removeListener ?? emitter.off ?? (() => {});
      return () => offAny.call(emitter, handler);
    }
    const on = typeof emitter.on === "function" ? emitter.on.bind(emitter)
      : typeof emitter.addListener === "function" ? emitter.addListener.bind(emitter)
        : null;
    if (!on) throw new Error("subscribe needs an emitter with on()/addListener()/onAny()");
    const off = typeof emitter.off === "function" ? emitter.off.bind(emitter)
      : typeof emitter.removeListener === "function" ? emitter.removeListener.bind(emitter)
        : () => {};
    const pairs = [];
    for (const name of NAME_TO_KIND.keys()) {
      // The bus NAME is authoritative when the payload does not carry `kind`:
      // an EventEmitter caller writes `bus.emit("lease.expired", {...})`.
      const handler = (event) => fire({ ...(event ?? {}), kind: event?.kind ?? name });
      on(name, handler);
      pairs.push([name, handler]);
    }
    return () => {
      for (const [name, handler] of pairs) off(name, handler);
    };
  }

  return { handle, fire, drain, subscribe, asEmit: () => fire };
}
