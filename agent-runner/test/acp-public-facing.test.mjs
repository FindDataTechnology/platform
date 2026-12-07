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
import { fleetBridgeLastStatus } from "../fleet-bridge.js";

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

const spawnRows = async ({ publicFacing, harness, fleetBridge, fleetPost }) => {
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
  if (fleetBridge) manager.fleetBridge = fleetBridge; // index.js sets this at boot
  const descriptor = composeDescriptor({
    packId: "pk",
    version: 1,
    manifest: { name: "pack", agents: [] },
    agent: { id: "analyst", name: "分析师", persona: "p", serving: { protocol: "a2a" } },
    skillPaths: [],
  });
  if (harness) descriptor.harness = harness;
  if (publicFacing) descriptor.public_facing = true;
  if (fleetPost) descriptor.fleet_post = fleetPost;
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

  // give-acp-members-fleet-tools 2.1: an ACP post gets the same fleet tools a
  // dsh post does — otherwise two members of one fleet differ by harness.
  const bridgeHandle = {
    origin: "http://127.0.0.1:12345",
    token: "tok",
    base: "http://127.0.0.1:12345/api/runner-fleet",
    hostToken: "ht",
  };
  const fleetRows = (rows) => rows.filter((r) => r.name === "fleet" || r.name === "fleet-architect");
  // `report_status`（报数工具）只由 `fleet` 这一路卫星桥声明（server/fleet-mcp.js TOOLS）；
  // ACP 子进程的 tools/list 聚合所挂 MCP server，故挂不上 `fleet` 行 ⇒ tools/list 列不出 report_status。
  const reportStatusServer = (rows) => rows.filter((r) => r.name === "fleet");

  await test("private ACP spawn carries both fleet bridge rows, http-shaped, with the deployer owner", async () => {
    const rows = await spawnRows({ publicFacing: false, harness: "acp-claude-code", fleetBridge: bridgeHandle });
    const fleet = fleetRows(rows);
    assert.deepEqual(fleet.map((r) => r.name).sort(), ["fleet", "fleet-architect"]);
    assert.equal(fleet.every((r) => r.type === "http"), true, "ACP rows use the SDK http shape");
    assert.match(fleet[0].url, /\/fleet(-architect)?\/mcp$/);
    const hdr = (n) => fleet[0].headers.find((h) => h.name === n)?.value;
    assert.equal(hdr("x-fleet-bridge-owner"), "deployer@example.com");
    assert.equal(hdr("x-fleet-bridge-base"), bridgeHandle.base);
    assert.equal(hdr("x-fleet-bridge-token"), "tok");
    assert.equal(hdr("x-fleet-host-token"), "ht");
    // 私有岗挂上 `fleet` 桥 ⇒ tools/list 才可能出现 report_status。
    assert.equal(reportStatusServer(rows).length, 1, "private ACP 应挂 report_status 所在的 fleet 桥");
  });

  await test("public-facing ACP spawn omits the fleet bridge rows (same rule as dsh)", async () => {
    const rows = await spawnRows({ publicFacing: true, harness: "acp-claude-code", fleetBridge: bridgeHandle });
    assert.equal(fleetRows(rows).length, 0);
    // 负例（fleet-tools §4.2）：public-facing 岗位不挂 `fleet` 桥 ⇒ tools/list 不含 report_status。
    assert.equal(reportStatusServer(rows).length, 0, "public-facing ACP 的 tools/list 不得出现 report_status 所在的 fleet 桥");
  });

  await test("no fleet bridge configured ⇒ no fleet rows", async () => {
    const rows = await spawnRows({ publicFacing: false, harness: "acp-claude-code" });
    assert.equal(fleetRows(rows).length, 0);
  });

  // give-acp-members-fleet-attribution 2.1: the post's coordinates ride the
  // fleet rows so the satellite host can inject `__fleetIdentity` per request.
  await test("ACP spawn with fleet_post carries the three identity headers", async () => {
    const rows = await spawnRows({
      publicFacing: false,
      harness: "acp-claude-code",
      fleetBridge: bridgeHandle,
      fleetPost: { fleetId: "fleet_1", memberId: "member_7", persona: "analyst" },
    });
    const hdr = (n) => fleetRows(rows)[0].headers.find((h) => h.name === n)?.value;
    assert.equal(hdr("x-fleet-fleet-id"), "fleet_1");
    assert.equal(hdr("x-fleet-member-id"), "member_7");
    assert.equal(hdr("x-fleet-persona"), "analyst");
  });

  await test("ACP spawn without fleet_post omits the identity headers", async () => {
    const rows = await spawnRows({ publicFacing: false, harness: "acp-claude-code", fleetBridge: bridgeHandle });
    const names = fleetRows(rows)[0].headers.map((h) => h.name);
    assert.equal(names.some((n) => n.startsWith("x-fleet-fleet-id") || n === "x-fleet-member-id" || n === "x-fleet-persona"), false);
  });

  // give-acp-members-fleet-tools 3.1: the ACP path's bridge-skip reason enters
  // the same status field the board reads (fleetBridgeLastStatus). Without this,
  // the board shows "bridge unknown" instead of "skipped: no owner / public-facing".
  await test("ACP skip reason: public-facing → fleetBridgeLastStatus reads 'public-facing agent excluded'", async () => {
    await spawnRows({ publicFacing: true, harness: "acp-claude-code", fleetBridge: bridgeHandle });
    const status = fleetBridgeLastStatus();
    assert.ok(status, "status must exist after a spawn");
    assert.equal(status.state, "skipped", "state must be 'skipped' when ACP path skips bridge");
    assert.equal(status.reason, "public-facing agent excluded", "reason must be readable");
  });

  await test("ACP skip reason: no owner (deployer email missing) → readable reason", async () => {
    // Spawn without owner: override inputRequestMcpOwner to empty.
    const homeRoot = mkdtempSync(join(tmpdir(), "acp-skip-"));
    let captured = null;
    const registry = {
      names: () => ["dsh", "acp-claude-code"],
      kindOf: (n) => (n === "dsh" ? "dsh" : "acp"),
      canonicalName: (n) => n,
      create: (_name, opts) => {
        captured = { spec: opts.spawnSpec };
        return { start: async () => {}, stop: async () => {}, turn: async () => ({}) };
      },
    };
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
        inputRequestMcpOwner: "", // ← no owner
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
    manager.fleetBridge = bridgeHandle;
    const descriptor = composeDescriptor({
      packId: "pk",
      version: 1,
      manifest: { name: "pack", agents: [] },
      agent: { id: "analyst", name: "分析师", persona: "p", serving: { protocol: "a2a" } },
      skillPaths: [],
    });
    descriptor.harness = "acp-claude-code";
    const entry = { path: "/packs/pk/analyst", name: "分析师", metadata: descriptor };
    await manager.acquire(entry);
    const rows = captured.spec.acpMcpServers;
    assert.equal(fleetRows(rows).length, 0, "no owner → no fleet rows");
    const status = fleetBridgeLastStatus();
    assert.ok(status, "status must exist");
    assert.equal(status.state, "skipped");
    assert.equal(status.reason, "no owner (deployer email missing)");
    rmSync(homeRoot, { recursive: true, force: true });
  });

  await test("ACP with owner present → no skip reason (bridge rows attached)", async () => {
    await spawnRows({ publicFacing: false, harness: "acp-claude-code", fleetBridge: bridgeHandle });
    const status = fleetBridgeLastStatus();
    // No boot-time probe ran in this test, so lastStatus is null — that's fine.
    // What matters: the skip reason was cleared, so the status must NOT be
    // { state: "skipped", ... }.
    assert.ok(status === null || status.state !== "skipped",
      "owner present should not produce 'skipped' state");
  });
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);