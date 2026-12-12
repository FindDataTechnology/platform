#!/usr/bin/env node
// ── dsh shutdown must REAP the process tree, not trust `child.killed` ────────
//
// 2026-12-04 production: every mcp-tier restart leaked its predecessor dsh. The
// old shutdown() only SIGKILLed when close() threw/timed out, and guarded on
// `child.killed` — which Node sets the moment ANY signal is sent, not when the
// process exits. So a dsh that "closed" (transport down, OS process alive) was
// never killed, kept holding its MCP stdio children, and the next generation
// registered none of its servers (`unregistered_mcp=36`).
//
//   node --test scripts/test-dsh-bridge-reap.mjs
//
// No LLM round-trip and no /proc needed: `known` carries the descendant pids,
// exactly as shutdown() captures them before close().

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { reapProcessTree } from "../dsh-bridge.js";

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function waitUntil(pred, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 40));
  }
  return pred();
}

// A fake "dsh" that owns a grandchild "stdio server" and stays alive.
const PARENT = `
const { spawn } = require("node:child_process");
const g = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
process.stdout.write(String(g.pid) + "\\n");
setInterval(() => {}, 1000);
`;

function spawnTree() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", PARENT], { stdio: ["ignore", "pipe", "ignore"] });
    let buf = "";
    child.stdout.on("data", (d) => {
      buf += d;
      const first = buf.split("\n")[0];
      if (/^\d+$/.test(first)) resolve({ child, grandPid: Number(first) });
    });
    child.once("error", reject);
  });
}

test("reaps a dsh and the stdio child it owns even when a signal was already sent", async () => {
  const { child, grandPid } = await spawnTree();
  try {
    assert.ok(alive(child.pid) && alive(grandPid), "the tree is up");
    // Simulate the SDK having sent a signal during close(): the old code's
    // `!child.killed` guard would now skip SIGKILL.
    try { process.kill(child.pid, "SIGTERM"); } catch { /* races are fine */ }
    // The parent may die here, orphaning the grandchild — `known` still reaps it.
    const { survived } = await reapProcessTree(child.pid, { known: [grandPid] });
    assert.deepEqual(survived, [], "nothing survives the reap");
    assert.ok(await waitUntil(() => !alive(child.pid) && !alive(grandPid)), "both pids are gone");
  } finally {
    for (const pid of [child.pid, grandPid]) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
  }
});

test("reaping an already-dead pid is a no-op", async () => {
  const child = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
  await new Promise((r) => child.once("exit", r));
  const { survived } = await reapProcessTree(child.pid, { known: [] });
  assert.deepEqual(survived, []);
});
