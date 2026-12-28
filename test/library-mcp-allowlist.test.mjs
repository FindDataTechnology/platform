import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.resolve(here, "../server/library-mcp.js");

function runLibraryMcp(allowToolsEnv) {
  const child = spawn(process.execPath, [script], {
    env: { ...process.env, FACET_LIBRARY_ALLOW_TOOLS: allowToolsEnv },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buffer = "";
  const pending = new Map();
  let nextId = 1;
  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString();
    for (let idx = buffer.indexOf("\n"); idx >= 0; idx = buffer.indexOf("\n")) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id !== undefined && pending.has(msg.id)) {
        const resolve = pending.get(msg.id);
        pending.delete(msg.id);
        resolve(msg);
      }
    }
  });
  const rpc = (method, params) => new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  return { child, rpc };
}

test("library-mcp enforces FACET_LIBRARY_ALLOW_TOOLS in process on tools/list and tools/call", async () => {
  const { child, rpc } = runLibraryMcp("list_library");
  try {
    const init = await rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } });
    assert.ok(init.result, "initialize succeeds without touching the DB");
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    const list = await rpc("tools/list", {});
    assert.deepEqual(list.result.tools.map((t) => t.name), ["list_library"]);
    const denied = await rpc("tools/call", { name: "search_library", arguments: { query: "x" } });
    assert.equal(denied.result.isError, true);
    assert.match(denied.result.content[0].text, /tool not allowed: search_library/);
  } finally {
    child.kill("SIGTERM");
  }
});