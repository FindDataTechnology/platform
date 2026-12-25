// Route tests: GET /api/capability/loop — auth posture, days clamp, readable
// payload shape, and honest 503 (never zeroed numbers) when the loop is unreadable.

import test from "node:test";
import assert from "node:assert/strict";
import {
  CAPABILITY_LOOP_API_SCHEMA,
  CAPABILITY_LOOP_DEFAULT_DAYS,
  CAPABILITY_LOOP_MAX_DAYS,
  clampCapabilityLoopDays,
  registerCapabilityRoutes,
} from "./capability-routes.js";

function fakeApp() {
  const routes = [];
  return {
    routes,
    get(path, handler) {
      routes.push({ method: "GET", path, handler });
    },
    options(path, handler) {
      routes.push({ method: "OPTIONS", path, handler });
    },
  };
}

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    sentStatus: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    setHeader(name, value) {
      this.headers[name] = value;
      return this;
    },
    json(data) {
      this.body = data;
      return this;
    },
    sendStatus(code) {
      this.sentStatus = code;
      return this;
    },
  };
}

const LOOP = {
  schema: "capability-loop/1",
  root: "/tmp/root",
  space: "local",
  backend: "sqlite",
  packsDir: "/tmp/packs",
  packs: 16,
  skipped: [],
  attribution: { schema: "capability-attribution/1", totals: { snapshots: 2, executions: 2 } },
  proposals: { schema: "capability-proposals/1", count: 0, proposals: [] },
};

function callGet({ resolveUser = () => ({ email: "owner@local" }), readLoop = () => LOOP, now = () => 1_700_000_000_000, query = {}, env = { TAG: "x" } } = {}) {
  const nowFn = typeof now === "function" ? now : () => now;
  const app = fakeApp();
  registerCapabilityRoutes(app, { resolveUser, readLoop, now: nowFn, env });
  const get = app.routes.find((r) => r.method === "GET");
  assert.ok(get);
  const res = fakeRes();
  let seen = null;
  const wrappedRead = (args) => {
    seen = args;
    return readLoop(args);
  };
  // re-register with wrapper so we can observe the args passed to readLoop
  const app2 = fakeApp();
  registerCapabilityRoutes(app2, { resolveUser, readLoop: wrappedRead, now: nowFn, env });
  app2.routes.find((r) => r.method === "GET").handler({ query }, res);
  return { res, seen, app };
}

test("registers GET + OPTIONS on /api/capability/loop and requires resolveUser", () => {
  const app = fakeApp();
  registerCapabilityRoutes(app, { resolveUser: () => ({ email: "a@b" }) });
  assert.deepEqual(app.routes.map((r) => `${r.method} ${r.path}`).sort(), ["GET /api/capability/loop", "OPTIONS /api/capability/loop"]);
  assert.throws(() => registerCapabilityRoutes(fakeApp(), {}), /requires resolveUser/);
  const res = fakeRes();
  app.routes.find((r) => r.method === "OPTIONS").handler({}, res);
  assert.equal(res.sentStatus, 204);
  assert.equal(res.headers["Access-Control-Allow-Origin"], "*");
});

test("anonymous → 401 and never reads the work book", () => {
  let called = false;
  const { res } = callGet({ resolveUser: () => null, readLoop: () => { called = true; return LOOP; } });
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.error, "Authentication required");
  assert.equal(called, false);
});

test("days: default 7, clamped to 1..90, garbage falls back to default", () => {
  assert.equal(clampCapabilityLoopDays(undefined), CAPABILITY_LOOP_DEFAULT_DAYS);
  assert.equal(clampCapabilityLoopDays(""), CAPABILITY_LOOP_DEFAULT_DAYS);
  assert.equal(clampCapabilityLoopDays("abc"), CAPABILITY_LOOP_DEFAULT_DAYS);
  assert.equal(clampCapabilityLoopDays("0"), 1);
  assert.equal(clampCapabilityLoopDays("30"), 30);
  assert.equal(clampCapabilityLoopDays("999"), CAPABILITY_LOOP_MAX_DAYS);
  const now = 1_700_000_000_000;
  const { res, seen } = callGet({ now, query: { days: "30" } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.days, 30);
  assert.equal(seen.until, now);
  assert.equal(seen.since, now - 30 * 24 * 3600 * 1000);
  assert.deepEqual(seen.env, { TAG: "x" });
});

test("readable → 200 flattened loop payload with CORS + no-store", () => {
  const { res } = callGet({});
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.equal(res.headers["Access-Control-Allow-Origin"], "*");
  assert.equal(res.body.ok, true);
  assert.equal(res.body.schema, CAPABILITY_LOOP_API_SCHEMA);
  assert.equal(res.body.packs, 16);
  assert.deepEqual(res.body.attribution, LOOP.attribution);
  assert.deepEqual(res.body.proposals, LOOP.proposals);
  assert.equal("loop" in res.body, false, "flattened, not nested");
});

test("unreadable work book → 503 ok:false with reason and NO attribution/proposals keys", () => {
  const { res } = callGet({ readLoop: () => { throw new Error("sqlite busy"); } });
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.error, "capability_loop_unreadable");
  assert.match(res.body.detail, /sqlite busy/);
  assert.equal("attribution" in res.body, false);
  assert.equal("proposals" in res.body, false);
});