// Real PostgreSQL + HTTP route end-to-end tests for the draft-then-publish
// story (artifact-studio / us-as-draft-then-publish):
//   A1 已发布产物连续改草稿：线上版本不变，草稿可预览
//   A2 草稿结构不合服务端 spec：发布被拒并指出不合规字段，线上保持旧版
import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { pgUrl } from "../lib/tide-pg-url.js";
import { createArtifactLedgerStore } from "../lib/artifact-ledger-store.js";
import { registerArtifactRoutes } from "../facet/artifact-routes.js";

process.env.TIDE_ALLOW_PG_IN_TESTS = process.env.TIDE_ALLOW_PG_IN_TESTS || "1";
const baseUrl = process.env.FACET_ARTIFACT_TEST_PG_URL || pgUrl(process.env);
let pgAvailable = Boolean(baseUrl);
const dbName = `artifact_draft_publish_test_${process.pid}_${Date.now().toString(36)}`;
let testUrl = null;

function withDatabase(url, database) {
  const u = new URL(url);
  u.pathname = "/" + database;
  return u.toString();
}

if (pgAvailable) {
  let admin = null;
  try {
    admin = new pg.Client({ connectionString: withDatabase(baseUrl, "postgres") });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    testUrl = withDatabase(baseUrl, dbName);
    await admin.end();
  } catch (err) {
    pgAvailable = false;
    if (admin) { try { await admin.end(); } catch { /* ignore */ } }
    console.log(`[artifact-draft-publish-pg] skipped: cannot create temp PG database (${err?.message || err})`);
  }
}

test.after(async () => {
  if (baseUrl) {
    try {
      const cleanup = new pg.Client({ connectionString: withDatabase(baseUrl, "postgres") });
      await cleanup.connect();
      await cleanup.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await cleanup.end();
    } catch { /* best-effort */ }
  }
});

let NOW = 1_800_000_000_000;

function makeApp() {
  const routes = [];
  const app = {
    get: (p, h) => routes.push({ method: "GET", path: p, handler: h }),
    post: (p, h) => routes.push({ method: "POST", path: p, handler: h }),
    options: (p, h) => routes.push({ method: "OPTIONS", path: p, handler: h }),
  };
  app.call = async (method, p, { params = {}, query = {}, body = {}, headers = {} } = {}) => {
    const handler = routes.find((r) => r.method === method && r.path === p)?.handler;
    assert.ok(handler, `route not registered: ${method} ${p}`);
    const res = {
      statusCode: 200,
      headers: {},
      body: null,
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      status(code) { this.statusCode = code; return this; },
      json(obj) { this.body = obj; return this; },
      sendStatus(code) { this.statusCode = code; return this; },
    };
    await handler({ method, params, query, body, headers }, res);
    return res;
  };
  return app;
}

function setup() {
  const app = makeApp();
  registerArtifactRoutes(app, {
    resolveUser: () => ({ email: "owner@t1", tenantId: "t1", groups: [] }),
    createStore: () => createArtifactLedgerStore({ url: testUrl }),
    now: () => NOW,
    env: {},
  });
  return { app };
}

test("real PG routes A1: repeated draft edits never move the online version, draft stays previewable", { skip: !pgAvailable }, async () => {
  const { app } = setup();
  const onlineV1 = JSON.stringify({ panels: [{ id: "p1", title: "收入" }] });
  let res = await app.call("POST", "/api/artifacts", {
    body: { id: "art-pg-a1", title: "收入看板", kind: "dashboard", content: onlineV1 },
  });
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.artifact.status, "draft");
  assert.equal(res.body.artifact.revision, 1);

  res = await app.call("POST", "/api/artifacts/:artifactId/reviews", {
    params: { artifactId: "art-pg-a1" },
    body: { decision: "approve", note: "初版通过" },
  });
  assert.equal(res.statusCode, 200);
  NOW += 1000;
  res = await app.call("POST", "/api/artifacts/:artifactId/publish", {
    params: { artifactId: "art-pg-a1" },
    body: { note: "上线 r1" },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.published.version, "r1");
  assert.equal(res.body.hasUnpublishedChanges, false);

  // Two drafts without publishing: both revisions land in work_artifacts,
  // while work_artifact_published keeps the r1 snapshot.
  const draftV2 = JSON.stringify({ panels: [{ id: "p1", title: "收入 v2" }] });
  const draftV3 = JSON.stringify({ panels: [{ id: "p1", title: "收入 v3" }] });
  NOW += 1000;
  res = await app.call("POST", "/api/artifacts", {
    body: { id: "art-pg-a1", content: draftV2 },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.artifact.revision, 2);
  assert.equal(res.body.artifact.status, "draft");
  assert.equal(res.body.artifact.hasUnpublishedChanges, true);
  assert.equal(res.body.published.version, "r1");
  assert.equal(res.body.published.content, onlineV1);
  NOW += 1000;
  res = await app.call("POST", "/api/artifacts", {
    body: { id: "art-pg-a1", content: draftV3 },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.artifact.revision, 3);
  assert.equal(res.body.published.version, "r1");
  assert.equal(res.body.published.content, onlineV1);

  res = await app.call("GET", "/api/artifacts/:artifactId/draft", { params: { artifactId: "art-pg-a1" } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.previewable, true);
  assert.equal(res.body.draft.revision, 3);
  assert.equal(res.body.draft.content, draftV3);
  assert.equal(res.body.publishedVersion, "r1");

  res = await app.call("GET", "/api/artifacts/:artifactId/published", { params: { artifactId: "art-pg-a1" } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.published.version, "r1");
  assert.equal(res.body.published.content, onlineV1);

  res = await app.call("GET", "/api/artifacts", { query: {} });
  const listed = res.body.artifacts.find((a) => a.id === "art-pg-a1");
  assert.equal(listed.publishedVersion, "r1");
  assert.equal(listed.hasUnpublishedChanges, true);

  // Explicit publish promotes r3 only after a fresh approval.
  NOW += 1000;
  await app.call("POST", "/api/artifacts/:artifactId/reviews", {
    params: { artifactId: "art-pg-a1" },
    body: { decision: "approve" },
  });
  res = await app.call("POST", "/api/artifacts/:artifactId/publish", { params: { artifactId: "art-pg-a1" }, body: {} });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.published.version, "r3");
  assert.equal(res.body.published.content, draftV3);
  assert.equal(res.body.hasUnpublishedChanges, false);
});

test("real PG routes A2: spec-invalid publish is rejected with offending fields, online stays old", { skip: !pgAvailable }, async () => {
  const { app } = setup();
  const validV1 = JSON.stringify({ panels: [{ id: "p1", title: "收入" }] });
  let res = await app.call("POST", "/api/artifacts", {
    body: { id: "art-pg-a2", title: "经营看板", kind: "dashboard", content: validV1 },
  });
  assert.equal(res.statusCode, 201);
  await app.call("POST", "/api/artifacts/:artifactId/reviews", {
    params: { artifactId: "art-pg-a2" },
    body: { decision: "approve" },
  });
  NOW += 1000;
  res = await app.call("POST", "/api/artifacts/:artifactId/publish", { params: { artifactId: "art-pg-a2" }, body: {} });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.published.version, "r1");

  // Draft with invalid panel structure saves freely (草稿随便改).
  const invalidV2 = JSON.stringify({ panels: [{ id: "p2" }] });
  NOW += 1000;
  res = await app.call("POST", "/api/artifacts", {
    body: { id: "art-pg-a2", content: invalidV2 },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.artifact.revision, 2);
  assert.equal(res.body.artifact.status, "draft");
  assert.equal(res.body.artifact.publishGate.reason, "ARTIFACT_SPEC_INVALID");

  NOW += 1000;
  res = await app.call("POST", "/api/artifacts/:artifactId/publish", { params: { artifactId: "art-pg-a2" }, body: {} });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "ARTIFACT_SPEC_INVALID");
  assert.ok(res.body.fields.includes("content.panels[0].title"), JSON.stringify(res.body));
  assert.ok(res.body.errors.some((e) => e.field === "content.panels[0].title"), JSON.stringify(res.body));

  res = await app.call("GET", "/api/artifacts/:artifactId/published", { params: { artifactId: "art-pg-a2" } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.published.version, "r1");
  assert.equal(res.body.published.content, validV1);
  res = await app.call("GET", "/api/artifacts/:artifactId/published", { params: { artifactId: "art-pg-a2" } });
  assert.equal(res.body.published.content, validV1);

  // Even after approval, the spec gate still rejects and online stays r1.
  NOW += 1000;
  await app.call("POST", "/api/artifacts/:artifactId/reviews", {
    params: { artifactId: "art-pg-a2" },
    body: { decision: "approve" },
  });
  res = await app.call("POST", "/api/artifacts/:artifactId/publish", { params: { artifactId: "art-pg-a2" }, body: {} });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "ARTIFACT_SPEC_INVALID");
  res = await app.call("GET", "/api/artifacts/:artifactId/published", { params: { artifactId: "art-pg-a2" } });
  assert.equal(res.body.published.version, "r1");
  assert.equal(res.body.published.content, validV1);

  // Fix the draft and publish succeeds.
  const fixedV3 = JSON.stringify({ panels: [{ id: "p2", title: "订单" }] });
  NOW += 1000;
  res = await app.call("POST", "/api/artifacts", { body: { id: "art-pg-a2", content: fixedV3 } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.artifact.revision, 3);
  NOW += 1000;
  await app.call("POST", "/api/artifacts/:artifactId/reviews", {
    params: { artifactId: "art-pg-a2" },
    body: { decision: "approve" },
  });
  res = await app.call("POST", "/api/artifacts/:artifactId/publish", { params: { artifactId: "art-pg-a2" }, body: {} });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.published.version, "r3");
  assert.equal(res.body.published.content, fixedV3);
  assert.equal(res.body.hasUnpublishedChanges, false);
});