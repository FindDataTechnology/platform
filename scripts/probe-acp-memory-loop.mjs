#!/usr/bin/env node
// Live probe for close-acp-memory-loop: talks to the REAL fd-memory service
// (127.0.0.1:49375) with the REAL namespace token, and prints
// `pass <story>.<scenario>` for acceptance.yaml.
//
//   node scripts/probe-acp-memory-loop.mjs [--scenario C]
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildMemoryPreface } from "../agent-runner/memory-preface.js";
import { MemoryCapture } from "../agent-runner/memory-capture.js";

const argv = process.argv.slice(2);
const argOf = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
const onlyScenario = argOf("--scenario");

function readEnvFile() {
  const candidates = [
    process.env.YONGYI_ENV_FILE,
    path.join(os.homedir(), ".yongyi", "env"),
  ].filter(Boolean);
  const out = {};
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/.exec(line);
      if (m) out[m[1]] = m[2];
    }
    break;
  }
  return out;
}

const envFile = readEnvFile();
const url = (process.env.YONGYI_URL || envFile.YONGYI_URL || "").replace(/\/+$/, "");
const token = process.env.YONGYI_TOKEN || envFile.YONGYI_TOKEN_CLAUDE_CODE || "";
const quiet = { warn() {}, log() {}, error() {} };
const wants = (scenario) => !onlyScenario || onlyScenario === scenario;

let failures = 0;
const verdict = (scenario, ok, detail) => {
  if (ok) console.log(`pass ${scenario}`);
  else { failures += 1; console.log(`fail ${scenario}: ${detail}`); }
};

if (wants("ac-acp-memory-preface-present")) {
  if (!url || !token) {
    verdict("us-collab-context-pack.ac-acp-memory-preface-present", false, "no fd-memory url/token configured (~/.yongyi/env)");
  } else {
    const started = Date.now();
    const out = await buildMemoryPreface({ url, token, budget: 1200, log: quiet });
    const ms = Date.now() - started;
    const ok = out.source !== "absent" && out.entries > 0 && out.text.includes("岗位记忆");
    verdict("us-collab-context-pack.ac-acp-memory-preface-present", ok,
      `source=${out.source} entries=${out.entries} chars=${out.chars} ms=${ms} url=${url}`);
    if (out.text) console.log(`  sampled: ${out.text.split("\n").slice(0, 3).join(" / ").slice(0, 160)}`);
  }
}

if (wants("ac-acp-memory-spool-durable")) {
  // Sandbox-side check: a real capture failure must persist to disk and replay.
  const dir = path.join(os.tmpdir(), `probe-mem-spool-${Date.now()}`);
  const spool = path.join(dir, "spool.jsonl");
  let down = true;
  const sent = [];
  const storedCounts = [];
  const cap = new MemoryCapture({
    url: url || "http://127.0.0.1:49375",
    token: token || "x",
    spoolPath: spool,
    log: quiet,
    fetchImpl: async (u, opts) => {
      if (down) throw new Error("simulated outage");
      if (!url) return { ok: true, json: async () => ({ stored: 0, degraded: 0 }) };
      // Replay through the REAL service so the probe proves the endpoint too.
      sent.push(JSON.parse(opts.body));
      const res = await fetch(u, { method: "POST", headers: opts.headers, body: opts.body });
      // The service answers with its own count — that is the queryable evidence
      // that the replayed observation actually landed (memory.observations).
      try { storedCounts.push((await res.clone().json()).stored ?? 0); } catch { storedCounts.push(0); }
      return res;
    },
  });
  cap.observe({ namespace: "probe-spool", sessionId: `probe-spool-${Date.now()}`, event: "stop", summary: "spool replay probe" });
  await cap.drain();
  const persisted = existsSync(spool);
  down = false;
  await cap.drain();
  const cleared = !existsSync(spool);
  const storedTotal = storedCounts.reduce((a, b) => a + b, 0);
  verdict("us-collab-memory-precipitation.ac-acp-memory-spool-durable", persisted && cleared && (url ? storedTotal > 0 : true),
    `persisted=${persisted} cleared=${cleared} replayAttempts=${sent.length} storedByService=${storedTotal}`);
}

console.log(failures === 0 ? "\nall scenarios pass" : `\n${failures} scenario(s) failed`);
process.exit(failures === 0 ? 0 : 1);
