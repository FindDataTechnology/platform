// Fleet copilot tool surface (openspec: copilot-per-surface). The fleet surface
// is the ONE documented exemption to "no write tools": `fleet_apply` is a real
// write, gated by conversation-level approval (agent-fleet-architect).
// `guidance_submit` is NOT a write in that sense — it lands a PENDING patch that
// only takes effect after the owner approves it, i.e. it IS the proposal
// channel. This test pins the classification so a future tool cannot quietly
// join the surface as a second write.
//
// Done over stdio (not by importing the module): importing an MCP server keeps
// the SDK's handles open and hangs the test runner; talking to the real child
// also proves the shipped module boots.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import readline from "node:readline";

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const READS = ["fleet_list", "fleet_spec_read", "fleet_turns_read", "guidance_list"];
const DRY_RUNS = ["fleet_draft"];
const PROPOSALS = ["guidance_submit"];
const WRITES = ["fleet_apply"];

function listTools() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["server/fleet-architect-mcp.js"], {
      cwd: REPO,
      env: { ...process.env, FLEET_ARCHITECT_ACTOR: "test@local" },
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("timed out waiting for tools/list"));
    }, 10_000);
    const send = (msg) => child.stdin.write(`${JSON.stringify(msg)}\n`);
    readline.createInterface({ input: child.stdout }).on("line", (line) => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (msg.id === 1) send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
      if (msg.id === 2) {
        clearTimeout(timer);
        child.kill();
        resolve(msg.result?.tools ?? []);
      }
    });
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } },
    });
  });
}

test("fleet surface: reads + dry-runs + proposals + exactly one write", async () => {
  const tools = await listTools();
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(
    names,
    [...READS, ...DRY_RUNS, ...PROPOSALS, ...WRITES].sort(),
    "the tool list changed — reclassify the new tool and update the copilot spec",
  );
});

test("guidance_submit is described as a proposal the owner must approve", async () => {
  const tools = await listTools();
  const submit = tools.find((t) => t.name === "guidance_submit");
  assert.ok(submit, "guidance_submit exists");
  assert.match(submit.description, /PROPOSAL/i, "must say it is a proposal");
  assert.match(submit.description, /owner approves/i, "must name the human gate");
});
