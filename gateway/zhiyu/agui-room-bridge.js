import { mergeContext, missingRequired } from "./agui-room-context.js";
import { schemaFromInterrupt } from "../../lib/room-decision.js";
// gateway/zhiyu/agui-room-bridge.js
//
// AG-UI run events → 知语房间 overlay 帧（openspec: wire-agui-into-zhiyu-room）。
//
// 房间消费四类 overlay：agent_start / agent_thinking / agent_delta / agent_done
// （见 web/src/pages/ZhiyuRoomPage.tsx 的 onOverlay）。overlay 是 seq-less、不持久，
// 所以「审批」不走 overlay，而是单独 onApproval(approval) 交给调用方落持久消息。
//
// 本模块是**纯函数 + 可注入 fetch**，默认**不被 index.js import**（ships-dark）：
// 接线（把房间座位绑定到一个 AG-UI 端点）是后续步骤，此文件先单独可测。

/** 把单个 AG-UI 事件翻成 0..n 帧房间 overlay。 */
export function translateAguiEvent(ev, { memberId, display = "Agent" } = {}) {
  if (!ev || typeof ev !== "object") return [];
  switch (ev.type) {
    case "RUN_STARTED":
      return [{ type: "agent_start", memberId, display }];
    case "TEXT_MESSAGE_CONTENT":
      return [{ type: "agent_delta", memberId, delta: ev.delta ?? "" }];
    case "TOOL_CALL_START":
      // unify-room-decisions 2.1：不再折叠成一行文字——工具是房间里能看见的东西。
      return [{ type: "tool", memberId, phase: "start",
                toolCallName: ev.toolCallName || "工具", toolCallId: ev.toolCallId }];
    case "TOOL_CALL_RESULT": {
      // 2.2：失败的工具必须看得出来，不能伪装成功。
      const content = ev.content;
      let parsed = null;
      try { parsed = typeof content === "string" ? JSON.parse(content) : content; } catch { parsed = null; }
      const failed = ev.failed === true
        || (parsed && typeof parsed === "object" && (parsed.ok === false || parsed.error !== undefined));
      return [{ type: "tool", memberId, phase: "result", failed: Boolean(failed),
                toolCallId: ev.toolCallId, result: content }];
    }
    case "TOOL_CALL_END":
      return [];
    case "RUN_FINISHED": {
      const outcome = ev.outcome || {};
      if (outcome.type === "interrupt") {
        return [
          { type: "agent_delta", memberId, delta: "\n（等待你审批后继续…）" },
          { type: "agent_done", memberId },
        ];
      }
      return [{ type: "agent_done", memberId }];
    }
    case "RUN_ERROR":
      return [
        { type: "agent_delta", memberId, delta: `\n[错误] ${ev.message || ""}` },
        { type: "agent_done", memberId },
      ];
    default:
      return [];
  }
}

/** 从 interrupt 事件抽出「持久审批」载荷（overlay 不承载审批）。 */
function schemaFromInterruptSafe(it) {
  try {
    schemaFromInterrupt(it);
    return null;
  } catch (e) {
    return String(e && e.message);
  }
}

export function approvalFromEvent(ev) {
  if (!ev || ev.type !== "RUN_FINISHED") return null;
  const outcome = ev.outcome || {};
  if (outcome.type !== "interrupt") return null;
  const it = (outcome.interrupts || [])[0];
  if (!it) return null;
  // 决策形状（unify-room-decisions D2）：interrupt 自带 responseSchema 就用它，
  // 没有则退化为 approve —— 与既有行为**逐字节等价**（多个 schema 字段，其余不变）。
  let schema;
  try {
    schema = schemaFromInterrupt(it);
  } catch {
    // 提议方给的形状非法：不猜，按现状的 approve 处理，另在 shapeError 里交代
    schema = { kind: "approve", approve: ["批准", "拒绝"] };
  }
  return { kind: "approval", state: "pending", interruptId: it.id,
           action: it.action, reason: it.reason, payload: it.payload || {},
           decision: { schema, shapeError: schemaFromInterruptSafe(it) } };
}

/** 一串 AG-UI 事件 → 帧列表（纯，便于测）。 */
export function framesFromEvents(events, opts = {}) {
  const out = [];
  for (const ev of events) out.push(...translateAguiEvent(ev, opts));
  return out;
}

/** 切 SSE 文本（`event:` 行 + `data:` 行 + 空行分隔）为 {event, data}。 */
export function parseSseChunk(buffer) {
  const frames = [];
  const parts = buffer.split("\n\n");
  const rest = parts.pop() ?? "";
  for (const block of parts) {
    let eventName = "message";
    const dataLines = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) eventName = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length) {
      let data = dataLines.join("\n");
      try { data = JSON.parse(data); } catch { /* 保留原文 */ }
      frames.push({ event: eventName, data });
    }
  }
  return { frames, rest };
}

/**
 * 订阅一个 AG-UI 的 /agui/room-overlay 流，把 overlay 帧交给 emit，审批交给 onApproval。
 * fetchImpl 可注入（测试用 ReadableStream 假的）。返回一个 stop()。
 */
export async function createRoomBridge({ url, memberId, display = "Agent",
                                         body, emit, onApproval, fetchImpl = fetch,
                                         signal }) {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({ ...(body || {}), memberId, display }),
    signal,
  });
  if (!res.ok || !res.body) throw new Error(`agui_http_${res.status}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  const pump = async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const { frames, rest } = parseSseChunk(buf);
      buf = rest;
      for (const f of frames) {
        if (f.event === "approval") { if (typeof onApproval === "function") onApproval(f.data); continue; }
        if (f.event === "overlay" && f.data && f.data.type) { if (typeof emit === "function") emit(f.data); }
      }
    }
  };
  pump().catch(() => { /* 连接断，由调用方重连 */ });
  return { stop: () => reader.cancel().catch(() => {}) };
}

// ── 接线：把房间的 callAgent 包一层，AG-UI 座位走 AG-UI 流，其余原样 ──────────
// ZHIYU_AGUI_AGENTS = JSON: { "<memberRef>": { "url": "http://fd-erp-agui/agui/agent" } }
// **空/缺省 → 原样返回 baseCallAgent（同一函数引用），默认零行为变化。**

export function parseAguiAgents(spec) {
  if (!spec) return {};
  try {
    const o = typeof spec === "string" ? JSON.parse(spec) : spec;
    return o && typeof o === "object" && !Array.isArray(o) ? o : {};
  } catch {
    return {};
  }
}

/** 跑一次 AG-UI /agui/agent，流式把 TEXT_MESSAGE_CONTENT 交给 onDelta，返回累计文本。 */
export async function runAguiTurn({ url, member, opts = {}, seatCfg = null, fetchImpl = fetch }) {
  const { text = "", onDelta, signal } = opts;
  // 执行上下文（carry-trade-context-into-room-turns）：座位缺省 ← 消息
  const state = mergeContext(seatCfg && seatCfg.context, opts.context);
  // 编排用途（commander 等）不是业务回合：它不该被交易座位的必备字段挡住。
  // 这是真 bug 的修复——commander 复用 callAgent，曾因此整间房 agent_failed。
  const missing = opts.purpose === "orchestration" ? [] : missingRequired(state, seatCfg);
  if (missing.length) {
    const err = new Error(`MISSING_CONTEXT: ${missing.join(",")}`);
    err.code = "MISSING_CONTEXT";
    throw err;
  }
  const body = {
    threadId: `zy-${member?.id ?? member?.ref ?? "seat"}-${Date.now()}`,
    runId: `run-${Date.now()}`,
    messages: [{ role: "user", content: String(text) }],
    state: { text: String(text), ...(state || {}) },
  };
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json",
               Accept: "application/x-ndjson, text/event-stream" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) throw new Error(`agui_agent_http_${res.status}`);
  return consumeAguiStream(res.body, onDelta);
}

/** 消费一次 AG-UI 事件流：TEXT_MESSAGE_CONTENT→onDelta，RUN_FINISHED 的 interrupt→approval。 */
export async function consumeAguiStream(body, onDelta) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let acc = "";
  let approval = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const raw of lines) {
      let line = raw.trim();
      if (!line || line.startsWith("event:") || line.startsWith(":")) continue;
      if (line.startsWith("data:")) line = line.slice(5).trim();
      if (!line) continue;
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      if (ev.type === "TEXT_MESSAGE_CONTENT") {
        const delta = ev.delta ?? "";
        acc += delta;
        if (typeof onDelta === "function") onDelta(delta, false);
      } else if (ev.type === "RUN_FINISHED") {
        const a = approvalFromEvent(ev);
        if (a) approval = a;
      }
    }
  }
  return { text: acc, approval };
}

/** 人对 interrupt 的决定 → 调 /agui/approve 起 resume run，返回 { text, approval }。 */
export async function approveAndResume({ url, threadId, interruptId, approved,
                                         state, onDelta, fetchImpl = fetch, signal }) {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json",
               Accept: "application/x-ndjson, text/event-stream" },
    body: JSON.stringify({ threadId, interruptId, approved: Boolean(approved),
                           state: state || {} }),
    signal,
  });
  if (!res.ok || !res.body) throw new Error(`agui_approve_http_${res.status}`);
  return consumeAguiStream(res.body, onDelta);
}

/** 包一层 callAgent：配置里的 AG-UI 座位走 AG-UI，其余委托 base。空配置原样返回。 */
export function wrapAguiCallAgent(baseCallAgent, { env = {}, fetchImpl = fetch } = {}) {
  const map = parseAguiAgents(env.ZHIYU_AGUI_AGENTS);
  if (!Object.keys(map).length) return baseCallAgent; // 默认零变化（同一函数引用）
  return async function callAgent(member, opts = {}) {
    const cfg = map[member?.ref];
    if (!cfg || !cfg.url) return baseCallAgent(member, opts);
    return runAguiTurn({ url: cfg.url, member, opts, seatCfg: cfg, fetchImpl });
  };
}

/** 处理一次人审决定：resume + 落结果消息 + 广播 overlay（纯，依赖注入，便于测）。 */
/** 把答案写成人能读的一行（落库的 content）。 */
function describeAnswer(answer, approved) {
  if (answer == null) return approved ? "已批准" : "已拒绝";
  if (typeof answer === "string") return answer;
  if (Array.isArray(answer)) return answer.join("、");
  if (answer && Array.isArray(answer.values)) return answer.values.join("、");
  if (answer && typeof answer.text === "string") return answer.text;
  if (answer && answer.value != null) return String(answer.value);
  return approved ? "已批准" : "已拒绝";
}

export async function handleApproval({
  roomId, interruptId, approved, memberId, display, visibility = "shared",
  agentUrl, state = {}, store, emitOverlay,
  decisionAnswer = null, decisionShape = null,
  approveAndResumeImpl = approveAndResume, fetchImpl = fetch,
}) {
  const prefix = "approve-accept-quote-";
  const threadId = String(interruptId).startsWith(prefix)
    ? String(interruptId).slice(prefix.length)
    : String(interruptId);
  emitOverlay({ type: "agent_start", roomId, memberId, display, visibility });
  let text = "";
  try {
    // cfg.url 是 /agui/agent 端点；approve 走同源 /agui/approve。
    const approveUrl = agentUrl.replace(/\/agui\/agent\/?$/, "/agui/approve");
    const r = await approveAndResumeImpl({ url: approveUrl, threadId, interruptId,
      approved, state, fetchImpl,
      onDelta: (d) => emitOverlay({ type: "agent_delta", roomId, memberId, display, delta: d, visibility }) });
    text = String(r?.text ?? "");
    if (text.trim()) {
      store.messageAppend({ roomId, kind: "agent", senderMemberId: memberId,
        content: text.trim(), visibility });
    }
    emitOverlay({ type: "agent_done", roomId, memberId, display,
      outcome: approved ? "approved" : "rejected", visibility });
    // unify-room-decisions 1.3：答案本身也要落库——只记一个布尔的话，重连后
    // 人看不到「当时选了哪个 / 填了什么」，选择类决策就退化成是否题。
    // content 与 meta.answer 必须是同一句话，否则重连后两处显示打架。
    const summary = describeAnswer(decisionAnswer, approved);
    const answer = decisionAnswer != null ? decisionAnswer : summary;
    store.messageAppend({ roomId, kind: "event",
      content: summary, visibility,
      meta: { event: "approval_resolved", interruptId,
              approved: Boolean(approved), memberId, display,
              answer, ...(decisionShape ? { shape: decisionShape.kind } : {}) } });
  } catch (err) {
    emitOverlay({ type: "agent_done", roomId, memberId, display, outcome: "failed", visibility });
    throw err;
  }
  return { text };
}
