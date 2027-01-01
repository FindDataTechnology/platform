// Team action audit trail E2E (yizuo us-yz-audit-trail A1/A2):
// every roster/role/cadence change appends an attributed record (who, when,
// before/after) in stable order; the latest record reconciles with the live
// team state. Real express loopback + real sqlite fleet store.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import express from "express";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "team-audit-trail-"));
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

let fleetDb;
let server;
let base;
let fleetId;

const OWNER = { email: "owner@test", groups: [] };
const OPERATOR = { email: "operator@test", groups: [] };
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

async function editCadence(user, patch) {
  const res = await call("PATCH", `/api/fleets/${fleetId}/members/member-1`, {
    user,
    body: { cadence: { tz: "Asia/Shanghai", enabled: true, ...patch } },
  });
  assert.equal(res.status, 200, res.text);
  return res;
}

beforeEach(async () => {
  if (server) await new Promise((r) => server.close(r));
  fleetDb = createFleetDatabase({
    file: path.join(tmpRoot, `fleets-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.db`),
  });
  setFleetDatabase(fleetDb);
  fleetId = "fleet-audit";
  fleetDb.createFleet({ id: fleetId, name: "Audit Team", ownerEmail: OWNER.email, state: "paused" });
  fleetDb.createMember({
    id: "member-1",
    fleetId,
    title: "Researcher",
    targetKind: "persona",
    targetId: "persona-1",
    kpiSlots: [],
    cadence: { cron: "0 9 * * *", tz: "Asia/Shanghai", promptTemplate: "run the daily round", enabled: true },
  });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const email = req.headers["x-test-user"];
    req.user = email ? { email: String(email), groups: [] } : null;
    next();
  });
  createFleetRoutes(app, {
    authEnabled: true,
    cellUserEmail: OWNER.email,
    isAdminUser: (u) => u?.email === ADMIN.email,
    fleetTargetResolver: () => ({ alive: true, label: "persona-1", clusterName: null }),
  });
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  // Seed the operator workspace role through the real route.
  const op = await call("PUT", `/api/fleets/${fleetId}/member-roles/${OPERATOR.email}`, { body: { role: "operator" } });
  assert.equal(op.status, 200, op.text);
});

after(async () => {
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

test("A1: cadence 被两个不同操作者修改两次，审计轨迹两条记录带操作者、时间与前后值且顺序正确", async () => {
  await editCadence(OWNER, { cron: "0 10 * * *", promptTemplate: "run the morning round" });
  await editCadence(OPERATOR, { cron: "30 8 * * *", promptTemplate: "run the early round" });

  const res = await call("GET", `/api/fleets/${fleetId}/audit-trail?field=cadence`, { user: OWNER });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.order, "asc");
  assert.equal(res.json.count, 2);
  assert.deepEqual(res.json.trail, res.json.audits);
  assert.deepEqual(res.json.events, res.json.audits);
  const [a, b] = res.json.audits;

  assert.equal(a.entityType, "member");
  assert.equal(a.memberId, "member-1");
  assert.equal(a.field, "cadence");
  assert.equal(a.category, "cadence");
  assert.equal(a.action, "member.update");
  assert.equal(a.actor, OWNER.email);
  assert.equal(a.operator, OWNER.email);
  assert.equal(a.via, "PATCH /api/fleets/:id/members/:mid");
  assert.equal(typeof a.ts, "number");
  assert.ok(a.ts > 0);
  assert.equal(Date.parse(a.timestamp), a.ts);
  assert.equal(a.before.cron, "0 9 * * *");
  assert.equal(a.before.promptTemplate, "run the daily round");
  assert.equal(a.after.cron, "0 10 * * *");
  assert.equal(a.after.promptTemplate, "run the morning round");

  assert.equal(b.actor, OPERATOR.email);
  assert.equal(b.operator, OPERATOR.email);
  assert.equal(b.via, "PATCH /api/fleets/:id/members/:mid");
  assert.equal(typeof b.ts, "number");
  assert.equal(Date.parse(b.timestamp), b.ts);
  assert.deepEqual(b.before, a.after);
  assert.equal(b.after.cron, "30 8 * * *");
  assert.equal(b.after.promptTemplate, "run the early round");
  assert.equal(b.actor, OPERATOR.email);
  assert.ok(b.ts >= a.ts);

  // 顺序正确：默认 seq 升序（先发生的在前），且两条操作者不同
  assert.ok(a.seq < b.seq, `seq 应升序：${a.seq} < ${b.seq}`);
  assert.notEqual(a.actor, b.actor);

  // ?order=desc 返回同一批记录的最新在前
  const desc = await call("GET", `/api/fleets/${fleetId}/audit-trail?field=cadence&order=desc`, { user: OWNER });
  assert.equal(desc.status, 200, desc.text);
  assert.deepEqual(desc.json.audits.map((x) => x.seq), [b.seq, a.seq]);
});

test("A2: 最新一条审计的前后值与当前团队状态吻合，无账实不符", async () => {
  await editCadence(OWNER, { cron: "0 10 * * *", promptTemplate: "run the morning round" });
  await editCadence(OPERATOR, { cron: "30 8 * * *", promptTemplate: "run the early round" });

  const trail = await call("GET", `/api/fleets/${fleetId}/audit-trail?field=cadence`, { user: OWNER });
  assert.equal(trail.status, 200, trail.text);
  const current = await call("GET", `/api/fleets/${fleetId}`, { user: OWNER });
  assert.equal(current.status, 200, current.text);
  const liveMember = current.json.members.find((m) => m.id === "member-1");
  assert.ok(liveMember);

  const { latest, latestMatchesCurrent, audits, current: snapshot } = trail.json;
  assert.equal(latest.field, "cadence");
  assert.equal(latest.actor, OPERATOR.email);
  assert.deepEqual(latest.before, audits[0].after);
  assert.deepEqual(latest.after, audits[1].after);
  assert.deepEqual(latest.after, liveMember.cadence);
  assert.equal(latestMatchesCurrent, true);
  assert.deepEqual(snapshot.members.find((m) => m.id === "member-1").cadence, liveMember.cadence);

  // 改岗名（角色类变更）后最新审计与当前状态同样逐字段吻合，无账实不符
  const renamed = await call("PATCH", `/api/fleets/${fleetId}/members/member-1`, {
    user: OPERATOR,
    body: { title: "Lead Researcher" },
  });
  assert.equal(renamed.status, 200, renamed.text);
  const afterRename = await call("GET", `/api/fleets/${fleetId}/audit-trail`, { user: OWNER });
  assert.equal(afterRename.status, 200, afterRename.text);
  assert.equal(afterRename.json.latest.field, "title");
  assert.equal(afterRename.json.latest.actor, OPERATOR.email);
  assert.equal(afterRename.json.latest.before, "Researcher");
  assert.equal(afterRename.json.latest.after, "Lead Researcher");
  assert.equal(afterRename.json.latestMatchesCurrent, true);
  const currentAfterRename = await call("GET", `/api/fleets/${fleetId}`, { user: OWNER });
  assert.equal(currentAfterRename.status, 200, currentAfterRename.text);
  assert.equal(
    currentAfterRename.json.members.find((m) => m.id === "member-1").title,
    afterRename.json.latest.after,
  );
});

test("roster 与 role 变更同样带操作者与前后值（创建/改岗名/暂停恢复/删除）", async () => {
  const created = await call("POST", `/api/fleets/${fleetId}/members`, {
    user: OPERATOR,
    body: {
      title: "Analyst",
      targetKind: "persona",
      targetId: "persona-2",
      cadence: { cron: "0 12 * * *", tz: "Asia/Shanghai", promptTemplate: "write the noon brief", enabled: true },
    },
  });
  assert.equal(created.status, 201, created.text);
  const newId = created.json.member.id;

  const afterCreate = await call("GET", `/api/fleets/${fleetId}/audit-trail?action=member.create&memberId=${newId}`, { user: OWNER });
  assert.equal(afterCreate.status, 200, afterCreate.text);
  assert.equal(afterCreate.json.count, 1);
  const c = afterCreate.json.audits[0];
  assert.equal(c.actor, OPERATOR.email);
  assert.equal(c.category, "roster");
  assert.equal(c.before, null);
  assert.equal(c.after.id, newId);
  assert.equal(c.after.title, "Analyst");

  const patched = await call("PATCH", `/api/fleets/${fleetId}/members/${newId}`, {
    user: OWNER,
    body: { title: "Senior Analyst" },
  });
  assert.equal(patched.status, 200, patched.text);
  const afterPatch = await call("GET", `/api/fleets/${fleetId}/members/${newId}/audit-trail?field=title`, { user: OWNER });
  assert.equal(afterPatch.status, 200, afterPatch.text);
  assert.equal(afterPatch.json.count, 1);
  assert.equal(afterPatch.json.audits[0].actor, OWNER.email);
  assert.equal(afterPatch.json.audits[0].category, "role");
  assert.equal(afterPatch.json.audits[0].before, "Analyst");
  assert.equal(afterPatch.json.audits[0].after, "Senior Analyst");

  const paused = await call("POST", `/api/fleets/${fleetId}/members/${newId}/pause`, { user: OPERATOR });
  assert.equal(paused.status, 200, paused.text);
  const resumed = await call("POST", `/api/fleets/${fleetId}/members/${newId}/resume`, { user: OWNER });
  assert.equal(resumed.status, 200, resumed.text);
  const cadenceAudits = await call("GET", `/api/fleets/${fleetId}/members/${newId}/audit-trail?field=cadence`, { user: OWNER });
  assert.equal(cadenceAudits.status, 200, cadenceAudits.text);
  assert.deepEqual(
    cadenceAudits.json.audits.map((a) => [a.actor, a.before.enabled, a.after.enabled]),
    [
      [OPERATOR.email, true, false],
      [OWNER.email, false, true],
    ],
  );

  const deleted = await call("DELETE", `/api/fleets/${fleetId}/members/${newId}`, { user: OWNER });
  assert.equal(deleted.status, 200, deleted.text);
  const deleteAudits = await call("GET", `/api/fleets/${fleetId}/audit-trail?action=member.delete`, { user: OWNER });
  assert.equal(deleteAudits.status, 200, deleteAudits.text);
  assert.equal(deleteAudits.json.count, 1);
  const d = deleteAudits.json.audits[0];
  assert.equal(d.actor, OWNER.email);
  assert.equal(d.before.id, newId);
  assert.equal(d.after, null);
  assert.equal(deleteAudits.json.latestMatchesCurrent, true);
});