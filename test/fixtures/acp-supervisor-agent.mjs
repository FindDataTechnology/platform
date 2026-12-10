// A minimal stdio ACP agent with SUPERVISOR test modes
// (agent-session-supervisor 6.2).
//
// Modes (env SUP_MODE):
//   normal            — stream two chunks, end_turn
//   slow-stream       — a chunk every 300ms for ~1.5s, then end_turn (healthy slow)
//   silent-then-answer— silence 1.2s (triggers nudge), answer, end_turn
//   die-on-cancel     — on session/cancel: exit immediately (simulates a dead runtime)
//   no-resume         — declare no loadSession/resume caps; session/resume → error
//   always-silent     — accept prompt, emit nothing, never answer (escalate)
//   thought-only      — emit only agent_thought_chunk pulses (progress w/o text), then end
//
// It records the FIRST prompt per session to SUP_STATE_FILE so a resume test
// can prove the agent "remembers" prior context (the file persists across the
// process restart in `die-on-cancel` mode).
import { appendFileSync, existsSync, readFileSync } from "node:fs";

const MODE = process.env.SUP_MODE || "normal";
const STATE = process.env.SUP_STATE_FILE || null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let buf = "";
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const record = (line) => { if (STATE) try { appendFileSync(STATE, line + "\n"); } catch { /* best effort */ } };

// The agent's memory of session contexts (per-process; die-on-cancel restarts
// the process, so the STATE file is the real cross-process memory).
const sessions = new Map();

process.stdin.setEncoding("utf8");
process.stdin.on("data", async (d) => {
  buf += d;
  for (;;) {
    const i = buf.indexOf("\n");
    if (i === -1) break;
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    handle(msg);
  }
});

async function handle(msg) {
  const { id, method, params } = msg;
  if (method === "initialize") {
    const caps = MODE === "no-resume" ? {} : { loadSession: true, sessionCapabilities: { resume: true } };
    out({ jsonrpc: "2.0", id, result: { protocolVersion: 1, agentCapabilities: caps, serverInfo: { name: "sup-fake" } } });
    return;
  }
  if (method === "session/new") {
    const sid = `sid-${sessions.size + 1}`;
    sessions.set(sid, { prompt: null });
    out({ jsonrpc: "2.0", id, result: { sessionId: sid } });
    return;
  }
  if (method === "session/resume" || method === "session/load") {
    const sid = params?.sessionId;
    if (MODE === "no-resume") { out({ jsonrpc: "2.0", id, error: { code: -32601, message: "resume not supported" } }); return; }
    sessions.set(sid, sessions.get(sid) || { prompt: null });
    out({ jsonrpc: "2.0", id, result: {} });
    return;
  }
  if (method === "session/cancel") {
    if (MODE === "die-on-cancel") process.exit(0);
    return;
  }
  if (method !== "session/prompt") {
    if (id !== undefined) out({ jsonrpc: "2.0", id, result: {} });
    return;
  }
  const sid = params.sessionId;
  const text = Array.isArray(params?.prompt) ? (params.prompt[0]?.text ?? "") : "";
  const rec = sessions.get(sid) || { prompt: null };
  if (!rec.prompt) { rec.prompt = text; sessions.set(sid, rec); }
  // Prove "remembers": a resumed round asks "what was the codeword" → read the
  // first prompt back from the STATE file (cross-process memory).
  let answer = `ack:${text.slice(0, 40)}`;
  if (/codeword|记忆|codeword/i.test(text) && STATE && existsSync(STATE)) {
    const first = readFileSync(STATE, "utf8").split("\n").find((l) => l.startsWith("FIRST_PROMPT:"));
    if (first) answer = `remembered:${first.slice("FIRST_PROMPT:".length)}`;
  }
  record(`FIRST_PROMPT:${rec.prompt}`);
  record(`PROMPT:${text.slice(0, 120)}`);

  if (MODE === "always-silent") return; // accepted but never answers → escalate
  if (MODE === "thought-only") {
    for (let k = 0; k < 3; k += 1) {
      out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking" } } } });
      await sleep(200);
    }
    out({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
    return;
  }
  if (MODE === "slow-stream") {
    for (let k = 0; k < 5; k += 1) {
      out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `s${k} ` } } } });
      await sleep(300);
    }
    out({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
    return;
  }
  if (MODE === "silent-then-answer") {
    await sleep(1200);
    out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: answer } } } });
    out({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
    return;
  }
  // normal
  out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: answer } } } });
  out({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
}

// Keep the process alive while awaiting notifications (no prompt ⇒ don't exit).
process.stdin.resume();
