// 守护 gateway/zhiyu/agui-room-bridge.js 的纯映射逻辑（wire-agui-into-zhiyu-room）。
// 该模块默认不被 index.js import（ships-dark），此测试只验翻译/审批/SSE 解析。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  translateAguiEvent, approvalFromEvent, framesFromEvents, parseSseChunk,
} from "../gateway/zhiyu/agui-room-bridge.js";

const opts = { memberId: "seat1", display: "交易员" };

test("RUN_STARTED → agent_start", () => {
  const f = translateAguiEvent({ type: "RUN_STARTED" }, opts);
  assert.deepEqual(f, [{ type: "agent_start", memberId: "seat1", display: "交易员" }]);
});

test("text delta → agent_delta", () => {
  const f = translateAguiEvent({ type: "TEXT_MESSAGE_CONTENT", delta: "你好" }, opts);
  assert.deepEqual(f, [{ type: "agent_delta", memberId: "seat1", delta: "你好" }]);
});

test("tool call folds to a readable delta", () => {
  const f = translateAguiEvent({ type: "TOOL_CALL_START", toolCallName: "accept_quote" }, opts);
  assert.equal(f[0].type, "agent_delta");
  assert.match(f[0].delta, /accept_quote/);
});

test("success finish → agent_done", () => {
  assert.deepEqual(translateAguiEvent({ type: "RUN_FINISHED", outcome: { type: "success" } }, opts),
    [{ type: "agent_done", memberId: "seat1" }]);
});

test("interrupt finish → readable delta + agent_done (approval is separate)", () => {
  const ev = { type: "RUN_FINISHED", outcome: { type: "interrupt",
    interrupts: [{ id: "i1", action: "accept_quote", reason: "下单需批准", payload: { q: 1 } }] } };
  const f = translateAguiEvent(ev, opts);
  assert.equal(f[0].type, "agent_delta");
  assert.match(f[0].delta, /审批/);
  assert.deepEqual(f[1], { type: "agent_done", memberId: "seat1" });
  const approval = approvalFromEvent(ev);
  assert.deepEqual(approval, { kind: "approval", state: "pending", interruptId: "i1",
    action: "accept_quote", reason: "下单需批准", payload: { q: 1 } });
});

test("non-interrupt events yield no approval", () => {
  assert.equal(approvalFromEvent({ type: "RUN_FINISHED", outcome: { type: "success" } }), null);
  assert.equal(approvalFromEvent({ type: "TEXT_MESSAGE_CONTENT", delta: "x" }), null);
});

test("framesFromEvents accumulates in order", () => {
  const frames = framesFromEvents([
    { type: "RUN_STARTED" },
    { type: "TEXT_MESSAGE_CONTENT", delta: "a" },
    { type: "TEXT_MESSAGE_CONTENT", delta: "b" },
    { type: "RUN_FINISHED", outcome: { type: "success" } },
  ], opts);
  assert.deepEqual(frames.map((f) => f.type),
    ["agent_start", "agent_delta", "agent_delta", "agent_done"]);
  assert.equal(frames[1].delta + frames[2].delta, "ab");
});

test("parseSseChunk splits event/data and keeps the remainder", () => {
  const raw = 'event: overlay\ndata: {"type":"agent_delta","delta":"x"}\n\n' +
              'event: approval\ndata: {"kind":"approval"}\n\n' + "event: overlay\ndata: {partial";
  const { frames, rest } = parseSseChunk(raw);
  assert.equal(frames.length, 2);
  assert.equal(frames[0].event, "overlay");
  assert.equal(frames[0].data.type, "agent_delta");
  assert.equal(frames[1].event, "approval");
  assert.equal(frames[1].data.kind, "approval");
  assert.match(rest, /partial/);
});
