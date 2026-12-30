// ── Facet mobile dispatch — pure logic (openspec: facet-mobile-dispatch) ─────
//
// The three decisions the mobile control plane makes that must not live inside
// an HTTP handler, because each one is a promise the spec pins:
//
//   1. the dispatch idempotency key      (1.3 same (owner, pack) ⇒ same work)
//   2. the SSE replay cursor             (2.2 reconnect resumes by seq, no gap
//                                          hidden, no duplicate delivered)
//   3. the owner-only inbox caliber      (3.3 count == web badge: route=owner
//                                          AND state=open — never the deputy
//                                          total)
//
// Pure functions, no express, no fetch, no db: scripts/test-facet-mobile-
// dispatch.mjs drives every branch of them directly.

const DISPATCH_PREFIX = "facet-mobile-dispatch";

// 1.3 — Deterministic key for the same (owner, pack). A double-tapped
// dispatch derives the SAME key, so the run domain's service-write idempotency
// replays the first start instead of starting the fleet twice. The run
// domain's `/from-template` already dedupes by (owner, pack) on its own; this
// key only extends that promise to the `start` half.
export function dispatchIdempotencyKey({ ownerEmail, packId } = {}) {
  const owner = String(ownerEmail ?? "").trim().toLowerCase();
  const pack = String(packId ?? "").trim();
  if (!owner || !pack) return null;
  return `${DISPATCH_PREFIX}:${owner}:${pack}`;
}

// SSE cursors travel as EventSource's `Last-Event-ID` header (set automatically
// on reconnect) or as an explicit `?seq=` / `?lastEventId=` for clients that
// re-establish the stream themselves. One parser, so both doors agree.
export function parseLastEventId(raw) {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

// 2.2 — The replay window for one reconnect. `frames` is the bounded ring this
// proxy retained for (owner, pack); `lastSeq` is the monotonic counter that
// survives buffer truncation. Outcomes:
//   · no cursor           → live only (first subscription)
//   · cursor >= lastSeq   → live (nothing was produced while away)
//   · cursor inside ring  → replay frames.seq > cursor; no gap
//   · cursor older than the ring (or the ring is empty while seq advanced)
//                         → replay what remains AND report the gap, so the
//                           proxy never pretends a missing run of frames was
//                           delivered.
export function replayWindow({ frames = [], lastSeq = 0, lastEventId = null } = {}) {
  const cursor = parseLastEventId(lastEventId);
  const last = Number.isFinite(lastSeq) ? lastSeq : frames.length ? frames[frames.length - 1].seq : 0;
  if (cursor === null) return { mode: "live", cursor: null, lastSeq: last, frames: [], gap: false };
  if (cursor >= last) return { mode: "live", cursor, lastSeq: last, frames: [], gap: false };
  const firstRetained = frames.length ? frames[0].seq : null;
  const gap = firstRetained === null ? true : cursor + 1 < firstRetained;
  return {
    mode: gap ? "gap" : "replay",
    cursor,
    lastSeq: last,
    frames: frames.filter((rec) => rec.seq > cursor),
    gap,
  };
}

// 3.3 — The ONE caliber: the owner's queue is only the items routed to the
// owner (`route` absent on legacy rows reads owner) and still open. Deputy /
// triage rows belong to the deputy's own queue and MUST NOT inflate the
// badge the owner sees.
export function ownerOpenCaliber(rows = []) {
  const out = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== "object") continue;
    if ((row.state ?? "open") !== "open") continue;
    if ((row.route ?? "owner") !== "owner") continue;
    out.push(row);
  }
  return out;
}

export function ownerOpenCount(rows = []) {
  return ownerOpenCaliber(rows).length;
}

// "口径选择": when the run domain hands over its own authoritative count
// (`countOwnerOpenDecisions`), that number wins — it is what the web badge
// reads. Only when it is unavailable do we derive the count from rows, and the
// caller can see which source answered (`source`).
export function resolveOwnerOpenCount({ authoritative = null, rows = [] } = {}) {
  if (Number.isFinite(authoritative)) return { count: authoritative, source: "authoritative" };
  return { count: ownerOpenCount(rows), source: "derived" };
}

// 1.2 — Cast failures are statuses, not errors. Normalize the run-bridge
// answer so the route can map one shape onto HTTP without ever reporting a
// fake "dispatch accepted". `not installed here` is the run domain's own way
// of saying pack_missing; carry it under that name.
export function normalizeCastFailure(cast = {}) {
  const status = typeof cast.status === "string" ? cast.status : "unreachable";
  let code = typeof cast.code === "string" && cast.code ? cast.code : status;
  const error = typeof cast.error === "string" ? cast.error : null;
  if (status === "not-deployed" && error && /not installed here/i.test(error)) code = "pack_missing";
  // The run-bridge reports a rejected service credential as
  // {status:"unreachable", code:"unauthorized"}; the mobile plane keeps the
  // "unreachable" wrapper only for transport faults and names the authorization
  // failure as its own status, so the phone is never told "try again later"
  // for something that will keep failing until the deployment is fixed.
  if (status === "unreachable" && code === "unauthorized") return { status: "unauthorized", code: "unauthorized", error };
  return { status, code, error };
}

// HTTP mapping for the dispatch answer. 200 only for a fleet that is actually
// cast (and started when asked); everything else is a named failure the phone
// can render. pack_missing is a 404 ("there is no such team here"), while a
// deployable pack that failed to cast is a 409 (state conflict, retryable
// after the operator fixes the deployment).
export function dispatchHttpStatus({ status, code } = {}) {
  switch (status) {
    case "ok":
    case "linked":
      return 200;
    case "invalid":
      return 400;
    case "not-deployed":
      return code === "pack_missing" ? 404 : code === "params-invalid" ? 422 : 409;
    case "unauthorized":
      return 403;
    case "unconfigured":
      return 503;
    case "start-failed":
      return 502;
    default:
      return 502;
  }
}

// 4.1 — Only a terminal run frame triggers the inbox refresh that turns
// "the team finished" into "there is something waiting on you" over the SAME
// long connection. Matching here (not in the route) keeps the trigger a fact
// of the AG-UI lifecycle vocabulary the run domain already emits.
export function isRunTerminalFrame(frame) {
  return Boolean(frame && typeof frame === "object" && (frame.type === "RUN_FINISHED" || frame.type === "RUN_ERROR"));
}
