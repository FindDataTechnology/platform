// team-builder story us-tb-member-notify-choice tests:
// A1 两个岗位分别声明不同通知渠道（甲=inbox，乙=webhook）：各触发一条岗位
//    通知 —— 甲的通知只出现在 inbox，乙只走 webhook；两条通知符合同一种通知
//    形状（recipient_kind=user|agent）。
// A2 岗位声明了部署未启用的通知渠道：保存团队模板 / 建队校验如实报告该渠道
//    不可用（不静默丢通知，也不改成默认渠道）。
import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import Database from "better-sqlite3";
import {
  MEMBER_NOTIFY_CHANNELS,
  MEMBER_NOTIFY_TIERS,
  normalizeMemberNotification,
  checkMemberNotificationChannelAvailable,
  buildMemberNotifications,
} from "../lib/team-notify.js";
import { builtinChannels, channelAvailability, configureChannelRuntime } from "../lib/notification-channels/index.js";
import { createNotificationStore } from "../lib/broadcast-store.js";
import { parseFleetTemplate, exportFleetToTemplate } from "../server/fleet-template.js";
import { provisionFleetFromTemplate } from "../server/fleet-provisioner.js";
import { validateBlueprint } from "../server/blueprint-validate.js";
import { createFleetDatabase } from "../server/routes/fleets-db.js";
import { deliverMemberNotification, memberNotificationView } from "../server/member-notify.js";
import { attachFleetOnFinished } from "../server/fleet-onfinished.js";

const JIA = {
  channel: "inbox",
  tier: "all",
  routes: [
    { on: "output", to: { kind: "user", id: "owner@example.com" } },
    { on: "exception", to: { kind: "user", id: "owner@example.com" } },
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

const depsFor = (db, extra = {}) => ({
  db,
  resolveExisting: () => true,
  catalogAgentIds: () => new Set(),
  reconcile: async () => {},
  syncMemoryPolicy: async () => ({ ok: true }),
  ...extra,
});

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "team-notify-choice-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  return { db, dir };
}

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

test("A1 pure: 内置渠道词表与 notification-channels 对拍 + 同一种通知形状", () => {
  assert.deepEqual(
    [...MEMBER_NOTIFY_CHANNELS],
    builtinChannels.map((c) => c.id),
  );
  assert.deepEqual([...MEMBER_NOTIFY_TIERS], ["all", "outputs", "exceptions", "silent"]);

  const jia = normalizeMemberNotification(JIA, "member 'jia' notification");
  const yi = normalizeMemberNotification(YI, "member 'yi' notification");
  assert.equal(jia.ok, true, jia.error);
  assert.equal(yi.ok, true, yi.error);
  assert.equal(jia.notification.channel, "inbox");
  assert.equal(yi.notification.channel, "webhook");

  const fleet = { id: "f1", ownerEmail: "owner@example.com" };
  const jiaOut = buildMemberNotifications({
    fleet,
    member: { id: "m-jia", ref: "jia", title: "甲岗", notification: jia.notification },
    type: "output",
    title: "甲产出",
    body: "甲岗完成一轮",
    now: 1000,
  });
  const yiOut = buildMemberNotifications({
    fleet,
    member: { id: "m-yi", ref: "yi", title: "乙岗", notification: yi.notification },
    type: "output",
    title: "乙产出",
    body: "乙岗完成一轮",
    now: 1000,
  });
  assert.equal(jiaOut.ok, true, jiaOut.error);
  assert.equal(yiOut.ok, true, yiOut.error);
  const jiaN = jiaOut.notifications[0];
  const yiN = yiOut.notifications[0];
  assert.deepEqual(Object.keys(jiaN).sort(), Object.keys(yiN).sort(), "两条通知符合同一种通知形状");
  assert.equal(jiaN.recipient_kind, "user");
  assert.equal(yiN.recipient_kind, "agent");
  assert.equal(jiaN.channel, "inbox");
  assert.equal(yiN.channel, "webhook");
  assert.equal(yiN.recipient_id, "reviewer-agent");

  // 档位：仅异常时不接受 output；silent 不产生通知
  const exceptionsOnly = { ...YI, tier: "exceptions" };
  const skipped = buildMemberNotifications({
    fleet,
    member: { id: "m-yi", ref: "yi", title: "乙岗", notification: exceptionsOnly },
    type: "output",
    title: "乙产出",
  });
  assert.equal(skipped.ok, true);
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.reason, "tier_excludes_event");
  const silent = buildMemberNotifications({
    fleet,
    member: { id: "m-yi", ref: "yi", title: "乙岗", notification: { channel: "webhook", tier: "silent" } },
    type: "exception",
    title: "乙异常",
  });
  assert.equal(silent.skipped, true);
});

test("A1 integration: 甲声明 inbox 只落 inbox；乙声明 webhook 只走 webhook（统一 recipient_kind 形状）", async () => {
  const { db, dir } = tmpDb();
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
    // 真实部署可用性：inbox（notifyStore 已装）+ webhook（URL + fetch）可用
    const availability = channelAvailability();
    assert.equal(availability.inbox.available, true);
    assert.equal(availability.webhook.available, true);
    assert.equal(availability.email.available, false);

    const provisioned = await provisionFleetFromTemplate({
      packId: "pack-notify-choice-a1",
      version: 1,
      manifest: manifest(),
      ownerEmail: "owner@example.com",
      deps: depsFor(db),
    });
    assert.equal(provisioned.ok, true, provisioned.error);
    const fleet = provisioned.fleet;
    const membersByRef = Object.fromEntries(
      db.listMembers(fleet.id).map((m) => [m.ref, m]),
    );
    assert.deepEqual(membersByRef.jia.notification, normalizeMemberNotification(JIA).notification);
    assert.deepEqual(membersByRef.yi.notification, normalizeMemberNotification(YI).notification);

    // 读面视图：声明 + 归一化生效值 + 本部署渠道可用性
    const view = memberNotificationView({ fleet, member: membersByRef.yi });
    assert.equal(view.channel, "webhook");
    assert.equal(view.channelAvailable, true);
    assert.equal(view.effective.tier, "all");
    const legacyView = memberNotificationView({
      fleet,
      member: { id: "m-legacy", ref: "legacy", title: "旧岗", notification: null },
    });
    assert.equal(legacyView.legacy, true);
    assert.equal(legacyView.channel, null);
    assert.equal(legacyView.channelAvailable, null);

    // 甲触发一条产出通知 → 只落 inbox
    const jiaOut = await deliverMemberNotification({
      fleet,
      member: membersByRef.jia,
      type: "output",
      title: "甲岗产出",
      body: "甲方舟一页",
    });
    assert.equal(jiaOut.ok, true, jiaOut.error);
    assert.equal(jiaOut.sent, true);
    assert.equal(jiaOut.channel, "inbox");
    assert.equal(webhookCalls.length, 0, "甲的通知不得走 webhook");
    const jiaInbox = notifyStore.listFor({ recipientKind: "user", recipientId: "owner@example.com" });
    assert.equal(jiaInbox.length, 1);
    assert.equal(jiaInbox[0].source, "member-notify");
    assert.equal(jiaInbox[0].recipientKind, "user");
    assert.equal(jiaInbox[0].title, "甲岗产出");
    assert.equal(jiaInbox[0].body, "甲方舟一页");

    // 乙触发一条产出通知 → 只走 webhook
    const yiOut = await deliverMemberNotification({
      fleet,
      member: membersByRef.yi,
      type: "output",
      title: "乙岗产出",
      body: "乙方舟一页",
    });
    assert.equal(yiOut.ok, true, yiOut.error);
    assert.equal(yiOut.sent, true);
    assert.equal(yiOut.channel, "webhook");
    assert.equal(webhookCalls.length, 1, "乙的通知只走 webhook 一次");
    assert.equal(webhookCalls[0].url, "https://hooks.example.test/member-notify");
    const hookPayload = webhookCalls[0].body.payload;
    assert.equal(hookPayload.recipient_kind, "agent");
    assert.equal(hookPayload.recipient_id, "reviewer-agent");
    assert.equal(hookPayload.memberId, membersByRef.yi.id);
    assert.equal(hookPayload.notification.recipient_kind, "agent");
    assert.equal(hookPayload.notification.recipient_id, "reviewer-agent");

    // 乙的收件人（agent）在 inbox 里没有通知；甲在 inbox 只有 1 条未被追加
    assert.equal(notifyStore.listFor({ recipientKind: "agent", recipientId: "reviewer-agent" }).length, 0);
    assert.equal(notifyStore.listFor({ recipientKind: "user", recipientId: "owner@example.com" }).length, 1);

    // 两条通知同一种形状（键集一致，recipient_kind ∈ user|agent）
    assert.deepEqual(
      Object.keys(jiaOut.notifications[0]).sort(),
      Object.keys(yiOut.notifications[0]).sort(),
    );
    for (const n of [jiaOut.notifications[0], yiOut.notifications[0]]) {
      assert.ok(["user", "agent"].includes(n.recipient_kind));
      assert.equal(typeof n.recipient_id, "string");
    }

    // 导出 round-trip：逐岗通知声明原样带回，重新解析仍通过（可用性注入全开）
    const exported = exportFleetToTemplate(fleet, db.listMembers(fleet.id));
    const exportedByTitle = Object.fromEntries(exported.fleet.members.map((m) => [m.title, m]));
    assert.deepEqual(exportedByTitle["甲岗"].notification, membersByRef.jia.notification);
    assert.deepEqual(exportedByTitle["乙岗"].notification, membersByRef.yi.notification);
    const reparsed = parseFleetTemplate(exported, {
      channelAvailability: { inbox: true, webhook: true },
    });
    assert.equal(reparsed.ok, true, reparsed.error);
    assert.deepEqual(
      reparsed.template.members.find((m) => m.title === "乙岗").notification,
      normalizeMemberNotification(YI).notification,
    );
  } finally {
    resetChannelRuntime();
    notifyDb.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("A2 pure: 未知渠道/档位/收件人 fail-closed 点名拒绝；不可用渠道如实报告", () => {
  const unknown = parseFleetTemplate(manifest({
    jia: { channel: "carrier-pigeon" },
    yi: YI,
  }));
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, "fleet_member_notification_invalid");
  assert.match(unknown.error, /member 'jia'/);
  assert.match(unknown.error, /notification\.channel/);
  assert.match(unknown.error, /carrier-pigeon/);

  const badTier = parseFleetTemplate(manifest({
    jia: { ...JIA, tier: "shout" },
    yi: YI,
  }));
  assert.equal(badTier.ok, false);
  assert.equal(badTier.code, "fleet_member_notification_invalid");
  assert.match(badTier.error, /member 'jia'.*tier/);

  const badRoute = parseFleetTemplate(manifest({
    jia: JIA,
    yi: { ...YI, routes: [{ on: "output", to: { kind: "group", id: "g1" } }] },
  }));
  assert.equal(badRoute.ok, false);
  assert.equal(badRoute.code, "fleet_member_notification_invalid");
  assert.match(badRoute.error, /member 'yi'.*routes\[0\]\.to\.kind/);

  const checked = normalizeMemberNotification(YI, "member 'yi' notification");
  assert.equal(checked.ok, true, checked.error);
  const unavailable = checkMemberNotificationChannelAvailable(checked.notification, {
    inbox: { available: true, reason: null },
    webhook: { available: false, reason: "NOTIFY_WEBHOOK_URL unset" },
  }, { memberRef: "yi" });
  assert.equal(unavailable.ok, false);
  assert.equal(unavailable.channel, "webhook");
  assert.match(unavailable.error, /member 'yi'/);
  assert.match(unavailable.error, /notification\.channel 'webhook'/);
  assert.match(unavailable.error, /不可用/);
  assert.match(unavailable.error, /不静默丢通知，也不改走默认渠道/);

  // 未声明岗位无副作用：旧模板不带 notification 时解析输出形状不变
  const legacy = parseFleetTemplate(manifest({ jia: null, yi: null }));
  assert.equal(legacy.ok, true, legacy.error);
  assert.equal(legacy.template.members.some((m) => "notification" in m), false);
});

test("A2 parse/validate/provision: 声明部署未启用渠道被如实报告，不建队也不改走默认渠道", async () => {
  const { db, dir } = tmpDb();
  const { db: notifyDb, store: notifyStore } = tmpNotifyStore();
  // 本部署只启用 inbox（有通知库），未配置 webhook / SMTP
  configureChannelRuntime({
    notifyStore,
    broadcastWs: null,
    sseClients: null,
    fetchImpl: null,
    env: {},
  });
  try {
    const availability = channelAvailability();
    assert.equal(availability.inbox.available, true);
    assert.equal(availability.webhook.available, false);
    assert.equal(availability.email.available, false);

    // 形状闸单跑通过（未知渠道之外，合法声明不因部署配置在纯解析层被拒）
    const shapeOnly = parseFleetTemplate(manifest());
    assert.equal(shapeOnly.ok, true, shapeOnly.error);

    // 模板保存 / 校验对照部署实际：乙岗的 webhook 不可用 → 如实点名
    const denied = parseFleetTemplate(manifest(), { channelAvailability: availability });
    assert.equal(denied.ok, false);
    assert.equal(denied.code, "fleet_member_notification_channel_unavailable");
    assert.equal(denied.channel, "webhook");
    assert.match(denied.error, /member 'yi'/);
    assert.match(denied.error, /notification\.channel 'webhook'/);
    assert.match(denied.error, /不可用/);
    assert.match(denied.error, /不静默丢通知，也不改走默认渠道/);

    // 只有甲岗（inbox）声明的模板通过
    const jiaOnly = parseFleetTemplate(manifest({ yi: null }), { channelAvailability: availability });
    assert.equal(jiaOnly.ok, true, jiaOnly.error);

    // 蓝图校验（保存团队模板的校验链）同样如实报告 email 不可用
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
    assert.equal(verdict.ok, false);
    const fleetError = verdict.errors.find((e) => e.entry === "fleet");
    assert.ok(fleetError, "validateBlueprint 应给出 fleet 段错误");
    assert.equal(fleetError.code, "fleet_member_notification_channel_unavailable");
    assert.match(fleetError.error, /member 'yi'.*notification\.channel 'email'.*不可用/);

    // 建队校验同样 fail-closed：被拒模板不建队
    const rejected = await provisionFleetFromTemplate({
      packId: "pack-notify-choice-bad",
      version: 1,
      manifest: manifest(),
      ownerEmail: "owner@example.com",
      deps: depsFor(db),
    });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.code, "fleet_member_notification_channel_unavailable");
    assert.equal(rejected.channel, "webhook");
    assert.match(rejected.error, /member 'yi'.*notification\.channel 'webhook'.*不可用/);
    assert.equal(db.listFleets({ ownerEmail: "owner@example.com" }).length, 0, "被拒模板不建队");

    // 运行期触发（即使绕过建队写面）同样拒绝且不落默认渠道
    const fleet = db.createFleet({
      id: "fleet_denied",
      name: "被拒渠道团队",
      ownerEmail: "owner@example.com",
      state: "paused",
      sourceTemplate: { packId: "pack-notify-choice-bad", version: 1 },
    });
    const member = db.createMember({
      id: "m_yi",
      fleetId: fleet.id,
      title: "乙岗",
      ref: "yi",
      targetKind: "persona",
      targetId: "p2",
      kpiSlots: [],
      cadence: null,
      notification: normalizeMemberNotification(YI).notification,
    });
    const out = await deliverMemberNotification({
      fleet,
      member,
      type: "output",
      title: "乙产出",
      body: "不该被投递",
    });
    assert.equal(out.ok, false);
    assert.equal(out.sent, false);
    assert.equal(out.reason, "channel_unavailable");
    assert.match(out.error, /notification\.channel 'webhook'.*不可用/);
    assert.equal(notifyStore.listFor({ recipientKind: "user", recipientId: "owner@example.com" }).length, 0,
      "不可用渠道不得静默改走 inbox");
    assert.equal(notifyStore.listFor({ recipientKind: "agent", recipientId: "reviewer-agent" }).length, 0);

    // 注入可用部署时同一模板可建队（证明拒绝只因渠道未启用）
    const accepted = await provisionFleetFromTemplate({
      packId: "pack-notify-choice-ok",
      version: 1,
      manifest: manifest(),
      ownerEmail: "owner@example.com",
      deps: depsFor(db, { channelAvailability: { inbox: true, webhook: true } }),
    });
    assert.equal(accepted.ok, true, accepted.error);
  } finally {
    resetChannelRuntime();
    notifyDb.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("A1 runtime hook: 岗位任务收尾按声明渠道投递产出 / 异常（未声明岗位零副作用）", async () => {
  const { db, dir } = tmpDb();
  const { db: notifyDb, store: notifyStore } = tmpNotifyStore();
  configureChannelRuntime({
    notifyStore,
    broadcastWs: null,
    sseClients: null,
    fetchImpl: null,
    env: {},
  });
  try {
    const fleet = db.createFleet({
      id: "fleet_hook",
      name: "通知钩子团队",
      ownerEmail: "owner@example.com",
      state: "running",
      sourceTemplate: { packId: null, version: null },
    });
    const member = db.createMember({
      id: "m_hook",
      fleetId: fleet.id,
      title: "甲岗",
      ref: "jia",
      targetKind: "persona",
      targetId: "p1",
      kpiSlots: [],
      cadence: null,
      notification: normalizeMemberNotification(JIA).notification,
    });
    const silentMember = db.createMember({
      id: "m_silent",
      fleetId: fleet.id,
      title: "丙岗",
      ref: "bing",
      targetKind: "persona",
      targetId: "p3",
      kpiSlots: [],
      cadence: null,
    });

    let onFinished = null;
    attachFleetOnFinished({ addOnFinished: (fn) => { onFinished = fn; } }, db);
    assert.equal(typeof onFinished, "function");

    const waitFor = async (predicate, timeoutMs = 2000) => {
      const started = Date.now();
      while (!predicate()) {
        if (Date.now() - started > timeoutMs) throw new Error("timed out waiting for delivery");
        await new Promise((r) => setTimeout(r, 10));
      }
    };

    // 未声明岗位的 done 任务不产生任何通知
    onFinished({ id: "task-silent", state: "done", sourceTag: { fleetId: fleet.id, memberId: silentMember.id } });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(notifyStore.listFor({ recipientKind: "user", recipientId: "owner@example.com" }).length, 0);

    // 已声明岗位 done → output 按 inbox 落到声明收件人
    onFinished({
      id: "task-out",
      state: "done",
      sourceTag: { fleetId: fleet.id, memberId: member.id },
      summary: "甲岗完成产出",
    });
    await waitFor(() => notifyStore.listFor({ recipientKind: "user", recipientId: "owner@example.com" }).length === 1);
    const rows = notifyStore.listFor({ recipientKind: "user", recipientId: "owner@example.com" });
    assert.equal(rows[0].title, "甲岗 output");
    assert.equal(rows[0].body, "甲岗完成产出");
    assert.equal(rows[0].source, "member-notify");

    // 已声明岗位 failed → exception 走同一渠道
    onFinished({
      id: "task-err",
      state: "failed",
      sourceTag: { fleetId: fleet.id, memberId: member.id },
      error: "boom",
    });
    await waitFor(() => notifyStore.listFor({ recipientKind: "user", recipientId: "owner@example.com" }).length === 2);
    const after = notifyStore.listFor({ recipientKind: "user", recipientId: "owner@example.com" });
    assert.equal(after.length, 2);
  } finally {
    resetChannelRuntime();
    notifyDb.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
