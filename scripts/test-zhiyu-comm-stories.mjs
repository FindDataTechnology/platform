#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// zhiyu-communication 故事场景判据（openspec: zhiyu-communication-story-evidence）。
// 仅覆盖两条 ready 无 change 的故事：us-zc-one-table（A1/A2）、us-zc-no-duplicate（A1）。
// 判据走真实 HTTP 路由 + 真实 SQLite store，不使用静态 grep 冒充行为证据。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";

import { cellCredential } from "../gateway/cell-credential.js";
import { registerZhiyuRoutes } from "../gateway/zhiyu/index.js";
import { createZhiyuImBridge } from "../server/zhiyu-im-bridge.js";
import { registerBotEventRoutes } from "../server/routes/bot-events.js";

const SECRET = "cell-secret-for-comm-story-probes";
const CELL_ID = "0123456789abcdef";
const TOKEN = cellCredential(SECRET, CELL_ID);
const MACHINE = {
  "x-cloud-gateway-secret": TOKEN,
  "x-actor-email": "owner@x",
  "Content-Type": "application/json",
};

const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
const all = process.argv.includes("--all");
if (!all && (!story || !scenario)) {
  console.error("usage: node scripts/test-zhiyu-comm-stories.mjs --story <id> --scenario <id> | --all");
  process.exit(0);
}

const fail = (msg) => {
  throw new Error(`fail ${story}.${scenario}: ${msg}`);
};
const waitFor = async (fn, { tries = 120, ms = 40, label = "condition" } = {}) => {
  for (let i = 0; i < tries; i++) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, ms));
  }
  fail(`timed out waiting for ${label}`);
};

async function bootGateway({ callAgentByRef = {}, text = "统一回复：已收到" } = {}) {
  const app = express();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zy-comm-story-"));
  const calls = [];
  const zhiyu = registerZhiyuRoutes(app, {
    dataRoot: tmp,
    resolveUser: (req) => (req.headers["x-user"] ? { email: req.headers["x-user"], groups: [] } : null),
    rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "auth" }),
    env: { PAAS_BASE_URL: "https://platform.test" },
    secret: SECRET,
    callAgent: async (member, { text: userText }) => {
      calls.push({ ref: member.ref, text: userText });
      return { text: callAgentByRef[member.ref] ?? text };
    },
    ssePollMs: 50,
    startTimers: false,
  });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const ownerPost = async (p, body) => {
    const r = await fetch(`${base}${p}`, {
      method: "POST",
      headers: { "x-user": "owner@x", "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const ownerGet = async (p) => {
    const r = await fetch(`${base}${p}`, { headers: { "x-user": "owner@x" } });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const machinePost = async (p, body) => {
    const r = await fetch(`${base}${p}`, { method: "POST", headers: MACHINE, body: JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const machineGet = async (p) => {
    const r = await fetch(`${base}${p}`, { headers: MACHINE });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const close = () => srv.close();
  return { base, zhiyu, calls, ownerPost, ownerGet, machinePost, machineGet, close };
}

async function newRoomWithAgent(gw) {
  const created = await gw.ownerPost("/api/zhiyu/rooms", { title: "接待间" });
  if (created.status !== 200) fail(`create room status ${created.status}`);
  const room = created.json.room;
  gw.zhiyu.store.memberAdd({ roomId: room.id, kind: "agent", ref: "pk:agent", display: "接待分身" });
  return room;
}

// us-zc-one-table A1：同一用户经站内空间与 IM 群桥分别说话，两条消息落在
// 同一个房间（同一在场主体：同一份时间线/成员在场集合），回答是同一批
// room 行——站内用 /messages 读、IM 桥用 /events 读并回群。
async function oneTableA1() {
  const gw = await bootGateway();
  try {
    const room = await newRoomWithAgent(gw);

    const site = await gw.ownerPost(`/api/zhiyu/rooms/${room.id}/messages`, {
      content: "站内：同一客户咨询",
      clientMsgId: "story-one-table-site-1",
    });
    if (site.status !== 200) fail(`site post status ${site.status}`);

    const im = await gw.machinePost(`/api/zhiyu/im-bridge/rooms/${room.id}/messages`, {
      content: "@接待分身 群里咨询",
      chatKey: "-100777",
      senderName: "客户甲",
      imUserId: "cust-7",
      platform: "telegram",
    });
    if (im.status !== 200) fail(`im ingest status ${im.status}`);
    if (!/^im_[0-9a-f]{12}$/.test(im.json?.member?.ref || "")) fail("IM sender did not get the stable guest seat");
    const guestRef = im.json.member.ref;

    // Cross-channel identity: the signed-in owner links this IM identity
    // (platform + platform user id) to their own account. The link is
    // owner-scoped and retrofits the guest seat already in this room: the IM
    // message and the site message now share ONE user member row (same id),
    // and a later IM inbound resolves straight to the same principal.
    const linked = await gw.ownerPost("/api/zhiyu/identity-links", {
      platform: "telegram",
      imUserId: "cust-7",
      display: "客户甲",
    });
    if (linked.status !== 200) fail(`identity link status ${linked.status}`);
    const ownerMember = gw.zhiyu.store.memberFor(room.id, "user", "owner@x");
    if (!ownerMember) fail("owner user seat missing before merge");
    if (!(linked.json?.unified ?? []).some((u) => u.roomId === room.id && u.ref === "owner@x")) {
      fail("identity link did not unify the room's IM guest into the owner user principal");
    }
    const afterLink = gw.zhiyu.store.messagesAfter(room.id, 0, { viewerMemberId: null });
    const linkedImRow = afterLink.find((m) => m.kind === "human" && m.meta?.im?.imUserId === "cust-7");
    if (!linkedImRow) fail("IM row did not carry imUserId provenance");
    if (linkedImRow.senderMemberId !== ownerMember.id) fail("IM message still attributed to the old guest seat after link");
    const siteHuman = afterLink.find((m) => m.kind === "human" && m.content === "站内：同一客户咨询");
    if (!siteHuman || siteHuman.senderMemberId !== ownerMember.id) fail("site message not on the owner principal");
    if (gw.zhiyu.store.membersOf(room.id).some((m) => m.kind === "guest" && m.ref === guestRef)) {
      fail("merged IM guest seat still present in the room roster");
    }
    const im2 = await gw.machinePost(`/api/zhiyu/im-bridge/rooms/${room.id}/messages`, {
      content: "@接待分身 群里再次咨询",
      chatKey: "-100777",
      senderName: "客户甲",
      imUserId: "cust-7",
      platform: "telegram",
    });
    if (im2.status !== 200) fail(`second im ingest status ${im2.status}`);
    if (im2.json?.member?.ref !== "owner@x") fail(`linked IM sender did not resolve to user principal: ${im2.json?.member?.ref}`);

    await waitFor(
      () => gw.zhiyu.store.messagesAfter(room.id, 0, { viewerMemberId: null }).some((m) => m.kind === "agent"),
      { label: "the room agent reply" },
    );
    // Let a possible second broadcast round settle before snapshotting.
    await new Promise((r) => setTimeout(r, 200));

    const siteRead = await gw.ownerGet(`/api/zhiyu/rooms/${room.id}/messages`);
    if (siteRead.status !== 200) fail(`site messages read status ${siteRead.status}`);
    const siteMsgs = siteRead.json?.messages ?? [];
    const rows = gw.zhiyu.store.messagesAfter(room.id, 0, { viewerMemberId: null });

    const siteRow = siteMsgs.find((m) => m.content === "站内：同一客户咨询");
    const imRow = siteMsgs.find((m) => m.content === "@接待分身 群里咨询");
    if (!siteRow) fail("site-space message missing from the room timeline");
    if (!imRow) fail("IM-bridge message missing from the room timeline");
    if (imRow.meta?.im?.chatKey !== "-100777") fail("IM row lost its channel provenance");
    if (siteMsgs.some((m) => m.roomId !== room.id)) fail("messages from different rooms leaked into the view");
    if (rows.some((m) => (m.roomId ?? m.room_id) !== room.id)) fail("store returned a row outside the room");

    // Cross-channel presence = ONE room whose member set has ONE user row for the
// person across site + IM (no parallel guest seat left behind).
    const members = gw.zhiyu.store.membersOf(room.id);
    const hasOwner = members.some((m) => m.kind === "user" && String(m.ref).toLowerCase() === "owner@x");
    if (!hasOwner) fail("owner user seat missing from the room presence set");
    if (members.some((m) => m.kind === "guest" && m.ref === guestRef)) fail("merged IM guest seat still present");
    if (members.filter((m) => m.kind === "user" && m.ref === "owner@x").length !== 1) fail("unified user principal duplicated");

    // Replies: the SAME agent rows are readable on the site face and on the
    // IM outbound face (the bridge returns them to the group). No per-channel
    // copy of the reply, and IM's own message is not echoed back to IM.
    const siteAgentSeqs = siteMsgs.filter((m) => m.kind === "agent").map((m) => m.seq).sort((a, b) => a - b);
    if (!siteAgentSeqs.length) fail("site view has no agent reply");
    const imEvents = await gw.machineGet(`/api/zhiyu/im-bridge/rooms/${room.id}/events?after=0`);
    if (imEvents.status !== 200) fail(`IM events read status ${imEvents.status}`);
    const imAgentSeqs = (imEvents.json?.rows ?? []).filter((r) => r.kind === "agent").map((r) => r.seq).sort((a, b) => a - b);
    if (JSON.stringify(imAgentSeqs) !== JSON.stringify(siteAgentSeqs)) {
      fail(`site/IM replies diverge: site=${siteAgentSeqs} im=${imAgentSeqs}`);
    }
    if ((imEvents.json?.rows ?? []).some((r) => r.meta?.im)) fail("IM's own inbound message was echoed back to IM");
    if (!(imEvents.json?.rows ?? []).some((r) => r.content.includes("统一回复：已收到"))) {
      fail("IM outbound face cannot return the room reply");
    }

    return `同一房间时间线含站内+IM 消息（成员 ${members.length} 席，IM 客席已归并 owner@x 同一 user principal），同一批 agent 回复 seq=${siteAgentSeqs.join(",")} 站内/IM 双面一致`;
  } finally {
    gw.close();
  }
}

// us-zc-one-table A2：渠道桥断连时，入站必须 503/retryable（不能假装成功或
// 偷偷落成站内消息）；出站送达失败必须在房间留下 shared 系统事件，明说
// “没能送到 IM 群”，不能让 agent 回复冒充已送达 IM。
async function oneTableA2() {
  // 1) Inbound bridge unreachable: real bridge object + real bot-events route.
  const bot = {
    id: "bot-a2",
    name: "群桥",
    enabled: true,
    ownerEmail: "owner@x",
    fdBotBindingId: "binding-a2",
    zhiRoomId: "zy_missing_room",
  };
  const env = {
    ZHIYU_IM_BRIDGE_ON: "1",
    CELL_GATEWAY_SECRET: TOKEN,
    GATEWAY_INTERNAL_URL: "http://127.0.0.1:9",
    ZHIYU_IM_BRIDGE_POLL_MS: "999999",
  };
  const silentLog = { warn: () => {}, info: () => {}, error: () => {} };
  const deadBridge = createZhiyuImBridge({
    db: { getBot: () => bot, listBotChats: () => [], setBotBridgeCursor: () => true },
    env,
    log: silentLog,
    fetchImpl: async () => {
      throw new Error("ECONNREFUSED");
    },
    adapterForBotFn: () => ({ sendText: async () => {} }),
  });

  let inboundErr = null;
  try {
    await deadBridge.handleInbound({ bot, chatKey: "-100888", senderName: "客户甲", text: "在吗", imUserId: "cust-8" });
  } catch (e) {
    inboundErr = e;
  }
  if (!inboundErr) fail("unreachable gateway was reported as handled (message would be lost)");
  if (inboundErr.retryable !== true) fail(`unreachable gateway error is not retryable: ${inboundErr.message}`);
  if (inboundErr.code !== "bridge_unreachable") fail(`missing bridge_unreachable code: ${inboundErr.code}`);

  const prevToken = process.env.BOTS_EVENTS_TOKEN;
  process.env.BOTS_EVENTS_TOKEN = "tok-story-a2";
  const claimState = { claimed: null, released: null };
  const turns = [];
  const app = express();
  registerBotEventRoutes({
    app,
    db: {
      listBots: () => [bot],
      claimBotEvent: (_id, mid) => {
        claimState.claimed = mid;
        return true;
      },
      releaseBotEvent: (_id, mid) => {
        claimState.released = mid;
      },
    },
    zhiyuImBridge: deadBridge,
    botTurnRunner: (...args) => {
      turns.push(args);
      return Promise.resolve();
    },
  });
  const srv = await new Promise((r) => {
    const s = app.listen(0, () => r(s));
  });
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/bots/events`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer tok-story-a2" },
      body: JSON.stringify({
        bindingId: "binding-a2",
        platform: "telegram",
        chatKey: "-100888",
        senderName: "客户甲",
        text: "在吗",
        platformMessageId: "msg-retry-a2",
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.status !== 503) fail(`bridge unreachable must answer 503 (got ${res.status})`);
    if (body.retry !== true) fail("503 must carry retry:true for fd-bot redelivery");
    if (turns.length !== 0) fail("bridge unreachable fell through to a legacy/site turn");
    if (claimState.released !== "msg-retry-a2") fail("retryable 503 must release its replay claim");
  } finally {
    await new Promise((r) => srv.close(r));
    if (prevToken === undefined) delete process.env.BOTS_EVENTS_TOKEN;
    else process.env.BOTS_EVENTS_TOKEN = prevToken;
  }

  // 2) Outbound bridge is alive enough to poll the room, but the IM send leg is
  // disconnected. After 3 attempts the real cell bridge must surface the
  // failure through the real gateway into the room as a shared system event.
  const gw = await bootGateway();
  try {
    const room = await newRoomWithAgent(gw);
    const agent = gw.zhiyu.store.membersOf(room.id).find((m) => m.kind === "agent");
    const imTrigger = gw.zhiyu.store.messageAppend({
      roomId: room.id,
      kind: "human",
      senderMemberId: null,
      content: "群里的提问",
      visibility: "shared",
      meta: { im: { platform: "telegram", chatKey: "-100888", senderName: "客户甲" } },
    }).row;
    gw.zhiyu.store.messageAppend({
      roomId: room.id,
      kind: "agent",
      senderMemberId: agent.id,
      content: "群里没收到的那条回答",
      visibility: "shared",
      replyToSeq: imTrigger.seq,
    });
    const outBot = {
      id: "bot-a2-out",
      name: "群桥",
      type: "telegram",
      enabled: true,
      ownerEmail: "owner@x",
      zhiRoomId: room.id,
      zhiBridgeCursor: 0,
      credentials: {},
    };
    const outBridge = createZhiyuImBridge({
      db: {
        getBot: () => outBot,
        listBotChats: () => [{ botId: outBot.id, chatKey: "-100888" }],
        setBotBridgeCursor: (_id, seq) => {
          outBot.zhiBridgeCursor = seq;
          return true;
        },
      },
      env: { ...env, GATEWAY_INTERNAL_URL: gw.base },
      log: silentLog,
      adapterForBotFn: () => ({
        sendText: async () => {
          throw new Error("ECONNREFUSED");
        },
      }),
    });
    outBridge.noteInboundChat(outBot.id, "-100888");
    await outBridge.tickBot(outBot);
    await outBridge.tickBot(outBot);
    await outBridge.tickBot(outBot);

    const failedRow = await waitFor(
      () => gw.zhiyu.store.messagesAfter(room.id, 0, { viewerMemberId: null }).find((m) => m.meta?.event === "im_delivery_failed"),
      { label: "the im_delivery_failed room event" },
    );
    if (failedRow.kind !== "system") fail(`delivery failure must be a system event, got ${failedRow.kind}`);
    if (failedRow.visibility !== "shared") fail("delivery failure must be visible in the shared room stream");
    if (!String(failedRow.content).includes("IM")) fail("failure sentence does not name the IM channel");
    if (!String(failedRow.content).includes("没能送到")) fail("failure sentence does not say the answer never reached IM");

    const after = gw.zhiyu.store.messagesAfter(room.id, 0, { viewerMemberId: null });
    const agentRows = after.filter((m) => m.kind === "agent");
    if (agentRows.length !== 1) fail(`failure path fabricated extra agent replies: ${agentRows.length}`);
    if (agentRows[0].content !== "群里没收到的那条回答") fail("original room answer was rewritten");
    if (after.filter((m) => m.meta?.event === "im_delivery_failed").length !== 1) fail("delivery failure not surfaced exactly once");

    return `断连入站→bridge_unreachable retryable→503（0 次站内冒充）；出站 3 次失败→房间 shared 系统事件「${failedRow.content}」`;
  } finally {
    gw.close();
  }
}

// us-zc-no-duplicate A1：同一 binding + 同一 platformMessageId 重投两次，
// 走真实 bot-events → 真实 cell bridge → 真实 gateway；第二次只被确认去重，
// 房间只多一条人类消息、只触发一次处理和一条回复。
async function noDuplicateA1() {
  const gw = await bootGateway();
  const prevToken = process.env.BOTS_EVENTS_TOKEN;
  process.env.BOTS_EVENTS_TOKEN = "tok-story-dup";
  const seen = new Set();
  const claims = [];
  const releases = [];
  const bot = {
    id: "bot-dup",
    name: "群桥",
    type: "telegram",
    enabled: true,
    ownerEmail: "owner@x",
    fdBotBindingId: "binding-dup",
    zhiRoomId: null,
    zhiBridgeCursor: 0,
  };
  let srv = null;
  try {
    const room = await newRoomWithAgent(gw);
    bot.zhiRoomId = room.id;
    const bridge = createZhiyuImBridge({
      db: {
        getBot: (id) => (id === bot.id ? bot : null),
        listBotChats: () => [{ botId: bot.id, chatKey: "-100999" }],
        setBotBridgeCursor: (_id, seq) => {
          bot.zhiBridgeCursor = seq;
          return true;
        },
      },
      env: {
        ZHIYU_IM_BRIDGE_ON: "1",
        CELL_GATEWAY_SECRET: TOKEN,
        GATEWAY_INTERNAL_URL: gw.base,
        ZHIYU_IM_BRIDGE_POLL_MS: "999999",
      },
      log: { warn: () => {}, info: () => {}, error: () => {} },
      adapterForBotFn: () => ({ sendText: async () => {} }),
    });
    const turns = [];
    const counters = {};
    const app = express();
    registerBotEventRoutes({
      app,
      db: {
        listBots: () => [bot],
        claimBotEvent: (botId, messageId) => {
          claims.push(`${botId}:${messageId}`);
          if (seen.has(messageId)) return false;
          seen.add(messageId);
          return true;
        },
        releaseBotEvent: (botId, messageId) => releases.push(`${botId}:${messageId}`),
        incCommCounter: (name, delta = 1) => {
          counters[name] = (counters[name] || 0) + delta;
          return counters[name];
        },
      },
      zhiyuImBridge: bridge,
      botTurnRunner: (...args) => {
        turns.push(args);
        return Promise.resolve();
      },
    });
    srv = await new Promise((r) => {
      const s = app.listen(0, () => r(s));
    });
    const url = `http://127.0.0.1:${srv.address().port}/api/bots/events`;
    const post = (envelope) =>
      fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer tok-story-dup" },
        body: JSON.stringify({
          bindingId: "binding-dup",
          platform: "telegram",
          chatKey: "-100999",
          senderName: "客户甲",
          senderId: "cust-9",
          text: "@接待分身 重投测试",
          platformMessageId: "m-dup-1",
          ...envelope,
        }),
      });

    const first = await post({});
    if (first.status !== 200) fail(`first delivery status ${first.status}`);
    const firstBody = await first.json();
    if (firstBody.via !== "bridge") fail(`first delivery did not take the room bridge: ${JSON.stringify(firstBody)}`);

    const second = await post({});
    if (second.status !== 200) fail(`replayed delivery status ${second.status}`);
    const secondBody = await second.json();
    if (secondBody.note !== "duplicate") fail(`second delivery was not deduped: ${JSON.stringify(secondBody)}`);
    if (counters.dedupe_claims_total !== 1 || counters.dedupe_duplicates_total !== 1) {
      fail(`dedupe counters not recorded: ${JSON.stringify(counters)}`);
    }

    await waitFor(
      () => gw.zhiyu.store.messagesAfter(room.id, 0, { viewerMemberId: null }).some((m) => m.kind === "agent"),
      { label: "the single agent reply" },
    );
    await new Promise((r) => setTimeout(r, 200));

    const rows = gw.zhiyu.store.messagesAfter(room.id, 0, { viewerMemberId: null });
    const humanRows = rows.filter((m) => m.kind === "human" && m.content.includes("重投测试"));
    const agentRows = rows.filter((m) => m.kind === "agent");
    if (humanRows.length !== 1) fail(`replayed message produced ${humanRows.length} human rows`);
    if (agentRows.length !== 1) fail(`replayed message produced ${agentRows.length} agent replies`);
    if (gw.calls.length !== 1) fail(`router dispatched ${gw.calls.length} times for one message`);
    if (turns.length !== 0) fail("deduped message somehow ran a legacy turn");
    if (claims.length !== 2) fail(`expected claim check twice, got ${claims.length}`);
    if (releases.length !== 0) fail("successful first delivery should not release its claim");
    if (gw.zhiyu.store.membersOf(room.id).filter((m) => String(m.ref).startsWith("im_")).length !== 1) {
      fail("replay created a duplicate IM guest seat");
    }

    return `同 binding+messageId 重投两次：第二次 duplicate，人类消息 1 / 路由 1 / 回复 1 / IM 席位 1`;
  } finally {
    if (srv) await new Promise((r) => srv.close(r));
    if (prevToken === undefined) delete process.env.BOTS_EVENTS_TOKEN;
    else process.env.BOTS_EVENTS_TOKEN = prevToken;
    gw.close();
  }
}

const CHECKS = {
  "us-zc-one-table.A1": oneTableA1,
  "us-zc-one-table.A2": oneTableA2,
  "us-zc-no-duplicate.A1": noDuplicateA1,
};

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
  process.exit(failed ? 1 : 0);
}

const check = CHECKS[`${story}.${scenario}`];
if (!check) {
  console.error(`fail: unknown scenario ${story}.${scenario}`);
  process.exit(2);
}
try {
  const detail = await check();
  console.log(`pass ${story}.${scenario}: ${detail}`);
} catch (err) {
  console.error(err?.message || String(err));
  process.exit(1);
}