#!/usr/bin/env node
// Live probe for close-acp-memory-loop 5.2 at the WIRE level.
//
// The unit tests assert that the manager puts `memoryPrefacePrefix` into the
// spawn spec; `probe-acp-memory-loop.mjs` asserts the preface can be built from
// the real fd-memory. Neither proves the thing the change is actually about:
// that a real ACP child receives the recall in its FIRST user turn.
//
// So this probe runs the real adapter (AcpHarnessAdapter) against a stub ACP
// agent that records every `session/prompt` it is sent, with a preface built
// from the live memory service — the same preface the manager would have
// injected. It prints `pass <story>.<scenario>` for acceptance.yaml.
//
//   node scripts/probe-acp-memory-first-turn.mjs
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AcpHarnessAdapter } from "../agent-runner/harness/acp.js";
import { buildMemoryPreface } from "../agent-runner/memory-preface.js";

const quiet = { warn: (...a) => console.error("  warn:", ...a.map(String).map((s) => s.slice(0, 140))), log() {}, error() {} };

function readEnvFile() {
  const file = process.env.YONGYI_ENV_FILE || path.join(os.homedir(), ".yongyi", "env");
  const out = {};
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/.exec(line);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

const envFile = readEnvFile();
const url = (process.env.YONGYI_URL || envFile.YONGYI_URL || "").replace(/\/+$/, "");
const identityToken = process.env.YONGYI_TOKEN || envFile.YONGYI_TOKEN_CLAUDE_CODE || "";
const story = "us-collab-context-pack.ac-acp-memory-first-turn";

if (!url || !identityToken) {
  console.log(`fail ${story}: no fd-memory url/token (${path.join(os.homedir(), ".yongyi", "env")})`);
  process.exit(1);
}

// Reproduce the manager's #memoryMountToken: try the isolated mint, fall back to
// the runner token when the credential has no admin capability (403 as of
// 2026-12-30). Whatever comes out here is what a spawned agent would receive.
let mountToken = identityToken;
let mintNote = "identity-token";
try {
  const res = await fetch(`${url}/admin/mint`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${identityToken}` },
    body: JSON.stringify({ namespace: "default", label: "probe:first-turn" }),
  });
  if (!res.ok) throw new Error(`mint HTTP ${res.status}`);
  mountToken = (await res.json()).token;
  mintNote = "minted";
} catch (e) {
  console.error(`  mint unavailable (${e.message}) — runner-token fallback, recall unaffected`);
}

const preface = await buildMemoryPreface({ url, token: mountToken, budget: 1200, log: quiet });
if (preface.source === "absent" || !preface.text) {
  console.log(`fail ${story}: preface absent (source=${preface.source}) — nothing to inject`);
  process.exit(1);
}

const dir = mkdtempSync(path.join(os.tmpdir(), "probe-first-turn-"));
const stubPath = path.join(dir, "stub-acp.mjs");
const logPath = path.join(dir, "first-turn.jsonl");
// A stub agent that answers the ACP handshake and records exactly what it is
// asked to answer. `session/prompt` params are the wire truth: whatever text is
// in there is the first thing a real harness would read.
writeFileSync(stubPath, `
import { appendFileSync } from "node:fs";
const LOG = ${JSON.stringify(logPath)};
let buf = "";
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const sessions = new Set();
process.stdin.on("data", (chunk) => {
  buf += chunk.toString("utf8");
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.method === undefined) continue;
    const { id, method, params } = m;
    switch (method) {
      case "initialize": out({ jsonrpc: "2.0", id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false } } }); break;
      case "session/new": { const s = "s-" + (sessions.size + 1); sessions.add(s); out({ jsonrpc: "2.0", id, result: { sessionId: s } }); break; }
      case "session/set_config_option": out({ jsonrpc: "2.0", id, result: {} }); break;
      case "session/prompt": {
        // Flatten the content blocks to the text the harness actually reads;
        // keep the raw block types so the record shows what the wire carried.
        const blocks = Array.isArray(params.prompt) ? params.prompt : [];
        const text = blocks.filter((b) => b && b.type === "text").map((b) => b.text || "").join("");
        appendFileSync(LOG, JSON.stringify({ sessionId: params.sessionId, blockTypes: blocks.map((b) => b?.type), text }) + "\\n");
        out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "收到" } } } });
        out({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
        break;
      }
      default: out({ jsonrpc: "2.0", id, error: { code: -32601, message: "method not found: " + method } });
    }
  }
});
`);
writeFileSync(logPath, "");

const userText = "第一轮：报个到";
const adapter = new AcpHarnessAdapter({
  key: "probe-first-turn",
  spawnSpec: {
    command: process.execPath,
    args: [stubPath],
    cwd: dir,
    env: { PATH: "/usr/bin:/bin", HOME: os.homedir(), TMPDIR: os.tmpdir() },
    memoryPrefacePrefix: preface.text,
  },
  log: quiet,
});
let turnResult = null;
let secondTurnResult = null;
const secondUserText = "第二轮：继续";
try {
  await adapter.start();
  turnResult = await adapter.turn("probe-session", userText);
  // The prefix is per SESSION: a second turn in the same session must not get
  // it again (the agent already read it in turn one).
  secondTurnResult = await adapter.turn("probe-session", secondUserText);
} finally {
  try { await adapter.stop?.(); } catch {}
}

const recorded = readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
const first = recorded[0]?.text ?? "";
const second = recorded[1]?.text ?? "";
const hasHeading = first.includes("## 岗位记忆");
const bulletLines = first.split("\n").filter((l) => l.trim().startsWith("- "));
const carriesUserText = first.includes(userText);
const secondCarriesUserText = second.includes(secondUserText);
const notRepeatedOnSecondTurn = second !== "" && !second.includes("## 岗位记忆") && second.replace(/\s/g, "").length < first.replace(/\s/g, "").length;

const ok = hasHeading && bulletLines.length >= 1 && carriesUserText && notRepeatedOnSecondTurn
  && turnResult?.stopReason === "end_turn" && secondTurnResult?.stopReason === "end_turn";
console.log(
  `${ok ? "pass" : "fail"} ${story}: ` +
  `mint=${mintNote} source=${preface.source} prefaceEntries=${preface.entries} prefaceChars=${preface.chars} ` +
  `firstTurnChars=${first.length} bullets=${bulletLines.length} heading=${hasHeading} userText=${carriesUserText} ` +
  `turn2Chars=${second.length} turn2UserText=${secondCarriesUserText} prefaceRepeated=${!notRepeatedOnSecondTurn} ` +
  `stop=${turnResult?.stopReason}/${secondTurnResult?.stopReason}`,
);
if (!ok) {
  console.log("  first prompt head:", first.slice(0, 400));
  console.log("  second prompt head:", second.slice(0, 200));
} else {
  console.log("  first bullet:", bulletLines[0].slice(0, 120));
  console.log(`  preface delivered once (turn1 ${first.length} chars → turn2 ${second.length} chars, heading gone)`);
}
process.exit(ok ? 0 : 1);
