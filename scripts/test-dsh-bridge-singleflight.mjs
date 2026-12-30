#!/usr/bin/env node
// Regression for the 2026-12-25 cell dsh leak: start() was not single-flight
// while #spawn() handshook for ~30s (#client is assigned only AFTER the
// handshake), so concurrent callers each spawned a dsh. Eight live dsh
// (~250MB each) piled up under one cell and OOM'd the node.
//
// Drives the real bridge against a stub runtime via DSH_BIN:
//   1. concurrent start() calls spawn exactly ONE child;
//   2. restart() during an in-flight start waits for it, closes the old child
//      and lands one new child (old pid gone, new pid alive);
//   3. a start() racing a restart() shares the restart instead of spawning
//      another child beside it.
//
// Run: node scripts/test-dsh-bridge-singleflight.mjs

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const STUB_SOURCE = `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
const pidFile = process.env.STUB_PID_FILE;
if (pidFile) appendFileSync(pidFile, process.pid + "\\n");
const delayMs = Number(process.env.STUB_INIT_DELAY_MS) || 0;
const write = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (;;) {
    const nl = buffer.indexOf("\\n");
    if (nl < 0) break;
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    const id = msg.id;
    if (typeof id !== "number" && typeof id !== "string") continue;
    if (msg.method === "initialize") {
      const reply = () => write({ jsonrpc: "2.0", id, result: { serverInfo: { name: "deepseek-harness-sdk-runtime", version: "0.0.1-stub" } } });
      if (delayMs) setTimeout(reply, delayMs); else reply();
      continue;
    }
    if (msg.method === "platform/capabilities") {
      write({ jsonrpc: "2.0", id, result: { methods: [] } });
      continue;
    }
    if (msg.method === "shutdown") {
      write({ jsonrpc: "2.0", id, result: null });
      setTimeout(() => process.exit(0), 5);
      continue;
    }
    write({ jsonrpc: "2.0", id, result: null });
  }
});
`;

const dir = mkdtempSync(path.join(os.tmpdir(), "dsh-singleflight-"));
const bin = path.join(dir, "stub-dsh");
writeFileSync(bin, STUB_SOURCE);
chmodSync(bin, 0o755);
const pidFile = path.join(dir, "pids");
process.env.STUB_PID_FILE = pidFile;
process.env.STUB_INIT_DELAY_MS = "250";
process.env.DSH_BIN = bin;
process.env.DSH_ROUTE_EXCLUSIVITY = "off";
process.env.DSH_INIT_TIMEOUT_MS = "5000";
process.env.DSH_SPAWN_BUDGET_MS = "8000";

const { DshBridge } = await import("../dsh-bridge.js");

const pids = () => (existsSync(pidFile) ? readFileSync(pidFile, "utf8").trim().split("\n").filter(Boolean).map(Number) : []);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await sleep(20); }
  return false;
};

// 1. Concurrent start() calls -> one child.
{
  const bridge = new DshBridge({ provider: "volces", model: "stub" });
  await Promise.all([bridge.start(), bridge.start(), bridge.start()]);
  assert.equal(bridge.isReady(), true, "bridge becomes ready");
  assert.equal(pids().length, 1, `three concurrent start() calls spawn one child, got ${JSON.stringify(pids())}`);
  await bridge.shutdown();
  assert.ok(await waitFor(() => !alive(pids()[0])), "shutdown reaps the child");
  console.log("single-flight start: 1/1");
}

// 2. restart() during an in-flight start -> old child reaped, one new child.
{
  writeFileSync(pidFile, "");
  const bridge = new DshBridge({ provider: "volces", model: "stub" });
  const startP = bridge.start();
  assert.ok(await waitFor(() => pids().length === 1), "first spawn appears");
  const restartP = bridge.restart({ provider: "volces", model: "stub-2" });
  await Promise.all([startP, restartP]);
  assert.equal(pids().length, 2, `start + restart spawn exactly two children total, got ${JSON.stringify(pids())}`);
  const [first, second] = pids();
  assert.ok(await waitFor(() => !alive(first)), "restart closes the first child");
  assert.equal(alive(second), true, "restarted child is the live one");
  await bridge.shutdown();
  assert.ok(await waitFor(() => !alive(second)), "shutdown reaps the restarted child");
  console.log("restart during start: 1/1");
}

// 3. start() racing restart() -> shares the restart, no third child.
{
  writeFileSync(pidFile, "");
  const bridge = new DshBridge({ provider: "volces", model: "stub" });
  const startP = bridge.start();
  assert.ok(await waitFor(() => pids().length === 1), "first spawn appears");
  const restartP = bridge.restart({ provider: "volces", model: "stub-2" });
  const racingStartP = bridge.start();
  await Promise.all([startP, restartP, racingStartP]);
  assert.equal(pids().length, 2, `a start() racing restart() must not spawn a third child, got ${JSON.stringify(pids())}`);
  assert.equal(bridge.isReady(), true);
  await bridge.shutdown();
  console.log("start racing restart: 1/1");
}