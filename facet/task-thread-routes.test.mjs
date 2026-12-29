// ── task-thread-routes tests (openspec: facet-task-conversations 2.2) ──────
//
// Route-level tests over the REAL store (temp sqlite) with the turn runner and
// the ledger seams injected — no agent spawn, no real ledger:
//
//   · post lands a human row; clientMsgId replay does not double it;
//   · hosted posture: writes 403 write_face_hosted and land ZERO rows;
//   · no worker session + reply → no spawn, a system row code=no_worker_session;
//   · with session → stubbed turn text lands as kind:ai with meta.sessionId;
//   · runCwd gone (pod ≠ dispatch machine) + runHostedTurn seam → ai row
//     meta.path=hosted; a failing seam lands a system row code=session_failed /
//     no_provider (task-conversation-surface 2.2);
//   · claim/release flips ownerKind and GET reads it back;
//   · read cursor advances, and a stale cursor cannot unread.
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { registerTaskThreadRoutes } from "./task-thread-routes.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const DEFAULT_RUN_TURN = async () => ({ ok: true, state: "done", text: "ai says hi", meta: { harness: "doux", sessionId: "sid-1" } });

// runTurn: null → registerTaskThreadRoutes' own default runner (the production
// chain route → defaultRunTurn → runThreadTurn), which the hosted cases pin.
function freshHarness({ posture = { localMode: true }, runTurn = DEFAULT_RUN_TURN, runHostedTurn = null, getTask = null, listEvents = null, adminGroups = [], now = undefined, agentOnlineWindowMs = undefined } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "thread-routes-"));
  const app = express();
  app.use(express.json());
  const handle = registerTaskThreadRoutes(app, {
    resolveUser: (req) =>
      req.headers["x-user"]
        ? { email: req.headers["x-user"], groups: String(req.headers["x-groups"] ?? "").split(",").filter(Boolean) }
        : null,
    posture,
    adminGroups,
    dataRoot: dir,
    runTurn,
    runHostedTurn,
    getTask: getTask ?? (async (id) => ({ taskId: id, card: { source: { tide: { runCwd: dir } } } })),
    listEvents: listEvents ?? (async () => [{ kind: "task.session", detail: { facetSessionId: "sid-1" } }]),
    ...(now ? { now } : {}),
    ...(agentOnlineWindowMs != null ? { agentOnlineWindowMs } : {}),
  });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const close = () => new Promise((r) => server.close(r));
  return { app, store: handle.store, base, close, dir };
}

const get = (base, p, user = "me@x") =>
  fetch(`${base}${p}`, { headers: user ? { "x-user": user } : {} });
const post = (base, p, body = {}, user = "me@x") =>
  fetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json", ...(user ? { "x-user": user } : {}) }, body: JSON.stringify(body) });

test("anonymous reads are 401, reads with identity work", async () => {
  const h = freshHarness();
  try {
    assert.equal((await get(h.base, "/api/tide/tasks/t1/thread", null)).status, 401);
    const r = await get(h.base, "/api/tide/tasks/t1/thread");
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.ok, true);
    assert.deepEqual(body.messages, []);
    assert.equal(body.state.ownerKind, "ai");
  } finally {
    await h.close();
  }
});

test("post lands a human row; speaking takes ownership", async () => {
  const h = freshHarness();
  try {
    const r = await post(h.base, "/api/tide/tasks/t1/thread", { text: "please fix the gate", reply: false });
    assert.equal(r.status, 202);
    const body = await r.json();
    assert.equal(body.message.kind, "human");
    assert.equal(body.reply.state, "none");
    const read = await (await get(h.base, "/api/tide/tasks/t1/thread")).json();
    assert.equal(read.messages.length, 1);
    assert.equal(read.state.ownerKind, "human"); // implicit take-over
    assert.equal(read.state.ownerRef, "me@x");
  } finally {
    await h.close();
  }
});

test("clientMsgId replay does not double the row", async () => {
  const h = freshHarness();
  try {
    const a = await (await post(h.base, "/api/tide/tasks/t1/thread", { text: "hi", clientMsgId: "c1", reply: false })).json();
    const b = await (await post(h.base, "/api/tide/tasks/t1/thread", { text: "hi", clientMsgId: "c1", reply: false })).json();
    assert.equal(b.duplicate, true);
    assert.equal(b.message.id, a.message.id);
    const read = await (await get(h.base, "/api/tide/tasks/t1/thread")).json();
    assert.equal(read.messages.length, 1);
  } finally {
    await h.close();
  }
});

test("hosted posture: a non-admin writer is 403 write_face_hosted and lands zero rows", async () => {
  const h = freshHarness({ posture: { localMode: false }, adminGroups: ["platform"] });
  try {
    for (const [p, body] of [
      ["/api/tide/tasks/t1/thread", { text: "x" }],
      ["/api/tide/tasks/t1/thread/claim", {}],
      ["/api/tide/tasks/t1/thread/release", {}],
      ["/api/tide/tasks/t1/thread/read", { cursor: 1 }],
      ["/api/tide/tasks/t1/thread/handoff", {}],
      ["/api/tide/tasks/t1/thread/ticket/assign", { assignee: "agent@x" }],
      ["/api/tide/tasks/t1/thread/ticket/close", { conclusion: "done" }],
      ["/api/tide/service-desk/presence", { ref: "agent@x" }],
    ]) {
      const r = await post(h.base, p, body);
      assert.equal(r.status, 403, p);
      assert.equal((await r.json()).code, "write_face_hosted", p);
    }
    const read = await (await get(h.base, "/api/tide/tasks/t1/thread")).json();
    assert.equal(read.messages.length, 0);
    // hosted can still READ history
    assert.equal(read.ok, true);
  } finally {
    await h.close();
  }
});

test("hosted posture: an ADMIN writer works (the production operator lane)", async () => {
  const h = freshHarness({ posture: { localMode: false }, adminGroups: ["platform"] });
  try {
    const r = await fetch(`${h.base}/api/tide/tasks/t1/thread`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-user": "aloadtree@gmail.com", "x-groups": "platform" },
      body: JSON.stringify({ text: "admin speaking", reply: false }),
    });
    assert.equal(r.status, 202);
    const read = await (await get(h.base, "/api/tide/tasks/t1/thread", "aloadtree@gmail.com")).json();
    assert.equal(read.messages.length, 1);
  } finally {
    await h.close();
  }
});

test("no worker session: real replier refuses, zero spawns, system row no_worker_session", async () => {
  // Inject the REAL replier with a fake exec: the session guard lives there,
  // and the card has no task.session event, so no process may start.
  const { runThreadTurn } = await import("./task-thread-replier.js");
  let spawns = 0;
  const fakeExec = (_cmd, _args, _opts, cb) => {
    spawns += 1;
    cb(null, '{"ok":true,"text":"x"}\n', "");
  };
  const h = freshHarness({
    listEvents: async () => [], // no task.session event
    runTurn: ({ task, events, text }) => runThreadTurn({ task, events, text, execFileImpl: fakeExec, env: {} }),
  });
  try {
    const r = await post(h.base, "/api/tide/tasks/t1/thread", { text: "anyone?" });
    assert.equal(r.status, 202);
    await sleep(80);
    assert.equal(spawns, 0, "no turn was allowed to run without a session");
    const read = await (await get(h.base, "/api/tide/tasks/t1/thread")).json();
    assert.equal(read.messages.find((m) => m.kind === "human").body, "anyone?");
    const sys = read.messages.find((m) => m.kind === "system");
    assert.equal(sys.meta.code, "no_worker_session");
    assert.equal(read.messages.some((m) => m.kind === "ai"), false);
  } finally {
    await h.close();
  }
});

test("with session: stubbed turn lands kind:ai with meta.sessionId", async () => {
  const h = freshHarness();
  try {
    await post(h.base, "/api/tide/tasks/t1/thread", { text: "status?" });
    await sleep(80); // let the background turn settle
    const read = await (await get(h.base, "/api/tide/tasks/t1/thread")).json();
    const ai = read.messages.find((m) => m.kind === "ai");
    assert.ok(ai, "an ai row landed");
    assert.equal(ai.body, "ai says hi");
    assert.equal(ai.meta.sessionId, "sid-1");
    assert.equal(read.turnRunning, false);
  } finally {
    await h.close();
  }
});

test("hosted fallback: runCwd missing + runHostedTurn seam → ai row with meta.path=hosted", async () => {
  // Production chain, no runner injection: route → defaultRunTurn →
  // runThreadTurn → hosted seam. The recorded worker session is missing its
  // worktree (pod ≠ dispatch machine), so the turn runs hosted instead of
  // refusing work_missing — the seam firing is the forwarding proof.
  const missing = path.join(os.tmpdir(), `no-such-run-cwd-${Date.now()}`);
  assert.equal(fs.existsSync(missing), false);
  let hostedCalls = 0;
  const runHostedTurn = async ({ prompt }) => {
    hostedCalls += 1;
    assert.ok(String(prompt ?? "").includes("任务: t1"), "prompt carries the card context");
    return { ok: true, text: "hosted says hi", sessionId: "hs-1", harness: "dsh" };
  };
  const h = freshHarness({
    runTurn: null, // module default runner (the production hop)
    runHostedTurn,
    getTask: async (id) => ({ taskId: id, card: { source: { tide: { runCwd: missing } } } }),
  });
  try {
    await post(h.base, "/api/tide/tasks/t1/thread", { text: "status?" });
    await sleep(80);
    assert.equal(hostedCalls, 1, "the forwarded seam ran exactly once");
    const read = await (await get(h.base, "/api/tide/tasks/t1/thread")).json();
    const ai = read.messages.find((m) => m.kind === "ai");
    assert.ok(ai, "an ai row landed");
    assert.equal(ai.body, "hosted says hi");
    assert.equal(ai.meta.path, "hosted");
    assert.equal(ai.meta.sessionId, "hs-1");
    assert.equal(read.messages.some((m) => m.kind === "system"), false);
  } finally {
    await h.close();
  }
});

test("hosted fallback: seam no_provider lands a system row code=no_provider, never ai", async () => {
  const missing = path.join(os.tmpdir(), `no-such-run-cwd-${Date.now()}`);
  const h = freshHarness({
    runTurn: null, // module default runner
    runHostedTurn: async () => ({ ok: false, code: "no_provider", reason: "进程未配置模型 provider（缺 LLM_BASE_URL、LLM_API_KEY）" }),
    getTask: async (id) => ({ taskId: id, card: { source: { tide: { runCwd: missing } } } }),
  });
  try {
    await post(h.base, "/api/tide/tasks/t1/thread", { text: "status?" });
    await sleep(80);
    const read = await (await get(h.base, "/api/tide/tasks/t1/thread")).json();
    assert.equal(read.messages.some((m) => m.kind === "ai"), false);
    const sys = read.messages.find((m) => m.kind === "system");
    assert.equal(sys.meta.code, "no_provider");
  } finally {
    await h.close();
  }
});

test("hosted fallback: a throwing seam lands a system row code=session_failed, never ai", async () => {
  const missing = path.join(os.tmpdir(), `no-such-run-cwd-${Date.now()}`);
  const h = freshHarness({
    runTurn: null, // module default runner
    runHostedTurn: async () => {
      throw new Error("harness client exploded");
    },
    getTask: async (id) => ({ taskId: id, card: { source: { tide: { runCwd: missing } } } }),
  });
  try {
    await post(h.base, "/api/tide/tasks/t1/thread", { text: "status?" });
    await sleep(80);
    const read = await (await get(h.base, "/api/tide/tasks/t1/thread")).json();
    assert.equal(read.messages.some((m) => m.kind === "ai"), false);
    const sys = read.messages.find((m) => m.kind === "system");
    assert.equal(sys.meta.code, "session_failed");
  } finally {
    await h.close();
  }
});

test("a failed turn lands a system row, never an ai row", async () => {
  const h = freshHarness({
    runTurn: async () => ({ ok: false, code: "turn_timeout", reason: "timeout" }),
  });
  try {
    await post(h.base, "/api/tide/tasks/t1/thread", { text: "hello" });
    await sleep(80);
    const read = await (await get(h.base, "/api/tide/tasks/t1/thread")).json();
    assert.equal(read.messages.some((m) => m.kind === "ai"), false);
    const sys = read.messages.find((m) => m.kind === "system");
    assert.equal(sys.meta.code, "turn_timeout");
  } finally {
    await h.close();
  }
});

test("a settled turn with empty text records empty_reply instead of dropping", async () => {
  const h = freshHarness({
    runTurn: async () => ({ ok: true, state: "done", text: "  ", meta: { sessionId: "sid-1" } }),
  });
  try {
    await post(h.base, "/api/tide/tasks/t1/thread", { text: "hello" });
    await sleep(80);
    const read = await (await get(h.base, "/api/tide/tasks/t1/thread")).json();
    assert.equal(read.messages.some((m) => m.kind === "ai"), false);
    assert.equal(read.messages.find((m) => m.kind === "system").meta.code, "empty_reply");
  } finally {
    await h.close();
  }
});

test("claim/release flips ownerKind; GET reads it back", async () => {
  const h = freshHarness();
  try {
    const c = await (await post(h.base, "/api/tide/tasks/t1/thread/claim", {})).json();
    assert.equal(c.state.ownerKind, "human");
    assert.equal((await (await get(h.base, "/api/tide/tasks/t1/thread")).json()).state.ownerKind, "human");
    const rel = await (await post(h.base, "/api/tide/tasks/t1/thread/release", {})).json();
    assert.equal(rel.state.ownerKind, "ai");
  } finally {
    await h.close();
  }
});

test("read cursor advances; a stale cursor cannot unread", async () => {
  const h = freshHarness();
  try {
    const a = await (await post(h.base, "/api/tide/tasks/t1/thread", { text: "a", reply: false })).json();
    const b = await (await post(h.base, "/api/tide/tasks/t1/thread", { text: "b", reply: false })).json();
    await post(h.base, "/api/tide/tasks/t1/thread/read", { cursor: b.message.id });
    assert.equal((await (await get(h.base, "/api/tide/tasks/t1/thread")).json()).state.lastReadCursor, b.message.id);
    await post(h.base, "/api/tide/tasks/t1/thread/read", { cursor: a.message.id });
    assert.equal((await (await get(h.base, "/api/tide/tasks/t1/thread")).json()).state.lastReadCursor, b.message.id);
  } finally {
    await h.close();
  }
});

test("validation: empty text and oversized text refused", async () => {
  const h = freshHarness();
  try {
    assert.equal((await post(h.base, "/api/tide/tasks/t1/thread", { text: "  " })).status, 400);
    assert.equal((await post(h.base, "/api/tide/tasks/t1/thread", { text: "x".repeat(16_001) })).status, 400);
  } finally {
    await h.close();
  }
});

// ── Service desk handoff (blueprint service-desk, us-sd-seamless-handoff) ──

test("A1: seamless handoff — multi-turn agent chat → online human reads full history and continues in context", async () => {
  let turns = 0;
  const h = freshHarness({
    runTurn: async ({ text }) => {
      turns += 1;
      return { ok: true, state: "done", text: `agent:${text}`, meta: { sessionId: "s-1" } };
    },
  });
  try {
    // Customer and agent have a multi-turn conversation.
    await post(h.base, "/api/tide/tasks/t1/thread", { text: "我的订单是 42", reply: true }, "customer@x");
    await sleep(60);
    await post(h.base, "/api/tide/tasks/t1/thread", { text: "为什么还没发货", reply: true }, "customer@x");
    await sleep(60);
    const before = await (await get(h.base, "/api/tide/tasks/t1/thread", "customer@x")).json();
    assert.equal(before.messages.filter((m) => m.kind === "human").length, 2);
    assert.equal(before.messages.filter((m) => m.kind === "ai").length, 2);
    assert.equal(turns, 2);

    // A service-desk agent is online (heartbeat).
    const hb = await post(h.base, "/api/tide/service-desk/presence", {}, "agent@x");
    assert.equal(hb.status, 200);
    const hbBody = await hb.json();
    assert.equal(hbBody.agent.ref, "agent@x");
    assert.deepEqual(hbBody.agents.map((a) => a.ref), ["agent@x"]);
    const online = await (await get(h.base, "/api/tide/service-desk/agents", "agent@x")).json();
    assert.deepEqual(online.agents.map((a) => a.ref), ["agent@x"]);

    // Customer asks for a human.
    const req = await post(h.base, "/api/tide/tasks/t1/thread/handoff", { note: "需要人工确认地址" }, "customer@x");
    assert.equal(req.status, 200);
    const res = await req.json();
    assert.equal(res.ok, true);
    assert.equal(res.mode, "assigned");
    assert.equal(res.agentRef, "agent@x");
    assert.equal(res.ticketId, res.handoff.ticketId);
    assert.ok(String(res.ticketId).startsWith("sd_"));
    assert.equal(res.historyCount, 4);
    assert.equal(res.state.ownerKind, "human");
    assert.equal(res.state.ownerRef, "agent@x");

    // The service desk opens the session: complete pre-handoff history + record.
    const desk = await (await get(h.base, "/api/tide/tasks/t1/thread", "agent@x")).json();
    assert.equal(desk.handoff.status, "assigned");
    assert.deepEqual(
      desk.messages.slice(0, 4).map((m) => [m.kind, m.author, m.body]),
      before.messages.map((m) => [m.kind, m.author, m.body]),
      "handoff preserves every earlier message in order",
    );
    assert.equal(desk.messages[4].kind, "system");
    assert.equal(desk.messages[4].meta.code, "handoff_assigned");

    // The human replies from context; the agent stays silent and ownership holds.
    const reply = await post(h.base, "/api/tide/tasks/t1/thread", { text: "已核对，马上为你改地址" }, "agent@x");
    assert.equal(reply.status, 202);
    const rb = await reply.json();
    assert.equal(rb.reply.state, "none");
    assert.equal(rb.reply.reason, "handoff_assigned");
    await sleep(60);
    assert.equal(turns, 2, "no AI turn while the human owns the handoff");
    const after = await (await get(h.base, "/api/tide/tasks/t1/thread", "agent@x")).json();
    assert.equal(after.state.ownerKind, "human");
    assert.equal(after.state.ownerRef, "agent@x");
    assert.equal(after.messages.at(-1).body, "已核对，马上为你改地址");
    assert.equal(after.messages.at(-1).kind, "human");
    assert.equal(after.messages.at(-1).author, "agent@x");

    // Releasing hands the thread back to AI; the next message may run the agent.
    const rel = await (await post(h.base, "/api/tide/tasks/t1/thread/release", {}, "agent@x")).json();
    assert.equal(rel.state.ownerKind, "ai");
    assert.equal(rel.handoff.status, "returned");
    await post(h.base, "/api/tide/tasks/t1/thread", { text: "还有问题吗" }, "customer@x");
    await sleep(60);
    assert.equal(turns, 3, "AI answers again after release");
  } finally {
    await h.close();
  }
});

test("A2: no agent online — customer is told waiting/async ticket, nobody fakes a takeover, history intact", async () => {
  let turns = 0;
  const h = freshHarness({
    runTurn: async ({ text }) => {
      turns += 1;
      return { ok: true, state: "done", text: `agent:${text}`, meta: { sessionId: "s-1" } };
    },
  });
  try {
    await post(h.base, "/api/tide/tasks/t1/thread", { text: "订单 42 在哪", reply: true }, "customer@x");
    await sleep(60);
    await post(h.base, "/api/tide/tasks/t1/thread", { text: "一直没收到", reply: true }, "customer@x");
    await sleep(60);
    assert.equal(turns, 2);
    const before = await (await get(h.base, "/api/tide/tasks/t1/thread", "customer@x")).json();
    const historyBodies = before.messages.map((m) => m.body);
    assert.equal(historyBodies.length, 4);

    // Nobody is on the service desk.
    const online0 = await (await get(h.base, "/api/tide/service-desk/agents", "customer@x")).json();
    assert.deepEqual(online0.agents, []);

    const req = await post(h.base, "/api/tide/tasks/t1/thread/handoff", { note: "转人工" }, "customer@x");
    assert.equal(req.status, 202);
    const res = await req.json();
    assert.equal(res.ok, true);
    assert.equal(res.mode, "waiting");
    assert.equal(res.status, "waiting");
    assert.ok(String(res.ticketId).startsWith("sd_"));
    assert.equal(res.historyCount, 4);
    assert.equal(res.state.ownerKind, "unassigned", "must not claim a human agent took over");
    assert.equal(res.state.ownerRef, null);

    // The thread carries the full history + an honest waiting notice.
    const thread = await (await get(h.base, "/api/tide/tasks/t1/thread", "customer@x")).json();
    assert.equal(thread.handoff.status, "waiting");
    assert.equal(thread.handoff.ticketId, res.ticketId);
    assert.deepEqual(thread.messages.slice(0, 4).map((m) => m.body), historyBodies);
    const notice = thread.messages[4];
    assert.equal(notice.kind, "system");
    assert.equal(notice.meta.code, "handoff_waiting");
    assert.match(notice.body, /没有客服在线/);
    assert.match(notice.body, /异步工单/);
    assert.ok(notice.body.includes(res.ticketId));

    // The service-desk inbox surfaces the waiting ticket.
    const inbox = await (await get(h.base, "/api/tide/threads", "customer@x")).json();
    const row = inbox.threads.find((t) => t.taskId === "t1");
    assert.equal(row.handoff.status, "waiting");
    assert.equal(row.handoff.ticketId, res.ticketId);

    // A follow-up message while waiting does not run the AI nor fake ownership.
    const follow = await post(h.base, "/api/tide/tasks/t1/thread", { text: "那我先等着" }, "customer@x");
    assert.equal(follow.status, 202);
    const fb = await follow.json();
    assert.equal(fb.reply.state, "none");
    assert.equal(fb.reply.reason, "handoff_waiting");
    await sleep(60);
    assert.equal(turns, 2, "AI must not answer while the handoff is waiting");
    const still = await (await get(h.base, "/api/tide/tasks/t1/thread", "customer@x")).json();
    assert.equal(still.state.ownerKind, "unassigned");

    // A human agent comes online and claims the waiting ticket.
    await post(h.base, "/api/tide/service-desk/presence", {}, "agent@x");
    const claimed = await (await post(h.base, "/api/tide/tasks/t1/thread/claim", {}, "agent@x")).json();
    assert.equal(claimed.state.ownerKind, "human");
    assert.equal(claimed.state.ownerRef, "agent@x");
    assert.equal(claimed.handoff.status, "assigned");
    assert.equal(claimed.handoff.agentRef, "agent@x");
    const afterClaim = await (await get(h.base, "/api/tide/tasks/t1/thread", "agent@x")).json();
    assert.equal(afterClaim.handoff.status, "assigned");
    assert.deepEqual(afterClaim.messages.slice(0, 4).map((m) => m.body), historyBodies);
  } finally {
    await h.close();
  }
});

test("handoff refuses an empty thread (nothing to hand over) and expires stale presence via injected clock", async () => {
  let clock = 1_800_000_000_000;
  const h = freshHarness({ now: () => clock, agentOnlineWindowMs: 60_000 });
  try {
    const empty = await post(h.base, "/api/tide/tasks/empty/thread/handoff", {}, "customer@x");
    assert.equal(empty.status, 409);
    assert.equal((await empty.json()).code, "thread_empty");

    await post(h.base, "/api/tide/tasks/t1/thread", { text: "hi", reply: false }, "customer@x");
    await post(h.base, "/api/tide/service-desk/presence", { ref: "agent@x" }, "agent@x");
    clock += 60_001; // heartbeat is now stale
    const agents = await (await get(h.base, "/api/tide/service-desk/agents", "customer@x")).json();
    assert.deepEqual(agents.agents, []);
    const req = await post(h.base, "/api/tide/tasks/t1/thread/handoff", {}, "customer@x");
    assert.equal(req.status, 202);
    const body = await req.json();
    assert.equal(body.mode, "waiting");
    assert.equal(body.state.ownerKind, "unassigned");
  } finally {
    await h.close();
  }
});

test("A1: service desk reads complete history beyond the 200-row window (?all=1), and normal paging stays intact", async () => {
  const h = freshHarness();
  try {
    for (let i = 1; i <= 230; i += 1) {
      h.store.appendMessage({ taskId: "long", kind: i % 2 === 0 ? "human" : "ai", author: i % 2 === 0 ? "customer@x" : "ai", body: `turn-${i}`, now: 1_800_000_000_000 + i });
    }
    const paged = await (await get(h.base, "/api/tide/tasks/long/thread?limit=200", "agent@x")).json();
    assert.equal(paged.messages.length, 200, "legacy page window unchanged");
    assert.equal(paged.messages.at(-1).body, "turn-200");
    const all = await (await get(h.base, "/api/tide/tasks/long/thread?all=1", "agent@x")).json();
    assert.equal(all.ok, true);
    assert.equal(all.truncated, false);
    assert.equal(all.messages.length, 230);
    assert.deepEqual([all.messages[0].body, all.messages.at(-1).body], ["turn-1", "turn-230"]);
  } finally {
    await h.close();
  }
});

test("A2→A1: an agent replying in a waiting ticket takes it over instead of leaving it unassigned", async () => {
  let turns = 0;
  const h = freshHarness({
    runTurn: async ({ text }) => {
      turns += 1;
      return { ok: true, state: "done", text: `agent:${text}`, meta: { sessionId: "s-1" } };
    },
  });
  try {
    await post(h.base, "/api/tide/tasks/t1/thread", { text: "订单 42 有问题", reply: true }, "customer@x");
    await sleep(60);
    assert.equal(turns, 1);
    const wait = await (await post(h.base, "/api/tide/tasks/t1/thread/handoff", {}, "customer@x")).json();
    assert.equal(wait.mode, "waiting");
    assert.equal(wait.state.ownerKind, "unassigned");

    // A human agent answers directly in the waiting thread (no explicit claim click).
    const reply = await post(h.base, "/api/tide/tasks/t1/thread", { text: "我来帮你查订单 42" }, "agent@x");
    assert.equal(reply.status, 202);
    const rb = await reply.json();
    assert.equal(rb.reply.state, "none");
    assert.equal(rb.reply.reason, "handoff_assigned");
    await sleep(60);
    assert.equal(turns, 1, "AI never answers after the human took over");

    const thread = await (await get(h.base, "/api/tide/tasks/t1/thread?all=1", "agent@x")).json();
    assert.equal(thread.handoff.status, "assigned");
    assert.equal(thread.handoff.agentRef, "agent@x");
    assert.equal(thread.state.ownerKind, "human");
    assert.equal(thread.state.ownerRef, "agent@x");
    const codes = thread.messages.map((m) => m.meta?.code).filter(Boolean);
    assert.deepEqual(codes, ["handoff_waiting", "handoff_claimed"]);
    assert.deepEqual(thread.messages.slice(0, 2).map((m) => m.body), ["订单 42 有问题", "agent:订单 42 有问题"]);
    assert.equal(thread.messages[2].meta.code, "handoff_waiting");
    assert.equal(thread.messages[3].body, "我来帮你查订单 42");
    assert.equal(thread.messages[3].kind, "human");
    assert.equal(thread.messages[4].meta.code, "handoff_claimed");
  } finally {
    await h.close();
  }
});

test("A1/A2: handoff requested while an AI turn is in flight suppresses the late AI answer", async () => {
  let releaseTurn;
  let markStarted;
  const started = new Promise((resolve) => { markStarted = resolve; });
  const h = freshHarness({
    runTurn: async () => {
      markStarted();
      return await new Promise((resolve) => { releaseTurn = resolve; });
    },
  });
  try {
    await post(h.base, "/api/tide/tasks/t1/thread", { text: "为什么没发货", reply: true }, "customer@x");
    await started;
    const handoff = await post(h.base, "/api/tide/tasks/t1/thread/handoff", {}, "customer@x");
    assert.equal(handoff.status, 202);
    assert.equal((await handoff.json()).mode, "waiting");

    releaseTurn({ ok: true, state: "done", text: "late AI answer", meta: { sessionId: "s-1" } });
    await sleep(80);
    const thread = await (await get(h.base, "/api/tide/tasks/t1/thread?all=1", "customer@x")).json();
    assert.equal(thread.messages.some((m) => m.body === "late AI answer"), false, "AI answer must not land after handoff");
    const tail = thread.messages.at(-1);
    assert.equal(tail.kind, "system");
    assert.equal(tail.meta.code, "turn_suppressed_handoff");
    assert.equal(tail.meta.handoffStatus, "waiting");
    assert.equal(thread.handoff.status, "waiting");
    assert.equal(thread.turnRunning, false, "turn gate released");
  } finally {
    await h.close();
  }
});

// ── Service desk ticket ownership (blueprint service-desk, us-sd-ticket-ownership) ──

test("A1: conversation → ticket assigned to a person — owner+status, visible in owner inbox until closed", async () => {
  const h = freshHarness();
  try {
    // Empty conversation cannot become a ticket.
    const empty = await post(h.base, "/api/tide/tasks/empty/thread/ticket/assign", { assignee: "agent@x" }, "lead@x");
    assert.equal(empty.status, 409);
    assert.equal((await empty.json()).code, "thread_empty");

    await post(h.base, "/api/tide/tasks/t1/thread", { text: "订单 42 没发货", reply: false }, "customer@x");
    const missing = await post(h.base, "/api/tide/tasks/t1/thread/ticket/assign", {}, "lead@x");
    assert.equal(missing.status, 400);
    assert.equal((await missing.json()).code, "assignee_required");

    const assign = await post(h.base, "/api/tide/tasks/t1/thread/ticket/assign", { assignee: "agent@x", note: "转工单" }, "lead@x");
    assert.equal(assign.status, 200);
    const ab = await assign.json();
    assert.equal(ab.ok, true);
    assert.equal(ab.ticket.status, "assigned");
    assert.equal(ab.ticket.assignee, "agent@x");
    assert.equal(ab.ticket.agentRef, "agent@x");
    assert.equal(ab.ticket.assignedBy, "lead@x");
    assert.ok(String(ab.ticket.ticketId).startsWith("sd_"));
    assert.equal(ab.state.ownerKind, "human");
    assert.equal(ab.state.ownerRef, "agent@x");

    // Viewing the thread shows the ticket owner/status and the assignment record.
    const thread = await (await get(h.base, "/api/tide/tasks/t1/thread?all=1", "agent@x")).json();
    assert.equal(thread.ticket.status, "assigned");
    assert.equal(thread.ticket.agentRef, "agent@x");
    assert.equal(thread.handoff.ticketId, ab.ticket.ticketId);
    const last = thread.messages.at(-1);
    assert.equal(last.kind, "system");
    assert.equal(last.meta.code, "ticket_assigned");
    assert.equal(last.meta.ticketId, ab.ticket.ticketId);
    assert.equal(last.meta.assignee, "agent@x");

    // Owner's inbox (`assignee` + open=1) shows it; another agent's does not.
    const mine = await (await get(h.base, "/api/tide/threads?assignee=agent@x&open=1", "agent@x")).json();
    assert.deepEqual(mine.threads.map((t) => t.taskId), ["t1"]);
    assert.equal(mine.threads[0].ticket.status, "assigned");
    assert.equal(mine.threads[0].ticket.agentRef, "agent@x");
    const other = await (await get(h.base, "/api/tide/threads?assignee=other@x&open=1", "other@x")).json();
    assert.deepEqual(other.threads, []);
  } finally {
    await h.close();
  }
});

test("A2: closing a ticket records conclusion + operator; closed ticket leaves open inbox but keeps audit trail", async () => {
  const h = freshHarness();
  try {
    await post(h.base, "/api/tide/tasks/t1/thread", { text: "退款还没到", reply: false }, "customer@x");
    const assign = await (await post(h.base, "/api/tide/tasks/t1/thread/ticket/assign", { assignee: "agent@x" }, "lead@x")).json();
    assert.equal(assign.ticket.status, "assigned");

    // Silent closure is refused and leaves the ticket open with no closure message.
    const silent = await post(h.base, "/api/tide/tasks/t1/thread/ticket/close", { conclusion: "  " }, "agent@x");
    assert.equal(silent.status, 400);
    assert.equal((await silent.json()).code, "conclusion_required");
    const still = await (await get(h.base, "/api/tide/tasks/t1/thread", "agent@x")).json();
    assert.equal(still.ticket.status, "assigned");
    assert.equal(still.messages.some((m) => m.meta?.code === "ticket_closed"), false);

    const noTicket = await post(h.base, "/api/tide/tasks/nope/thread/ticket/close", { conclusion: "已处理" }, "agent@x");
    assert.equal(noTicket.status, 404);
    assert.equal((await noTicket.json()).code, "ticket_not_found");

    // Close with conclusion; the authenticated writer is the recorded operator.
    const close = await post(h.base, "/api/tide/tasks/t1/thread/ticket/close", { conclusion: "已核实并补发" }, "agent@x");
    assert.equal(close.status, 200);
    const cb = await close.json();
    assert.equal(cb.ticket.status, "closed");
    assert.equal(cb.ticket.ticketId, assign.ticket.ticketId);
    assert.equal(cb.ticket.conclusion, "已核实并补发");
    assert.equal(cb.ticket.closedBy, "agent@x");
    assert.ok(cb.ticket.closedAt > 0);

    // View: closure conclusion + operator record are on both the ticket and the conversation.
    const view = await (await get(h.base, "/api/tide/tasks/t1/thread?all=1", "agent@x")).json();
    assert.equal(view.ticket.status, "closed");
    assert.equal(view.ticket.conclusion, "已核实并补发");
    assert.equal(view.ticket.closedBy, "agent@x");
    const closedMsg = view.messages.find((m) => m.meta?.code === "ticket_closed");
    assert.ok(closedMsg, "closure is recorded in the conversation, not silent");
    assert.equal(closedMsg.kind, "system");
    assert.equal(closedMsg.meta.ticketId, assign.ticket.ticketId);
    assert.equal(closedMsg.meta.conclusion, "已核实并补发");
    assert.equal(closedMsg.meta.operator, "agent@x");
    assert.match(closedMsg.body, /已核实并补发/);
    assert.match(closedMsg.body, /agent@x/);

    // Closed ticket disappears from the owner's open inbox; full inbox keeps the closure record.
    const openInbox = await (await get(h.base, "/api/tide/threads?assignee=agent@x&open=1", "agent@x")).json();
    assert.deepEqual(openInbox.threads, []);
    const allInbox = await (await get(h.base, "/api/tide/threads?assignee=agent@x", "agent@x")).json();
    assert.equal(allInbox.threads.length, 1);
    assert.equal(allInbox.threads[0].ticket.status, "closed");
    assert.equal(allInbox.threads[0].ticket.conclusion, "已核实并补发");
    assert.equal(allInbox.threads[0].ticket.closedBy, "agent@x");
  } finally {
    await h.close();
  }
});
