// ACP JSON-RPC failures must name the method that failed: doubao returns an
// opaque -32603 "invalid argument" on session/new under load/quota, and a bare
// `ACP "invalid argument"` made it indistinguishable from a session/prompt
// failure during triage.
//   node --test test/acp-error-method.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AcpHarnessAdapter } from "../agent-runner/harness/acp.js";

const FAKE = `
function out(o) { process.stdout.write(JSON.stringify(o) + "\\n"); }
let buf = "";
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.method === undefined) continue;
    const { id, method } = m;
    if (method === "initialize") {
      out({ jsonrpc: "2.0", id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false } } });
    } else if (method === "session/new") {
      out({ jsonrpc: "2.0", id, error: { code: -32603, message: "\\"invalid argument\\"" } });
    } else {
      out({ jsonrpc: "2.0", id, error: { code: -32601, message: "method not found: " + method } });
    }
  }
});
`;

test("ACP JSON-RPC error names the failing method and keeps code/data", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "acp-error-method-"));
  const fakePath = path.join(dir, "fake.mjs");
  writeFileSync(fakePath, FAKE);
  const quiet = { log() {}, warn() {}, error() {} };
  const adapter = new AcpHarnessAdapter({
    key: "error-method-test",
    spawnSpec: { command: process.execPath, args: [fakePath], cwd: dir, env: { ...process.env } },
    log: quiet,
  });
  await adapter.start();
  try {
    await assert.rejects(
      () => adapter.turn("ctx-1", "hi"),
      (err) => {
        assert.equal(err.message, 'ACP session/new "invalid argument"');
        assert.equal(err.code, -32603);
        assert.equal(err.acpMethod, "session/new");
        return true;
      },
    );
  } finally {
    await adapter.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});