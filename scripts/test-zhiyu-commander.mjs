// Room commander contract (add-room-commander 1.1 / 1.2).
// Run: node --test scripts/test-zhiyu-commander.mjs
//
// The commander exists because a round with no owner can legally produce nothing
// (2026-11-19: 44s of dead air in a customer group). These tests pin the two
// properties that make it safe: a decision is STRUCTURED or it is null, and one
// invented seat never costs the whole round.

import test from "node:test";
import assert from "node:assert/strict";

import { parseDecision, createCommander, buildCommanderPrompt, COMMANDER_INTENTS, dispatchableSeats, shouldRunCommander } from "../gateway/zhiyu/commander.js";

const SEATS = [
  { id: "mem_a", display: "产品顾问", ref: "pack:advisor", kind: "agent", state: "active" },
  { id: "mem_b", display: "项目评估师", ref: "pack:assessor", kind: "agent", state: "active" },
];

test("a well-formed decision survives parsing", () => {
  const d = parseDecision(
    { intent: "task", dispatch: [{ seatId: "mem_a", points: "看本周产品线进展" }], selfAnswer: false, receipt: true, noOneReason: null },
    { seats: SEATS },
  );
  assert.equal(d.intent, "task");
  assert.deepEqual(d.dispatch, [{ seatId: "mem_a", points: "看本周产品线进展" }]);
  assert.equal(d.receipt, true);
});

test("fenced JSON is the actual contract, not leniency", () => {
  // Models fence JSON routinely; failing on it would degrade every other turn.
  const d = parseDecision('```json\n{"intent":"meta","selfAnswer":true}\n```', { seats: SEATS });
  assert.equal(d.selfAnswer, true);
  assert.equal(d.intent, "meta");
});

test("prose is not a decision — it is null, and the caller degrades", () => {
  // The failure mode this whole module exists to prevent: a model that talks a
  // great deal and decides nothing.
  assert.equal(parseDecision("我觉得应该让产品顾问来回答这个问题", { seats: SEATS }), null);
  assert.equal(parseDecision("", { seats: SEATS }), null);
  assert.equal(parseDecision(null, { seats: SEATS }), null);
  assert.equal(parseDecision("{not json", { seats: SEATS }), null);
});

test("deciding nothing is null, not a silent broadcast", () => {
  assert.equal(parseDecision({ intent: "task" }, { seats: SEATS }), null);
  assert.equal(parseDecision({ intent: "task", dispatch: [], selfAnswer: false }, { seats: SEATS }), null);
});

test("an invented seat is dropped, not fatal", () => {
  const d = parseDecision(
    { intent: "task", dispatch: [{ seatId: "mem_ghost", points: "x" }, { seatId: "mem_a", points: "y" }] },
    { seats: SEATS },
  );
  assert.equal(d.dispatch.length, 1, "the real seat still gets its dispatch");
  assert.equal(d.dispatch[0].seatId, "mem_a");
  assert.equal(d.hallucinated, 1, "and the invention is counted so it can be logged");
});

test("self-answering AND dispatching is not a decision", () => {
  // Mutually exclusive by construction; both set means the model ducked the call.
  assert.equal(
    parseDecision({ intent: "task", selfAnswer: true, dispatch: [{ seatId: "mem_a", points: "x" }] }, { seats: SEATS }),
    null,
  );
});

test("an unrecognised intent degrades to 'unclear' rather than throwing", () => {
  const d = parseDecision({ intent: "interpretive-dance", selfAnswer: true }, { seats: SEATS });
  assert.equal(d.intent, "unclear");
  assert.ok(COMMANDER_INTENTS.includes(d.intent));
});

test("the prompt names every seat with the id the decision must use", () => {
  const p = buildCommanderPrompt({
    room: { id: "zy_1", title: "幕僚团" },
    sender: { display: "老板", ref: "boss@x" },
    message: { content: "本周产品线进展" },
    seats: SEATS,
  });
  assert.ok(p.includes("id=mem_a"), "seat ids must be visible or the model cannot name them");
  assert.ok(p.includes("本周产品线进展"), "the message rides the prompt");
  assert.ok(p.includes("selfAnswer=true"), "the self-answer rule is stated");
});

test("the commander yields a decision for an ordinary message (no more broadcast default)", async () => {
  const route = createCommander({
    enabled: () => true,
    callCommander: async () => JSON.stringify({ intent: "task", dispatch: [{ seatId: "mem_a", points: "查进展" }] }),
  });
  const out = await route({ room: { id: "zy_1" }, member: { ref: "boss@x", display: "老板" }, message: { content: "本周产品线进展" }, agents: SEATS });
  assert.equal(out.basis, "commander");
  assert.equal(out.recipients.length, 1);
  assert.equal(out.recipients[0].id, "mem_a");
  assert.equal(out.receipt, true, "a dispatch is always preceded by a receipt");
});

test("greeting goes to the commander itself instead of waking seats", async () => {
  const route = createCommander({
    enabled: () => true,
    callCommander: async () => JSON.stringify({ intent: "greeting", selfAnswer: true }),
  });
  const out = await route({ room: { id: "zy_1" }, member: { ref: "g@x" }, message: { content: "你好" }, agents: SEATS });
  assert.equal(out.selfAnswer, true);
  assert.equal(out.recipients.length, 0, "no seat should be woken for a greeting");
});

test("nobody suitable carries a reason, so the group is never left guessing", async () => {
  const route = createCommander({
    enabled: () => true,
    callCommander: async () => JSON.stringify({ intent: "task", dispatch: [], noOneReason: "这个问题需要数据权限，请联系管理员" }),
  });
  const out = await route({ room: { id: "zy_1" }, member: { ref: "g@x" }, message: { content: "内部财务数据" }, agents: SEATS });
  assert.equal(out.basis, "commander_none");
  assert.equal(out.reason, "这个问题需要数据权限，请联系管理员");
});

test("a commander failure is null, so the router keeps today's behaviour", async () => {
  const route = createCommander({ enabled: () => true, callCommander: async () => { throw new Error("model down"); }, log: { warn() {} } });
  const out = await route({ room: { id: "zy_1" }, member: { ref: "g@x" }, message: { content: "x" }, agents: SEATS });
  assert.equal(out, null, "null = not my policy → the router broadcasts and records a degradation");
});

test("a slow commander times out instead of hanging the round", async () => {
  const route = createCommander({
    enabled: () => true,
    timeoutMs: 30,
    callCommander: () => new Promise((r) => setTimeout(() => r(JSON.stringify({ selfAnswer: true })), 5000)),
    log: { warn() {} },
  });
  const started = Date.now();
  const out = await route({ room: { id: "zy_1" }, member: { ref: "g@x" }, message: { content: "x" }, agents: SEATS });
  assert.equal(out, null);
  assert.ok(Date.now() - started < 1000, "the round must not wait for a stuck commander");
});

test("switch off = the seam is not supplied, byte-identical to before", async () => {
  const route = createCommander({ enabled: () => false, callCommander: async () => JSON.stringify({ selfAnswer: true }) });
  const out = await route({ room: { id: "zy_1" }, member: { ref: "g@x" }, message: { content: "x" }, agents: SEATS });
  assert.equal(out, null);
});

// ── Applicability (commander-skips-non-dispatchable-seats) ───────────────────
// An AG-UI seat answers one fixed protocol turn; it cannot be given someone
// else's job. With it as the only candidate the commander was one wasted model
// call plus a commander_degraded row per turn, in production.

const AGUI = { "agui-trade": { url: "http://fd-erp-agui/agui/agent" } };
const ORDINARY = [
  { id: "mem_a", display: "产品顾问", ref: "pack:advisor", kind: "agent", state: "active" },
];
const AGUI_SEAT = [
  { id: "mem_z", display: "交易助手", ref: "agui-trade", kind: "agent", state: "active" },
];

test("an all-AG-UI seat set has no commander candidate", () => {
  assert.deepEqual(dispatchableSeats(AGUI_SEAT, AGUI), []);
  assert.equal(shouldRunCommander(dispatchableSeats(AGUI_SEAT, AGUI), true), false);
});

test("ordinary seats survive filtering unchanged, in the same order", () => {
  const mixed = [...ORDINARY, ...AGUI_SEAT];
  const kept = dispatchableSeats(mixed, AGUI);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].ref, "pack:advisor");
});

test("an unregistered seat is ordinary — a wrong name registry narrows, never starves", () => {
  const unknown = [{ id: "mem_q", ref: "pack:who", kind: "agent", state: "active" }];
  assert.deepEqual(dispatchableSeats(unknown, AGUI), unknown);
});

test("bad registration input degrades to 'everyone is ordinary'", () => {
  for (const bad of [null, undefined, "", "not json", "{oops", [], 42]) {
    assert.deepEqual(dispatchableSeats(ORDINARY, bad), ORDINARY);
  }
});

test("an empty seat list never needs a commander, whatever the switch says", () => {
  assert.equal(shouldRunCommander([], true), false);
  assert.equal(shouldRunCommander(null, true), false);
  assert.equal(shouldRunCommander(ORDINARY, false), false);
  assert.equal(shouldRunCommander(ORDINARY, true), true);
});

test("a self-answer names its host from the candidate set, never a fixed-action seat", async () => {
  const route = createCommander({
    enabled: () => true,
    callCommander: async () => JSON.stringify({ intent: "greeting", selfAnswer: true }),
  });
  // Same seats the wiring hands over: the AG-UI seat has already been filtered out.
  const out = await route({ room: { id: "zy_1" }, member: { ref: "g@x" }, message: { content: "你好" }, agents: ORDINARY });
  assert.equal(out.selfAnswer, true);
  assert.deepEqual(out.host, { ref: "pack:advisor", display: "产品顾问", kind: "agent" });
});

// ── End-to-end through the real router ───────────────────────────────────────
import { registerZhiyuRoutes } from "../gateway/zhiyu/index.js";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

async function boot({ commanderOn, aguiAgents = {}, settleTurn = undefined }) {
  const app = express();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zhiyu-cmd-"));
  const calls = []; // { ref, text }
  // AG-UI seats are served by the bridge, not by this fake lane — an unreachable
  // url would fail the turn, which is NOT what these tests are about. Booking the
  // call and answering plainly keeps the seat's own behaviour out of the way.
  const asAgui = (member) => Object.hasOwn(aguiAgents, member?.ref ?? "");
  const zhiyu = registerZhiyuRoutes(app, {
    dataRoot: tmp,
    env: { ...process.env, ZHIYU_ROOM_COMMANDER: commanderOn ? "1" : "", ZHIYU_AGUI_AGENTS: JSON.stringify(aguiAgents) },
    ...(settleTurn ? { settleTurn } : {}),
    resolveUser: (req) => (req.headers["x-user"] ? { email: req.headers["x-user"], groups: [] } : null),
    rejectUnauthenticated: (_q, res) => res.status(401).json({ error: "auth" }),
    callAgent: async (member, { text, contextId }) => {
      calls.push({ ref: member.ref, text, contextId });
      if (asAgui(member)) return { text: `${member.display}的 AG-UI 回复` };
      // The commander borrows a real seat's deployment (an invented ref has no
      // deployment behind it — production taught us that on the first live turn),
      // so it is recognised by its contextId, not by its ref.
      if (String(contextId ?? "").startsWith("room-commander:")) {
        // The commander sees the roster and picks the first seat for a task,
        // answers greetings itself, and declines when told nobody fits.
        // Match the USER'S line only — the prompt template itself contains the
        // word `selfAnswer` (it is a rule), so matching the whole prompt would
        // classify every message as a greeting. That bug was in this fixture, and
        // it is worth the comment: the same trap is waiting for any real
        // implementation that scans its own prompt.
        const userLine = text.slice(text.lastIndexOf("说："));
        if (/你好|寒暄/.test(userLine)) return { text: JSON.stringify({ intent: "greeting", selfAnswer: true }) };
        const id = /id=(mem_[a-z0-9]+)/.exec(text)?.[1];
        return { text: JSON.stringify({ intent: "task", dispatch: id ? [{ seatId: id, points: "处理它" }] : [] }) };
      }
      return { text: `${member.display}的实质回答` };
    },
  });
  const srv = app.listen(0);
  await new Promise((r) => srv.once("listening", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const j = async (method, p, body, user = "a@x") => {
    const r = await fetch(base + p, {
      method,
      headers: { "x-user": user, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return r.json();
  };
  return { zhiyu, calls, j, close: () => srv.close() };
}

// Seats are added through the store (the same way the router tests do it): an
// INVITE is not a seat — it is an offer, and an unanswered offer leaves the room
// empty, which is a different scenario from the one under test.
async function seedRoom(j, zhiyu, refs) {
  const room = await j("POST", "/api/zhiyu/rooms", { title: "t" });
  const roomId = room.room?.id ?? room.id;
  for (const ref of refs) zhiyu.store.memberAdd({ roomId, kind: "agent", ref, display: ref });
  return roomId;
}

// The commander turn borrows a real seat's deployment and settles asynchronously;
// a fixed sleep is a race under parallel CI load (shard 5 red'd here while the
// same code passed locally). Poll the condition up to a generous ceiling instead:
// the assertion is about WHICH seat settled, never about how fast.
async function waitFor(predicate, { timeoutMs = 5000, stepMs = 50 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (predicate()) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, stepMs));
  }
}


test("with the commander on, a task message reaches exactly the seat it chose", async () => {
  const { zhiyu, calls, j, close } = await boot({ commanderOn: true });
  const roomId = await seedRoom(j, zhiyu, ["advisor", "assessor"]);
  await j("POST", `/api/zhiyu/rooms/${roomId}/messages`, { content: "本周产品线进展" });
  await new Promise((r) => setTimeout(r, 600));

  const seatCalls = calls.filter((c) => !String(c.contextId ?? "").startsWith("room-commander:"));
  assert.equal(seatCalls.length, 1, "one dispatch, one seat woken — not a broadcast");

  const rows = zhiyu.store.messagesAfter(roomId, 0, {});
  assert.equal(rows.filter((r) => r.meta?.event === "commander_decision").length, 0, "a dispatch is not a self-answer");
  const receipt = rows.find((r) => r.meta?.event === "commander_receipt");
  assert.ok(receipt, "the group gets a receipt before the seat finishes");
  const agentRow = rows.find((r) => r.kind === "agent");
  assert.ok(agentRow, "and then the answer");
  assert.ok(receipt.createdAt <= agentRow.createdAt, "receipt first, answer second");
  close();
});

test("with the commander on, a greeting is answered by the commander, not by waking seats", async () => {
  const { zhiyu, calls, j, close } = await boot({ commanderOn: true });
  const roomId = await seedRoom(j, zhiyu, ["advisor", "assessor"]);
  await j("POST", `/api/zhiyu/rooms/${roomId}/messages`, { content: "你好" });
  await new Promise((r) => setTimeout(r, 600));

  // The commander runs ON a seat's deployment, so exactly one model call happens
  // (the commander's own). What must NOT happen is a SEAT TURN — no agent row
  // attributed to a seat, and no all-passed round.
  const seatTurns = calls.filter((c) => !String(c.contextId ?? "").startsWith("room-commander:"));
  assert.equal(seatTurns.length, 0, "no seat gets a turn of its own on a greeting");
  const rows = zhiyu.store.messagesAfter(roomId, 0, {});
  assert.ok(!rows.some((r) => r.meta?.event === "all_passed"), "and the round never reaches all-passed");
  const answered = rows.find((r) => r.kind === "agent");
  assert.ok(answered, "the commander answered the greeting itself");
  assert.equal(answered.meta?.mode, "commander", "and the row says so");
  close();
});

test("a self-answer settles against the host seat that actually ran it", async () => {
  // Live evidence (2026-12-01 03:08/03:58 in the production 幕僚团 room): both
  // answered greetings wrote `settle_unbilled — agent seat has no live
  // deployment (__commander__)`. The answer ran on a real seat's deployment, so
  // that seat's key is the one that paid; an invented ref can never resolve.
  const settled = [];
  const { zhiyu, j, close } = await boot({
    commanderOn: true,
    settleTurn: async (member, opts) => { settled.push({ member, opts }); },
  });
  const roomId = await seedRoom(j, zhiyu, ["advisor", "assessor"]);
  await j("POST", `/api/zhiyu/rooms/${roomId}/messages`, { content: "你好" });
  // Wait for the self-answer's settle rather than a fixed 900ms — the borrow-a-
  // seat turn can exceed that under CI load (the assertion is about the seat,
  // not the latency). Then a short grace so any (wrong) settle_unbilled row
  // would have landed before the negative check below.
  const settledInTime = await waitFor(() => settled.length >= 1);
  assert.ok(settledInTime, "the answer settled within the ceiling");
  await new Promise((r) => setTimeout(r, 150));

  const rows = zhiyu.store.messagesAfter(roomId, 0, {});
  assert.ok(rows.some((r) => r.kind === "agent" && r.meta?.mode === "commander"), "the commander answered");
  assert.ok(!rows.some((r) => r.meta?.event === "settle_unbilled"), "and did not settle unbilled");
  assert.equal(settled.length, 1, "exactly one settle for the answer");
  assert.equal(settled[0].member.ref, "advisor", "settled against the seat that hosted the answer");
  assert.notEqual(settled[0].member.ref, "__commander__", "never the invented commander ref");
  assert.match(settled[0].opts.usageId, /-commander$/, "the 'spent deciding' suffix survives");
  close();
});

test("a commander settle failure (upstream 502) is settle_failed, not expected unbilled", async () => {
  const { zhiyu, j, close } = await boot({
    commanderOn: true,
    settleTurn: async () => {
      const err = new Error("upstream 502");
      err.code = "SETTLE_UPSTREAM_502";
      throw err;
    },
  });
  const roomId = await seedRoom(j, zhiyu, ["advisor", "assessor"]);
  await j("POST", `/api/zhiyu/rooms/${roomId}/messages`, { content: "你好" });

  const arrived = await waitFor(() => zhiyu.store.messagesAfter(roomId, 0, {}).some((r) => r.meta?.event === "settle_failed"));
  assert.ok(arrived, "a real settlement failure is recorded in the room");
  const rows = zhiyu.store.messagesAfter(roomId, 0, {});
  const failed = rows.find((r) => r.meta?.event === "settle_failed");
  assert.equal(failed.meta.code, "SETTLE_UPSTREAM_502", "stable code lands on the row");
  assert.equal(failed.visibility, "shared", "and it is visible to the room");
  assert.equal(rows.filter((r) => r.meta?.event === "settle_unbilled").length, 0, "a 502 is not disguised as a missing billing key");
  close();
});

test("a commander NO_BILLING_KEY stays the expected settle_unbilled", async () => {
  const { zhiyu, j, close } = await boot({
    commanderOn: true,
    settleTurn: async () => {
      const err = new Error("no key");
      err.code = "NO_BILLING_KEY";
      throw err;
    },
  });
  const roomId = await seedRoom(j, zhiyu, ["advisor", "assessor"]);
  await j("POST", `/api/zhiyu/rooms/${roomId}/messages`, { content: "你好" });

  const arrived = await waitFor(() => zhiyu.store.messagesAfter(roomId, 0, {}).some((r) => r.meta?.event === "settle_unbilled"));
  assert.ok(arrived, "a missing key is the expected unbilled row");
  const rows = zhiyu.store.messagesAfter(roomId, 0, {});
  assert.equal(rows.filter((r) => r.meta?.event === "settle_failed").length, 0, "no false settlement-failure alarm");
  close();
});

test("with the commander OFF, behaviour is the legacy broadcast (no receipt, no decision)", async () => {
  const { zhiyu, j, close } = await boot({ commanderOn: false });
  const roomId = await seedRoom(j, zhiyu, ["advisor", "assessor"]);
  await j("POST", `/api/zhiyu/rooms/${roomId}/messages`, { content: "本周产品线进展" });
  await new Promise((r) => setTimeout(r, 600));
  const rows = zhiyu.store.messagesAfter(roomId, 0, {});
  assert.ok(!rows.some((r) => r.meta?.event === "commander_receipt"), "no receipt without the switch");
  assert.ok(!rows.some((r) => r.meta?.event === "commander_decision"), "no decision without the switch");
  close();
});

test("an all-AG-UI room makes no commander call and writes no degradation row", async () => {
  const { zhiyu, calls, j, close } = await boot({
    commanderOn: true,
    aguiAgents: { "agui-trade": { url: "http://127.0.0.1:1/agui/agent" } },
  });
  const roomId = await seedRoom(j, zhiyu, ["agui-trade"]);
  await j("POST", `/api/zhiyu/rooms/${roomId}/messages`, { content: "我要下单" });
  await new Promise((r) => setTimeout(r, 400));

  assert.equal(
    calls.filter((c) => String(c.contextId ?? "").startsWith("room-commander:")).length,
    0,
    "no fixed-action seat is ever asked who should take the work",
  );
  const rows = zhiyu.store.messagesAfter(roomId, 0, {});
  assert.ok(!rows.some((r) => r.meta?.event === "commander_degraded"), "skipping is not a failure");
  assert.ok(!rows.some((r) => r.meta?.event === "commander_receipt"), "and no receipt either");
  close();
});

test("mixing one ordinary seat back in restores the commander", async () => {
  const { zhiyu, calls, j, close } = await boot({
    commanderOn: true,
    aguiAgents: { "agui-trade": { url: "http://127.0.0.1:1/agui/agent" } },
  });
  const roomId = await seedRoom(j, zhiyu, ["agui-trade", "advisor"]);
  await j("POST", `/api/zhiyu/rooms/${roomId}/messages`, { content: "本周产品线进展" });
  await new Promise((r) => setTimeout(r, 600));

  const commanderCalls = calls.filter((c) => String(c.contextId ?? "").startsWith("room-commander:"));
  assert.equal(commanderCalls.length, 1, "the ordinary seat still drives the commander");
  assert.equal(commanderCalls[0].ref, "advisor", "and the AG-UI seat is never borrowed as host");
  const rows = zhiyu.store.messagesAfter(roomId, 0, {});
  assert.ok(!rows.some((r) => r.meta?.event === "commander_degraded"));
  close();
});

test("a greeting in a mixed room is hosted by the ordinary seat, not the AG-UI one", async () => {
  // The AG-UI seat is FIRST in the room. Borrowing agents[0] here would run the
  // commander's answer on the trade agent's deployment and fail the round.
  const { zhiyu, calls, j, close } = await boot({
    commanderOn: true,
    aguiAgents: { "agui-trade": { url: "http://127.0.0.1:1/agui/agent" } },
  });
  const roomId = await seedRoom(j, zhiyu, ["agui-trade", "advisor"]);
  await j("POST", `/api/zhiyu/rooms/${roomId}/messages`, { content: "你好" });
  await new Promise((r) => setTimeout(r, 600));

  const commanderCalls = calls.filter((c) => String(c.contextId ?? "").startsWith("room-commander:"));
  assert.equal(commanderCalls.length, 2, "one decision call, then one self-answer");
  assert.deepEqual(commanderCalls.map((c) => c.ref), ["advisor", "advisor"], "both on the dispatchable seat");
  const rows = zhiyu.store.messagesAfter(roomId, 0, {});
  const answered = rows.find((r) => r.kind === "agent");
  assert.equal(answered?.meta?.mode, "commander", "the greeting is still answered");
  assert.ok(!rows.some((r) => r.meta?.event === "commander_degraded"));
  close();
});

test("the receipt fires BEFORE the model answers, not after (2026-11-19)", async () => {
  // The whole point of the receipt is to fill the wait. A version that emitted it
  // after the decision would pass a "receipt exists" test and still leave the
  // group staring at silence — which is the bug we were fixing.
  const order = [];
  const route = createCommander({
    enabled: () => true,
    onThinking: () => order.push("receipt"),
    callCommander: async () => {
      order.push("model");
      return JSON.stringify({ intent: "task", dispatch: [{ seatId: "mem_a", points: "x" }] });
    },
  });
  await route({ room: { id: "zy_1" }, member: { ref: "g@x" }, message: { content: "本周进展" }, agents: SEATS });
  assert.deepEqual(order, ["receipt", "model"], "receipt first, model second");
});

test("a failing thinking marker does not stop the decision", async () => {
  const route = createCommander({
    enabled: () => true,
    log: { warn() {} },
    onThinking: () => { throw new Error("store down"); },
    callCommander: async () => JSON.stringify({ intent: "task", dispatch: [{ seatId: "mem_a", points: "x" }] }),
  });
  const out = await route({ room: { id: "zy_1" }, member: { ref: "g@x" }, message: { content: "x" }, agents: SEATS });
  assert.equal(out.basis, "commander", "the round still routes");
});
