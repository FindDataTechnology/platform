// ── Surface composition: candidate store, owner-only REST, MCP tool ─────────
// node --test server/surface-composition.test.js
//
// Proves the structural boundary from both sides:
//   1. an AI-stamped caller can propose but gets 403 on accept/lock/fork;
//   2. the MCP tool list has exactly ONE action and no decision action is
//      dispatchable — even if a caller asks for "accept"/"lock"/"fork".

import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import express from "express";

// DB_PATH must land before db.js is evaluated; static imports hoist, so the
// modules that bind it are imported dynamically below.
process.env.DB_PATH = `/tmp/wt-fsc-surface-test-${process.pid}.db`;
const dbModule = await import("../db.js");
const { createSurfaceRoutes } = await import("./surface-routes.js");
const { TOOLS, dispatchTool } = await import("./surface-mcp.js");
const { surfaceCandidateStore, checkEvidence } = await import("./surface-candidates.js");

const SPEC = {
  id: "team-view",
  audience: "human",
  items: ["federated:packA:kpi"],
  layout: [{ block: "kpi", params: { window: "7d" } }],
  mutability: "locked",
  authored_by: "ai",
  version: 1,
};
const EVIDENCE = { source: "run r1 exposed the missing KPI", fixed: "adds the KPI block", boundary: "this team only" };

let server;
let base;
let store;

before(async () => {
  await dbModule.initDb();
  dbModule.upsertInstalledPack({ packId: "packA", name: "packA", version: "1", manifest: { console: { blocks: [{ block: "team" }] } }, source: "test" });
  store = surfaceCandidateStore();

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { email: req.headers["x-test-user"] ?? "owner@local", groups: [] };
    next();
  });
  createSurfaceRoutes(app, { authEnabled: true });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  try { dbModule.getDb().close(); } catch { /* already closed */ }
});

async function call(method, path, { user = "owner@local", body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json", "x-test-user": user },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

test("缺证据三元组被结构化拒绝并点名字段", () => {
  const r = checkEvidence({ source: "x" });
  assert.equal(r.ok, false);
  assert.equal(r.code, "EVIDENCE_REQUIRED");
  assert.deepEqual(r.fields, ["fixed", "boundary"]);
  const out = store.propose({ packId: "packA", surfaceSpec: SPEC, evidence: { source: "x" } });
  assert.equal(out.code, "EVIDENCE_REQUIRED");
  assert.equal(store.listCandidates({ packId: "packA" }).length, 0, "被拒的候选不落库");
});

test("MCP only: 工具面只暴露 surface_compose，accept/lock/fork 不可 dispatch", async () => {
  assert.deepEqual(TOOLS.map((t) => t.name), ["surface_compose"]);
  assert.ok(!TOOLS.some((t) => /accept|lock|fork/i.test(t.name)));
  for (const name of ["accept", "lock", "fork", "surface_accept", "surface_lock", "surface_fork"]) {
    const out = await dispatchTool(name, {});
    assert.equal(out.isError, true, `${name} 必须不可达`);
    assert.match(out.content[0].text, /unknown tool/);
  }
  const calls = [];
  const out = await dispatchTool("surface_compose", { packId: "packA", surfaceSpec: SPEC, evidence: EVIDENCE },
    async (method, path, body) => { calls.push([method, path, body]); return { candidate: { id: "c1" } }; });
  assert.equal(out.isError, undefined);
  assert.deepEqual(calls.map(([m, p]) => `${m} ${p}`), ["POST /api/surface-candidates/propose"], "工具只能打 /propose");
});

test("AI stamp 可落候选，但 accept/lock/fork 全部 403（owner-only）", async () => {
  const proposed = await call("POST", "/api/surface-candidates/propose", {
    user: "agent@internal",
    body: { packId: "packA", surfaceSpec: SPEC, evidence: EVIDENCE },
  });
  assert.equal(proposed.status, 201, JSON.stringify(proposed.body));
  const id = proposed.body.candidate.id;
  assert.equal(proposed.body.candidate.status, "candidate");

  const activeBefore = await call("GET", "/api/surface-candidates/active?packId=packA&surfaceId=team-view", { user: "agent@internal" });
  assert.equal(activeBefore.body.state, "default", "提议不生效");

  for (const action of ["accept", "lock", "fork"]) {
    const denied = await call("POST", `/api/surface-candidates/candidates/${id}/${action}`, { user: "agent@internal" });
    assert.equal(denied.status, 403, `${action} 不该被 AI stamp 触达`);
    assert.equal(denied.body.code, "OWNER_ONLY");
  }
  // 结构层面也没有别的路径能到 decision：列出的路由里没有 accept/lock/fork 之外的写。
  assert.equal(store.getCandidate(id).status, "candidate", "三次被拒后仍只是候选");
});

test("owner accept → 读面呈现覆盖后的 surface 且标注「已覆盖」", async () => {
  const proposed = await call("POST", "/api/surface-candidates/propose", {
    body: { packId: "packA", surfaceSpec: { ...SPEC, id: "accepted-view", version: 2 }, evidence: EVIDENCE },
  });
  const id = proposed.body.candidate.id;
  const accepted = await call("POST", `/api/surface-candidates/candidates/${id}/accept`);
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  const active = await call("GET", "/api/surface-candidates/active?packId=packA&surfaceId=accepted-view");
  assert.equal(active.body.state, "overridden");
  assert.equal(active.body.surface.id, "accepted-view");
  assert.equal(active.body.surface.version, 2);
  assert.equal(active.body.dashboard.state, "present", "默认声明仍保留可回退");
});

test("fork 新建候选并写 lineage，原件不动", async () => {
  const proposed = await call("POST", "/api/surface-candidates/propose", {
    body: { packId: "packA", surfaceSpec: { ...SPEC, id: "fork-source" }, evidence: EVIDENCE },
  });
  const id = proposed.body.candidate.id;
  const out = await call("POST", `/api/surface-candidates/candidates/${id}/fork`);
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.equal(out.body.forked.surfaceSpec.version, SPEC.version + 1);
  assert.match(store.getCandidate(id).lineage.forkId, /^sc_/);
  assert.equal(store.getCandidate(id).status, "forked");
});
