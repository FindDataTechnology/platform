#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// service-desk 故事场景判据（openspec: service-desk-seamless-handoff-evidence）。
// us-sd-seamless-handoff A1/A2：真实 SQLite 文件 + 真实 express 路由 + 真实回环 HTTP，
// 不 mock 存储、不 mock 路由；每条场景只认 GET/POST 的真实响应与重开文件后的落盘结果。
import assert from "node:assert/strict";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AGENT_ONLINE_WINDOW_MS, createThreadStore } from "../facet/task-threads.js";
import { registerTaskThreadRoutes } from "../facet/task-thread-routes.js";

// 探针在 `node --test` 之外执行；打开存储层已有的「显式临时 SQLite 测试夹具」开关，
// 用临时文件隔离夹具，绝不连接/写入任何线上 PG。
process.env.PLATFORM_ALLOW_SQLITE_TESTS = "1";

const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
const all = process.argv.includes("--all");
if (!story && !all) {
  console.error("usage: node scripts/test-service-desk-seamless-handoff.mjs --story us-sd-seamless-handoff --scenario A1|A2 | --all");
  process.exit(0);
}
if (story && story !== "us-sd-seamless-handoff") {
  console.error(`fail: unknown story ${story}`);
  process.exit(2);
}

const T0 = 1_800_000_000_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function freshHarness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "service-desk-handoff-"));
  const dbFile = path.join(dir, "threads.db");
  let clock = T0;
  let turns = 0;
  const app = express();
  app.use(express.json());
  const handle = registerTaskThreadRoutes(app, {
    resolveUser: (req) =>
      req.headers["x-user"] ? { email: req.headers["x-user"], groups: [] } : null,
    posture: { localMode: true },
    dataRoot: dir,
    runTurn: async ({ text }) => {
      turns += 1;
      return { ok: true, state: "done", text: `agent:${text}`, meta: { harness: "desk-agent", sessionId: "s-1" } };
    },
    getTask: async (id) => ({ taskId: id, card: {} }),
    listEvents: async () => [],
    now: () => clock,
  });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  let stopped = false;
  const get = (p, user = "me@servicedesk") =>
    fetch(`${base}${p}`, { headers: user ? { "x-user": user } : {} });
  const post = (p, body = {}, user = "me@servicedesk") =>
    fetch(`${base}${p}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(user ? { "x-user": user } : {}) },
      body: JSON.stringify(body),
    });
  const thread = async (taskId, user, query = "?all=1") => {
    const r = await get(`/api/tide/tasks/${taskId}/thread${query}`, user);
    assert.equal(r.status, 200);
    return await r.json();
  };
  const waitFor = async (fn, { timeoutMs = 4000, stepMs = 10 } = {}) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (await fn()) return;
      if (Date.now() >= deadline) throw new Error("waitFor timed out");
      await sleep(stepMs);
    }
  };
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await new Promise((r) => server.close(r));
    try {
      handle.store.close();
    } catch {
      /* already closed */
    }
  };
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
  return {
    dir,
    dbFile,
    base,
    handle,
    get,
    post,
    thread,
    waitFor,
    stop,
    cleanup,
    turns: () => turns,
    advanceClock: (ms) => {
      clock += ms;
      return clock;
    },
  };
}

async function checkA1() {
  const h = await freshHarness();
  try {
    // 空会话没有可移交的对话：不能假装把上下文转给人工。
    const empty = await h.post("/api/tide/tasks/sd-a1-empty/thread/handoff", {}, "customer@example");
    assert.equal(empty.status, 409);
    assert.equal((await empty.json()).code, "thread_empty");

    // Given 客户与 agent 已有多轮对话：两轮真实往返（reply:true 走真实回合链路）。
    const q1 = await h.post("/api/tide/tasks/sd-a1/thread", { text: "我的订单是 42", reply: true }, "customer@example");
    assert.equal(q1.status, 202);
    await h.waitFor(async () => (await h.thread("sd-a1", "customer@example")).messages.length >= 2);
    const q2 = await h.post("/api/tide/tasks/sd-a1/thread", { text: "为什么还没发货", reply: true }, "customer@example");
    assert.equal(q2.status, 202);
    await h.waitFor(async () => (await h.thread("sd-a1", "customer@example")).messages.length >= 4);
    assert.equal(h.turns(), 2);
    const before = await h.thread("sd-a1", "customer@example");
    const history = before.messages.map((m) => [m.kind, m.body]);
    assert.deepEqual(history, [
      ["human", "我的订单是 42"],
      ["ai", "agent:我的订单是 42"],
      ["human", "为什么还没发货"],
      ["ai", "agent:为什么还没发货"],
    ]);

    // 客服台有客服在线（真实 presence 心跳）。
    const hb = await h.post("/api/tide/service-desk/presence", { ref: "agent@servicedesk" }, "agent@servicedesk");
    assert.equal(hb.status, 200);
    assert.equal((await hb.json()).agent.ref, "agent@servicedesk");
    const online = await (await h.get("/api/tide/service-desk/agents", "customer@example")).json();
    assert.deepEqual(online.agents.map((a) => a.ref), ["agent@servicedesk"]);

    // When 转人工。
    const req = await h.post("/api/tide/tasks/sd-a1/thread/handoff", { note: "需要人工确认地址" }, "customer@example");
    assert.equal(req.status, 200);
    const res = await req.json();
    assert.equal(res.ok, true);
    assert.equal(res.mode, "assigned");
    assert.equal(res.status, "assigned");
    assert.equal(res.agentRef, "agent@servicedesk");
    assert.equal(res.historyCount, 4);
    assert.match(String(res.ticketId), /^sd_\d+$/);
    assert.equal(res.state.ownerKind, "human");
    assert.equal(res.state.ownerRef, "agent@servicedesk");

    // Then 客服台会话携带完整历史：原样多轮历史 + 转接记录，顺序不变。
    const desk = await h.thread("sd-a1", "agent@servicedesk");
    assert.equal(desk.handoff.status, "assigned");
    assert.equal(desk.handoff.ticketId, res.ticketId);
    assert.equal(desk.ticket.ticketId, res.ticketId);
    assert.equal(desk.ticket.agentRef, "agent@servicedesk");
    assert.equal(desk.state.ownerKind, "human");
    assert.equal(desk.state.ownerRef, "agent@servicedesk");
    assert.deepEqual(
      desk.messages.slice(0, 4).map((m) => [m.kind, m.body]),
      history,
      "转人工必须原样保留转接前全部多轮历史",
    );
    const assignedMsg = desk.messages[4];
    assert.equal(assignedMsg.kind, "system");
    assert.equal(assignedMsg.meta.code, "handoff_assigned");
    assert.equal(assignedMsg.meta.ticketId, res.ticketId);
    assert.equal(assignedMsg.meta.agentRef, "agent@servicedesk");
    assert.equal(assignedMsg.meta.historyCount, 4);
    assert.ok(assignedMsg.body.includes("agent@servicedesk"));
    assert.ok(assignedMsg.body.includes("4"));

    // 客服从上下文继续：人工回复落在同一会话，AI 保持沉默、归属不漂移。
    const reply = await h.post(
      "/api/tide/tasks/sd-a1/thread",
      { text: "已核对订单 42 的物流，预计明天发出" },
      "agent@servicedesk",
    );
    assert.equal(reply.status, 202);
    const rb = await reply.json();
    assert.equal(rb.reply.state, "none");
    assert.equal(rb.reply.reason, "handoff_assigned");
    await sleep(120);
    assert.equal(h.turns(), 2, "人工接手后 AI 不得再插话");
    const afterReply = await h.thread("sd-a1", "agent@servicedesk");
    assert.equal(afterReply.state.ownerKind, "human");
    assert.equal(afterReply.state.ownerRef, "agent@servicedesk");
    assert.equal(afterReply.handoff.status, "assigned");
    const humanMsg = afterReply.messages.at(-1);
    assert.equal(humanMsg.kind, "human");
    assert.equal(humanMsg.author, "agent@servicedesk");
    assert.equal(humanMsg.body, "已核对订单 42 的物流，预计明天发出");

    // 客户无需重述：客户侧同一会话看得到完整历史与人工回复。
    const customerView = await h.thread("sd-a1", "customer@example");
    assert.deepEqual(customerView.messages.slice(0, 4).map((m) => [m.kind, m.body]), history);
    assert.equal(customerView.messages.at(-1).body, "已核对订单 42 的物流，预计明天发出");

    // 重复请求转人工幂等：同一张工单，不重复追加转接消息。
    const again = await h.post("/api/tide/tasks/sd-a1/thread/handoff", {}, "customer@example");
    assert.equal(again.status, 200);
    const againBody = await again.json();
    assert.equal(againBody.duplicate, true);
    assert.equal(againBody.ticketId, res.ticketId);
    assert.equal(
      (await h.thread("sd-a1", "agent@servicedesk")).messages.length,
      afterReply.messages.length,
      "重复请求转人工不重复建单/追加消息",
    );

    // 真实落盘：关掉服务与连接，从同一 SQLite 文件重开，工单、历史与归属都在。
    await h.stop();
    const reopened = createThreadStore({ file: h.dbFile });
    try {
      const persisted = reopened.getHandoff("sd-a1");
      assert.equal(persisted.ticketId, res.ticketId);
      assert.equal(persisted.status, "assigned");
      assert.equal(persisted.agentRef, "agent@servicedesk");
      const all = reopened.listAllMessages("sd-a1");
      assert.equal(all.truncated, false);
      assert.deepEqual(all.messages.slice(0, 4).map((m) => [m.kind, m.body]), history);
      assert.equal(all.messages.at(-1).body, "已核对订单 42 的物流，预计明天发出");
      const st = reopened.readState("sd-a1");
      assert.equal(st.ownerKind, "human");
      assert.equal(st.ownerRef, "agent@servicedesk");
    } finally {
      reopened.close();
    }
    return `${res.ticketId} 转人工 assigned→agent@servicedesk，4 条多轮历史原样移交，人工续聊 AI 不再插话（重开 SQLite 仍在）`;
  } finally {
    await h.stop().catch(() => {});
    h.cleanup();
  }
}

async function checkA2() {
  const h = await freshHarness();
  try {
    // Given 客户与 agent 已有多轮对话。
    await h.post("/api/tide/tasks/sd-a2/thread", { text: "订单 42 还没到", reply: true }, "customer@example");
    await h.waitFor(async () => (await h.thread("sd-a2", "customer@example")).messages.length >= 2);
    await h.post("/api/tide/tasks/sd-a2/thread", { text: "能帮我查一下吗", reply: true }, "customer@example");
    await h.waitFor(async () => (await h.thread("sd-a2", "customer@example")).messages.length >= 4);
    assert.equal(h.turns(), 2);
    const before = await h.thread("sd-a2", "customer@example");
    const history = before.messages.map((m) => [m.kind, m.body]);
    assert.equal(history.length, 4);

    // 无客服在线：没有任何在线心跳。
    const online0 = await (await h.get("/api/tide/service-desk/agents", "customer@example")).json();
    assert.deepEqual(online0.agents, []);

    // When 客户请求转人工 → 202 waiting + 异步工单，不假装已有人接手。
    const req = await h.post("/api/tide/tasks/sd-a2/thread/handoff", { note: "转人工" }, "customer@example");
    assert.equal(req.status, 202);
    const res = await req.json();
    assert.equal(res.ok, true);
    assert.equal(res.mode, "waiting");
    assert.equal(res.status, "waiting");
    assert.match(String(res.ticketId), /^sd_\d+$/);
    assert.equal(res.historyCount, 4);
    assert.equal(res.state.ownerKind, "unassigned", "无客服在线不得把会话挂到人类名下");
    assert.equal(res.state.ownerRef, null);
    assert.equal(res.handoff.agentRef, null);

    // Then 明确告知等待/转异步工单：系统消息如实说明，历史完整保留。
    const thread = await h.thread("sd-a2", "customer@example");
    assert.equal(thread.handoff.status, "waiting");
    assert.equal(thread.handoff.ticketId, res.ticketId);
    assert.equal(thread.state.ownerKind, "unassigned");
    assert.equal(thread.state.ownerRef, null);
    assert.deepEqual(thread.messages.slice(0, 4).map((m) => [m.kind, m.body]), history);
    assert.equal(thread.messages.length, 5);
    const notice = thread.messages[4];
    assert.equal(notice.kind, "system");
    assert.equal(notice.meta.code, "handoff_waiting");
    assert.match(notice.body, /没有客服在线/);
    assert.match(notice.body, /异步工单/);
    assert.ok(notice.body.includes(res.ticketId));
    assert.equal(
      thread.messages.some((m) => m.meta?.code === "handoff_assigned"),
      false,
      "无客服在线不得出现已转接的假通知",
    );

    // 客服台收件箱里是可见的 waiting 工单（等客服上线接手），不是已指派。
    const inbox = await (await h.get("/api/tide/threads", "customer@example")).json();
    const row = inbox.threads.find((t) => t.taskId === "sd-a2");
    assert.equal(row.handoff.status, "waiting");
    assert.equal(row.handoff.ticketId, res.ticketId);
    assert.equal(row.handoff.agentRef, null);
    assert.equal(row.ownerKind, "unassigned");

    // 等待期间客户追问：不触发 AI、不假装已被人工接手。
    const follow = await h.post("/api/tide/tasks/sd-a2/thread", { text: "那我先等着" }, "customer@example");
    assert.equal(follow.status, 202);
    const fb = await follow.json();
    assert.equal(fb.reply.state, "none");
    assert.equal(fb.reply.reason, "handoff_waiting");
    await sleep(120);
    assert.equal(h.turns(), 2, "等待人工期间 AI 不得继续接待");
    const still = await h.thread("sd-a2", "customer@example");
    assert.equal(still.state.ownerKind, "unassigned");
    assert.equal(still.state.ownerRef, null);
    assert.equal(still.handoff.status, "waiting");

    // 过期心跳不算在线：曾上线但已超出在线窗口的客服不会让客户被“假接手”。
    await h.post("/api/tide/tasks/sd-a2-stale/thread", { text: "还有人吗", reply: false }, "customer@example");
    const staleHb = await h.post("/api/tide/service-desk/presence", { ref: "agent@gone" }, "agent@gone");
    assert.equal(staleHb.status, 200);
    h.advanceClock(AGENT_ONLINE_WINDOW_MS + 1);
    const onlineGone = await (await h.get("/api/tide/service-desk/agents", "customer@example")).json();
    assert.deepEqual(onlineGone.agents, [], "超过在线窗口的心跳必须过期");
    const staleReq = await h.post("/api/tide/tasks/sd-a2-stale/thread/handoff", {}, "customer@example");
    assert.equal(staleReq.status, 202);
    const staleBody = await staleReq.json();
    assert.equal(staleBody.mode, "waiting");
    assert.equal(staleBody.state.ownerKind, "unassigned");
    assert.equal(staleBody.state.ownerRef, null);
    assert.equal(staleBody.handoff.agentRef, null);

    // 客服上线后认领等待工单 → 真正接手；完整历史仍在同一会话里。
    const hb = await h.post("/api/tide/service-desk/presence", { ref: "agent@servicedesk" }, "agent@servicedesk");
    assert.equal(hb.status, 200);
    const claim = await h.post("/api/tide/tasks/sd-a2/thread/claim", {}, "agent@servicedesk");
    assert.equal(claim.status, 200);
    const cb = await claim.json();
    assert.equal(cb.state.ownerKind, "human");
    assert.equal(cb.state.ownerRef, "agent@servicedesk");
    assert.equal(cb.handoff.status, "assigned");
    assert.equal(cb.handoff.agentRef, "agent@servicedesk");
    assert.equal(cb.handoff.ticketId, res.ticketId);
    const claimed = await h.thread("sd-a2", "agent@servicedesk");
    assert.deepEqual(claimed.messages.slice(0, 4).map((m) => [m.kind, m.body]), history);
    assert.equal(claimed.messages.at(-1).meta.code, "handoff_claimed");

    // 真实落盘：关掉服务与连接，从同一 SQLite 文件重开记录仍在。
    await h.stop();
    const reopened = createThreadStore({ file: h.dbFile });
    try {
      const persisted = reopened.getTicket("sd-a2");
      assert.equal(persisted.ticketId, res.ticketId);
      assert.equal(persisted.status, "assigned");
      assert.equal(persisted.agentRef, "agent@servicedesk");
      const all = reopened.listAllMessages("sd-a2").messages;
      assert.deepEqual(all.slice(0, 4).map((m) => [m.kind, m.body]), history);
      assert.ok(all.some((m) => m.meta?.code === "handoff_waiting"));
      assert.ok(all.some((m) => m.meta?.code === "handoff_claimed"));
    } finally {
      reopened.close();
    }
    return `${res.ticketId} 无客服在线→waiting 异步工单（owner=unassigned，明确告知等待），过期心跳不假接手，上线认领后 assigned（重开 SQLite 仍在）`;
  } finally {
    await h.stop().catch(() => {});
    h.cleanup();
  }
}

const CHECKS = {
  "us-sd-seamless-handoff.A1": checkA1,
  "us-sd-seamless-handoff.A2": checkA2,
};

const targets = all ? Object.keys(CHECKS) : [`${story}.${scenario}`];
let failed = 0;
for (const key of targets) {
  const check = CHECKS[key];
  if (!check) {
    console.error(`fail: unknown scenario ${key}`);
    process.exit(2);
  }
  try {
    console.log(`pass ${key}: ${await check()}`);
  } catch (err) {
    failed += 1;
    console.error(`fail ${key}: ${err?.message ?? err}`);
  }
}
process.exit(failed ? 1 : 0);
