// A minimal stdio ACP agent for the pulse/cancel tests
// (agent-session-supervisor 3.5). Modes are not needed here — the fixed script
// emits thought → tool_call → answer → plan, then ends the turn.
import { appendFileSync } from "node:fs";

const LOG = process.env.PULSE_FAKE_LOG || null;
let buf = "";
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const log = (s) => { if (LOG) try { appendFileSync(LOG, s + "\n"); } catch { /* best effort */ } };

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
    log(`<- ${method ?? `resp:${id}`}`);
    if (method === "initialize") {
      out({ jsonrpc: "2.0", id, result: { protocolVersion: 1, agentCapabilities: {}, serverInfo: { name: "pulse-fake" } } });
    } else if (method === "session/new") {
      out({ jsonrpc: "2.0", id, result: { sessionId: "sid-1" } });
    } else if (method === "session/prompt") {
      const sessionId = params.sessionId;
      out({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "THINKING_HARD" } } } });
      out({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "tool_call", toolCallId: "t1", name: "bash", kind: "execute" } } });
      out({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ANSWER" } } } });
      out({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "plan", entries: [] } } });
      out({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
    } else if (method === "session/cancel") {
      log("cancel received");
    } else if (id !== undefined && method) {
      out({ jsonrpc: "2.0", id, result: {} });
    }
  }
});
