#!/usr/bin/env node
// gate-acp-memory-mount-by-public-facing: ACP spawn rows gating on public_facing.
// Drives the real spawn path (ChildManager.acquire → #spawnChild → #spawnAcpChild)
// with a stub harness client and a local mint server, capturing the spawn spec's
// MCP rows. Red before the fix (ACP mounted memory/input-request unconditionally).
//
// Run: node agent-runner/test/acp-public-facing.test.mjs

import assert from "node:assert/strict";
import http from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { composeDescriptor } from "../../lib/agent-serving.js";
import { createHarnessRegistry } from "../harness/registry.js";
import { ChildManager } from "../manager.js";

let passed = 0;
let failed = 0;
const test = async (name, fn) => {
  try {
    await fn();
    passed += 1;
    console.log(`ok - ${name}`);
  } catch (e) {
    failed += 1;
    console.error(`FAIL - ${name}`);
    console.error(`  ${e?.stack || e}`);
    process.exitCode = 1;
  }
};

// Local stand-in for fd-memory's /admin/mint — the only network the spawn path
// touches in these cases (billing key ref omitted, so no fetch).
const withMintServer = async (fn) => {
  const server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/admin/mint") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ token: `tok-${req.headers.authorization}` }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    return await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.close();
  }
};

const spawnRows = async ({ publicFacing, harness }) => {
  const homeRoot = mkdtempSync(join(tmpdir(), "acp-pf-"));
  let captured = null;
  // ACP: the adapter spawns the harness binary, so capture the spawn spec the
  // registry receives instead of running the binary.
  const registry = harness
    ? {
        names: () => ["dsh", "acp-claude-code"],
        kindOf: (n) => (n === "dsh" ? "dsh" : "acp"),
        canonicalName: (n) => n,
        create: (_name, opts) => {
          captured = { spec: opts.spawnSpec };
          return { start: async () => {}, stop: async () => {}, turn: async () => ({}) };
        },
      }
    : createHarnessRegistry({
        acpCommands: { "acp-claude-code": ["claude-code-acp"] },
        log: { log: () => {}, warn: () => {}, error: () => {} },
      });
  const manager = new ChildManager({
    config: {
      homeRoot,
      cwd: "/srv/app",
      maxChildren: 4,
      turnTimeoutMs: 180_000,
      memoryEnabled: true,
      memoryUrl: process.env.FDM_TEST_MINT_URL,
      memoryToken: "fdm-test-token",
      inputRequestMcpUrl: "http://127.0.0.1:9/input",
      inputRequestMcpToken: "irt",
      inputRequestMcpOwner: "deployer@example.com",
    },
    registryClient: {},
    harnessRegistry: registry,
    clientFactory: (spec) => (_inner) => {
      captured = { spec };
      return {
        start: () => {},
        initialize: async () => ({ serverInfo: { name: "stub", version: "0" } }),
        subscribe: () => ({ next: () => new Promise(() => {}) }),
        stop: () => {},
      };
    },
    log: { log: () => {}, warn: () => {}, error: () => {} },
  });
  const descriptor = composeDescriptor({
    packId: "pk",
    version: 1,
    manifest: { name: "pack", agents: [] },
    agent: { id: "analyst", name: "分析师", persona: "p", serving: { protocol: "a2a" } },
    skillPaths: [],
  });
  if (harness) descriptor.harness = harness;
  if (publicFacing) descriptor.public_facing = true;
  const entry = { path: "/packs/pk/analyst", name: "分析师", metadata: descriptor };
  await manager.acquire(entry);
  let rows;
  if (harness) {
    rows = captured.spec.acpMcpServers;
  } else {
    // dsh composition writes MCP rows into the home profile patch, not the
    // spawn spec — read them back from the materialized home.
    const patch = join(captured.spec.home, "profiles", "platform", "mcp.patch.yml");
    rows = [existsSync(patch) && readFileSync(patch, "utf8").includes("fd-memory") ? { name: "fd-memory" } : null].filter(Boolean);
  }
  rmSync(homeRoot, { recursive: true, force: true });
  return rows;
};

const hasMemory = (rows) => rows.some((r) => r.name === "fd-memory" || (r.config && r.config.serverName === "fd-memory"));
const hasInputRequest = (rows) => rows.some((r) => r.name === "input-request");

await withMintServer(async (mintUrl) => {
  process.env.FDM_TEST_MINT_URL = mintUrl;

  await test("public-facing ACP spawn: memory + input-request rows absent (guard fires)", async () => {
    const rows = await spawnRows({ publicFacing: true, harness: "acp-claude-code" });
    assert.equal(hasMemory(rows), false, "public-facing ACP must not mount owner memory");
    assert.equal(hasInputRequest(rows), false, "public-facing ACP must not mount the input-request bridge");
  });

  await test("non-public-facing ACP spawn: memory + input-request rows present", async () => {
    const rows = await spawnRows({ publicFacing: false, harness: "acp-claude-code" });
    assert.equal(hasMemory(rows), true, "private ACP keeps the owner memory mount");
    assert.equal(hasInputRequest(rows), true, "private ACP keeps the input-request bridge");
  });

  await test("both hosts agree on public_facing: same descriptor → dsh and ACP mount verdicts match", async () => {
    const pubAcp = await spawnRows({ publicFacing: true, harness: "acp-claude-code" });
    const privAcp = await spawnRows({ publicFacing: false, harness: "acp-claude-code" });
    const pubDsh = await spawnRows({ publicFacing: true });
    const privDsh = await spawnRows({ publicFacing: false });
    assert.equal(hasMemory(pubAcp), hasMemory(pubDsh), "");
    assert.equal(hasMemory(privAcp), hasMemory(privDsh), "");
    assert.equal(hasInputRequest(privAcp), true);
    assert.equal(hasMemory(privAcp), true);
    assert.equal(hasMemory(pubDsh), false);
    assert.equal(hasMemory(privDsh), true);
  });
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);