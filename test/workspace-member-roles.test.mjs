// Workspace member roles E2E (yizuo us-yz-member-roles A1/A2):
// owner assigns viewer/operator roles; a viewer is refused 403 (state stays
// untouched) on run triggers and roster edits; an operator performs the same
// actions successfully. Real express loopback + real sqlite fleet store.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import express from "express";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "workspace-member-roles-"));
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = tmpRoot;
process.env.DSH_HOME = path.join(tmpRoot, "dsh");
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });

const cron = await import("../cron.js");
const chatHistory = await import("../chat-history.js");
const dbModule = await import("../db.js");
const engine = await import("../task-engine.js");
const { createFleetDatabase, setFleetDatabase } = await import("../server/routes/fleets-db.js");
const { createFleetRoutes } = await import("../server/routes/fleets.js");

await dbModule.initDb();
await chatHistory.initChatHistory();
fs.writeFileSync(path.join(tmpRoot, "jobs.json"), "[]");
await engine.initTaskEngine({
  broadcast: () => {},
  runTurn: async () => ({ ok: true }),
  isBusy: () => false,
});

test.after(async () => {
  if (server) await new Promise((r) => server.close(r));
  try {
    fleetDb?.close?.();
  } catch {
    /* already closed */
  }
  cron.shutdown?.();
  await engine.idle();
  await new Promise((r) => setTimeout(r, 50));
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

let fleetDb;
let server;
let base;
let fleetId;

const OWNER = { email: "owner@test", groups: [] };
const VIEWER = { email: "viewer@test", groups: [] };
const OPERATOR = { email: "operator@test", groups: [] };
const STRANGER = { email: "stranger@test", groups: [] };
const ADMIN = { email: "admin@test", groups: [] };

async function call(method, p, { body, user = OWNER } = {}) {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(user ? { "x-test-user": user.email } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-JSON */
  }
  return { status: res.status, text, json };
}

beforeEach(async () => {
  if (server) await new Promise((r) => server.close(r));
  fleetDb = createFleetDatabase({
    file: path.join(tmpRoot, `fleets-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.db`),
  });
  setFleetDatabase(fleetDb);
  fleetId = "fleet-roles";
  fleetDb.createFleet({ id: fleetId, name: "Roles Team", ownerEmail: OWNER.email, state: "paused" });
  fleetDb.createMember({
    id: "member-1",
    fleetId,
    title: "Researcher",
    targetKind: "persona",
    targetId: "persona-1",
    kpiSlots: [],
    cadence: { cron: "0 9 * * *", tz: null, promptTemplate: "run the daily round", enabled: false },
  });
  const app = express();
  app.use(express.json());
  // authEnabled=true: resolveUser reads req.user set here from x-test-user.
  app.use((req, _res, next) => {
    const email = req.headers["x-test-user"];
    req.user = email ? { email: String(email), groups: [] } : null;
    next();
  });
  createFleetRoutes(
    app,
    {
      authEnabled: true,
      cellUserEmail: OWNER.email,
      isAdminUser: (u) => u?.email === ADMIN.email,
      fleetTargetResolver: () => ({ alive: true, label: "persona-1", clusterName: null }),
    },
  );
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  // Seed roles through the real route (owner assigns).
  const v = await call("PUT", `/api/fleets/${fleetId}/member-roles/${VIEWER.email}`, { body: { role: "viewer" } });
  assert.equal(v.status, 200, v.text);
  const o = await call("PUT", `/api/fleets/${fleetId}/member-roles/${OPERATOR.email}`, { body: { role: "operator" } });
  assert.equal(o.status, 200, o.text);
});

test("A1: viewer 触发运行/改编制一律 403（workspace_viewer_read_only），团队状态无变化；查看面仍可读", async () => {
  const before = await call("GET", `/api/fleets/${fleetId}`, { user: OWNER });
  assert.equal(before.status, 200, before.text);
  const fleetBefore = before.json.fleet;
  const memberBefore = before.json.members[0];
  assert.equal(fleetBefore.state, "paused");
  assert.equal(memberBefore.title, "Researcher");

  // 触发团队运行 → 403
  const start = await call("POST", `/api/fleets/${fleetId}/start`, { user: VIEWER });
  assert.equal(start.status, 403, start.text);
  assert.equal(start.json.code, "workspace_viewer_read_only");
  assert.equal(start.json.role, "viewer");

  // 改编制（改岗名 / 加岗 / 改团队配置 / 暂停 cadence）→ 403
  const patchMember = await call("PATCH", `/api/fleets/${fleetId}/members/member-1`, {
    user: VIEWER,
    body: { title: "Hijacked" },
  });
  assert.equal(patchMember.status, 403, patchMember.text);
  assert.equal(patchMember.json.code, "workspace_viewer_read_only");

  const addMember = await call("POST", `/api/fleets/${fleetId}/members`, {
    user: VIEWER,
    body: { title: "Intruder", targetKind: "persona", targetId: "persona-2" },
  });
  assert.equal(addMember.status, 403, addMember.text);

  const patchFleet = await call("PATCH", `/api/fleets/${fleetId}`, {
    user: VIEWER,
    body: { name: "Renamed by viewer", state: "active" },
  });
  assert.equal(patchFleet.status, 403, patchFleet.text);

  const resume = await call("POST", `/api/fleets/${fleetId}/members/member-1/resume`, { user: VIEWER });
  assert.equal(resume.status, 403, resume.text);

  // 团队状态无变化：owner 读回仍 paused / 原岗名 / 仍 1 个岗 / cadence 仍关
  const after = await call("GET", `/api/fleets/${fleetId}`, { user: OWNER });
  assert.equal(after.status, 200, after.text);
  assert.equal(after.json.fleet.state, "paused");
  assert.equal(after.json.fleet.name, "Roles Team");
  assert.equal(after.json.members.length, 1);
  assert.equal(after.json.members[0].title, "Researcher");
  assert.equal(after.json.members[0].cadence?.enabled, false);

  // 查看者只能看：读面 200（详情/成员角色/审计轨迹）
  const read = await call("GET", `/api/fleets/${fleetId}`, { user: VIEWER });
  assert.equal(read.status, 200, read.text);
  assert.equal(read.json.myRole, "viewer");
  assert.equal(read.json.memberRoles.length, 2);
  const roles = await call("GET", `/api/fleets/${fleetId}/member-roles`, { user: VIEWER });
  assert.equal(roles.status, 200, roles.text);
  assert.equal(roles.json.viewerCount, 1);
  assert.equal(roles.json.operatorCount, 1);
  const audit = await call("GET", `/api/fleets/${fleetId}/audit-trail`, { user: VIEWER });
  assert.equal(audit.status, 200, audit.text);

  // 无角色陌生人照旧 403；viewer 不能改角色（只有 owner/admin 能）
  const stranger = await call("GET", `/api/fleets/${fleetId}`, { user: STRANGER });
  assert.equal(stranger.status, 403);
  const viewerAssign = await call("PUT", `/api/fleets/${fleetId}/member-roles/${STRANGER.email}`, {
    user: VIEWER,
    body: { role: "operator" },
  });
  assert.equal(viewerAssign.status, 403, viewerAssign.text);
  assert.equal(viewerAssign.json.code, "workspace_owner_required");
});

test("A2: operator 执行同样操作成功（改编制 + 触发运行），权限差异与 viewer 可复现", async () => {
  const read = await call("GET", `/api/fleets/${fleetId}`, { user: OPERATOR });
  assert.equal(read.status, 200, read.text);
  assert.equal(read.json.myRole, "operator");

  // operator 改编制成功
  const patchMember = await call("PATCH", `/api/fleets/${fleetId}/members/member-1`, {
    user: OPERATOR,
    body: { title: "Researcher (operator edit)" },
  });
  assert.equal(patchMember.status, 200, patchMember.text);
  assert.equal(patchMember.json.member.title, "Researcher (operator edit)");

  // operator 触发团队运行成功
  const start = await call("POST", `/api/fleets/${fleetId}/start`, { user: OPERATOR });
  assert.equal(start.status, 200, start.text);
  assert.equal(start.json.fleet.state, "active");

  // 同一动作换 viewer 依旧 403（差异可复现），状态不再变化
  const viewerStart = await call("POST", `/api/fleets/${fleetId}/start`, { user: VIEWER });
  assert.equal(viewerStart.status, 403, viewerStart.text);
  const viewerPatch = await call("PATCH", `/api/fleets/${fleetId}/members/member-1`, {
    user: VIEWER,
    body: { title: "Viewer edit" },
  });
  assert.equal(viewerPatch.status, 403, viewerPatch.text);
  const current = await call("GET", `/api/fleets/${fleetId}`, { user: OWNER });
  assert.equal(current.json.members[0].title, "Researcher (operator edit)");
  assert.equal(current.json.fleet.state, "active");

  // operator 也不能自行提权/改角色：只有 owner 或 admin 能分配
  const promote = await call("PUT", `/api/fleets/${fleetId}/member-roles/${OPERATOR.email}`, {
    user: OPERATOR,
    body: { role: "operator" },
  });
  assert.equal(promote.status, 403, promote.text);
  assert.equal(promote.json.code, "workspace_owner_required");

  // admin 可以管理角色；撤销 operator 后下一次请求立即降为 403（不缓存）
  const demote = await call("DELETE", `/api/fleets/${fleetId}/member-roles/${OPERATOR.email}`, { user: ADMIN });
  assert.equal(demote.status, 200, demote.text);
  const revokedPatch = await call("PATCH", `/api/fleets/${fleetId}/members/member-1`, {
    user: OPERATOR,
    body: { title: "After revocation" },
  });
  assert.equal(revokedPatch.status, 403, revokedPatch.text);
});

test("role assignment validation: invalid role / owner email / unknown email delete", async () => {
  const badRole = await call("PUT", `/api/fleets/${fleetId}/member-roles/new@test`, {
    body: { role: "owner" },
  });
  assert.equal(badRole.status, 400, badRole.text);
  assert.equal(badRole.json.code, "workspace_role_invalid");

  const ownerAssign = await call("PUT", `/api/fleets/${fleetId}/member-roles/${OWNER.email}`, {
    body: { role: "viewer" },
  });
  assert.equal(ownerAssign.status, 400, ownerAssign.text);
  assert.equal(ownerAssign.json.code, "workspace_role_owner_implicit");

  const missing = await call("DELETE", `/api/fleets/${fleetId}/member-roles/nobody@test`);
  assert.equal(missing.status, 404, missing.text);

  // email 大小写归一：分配时大写，查询/撤销用小写命中同一行
  const upper = await call("PUT", `/api/fleets/${fleetId}/member-roles/Mixed@Example.COM`, {
    body: { role: "viewer" },
  });
  assert.equal(upper.status, 200, upper.text);
  assert.equal(upper.json.memberRole.email, "mixed@example.com");
  assert.equal(fleetDb.getFleetMemberRole(fleetId, "MIXED@example.com").role, "viewer");
  const del = await call("DELETE", `/api/fleets/${fleetId}/member-roles/mixed@example.com`);
  assert.equal(del.status, 200, del.text);
  assert.equal(fleetDb.listFleetMemberRoles(fleetId).some((r) => r.email === "mixed@example.com"), false);
});