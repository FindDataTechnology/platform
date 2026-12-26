// Route-level tests for /api/artifacts (artifact-api/1).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { registerArtifactRoutes } from "./artifact-routes.js";
import { makeMemoryArtifactStore } from "../test/artifact-memory-store.mjs";

let NOW = 1_800_000_000_000;

function makeApp() {
  const routes = [];
  const app = {
    get: (p, h) => routes.push({ method: "GET", path: p, handler: h }),
    post: (p, h) => routes.push({ method: "POST", path: p, handler: h }),
    options: (p, h) => routes.push({ method: "OPTIONS", path: p, handler: h }),
    routes,
  };
  app.call = async (method, p, { params = {}, query = {}, body = {}, headers = {} } = {}) => {
    const handler = routes.find((r) => r.method === method && r.path === p)?.handler;
    assert.ok(handler, `route not registered: ${method} ${p}`);
    const res = {
      statusCode: 200,
      headers: {},
      body: null,
      sent: null,
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      status(code) { this.statusCode = code; return this; },
      json(obj) { this.body = obj; return this; },
      send(text) { this.sent = text; return this; },
      sendStatus(code) { this.statusCode = code; return this; },
    };
    await handler({ method, params, query, body, headers }, res);
    return res;
  };
  return app;
}

function setup({ user = { email: "owner@t1", tenantId: "t1", groups: [] } } = {}) {
  const app = makeApp();
  const store = makeMemoryArtifactStore();
  const state = { user };
  registerArtifactRoutes(app, {
    resolveUser: () => state.user,
    createStore: () => store,
    now: () => NOW,
    env: {},
  });
  return { app, store, state };
}

test("artifact routes: anonymous 401, cross-tenant 403, PG missing 503", async () => {
  const { app, state } = setup();
  state.user = null;
  let res = await app.call("GET", "/api/artifacts");
  assert.equal(res.statusCode, 401);
  state.user = { email: "a@t1", tenantId: "t1", groups: [] };
  res = await app.call("GET", "/api/artifacts", { query: { tenantId: "t2" } });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error, "ARTIFACT_CROSS_TENANT");

  const app2 = makeApp();
  registerArtifactRoutes(app2, {
    resolveUser: () => ({ email: "a@t1", tenantId: "t1" }),
    createStore: () => {
      throw Object.assign(new Error("no pg"), { code: "ARTIFACT_PG_REQUIRED" });
    },
    env: {},
  });
  res = await app2.call("GET", "/api/artifacts");
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.error, "ARTIFACT_PG_REQUIRED");
});

test("artifact routes: register -> list -> detail -> review -> publish -> archive", async () => {
  const { app } = setup();
  let res = await app.call("POST", "/api/artifacts", {
    body: {
      id: "art-arch",
      title: "Tide 产品架构",
      kind: "architecture",
      summary: "一套底座，多种领域 Pack",
      content: "<!doctype html><html><body>架构</body></html>",
      sources: ["goal:tide"],
      evidence: ["file:verify.txt"],
      tags: ["tide"],
    },
  });
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.created, true);
  assert.equal(res.body.artifact.renderer, "html");
  assert.equal(res.body.artifact.status, "draft");
  assert.equal(res.body.artifact.revision, 1);

  res = await app.call("GET", "/api/artifacts");
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.count, 1);
  assert.equal(res.body.stats.humanFacing, 1);
  assert.equal(res.body.artifacts[0].id, "art-arch");
  assert.equal("content" in res.body.artifacts[0], false);

  res = await app.call("GET", "/api/artifacts", { query: { kind: "architecture", q: "Tide" } });
  assert.equal(res.body.count, 1);
  res = await app.call("GET", "/api/artifacts", { query: { kind: "report" } });
  assert.equal(res.body.count, 0);

  res = await app.call("GET", "/api/artifacts/:artifactId", { params: { artifactId: "art-arch" } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.artifact.content.includes("架构"), true);
  assert.equal(res.body.artifact.canPublish, false);
  assert.equal(res.body.reviews.length, 0);
  assert.equal(res.body.events.length, 1);
  assert.ok(res.body.renderer);

  res = await app.call("POST", "/api/artifacts/:artifactId/reviews", {
    params: { artifactId: "art-arch" },
    body: { decision: "approve", note: "可以发布" },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.artifact.status, "approved");
  assert.equal(res.body.reviewState.state, "approved");
  assert.equal(res.body.artifact.canPublish, true);

  res = await app.call("POST", "/api/artifacts/:artifactId/publish", { params: { artifactId: "art-arch" }, body: { note: "发布" } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.artifact.status, "published");
  assert.ok(res.body.artifact.publishedAt);

  res = await app.call("POST", "/api/artifacts/:artifactId/archive", { params: { artifactId: "art-arch" }, body: {} });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.artifact.status, "archived");
  res = await app.call("POST", "/api/artifacts/:artifactId/publish", { params: { artifactId: "art-arch" }, body: {} });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error, "ARTIFACT_ARCHIVED");
});

test("artifact routes: content change bumps revision, invalidates approval, gates publish and rejects stale reviews", async () => {
  const { app } = setup();
  await app.call("POST", "/api/artifacts", {
    body: { id: "art-spec", title: "规范 v1", kind: "spec", content: "# v1" },
  });
  let res = await app.call("POST", "/api/artifacts/:artifactId/reviews", {
    params: { artifactId: "art-spec" },
    body: { decision: "approve" },
  });
  assert.equal(res.body.reviewState.state, "approved");

  // Publish gate stops the new revision until it is re-approved.
  res = await app.call("POST", "/api/artifacts", {
    body: { id: "art-spec", content: "# v2", summary: "补充验收" },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.created, false);
  assert.equal(res.body.artifact.revision, 2);
  assert.equal(res.body.artifact.status, "draft");
  assert.equal(res.body.artifact.reviewState.state, "pending");
  assert.equal(res.body.artifact.canPublish, false);

  res = await app.call("POST", "/api/artifacts/:artifactId/publish", { params: { artifactId: "art-spec" }, body: {} });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error, "ARTIFACT_APPROVAL_REQUIRED");

  // A review pinned to the old revision is rejected as stale.
  res = await app.call("POST", "/api/artifacts/:artifactId/reviews", {
    params: { artifactId: "art-spec" },
    body: { decision: "approve", revision: 1 },
  });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error, "ARTIFACT_REVISION_STALE");

  res = await app.call("POST", "/api/artifacts/:artifactId/reviews", {
    params: { artifactId: "art-spec" },
    body: { decision: "request_change", note: "再补一段" },
  });
  assert.equal(res.body.artifact.status, "changes_requested");

  res = await app.call("POST", "/api/artifacts/:artifactId/reviews", {
    params: { artifactId: "art-spec" },
    body: { decision: "approve", note: "已修改" },
  });
  assert.equal(res.body.artifact.status, "approved");
  res = await app.call("POST", "/api/artifacts/:artifactId/publish", { params: { artifactId: "art-spec" }, body: {} });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.artifact.status, "published");
  assert.equal(res.body.artifact.revision, 2);

  res = await app.call("GET", "/api/artifacts/:artifactId", { params: { artifactId: "missing" } });
  assert.equal(res.statusCode, 404);
  assert.equal(res.body.error, "ARTIFACT_NOT_FOUND");
});

test("artifact routes: freshness probes the real file path and reports ok/modified/missing", async () => {
  const { app } = setup();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "artifact-routes-"));
  const file = path.join(dir, "arch.html");
  fs.writeFileSync(file, "<!doctype html><html><body>v1</body></html>", "utf8");
  const old = Date.now() - 60_000;
  fs.utimesSync(file, new Date(old), new Date(old));
  let res = await app.call("POST", "/api/artifacts", {
    body: { id: "art-file", title: "架构文件", kind: "architecture", path: file, content: "<!doctype html><html><body>v1</body></html>" },
  });
  assert.equal(res.statusCode, 201);
  res = await app.call("GET", "/api/artifacts/:artifactId", { params: { artifactId: "art-file" } });
  assert.equal(res.body.artifact.freshness.state, "ok");
  fs.rmSync(file);
  res = await app.call("GET", "/api/artifacts", { query: {} });
  assert.equal(res.body.artifacts[0].freshness.state, "missing");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("artifact routes: validates input and returns 400 on invalid payloads", async () => {
  const { app } = setup();
  let res = await app.call("POST", "/api/artifacts", { body: { kind: "architecture", content: "x" } });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "ARTIFACT_TITLE_REQUIRED");
  res = await app.call("POST", "/api/artifacts", { body: { title: "x", content: "y", kind: "bogus" } });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "ARTIFACT_KIND_INVALID");
  res = await app.call("POST", "/api/artifacts/:artifactId/reviews", { params: { artifactId: "nope" }, body: { decision: "approve" } });
  assert.equal(res.statusCode, 404);
});