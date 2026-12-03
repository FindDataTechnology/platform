// Team shared memory → team knowledge draft
// (openspec: promote-team-memory-to-team-knowledge).
//
// Pins the four things the change adds on top of personal promotion:
//   · the source is `memory:fleet:<fleetId>:<path>` and the draft carries the
//     team's knowledge space (`project`)
//   · re-promotion is idempotent by that source
//   · a draft is written, never auto-raised to verified
//   · cross-team targets and non-authorized callers are refused without a write
//
//   node --test scripts/test-team-memory-promotion.mjs

import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { promoteMemoryPage, PromotionNotFound } from "../memory-promote.js";
import * as knowledge from "../knowledge-store.js";
import { registerMemoryRoutes } from "../server/routes/memory.js";
import { createFleetDatabase, setFleetDatabase } from "../server/routes/fleets-db.js";

const dirs = [];
const realFetch = globalThis.fetch;

function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function withEnv(vars, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
}

function memoryEnv() {
  const data = tempDir("paas-team-memory-");
  const platform = tempDir("paas-team-knowledge-");
  return {
    CELL_MEMORY_ENABLED: "1",
    CELL_MEMORY_URL: "http://fdmem.test",
    CELL_MEMORY_PLATFORM_TOKEN: "platform-token",
    CELL_MEMORY_DATA: data,
    PLATFORM_DATA_DIR: platform,
    KNOWLEDGE_DIR: undefined,
  };
}

function fakeApp() {
  const routes = new Map();
  const app = { get: (p, h) => routes.set(`GET ${p}`, h), post: (p, h) => routes.set(`POST ${p}`, h) };
  return { app, routes };
}

function makeRes() {
  const res = { statusCode: 200, body: undefined };
  res.status = (n) => { res.statusCode = n; return res; };
  res.json = (doc) => { res.body = doc; return res; };
  return res;
}

async function call(routes, method, pathname, { body, user } = {}) {
  const handler = routes.get(`${method} ${pathname}`);
  assert.ok(handler, `route ${method} ${pathname} registered`);
  const res = makeRes();
  await handler({ user, body: body ?? {} }, res);
  return res;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  setFleetDatabase(null); // next getFleetDatabase() opens the default again
  while (dirs.length) fs.rmSync(dirs.pop(), { recursive: true, force: true });
});

const page = { frontmatter: { title: "Team decision", type: "fact" }, body: "Settle on option B." };

test("团队晋升写出 draft、来源 memory:fleet:<id>:<path>、归属团队知识空间", async () => {
  await withEnv(memoryEnv(), async () => {
    const out = await promoteMemoryPage({
      cfg: { url: "http://fdmem.test" },
      token: "fleet-token",
      path: "facts/decision.md",
      project: "team-a",
      resource: "memory:fleet:f1:facts/decision.md",
      readPage: async () => page,
    });
    assert.equal(out.created, true);
    assert.equal(out.frontmatter.status, "draft", "写的是 draft");
    assert.equal(out.frontmatter.project, "team-a", "落在团队知识空间");
    assert.equal(out.frontmatter.sources[0].resource, "memory:fleet:f1:facts/decision.md");
    assert.equal(out.frontmatter.verified, undefined, "不自动提升信任档");
    assert.equal(knowledge.listConcepts().length, 1);
  });
});

test("同一团队页重复晋升幂等：返回既有条目、数量不变", async () => {
  await withEnv(memoryEnv(), async () => {
    const args = {
      cfg: { url: "http://fdmem.test" },
      token: "fleet-token",
      path: "facts/decision.md",
      project: "team-a",
      resource: "memory:fleet:f1:facts/decision.md",
      readPage: async () => page,
    };
    await promoteMemoryPage(args);
    const second = await promoteMemoryPage(args);
    assert.equal(second.created, false);
    assert.equal(knowledge.listConcepts().length, 1);
  });
});

test("页不存在/读取失败不写空草稿", async () => {
  await withEnv(memoryEnv(), async () => {
    await assert.rejects(
      promoteMemoryPage({
        cfg: { url: "http://fdmem.test" },
        token: "fleet-token",
        path: "missing.md",
        project: "team-a",
        resource: "memory:fleet:f1:missing.md",
        readPage: async () => { throw new PromotionNotFound("memory page not found"); },
      }),
      PromotionNotFound,
    );
    assert.equal(knowledge.listConcepts().length, 0);
  });
});

function fleetFixture(privacy = { ownerEmail: "owner@team.test" }) {
  const dir = tempDir("paas-team-fleets-");
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  db.createFleet({ id: "f1", name: "Team One", ownerEmail: privacy.ownerEmail, state: "active" });
  setFleetDatabase(db);
  return db;
}

function registerCtx() {
  const { app, routes } = fakeApp();
  const promoted = [];
  registerMemoryRoutes({
    app,
    fleetKnowledgeProfile: () => ({ ok: true, profile: { project: "team-a" } }),
    promoteMemoryPage: async (args) => { promoted.push(args); return { id: "memory/x", created: true }; },
  });
  return { routes, promoted };
}

test("跨团队目标被拒，不写任何条目", async () => {
  fleetFixture();
  await withEnv(memoryEnv(), async () => {
    const { routes, promoted } = registerCtx();
    const res = await call(routes, "POST", "/api/memory/fleet-promote", {
      user: { email: "owner@team.test" },
      body: { fleetId: "f1", path: "facts/decision.md", project: "team-b" },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.code, "cross_team");
    assert.equal(promoted.length, 0);
  });
});

test("非授权成员被拒；团队主人可晋升", async () => {
  fleetFixture();
  await withEnv(memoryEnv(), async () => {
    const { routes, promoted } = registerCtx();
    const denied = await call(routes, "POST", "/api/memory/fleet-promote", {
      user: { email: "member@team.test" },
      body: { fleetId: "f1", path: "facts/decision.md" },
    });
    assert.equal(denied.statusCode, 403);
    assert.equal(denied.body.code, "not_authorized");
    assert.equal(promoted.length, 0);

    globalThis.fetch = async () => ({ ok: true, json: async () => ({ token: "fleet-tok" }) });
    const ok = await call(routes, "POST", "/api/memory/fleet-promote", {
      user: { email: "owner@team.test" },
      body: { fleetId: "f1", path: "facts/decision.md" },
    });
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.body.created, true);
    assert.equal(promoted.length, 1);
    assert.equal(promoted[0].project, "team-a");
    assert.equal(promoted[0].resource, "memory:fleet:f1:facts/decision.md");
  });
});

test("显式放行的成员可晋升（MEMORY_FLEET_PROMOTE_MEMBERS）", async () => {
  fleetFixture();
  await withEnv({ ...memoryEnv(), MEMORY_FLEET_PROMOTE_MEMBERS: "member@team.test" }, async () => {
    const { routes, promoted } = registerCtx();
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ token: "fleet-tok" }) });
    const res = await call(routes, "POST", "/api/memory/fleet-promote", {
      user: { email: "member@team.test" },
      body: { fleetId: "f1", path: "facts/decision.md" },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(promoted.length, 1);
  });
});
