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

test("artifact routes: A1 draft edits stay off the online version and draft remains previewable", async () => {
  const { app } = setup();
  let res = await app.call("POST", "/api/artifacts", {
    body: {
      id: "art-a1-board",
      title: "收入看板",
      kind: "dashboard",
      content: "<!doctype html><html><body><h1>线上 v1</h1></body></html>",
    },
  });
  assert.equal(res.statusCode, 201);
  res = await app.call("POST", "/api/artifacts/:artifactId/reviews", {
    params: { artifactId: "art-a1-board" },
    body: { decision: "approve", note: "初版通过" },
  });
  assert.equal(res.statusCode, 200);
  res = await app.call("POST", "/api/artifacts/:artifactId/publish", {
    params: { artifactId: "art-a1-board" },
    body: { note: "上线 v1" },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.published.version, "r1");
  assert.equal(res.body.hasUnpublishedChanges, false);

  // Edit the draft twice without publishing: online stays at r1.
  res = await app.call("POST", "/api/artifacts", {
    body: { id: "art-a1-board", content: "<!doctype html><html><body><h1>草稿 v2</h1></body></html>" },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.artifact.revision, 2);
  assert.equal(res.body.artifact.status, "draft");
  assert.equal(res.body.artifact.hasUnpublishedChanges, true);
  assert.equal(res.body.artifact.publishedVersion, "r1");
  assert.match(res.body.artifact.published.content, /线上 v1/);
  assert.match(res.body.draft.content, /草稿 v2/);
  assert.match(res.body.published.content, /线上 v1/);

  res = await app.call("POST", "/api/artifacts", {
    body: { id: "art-a1-board", content: "<!doctype html><html><body><h1>草稿 v3</h1></body></html>" },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.artifact.revision, 3);

  // Detail and dedicated preview endpoints show the latest draft while the
  // online/published endpoint still serves r1.
  res = await app.call("GET", "/api/artifacts/:artifactId", { params: { artifactId: "art-a1-board" } });
  assert.equal(res.statusCode, 200);
  assert.match(res.body.artifact.content, /草稿 v3/);
  assert.match(res.body.draft.content, /草稿 v3/);
  assert.match(res.body.published.content, /线上 v1/);
  assert.equal(res.body.published.version, "r1");
  assert.equal(res.body.hasUnpublishedChanges, true);

  res = await app.call("GET", "/api/artifacts/:artifactId/draft", { params: { artifactId: "art-a1-board" } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.previewable, true);
  assert.match(res.body.draft.content, /草稿 v3/);
  assert.equal(res.body.draft.revision, 3);

  res = await app.call("GET", "/api/artifacts/:artifactId/published", { params: { artifactId: "art-a1-board" } });
  assert.equal(res.statusCode, 200);
  assert.match(res.body.published.content, /线上 v1/);
  assert.equal(res.body.published.version, "r1");

  res = await app.call("GET", "/api/artifacts", { query: {} });
  assert.equal(res.body.artifacts[0].publishedVersion, "r1");
  assert.equal(res.body.artifacts[0].hasUnpublishedChanges, true);

  // Explicit publish promotes r3 after approval.
  await app.call("POST", "/api/artifacts/:artifactId/reviews", {
    params: { artifactId: "art-a1-board" },
    body: { decision: "approve" },
  });
  res = await app.call("POST", "/api/artifacts/:artifactId/publish", { params: { artifactId: "art-a1-board" }, body: {} });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.artifact.version, "r3");
  assert.equal(res.body.hasUnpublishedChanges, false);
  assert.match(res.body.published.content, /草稿 v3/);
  res = await app.call("GET", "/api/artifacts/:artifactId/published", { params: { artifactId: "art-a1-board" } });
  assert.match(res.body.published.content, /草稿 v3/);
  assert.equal(res.body.published.version, "r3");
});

test("artifact routes: legacy published artifact without snapshot keeps its online version through draft edits", async () => {
  const { app, store } = setup();
  const onlineV1 = "<!doctype html><html><body>线上旧版 v1</body></html>";
  let res = await app.call("POST", "/api/artifacts", {
    body: { id: "art-legacy-a1", title: "旧产物", kind: "dashboard", content: onlineV1 },
  });
  assert.equal(res.statusCode, 201);
  await app.call("POST", "/api/artifacts/:artifactId/reviews", {
    params: { artifactId: "art-legacy-a1" },
    body: { decision: "approve" },
  });
  res = await app.call("POST", "/api/artifacts/:artifactId/publish", {
    params: { artifactId: "art-legacy-a1" },
    body: {},
  });
  assert.equal(res.body.published.version, "r1");

  // A row published before the draft/published split only has status=published.
  store._dropPublishedSnapshot({ tenantId: "t1", artifactId: "art-legacy-a1" });
  res = await app.call("GET", "/api/artifacts/:artifactId/published", { params: { artifactId: "art-legacy-a1" } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.published.version, "r1");
  assert.match(res.body.published.content, /线上旧版 v1/);

  // List backfill also reports the live version.
  store._dropPublishedSnapshot({ tenantId: "t1", artifactId: "art-legacy-a1" });
  res = await app.call("GET", "/api/artifacts", { query: {} });
  assert.equal(res.body.artifacts[0].publishedVersion, "r1");
  assert.equal(res.body.artifacts[0].hasUnpublishedChanges, false);

  // Even when the first access after upgrade is a draft edit, the legacy live
  // snapshot is materialized first and the draft does not erase it.
  store._dropPublishedSnapshot({ tenantId: "t1", artifactId: "art-legacy-a1" });
  res = await app.call("POST", "/api/artifacts", {
    body: { id: "art-legacy-a1", content: "<!doctype html><html><body>草稿 v2</body></html>" },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.artifact.revision, 2);
  assert.equal(res.body.artifact.status, "draft");
  assert.equal(res.body.artifact.hasUnpublishedChanges, true);
  assert.equal(res.body.published.version, "r1");
  assert.match(res.body.published.content, /线上旧版 v1/);

  res = await app.call("GET", "/api/artifacts/:artifactId/published", { params: { artifactId: "art-legacy-a1" } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.published.version, "r1");
  assert.match(res.body.published.content, /线上旧版 v1/);
});

test("artifact routes: A2 spec-invalid draft is rejected at publish with field errors, online stays old", async () => {
  const { app } = setup();
  const validContent = JSON.stringify({ panels: [{ id: "p1", title: "收入" }] });
  const invalidContent = JSON.stringify({ panels: [{ id: "p2" }] });
  let res = await app.call("POST", "/api/artifacts", {
    body: { id: "art-a2-board", title: "经营看板", kind: "dashboard", content: validContent },
  });
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.artifact.renderer, "json");
  await app.call("POST", "/api/artifacts/:artifactId/reviews", {
    params: { artifactId: "art-a2-board" },
    body: { decision: "approve" },
  });
  res = await app.call("POST", "/api/artifacts/:artifactId/publish", {
    params: { artifactId: "art-a2-board" },
    body: { note: "上线 v1" },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.published.version, "r1");

  // Draft with non-compliant structure saves freely, but publish rejects it
  // and names the offending field. Online stays at r1.
  res = await app.call("POST", "/api/artifacts", {
    body: { id: "art-a2-board", content: invalidContent },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.artifact.revision, 2);
  assert.equal(res.body.artifact.status, "draft");
  assert.equal(res.body.artifact.canPublish, false);
  assert.equal(res.body.artifact.publishGate.reason, "ARTIFACT_SPEC_INVALID");

  res = await app.call("POST", "/api/artifacts/:artifactId/publish", {
    params: { artifactId: "art-a2-board" },
    body: {},
  });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "ARTIFACT_SPEC_INVALID");
  assert.ok(res.body.fields.includes("content.panels[0].title"), JSON.stringify(res.body));
  assert.ok(res.body.errors.some((e) => e.field === "content.panels[0].title"), JSON.stringify(res.body));
  res = await app.call("GET", "/api/artifacts/:artifactId/published", { params: { artifactId: "art-a2-board" } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.published.version, "r1");
  assert.match(res.body.published.content, /"title":"收入"/);

  // Even after approval, publish still fails on spec and online stays old.
  await app.call("POST", "/api/artifacts/:artifactId/reviews", {
    params: { artifactId: "art-a2-board" },
    body: { decision: "approve" },
  });
  res = await app.call("POST", "/api/artifacts/:artifactId/publish", {
    params: { artifactId: "art-a2-board" },
    body: {},
  });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "ARTIFACT_SPEC_INVALID");
  res = await app.call("GET", "/api/artifacts/:artifactId", { params: { artifactId: "art-a2-board" } });
  assert.equal(res.body.published.version, "r1");
  assert.match(res.body.published.content, /"title":"收入"/);
  assert.equal(res.body.hasUnpublishedChanges, true);

  // Fix the draft spec and publish succeeds.
  res = await app.call("POST", "/api/artifacts", {
    body: {
      id: "art-a2-board",
      content: JSON.stringify({ panels: [{ id: "p2", title: "订单" }] }),
    },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.artifact.publishGate.reason, "ARTIFACT_APPROVAL_REQUIRED");
  await app.call("POST", "/api/artifacts/:artifactId/reviews", {
    params: { artifactId: "art-a2-board" },
    body: { decision: "approve" },
  });
  res = await app.call("POST", "/api/artifacts/:artifactId/publish", {
    params: { artifactId: "art-a2-board" },
    body: {},
  });
  assert.equal(res.statusCode, 200);
  assert.match(res.body.published.content, /"title":"订单"/);
  assert.equal(res.body.hasUnpublishedChanges, false);
});

test("artifact routes: spec validation names fields for form and record-view drafts", async () => {
  const { app } = setup();
  let res = await app.call("POST", "/api/artifacts", {
    body: { id: "art-form", title: "录入表单", kind: "form", content: JSON.stringify({ fields: [{ name: "amount", type: "number" }] }) },
  });
  assert.equal(res.statusCode, 201);
  res = await app.call("POST", "/api/artifacts", {
    body: { id: "art-form", spec: { fields: [{ name: "amount" }] } },
  });
  assert.equal(res.statusCode, 200);
  res = await app.call("POST", "/api/artifacts/:artifactId/publish", { params: { artifactId: "art-form" }, body: {} });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "ARTIFACT_SPEC_INVALID");
  assert.ok(res.body.fields.includes("spec.fields[0].type"));

  res = await app.call("POST", "/api/artifacts", {
    body: {
      id: "art-rec",
      title: "订单详情",
      kind: "record-view",
      content: JSON.stringify({ fields: [{ name: "orderId", type: "string" }] }),
    },
  });
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.artifact.kindLabel, "单记录页");
});

test("artifact routes A1: dashboard panels expose fetch time and kept panels go stale after refresh", async () => {
  const { app } = setup();
  const t1 = "2026-12-05T08:00:00.000Z";
  const t2 = "2026-12-05T09:00:00.000Z";
  const content = (revenueAt, ordersAt, kept) =>
    JSON.stringify({
      panels: [
        { id: "revenue", title: "收入", type: "number", fetchedAt: revenueAt, value: 100 },
        { id: "orders", title: "订单", type: "number", fetchedAt: ordersAt, value: 42, ...(kept ? { kept: true } : {}) },
      ],
    });

  let res = await app.call("POST", "/api/artifacts", {
    body: { id: "art-panel-a1", title: "经营看板", kind: "dashboard", content: content(t1, t1, false) },
  });
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.artifact.panelFreshness.total, 2);
  assert.equal(res.body.artifact.panelFreshness.stale, 0);
  assert.equal(res.body.artifact.panelFreshness.panels.find((p) => p.id === "revenue").fetchedAtIso, t1);
  assert.equal(res.body.artifact.panelFreshness.panels.find((p) => p.id === "orders").fetchedAtLabel, t1);

  await app.call("POST", "/api/artifacts/:artifactId/reviews", {
    params: { artifactId: "art-panel-a1" },
    body: { decision: "approve" },
  });
  res = await app.call("POST", "/api/artifacts/:artifactId/publish", {
    params: { artifactId: "art-panel-a1" },
    body: { note: "首发" },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.published.panelFreshness.stale, 0);

  // Refresh the draft: revenue moves to t2, orders stays on its old t1 snapshot.
  res = await app.call("POST", "/api/artifacts", {
    body: { id: "art-panel-a1", content: content(t2, t1, true) },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.artifact.revision, 2);
  assert.equal(res.body.artifact.hasUnpublishedChanges, true);
  const refreshed = res.body.artifact.panelFreshness;
  assert.equal(refreshed.total, 2);
  assert.equal(refreshed.fresh, 1);
  assert.equal(refreshed.stale, 1);
  const revenue = refreshed.panels.find((p) => p.id === "revenue");
  const orders = refreshed.panels.find((p) => p.id === "orders");
  assert.equal(revenue.state, "fresh");
  assert.equal(revenue.fetchedAtIso, t2);
  assert.equal(revenue.fetchedAtLabel, t2);
  assert.equal(orders.state, "stale");
  assert.equal(orders.stale, true);
  assert.equal(orders.fetchedAtIso, t1, "stale panel reports its real old fetch time");
  assert.ok(orders.badges.includes("陈旧"));

  res = await app.call("GET", "/api/artifacts/:artifactId", { params: { artifactId: "art-panel-a1" } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.artifact.panelFreshness.stale, 1);
  assert.equal(res.body.draft.panelFreshness.panels.find((p) => p.id === "orders").state, "stale");
  assert.equal(res.body.published.panelFreshness.panels.find((p) => p.id === "orders").fetchedAtIso, t1);

  res = await app.call("GET", "/api/artifacts", { query: {} });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.artifacts[0].panelFreshness.stale, 1);
  assert.equal(res.body.artifacts[0].panelFreshness.panels.find((p) => p.id === "revenue").fetchedAtIso, t2);
});

test("artifact routes A2: panel snapshot without fetch time is exposed as 时间未知", async () => {
  const { app } = setup();
  let res = await app.call("POST", "/api/artifacts", {
    body: {
      id: "art-panel-a2",
      title: "口径看板",
      kind: "dashboard",
      content: JSON.stringify({
        panels: [
          { id: "known", title: "收入", fetchedAt: "2026-12-05T08:00:00Z" },
          { id: "unknown", title: "订单" },
        ],
      }),
    },
  });
  assert.equal(res.statusCode, 201);
  const view = res.body.artifact.panelFreshness;
  assert.equal(view.total, 2);
  assert.equal(view.unknown, 1);
  const unknown = view.panels.find((p) => p.id === "unknown");
  assert.equal(unknown.state, "unknown");
  assert.equal(unknown.timeUnknown, true);
  assert.equal(unknown.fresh, false);
  assert.equal(unknown.fetchedAtIso, null);
  assert.equal(unknown.fetchedAtLabel, "时间未知");
  assert.equal(unknown.timeLabel, "时间未知");
  assert.ok(unknown.badges.includes("时间未知"));

  res = await app.call("GET", "/api/artifacts/:artifactId", { params: { artifactId: "art-panel-a2" } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.artifact.panelFreshness.panels.find((p) => p.id === "unknown").timeLabel, "时间未知");
  res = await app.call("GET", "/api/artifacts", { query: {} });
  assert.equal(res.body.artifacts[0].panelFreshness.unknown, 1);
});

test("artifacts page renders panel fetch times, stale badges and 时间未知", () => {
  const html = fs.readFileSync(new URL("./web/public/artifacts.html", import.meta.url), "utf8");
  assert.match(html, /panelFreshness/);
  assert.match(html, /previewPanels/);
  assert.match(html, /时间未知/);
  assert.match(html, /陈旧/);
  assert.match(html, /取数时间/);
});