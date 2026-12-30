// ── Facet mobile dispatch plane (openspec: facet-mobile-dispatch) ────────────
//
// The phone's work mode calls THIS host and nothing else. This module is the
// thin control-plane surface over the run domain the facet already drives
// (`facet/run-bridge-client.js`): it never runs a turn, never talks to a cell
// directly, and adds no execution semantics of its own.
//
//   POST /api/facet/mobile/dispatch                派活（cast + optional start）
//   GET  /api/facet/mobile/stream?fleetId=&packId= 代理 AG-UI SSE（seq 回补）
//   GET  /api/facet/mobile/inbox                   待批收件面（owner-only 口径）
//   POST /api/facet/mobile/decisions/:id/:op       拍板（forward to answerDecision）
//
// Identity: every route resolves the caller through the SAME `resolveUser`
// the rest of the facet mounts (`facet/identity.js` forwarded-identity rule +
// `facet/pairing.js` withAppBearer app token). `x-facet-user` without the
// shared token is still anonymous — this module never widens that door.
//
// Push (4.1–4.4), spelled out because the honest boundary is the product:
//   · ONLINE: completion / pending-approval ride the SAME long connection the
//     phone already holds — the stream below forwards AG-UI frames, and a
//     terminal frame (RUN_FINISHED / RUN_ERROR) triggers one owner-inbox
//     refresh whose `INBOX_UPDATED` frame is written onto that stream.
//   · OFFLINE (app killed / process dead): there is NO system-level push. The
//     phone polls GET /api/facet/mobile/inbox on next launch. This module
//     MUST NOT claim otherwise; the inbox payload carries
//     `notifications.killProcess === false`.
//   · NOT WIRED, deliberately (4.4): Expo Push, FCM, ntfy and vendor
//     aggregators (个推/极光). FCM is unreachable in mainland China, ntfy's
//     background path still rides FCM, aggregators need third-party
//     credentials and put content through a third party. v1 refuses all of
//     them instead of shipping a green-looking push that cannot arrive.
//   · iOS APNs (4.3): the only system-level background channel that is
//     reachable in China, but it needs an Apple Developer account (the same
//     gate as iOS distribution). Reported as `apns: "not-configured"` until
//     that account exists; a device token would live in the device record
//     (0600, never logged), not here.
//
// Reconnect (2.2/2.3): the run domain's AG-UI relay carries no `id:`/seq of
// its own (fleet-bridge.js writes bare `data:` lines), so THIS proxy assigns a
// monotonic seq per (owner, pack) and stamps every forwarded frame `id: <seq>`.
// That is the only cursor available end-to-end: an EventSource reconnect sends
// `Last-Event-ID` automatically, the hub replays frames after it from its
// bounded ring, and frames the ring no longer holds are reported as a
// `replay-gap` event instead of being silently dropped. The upstream is kept
// open for a short grace window after the last phone detaches, so the gap
// frames of a quick drop still land in the ring. If the upstream dies
// mid-stream the route answers an `event: error` and closes IMMEDIATELY — it
// never waits out a timeout.

import express from "express";
import { validateSelections } from "./run-bridge-client.js";
import {
  dispatchHttpStatus,
  dispatchIdempotencyKey,
  isRunTerminalFrame,
  normalizeCastFailure,
  ownerOpenCaliber,
  replayWindow,
  resolveOwnerOpenCount,
} from "./mobile-dispatch-logic.js";

export const MOBILE_INBOX_ITEM_LIMIT = 100;
export const MOBILE_STREAM_BUFFER_LIMIT = 200;
export const MOBILE_STREAM_IDLE_GRACE_MS = 60_000;
export const MOBILE_STREAM_PING_MS = 15_000;
export const MOBILE_INBOX_REFRESH_DEBOUNCE_MS = 2_000;
const DISPATCH_INDEX_MAX = 500;

const ANSWER_OPS = ["approve", "reject", "reopen", "amend"];
const LOCAL_ANSWER_OPS = ["approve", "reject"];

const qstr = (v) => (typeof v === "string" ? v.trim() : Array.isArray(v) ? String(v[0] ?? "").trim() : "");

const NOTIFICATIONS = Object.freeze({
  // 4.1 — one long connection, no new push infrastructure.
  mode: "long-connection",
  online: "stream",
  // 4.2 — the only offline path, and it is a poll.
  offline: "poll-inbox",
  // 4.4 — refused on purpose (see the header). `disabled` is the honest value.
  externalPush: "disabled",
  externalPushReason:
    "Expo Push/FCM are unreachable in mainland China; ntfy's background path also rides FCM; vendor aggregators need third-party credentials — none are wired.",
  // 4.3 — the account prerequisite is not met yet, so no claim is made.
  apns: "not-configured",
  // Never claim a capability the product does not have.
  killProcess: false,
});

function rejectUnauthenticated(res) {
  return res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
}

function sendSse(res, event, data) {
  try {
    if (event) res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  } catch {
    /* client gone — the close handler owns cleanup */
  }
}

function errorFrame(err = {}) {
  const code = String(err.code ?? err.status ?? "upstream_error");
  const message =
    typeof err.message === "string"
      ? err.message
      : typeof err.error === "string"
        ? err.error
        : code === "upstream_closed"
          ? "run stream ended"
          : "run stream unavailable";
  return { type: "MOBILE_STREAM_ERROR", code, message, at: Date.now() };
}

// ── stream hub ───────────────────────────────────────────────────────────────
//
// One upstream AG-UI subscription per (owner, pack), shared by every phone
// attached to that run, with a bounded replay ring and a short idle grace. The
// hub owns no credentials and no execution: it only forwards frames the run
// domain already broadcast.
export function createMobileStreamHub({
  runClient,
  // The run domain only knows its own fleets. A deployment's facet-local
  // (organization-only) decisions still belong to the SAME owner badge, so the
  // pushed count asks this probe and adds it — otherwise the live badge would
  // disagree with GET /inbox on the very same queue.
  extraCount = null,
  bufferLimit = MOBILE_STREAM_BUFFER_LIMIT,
  idleGraceMs = MOBILE_STREAM_IDLE_GRACE_MS,
  inboxRefreshDebounceMs = MOBILE_INBOX_REFRESH_DEBOUNCE_MS,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (t) => clearTimeout(t),
  now = () => Date.now(),
} = {}) {
  const entries = new Map(); // key -> live entry
  const seqByKey = new Map(); // key -> last assigned seq (survives ring truncation)

  const keyOf = (ownerEmail, packId) => `${ownerEmail}\u0000${packId}`;

  function ensureEntry(ownerEmail, packId) {
    const key = keyOf(ownerEmail, packId);
    let entry = entries.get(key);
    if (entry) return entry;
    entry = {
      key,
      ownerEmail,
      packId,
      frames: [],
      subscribers: new Set(),
      started: false,
      closed: false,
      abort: null,
      graceTimer: null,
      lastInboxAt: 0,
    };
    entries.set(key, entry);
    return entry;
  }

  function pushFrame(entry, data) {
    if (entry.closed || !data || typeof data !== "object") return null;
    const seq = (seqByKey.get(entry.key) ?? 0) + 1;
    seqByKey.set(entry.key, seq);
    const rec = { seq, data, at: now() };
    entry.frames.push(rec);
    if (entry.frames.length > bufferLimit) entry.frames.splice(0, entry.frames.length - bufferLimit);
    for (const sub of entry.subscribers) {
      try {
        sub.onFrame(rec);
      } catch {
        /* one broken client must not kill the others */
      }
    }
    // 4.1 — a finished turn is the moment "there may be something waiting on
    // you" becomes true. Refresh the owner-only count and write it back onto
    // this same stream; the phone needs no second channel.
    if (isRunTerminalFrame(data)) refreshInbox(entry);
    return rec;
  }

  async function refreshInbox(entry) {
    if (entry.closed || typeof runClient?.ownerInbox !== "function") return;
    const at = now();
    if (at - entry.lastInboxAt < inboxRefreshDebounceMs) return;
    entry.lastInboxAt = at;
    let result = null;
    try {
      result = await runClient.ownerInbox({ ownerEmail: entry.ownerEmail });
    } catch {
      result = { status: "unreachable" };
    }
    if (entry.closed) return;
    if (result?.status !== "ok") {
      pushFrame(entry, { type: "INBOX_UNAVAILABLE", code: result?.code ?? result?.status ?? "unreachable", at: now() });
      return;
    }
    let extra = 0;
    if (typeof extraCount === "function") {
      try {
        const n = Number(extraCount(entry.ownerEmail));
        if (Number.isFinite(n)) extra = n;
      } catch {
        /* the local probe must not break the run stream */
      }
    }
    if (!Number.isFinite(result.count)) {
      pushFrame(entry, { type: "INBOX_UNAVAILABLE", code: "bad_payload", at: now() });
      return;
    }
    pushFrame(entry, {
      type: "INBOX_UPDATED",
      count: result.count + extra,
      itemIds: (Array.isArray(result.items) ? result.items : [])
        .map((item) => (typeof item?.itemRef === "string" ? item.itemRef : item?.id))
        .filter((id) => typeof id === "string")
        .slice(0, 20),
      at: now(),
    });
  }

  function fail(entry, err) {
    if (entry.closed) return;
    entry.closed = true;
    if (entry.graceTimer) {
      clearTimer(entry.graceTimer);
      entry.graceTimer = null;
    }
    try {
      entry.abort?.();
    } catch {
      /* ignore */
    }
    entries.delete(entry.key);
    const frame = errorFrame(err);
    for (const sub of [...entry.subscribers]) {
      try {
        sub.onEnd(frame);
      } catch {
        /* ignore */
      }
    }
    entry.subscribers.clear();
  }

  function startUpstream(entry) {
    if (entry.started || entry.closed || typeof runClient?.openStream !== "function") return;
    entry.started = true;
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    entry.abort = () => {
      try {
        ctrl?.abort();
      } catch {
        /* ignore */
      }
    };
    let inner = null;
    try {
      inner = runClient.openStream({
        ownerEmail: entry.ownerEmail,
        packId: entry.packId,
        signal: ctrl?.signal,
        onFrame: (frame) => pushFrame(entry, frame),
        onError: (e) => fail(entry, e ?? { code: "upstream_error" }),
      });
    } catch (e) {
      fail(entry, { code: "upstream_error", message: String(e?.message ?? e) });
      return;
    }
    // openStream resolves when the upstream body ends; that is either OUR
    // abort (grace close / fail) or the remote closing mid-stream. The former
    // is expected silence; the latter is a fast, honest failure — never a hang.
    Promise.resolve(inner)
      .then(() => {
        if (!entry.closed) fail(entry, { code: "upstream_closed", message: "run stream ended before the run finished" });
      })
      .catch((e) => {
        if (!entry.closed) fail(entry, { code: "upstream_error", message: String(e?.message ?? e) });
      });
  }

  function scheduleGrace(entry) {
    if (entry.closed || entry.graceTimer) return;
    entry.graceTimer = setTimer(() => {
      entry.graceTimer = null;
      if (entry.subscribers.size > 0) return;
      if (!entry.closed) {
        entry.closed = true;
        try {
          entry.abort?.();
        } catch {
          /* ignore */
        }
        entries.delete(entry.key);
      }
    }, idleGraceMs);
    entry.graceTimer?.unref?.();
  }

  // Attach one phone. Returns a handle whose `close()` detaches it; the
  // upstream stays alive for the grace window so a quick reconnect can replay
  // the frames it missed while detached.
  function subscribe({ ownerEmail, packId, lastEventId = null, onFrame, onEnd, onGap } = {}) {
    const entry = ensureEntry(ownerEmail, packId);
    if (entry.graceTimer) {
      clearTimer(entry.graceTimer);
      entry.graceTimer = null;
    }
    const window = replayWindow({
      frames: entry.frames,
      lastSeq: seqByKey.get(entry.key) ?? 0,
      lastEventId,
    });
    if (window.gap) {
      try {
        onGap?.({
          code: "replay_gap",
          cursor: window.cursor,
          lastSeq: window.lastSeq,
          retainedFrom: entry.frames.length ? entry.frames[0].seq : null,
        });
      } catch {
        /* ignore */
      }
    }
    for (const rec of window.frames) {
      try {
        onFrame?.(rec);
      } catch {
        /* ignore */
      }
    }
    const sub = { onFrame: (rec) => onFrame?.(rec), onEnd: (frame) => onEnd?.(frame) };
    entry.subscribers.add(sub);
    startUpstream(entry);
    let closed = false;
    return {
      close() {
        if (closed) return;
        closed = true;
        entry.subscribers.delete(sub);
        if (entry.subscribers.size === 0) scheduleGrace(entry);
      },
    };
  }

  function dispose() {
    for (const entry of [...entries.values()]) {
      entry.closed = true;
      if (entry.graceTimer) clearTimer(entry.graceTimer);
      try {
        entry.abort?.();
      } catch {
        /* ignore */
      }
    }
    entries.clear();
    seqByKey.clear();
  }

  return { subscribe, dispose };
}

// ── facet-local decisions (organization-only teams) ─────────────────────────
//
// A facet-authoritative team has no executor, so its decision rows are
// recorded verdicts, not run facts. They still belong in the owner's inbox —
// hiding them would make the phone disagree with the web face — but their
// consequence text says exactly that nothing executes.
function localOwnerOpenItems(db, ownerEmail) {
  const items = [];
  if (!db || typeof db.listFleets !== "function") return { count: 0, items };
  let count = 0;
  for (const fleet of db.listFleets({ ownerEmail })) {
    const rows = typeof db.listDecisions === "function" ? db.listDecisions({ fleetId: fleet.id, state: "open" }) : [];
    const open = ownerOpenCaliber(rows);
    count += open.length;
    if (!open.length) continue;
    const members = new Map((db.listMembers ? db.listMembers(fleet.id) : []).map((m) => [m.id, m]));
    for (const decision of open) {
      const memberTitle = typeof decision.memberId === "string" ? (members.get(decision.memberId)?.title ?? null) : null;
      items.push({
        source: "facet",
        state: "open",
        fleetId: fleet.id,
        fleetName: fleet.name,
        packId: fleet.sourcePackId ?? null,
        memberId: decision.memberId ?? null,
        memberTitle,
        itemRef: decision.id,
        title: decision.question,
        severity: decision.severity ?? "normal",
        options: Array.isArray(decision.options) ? decision.options : [],
        submittedAt: decision.submittedAt ?? null,
        consequence: "批准后：本域只记录裁定（该团队没有执行方），不会驱动任何执行。",
        actions: [
          {
            op: "approve",
            label: "批准",
            endpoint: `/api/facet/mobile/decisions/${encodeURIComponent(decision.id)}/approve`,
            method: "POST",
            bodyShape: { fleetId: "string", choice: "string", note: "string?" },
            safe: false,
          },
          {
            op: "reject",
            label: "驳回",
            endpoint: `/api/facet/mobile/decisions/${encodeURIComponent(decision.id)}/reject`,
            method: "POST",
            bodyShape: { fleetId: "string", choice: "string?", note: "string?" },
            safe: false,
          },
        ],
      });
    }
  }
  return { count, items };
}

const bySubmittedDesc = (a, b) => (b.submittedAt ?? 0) - (a.submittedAt ?? 0);

/**
 * Mount the mobile dispatch plane.
 *
 * @param {import("express").Express} app
 * @param {object} opts
 * @param {(req: any) => ({email: string, groups?: string[]} | null)} opts.resolveUser
 * @param {object|null} [opts.fleetDb]   facet fleet store (organization-only rows)
 * @param {object} opts.runClient        facet/run-bridge-client.js instance
 * @param {object|null} [opts.registry]  pack registry (existence/visibility gate)
 * @param {string[]} [opts.adminGroups]
 * @param {object} [opts.streamHub]      test seam (createMobileStreamHub default)
 */
export function registerMobileDispatchRoutes(
  app,
  { resolveUser, fleetDb = null, runClient = null, registry = null, adminGroups = [], streamHub = null } = {},
) {
  if (typeof resolveUser !== "function") throw new Error("registerMobileDispatchRoutes needs resolveUser");
  const db = fleetDb;
  const hub = streamHub ?? createMobileStreamHub({
    runClient,
    extraCount: (ownerEmail) => localOwnerOpenItems(db, ownerEmail).count,
  });
  // run-domain fleetId → the (owner, pack) that minted it. Process-local by
  // design: the phone normally re-enters the stream with the URL dispatch just
  // handed it (fleetId + packId); this index only lets a fleetId-only
  // reconnect resolve without a persisted table (openspec: no new tables). A
  // cold process falls back to probing the owner's own linked fleets.
  const dispatchIndex = new Map();
  const isAdmin = (user) => adminGroups.some((g) => (user?.groups ?? []).includes(g));

  // "Is a run domain wired at all". Method presence is checked per route so a
  // partially-faked client in tests cannot silently read as configured.
  const runConfigured = () => Boolean(runClient) && runClient.configured !== false;

  function rememberDispatch(fleetId, entry) {
    dispatchIndex.delete(fleetId);
    dispatchIndex.set(fleetId, entry);
    if (dispatchIndex.size > DISPATCH_INDEX_MAX) dispatchIndex.delete(dispatchIndex.keys().next().value);
  }

  // The facet is the supply domain: a pack it does not know cannot be
  // installed in any run domain. Answering pack_missing HERE (before the
  // cell call) is the honest 1.2 failure, and private/unlisted packs keep the
  // same not-found posture `/from-pack` already uses.
  function gatePack(user, packId) {
    if (!registry || typeof registry.packRowPublic !== "function") return { ok: true };
    let pack = null;
    try {
      pack = registry.packRowPublic(packId);
    } catch (e) {
      return { ok: false, status: "unreachable", code: "registry_read_failed", error: String(e?.message ?? e) };
    }
    if (!pack) return { ok: false, status: "not-deployed", code: "pack_missing", error: `pack '${packId}' not found` };
    if (typeof registry.visibleTo === "function" && !registry.visibleTo(pack, user, { admin: isAdmin(user) })) {
      return { ok: false, status: "not-deployed", code: "pack_missing", error: `pack '${packId}' not found` };
    }
    if (pack.unlisted && pack.author_email !== user.email && !isAdmin(user)) {
      return { ok: false, status: "not-deployed", code: "pack_missing", error: `pack '${packId}' not found` };
    }
    return { ok: true };
  }

  // ── 1.1 / 1.2 / 1.3 — dispatch ───────────────────────────────────────────
  app.post("/api/facet/mobile/dispatch", express.json(), async (req, res) => {
    const user = resolveUser(req);
    if (!user) return rejectUnauthenticated(res);
    const packId = qstr(req.body?.packId);
    if (!packId) return res.status(400).json({ v: 1, status: "invalid", code: "pack_missing", error: "packId is required" });

    const gate = gatePack(user, packId);
    if (!gate.ok) {
      return res.status(dispatchHttpStatus(gate)).json({ v: 1, status: gate.status, code: gate.code, error: gate.error ?? null, packId });
    }
    if (!runClient || typeof runClient.castFromTemplate !== "function") {
      return res.status(503).json({ v: 1, status: "unconfigured", code: "run_domain_unconfigured" });
    }

    const params =
      req.body?.params && typeof req.body.params === "object" && !Array.isArray(req.body.params) ? req.body.params : null;
    const versionRaw = req.body?.version;
    const version = versionRaw === undefined || versionRaw === null || versionRaw === "" ? null : Number(versionRaw);
    const wantStart = req.body?.start !== false;

    // Both statuses below are the run domain's answer, carried back verbatim:
    // "linked" is the only case that may report work; everything else names
    // why nothing was dispatched (1.2 — never a fake accepted).
    const cast = await runClient.castFromTemplate({
      ownerEmail: user.email,
      packId,
      params,
      version: Number.isFinite(version) ? version : null,
    });
    if (cast?.status !== "linked" || !cast.fleetId) {
      const failure = normalizeCastFailure(cast ?? {});
      if (failure.status === "unconfigured") {
        return res.status(503).json({ v: 1, status: "unconfigured", code: "run_domain_unconfigured", packId });
      }
      return res.status(dispatchHttpStatus(failure)).json({
        v: 1,
        status: failure.status,
        code: failure.code,
        error: failure.error,
        packId,
      });
    }

    const fleetId = String(cast.fleetId);
    rememberDispatch(fleetId, { ownerEmail: user.email, packId, at: Date.now() });
    const streamUrl = `/api/facet/mobile/stream?fleetId=${encodeURIComponent(fleetId)}&packId=${encodeURIComponent(packId)}`;

    if (wantStart) {
      const start = await runClient.setState({
        ownerEmail: user.email,
        packId,
        state: "active",
        // 1.3 — the same (owner, pack) derives the same key, so a repeated
        // dispatch replays the first start instead of starting twice.
        idempotencyKey: dispatchIdempotencyKey({ ownerEmail: user.email, packId }),
      });
      if (start?.status !== "ok") {
        const status = start?.status === "unconfigured" ? "unconfigured" : "start-failed";
        return res.status(dispatchHttpStatus({ status, code: start?.code })).json({
          v: 1,
          status,
          code: start?.code ?? start?.status ?? "start_failed",
          error: start?.error ?? null,
          fleetId,
          streamUrl,
          started: false,
        });
      }
    }

    res.json({ v: 1, status: "ok", fleetId, streamUrl, packId, started: Boolean(wantStart) });
  });

  // ── 2.x — AG-UI SSE proxy with seq replay ────────────────────────────────
  async function resolveStreamTarget({ user, fleetId, packId }) {
    if (!runConfigured() || typeof runClient.fetchRun !== "function") {
      return { ok: false, httpStatus: 503, status: "unconfigured", code: "run_domain_unconfigured" };
    }
    if (!fleetId && !packId) return { ok: false, httpStatus: 400, status: "invalid", code: "fleet_or_pack_required" };
    if (packId) {
      const run = await runClient.fetchRun({ ownerEmail: user.email, packId });
      if (run?.status === "no_run_domain_fleet") {
        return { ok: false, httpStatus: 404, status: "not-deployed", code: "no_run_domain_fleet" };
      }
      if (run?.status === "unconfigured") {
        return { ok: false, httpStatus: 503, status: "unconfigured", code: "run_domain_unconfigured" };
      }
      if (run?.status !== "ok") {
        return { ok: false, httpStatus: 502, status: "unreachable", code: run?.code ?? run?.status ?? "unreachable" };
      }
      // The id is the phone's handle; never let it attach to a different
      // fleet than the one it was handed.
      if (fleetId && run.fleetId && run.fleetId !== fleetId) {
        return { ok: false, httpStatus: 404, status: "not-deployed", code: "fleet_mismatch" };
      }
      return { ok: true, ownerEmail: user.email, packId, fleetId: run.fleetId ?? fleetId };
    }
    // fleetId-only: the dispatch index first (same process), then the owner's
    // own linked facet teams. Bounded — an unreachable run domain ends the
    // scan immediately instead of walking every fleet.
    const remembered = dispatchIndex.get(fleetId);
    if (remembered && remembered.ownerEmail === user.email) {
      return { ok: true, ownerEmail: user.email, packId: remembered.packId, fleetId };
    }
    const candidates = (typeof db?.listFleets === "function" ? db.listFleets({ ownerEmail: user.email }) : [])
      .filter((fleet) => typeof fleet?.sourcePackId === "string" && fleet.sourcePackId)
      .slice(0, 10);
    for (const fleet of candidates) {
      const run = await runClient.fetchRun({ ownerEmail: user.email, packId: fleet.sourcePackId });
      if (run?.status === "ok" && run.fleetId === fleetId) {
        return { ok: true, ownerEmail: user.email, packId: fleet.sourcePackId, fleetId };
      }
      if (run?.status !== "ok" && run?.status !== "no_run_domain_fleet") {
        return { ok: false, httpStatus: 502, status: "unreachable", code: run?.code ?? run?.status ?? "unreachable" };
      }
    }
    return { ok: false, httpStatus: 404, status: "not-deployed", code: "no_run_domain_fleet" };
  }

  app.get("/api/facet/mobile/stream", async (req, res) => {
    const user = resolveUser(req);
    if (!user) return rejectUnauthenticated(res);
    const fleetId = qstr(req.query?.fleetId);
    const packId = qstr(req.query?.packId);
    const lastEventId = req.headers?.["last-event-id"] ?? req.query?.lastEventId ?? req.query?.seq ?? null;

    const target = await resolveStreamTarget({ user, fleetId, packId });
    if (!target.ok) {
      return res.status(target.httpStatus).json({ v: 1, status: target.status, code: target.code });
    }

    res.set({
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders?.();
    // A short retry hint makes EventSource reconnect (and send Last-Event-ID)
    // without the client inventing its own backoff.
    res.write("retry: 3000\n\n");
    const ping = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch {
        /* ignore */
      }
    }, MOBILE_STREAM_PING_MS);
    ping.unref?.();

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearInterval(ping);
      try {
        res.end();
      } catch {
        /* ignore */
      }
    };

    const sub = hub.subscribe({
      ownerEmail: target.ownerEmail,
      packId: target.packId,
      lastEventId,
      onGap: (gap) => sendSse(res, "replay-gap", gap),
      onFrame: (rec) => {
        try {
          res.write(`id: ${rec.seq}\ndata: ${JSON.stringify(rec.data)}\n\n`);
        } catch {
          /* ignore */
        }
      },
      // 2.3 — upstream ended mid-stream: tell the phone NOW and close. Waiting
      // for an upstream timeout would be a 30s hang that looks like a stall.
      onEnd: (frame) => {
        sendSse(res, "error", frame);
        finish();
      },
    });

    const close = () => {
      sub.close();
      finish();
    };
    req.on("close", close);
    req.on("aborted", close);
  });

  // ── 3.x — inbox (owner-only caliber) ─────────────────────────────────────
  app.get("/api/facet/mobile/inbox", async (req, res) => {
    const user = resolveUser(req);
    if (!user) return rejectUnauthenticated(res);
    const local = localOwnerOpenItems(db, user.email);

    let run = { status: "unconfigured" };
    if (runConfigured() && typeof runClient.ownerInbox === "function") {
      try {
        run = await runClient.ownerInbox({ ownerEmail: user.email });
      } catch {
        run = { status: "unreachable" };
      }
    }

    const runOk = run?.status === "ok";
    const runItems = runOk ? ownerOpenCaliber(Array.isArray(run.items) ? run.items : []) : [];
    const caliber = resolveOwnerOpenCount({ authoritative: runOk ? run.count : null, rows: runItems });
    // The web badge is only answerable when the run domain answered. A number
    // that silently shrank because a whole source was unreadable would be the
    // one lie this surface must not tell, so count goes null instead.
    const count = runOk ? caliber.count + local.count : null;
    const items = [...runItems, ...local.items].sort(bySubmittedDesc);
    const omitted = Math.max(0, items.length - MOBILE_INBOX_ITEM_LIMIT);

    res.set("Cache-Control", "no-store");
    res.json({
      v: 1,
      count,
      countKnown: runOk,
      localCount: local.count,
      items: items.slice(0, MOBILE_INBOX_ITEM_LIMIT),
      omitted,
      caliber: caliber.source,
      sources: { runDomain: run?.status ?? "unconfigured", local: "ok" },
      notifications: NOTIFICATIONS,
      sampledAt: Date.now(),
    });
  });

  // ── 3.2 — answer (forward to the one existing lane) ──────────────────────
  app.post("/api/facet/mobile/decisions/:decisionId/:op", express.json(), async (req, res) => {
    const user = resolveUser(req);
    if (!user) return rejectUnauthenticated(res);
    const decisionId = qstr(req.params?.decisionId);
    const op = qstr(req.params?.op);
    if (!decisionId) return res.status(400).json({ v: 1, status: "invalid", code: "decision_missing" });
    if (!ANSWER_OPS.includes(op)) {
      return res.status(400).json({ v: 1, status: "invalid", code: "op_not_allowed", allowed: ANSWER_OPS });
    }
    const sel = validateSelections(req.body?.selections);
    if (!sel.ok) return res.status(400).json({ v: 1, status: "invalid", code: "selections_invalid", error: sel.error });

    const packId = qstr(req.body?.packId);
    const fleetId = qstr(req.body?.fleetId);
    const idempotencyKey = req.headers?.["x-facet-idempotency-key"] || req.body?.idempotencyKey || null;

    if (packId) {
      if (!runConfigured() || typeof runClient.answerDecision !== "function") {
        return res.status(503).json({ v: 1, status: "unconfigured", code: "run_domain_unconfigured" });
      }
      const r = await runClient.answerDecision({
        ownerEmail: user.email,
        packId,
        decisionId,
        op,
        choice: req.body?.choice,
        note: req.body?.note,
        selections: sel.selections,
        idempotencyKey,
      });
      if (r?.status === "ok") {
        return res.json({ v: 1, status: "ok", forwarded: true, idempotent: r.idempotent === true, decision: r.decision ?? null });
      }
      if (r?.status === "no_run_domain_fleet") {
        return res.status(404).json({ v: 1, status: "not-deployed", code: "no_run_domain_fleet" });
      }
      if (r?.status === "unconfigured") {
        return res.status(503).json({ v: 1, status: "unconfigured", code: "run_domain_unconfigured" });
      }
      if (r?.status === "error") {
        return res.status(r.httpStatus === 400 ? 400 : 502).json({ v: 1, status: "error", code: r.code ?? "run_domain_rejected", error: r.error ?? null });
      }
      return res.status(502).json({ v: 1, status: "unreachable", code: r?.code ?? r?.status ?? "unreachable" });
    }

    // Facet-local lane: an organization-only team's recorded verdict. It has
    // no executor, so only approve/reject exist; reopen/amend are run-domain
    // state transitions and are refused here rather than faked.
    if (fleetId) {
      if (!db || typeof db.getFleet !== "function") {
        return res.status(503).json({ v: 1, status: "unconfigured", code: "fleet_store_unavailable" });
      }
      const fleet = db.getFleet(fleetId);
      if (!fleet || fleet.ownerEmail !== user.email) {
        return res.status(404).json({ v: 1, status: "not-deployed", code: "no_fleet" });
      }
      const item = db.getDecision(decisionId);
      if (!item || item.fleetId !== fleet.id) {
        return res.status(404).json({ v: 1, status: "not-deployed", code: "no_decision" });
      }
      if (!LOCAL_ANSWER_OPS.includes(op)) {
        return res.status(400).json({ v: 1, status: "invalid", code: "op_not_allowed_local", allowed: LOCAL_ANSWER_OPS });
      }
      const choice =
        typeof req.body?.choice === "string" && req.body.choice
          ? req.body.choice
          : op === "reject"
            ? "reject"
            : "";
      if (!choice) return res.status(400).json({ v: 1, status: "invalid", code: "choice_required" });
      const answered = db.answerDecision(item.id, {
        choice,
        note: typeof req.body?.note === "string" ? req.body.note : null,
        by: user.email,
      });
      if (!answered) return res.status(409).json({ v: 1, status: "conflict", code: "already_answered" });
      return res.json({ v: 1, status: "ok", forwarded: false, decision: answered });
    }

    return res.status(400).json({ v: 1, status: "invalid", code: "packId_or_fleetId_required" });
  });

  return { hub };
}
