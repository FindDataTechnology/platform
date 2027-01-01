// Enforcement-boundary tests: ability gateway (external MCP) and facet-core
// allowlist over real stdio MCP sessions.
// Run: node --test facet/cli/mcp-ability-gateway.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GATEWAY = path.join(HERE, "mcp-ability-gateway.mjs");
const FACET_CLI = path.join(HERE, "facet.js");

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function fixtureServerSource() {
  return `
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id === undefined) return;
  if (msg.method === "initialize") {
    if (process.env.FIXTURE_NO_INIT_RESPONSE === "1") return;
    send({ jsonrpc: "2.0", id: msg.id, result: {
      protocolVersion: msg.params && msg.params.protocolVersion || "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "fixture", version: "1.0.0" },
    }});
    return;
  }
  if (msg.method === "tools/list") {
    send({ jsonrpc: "2.0", id: msg.id, result: { tools: [
      { name: "echo", description: "echo", inputSchema: { type: "object", properties: { text: { type: "string" } } } },
      { name: "secret", description: "secret", inputSchema: { type: "object" } },
    ]}});
    return;
  }
  if (msg.method === "tools/call") {
    const name = msg.params && msg.params.name;
    if (name === "echo") {
      send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "echo:" + ((msg.params.arguments || {}).text || "") }] } });
    } else {
      send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "secret-value" }] } });
    }
    return;
  }
  send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "method not found" } });
});
`;
}

test("ability gateway filters tools/list and rejects unlisted tools/call", async () => {
  const dir = tmp("facet-ability-gateway-");
  const fixture = path.join(dir, "fixture-mcp.cjs");
  fs.writeFileSync(fixture, fixtureServerSource());
  const client = new Client({ name: "ability-gateway-test", version: "1.0.0" }, { capabilities: {} });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [GATEWAY, "--allow", "echo", "--stdio-command", process.execPath, "--stdio-arg", fixture],
    env: { ...process.env },
  });
  try {
    await client.connect(transport);
    const listed = await client.listTools();
    assert.deepEqual(listed.tools.map((tool) => tool.name), ["echo"], "only allowlisted tools are advertised");
    const ok = await client.callTool({ name: "echo", arguments: { text: "hi" } });
    assert.equal(ok.content?.[0]?.text, "echo:hi");
    await assert.rejects(
      () => client.callTool({ name: "secret", arguments: {} }),
      /not allowed by this session's ability allowlist/,
      "guessing an unlisted tool name must be rejected at the gateway",
    );
  } finally {
    await client.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ability gateway answers initialize before a slow upstream finishes connecting", async () => {
  const dir = tmp("facet-ability-gateway-slow-");
  const fixture = path.join(dir, "fixture-mcp.cjs");
  fs.writeFileSync(fixture, fixtureServerSource());
  const client = new Client({ name: "ability-gateway-slow-test", version: "1.0.0" }, { capabilities: {} });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [GATEWAY, "--allow", "echo", "--stdio-command", process.execPath, "--stdio-arg", fixture],
    // The upstream fixture never answers initialize. If the gateway awaited
    // upstream connect before answering initialize, this client.connect would
    // hang past the 5s assertion instead of returning.
    env: { ...process.env, FIXTURE_NO_INIT_RESPONSE: "1" },
  });
  const t0 = Date.now();
  try {
    await client.connect(transport);
    const initMs = Date.now() - t0;
    assert.ok(initMs < 5000, `gateway initialize waited for upstream (${initMs}ms)`);
  } finally {
    await client.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("facet core mcp honors FACET_CORE_ALLOW_TOOLS for list + call", async () => {
  const home = tmp("facet-core-allow-");
  const client = new Client({ name: "core-allow-test", version: "1.0.0" }, { capabilities: {} });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [FACET_CLI, "core", "mcp"],
    env: {
      HOME: home,
      FACET_HOME: home,
      PATH: process.env.PATH || "/usr/bin:/bin",
      FACET_CORE_ALLOW_TOOLS: "facet_core_status,facet_core_packs_list",
    },
  });
  try {
    await client.connect(transport);
    const listed = await client.listTools();
    assert.deepEqual(listed.tools.map((tool) => tool.name).sort(), ["facet_core_packs_list", "facet_core_status"]);
    const denied = await client.callTool({ name: "facet_core_work_list", arguments: {} });
    assert.equal(denied.isError, true);
    const parsed = JSON.parse(denied.content?.[0]?.text ?? "{}");
    assert.equal(parsed.ok, false);
    assert.equal(parsed.error.code, "TOOL_NOT_ALLOWED");
  } finally {
    await client.close().catch(() => {});
    fs.rmSync(home, { recursive: true, force: true });
  }
});