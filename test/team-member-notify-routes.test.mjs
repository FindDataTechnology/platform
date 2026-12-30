// team-builder story us-tb-member-notify-choice — HTTP 写面/建队校验测试：
//   · POST /api/fleets/:id/members + PATCH /api/fleets/:id/members/:mid 的
//     notification 声明形状闸与部署渠道可用性如实报告
//   · POST /api/fleets/from-template 建队校验对照部署实际启用的通知渠道：
//     声明未启用渠道的模板被拒，不建队、不改走默认渠道
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import express from "express";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "team-member-notify-routes-"));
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
const { configureChannelRuntime } = await import("../lib/notification-channels/index.js");

await dbModule.initDb();
await chatHistory.initChatHistory();
fs.writeFileSync(path.join(tmpRoot, "jobs.json"), "[]");
await engine.initTaskEngine({
  broadcast: () => {},
  runTurn: async () => ({ ok: true }),
  isBusy: () => false,
});

// 本部署只启用 inbox（notifyStore 已装）：webhook / email / sse 均未启用
const inboxDelivered = [];
configureChannelRuntime({
  notifyStore: {
    deliverToRecipients: (args) => {
      inboxDelivered.push(args);
      return { ok: args.recipients.length, fail: 0, failures: [] };
    },
  },
  broadcastWs: null,
  sseClients: null,
  fetchImpl: null,
  env: {},
});

test.after(async () => {
  configureChannelRuntime({ notifyStore: null, broadcastWs: null, sseClients: null, fetchImpl: null, env: {} });
  cron.shutdown?.();
  await engine.idle();
  await new Promise((r) => setTimeout(r, 50));
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

let fleetDb;
beforeEach(() => {
  fleetDb = createFleetDatabase({
    file: path.join(tmpRoot, `fleets-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.db`),
  });
  setFleetDatabase(fleetDb);
});

const ALIVE = (m) => ({ alive: true, label: m?.targetId ?? "?", clusterName: null });

async function withServer(fn) {
  const app = express();
  app.use(express.json());
  createFleetRoutes(app, { authEnabled: false, cellUserEmail: "owner@test", fleetTargetResolver: ALIVE });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (method, p, body) =>
    fetch(`${base}${p}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  try {
    await fn(call);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test("routes: 逐岗通知声明的写面闸（可用渠道落库 / 未启用渠道与非法形状如实拒绝）", async () => {
  await withServer(async (call) => {
    const fleet = fleetDb.createFleet({
      id: "fleet_notify_write",
      name: "通知写面团队",
      ownerEmail: "owner@test",
      state: "running",
      sourceTemplate: { packId: null, version: null },
    });

    const created = await call("POST", `/api/fleets/${fleet.id}/members`, {
      title: "甲岗",
      targetKind: "a2a",
      targetId: "a2a:notify-write-a",
      notification: {
        channel: "inbox",
        tier: "outputs",
        routes: [{ on: "output", to: { kind: "user", id: "owner@test" } }],
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const memberId = created.body.member.id;
    assert.equal(created.body.member.notification.channel, "inbox");
    assert.equal(created.body.member.notification.tier, "outputs");
    assert.equal(created.body.member.notificationMechanism.channel, "inbox");
    assert.equal(created.body.member.notificationChannelAvailable, true);

    // 未启用渠道：如实报告不可用（409/400 fail-closed），不改走默认 inbox
    const unavailable = await call("PATCH", `/api/fleets/${fleet.id}/members/${memberId}`, {
      notification: { channel: "webhook" },
    });
    assert.equal(unavailable.status, 400);
    assert.equal(unavailable.body.code, "fleet_member_notification_channel_unavailable");
    assert.equal(unavailable.body.channel, "webhook");
    assert.match(unavailable.body.error, /notification\.channel 'webhook'.*不可用/);
    assert.match(unavailable.body.error, /不静默丢通知，也不改走默认渠道/);
    assert.equal(fleetDb.getMember(memberId).notification.channel, "inbox", "被拒写入不改写既有声明");

    // 非法形状：shape gate 拒绝并点名
    const invalid = await call("PATCH", `/api/fleets/${fleet.id}/members/${memberId}`, {
      notification: { channel: "carrier-pigeon" },
    });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.code, "fleet_member_notification_invalid");
    assert.match(invalid.body.error, /unknown channel 'carrier-pigeon'/);

    // 新岗位声明未启用渠道：create 同样拒绝且不建行
    const badCreate = await call("POST", `/api/fleets/${fleet.id}/members`, {
      title: "乙岗",
      targetKind: "a2a",
      targetId: "a2a:notify-write-b",
      notification: { channel: "email" },
    });
    assert.equal(badCreate.status, 400);
    assert.equal(badCreate.body.code, "fleet_member_notification_channel_unavailable");
    assert.match(badCreate.body.error, /notification\.channel 'email'.*不可用/);
    assert.equal(fleetDb.listMembers(fleet.id).length, 1);

    // PATCH 合法改档位 + null 清空声明
    const patched = await call("PATCH", `/api/fleets/${fleet.id}/members/${memberId}`, {
      notification: { channel: "inbox", tier: "exceptions" },
    });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    assert.equal(patched.body.member.notification.tier, "exceptions");
    const cleared = await call("PATCH", `/api/fleets/${fleet.id}/members/${memberId}`, { notification: null });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.member.notification, null);

    // GET 读面也能看到岗位声明与渠道可用性
    await call("PATCH", `/api/fleets/${fleet.id}/members/${memberId}`, {
      notification: { channel: "inbox", tier: "all" },
    });
    const detail = await call("GET", `/api/fleets/${fleet.id}`);
    assert.equal(detail.status, 200);
    const viewMember = detail.body.members.find((m) => m.id === memberId);
    assert.equal(viewMember.notification.channel, "inbox");
    assert.equal(viewMember.notificationMechanism.channel, "inbox");
    assert.equal(viewMember.notificationChannelAvailable, true);

    // 建队校验（from-template）：模板里乙岗声明 webhook 而本部署未启用 → 400
    // 如实报告，不建队
    const manifest = {
      agents: [
        { id: "tpl-jia", name: "甲岗" },
        { id: "tpl-yi", name: "乙岗" },
      ],
      fleet: {
        name: "模板通知队",
        members: [
          {
            ref: "jia",
            title: "甲岗",
            target: { kind: "pack-preset", packId: "pack_notify_routes", presetId: "tpl-jia" },
            notification: { channel: "inbox" },
          },
          {
            ref: "yi",
            title: "乙岗",
            target: { kind: "pack-preset", packId: "pack_notify_routes", presetId: "tpl-yi" },
            notification: { channel: "webhook", routes: [{ on: "output", to: { kind: "agent", id: "reviewer" } }] },
          },
        ],
      },
    };
    dbModule.upsertInstalledPack({
      packId: "pack_notify_routes",
      name: manifest.fleet.name,
      version: "1.0.0",
      manifest,
      report: {
        agents: [
          { id: "tpl-jia", status: "installed" },
          { id: "tpl-yi", status: "installed" },
        ],
        skills: [],
      },
    });
    const denied = await call("POST", "/api/fleets/from-template", { packId: "pack_notify_routes" });
    assert.equal(denied.status, 400, JSON.stringify(denied.body));
    assert.equal(denied.body.code, "fleet_member_notification_channel_unavailable");
    assert.match(denied.body.error, /member 'yi'.*notification\.channel 'webhook'.*不可用/);
    assert.equal(fleetDb.listFleets({ ownerEmail: "owner@test" }).length, 1, "被拒模板不建队");
  });
});
