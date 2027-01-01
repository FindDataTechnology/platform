#!/usr/bin/env node
// A leaked dsh generation is invisible from outside: the new one reports its
// servers "disconnected" and nothing says two processes are fighting over the
// same stdio children. Measured 2026-12-03: three live dsh under one cell and
// an orphaned steward-mcp (ppid 0). This pins the detection so it names them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { foreignDshProcesses } from "../dsh-bridge.js";

function fakeProc(procs) {
  const root = mkdtempSync(join(tmpdir(), "proc-"));
  for (const [pid, { cmdline = "", ppid = 60 }] of Object.entries(procs)) {
    mkdirSync(join(root, pid));
    writeFileSync(join(root, pid, "cmdline"), cmdline);
    // /proc/<pid>/stat: "pid (comm) state ppid ..." — the parser splits on ") ".
    writeFileSync(join(root, pid, "stat"), `${pid} (node) S ${ppid} 0 0 0\n`);
  }
  return root;
}

test("names a second dsh generation and skips our own", () => {
  const dir = fakeProc({
    100: { cmdline: "/usr/local/bin/node\0/app/node_modules/@deepseek-ai/dsh/lib/bin.js\0--profile\0platform\0", ppid: 60 },
    200: { cmdline: "/usr/local/bin/node\0/app/node_modules/@deepseek-ai/dsh/lib/bin.js\0", ppid: 0 },
    300: { cmdline: "/app/server.js\0", ppid: 60 },
  });
  assert.deepEqual(foreignDshProcesses(100, dir), [{ pid: 200, ppid: 0, stdioServers: 0 }]);
});

test("counts the stdio servers a leaked generation still holds", () => {
  // The number that matters: stray dsh processes are noise, but one still
  // holding its MCP children owns channels the next generation cannot use.
  const dir = fakeProc({
    100: { cmdline: "node\0/app/node_modules/@deepseek-ai/dsh/lib/bin.js\0", ppid: 60 },
    200: { cmdline: "node\0/app/node_modules/@deepseek-ai/dsh/lib/bin.js\0", ppid: 0 },
    201: { cmdline: "node\0/app/server/steward-mcp.js\0", ppid: 200 },
    202: { cmdline: "node\0/app/server/library-mcp.js\0", ppid: 200 },
    300: { cmdline: "/app/server.js\0", ppid: 60 },
  });
  assert.deepEqual(foreignDshProcesses(100, dir), [{ pid: 200, ppid: 0, stdioServers: 2 }]);
});

test("reports nothing when the only dsh is ours", () => {
  const dir = fakeProc({
    100: { cmdline: "node\0/app/node_modules/@deepseek-ai/dsh/lib/bin.js\0", ppid: 60 },
    300: { cmdline: "/app/server.js\0", ppid: 60 },
  });
  assert.deepEqual(foreignDshProcesses(100, dir), []);
});

test("an unreadable /proc is not an error — dev machines have none", () => {
  assert.deepEqual(foreignDshProcesses(1, "/nonexistent-proc-xyz"), []);
});

test("scope restricts stale detection to the same cell's dsh", () => {
  const dir = fakeProc({
    100: { cmdline: "node\0/opt/dsh/lib/bin.js\0--patch\0/data/cells/cellA/dsh/profiles/platform/mcp.patch.yml\0", ppid: 60 },
    200: { cmdline: "node\0/opt/dsh/lib/bin.js\0--patch\0/data/cells/cellA/dsh/profiles/platform/mcp.patch.yml\0", ppid: 0 },
    201: { cmdline: "node\0/opt/dsh/lib/bin.js\0--patch\0/data/cells/cellB/dsh/profiles/platform/mcp.patch.yml\0", ppid: 0 },
  });
  assert.deepEqual(foreignDshProcesses(100, dir, "/data/cells/cellA/"), [{ pid: 200, ppid: 0, stdioServers: 0 }]);
});
