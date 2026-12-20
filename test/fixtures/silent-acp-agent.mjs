// A minimal stdio ACP agent whose whole job is to NOT make progress on demand
// (add-acp-turn-watchdog 1.2). Every shape the adapter's turn watchdog must
// distinguish is a MODE, so each test arm differs only in what goes on the
// wire:
//
//   silent             — accept session/prompt, emit nothing, never answer
//   thought-forever    — emit agent_thought_chunk every 50ms, never answer
//   thought-then-answer— thoughts for 1s, then ANSWER + end_turn (healthy slow)
//   tool-open          — emit tool_call (open), then silence
//   tool-closed        — emit tool_call, close it (completed), then silence
//   answer             — immediate text + end_turn (control arm)
//
// The fixture records every `session/cancel` notification to
// ACP_FAKE_CANCEL_LOG (one JSON line each) so a test can prove the watchdog
// really sent the cancel — not just that the promise rejected.
//
// Env:
//   ACP_FAKE_MODE         one of the modes above (default: silent)
//   ACP_FAKE_CANCEL_LOG   file path for cancel receipts (optional)
//   ACP_FAKE_HONOR_CANCEL "1" = answer the outstanding prompt with
//                         stopReason `cancelled` after a cancel arrives
import { appendFileSync } from "node:fs";

const MODE = process.env.ACP_FAKE_MODE || "silent";
const CANCEL_LOG = process.env.ACP_FAKE_CANCEL_LOG || null;
const HONOR_CANCEL = String(process.env.ACP_FAKE_HONOR_CANCEL || "") === "1";

let buf = "";
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const logCancel = (sessionId) => {
  if (!CANCEL_LOG) return;
  try {
    appendFileSync(CANCEL_LOG, JSON.stringify({ type: "session/cancel", sessionId: sessionId ?? null, at: Date.now() }) + "\n");
  } catch { /* best effort */ }
};

// One outstanding prompt at a time (ACP turn lifecycle); the adapter is
// sequential per session and these tests use one session.
let outstanding = null; // { id, sessionId }

const answer = (id, stopReason, extra = {}) => out({ jsonrpc: "2.0", id, result: { stopReason, ...extra } });

function startPrompt(id, sessionId) {
  outstanding = { id, sessionId };
  if (MODE === "answer") {
    out({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OK" } } } });
    outstanding = null;
    answer(id, "end_turn");
    return;
  }
  if (MODE === "thought-forever") {
    const timer = setInterval(() => {
      out({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "THINKING" } } } });
    }, 50);
    timer.unref?.();
    return; // never answers
  }
  if (MODE === "thought-then-answer") {
    const startedAt = Date.now();
    const timer = setInterval(() => {
      out({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "THINKING" } } } });
      if (Date.now() - startedAt >= 1000) {
        clearInterval(timer);
        out({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OK" } } } });
        outstanding = null;
        answer(id, "end_turn");
      }
    }, 50);
    timer.unref?.();
    return;
  }
  if (MODE === "tool-open" || MODE === "tool-closed") {
    out({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "sleep", kind: "execute", status: "in_progress" } } });
    if (MODE === "tool-closed") {
      setTimeout(() => {
        out({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" } } });
      }, 20);
    }
    return; // silence after the (closed) tool call
  }
  // silent: nothing at all
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  buf += d;
  for (;;) {
    const i = buf.indexOf("\n");
    if (i === -1) break;
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    const { id, method, params } = msg;
    if (method === "initialize") {
      out({ jsonrpc: "2.0", id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false }, serverInfo: { name: "silent-fake" } } });
    } else if (method === "session/new") {
      out({ jsonrpc: "2.0", id, result: { sessionId: "sid-1" } });
    } else if (method === "session/resume") {
      out({ jsonrpc: "2.0", id, result: {} });
    } else if (method === "session/set_config_option") {
      out({ jsonrpc: "2.0", id, result: { configOptions: [] } });
    } else if (method === "session/prompt") {
      startPrompt(id, params?.sessionId);
    } else if (method === "session/cancel") {
      logCancel(params?.sessionId);
      if (HONOR_CANCEL && outstanding) {
        const { id: promptId } = outstanding;
        outstanding = null;
        setTimeout(() => answer(promptId, "cancelled"), 10);
      }
    } else if (id !== undefined && method) {
      // Any other client request gets a real (empty) result so the adapter
      // degrades instead of waiting out a timeout.
      out({ jsonrpc: "2.0", id, result: {} });
    }
  }
});
