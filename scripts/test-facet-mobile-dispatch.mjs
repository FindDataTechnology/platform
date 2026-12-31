#!/usr/bin/env node
// ── Facet mobile dispatch tests (openspec: facet-mobile-dispatch) ─────────────
//
// Pins the promises the change makes, at the three seams that can silently
// lie:
//
//   1.x  dispatch: cast → optional start → {fleetId, streamUrl}; not-deployed /
//        pack_missing / unauthorized / unreachable passed through verbatim;
//        repeated (owner, pack) derives the SAME idempotency key.
//   2.x  stream: seq-stamped SSE frames, Last-Event-ID replay without
//        duplicates, and a mid-stream upstream death reported in ~1s (never a
//        hang waiting out a timeout).
//   3.x  inbox: owner-only caliber (route=owner AND open — deputy rows never
//        inflate the badge), and the count equals the run domain's own
//        `countOwnerOpenDecisions`.
//   5.1  identity: a forwarded-identity header without the shared token is
//        still anonymous on every mobile route.
//   5.2  device records are written owner-only (0600).
//
//   node --test scripts/test-facet-mobile-dispatch.mjs

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { createResolveUser } from "../facet/identity.js";
import {
  createMobileStreamHub,
  registerMobileDispatchRoutes,
} from "../facet/mobile-dispatch-routes.js";
import {
  dispatchHttpStatus,
  dispatchIdempotencyKey,
  isRunTerminalFrame,
  normalizeCastFailure,
  ownerOpenCaliber,
  ownerOpenCount,
  parseLastEventId,
  replayWindow,
  resolveOwnerOpenCount,
} from "../facet/mobile-dispatch-logic.js";
import { createRunBridgeClient } from "../facet/run-bridge-client.js";
import { createFleetBridgeRoutes, buildOwnerDecisionsInbox } from "../server/routes/fleet-bridge.js";
import {
  createFleetDatabase as createRunDb,
  setFleetDatabase,
} from "../server/routes/fleets-db.js";
import { createFleetDatabase as createFacetDb } from "../facet/fleets-db.js";
import { createMpBindings } from "../gateway/mp-bindings.js";
import { AUTH_EXEMPT_SERVICE } from "../server/auth.js";
import { FLEET_SERVICE_PATH_RE } from "../gateway/fleet-service-door.js";

const tmpRoot = mkdtempSync(path.join(tmpdir(), "facet-mobile-dispatch-"));
after(() => rmSync(tmpRoot, { recursive: true, force: true }));

const TOKEN = "mobile-dispatch-test-token";
const OWNER = "owner@x";

// The only seam: Logto's cookie becomes a test header (mirrors
// scripts/test-facet-fleets.mjs). Everything downstream is production code.
const headerIdentity = (req) => {
  const email = req.headers["x-test-user"];
  return typeof email === "string" && email ? { email, groups: [] } : null;
};

async function mount({ runClient = null, fleetDb = null, registry = null, resolveUser = null, hub = null } = {}) {
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  registerMobileDispatchRoutes(app, {
    resolveUser: resolveUser ?? headerIdentity,
    fleetDb,
    runClient,
    registry,
    streamHub: hub,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => server.close(r)),
  };
}

async function call(url, { method = "GET", body, headers = {} } = {}) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* SSE or empty body */
  }
  return { status: res.status, body: json };
}

const as = (email = OWNER) => ({ "x-test-user": email });

// Controllable run-domain double: records calls, lets the test push frames or
// kill the upstream at a chosen moment. One shape for every route exercised.
function fakeRun({ mode = "live" } = {}) {
  const state = {
    mode,
    casts: [],
    starts: [],
    answers: [],
    runs: [],
    emits: [],
    openCalls: 0,
    aborts: 0,
    cast: { status: "linked", fleetId: "flt_run" },
    start: { status: "ok", state: "active" },
    run: { status: "ok", fleetId: "flt_run" },
    inbox: { status: "ok", count: 0, items: [] },
    answer: null,
  };
  const client = {
    configured: true,
    async castFromTemplate(args) {
      state.casts.push(args);
      return state.cast;
    },
    async setState(args) {
      state.starts.push(args);
      return state.start;
    },
    async fetchRun(args) {
      state.runs.push(args);
      return state.run;
    },
    openStream(opts) {
      state.openCalls += 1;
      state.emits.push(opts.onFrame);
      state.fail = opts.onError;
      return new Promise((resolve) => {
        const finish = () => {
          state.aborts += 1;
          resolve();
        };
        opts.signal?.addEventListener("abort", finish, { once: true });
        state.resolveUpstream = finish;
      });
    },
    async ownerInbox() {
      const r = state.inbox;
      if (typeof r === "function") return r();
      return r;
    },
    async answerDecision(args) {
      state.answers.push(args);
      return state.answer ?? { status: "ok", decision: { id: args.decisionId } };
    },
  };
  const emit = (frame) => {
    for (const fn of state.emits) fn(frame);
  };
  return { client, state, emit };
}

async function waitFor(pred, ms = 800) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  return false;
}

// Read an SSE response until `until(text)` says stop or the budget runs out.
async function readSse(url, { headers = {}, budgetMs = 1200, until = () => false } = {}) {
  const ctrl = new AbortController();
  const t0 = Date.now();
  const timer = setTimeout(() => ctrl.abort(), budgetMs);
  let res;
  try {
    res = await fetch(url, { headers, signal: ctrl.signal });
  } catch (e) {
    clearTimeout(timer);
    return { status: 0, text: "", error: String(e?.message ?? e), ms: Date.now() - t0 };
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let text = "";
  try {
    while (Date.now() - t0 < budgetMs) {
      const { done, value } = await reader.read();
      if (done) break;
      text += dec.decode(value, { stream: true });
      if (until(text)) break;
    }
  } catch {
    /* aborted by the budget */
  }
  clearTimeout(timer);
  try {
    ctrl.abort();
  } catch {
    /* ignore */
  }
  return { status: res.status, text, ms: Date.now() - t0 };
}

// ── pure logic ───────────────────────────────────────────────────────────────

test("1.3 same (owner, pack) derives one idempotency key; casing/whitespace do not fork it", () => {
  const a = dispatchIdempotencyKey({ ownerEmail: "Owner@X", packId: " pack-1 " });
  const b = dispatchIdempotencyKey({ ownerEmail: "owner@x", packId: "pack-1" });
  assert.equal(a, b);
  assert.match(a, /^facet-mobile-dispatch:owner@x:pack-1$/);
  assert.notEqual(a, dispatchIdempotencyKey({ ownerEmail: "owner@x", packId: "pack-2" }));
  assert.notEqual(a, dispatchIdempotencyKey({ ownerEmail: "other@x", packId: "pack-1" }));
  assert.equal(dispatchIdempotencyKey({ ownerEmail: "", packId: "pack-1" }), null);
  assert.equal(dispatchIdempotencyKey({}), null);
});

test("2.2 replay cursor: live / replay / gap / ahead are distinguished, never silently merged", () => {
  const frames = [
    { seq: 1, data: { type: "A" } },
    { seq: 2, data: { type: "B" } },
    { seq: 3, data: { type: "C" } },
  ];
  // First subscription: no cursor.
  assert.deepEqual(replayWindow({ frames, lastSeq: 3 }), { mode: "live", cursor: null, lastSeq: 3, frames: [], gap: false });
  // Reconnect mid-stream: replay strictly after the cursor.
  const replay = replayWindow({ frames, lastSeq: 5, lastEventId: "1" });
  assert.equal(replay.mode, "replay");
  assert.equal(replay.gap, false);
  assert.deepEqual(replay.frames.map((f) => f.seq), [2, 3]);
  // Cursor at/after the newest frame: nothing to replay.
  assert.equal(replayWindow({ frames, lastSeq: 3, lastEventId: "3" }).mode, "live");
  // Cursor older than the retained ring: replay what remains AND admit the gap.
  const gap = replayWindow({ frames: frames.slice(1), lastSeq: 3, lastEventId: 0 });
  assert.equal(gap.mode, "gap");
  assert.equal(gap.gap, true);
  assert.deepEqual(gap.frames.map((f) => f.seq), [2, 3]);
  // Ring reset while seq advanced: everything is gone — still a gap.
  assert.equal(replayWindow({ frames: [], lastSeq: 9, lastEventId: 4 }).gap, true);
  // EventSource sends the header as a string; invalid values are "no cursor".
  assert.equal(parseLastEventId("7"), 7);
  assert.equal(parseLastEventId(""), null);
  assert.equal(parseLastEventId("abc"), null);
  assert.equal(parseLastEventId(undefined), null);
});

test("3.3 owner-only caliber: deputy/triage rows and resolved rows never inflate the badge", () => {
  const rows = [
    { id: "o1", state: "open", route: "owner" },
    { id: "o2", state: "open" }, // legacy row: absent route reads owner
    { id: "d1", state: "open", route: "deputy" },
    { id: "t1", state: "open", route: "triage" },
    { id: "r1", state: "approved", route: "owner" },
    { id: "x1", state: "expired", route: "owner" },
  ];
  assert.deepEqual(ownerOpenCaliber(rows).map((r) => r.id), ["o1", "o2"]);
  assert.equal(ownerOpenCount(rows), 2);
  // The authoritative run-domain count wins when the door provides it.
  assert.deepEqual(resolveOwnerOpenCount({ authoritative: 26, rows }), { count: 26, source: "authoritative" });
  assert.deepEqual(resolveOwnerOpenCount({ rows }), { count: 2, source: "derived" });
});

test("1.2 cast failures map to honest statuses; 'not installed here' becomes pack_missing", () => {
  assert.deepEqual(normalizeCastFailure({ status: "not-deployed", code: "http_400", error: "pack 'p' is not installed here" }), {
    status: "not-deployed",
    code: "pack_missing",
    error: "pack 'p' is not installed here",
  });
  assert.equal(dispatchHttpStatus({ status: "ok" }), 200);
  assert.equal(dispatchHttpStatus({ status: "not-deployed", code: "pack_missing" }), 404);
  assert.equal(dispatchHttpStatus({ status: "not-deployed", code: "http_400" }), 409);
  assert.equal(dispatchHttpStatus({ status: "unauthorized" }), 403);
  assert.equal(dispatchHttpStatus({ status: "unreachable" }), 502);
  assert.equal(dispatchHttpStatus({ status: "unconfigured" }), 503);
  assert.equal(isRunTerminalFrame({ type: "RUN_FINISHED" }), true);
  assert.equal(isRunTerminalFrame({ type: "RUN_STARTED" }), false);
});

// ── 1.1 / 1.2 / 1.3 dispatch route ───────────────────────────────────────────

test("1.1 dispatch cast → start → {fleetId, streamUrl}; the phone never touches a cell", async () => {
  const fake = fakeRun();
  const ctx = await mount({ runClient: fake.client });
  try {
    const r = await call(`${ctx.base}/api/facet/mobile/dispatch`, {
      method: "POST",
      headers: as(),
      body: { packId: "pack-1", params: { topic: "财报" }, version: 2, start: true },
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.status, "ok");
    assert.equal(r.body.fleetId, "flt_run");
    assert.equal(r.body.started, true);
    assert.match(r.body.streamUrl, /^\/api\/facet\/mobile\/stream\?fleetId=flt_run&packId=pack-1$/);
    assert.equal(fake.state.casts.length, 1);
    assert.equal(fake.state.casts[0].ownerEmail, OWNER);
    assert.equal(fake.state.casts[0].packId, "pack-1");
    assert.deepEqual(fake.state.casts[0].params, { topic: "财报" });
    assert.equal(fake.state.casts[0].version, 2);
    assert.equal(fake.state.starts.length, 1);
    assert.equal(fake.state.starts[0].state, "active");
    // 1.3 — a repeated dispatch resolves the same fleet and derives the same key.
    const again = await call(`${ctx.base}/api/facet/mobile/dispatch`, {
      method: "POST",
      headers: as(),
      body: { packId: "pack-1" },
    });
    assert.equal(again.status, 200);
    assert.equal(again.body.fleetId, r.body.fleetId);
    assert.equal(
      fake.state.starts[1].idempotencyKey,
      dispatchIdempotencyKey({ ownerEmail: OWNER, packId: "pack-1" }),
    );
    assert.equal(fake.state.starts[0].idempotencyKey, fake.state.starts[1].idempotencyKey);
  } finally {
    await ctx.close();
  }
});

test("1.1b start:false casts without starting; an unstarted fleet still reports fleetId", async () => {
  const fake = fakeRun();
  const ctx = await mount({ runClient: fake.client });
  try {
    const r = await call(`${ctx.base}/api/facet/mobile/dispatch`, {
      method: "POST",
      headers: as(),
      body: { packId: "pack-1", start: false },
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.started, false);
    assert.equal(fake.state.starts.length, 0);
  } finally {
    await ctx.close();
  }
});

test("1.2 pack_missing at the market gate: 404, nothing cast, no fake success", async () => {
  const fake = fakeRun();
  const registry = { packRowPublic: () => null };
  const ctx = await mount({ runClient: fake.client, registry });
  try {
    const r = await call(`${ctx.base}/api/facet/mobile/dispatch`, {
      method: "POST",
      headers: as(),
      body: { packId: "ghost" },
    });
    assert.equal(r.status, 404);
    assert.equal(r.body.status, "not-deployed");
    assert.equal(r.body.code, "pack_missing");
    assert.equal(fake.state.casts.length, 0, "a pack the market does not know is never cast");
  } finally {
    await ctx.close();
  }
});

test("1.2 not-deployed / unauthorized / unreachable pass through verbatim", async () => {
  const fake = fakeRun();
  const ctx = await mount({ runClient: fake.client });
  try {
    fake.state.cast = { status: "not-deployed", code: "http_422", error: "invalid fleet template" };
    let r = await call(`${ctx.base}/api/facet/mobile/dispatch`, { method: "POST", headers: as(), body: { packId: "pack-1" } });
    assert.equal(r.status, 409);
    assert.equal(r.body.status, "not-deployed");
    assert.equal(r.body.code, "http_422");

    fake.state.cast = { status: "not-deployed", code: "http_400", error: "pack 'pack-1' is not installed here" };
    r = await call(`${ctx.base}/api/facet/mobile/dispatch`, { method: "POST", headers: as(), body: { packId: "pack-1" } });
    assert.equal(r.status, 404);
    assert.equal(r.body.code, "pack_missing");

    fake.state.cast = { status: "unreachable", code: "unauthorized" };
    r = await call(`${ctx.base}/api/facet/mobile/dispatch`, { method: "POST", headers: as(), body: { packId: "pack-1" } });
    assert.equal(r.status, 403);
    assert.equal(r.body.status, "unauthorized");
    assert.equal(r.body.code, "unauthorized");

    fake.state.cast = { status: "unreachable", code: "timeout" };
    r = await call(`${ctx.base}/api/facet/mobile/dispatch`, { method: "POST", headers: as(), body: { packId: "pack-1" } });
    assert.equal(r.status, 502);
    assert.equal(r.body.status, "unreachable");
    assert.equal(fake.state.starts.length, 0, "no fleet ⇒ no start is attempted");
  } finally {
    await ctx.close();
  }
});

test("1.1c start failure is reported as start-failed with the fleet id — never 'running'", async () => {
  const fake = fakeRun();
  fake.state.start = { status: "error", httpStatus: 502, error: "reconcile failed" };
  const ctx = await mount({ runClient: fake.client });
  try {
    const r = await call(`${ctx.base}/api/facet/mobile/dispatch`, { method: "POST", headers: as(), body: { packId: "pack-1" } });
    assert.equal(r.status, 502);
    assert.equal(r.body.status, "start-failed");
    assert.equal(r.body.started, false);
    assert.equal(r.body.fleetId, "flt_run");
    assert.equal(r.body.error, "reconcile failed");
  } finally {
    await ctx.close();
  }
});

// ── 2.x stream ───────────────────────────────────────────────────────────────

test("2.1 stream proxies AG-UI frames with monotonic ids; fleetId-only resolves via the dispatch", async () => {
  const fake = fakeRun();
  const ctx = await mount({ runClient: fake.client });
  try {
    const dispatch = await call(`${ctx.base}/api/facet/mobile/dispatch`, {
      method: "POST",
      headers: as(),
      body: { packId: "pack-1", start: false },
    });
    const url = `${ctx.base}${dispatch.body.streamUrl}`;
    const reading = readSse(url.replace(/\?.*/, `?fleetId=flt_run`), { headers: as(), budgetMs: 400, until: (t) => t.includes('"type":"STEP"') });
    const opened = await waitFor(() => fake.state.openCalls === 1);
    assert.equal(opened, true, "the upstream subscription starts");
    fake.emit({ type: "RUN_STARTED", runId: "run-1" });
    fake.emit({ type: "STEP", step: 1 });
    const r = await reading;
    assert.match(r.text, /id: 1\ndata: \{"type":"RUN_STARTED"/);
    assert.match(r.text, /id: 2\ndata: \{"type":"STEP"/);
  } finally {
    await ctx.close();
  }
});

test("2.2 Last-Event-ID replay: no duplicates, no silent loss; a gap is named", async () => {
  const fake = fakeRun();
  const ctx = await mount({ runClient: fake.client });
  try {
    const url = `${ctx.base}/api/facet/mobile/stream?packId=pack-1&fleetId=flt_run`;
    const first = readSse(url, { headers: as(), budgetMs: 500, until: (t) => t.includes("id: 2") });
    assert.equal(await waitFor(() => fake.state.openCalls === 1), true);
    fake.emit({ type: "RUN_STARTED" });
    fake.emit({ type: "STEP" });
    const r1 = await first;
    assert.match(r1.text, /id: 1\n/);
    assert.match(r1.text, /id: 2\n/);

    // Reconnect at seq 2: nothing from the ring is re-sent.
    const second = readSse(url, { headers: { ...as(), "Last-Event-ID": "2" }, budgetMs: 300 });
    await new Promise((r) => setTimeout(r, 120));
    fake.emit({ type: "STEP", step: 3 });
    const r2 = await second;
    assert.doesNotMatch(r2.text, /id: 1\n/);
    assert.doesNotMatch(r2.text, /id: 2\n/);
    assert.match(r2.text, /id: 3\ndata: \{"type":"STEP","step":3\}/);

    // Reconnect at seq 0: both retained frames come back, once.
    const third = readSse(url, { headers: { ...as(), "Last-Event-ID": "0" }, budgetMs: 400, until: (t) => t.includes("id: 3") });
    const r3 = await third;
    assert.equal((r3.text.match(/id: 1\n/g) ?? []).length, 1);
    assert.equal((r3.text.match(/id: 2\n/g) ?? []).length, 1);
    assert.equal((r3.text.match(/id: 3\n/g) ?? []).length, 1);
  } finally {
    await ctx.close();
  }
});

test("2.3 upstream dies mid-stream → the proxy reports an error inside ~1s (no 30s hang)", async () => {
  const fake = fakeRun({ mode: "resolve" });
  const ctx = await mount({ runClient: fake.client });
  try {
    const url = `${ctx.base}/api/facet/mobile/stream?packId=pack-1`;
    const reading = readSse(url, { headers: as(), budgetMs: 1200, until: (t) => t.includes("event: error") });
    assert.equal(await waitFor(() => fake.state.openCalls === 1), true, "upstream subscribed");
    fake.emit({ type: "RUN_STARTED" });
    // The upstream body ends without a terminal AG-UI frame.
    fake.state.resolveUpstream?.();
    const r = await reading;
    assert.match(r.text, /event: error\ndata: \{[^\n]*"code":"upstream_closed"/);
    assert.ok(r.ms < 1000, `error must arrive fast, got ${r.ms}ms`);
  } finally {
    await ctx.close();
  }
});

test("2.3b upstream reports its own failure → same fast, honest error path", async () => {
  const fake = fakeRun();
  const ctx = await mount({ runClient: fake.client });
  try {
    const url = `${ctx.base}/api/facet/mobile/stream?packId=pack-1`;
    const reading = readSse(url, { headers: as(), budgetMs: 1200, until: (t) => t.includes("event: error") });
    assert.equal(await waitFor(() => fake.state.openCalls === 1), true);
    fake.state.fail({ status: "unreachable", httpStatus: 401 });
    const r = await reading;
    assert.match(r.text, /"code":"unreachable"/);
    assert.ok(r.ms < 1000, `error must arrive fast, got ${r.ms}ms`);
  } finally {
    await ctx.close();
  }
});

test("2.1b a stream for a fleet the (owner, pack) does not resolve is refused, not attached", async () => {
  const fake = fakeRun();
  fake.state.run = { status: "ok", fleetId: "flt_other" };
  const ctx = await mount({ runClient: fake.client });
  try {
    const r = await call(`${ctx.base}/api/facet/mobile/stream?packId=pack-1&fleetId=flt_run`, { headers: as() });
    assert.equal(r.status, 404);
    assert.equal(r.body.code, "fleet_mismatch");
    assert.equal(fake.state.openCalls, 0, "a mismatched id never opens an upstream");
  } finally {
    await ctx.close();
  }
});

test("4.1 a terminal run frame pushes INBOX_UPDATED over the SAME stream", async () => {
  const fake = fakeRun();
  fake.state.inbox = { status: "ok", count: 2, items: [{ itemRef: "d1" }, { itemRef: "d2" }] };
  const ctx = await mount({ runClient: fake.client });
  try {
    const url = `${ctx.base}/api/facet/mobile/stream?packId=pack-1`;
    const reading = readSse(url, { headers: as(), budgetMs: 800, until: (t) => t.includes('"type":"INBOX_UPDATED"') });
    assert.equal(await waitFor(() => fake.state.openCalls === 1), true);
    fake.emit({ type: "RUN_FINISHED", runId: "run-1" });
    const r = await reading;
    assert.match(r.text, /id: 1\ndata: \{"type":"RUN_FINISHED"/);
    assert.match(r.text, /"type":"INBOX_UPDATED","count":2/);
    assert.match(r.text, /"itemIds":\["d1","d2"\]/);
  } finally {
    await ctx.close();
  }
});

test("4.1b the pushed count equals the inbox badge — facet-local open items included", async () => {
  const db = await facetDbWithDecision();
  const fake = fakeRun();
  fake.state.inbox = { status: "ok", count: 2, items: [] };
  const ctx = await mount({ runClient: fake.client, fleetDb: db });
  try {
    const url = `${ctx.base}/api/facet/mobile/stream?packId=pack-1`;
    const reading = readSse(url, { headers: as(), budgetMs: 800, until: (t) => t.includes('"type":"INBOX_UPDATED"') });
    assert.equal(await waitFor(() => fake.state.openCalls === 1), true);
    fake.emit({ type: "RUN_FINISHED" });
    const r = await reading;
    // 2 run-domain owner-open + 1 facet-local open = the same 3 GET /inbox says.
    assert.match(r.text, /"type":"INBOX_UPDATED","count":3/);
  } finally {
    db.close();
    await ctx.close();
  }
});

// ── 3.x inbox + answer ───────────────────────────────────────────────────────

async function facetDbWithDecision() {
  const db = createFacetDb({ file: path.join(mkdtempSync(path.join(tmpRoot, "facet-")), "fleets.db") });
  const fleet = db.createFleet({ id: "flt_local", name: "本地队", ownerEmail: OWNER, state: "paused", origin: "facet" });
  db.createDecision({ id: "fd_open", fleetId: fleet.id, question: "要不要发？" });
  db.createDecision({ id: "fd_second", fleetId: fleet.id, question: "再发一次？" });
  db.answerDecision("fd_second", { choice: "yes" });
  return db;
}

test("3.1/3.3 inbox merges run + local open items; count is the owner-only badge (deputy excluded)", async () => {
  const db = await facetDbWithDecision();
  const fake = fakeRun();
  fake.state.inbox = {
    status: "ok",
    count: 2,
    items: [
      { itemRef: "d_owner", state: "open", route: "owner", submittedAt: 10, title: "run q", source: "run" },
      { itemRef: "d_deputy", state: "open", route: "deputy", submittedAt: 11, title: "deputy q", source: "run" },
    ],
  };
  const ctx = await mount({ runClient: fake.client, fleetDb: db });
  try {
    const r = await call(`${ctx.base}/api/facet/mobile/inbox`, { headers: as() });
    assert.equal(r.status, 200);
    assert.equal(r.body.countKnown, true);
    // 2 authoritative owner-open in the run domain + 1 local open = 3.
    assert.equal(r.body.count, 3);
    assert.equal(r.body.localCount, 1);
    assert.equal(r.body.caliber, "authoritative");
    assert.equal(r.body.items.length, 2, "one run owner item + one local item; the deputy row is filtered");
    assert.ok(r.body.items.every((i) => i.state === "open"));
    assert.ok(!r.body.items.some((i) => i.itemRef === "d_deputy"), "deputy rows never reach the owner badge");
    assert.ok(r.body.items.some((i) => i.itemRef === "d_owner"));
    assert.equal(r.body.sources.runDomain, "ok");
    // 4.2/4.4 — the capability declaration is explicit and honest.
    assert.equal(r.body.notifications.externalPush, "disabled");
    assert.equal(r.body.notifications.killProcess, false);
    assert.equal(r.body.notifications.apns, "not-configured");
  } finally {
    db.close();
    await ctx.close();
  }
});

test("4.2 offline/inbox unreadable: count is null, not a shrunken '0' — degradation is named", async () => {
  const db = await facetDbWithDecision();
  const fake = fakeRun();
  fake.state.inbox = { status: "unreachable", code: "http_503" };
  const ctx = await mount({ runClient: fake.client, fleetDb: db });
  try {
    const r = await call(`${ctx.base}/api/facet/mobile/inbox`, { headers: as() });
    assert.equal(r.status, 200);
    assert.equal(r.body.count, null);
    assert.equal(r.body.countKnown, false);
    assert.equal(r.body.localCount, 1);
    assert.equal(r.body.sources.runDomain, "unreachable");
  } finally {
    db.close();
    await ctx.close();
  }
});

test("3.2 answer forwards to the run domain's answerDecision with the parcel intact", async () => {
  const fake = fakeRun();
  const ctx = await mount({ runClient: fake.client });
  try {
    const r = await call(`${ctx.base}/api/facet/mobile/decisions/d_owner/approve`, {
      method: "POST",
      headers: { ...as(), "x-facet-idempotency-key": "k1" },
      body: { packId: "pack-1", choice: "yes", note: "ok", selections: [{ quote: "原文" }] },
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.forwarded, true);
    assert.equal(fake.state.answers.length, 1);
    const a = fake.state.answers[0];
    assert.equal(a.ownerEmail, OWNER);
    assert.equal(a.packId, "pack-1");
    assert.equal(a.decisionId, "d_owner");
    assert.equal(a.op, "approve");
    assert.equal(a.choice, "yes");
    assert.equal(a.note, "ok");
    assert.equal(a.idempotencyKey, "k1");
    assert.deepEqual(a.selections, [{ quote: "原文", comment: "" }]);

    const bad = await call(`${ctx.base}/api/facet/mobile/decisions/d_owner/explode`, {
      method: "POST",
      headers: as(),
      body: { packId: "pack-1" },
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, "op_not_allowed");
  } finally {
    await ctx.close();
  }
});

test("3.2 local organization-only team: approve records a verdict; reopen is refused, not faked", async () => {
  const db = await facetDbWithDecision();
  const fake = fakeRun();
  const ctx = await mount({ runClient: fake.client, fleetDb: db });
  try {
    const ok = await call(`${ctx.base}/api/facet/mobile/decisions/fd_open/approve`, {
      method: "POST",
      headers: as(),
      body: { fleetId: "flt_local", choice: "yes", note: "locally noted" },
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.forwarded, false);
    assert.equal(db.getDecision("fd_open").state, "resolved");

    const again = await call(`${ctx.base}/api/facet/mobile/decisions/fd_open/approve`, {
      method: "POST",
      headers: as(),
      body: { fleetId: "flt_local", choice: "yes" },
    });
    assert.equal(again.status, 409);

    const reopen = await call(`${ctx.base}/api/facet/mobile/decisions/fd_open/reopen`, {
      method: "POST",
      headers: as(),
      body: { fleetId: "flt_local" },
    });
    assert.equal(reopen.status, 400);
    assert.equal(reopen.body.code, "op_not_allowed_local");

    const missing = await call(`${ctx.base}/api/facet/mobile/decisions/fd_open/approve`, {
      method: "POST",
      headers: as(),
      body: {},
    });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.code, "packId_or_fleetId_required");
  } finally {
    db.close();
    await ctx.close();
  }
});

// ── 5.1 identity discipline ──────────────────────────────────────────────────

test("5.1 no identity → 401 on every mobile route", async () => {
  const fake = fakeRun();
  const ctx = await mount({ runClient: fake.client, resolveUser: () => null });
  try {
    for (const [method, p, body] of [
      ["POST", "/api/facet/mobile/dispatch", { packId: "pack-1" }],
      ["GET", "/api/facet/mobile/inbox"],
      ["GET", "/api/facet/mobile/stream?packId=pack-1"],
      ["POST", "/api/facet/mobile/decisions/d1/approve", { packId: "pack-1" }],
    ]) {
      const r = await call(`${ctx.base}${p}`, { method, body });
      assert.equal(r.status, 401, `${method} ${p}`);
    }
  } finally {
    await ctx.close();
  }
});

test("5.1 a forwarded-identity header WITHOUT the shared token stays anonymous", async () => {
  const resolveUser = createResolveUser({ expectedToken: TOKEN, sessionAuth: null });
  const fake = fakeRun();
  const ctx = await mount({ runClient: fake.client, resolveUser });
  try {
    const forged = { "x-facet-user": Buffer.from(JSON.stringify({ email: OWNER, groups: [] })).toString("base64url") };
    const anon = await call(`${ctx.base}/api/facet/mobile/inbox`, { headers: forged });
    assert.equal(anon.status, 401, "forwarded identity alone must not mint a caller");

    const armed = await call(`${ctx.base}/api/facet/mobile/inbox`, {
      headers: { ...forged, "x-facet-token": TOKEN },
    });
    assert.equal(armed.status, 200);

    const bad = await call(`${ctx.base}/api/facet/mobile/inbox`, {
      headers: { ...forged, "x-facet-token": "wrong" },
    });
    assert.equal(bad.status, 401);
  } finally {
    await ctx.close();
  }
});

test("5.1 the run client sends the owner explicitly (query — never a derived default)", async () => {
  const client = createRunBridgeClient({
    baseUrl: "http://run.invalid",
    token: "t",
    fetchImpl: async (url, init) => {
      assert.match(url, /\/api\/fleet-bridge\/inbox\?owner=owner%40x$/);
      assert.equal(init.headers["x-facet-token"], "t");
      return { status: 200, ok: true, json: async () => ({ v: 1, count: 1, items: [], sampledAt: 1 }) };
    },
  });
  const r = await client.ownerInbox({ ownerEmail: OWNER });
  assert.equal(r.status, "ok");
  assert.equal(r.count, 1);
});

// ── run-domain door: the count IS countOwnerOpenDecisions ───────────────────

test("3.3 /api/fleet-bridge/inbox: count == countOwnerOpenDecisions; deputy + resolved are excluded", async () => {
  const dir = mkdtempSync(path.join(tmpRoot, "run-"));
  const db = createRunDb({ file: path.join(dir, "fleets.db") });
  db.createFleet({ id: "flt_run", name: "Team", ownerEmail: OWNER, sourceTemplate: { packId: "pack-1" } });
  const insert = db.db.prepare(
    `INSERT INTO decision_items (id, fleet_id, member_id, question, options, severity, state, submitted_at, route)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  insert.run("d_owner", "flt_run", "fm_post", "owner question", "[]", "normal", "open", 1000, "owner");
  insert.run("d_deputy", "flt_run", "fm_post", "deputy question", "[]", "normal", "open", 1001, "deputy");
  insert.run("d_approved", "flt_run", "fm_post", "already ruled", "[]", "normal", "approved", 1002, "owner");

  setFleetDatabase(db);
  process.env.FACET_INTERNAL_TOKEN = TOKEN;
  const app = express();
  createFleetBridgeRoutes(app, {});
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const unauth = await call(`${base}/api/fleet-bridge/inbox?owner=${encodeURIComponent(OWNER)}`);
    assert.equal(unauth.status, 401);
    assert.equal(unauth.body.code, "fleet_bridge_unauthorized");

    const noOwner = await call(`${base}/api/fleet-bridge/inbox`, { headers: { "x-facet-token": TOKEN } });
    assert.equal(noOwner.status, 400);

    const r = await call(`${base}/api/fleet-bridge/inbox?owner=${encodeURIComponent(OWNER)}`, {
      headers: { "x-facet-token": TOKEN },
    });
    assert.equal(r.status, 200);
    const badge = db.countOwnerOpenDecisions("flt_run");
    assert.equal(r.body.count, badge, "count must be the badge caliber");
    assert.equal(r.body.items.length, badge);
    assert.deepEqual(r.body.items.map((i) => i.itemRef), ["d_owner"]);
    assert.equal(r.body.items[0].packId, "pack-1", "the phone needs packId to answer through the facet");
    assert.equal(r.body.items[0].route, "owner");
    assert.ok(r.body.items[0].consequence.length > 0, "consequence text travels with the item");
    assert.ok(r.body.items[0].actions.every((a) => a.endpoint.startsWith("/api/facet/mobile/decisions/")));

    // Pure builder (same db, no HTTP) answers the same numbers.
    const built = buildOwnerDecisionsInbox({ db, ownerEmail: OWNER });
    assert.equal(built.count, badge);
    assert.equal(built.items.length, badge);
  } finally {
    delete process.env.FACET_INTERNAL_TOKEN;
    setFleetDatabase(null);
    db.close();
    await new Promise((r) => server.close(r));
  }
});

test("3.1b a run fleet without a pack anchor is listed read-only — no dead approve button", () => {
  const fakeDb = {
    listFleets: () => [
      { id: "flt_manual", name: "桌面队", ownerEmail: OWNER, sourceTemplate: null, decisionPolicy: { expiryHours: 72 } },
    ],
    listDecisions: () => [
      {
        id: "dm1",
        fleetId: "flt_manual",
        memberId: "fm",
        question: "桌面上的待批",
        options: [],
        severity: "normal",
        state: "open",
        route: "owner",
        submittedAt: 5,
      },
    ],
    listMembers: () => [{ id: "fm", title: "Post" }],
    countOwnerOpenDecisions: () => 1,
  };
  const built = buildOwnerDecisionsInbox({ db: fakeDb, ownerEmail: OWNER });
  assert.equal(built.count, 1);
  assert.equal(built.items[0].answerable, false);
  assert.deepEqual(built.items[0].actions, [], "the answer lane is addressed by (owner, packId); no pack ⇒ no action");
  assert.ok(built.items[0].consequence.length > 0);
});

test("5.1 gateway/auth allowlists carry GET /inbox and stay method-precise", () => {
  assert.ok(FLEET_SERVICE_PATH_RE.test("/api/fleet-bridge/inbox"));
  assert.ok(!FLEET_SERVICE_PATH_RE.test("/api/fleet-bridge/inbox/extra"));
  assert.ok(AUTH_EXEMPT_SERVICE.some(({ method, re }) => method === "GET" && re.test("/api/fleet-bridge/inbox")));
  assert.ok(!AUTH_EXEMPT_SERVICE.some(({ method, re }) => method === "POST" && re.test("/api/fleet-bridge/inbox")));
});

// ── 5.2 device records ──────────────────────────────────────────────────────

test("5.2 device binding file is written 0600", async () => {
  const file = path.join(mkdtempSync(path.join(tmpRoot, "bindings-")), "bindings.json");
  const bindings = createMpBindings({ file });
  await bindings.set("app:dev-1", { email: OWNER, groups: [], pubkey: "pk", label: "phone", kind: "app" });
  const mode = statSync(file).mode & 0o777;
  assert.equal(mode, 0o600, `expected 0600, got 0${mode.toString(8)}`);
});

// ── hub seam sanity (used by the stream route; exported for reuse) ──────────

test("hub replays buffered frames and keeps seq monotonic across attach/detach", async () => {
  const fake = fakeRun();
  const hub = createMobileStreamHub({ runClient: fake.client, idleGraceMs: 60_000 });
  try {
    const got = [];
    const sub = hub.subscribe({ ownerEmail: OWNER, packId: "pack-1", onFrame: (rec) => got.push(rec.seq) });
    fake.emit({ type: "A" });
    assert.deepEqual(got, [1]);
    sub.close();
    const again = [];
    const sub2 = hub.subscribe({
      ownerEmail: OWNER,
      packId: "pack-1",
      lastEventId: "1",
      onGap: (g) => again.push(`gap:${g.code}`),
      onFrame: (rec) => again.push(rec.seq),
    });
    fake.emit({ type: "B" });
    assert.deepEqual(again, [2], "a fresh attach continues from seq 2, never restarts at 1");
    sub2.close();
  } finally {
    hub.dispose();
  }
});
