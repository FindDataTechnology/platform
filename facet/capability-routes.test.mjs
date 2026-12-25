// Route tests: GET /api/capability/loop — auth posture, days clamp, readable
// payload shape, and honest 503 (never zeroed numbers) when the loop is unreadable.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CAPABILITY_LOOP_API_SCHEMA,
  CAPABILITY_LOOP_DEFAULT_DAYS,
  CAPABILITY_LOOP_MAX_DAYS,
  CAPABILITY_REVISIONS_API_SCHEMA,
  CAPABILITY_REVISION_ROUTES,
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
    post(path, handler) {
      routes.push({ method: "POST", path, handler });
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
  revisions: {
    file: "/tmp/root/capability-revisions.json",
    updatedAt: null,
    counts: { approved: 0, rejected: 0, applied: 0 },
    records: [],
    calibrations: [],
  },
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

test("registers GET + OPTIONS on /api/capability/loop, POST revision routes, and requires resolveUser", () => {
  const app = fakeApp();
  registerCapabilityRoutes(app, { resolveUser: () => ({ email: "a@b" }) });
  const expected = [
    "GET /api/capability/loop",
    "OPTIONS /api/capability/loop",
    ...CAPABILITY_REVISION_ROUTES.map((r) => `POST ${r.path}`),
  ].sort();
  assert.deepEqual(app.routes.map((r) => `${r.method} ${r.path}`).sort(), expected);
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
function callPost(path, { body = {}, resolveUser = () => ({ email: "owner@local" }), readLoop = () => LOOP, now = () => 1_700_000_000_000, env = { TAG: "x" } } = {}) {
  const app = fakeApp();
  registerCapabilityRoutes(app, { resolveUser, readLoop, now, env });
  const route = app.routes.find((r) => r.method === "POST" && r.path === path);
  assert.ok(route, `POST route ${path}`);
  const res = fakeRes();
  route.handler({ body }, res);
  return res;
}

const costDraft = {
  id: "prop:capability-manifest:demo-pack:alpha:recalibrate-cost",
  target: "capability-manifest",
  action: "recalibrate-cost",
  capabilityId: "demo-pack:alpha",
  title: "成本偏离",
  evidence: { declaredCost: 100, avgRealTokens: 420.4, suggestedCost: 420.4 },
  proposedChange: "调整 cost",
  status: "draft",
  requiresHumanApproval: true,
};
const verifyDraft = {
  id: "prop:verification-system:global:calibrate-acceptance",
  target: "verification-system",
  action: "calibrate-acceptance",
  capabilityId: null,
  title: "unknown 占比过高",
  evidence: { unknownRate: 0.4 },
  proposedChange: "补可机判断言",
  status: "draft",
  requiresHumanApproval: true,
  requiresIndependentReview: true,
};
const resourceDraft = {
  id: "prop:resource:demo-pack:alpha:rewrite-triggers",
  target: "resource",
  action: "rewrite-triggers",
  capabilityId: "demo-pack:alpha",
  title: "长期 no_match",
  evidence: { deferredNoMatchCount: 4, selectedCount: 0 },
  proposedChange: "复核 triggers",
  status: "draft",
  requiresHumanApproval: true,
};

function writeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-routes-rev-"));
  const packsDir = path.join(root, "packs");
  fs.mkdirSync(path.join(packsDir, "demo-pack"), { recursive: true });
  const manifest = {
    skills: [{ name: "alpha", description: "甲" }],
    capabilities: [{ id: "alpha", kind: "skill", ref: "alpha", summary: "甲：目标对齐", triggers: ["新需求"], cost: 100 }],
  };
  fs.writeFileSync(path.join(packsDir, "demo-pack", "manifest.json"), JSON.stringify(manifest, null, 2));
  const loop = {
    ...LOOP,
    root,
    packsDir,
    proposals: { schema: "capability-proposals/1", count: 3, proposals: [costDraft, verifyDraft, resourceDraft] },
    revisions: { file: path.join(root, "capability-revisions.json"), updatedAt: null, counts: { approved: 0, rejected: 0, applied: 0 }, records: [], calibrations: [] },
  };
  return { root, packsDir, loop };
}

test("GET /api/capability/loop includes the revision ledger summary", () => {
  const { res } = callGet({});
  assert.deepEqual(res.body.revisions, LOOP.revisions);
});

test("POST revision routes: anonymous 401 (no read), bad body 400, unknown proposal 404, unreadable book 503", () => {
  let called = false;
  for (const { path } of CAPABILITY_REVISION_ROUTES) {
    const anon = callPost(path, { resolveUser: () => null, readLoop: () => { called = true; return LOOP; }, body: { id: "x" } });
    assert.equal(anon.statusCode, 401, path);
    assert.equal(anon.body.error, "Authentication required");
  }
  assert.equal(called, false);

  const missingId = callPost("/api/capability/revisions/approve", { body: {} });
  assert.equal(missingId.statusCode, 400);
  assert.equal(missingId.body.error, "PROPOSAL_ID_REQUIRED");

  const unknown = callPost("/api/capability/revisions/reject", { body: { id: "prop:nope" } });
  assert.equal(unknown.statusCode, 404);
  assert.equal(unknown.body.error, "PROPOSAL_NOT_FOUND");

  const unreadable = callPost("/api/capability/revisions/approve", { readLoop: () => { throw new Error("sqlite busy"); }, body: { id: "x" } });
  assert.equal(unreadable.statusCode, 503);
  assert.equal(unreadable.body.error, "capability_loop_unreadable");
});

test("POST approval lifecycle: independent review gate → approve → structured apply → ledger audit", () => {
  const { root, loop } = writeFixture();
  const appRead = () => loop;

  const needsReview = callPost("/api/capability/revisions/approve", { readLoop: appRead, body: { id: verifyDraft.id } });
  assert.equal(needsReview.statusCode, 409);
  assert.equal(needsReview.body.error, "INDEPENDENT_REVIEW_REQUIRED");
  assert.equal(needsReview.body.schema, CAPABILITY_REVISIONS_API_SCHEMA);

  const sameReview = callPost("/api/capability/revisions/approve", { readLoop: appRead, body: { id: verifyDraft.id, reviewBy: "owner@local" } });
  assert.equal(sameReview.statusCode, 409);
  assert.equal(sameReview.body.error, "REVIEWER_MUST_DIFFER_FROM_APPROVER");

  const verifyApproved = callPost("/api/capability/revisions/approve", { readLoop: appRead, body: { id: verifyDraft.id, reviewBy: "reviewer@local" } });
  assert.equal(verifyApproved.statusCode, 200);
  assert.equal(verifyApproved.body.ok, true);
  assert.equal(verifyApproved.body.revision.status, "approved");
  assert.equal(verifyApproved.body.revision.approval.by, "owner@local", "actor comes from resolveUser, not body");
  assert.equal(verifyApproved.body.revision.independentReview.by, "reviewer@local");

  const noGuide = callPost("/api/capability/revisions/apply", { readLoop: appRead, body: { id: verifyDraft.id } });
  assert.equal(noGuide.statusCode, 400);
  assert.equal(noGuide.body.error, "PATCH_REQUIRED");
  const verifyApplied = callPost("/api/capability/revisions/apply", { readLoop: appRead, body: { id: verifyDraft.id, patch: { acceptanceGuide: "补 exit-code 断言" } } });
  assert.equal(verifyApplied.statusCode, 200);
  assert.equal(verifyApplied.body.revision.status, "applied");
  assert.equal(verifyApplied.body.revision.application.calibration.acceptanceGuide, "补 exit-code 断言");

  const costApproved = callPost("/api/capability/revisions/approve", { readLoop: appRead, body: { id: costDraft.id } });
  assert.equal(costApproved.statusCode, 200);
  const costApplied = callPost("/api/capability/revisions/apply", { readLoop: appRead, body: { id: costDraft.id } });
  assert.equal(costApplied.statusCode, 200, JSON.stringify(costApplied.body));
  assert.equal(costApplied.body.revision.application.changes[0].field, "cost");
  assert.equal(costApplied.body.revision.application.changes[0].after, 420);
  const manifest = JSON.parse(fs.readFileSync(path.join(loop.packsDir, "demo-pack", "manifest.json"), "utf8"));
  assert.equal(manifest.capabilities[0].cost, 420);

  const again = callPost("/api/capability/revisions/apply", { readLoop: appRead, body: { id: costDraft.id } });
  assert.equal(again.statusCode, 409);
  assert.equal(again.body.error, "REVISION_STATE_INVALID");

  const rejected = callPost("/api/capability/revisions/reject", { readLoop: appRead, body: { id: resourceDraft.id, reason: "暂不调整" } });
  assert.equal(rejected.statusCode, 200);
  assert.equal(rejected.body.revision.status, "rejected");
  assert.equal(rejected.body.revision.rejection.reason, "暂不调整");
  const rejectTwice = callPost("/api/capability/revisions/reject", { readLoop: appRead, body: { id: resourceDraft.id } });
  assert.equal(rejectTwice.statusCode, 409);

  const ledger = JSON.parse(fs.readFileSync(path.join(root, "capability-revisions.json"), "utf8"));
  assert.equal(Object.keys(ledger.revisions).length, 3);
  assert.equal(ledger.revisions[costDraft.id].status, "applied");
  assert.equal(ledger.revisions[costDraft.id].approval.by, "owner@local");
  assert.equal(ledger.revisions[verifyDraft.id].independentReview.by, "reviewer@local");
});

test("POST autoapply: allowlist enforced; dry-run plans without writing", () => {
  const { root, loop } = writeFixture();
  const bad = callPost("/api/capability/revisions/autoapply", { readLoop: () => loop, body: { allow: ["calibrate-acceptance"] } });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.body.error, "INVALID_AUTO_APPLY_ALLOWLIST");
  const dry = callPost("/api/capability/revisions/autoapply", { readLoop: () => loop, body: { allow: ["recalibrate-cost"], dryRun: true } });
  assert.equal(dry.statusCode, 200);
  assert.equal(dry.body.ok, true);
  assert.equal(dry.body.dryRun, true);
  assert.equal(dry.body.planned.length, 1);
  assert.equal(dry.body.by, "owner@local");
  assert.equal(fs.existsSync(path.join(root, "capability-revisions.json")), false, "dry-run writes no ledger");
  const real = callPost("/api/capability/revisions/autoapply", { readLoop: () => loop, body: { allow: ["recalibrate-cost"] } });
  assert.equal(real.statusCode, 200);
  assert.equal(real.body.ok, true);
  assert.equal(real.body.applied.length, 1);
  assert.equal(real.body.applied[0].approval.method, "auto-policy");
  assert.equal(real.body.skipped.some((s) => s.id === verifyDraft.id && s.reason === "requires-independent-review"), true);
  assert.equal(fs.existsSync(path.join(root, "capability-revisions.json")), true);
});
