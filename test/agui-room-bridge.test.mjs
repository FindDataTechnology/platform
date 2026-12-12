// 守护 gateway/zhiyu/agui-room-bridge.js 的纯映射逻辑（wire-agui-into-zhiyu-room）。
// 该模块默认不被 index.js import（ships-dark），此测试只验翻译/审批/SSE 解析。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  translateAguiEvent, approvalFromEvent, framesFromEvents, parseSseChunk,
  runAguiTurn, wrapAguiCallAgent, parseAguiAgents,
  approveAndResume, consumeAguiStream, handleApproval,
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

test("tool call is a first-class frame, not folded prose（unify-room-decisions 2.1 改）", () => {
  const f = translateAguiEvent({ type: "TOOL_CALL_START", toolCallName: "accept_quote" }, opts);
  assert.equal(f[0].type, "tool", "工具不再被折叠成 agent_delta");
  assert.equal(f[0].toolCallName, "accept_quote");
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
    action: "accept_quote", reason: "下单需批准", payload: { q: 1 },
    // unify-room-decisions: 无 responseSchema 时退化为 approve（与既有行为等价）
    decision: { schema: { kind: "approve", approve: ["批准", "拒绝"] }, shapeError: null } });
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

// ── 接线：runAguiTurn + wrapAguiCallAgent ────────────────────────────────────
function fakeFetch(text, status = 200) {
  const bytes = new TextEncoder().encode(text);
  return async () => ({
    ok: status >= 200 && status < 300,
    status,
    body: {
      getReader() {
        let sent = false;
        return { read: async () => { if (sent) return { done: true }; sent = true; return { done: false, value: bytes }; } };
      },
    },
  });
}

const NDJSON = [
  { type: "RUN_STARTED" },
  { type: "TEXT_MESSAGE_CONTENT", delta: "你" },
  { type: "TEXT_MESSAGE_CONTENT", delta: "好" },
  { type: "RUN_FINISHED", outcome: { type: "success" } },
].map((e) => JSON.stringify(e)).join("\n") + "\n";

test("runAguiTurn streams TEXT deltas to onDelta and returns joined text", async () => {
  const seen = [];
  const r = await runAguiTurn({ url: "http://x/agui/agent", member: { id: "m1" },
    opts: { text: "hi", onDelta: (d) => seen.push(d) }, fetchImpl: fakeFetch(NDJSON) });
  assert.equal(r.text, "你好");
  assert.deepEqual(seen, ["你", "好"]);
});

test("wrapAguiCallAgent returns the base function unchanged when unconfigured", () => {
  const base = async () => ({ text: "BASE" });
  assert.equal(wrapAguiCallAgent(base, { env: {} }), base);           // 同一引用
  assert.equal(wrapAguiCallAgent(base, { env: { ZHIYU_AGUI_AGENTS: "{bad json" } }), base);
});

test("wrapAguiCallAgent routes a configured member to AG-UI, others to base", async () => {
  const base = async () => ({ text: "BASE" });
  const env = { ZHIYU_AGUI_AGENTS: JSON.stringify({ "seat-agui": { url: "http://x/agui/agent" } }) };
  const wrapped = wrapAguiCallAgent(base, { env, fetchImpl: fakeFetch(NDJSON) });
  const seen = [];
  const r = await wrapped({ ref: "seat-agui", id: "m1" }, { text: "hi", onDelta: (d) => seen.push(d) });
  assert.equal(r.text, "你好");
  assert.deepEqual(seen, ["你", "好"]);
  const other = await wrapped({ ref: "someone-else" }, { text: "hi" });
  assert.equal(other.text, "BASE"); // 未配置座位委托 base
});

test("parseAguiAgents tolerates bad input", () => {
  assert.deepEqual(parseAguiAgents(""), {});
  assert.deepEqual(parseAguiAgents("nope"), {});
  assert.deepEqual(parseAguiAgents("[1,2]"), {});
  assert.deepEqual(parseAguiAgents('{"a":{"url":"u"}}'), { a: { url: "u" } });
});

// ── group3：interrupt 审批带出 + approveAndResume ────────────────────────────

const streamOf = (events) => {
  const bytes = new TextEncoder().encode(events.map((e) => JSON.stringify(e)).join("\n") + "\n");
  return { getReader() { let s = false; return { read: async () => { if (s) return { done: true }; s = true; return { done: false, value: bytes }; } }; } };
};

test("runAguiTurn surfaces interrupt approval alongside text", async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, body: streamOf([
    { type: "RUN_STARTED" },
    { type: "TEXT_MESSAGE_CONTENT", delta: "准备" },
    { type: "RUN_FINISHED", outcome: { type: "interrupt", interrupts: [{ id: "i1", action: "accept_quote", reason: "r", payload: { q: 1 } }] } },
  ]) });
  const r = await runAguiTurn({ url: "http://x", member: { id: "m" }, opts: { text: "hi" }, fetchImpl });
  assert.equal(r.text, "准备");
  assert.deepEqual(r.approval, { kind: "approval", state: "pending", interruptId: "i1", action: "accept_quote", reason: "r", payload: { q: 1 },
    decision: { schema: { kind: "approve", approve: ["批准", "拒绝"] }, shapeError: null } });
});

test("consumeAguiStream leaves approval null on plain success", async () => {
  const r = await consumeAguiStream(streamOf([{ type: "RUN_STARTED" }, { type: "TEXT_MESSAGE_CONTENT", delta: "ok" }, { type: "RUN_FINISHED", outcome: { type: "success" } }]));
  assert.equal(r.text, "ok");
  assert.equal(r.approval, null);
});

test("approveAndResume streams the resumed result", async () => {
  const seen = [];
  const fetchImpl = async (_url, init) => {
    assert.match(String(init.body), /"approved":true/);
    return { ok: true, status: 200, body: streamOf([
      { type: "RUN_STARTED" },
      { type: "TEXT_MESSAGE_CONTENT", delta: "已下单" },
      { type: "RUN_FINISHED", outcome: { type: "success", result: { order_ref: "SO-1" } } },
    ]) };
  };
  const r = await approveAndResume({ url: "http://x/agui/approve", threadId: "t", interruptId: "i1", approved: true, state: {}, onDelta: (d) => seen.push(d), fetchImpl });
  assert.equal(r.text, "已下单");
  assert.deepEqual(seen, ["已下单"]);
});

// ── group3.2：handleApproval（resume + 落结果 + 广播） ───────────────────────
test("handleApproval resumes, persists result + resolved, broadcasts overlays", async () => {
  const events = [], appends = [];
  const store = { messageAppend: (m) => appends.push(m) };
  let gotThread = null;
  const impl = async ({ threadId, onDelta }) => {
    gotThread = threadId;
    onDelta("已");
    onDelta("下单");
    return { text: "已下单" };
  };
  const out = await handleApproval({
    roomId: "r", interruptId: "approve-accept-quote-t1", approved: true,
    memberId: "m1", display: "交易员", agentUrl: "http://x", state: { q: 1 },
    store, emitOverlay: (e) => events.push(e), approveAndResumeImpl: impl,
  });
  assert.equal(gotThread, "t1");                 // 从 interruptId 推出 thread
  assert.equal(out.text, "已下单");
  assert.deepEqual(events.map((e) => e.type), ["agent_start", "agent_delta", "agent_delta", "agent_done"]);
  assert.equal(events.at(-1).outcome, "approved");
  const agentMsg = appends.find((m) => m.kind === "agent");
  assert.equal(agentMsg.content, "已下单");
  assert.equal(agentMsg.senderMemberId, "m1");
  const resolved = appends.find((m) => m.kind === "event" && m.meta.event === "approval_resolved");
  assert.equal(resolved.meta.approved, true);
  assert.equal(resolved.meta.interruptId, "approve-accept-quote-t1");
});

test("handleApproval failure broadcasts failed and persists nothing", async () => {
  const events = [], appends = [];
  const impl = async () => { throw new Error("boom"); };
  await assert.rejects(() => handleApproval({
    roomId: "r", interruptId: "approve-accept-quote-t2", approved: false,
    memberId: "m1", display: "d", agentUrl: "http://x", store: { messageAppend: (m) => appends.push(m) },
    emitOverlay: (e) => events.push(e), approveAndResumeImpl: impl,
  }));
  assert.equal(events.at(-1).type, "agent_done");
  assert.equal(events.at(-1).outcome, "failed");
  assert.equal(appends.length, 0);
});

test("handleApproval derives /agui/approve from the /agui/agent url", async () => {
  let seen = null;
  const impl = async ({ url }) => { seen = url; return { text: "x" }; };
  await handleApproval({
    roomId: "r", interruptId: "approve-accept-quote-t", approved: true,
    memberId: "m", display: "d", agentUrl: "http://ip/agui/agent",
    store: { messageAppend() {} }, emitOverlay() {}, approveAndResumeImpl: impl,
  });
  assert.equal(seen, "http://ip/agui/approve");
});

// ── unify-room-decisions 1.3：决策与答案都要落库，重连可读 ──────────────────
import { handleApproval as _ha13 } from "../gateway/zhiyu/agui-room-bridge.js";

function mkStore13() {
  const appends = [];
  return { store: { messageAppend: (m) => appends.push(m) }, appends };
}

test("1.3 选择类答案落库：内容是人话、meta 带原答案与形状", async () => {
  const { store, appends } = mkStore13();
  const impl = async () => ({ text: "" });
  await _ha13({
    roomId: "r", interruptId: "approve-accept-quote-t9", approved: true,
    memberId: "m", display: "d", agentUrl: "http://x", visibility: "shared",
    store, emitOverlay: () => {}, approveAndResumeImpl: impl,
    decisionAnswer: { kind: "choice", values: ["方案B"] },
    decisionShape: { kind: "choice", options: ["方案A", "方案B"] },
  });
  const resolved = appends.find((a) => a.meta && a.meta.event === "approval_resolved");
  assert.ok(resolved, "必须有 resolved 行");
  assert.equal(resolved.content, "方案B", "人能看到选了哪个");
  assert.deepEqual(resolved.meta.answer, { kind: "choice", values: ["方案B"] });
  assert.equal(resolved.meta.shape, "choice");
});

test("1.3 文本答案落库：原文进 content", async () => {
  const { store, appends } = mkStore13();
  await _ha13({
    roomId: "r", interruptId: "approve-accept-quote-ta", approved: true,
    memberId: "m", display: "d", agentUrl: "http://x", store,
    emitOverlay: () => {}, approveAndResumeImpl: async () => ({ text: "" }),
    decisionAnswer: { kind: "text", text: "按季度拆" },
    decisionShape: { kind: "text" },
  });
  const resolved = appends.find((a) => a.meta?.event === "approval_resolved");
  assert.equal(resolved.content, "按季度拆");
});

test("1.3 无答案时退化为原有「已批准/已拒绝」（与既有行为等价）", async () => {
  const { store, appends } = mkStore13();
  for (const [approved, want] of [[true, "已批准"], [false, "已拒绝"]]) {
    appends.length = 0;
    await _ha13({
      roomId: "r", interruptId: `approve-accept-quote-${want}`, approved,
      memberId: "m", display: "d", agentUrl: "http://x", store,
      emitOverlay: () => {}, approveAndResumeImpl: async () => ({ text: "" }),
    });
    const resolved = appends.find((a) => a.meta?.event === "approval_resolved");
    assert.equal(resolved.content, want);
    assert.equal(resolved.meta.answer, want);
  }
});

// ── unify-room-decisions 2.1/2.2：工具成为一等帧，失败看得出来 ───────────────
import { translateAguiEvent as _t } from "../gateway/zhiyu/agui-room-bridge.js";

test("2.1 工具不再折叠成文字：TOOL_CALL_START 产 tool 帧", () => {
  const f = _t({ type: "TOOL_CALL_START", toolCallName: "accept_quote", toolCallId: "c1" }, { memberId: "m" });
  assert.equal(f.length, 1);
  assert.equal(f[0].type, "tool");
  assert.equal(f[0].phase, "start");
  assert.equal(f[0].toolCallName, "accept_quote");
  assert.ok(!f.some((x) => x.type === "agent_delta"), "不得再产出 delta 文字");
});

test("2.1 工具结果也是 tool 帧，带 result 原文", () => {
  const f = _t({ type: "TOOL_CALL_RESULT", toolCallId: "c1", content: '{"accepted":true,"order_ref":"SO-1"}' }, { memberId: "m" });
  assert.equal(f[0].type, "tool");
  assert.equal(f[0].phase, "result");
  assert.equal(f[0].failed, false);
  assert.match(String(f[0].result), /SO-1/);
});

test("2.2 失败的工具必须标 failed，不能伪装成功", () => {
  const errContent = _t({ type: "TOOL_CALL_RESULT", toolCallId: "c2", content: '{"ok":false,"error":"MOQ"}' }, { memberId: "m" });
  assert.equal(errContent[0].failed, true);
  const errFlag = _t({ type: "TOOL_CALL_RESULT", toolCallId: "c3", content: "x", failed: true }, { memberId: "m" });
  assert.equal(errFlag[0].failed, true);
  const ok = _t({ type: "TOOL_CALL_RESULT", toolCallId: "c4", content: '{"ok":true}' }, { memberId: "m" });
  assert.equal(ok[0].failed, false);
});

// ── 真 bug：编排用途（commander）不该被业务必备字段挡住 ─────────────────────
import { runAguiTurn as _rt } from "../gateway/zhiyu/agui-room-bridge.js";
const streamOf13 = (evs) => {
  const b = new TextEncoder().encode(evs.map((e) => JSON.stringify(e)).join("\n") + "\n");
  return { getReader() { let done = false; return { read: async () => { if (done) return { done: true }; done = true; return { done: false, value: b }; } }; } };
};

test("purpose=orchestration 时跳过必备字段检查（commander 曾因此让整间房 agent_failed）", async () => {
  let called = false;
  const fetchImpl = async () => { called = true; return { ok: true, status: 200, body: streamOf13([]) }; };
  // 座位要求 quoteRef，但这是编排用途 → 不应抛 MISSING_CONTEXT
  await _rt({
    url: "http://x", member: { id: "m" },
    opts: { text: "派活", purpose: "orchestration" },
    seatCfg: { requires: ["quoteRef"] }, fetchImpl,
  });
  assert.equal(called, true, "编排请求必须真的发出去，而不是被业务字段挡住");
});

test("业务回合仍要求必备字段（修复不能放松原有的约束）", async () => {
  let called = false;
  const fetchImpl = async () => { called = true; return { ok: true, status: 200, body: streamOf13([]) }; };
  await assert.rejects(
    () => _rt({ url: "http://x", member: { id: "m" }, opts: { text: "下单" },
      seatCfg: { requires: ["quoteRef"] }, fetchImpl }),
    (e) => e.code === "MISSING_CONTEXT",
  );
  assert.equal(called, false, "业务回合缺字段必须拦住");
});
