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
      return [{ type: "agent_delta", memberId,
                delta: `\n（调用 ${ev.toolCallName || "工具"}…）\n` }];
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
export function approvalFromEvent(ev) {
  if (!ev || ev.type !== "RUN_FINISHED") return null;
  const outcome = ev.outcome || {};
  if (outcome.type !== "interrupt") return null;
  const it = (outcome.interrupts || [])[0];
  if (!it) return null;
  return { kind: "approval", state: "pending", interruptId: it.id,
           action: it.action, reason: it.reason, payload: it.payload || {} };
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
        if (f.event === "approval") { onApproval && onApproval(f.data); continue; }
        if (f.event === "overlay" && f.data && f.data.type) emit && emit(f.data);
      }
    }
  };
  pump().catch(() => { /* 连接断，由调用方重连 */ });
  return { stop: () => reader.cancel().catch(() => {}) };
}
