#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// team-builder 故事场景判据：us-tb-member-notify-choice（建队时为岗位选择消息通知机制）。
//
// 验收（product-blueprints/team-builder.yaml）：
//   A1 两个岗位分别声明不同通知渠道——甲=inbox，乙=webhook；各触发一条岗位通知：
//      甲的通知只出现在 inbox，乙只走 webhook；两条通知都符合同一种通知形状
//      （recipient_kind=user|agent）。
//   A2 某岗声明了部署未启用的通知渠道；保存团队模板 / 建队校验：如实报告该渠道
//      不可用（不静默丢通知，也不改成默认渠道）。
//
// 用法：node scripts/test-team-member-notify-stories.mjs --story us-tb-member-notify-choice --scenario A1
//      node scripts/test-team-member-notify-stories.mjs --story us-tb-member-notify-choice --scenario A2
//      node scripts/test-team-member-notify-stories.mjs --all

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
const all = process.argv.includes("--all");

if (!all && (!story || !scenario)) {
  console.error("usage: node scripts/test-team-member-notify-stories.mjs --story <id> --scenario <id> | --all");
  process.exit(0);
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "team-member-notify-stories-"));
// 独立探针（非 node --test）：显式声明 SQLite 测试夹具模式（platform-pg-url.js 的独立测试通道）。
process.env.PLATFORM_ALLOW_SQLITE_TESTS = "1";
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = tmpRoot;
process.env.DSH_HOME = path.join(tmpRoot, "dsh");
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });

const express = (await import("express")).default;
const cron = await import("../cron.js");
const chatHistory = await import("../chat-history.js");
const dbModule = await import("../db.js");
const engine = await import("../task-engine.js");
const { createFleetDatabase, setFleetDatabase } = await import("../server/routes/fleets-db.js");
const { createFleetRoutes } = await import("../server/routes/fleets.js");
const { parseFleetTemplate } = await import("../server/fleet-template.js");
const { provisionFleetFromTemplate } = await import("../server/fleet-provisioner.js");
const { validateBlueprint } = await import("../server/blueprint-validate.js");
const { deliverMemberNotification } = await import("../server/member-notify.js");
const { configureChannelRuntime, channelAvailability } = await import("../lib/notification-channels/index.js");
const { createNotificationStore } = await import("../lib/broadcast-store.js");
const { normalizeMemberNotification } = await import("../lib/team-notify.js");

await dbModule.initDb();
await chatHistory.initChatHistory();
fs.writeFileSync(path.join(tmpRoot, "jobs.json"), "[]");
await engine.initTaskEngine({
  broadcast: () => {},
  runTurn: async () => ({ ok: true }),
  isBusy: () => false,
});

const OWNER_EMAIL = "owner@example.com";
const JIA = {
  channel: "inbox",
  tier: "all",
  routes: [
    { on: "output", to: { kind: "user", id: OWNER_EMAIL } },
    { on: "exception", to: { kind: "user", id: OWNER_EMAIL } },
  ],
};
const YI = {
  channel: "webhook",
  tier: "all",
  routes: [{ on: "output", to: { kind: "agent", id: "reviewer-agent" } }],
};

function manifest({ jia = JIA, yi = YI } = {}) {
  return {
    fleet: {
      name: "通知机制团队",
      members: [
        {
          ref: "jia",
          title: "甲岗",
          target: { kind: "existing-persona", id: "p1" },
          ...(jia !== undefined ? { notification: jia } : {}),
        },
        {
          ref: "yi",
          title: "乙岗",
          target: { kind: "existing-persona", id: "p2" },
          ...(yi !== undefined ? { notification: yi } : {}),
        },
      ],
    },
  };
}

const depsFor = (db) => ({
  db,
  resolveExisting: () => true,
  catalogAgentIds: () => new Set(),
  reconcile: async () => {},
  syncMemoryPolicy: async () => ({ ok: true }),
});

function tmpNotifyStore() {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE notifications (id TEXT PRIMARY KEY, broadcast_id TEXT, recipient_kind TEXT NOT NULL,
    recipient_id TEXT NOT NULL, source TEXT NOT NULL, ref_json TEXT, action_json TEXT,
    title TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'unread',
    created_at TEXT NOT NULL, acted_at TEXT, acted_by TEXT)`);
  db.exec(`CREATE UNIQUE INDEX idx_nb ON notifications(broadcast_id, recipient_id) WHERE broadcast_id IS NOT NULL`);
  const store = createNotificationStore({ db });
  return { db, store };
}

function resetChannelRuntime() {
  configureChannelRuntime({
    notifyStore: null,
    broadcastWs: null,
    sseClients: null,
    fetchImpl: null,
    env: {},
  });
}

async function startHarness(db) {
  setFleetDatabase(db);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { email: OWNER_EMAIL, groups: [] };
    next();
  });
  createFleetRoutes(app, {
    authEnabled: false,
    cellUserEmail: OWNER_EMAIL,
    fleetTargetResolver: () => ({ alive: true, label: "persona" }),
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body) => {
    const res = await fetch(`${base}${p}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* non-JSON body */
    }
    return { status: res.status, text, json };
  };
  return { server, call };
}

async function notifyAcc1() {
  const dir = fs.mkdtempSync(path.join(tmpRoot, "a1-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  const { db: notifyDb, store: notifyStore } = tmpNotifyStore();
  const webhookCalls = [];
  const fetchImpl = async (url, init) => {
    webhookCalls.push({ url, body: JSON.parse(init.body) });
    return { ok: true, status: 200 };
  };
  configureChannelRuntime({
    notifyStore,
    broadcastWs: null,
    sseClients: null,
    fetchImpl,
    env: { NOTIFY_WEBHOOK_URL: "https://hooks.example.test/member-notify" },
  });
  try {
    // 真实部署可用性：inbox（notifyStore 已装）+ webhook（URL + fetch）可用，email 不可用
    const availability = channelAvailability();
    assert(availability.inbox.available === true, "A1: 本部署 inbox 应可用");
    assert(availability.webhook.available === true, "A1: 本部署 webhook 应可用");
    assert(availability.email.available === false, "A1: 本部署 email 应不可用");

    // 真实模板建队：甲=inbox、乙=webhook，声明随岗位行落库
    const provisioned = await provisionFleetFromTemplate({
      packId: "pack-member-notify-story-a1",
      version: 1,
      manifest: manifest(),
      ownerEmail: OWNER_EMAIL,
      deps: depsFor(db),
    });
    assert(provisioned.ok === true, `A1: 实化团队失败 ${JSON.stringify(provisioned)}`);
    const fleet = db.getFleet(provisioned.fleet.id);
    assert(fleet, "A1: 实化后舰队应存在");
    const members = db.listMembers(fleet.id);
    const jia = members.find((m) => m.ref === "jia");
    const yi = members.find((m) => m.ref === "yi");
    assert(jia && yi, "A1: 实化后应有甲/乙两岗");
    assert.deepEqual(jia.notification, normalizeMemberNotification(JIA).notification, "A1: 甲岗 notification 声明应原样落库");
    assert.deepEqual(yi.notification, normalizeMemberNotification(YI).notification, "A1: 乙岗 notification 声明应原样落库");

    // 甲（inbox）触发一条产出通知 → 只出现在 inbox
    const jiaOut = await deliverMemberNotification({
      fleet,
      member: jia,
      type: "output",
      title: "甲岗产出",
      body: "甲岗完成一轮",
    });
    assert(jiaOut.ok === true && jiaOut.sent === true, `A1: 甲通知应投递成功 ${JSON.stringify(jiaOut)}`);
    assert(jiaOut.channel === "inbox", `A1: 甲声明渠道应为 inbox，得 ${jiaOut.channel}`);
    assert(webhookCalls.length === 0, `A1: 甲的通知不得走 webhook，实际 ${webhookCalls.length} 次`);
    const jiaInbox = notifyStore.listFor({ recipientKind: "user", recipientId: OWNER_EMAIL });
    assert(jiaInbox.length === 1, `A1: 甲的通知只在 inbox 出现 1 条，得 ${jiaInbox.length}`);
    assert(jiaInbox[0].source === "member-notify", `A1: inbox 来源应为 member-notify，得 ${jiaInbox[0].source}`);
    assert(jiaInbox[0].recipientKind === "user", `A1: 甲通知 recipient_kind 应为 user，得 ${jiaInbox[0].recipientKind}`);
    assert(jiaInbox[0].title === "甲岗产出" && jiaInbox[0].body === "甲岗完成一轮", "A1: inbox 通知标题/正文应一致");

    // 乙（webhook）触发一条产出通知 → 只走 webhook
    const yiOut = await deliverMemberNotification({
      fleet,
      member: yi,
      type: "output",
      title: "乙岗产出",
      body: "乙岗完成一轮",
    });
    assert(yiOut.ok === true && yiOut.sent === true, `A1: 乙通知应投递成功 ${JSON.stringify(yiOut)}`);
    assert(yiOut.channel === "webhook", `A1: 乙声明渠道应为 webhook，得 ${yiOut.channel}`);
    assert(webhookCalls.length === 1, `A1: 乙的通知只走 webhook 一次，得 ${webhookCalls.length}`);
    assert(webhookCalls[0].url === "https://hooks.example.test/member-notify", `A1: webhook 目标地址不符：${webhookCalls[0].url}`);
    const hookPayload = webhookCalls[0].body.payload;
    assert(hookPayload.recipient_kind === "agent", `A1: webhook 收件人 recipient_kind 应为 agent，得 ${hookPayload.recipient_kind}`);
    assert(hookPayload.recipient_id === "reviewer-agent", `A1: webhook 收件人 recipient_id 应为 reviewer-agent，得 ${hookPayload.recipient_id}`);
    assert(hookPayload.notification.recipient_kind === "agent", "A1: webhook 内嵌通知应为 recipient_kind=agent");
    assert(hookPayload.notification.recipient_id === "reviewer-agent", "A1: webhook 内嵌通知应为 recipient_id=reviewer-agent");

    // 渠道互不串：乙没有进 inbox，甲的 inbox 也没被追加；agent 收件人 inbox 为空
    assert(notifyStore.listFor({ recipientKind: "user", recipientId: OWNER_EMAIL }).length === 1, "A1: 乙的通知不得进 inbox");
    assert(notifyStore.listFor({ recipientKind: "agent", recipientId: "reviewer-agent" }).length === 0, "A1: 乙的 webhook 通知不得落 inbox");

    // 两条通知同一种形状（键集一致，recipient_kind ∈ user|agent）
    const jiaN = jiaOut.notifications[0];
    const yiN = yiOut.notifications[0];
    assert.deepEqual(Object.keys(jiaN).sort(), Object.keys(yiN).sort(), "A1: 两条通知符合同一种通知形状");
    assert.deepEqual(yiN, hookPayload.notification, "A1: webhook 内嵌通知应与投递回执通知同形");
    assert(jiaN.recipient_kind === "user" && yiN.recipient_kind === "agent", "A1: 甲乙 recipient_kind 应分别为 user/agent");
    for (const n of [jiaN, yiN]) {
      assert(["user", "agent"].includes(n.recipient_kind), `A1: recipient_kind 只能 user|agent，得 ${n.recipient_kind}`);
      assert.equal(typeof n.recipient_id, "string");
      assert(n.recipient_id.length > 0, "A1: recipient_id 应非空");
    }

    return `两岗经模板实化（甲=inbox 收件人 user owner@example.com；乙=webhook 收件人 agent reviewer-agent）各触发一条产出通知：甲只出现在 inbox（1 条，webhook 0 次），乙只走 webhook（1 次，inbox 仍 1 条），两条通知键集一致且 recipient_kind 分别为 user/agent`;
  } finally {
    resetChannelRuntime();
    try {
      notifyDb.close();
    } catch {
      /* already closed */
    }
    try {
      db.close();
    } catch {
      /* already closed */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function notifyAcc2() {
  const dir = fs.mkdtempSync(path.join(tmpRoot, "a2-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  const { db: notifyDb, store: notifyStore } = tmpNotifyStore();
  let server = null;
  // 本部署只启用 inbox（有通知库），未配置 webhook / SMTP / ws / sse
  configureChannelRuntime({
    notifyStore,
    broadcastWs: null,
    sseClients: null,
    fetchImpl: null,
    env: {},
  });
  try {
    const availability = channelAvailability();
    assert(availability.inbox.available === true, "A2: 本部署 inbox 应可用");
    assert(availability.webhook.available === false, "A2: 本部署 webhook 应未启用");
    assert(availability.email.available === false, "A2: 本部署 email 应未启用");

    // 纯形状解析不因部署配置拒绝（合法声明）；传入部署可用性后如实报告不可用
    const shapeOnly = parseFleetTemplate(manifest());
    assert(shapeOnly.ok === true, `A2: 形状解析应通过 ${shapeOnly.error}`);
    const denied = parseFleetTemplate(manifest(), { channelAvailability: availability });
    assert(denied.ok === false, "A2: 声明未启用渠道的模板应被拒");
    assert(denied.code === "fleet_member_notification_channel_unavailable", `A2: code 应为 fleet_member_notification_channel_unavailable，得 ${denied.code}`);
    assert(denied.channel === "webhook", `A2: channel 应为 webhook，得 ${denied.channel}`);
    assert(/member 'yi'/.test(denied.error), `A2: 错误应指名岗位 yi，得 ${denied.error}`);
    assert(/notification\.channel 'webhook'/.test(denied.error), `A2: 错误应点名渠道 webhook，得 ${denied.error}`);
    assert(/不可用/.test(denied.error), `A2: 错误应如实报告不可用，得 ${denied.error}`);
    assert(/不静默丢通知，也不改走默认渠道/.test(denied.error), `A2: 错误应声明不静默丢通知也不改走默认渠道，得 ${denied.error}`);

    // 只声明可用渠道（inbox）的模板通过
    const jiaOnly = parseFleetTemplate(manifest({ yi: null }), { channelAvailability: availability });
    assert(jiaOnly.ok === true, `A2: 只声明可用渠道的模板应通过 ${jiaOnly.error}`);

    // 保存团队模板（蓝图校验）同样如实报告 email 不可用
    const blueprint = {
      kind: "team",
      boundary: { name: "通知团队", oneLine: "测试", outOfScope: "" },
      dataSources: [],
      fleet: {
        name: "通知团队",
        members: [{
          ref: "yi",
          title: "乙岗",
          target: { kind: "tool", id: "websearch::web_search" },
          kpiSlots: [],
          notification: { channel: "email" },
        }],
      },
      agents: [],
      mcpServers: [],
      monitoring: {},
      acceptance: [],
      board: {},
    };
    const verdict = validateBlueprint(blueprint, { channelAvailability: availability });
    assert(verdict.ok === false, "A2: 蓝图校验应拒绝未启用渠道声明");
    const fleetError = verdict.errors.find((e) => e.entry === "fleet");
    assert(fleetError, "A2: validateBlueprint 应给出 fleet 段错误");
    assert(fleetError.code === "fleet_member_notification_channel_unavailable", `A2: 蓝图错误 code 不符，得 ${fleetError.code}`);
    assert(/member 'yi'/.test(fleetError.error) && /notification\.channel 'email'/.test(fleetError.error) && /不可用/.test(fleetError.error), `A2: 蓝图错误应点名岗位与渠道，得 ${fleetError.error}`);

    // 建队校验同样 fail-closed：被拒模板不建队
    const rejected = await provisionFleetFromTemplate({
      packId: "pack-member-notify-story-a2-bad",
      version: 1,
      manifest: manifest(),
      ownerEmail: OWNER_EMAIL,
      deps: depsFor(db),
    });
    assert(rejected.ok === false, "A2: 建队校验应拒收未启用渠道模板");
    assert(rejected.code === "fleet_member_notification_channel_unavailable", `A2: 建队错误 code 不符，得 ${rejected.code}`);
    assert(rejected.channel === "webhook", `A2: 建队错误 channel 不符，得 ${rejected.channel}`);
    assert(/member 'yi'.*notification\.channel 'webhook'.*不可用/.test(rejected.error), `A2: 建队错误应点名岗位与渠道，得 ${rejected.error}`);
    assert(db.listFleets({ ownerEmail: OWNER_EMAIL }).length === 0, "A2: 被拒模板不建队");

    // 合法团队（只声明可用渠道 inbox）
    const out = await provisionFleetFromTemplate({
      packId: "pack-member-notify-story-a2-ok",
      version: 1,
      manifest: manifest({ yi: null }),
      ownerEmail: OWNER_EMAIL,
      deps: depsFor(db),
    });
    assert(out.ok === true, `A2: 合法模板实化失败 ${JSON.stringify(out)}`);
    const fleet = db.getFleet(out.fleet.id);
    const jia = db.listMembers(fleet.id).find((m) => m.ref === "jia");
    assert(jia, "A2: 合法团队应有甲岗");

    // 真实 HTTP 写面：声明未启用渠道 400 如实报告、不改写既有声明、不建新行、不改走默认渠道
    const started = await startHarness(db);
    server = started.server;
    const { call } = started;
    const badPatch = await call("PATCH", `/api/fleets/${fleet.id}/members/${jia.id}`, {
      notification: { channel: "webhook" },
    });
    assert(badPatch.status === 400, `A2: 未启用渠道 PATCH 应 400，得 ${badPatch.status}: ${badPatch.text}`);
    assert(badPatch.json.code === "fleet_member_notification_channel_unavailable", `A2: PATCH code 不符，得 ${badPatch.json.code}`);
    assert(badPatch.json.channel === "webhook", `A2: PATCH channel 不符，得 ${badPatch.json.channel}`);
    assert(/notification\.channel 'webhook'.*不可用/.test(badPatch.json.error), `A2: PATCH 错误应报告渠道不可用，得 ${badPatch.json.error}`);
    assert(/不静默丢通知，也不改走默认渠道/.test(badPatch.json.error), `A2: PATCH 错误口径应声明不静默丢通知也不改走默认渠道，得 ${badPatch.json.error}`);
    assert(db.getMember(jia.id).notification.channel === "inbox", "A2: 被拒 PATCH 不改写既有 inbox 声明");

    const membersBeforeBadCreate = db.listMembers(fleet.id).length;
    const badCreate = await call("POST", `/api/fleets/${fleet.id}/members`, {
      title: "乙岗",
      targetKind: "a2a",
      targetId: "a2a:notify-story-b",
      notification: { channel: "email" },
    });
    assert(badCreate.status === 400, `A2: 未启用渠道 POST 应 400，得 ${badCreate.status}: ${badCreate.text}`);
    assert(badCreate.json.code === "fleet_member_notification_channel_unavailable", `A2: POST code 不符，得 ${badCreate.json.code}`);
    assert(/notification\.channel 'email'.*不可用/.test(badCreate.json.error), `A2: POST 错误应报告 email 不可用，得 ${badCreate.json.error}`);
    assert(db.listMembers(fleet.id).length === membersBeforeBadCreate, "A2: 被拒 POST 不建新岗位行");

    // 运行期触发（绕过建队写面已有声明）：渠道不可用 → 如实返回失败，不落其它渠道
    const ghost = db.createMember({
      id: "m_ghost_yi",
      fleetId: fleet.id,
      title: "乙岗",
      ref: "yi",
      targetKind: "persona",
      targetId: "p2",
      kpiSlots: [],
      cadence: null,
      notification: normalizeMemberNotification(YI).notification,
    });
    const fired = await deliverMemberNotification({
      fleet,
      member: ghost,
      type: "output",
      title: "乙产出",
      body: "不该被静默丢弃，也不该改走 inbox",
    });
    assert(fired.ok === false && fired.sent === false, `A2: 不可用渠道投递应如实失败，得 ${JSON.stringify(fired)}`);
    assert(fired.reason === "channel_unavailable", `A2: 失败原因应为 channel_unavailable，得 ${fired.reason}`);
    assert(/notification\.channel 'webhook'.*不可用/.test(fired.error), `A2: 运行期错误应点名渠道不可用，得 ${fired.error}`);
    assert(notifyStore.listFor({ recipientKind: "user", recipientId: OWNER_EMAIL }).length === 0, "A2: 不可用渠道不得静默改走 inbox");
    assert(notifyStore.listFor({ recipientKind: "agent", recipientId: "reviewer-agent" }).length === 0, "A2: 不可用渠道不得改走其他 agent 收件渠道");

    return `部署仅启用 inbox 时：乙岗声明 webhook 在模板解析、蓝图校验（email）、建队校验均如实报 fleet_member_notification_channel_unavailable（点名 member 'yi' 与 notification.channel，含「不可用」「不静默丢通知，也不改走默认渠道」），被拒模板不建队；HTTP PATCH/POST 同样 400 且不改写既有 inbox 声明、不建新行；运行期触发返回 channel_unavailable 且不落 inbox`;
  } finally {
    if (server) await new Promise((r) => server.close(r));
    resetChannelRuntime();
    try {
      notifyDb.close();
    } catch {
      /* already closed */
    }
    try {
      db.close();
    } catch {
      /* already closed */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const CHECKS = {
  "us-tb-member-notify-choice.A1": notifyAcc1,
  "us-tb-member-notify-choice.A2": notifyAcc2,
};

let exitCode = 0;
async function cleanup() {
  cron.shutdown?.();
  await engine.idle();
  await new Promise((r) => setTimeout(r, 50));
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

if (all) {
  let failed = false;
  for (const [key, check] of Object.entries(CHECKS)) {
    const [s, sc] = key.split(".");
    try {
      const detail = await check();
      console.log(`pass ${s}.${sc}: ${detail}`);
    } catch (err) {
      failed = true;
      console.error(err?.message || String(err));
    }
  }
  exitCode = failed ? 1 : 0;
} else {
  const check = CHECKS[`${story}.${scenario}`];
  if (!check) {
    console.error(`fail: unknown scenario ${story}.${scenario}`);
    await cleanup();
    process.exit(2);
  }
  try {
    const detail = await check();
    console.log(`pass ${story}.${scenario}: ${detail}`);
  } catch (err) {
    console.error(err?.message || String(err));
    exitCode = 1;
  }
}

await cleanup();
process.exit(exitCode);