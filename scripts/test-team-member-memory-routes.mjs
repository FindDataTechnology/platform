// team-builder story us-tb-member-memory-choice — HTTP 路由面测试：
//   · GET  /api/fleets/:id/members/:mid/memory             生效机制读面
//   · POST /api/fleets/:id/members/:mid/memory/access      读写裁决（拒绝也落决策记录）
//   · GET  /api/fleets/:id/members/:mid/memory/decisions   决策记录回查
//   · PATCH /api/fleets/:id/members/:mid                   写面同一套形状闸 + 团队授权闸
//
// Run: node --test scripts/test-team-member-memory-routes.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import express from "express";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "team-member-memory-routes-"));
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = tmpRoot;
process.env.DSH_HOME = path.join(tmpRoot, "dsh");
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });

const cron = await import("../cron.js");
const chatHistory = await import("../chat-history.js");
const { initDb } = await import("../db.js");
const engine = await import("../task-engine.js");
const { createFleetDatabase, setFleetDatabase } = await import("../server/routes/fleets-db.js");
const { createFleetRoutes } = await import("../server/routes/fleets.js");

await initDb();
await chatHistory.initChatHistory();
fs.writeFileSync(path.join(tmpRoot, "jobs.json"), "[]");
await engine.initTaskEngine({ broadcast: () => {}, runTurn: async () => ({ ok: true }), isBusy: () => false });

test.after(async () => {
  cron.shutdown?.();
  await engine.idle();
  await new Promise((r) => setTimeout(r, 50));
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

const TEAM_MEMORY = {
  stores: ["member", "fleet"],
  scopes: ["own", "shared"],
  writeAuthorities: ["private", "none"],
};
const JIA = {
  store: { home: "member" },
  read: { scope: "own" },
  write: { authority: "private" },
  guidance: "甲只记本岗专属区。",
};
const YI = {
  store: { home: "fleet" },
  read: { scope: "shared" },
  write: { authority: "none" },
  guidance: "乙只读 pack 共享。",
};

function fixture() {
  const db = createFleetDatabase({ file: path.join(tmpRoot, `fleets-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.db`) });
  setFleetDatabase(db);
  const fleet = db.createFleet({
    id: `fleet_${Math.random().toString(36).slice(2, 8)}`,
    name: "记忆机制团队",
    ownerEmail: "owner@test",
    memoryGrants: TEAM_MEMORY,
  });
  const jia = db.createMember({
    id: "jia",
    fleetId: fleet.id,
    title: "甲岗",
    parentId: null,
    targetKind: "persona",
    targetId: "persona-jia",
    kpiSlots: [],
    cadence: null,
    memory: JIA,
  });
  const yi = db.createMember({
    id: "yi",
    fleetId: fleet.id,
    title: "乙岗",
    parentId: null,
    targetKind: "persona",
    targetId: "persona-yi",
    kpiSlots: [],
    cadence: null,
    memory: YI,
  });
  return { db, fleet, jia, yi };
}

async function startServer() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { email: "owner@test", groups: [] };
    next();
  });
  createFleetRoutes(app, { authEnabled: false, cellUserEmail: "owner@test", fleetTargetResolver: () => ({ alive: true, label: "persona" }) });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (method, p, body) =>
    fetch(`${base}${p}`, {
      method,
      headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  return { server, call };
}

test("A1 route: 生效机制读面 + 乙读共享成功、读甲专属区被拒并留下决策记录", async () => {
  const { fleet, jia, yi } = fixture();
  const { server, call } = await startServer();
  try {
    const jiaView = await call("GET", `/api/fleets/${fleet.id}/members/${jia.id}/memory`);
    assert.equal(jiaView.status, 200);
    assert.equal(jiaView.body.effective.storeHome, "member");
    assert.equal(jiaView.body.effective.readScope, "own");
    assert.equal(jiaView.body.effective.writeAuthority, "private");
    assert.equal(jiaView.body.namespaces.own, `d/${fleet.id}/jia`);
    assert.equal(jiaView.body.namespaces.shared, `d/${fleet.id}/shared`);

    const yiView = await call("GET", `/api/fleets/${fleet.id}/members/${yi.id}/memory`);
    assert.equal(yiView.status, 200);
    assert.equal(yiView.body.effective.storeHome, "fleet");
    assert.equal(yiView.body.effective.readScope, "shared");
    assert.equal(yiView.body.effective.writeAuthority, "none");

    // 乙读 pack 共享成功
    const sharedRead = await call("POST", `/api/fleets/${fleet.id}/members/${yi.id}/memory/access`, {
      action: "read",
      targetNamespace: `d/${fleet.id}/shared`,
    });
    assert.equal(sharedRead.status, 200);
    assert.equal(sharedRead.body.allowed, true);
    assert.equal(sharedRead.body.layer, "shared");

    // 乙读甲专属区被拒（403），且落一条决策记录
    const siblingRead = await call("POST", `/api/fleets/${fleet.id}/members/${yi.id}/memory/access`, {
      action: "read",
      targetNamespace: `d/${fleet.id}/jia`,
    });
    assert.equal(siblingRead.status, 403);
    assert.equal(siblingRead.body.allowed, false);
    assert.equal(siblingRead.body.reason, "sibling_own_memory_forbidden");
    assert.equal(siblingRead.body.layer, "other_member_own");

    // 乙只读：写 pack 共享被拒
    const sharedWrite = await call("POST", `/api/fleets/${fleet.id}/members/${yi.id}/memory/access`, {
      action: "write",
      targetNamespace: `d/${fleet.id}/shared`,
    });
    assert.equal(sharedWrite.status, 403);
    assert.equal(sharedWrite.body.reason, "member_memory_read_only");

    // 决策记录可回查：拒的那条在
    const decisions = await call("GET", `/api/fleets/${fleet.id}/members/${yi.id}/memory/decisions`);
    assert.equal(decisions.status, 200);
    const denied = decisions.body.decisions.find((d) => d.target === `d/${fleet.id}/jia` && d.action === "read");
    assert.ok(denied, "读甲专属区被拒后留下决策记录");
    assert.equal(denied.verdict, "deny");
    assert.equal(denied.reason, "sibling_own_memory_forbidden");
    assert.equal(denied.layer, "other_member_own");
  } finally {
    server.close();
  }
});

test("A2 route: PATCH 岗位 memory 的未知 store / 超授权 scope 被拒并指名岗位与字段", async () => {
  const { db, fleet, jia } = fixture();
  const { server, call } = await startServer();
  try {
    const badStore = await call("PATCH", `/api/fleets/${fleet.id}/members/${jia.id}`, {
      memory: { store: { home: "unknown-store" }, read: { scope: "own" } },
    });
    assert.equal(badStore.status, 400);
    assert.equal(badStore.body.code, "fleet_member_memory_invalid");
    assert.match(badStore.body.error, /member '甲岗'/);
    assert.match(badStore.body.error, /memory\.store\.home/);
    assert.match(badStore.body.error, /unknown-store/);

    const overScope = await call("PATCH", `/api/fleets/${fleet.id}/members/${jia.id}`, {
      memory: { store: { home: "member" }, read: { scope: "person" } },
    });
    assert.equal(overScope.status, 400);
    assert.equal(overScope.body.code, "team_memory_exceeds_team_grant");
    assert.match(overScope.body.error, /甲岗/);
    assert.match(overScope.body.error, /memory\.read\.scope 'person'/);
    assert.deepEqual(overScope.body.exceeding, ["memory.read.scope:person"]);
    assert.match(overScope.body.error, /不静默降级/);
    assert.deepEqual(db.getMember(jia.id).memory, JIA, "被拒的 PATCH 不改写既有声明");

    // 合法收窄：PATCH 后读面生效值随之变化
    const narrowed = await call("PATCH", `/api/fleets/${fleet.id}/members/${jia.id}`, {
      memory: { store: { home: "member" }, read: { scope: "own" }, write: { authority: "private" }, guidance: "甲只记本岗专属区。" },
    });
    assert.equal(narrowed.status, 200);
    assert.equal(narrowed.body.member.memoryMechanism.readScope, "own");
    assert.equal(db.getMember(jia.id).memory.guidance, "甲只记本岗专属区。");
  } finally {
    server.close();
  }
});