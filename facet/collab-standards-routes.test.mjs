// Route-level tests for /api/collab/standards (collab-standards-api/1).
import test from "node:test";
import assert from "node:assert/strict";
import { registerCollabStandardsRoutes } from "./collab-standards-routes.js";
import { CollabStandardError, sha256Hex, versionFromHash } from "../lib/collab-standards.js";

const NOW = 1_800_000_000_000;

function makeApp() {
  const routes = [];
  const app = {
    get: (p, h) => routes.push({ method: "GET", path: p, handler: h }),
    post: (p, h) => routes.push({ method: "POST", path: p, handler: h }),
    options: (p, h) => routes.push({ method: "OPTIONS", path: p, handler: h }),
    routes,
  };
  app.call = async (method, path, { params = {}, query = {}, body = {}, headers = {} } = {}) => {
    const handler = routes.find((r) => r.method === method && r.path === path)?.handler;
    assert.ok(handler, `route not registered: ${method} ${path}`);
    const res = {
      statusCode: 200,
      headers: {},
      body: null,
      sent: null,
      ended: false,
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      status(code) { this.statusCode = code; return this; },
      json(obj) { this.body = obj; this.ended = true; return this; },
      send(text) { this.sent = text; this.ended = true; return this; },
      sendStatus(code) { this.statusCode = code; this.ended = true; return this; },
    };
    await handler({ method, params, query, body, headers }, res);
    return res;
  };
  return app;
}

function makeFixture() {
  const calls = { listStandards: [], listRevisions: [], getStandard: [], createRevision: [], approve: [], reject: [], record: [], closed: { store: 0, narrative: 0 } };
  const state = { failApprove: null, standards: new Map(), revisions: [] };
  const standard = {
    id: "blueprint:alpha",
    kind: "blueprint",
    title: "Alpha 蓝图",
    owner: "blueprint-owner",
    activeVersion: "sha256:old",
    status: "effective",
  };
  state.standards.set(standard.id, standard);
  const store = {
    async listStandards(filters) { calls.listStandards.push(filters); return [standard]; },
    async listRevisions(filters) { calls.listRevisions.push(filters); return state.revisions; },
    async getStandard(id, opts) {
      calls.getStandard.push({ id, opts });
      const s = state.standards.get(id);
      return s ? { ...s, versions: opts?.includeVersions ? [{ version: s.activeVersion }] : undefined } : null;
    },
    async recordScannedStandard(descriptor, opts) {
      calls.record.push({ id: descriptor.id, hasNarrative: Boolean(opts.narrativeStore), now: opts.now });
      return { changed: true, created: true, versionAdded: true, previousVersion: null, standard };
    },
    async createRevision(args) {
      calls.createRevision.push(args);
      return { revisionId: "rev:1", status: "proposed", proposedVersion: args.proposedVersion, submittedBy: args.submittedBy };
    },
    async approveRevision(args) {
      calls.approve.push(args);
      if (state.failApprove) throw state.failApprove;
      return { revision: { revisionId: args.revisionId, status: "approved" }, standard, approval: { revisionId: args.revisionId, decision: "approved", by: args.approver.id }, previousVersion: "sha256:old" };
    },
    async rejectRevision(args) {
      calls.reject.push(args);
      return { revision: { revisionId: args.revisionId, status: "rejected" }, standard, approval: { revisionId: args.revisionId, decision: "rejected", by: args.approver.id }, previousVersion: "sha256:old" };
    },
    async close() { calls.closed.store += 1; },
  };
  const narrativeStore = {
    async close() { calls.closed.narrative += 1; },
  };
  return { calls, state, store, narrativeStore, standard };
}

function register(app, fx) {
  registerCollabStandardsRoutes(app, {
    resolveUser: (req) => (req.headers.authorization === "ok" ? { email: "owner@local", name: "Owner" } : null),
    createStore: () => fx.store,
    createNarrativeStore: () => fx.narrativeStore,
    now: () => NOW,
    env: {},
  });
}

test("auth posture + GET list/revisions/detail/revisions filters and 404", async () => {
  const app = makeApp();
  const fx = makeFixture();
  register(app, fx);

  const anon = await app.call("GET", "/api/collab/standards", { query: {} });
  assert.equal(anon.statusCode, 401);
  assert.equal(fx.calls.listStandards.length, 0, "anonymous never opens stores");

  const list = await app.call("GET", "/api/collab/standards", {
    headers: { authorization: "ok" },
    query: { kind: "blueprint", status: "effective", q: "Alpha", limit: "50" },
  });
  assert.equal(list.statusCode, 200);
  assert.equal(list.body.ok, true);
  assert.equal(list.body.schema, "collab-standards-api/1");
  assert.equal(list.body.total, 1);
  assert.equal(list.body.standards[0].id, "blueprint:alpha");
  assert.deepEqual(fx.calls.listStandards[0], { kind: "blueprint", status: "effective", q: "Alpha", limit: "50" });
  assert.equal(list.headers["cache-control"], "no-store");
  assert.equal(list.headers["access-control-allow-origin"], "*");
  assert.equal(fx.calls.closed.store, 1);
  assert.equal(fx.calls.closed.narrative, 1);

  const revisions = await app.call("GET", "/api/collab/standards/revisions", {
    headers: { authorization: "ok" },
    query: { standardId: "blueprint:alpha", status: "proposed", limit: "10" },
  });
  assert.equal(revisions.statusCode, 200);
  assert.equal(revisions.body.total, 0);
  assert.deepEqual(fx.calls.listRevisions[0], { standardId: "blueprint:alpha", status: "proposed", limit: "10" });

  const detail = await app.call("GET", "/api/collab/standards/:id", {
    headers: { authorization: "ok" },
    params: { id: "blueprint:alpha" },
    query: {},
  });
  assert.equal(detail.statusCode, 200);
  assert.equal(detail.body.standard.id, "blueprint:alpha");
  assert.deepEqual(fx.calls.getStandard[0].opts, { includeVersions: true, includeRevisions: true, includeEvents: true });

  const missing = await app.call("GET", "/api/collab/standards/:id", {
    headers: { authorization: "ok" },
    params: { id: "blueprint:nope" },
    query: {},
  });
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.body.error, "COLLAB_STANDARD_NOT_FOUND");

  const revMissing = await app.call("GET", "/api/collab/standards/:id/revisions", {
    headers: { authorization: "ok" },
    params: { id: "blueprint:nope" },
    query: {},
  });
  assert.equal(revMissing.statusCode, 404);

  const revList = await app.call("GET", "/api/collab/standards/:id/revisions", {
    headers: { authorization: "ok" },
    params: { id: "blueprint:alpha" },
    query: { status: "proposed" },
  });
  assert.equal(revList.statusCode, 200);
  assert.equal(revList.body.standardId, "blueprint:alpha");
});

test("POST refresh/propose/approve/reject: store results, narrative store wiring, actors and errors", async () => {
  const app = makeApp();
  const fx = makeFixture();
  register(app, fx);
  const auth = { authorization: "ok" };

  const content = "# Alpha v2\n";
  const descriptor = {
    schema: "collab-standards/1",
    id: "blueprint:alpha",
    kind: "blueprint",
    title: "Alpha 蓝图",
    owner: "blueprint-owner",
    appliesTo: ["work-narrative"],
    status: "effective",
    sourceRef: "product-blueprints/alpha.yaml",
    contentHash: sha256Hex(content),
    version: versionFromHash(sha256Hex(content)),
    declaredVersion: null,
    content,
    metadata: {},
  };
  const refreshed = await app.call("POST", "/api/collab/standards/refresh", {
    headers: auth,
    body: { descriptors: [descriptor] },
  });
  assert.equal(refreshed.statusCode, 200);
  assert.equal(refreshed.body.ok, true);
  assert.equal(refreshed.body.scanned, 1);
  assert.equal(refreshed.body.created, 1);
  assert.equal(fx.calls.record.length, 1);
  assert.equal(fx.calls.record[0].id, "blueprint:alpha");
  assert.equal(fx.calls.record[0].hasNarrative, true);
  assert.equal(fx.calls.record[0].now, NOW);

  const propose = await app.call("POST", "/api/collab/standards/revisions", {
    headers: auth,
    body: { standardId: "blueprint:alpha", content, proposedVersion: "v2", reason: "补充" },
  });
  assert.equal(propose.statusCode, 201);
  assert.equal(propose.body.revision.status, "proposed");
  assert.equal(fx.calls.createRevision[0].submittedBy, "owner@local", "defaults submitter to authenticated user");
  assert.equal(fx.calls.createRevision[0].standardId, "blueprint:alpha");
  assert.equal(fx.calls.createRevision[0].proposedVersion, "v2");

  // Default approver is the authenticated user; denied maps to 403.
  fx.state.failApprove = new CollabStandardError("COLLAB_STANDARD_APPROVAL_FORBIDDEN", "no permission");
  const denied = await app.call("POST", "/api/collab/standards/revisions/:id/approve", {
    headers: auth,
    params: { id: "rev:1" },
    body: {},
  });
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.body.error, "COLLAB_STANDARD_APPROVAL_FORBIDDEN");
  assert.equal(fx.calls.approve[0].approver.id, "owner@local");
  assert.equal(fx.calls.approve[0].narrativeStore, fx.narrativeStore);

  fx.state.failApprove = null;
  const approved = await app.call("POST", "/api/collab/standards/revisions/:id/approve", {
    headers: auth,
    params: { id: "rev:1" },
    body: { approver: "blueprint-owner", reason: "同意", policies: [{ id: "p" }] },
  });
  assert.equal(approved.statusCode, 200);
  assert.equal(approved.body.revision.status, "approved");
  assert.equal(fx.calls.approve[1].approver, "blueprint-owner");
  assert.equal(fx.calls.approve[1].reason, "同意");
  assert.equal(fx.calls.approve[1].policies.length, 1);

  const rejected = await app.call("POST", "/api/collab/standards/revisions/:id/reject", {
    headers: auth,
    params: { id: "rev:2" },
    body: { approver: "blueprint-owner", reason: "不合适" },
  });
  assert.equal(rejected.statusCode, 200);
  assert.equal(rejected.body.revision.status, "rejected");
  assert.equal(fx.calls.reject[0].approver, "blueprint-owner");
  assert.equal(fx.calls.reject[0].reason, "不合适");

  fx.state.failApprove = new CollabStandardError("COLLAB_STANDARD_REVISION_NOT_FOUND", "missing");
  const notFound = await app.call("POST", "/api/collab/standards/revisions/:id/approve", {
    headers: auth,
    params: { id: "rev:missing" },
    body: {},
  });
  assert.equal(notFound.statusCode, 404);
  assert.equal(notFound.body.error, "COLLAB_STANDARD_REVISION_NOT_FOUND");
  assert.equal(fx.calls.closed.store, 6, "each request closes both stores");
  assert.equal(fx.calls.closed.narrative, 6, "each request closes both stores");
});