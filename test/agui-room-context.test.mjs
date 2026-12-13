// carry-trade-context-into-room-turns 的纯函数单测（本机 node --test 可跑）。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  validateContext, mergeContext, missingRequired, CONTEXT_MAX_BYTES,
} from "../gateway/zhiyu/agui-room-context.js";

test("validateContext: accepts the allowlisted trade fields", () => {
  const r = validateContext({ quoteRef: "TQ-1", qty: 10, channel: "retail-online",
    shipTo: { name: "张三", phone: "138", evil: "x" }, buyerRef: "agent" });
  assert.equal(r.ok, true);
  assert.equal(r.value.quoteRef, "TQ-1");
  assert.equal(r.value.shipTo.name, "张三");
  assert.equal(r.value.shipTo.evil, undefined, "unknown shipTo key dropped");
});

test("validateContext: rejects off-list field", () => {
  const r = validateContext({ quoteRef: "TQ-1", password: "x" });
  assert.equal(r.ok, false);
  assert.match(r.error, /not allowed/);
});

test("validateContext: rejects nested object that is not shipTo", () => {
  const r = validateContext({ quoteRef: { nested: 1 } });
  assert.equal(r.ok, false);
});

test("validateContext: rejects oversized context", () => {
  const big = "x".repeat(CONTEXT_MAX_BYTES + 10);
  const r = validateContext({ quoteRef: big });
  assert.equal(r.ok, false);
  assert.match(r.error, /too large/);
});

test("validateContext: empty/absent → null", () => {
  assert.deepEqual(validateContext(undefined), { ok: true, value: null });
  assert.deepEqual(validateContext({}), { ok: true, value: null });
});

test("mergeContext: message wins per field, shipTo merges field-wise", () => {
  const seat = { channel: "retail-online", buyerRef: "agent", shipTo: { phone: "1" } };
  const msg = { channel: "retail-store", shipTo: { name: "李四" } };
  const m = mergeContext(seat, msg);
  assert.equal(m.channel, "retail-store", "message overrides seat");
  assert.equal(m.buyerRef, "agent", "seat default kept");
  assert.deepEqual(m.shipTo, { phone: "1", name: "李四" }, "shipTo merged, not replaced");
});

test("mergeContext: both empty → null (caller keeps the old path)", () => {
  assert.equal(mergeContext(null, null), null);
  assert.equal(mergeContext({}, {}), null);
});

test("missingRequired: trade seat declares quoteRef", () => {
  const seat = { requires: ["quoteRef"] };
  assert.deepEqual(missingRequired({ qty: 1 }, seat), ["quoteRef"]);
  assert.deepEqual(missingRequired({ quoteRef: "TQ-1" }, seat), []);
  assert.deepEqual(missingRequired({}, null), [], "no requirement declared → nothing missing");
});

// ── 桥层接线：runAguiTurn 把上下文写进 state、缺必备字段即抛 ────────────────
import { runAguiTurn } from "../gateway/zhiyu/agui-room-bridge.js";

const streamOf = (evs) => {
  const b = new TextEncoder().encode(evs.map((e) => JSON.stringify(e)).join("\n") + "\n");
  return { getReader() { let s = false; return { read: async () => { if (s) return { done: true }; s = true; return { done: false, value: b }; } }; } };
};

test("runAguiTurn: message context reaches the run's state", async () => {
  let sent = null;
  const fetchImpl = async (_u, init) => { sent = JSON.parse(init.body); return { ok: true, status: 200,
    body: streamOf([{ type: "TEXT_MESSAGE_CONTENT", delta: "ok" }, { type: "RUN_FINISHED", outcome: { type: "success" } }]) }; };
  await runAguiTurn({ url: "http://x/agui/agent", member: { id: "m" },
    opts: { text: "hi", context: { quoteRef: "TQ-1", qty: 10 } }, seatCfg: {}, fetchImpl });
  assert.equal(sent.state.quoteRef, "TQ-1");
  assert.equal(sent.state.qty, 10);
});

test("runAguiTurn: seat default merges under message", async () => {
  let sent = null;
  const fetchImpl = async (_u, init) => { sent = JSON.parse(init.body); return { ok: true, status: 200,
    body: streamOf([{ type: "RUN_FINISHED", outcome: { type: "success" } }]) }; };
  await runAguiTurn({ url: "http://x/agui/agent", member: { id: "m" },
    opts: { text: "hi", context: { channel: "retail-store" } },
    seatCfg: { context: { channel: "retail-online", buyerRef: "agent" }, requires: [] }, fetchImpl });
  assert.equal(sent.state.channel, "retail-store", "message wins");
  assert.equal(sent.state.buyerRef, "agent", "seat default kept");
});

test("runAguiTurn: missing required field throws MISSING_CONTEXT and makes no request", async () => {
  let called = false;
  const fetchImpl = async () => { called = true; return { ok: true, status: 200, body: streamOf([]) }; };
  await assert.rejects(
    () => runAguiTurn({ url: "http://x", member: { id: "m" }, opts: { text: "hi" },
      seatCfg: { requires: ["quoteRef"] }, fetchImpl }),
    (e) => e.code === "MISSING_CONTEXT" && /quoteRef/.test(e.message),
  );
  assert.equal(called, false, "no run attempted without required context");
});
