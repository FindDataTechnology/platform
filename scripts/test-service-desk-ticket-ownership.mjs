#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// service-desk 故事场景判据（openspec: service-desk-ticket-ownership-evidence）。
// us-sd-ticket-ownership A1/A2：真实 SQLite 文件 + 真实 express 路由 + 真实回环 HTTP，
// 不 mock 存储、不 mock 路由；每条场景只认 GET/POST 的真实响应与重开文件后的落盘结果。
import assert from "node:assert/strict";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createThreadStore } from "../facet/task-threads.js";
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
  console.error("usage: node scripts/test-service-desk-ticket-ownership.mjs --story us-sd-ticket-ownership --scenario A1|A2 | --all");
  process.exit(0);
}
if (story && story !== "us-sd-ticket-ownership") {
  console.error(`fail: unknown story ${story}`);
  process.exit(2);
}

const T0 = 1_800_000_000_000;

async function freshHarness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "service-desk-ticket-"));
  const dbFile = path.join(dir, "threads.db");
  const app = express();
  app.use(express.json());
  const handle = registerTaskThreadRoutes(app, {
    resolveUser: (req) =>
      req.headers["x-user"] ? { email: req.headers["x-user"], groups: [] } : null,
    posture: { localMode: true },
    dataRoot: dir,
    runTurn: async () => ({ ok: true, text: "ai", meta: {} }),
    getTask: async (id) => ({ taskId: id, card: {} }),
    listEvents: async () => [],
    now: () => T0,
  });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (p, user = "me@servicedesk") =>
    fetch(`${base}${p}`, { headers: user ? { "x-user": user } : {} });
  const post = (p, body = {}, user = "me@servicedesk") =>
    fetch(`${base}${p}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(user ? { "x-user": user } : {}) },
      body: JSON.stringify(body),
    });
  const stop = async () => {
    await new Promise((r) => server.close(r));
    try {
      handle.store.close();
    } catch {
      /* already closed */
    }
  };
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
  return { dir, dbFile, base, handle, get, post, stop, cleanup };
}

async function checkA1() {
  const h = await freshHarness();
  try {
    // 空会话不能转工单（不静默造一张无内容的工单）。
    const empty = await h.post("/api/tide/tasks/sd-a1-empty/thread/ticket/assign", { assignee: "agent@servicedesk" }, "lead@servicedesk");
    assert.equal(empty.status, 409);
    assert.equal((await empty.json()).code, "thread_empty");

    // Given 一个待跟进会话：客户已经发过消息。
    const said = await h.post("/api/tide/tasks/sd-a1/thread", { text: "订单 42 还没发货", reply: false }, "customer@example");
    assert.equal(said.status, 202);

    // When 转工单并指派：缺少负责人被 400 拒绝，不产生工单。
    const missing = await h.post("/api/tide/tasks/sd-a1/thread/ticket/assign", {}, "lead@servicedesk");
    assert.equal(missing.status, 400);
    assert.equal((await missing.json()).code, "assignee_required");

    const assignRes = await h.post("/api/tide/tasks/sd-a1/thread/ticket/assign", { assignee: "agent@servicedesk", note: "转工单" }, "lead@servicedesk");
    assert.equal(assignRes.status, 200);
    const assign = await assignRes.json();
    assert.equal(assign.ok, true);
    assert.equal(assign.created, true);
    assert.equal(assign.ticket.status, "assigned");
    assert.equal(assign.ticket.assignee, "agent@servicedesk");
    assert.equal(assign.ticket.agentRef, "agent@servicedesk");
    assert.equal(assign.ticket.assignedBy, "lead@servicedesk");
    assert.match(String(assign.ticket.ticketId), /^sd_\d+$/);
    assert.equal(assign.state.ownerKind, "human");
    assert.equal(assign.state.ownerRef, "agent@servicedesk");

    // Then 工单有负责人与状态：查看会话能看到同一张工单与指派记录。
    const view = await (await h.get("/api/tide/tasks/sd-a1/thread?all=1", "agent@servicedesk")).json();
    assert.equal(view.ticket.ticketId, assign.ticket.ticketId);
    assert.equal(view.ticket.status, "assigned");
    assert.equal(view.ticket.assignee, "agent@servicedesk");
    assert.equal(view.handoff.ticketId, assign.ticket.ticketId);
    const assignedMsg = view.messages.find((m) => m.meta?.code === "ticket_assigned");
    assert.ok(assignedMsg, "指派必须留下系统记录");
    assert.equal(assignedMsg.meta.ticketId, assign.ticket.ticketId);
    assert.equal(assignedMsg.meta.assignee, "agent@servicedesk");
    assert.equal(assignedMsg.meta.assignedBy, "lead@servicedesk");

    // 未结单前在负责人收件箱中可见；别人的收件箱里看不到。
    const mine = await (await h.get("/api/tide/threads?assignee=agent@servicedesk&open=1", "agent@servicedesk")).json();
    assert.deepEqual(mine.threads.map((t) => t.taskId), ["sd-a1"]);
    assert.equal(mine.threads[0].ticket.status, "assigned");
    assert.equal(mine.threads[0].ticket.assignee, "agent@servicedesk");
    const other = await (await h.get("/api/tide/threads?assignee=other@servicedesk&open=1", "other@servicedesk")).json();
    assert.deepEqual(other.threads, []);

    // 改派到另一人：同一张工单（id 不换）移到新负责人收件箱。
    const reassignRes = await h.post("/api/tide/tasks/sd-a1/thread/ticket/assign", { assignee: "agent2@servicedesk" }, "lead@servicedesk");
    assert.equal(reassignRes.status, 200);
    const reassign = await reassignRes.json();
    assert.equal(reassign.created, false);
    assert.equal(reassign.ticket.ticketId, assign.ticket.ticketId);
    assert.equal(reassign.ticket.assignee, "agent2@servicedesk");
    assert.deepEqual((await (await h.get("/api/tide/threads?assignee=agent@servicedesk&open=1", "agent@servicedesk")).json()).threads, []);
    const mine2 = await (await h.get("/api/tide/threads?assignee=agent2@servicedesk&open=1", "agent2@servicedesk")).json();
    assert.deepEqual(mine2.threads.map((t) => t.taskId), ["sd-a1"]);
    assert.equal(mine2.threads[0].ticket.assignee, "agent2@servicedesk");

    // 真实落盘：关掉服务与连接，从 SQLite 文件重开仍是同一张工单、同一负责人。
    await h.stop();
    const reopened = createThreadStore({ file: h.dbFile });
    try {
      const persisted = reopened.getTicket("sd-a1");
      assert.equal(persisted.ticketId, assign.ticket.ticketId);
      assert.equal(persisted.status, "assigned");
      assert.equal(persisted.assignee, "agent2@servicedesk");
      const inbox = reopened.listThreads({ assignee: "agent2@servicedesk", openOnly: true });
      assert.deepEqual(inbox.threads.map((t) => t.taskId), ["sd-a1"]);
    } finally {
      reopened.close();
    }
    return `${assign.ticket.ticketId} 指派给 agent@servicedesk → 改派 agent2@servicedesk（同 ticketId，重开 SQLite 仍在负责人 open 收件箱）`;
  } finally {
    await h.stop().catch(() => {});
    h.cleanup();
  }
}

async function checkA2() {
  const h = await freshHarness();
  try {
    await h.post("/api/tide/tasks/sd-a2/thread", { text: "退款还没到账", reply: false }, "customer@example");
    const assign = await (await h.post("/api/tide/tasks/sd-a2/thread/ticket/assign", { assignee: "agent@servicedesk" }, "lead@servicedesk")).json();
    assert.equal(assign.ticket.status, "assigned");

    // 没有工单不能结单。
    const noTicket = await h.post("/api/tide/tasks/sd-a2-nope/thread/ticket/close", { conclusion: "已处理" }, "agent@servicedesk");
    assert.equal(noTicket.status, 404);
    assert.equal((await noTicket.json()).code, "ticket_not_found");

    // 不被静默关闭：空结论、空操作者都 400 拒绝，工单保持 assigned 且不追加结单消息。
    const silent = await h.post("/api/tide/tasks/sd-a2/thread/ticket/close", { conclusion: "   " }, "agent@servicedesk");
    assert.equal(silent.status, 400);
    assert.equal((await silent.json()).code, "conclusion_required");
    const noOperator = await h.post("/api/tide/tasks/sd-a2/thread/ticket/close", { conclusion: "已处理", operator: "  " }, "agent@servicedesk");
    assert.equal(noOperator.status, 400);
    assert.equal((await noOperator.json()).code, "operator_required");
    const still = await (await h.get("/api/tide/tasks/sd-a2/thread?all=1", "agent@servicedesk")).json();
    assert.equal(still.ticket.status, "assigned");
    assert.equal(still.messages.some((m) => m.meta?.code === "ticket_closed"), false, "被拒绝的结单不得留下结单消息");

    // When 结单（操作者取认证写入人 agent@servicedesk）。
    const closeRes = await h.post("/api/tide/tasks/sd-a2/thread/ticket/close", { conclusion: "已核实并补发，客户确认收到" }, "agent@servicedesk");
    assert.equal(closeRes.status, 200);
    const closed = await closeRes.json();
    assert.equal(closed.ok, true);
    assert.equal(closed.changed, true);
    assert.equal(closed.ticket.ticketId, assign.ticket.ticketId);
    assert.equal(closed.ticket.status, "closed");
    assert.equal(closed.ticket.conclusion, "已核实并补发，客户确认收到");
    assert.equal(closed.ticket.closedBy, "agent@servicedesk");
    assert.equal(closed.ticket.closedAt, T0);

    // Then 查看：结单有结论与操作者记录，会话里也有同一条结单系统消息。
    const view = await (await h.get("/api/tide/tasks/sd-a2/thread?all=1", "agent@servicedesk")).json();
    assert.equal(view.ticket.status, "closed");
    assert.equal(view.ticket.conclusion, "已核实并补发，客户确认收到");
    assert.equal(view.ticket.closedBy, "agent@servicedesk");
    const closedMsgs = view.messages.filter((m) => m.meta?.code === "ticket_closed");
    assert.equal(closedMsgs.length, 1);
    assert.equal(closedMsgs[0].kind, "system");
    assert.equal(closedMsgs[0].meta.ticketId, assign.ticket.ticketId);
    assert.equal(closedMsgs[0].meta.conclusion, "已核实并补发，客户确认收到");
    assert.equal(closedMsgs[0].meta.operator, "agent@servicedesk");
    assert.match(closedMsgs[0].body, /已核实并补发，客户确认收到/);
    assert.match(closedMsgs[0].body, /agent@servicedesk/);

    // 结单后从负责人 open 收件箱消失；全量与 status=closed 收件箱保留结单记录。
    assert.deepEqual((await (await h.get("/api/tide/threads?assignee=agent@servicedesk&open=1", "agent@servicedesk")).json()).threads, []);
    const allInbox = await (await h.get("/api/tide/threads?assignee=agent@servicedesk", "agent@servicedesk")).json();
    assert.equal(allInbox.threads.length, 1);
    assert.equal(allInbox.threads[0].ticket.status, "closed");
    assert.equal(allInbox.threads[0].ticket.conclusion, "已核实并补发，客户确认收到");
    assert.equal(allInbox.threads[0].ticket.closedBy, "agent@servicedesk");
    const closedInbox = await (await h.get("/api/tide/threads?status=closed", "agent@servicedesk")).json();
    assert.deepEqual(closedInbox.threads.map((t) => t.taskId), ["sd-a2"]);

    // 重复结单幂等：原结论与原操作者胜出，不追加第二条结单消息。
    const again = await (await h.post("/api/tide/tasks/sd-a2/thread/ticket/close", { conclusion: "另一条结论" }, "other@servicedesk")).json();
    assert.equal(again.duplicate, true);
    assert.equal(again.ticket.conclusion, "已核实并补发，客户确认收到");
    assert.equal(again.ticket.closedBy, "agent@servicedesk");
    const afterAgain = await (await h.get("/api/tide/tasks/sd-a2/thread?all=1", "agent@servicedesk")).json();
    assert.equal(afterAgain.messages.filter((m) => m.meta?.code === "ticket_closed").length, 1);

    // 真实落盘：关掉服务与连接，从 SQLite 文件重开仍带结论与操作者记录。
    await h.stop();
    const reopened = createThreadStore({ file: h.dbFile });
    try {
      const persisted = reopened.getTicket("sd-a2");
      assert.equal(persisted.ticketId, assign.ticket.ticketId);
      assert.equal(persisted.status, "closed");
      assert.equal(persisted.conclusion, "已核实并补发，客户确认收到");
      assert.equal(persisted.closedBy, "agent@servicedesk");
      assert.equal(persisted.closedAt, T0);
      const msgs = reopened.listMessages("sd-a2").messages.filter((m) => m.meta?.code === "ticket_closed");
      assert.equal(msgs.length, 1);
      assert.equal(msgs[0].meta.operator, "agent@servicedesk");
    } finally {
      reopened.close();
    }
    return `${assign.ticket.ticketId} 结单记录 conclusion+closedBy=agent@servicedesk（空结论/空操作者被拒，重开 SQLite 仍在）`;
  } finally {
    await h.stop().catch(() => {});
    h.cleanup();
  }
}

const CHECKS = {
  "us-sd-ticket-ownership.A1": checkA1,
  "us-sd-ticket-ownership.A2": checkA2,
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