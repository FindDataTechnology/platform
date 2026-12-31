// Tests: facet/cli/work-mcp.mjs — selected MCP capabilities resolve to real
// ACP `mcpServers` rows via manifest / operator mcp.json / local market
// catalog snapshot, map through the shared harness transport table, and report
// unresolved entries honestly without leaking keys or headers.
//
// Run: node --test facet/cli/work-mcp.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildPlatformObligationsPlan,
  buildWorkMcpPlan,
  mcpWiringPromptSection,
  summarizeWorkMcpPlan,
} from "./work-mcp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");
const REPO_PACKS = path.join(REPO_ROOT, "packs");
const REPO_CATALOG = path.join(REPO_ROOT, "market-catalog.json");
const BRIDGE_SCRIPT = path.join(HERE, "http-mcp-stdio-bridge.mjs");

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writePack(packsDir, id, mcpServers) {
  const dir = path.join(packsDir, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "manifest.json"), `${JSON.stringify({ id, name: id, skills: [], capabilities: [], mcpServers }, null, 2)}\n`);
}

function snapshot(packs) {
  return {
    schema: "capability-set/1",
    digest: "sha256:work-mcp-test",
    goal: "接入选中的 MCP 能力",
    role: "tester",
    selected: packs.map(({ pack, ref, id }) => ({
      id: id ?? `${pack}:mcp.${ref}`,
      pack,
      kind: "mcp",
      ref,
      summary: `MCP ${ref}`,
    })),
  };
}

test("pack manifest resolvedEndpoint → http row for claude, stdio bridge row for doubao, bearer key only in headers", () => {
  const root = tempDir("facet-work-mcp-");
  const packsDir = path.join(root, "packs");
  writePack(packsDir, "demo", [
    { registryName: "alpha", resolvedEndpoint: "https://mcp.example/alpha/mcp" },
  ]);
  const set = snapshot([{ pack: "demo", ref: "alpha" }]);

  const claude = buildWorkMcpPlan({
    capabilitySet: set,
    packsDir,
    harness: "claude",
    env: { FACT_NO_OP: "1" },
    cwd: root,
    key: "wgk-test-key",
    catalogFile: path.join(root, "none.json"),
  });
  assert.equal(claude.mode, "http");
  assert.equal(claude.declared, 1);
  assert.equal(claude.unresolved, 0);
  assert.equal(claude.keyUsed, true);
  assert.equal(claude.resolved.length, 1);
  assert.equal(claude.resolved[0].source, "pack-manifest");
  assert.equal(claude.resolved[0].transport, "http");
  assert.deepEqual(claude.rows, [{
    type: "http",
    name: "alpha",
    url: "https://mcp.example/alpha/mcp",
    headers: [{ name: "Authorization", value: "Bearer wgk-test-key" }],
  }]);
  const summaryJson = JSON.stringify(summarizeWorkMcpPlan(claude));
  assert.equal(summaryJson.includes("wgk-test-key"), false, "summary/evidence must not carry the key");
  assert.equal(summaryJson.includes("Authorization"), false, "summary/evidence must not carry headers");
  assert.match(mcpWiringPromptSection(claude), /已接入：alpha（pack-manifest\/http）/);

  const doubao = buildWorkMcpPlan({
    capabilitySet: set,
    packsDir,
    harness: "doubao",
    env: {},
    cwd: root,
    key: "wgk-test-key",
    catalogFile: path.join(root, "none.json"),
    bridge: { available: true, command: process.execPath, script: BRIDGE_SCRIPT },
  });
  assert.equal(doubao.mode, "stdio");
  assert.equal(doubao.rows.length, 1);
  assert.equal(doubao.rows[0].type, "stdio");
  assert.equal(doubao.rows[0].name, "alpha");
  assert.equal(doubao.rows[0].command, process.execPath);
  assert.deepEqual(doubao.rows[0].args, [
    BRIDGE_SCRIPT,
    "--url",
    "https://mcp.example/alpha/mcp",
    "--header",
    "Authorization: Bearer wgk-test-key",
  ]);
  assert.deepEqual(doubao.rows[0].env, []);
});

test("operator mcp.json: real url/headers + native absolute stdio command, manifest wins, unresolved entries stay skipped", () => {
  const root = tempDir("facet-work-mcp-op-");
  const packsDir = path.join(root, "packs");
  writePack(packsDir, "demo", [
    { registryName: "alpha", resolvedEndpoint: "https://manifest.example/alpha/mcp" },
    { registryName: "beta" },
    { registryName: "gamma" },
  ]);
  const operatorFile = path.join(root, "mcp.json");
  fs.writeFileSync(operatorFile, JSON.stringify({
    mcpServers: {
      alpha: { url: "https://operator.example/alpha/mcp", headers: { "X-Operator": "yes" } },
      beta: { command: "/bin/echo", args: ["hello"], env: { BETA_MODE: "1" } },
      gamma: { url: "ftp://not-http" },
      // selected but unconfigured anywhere (delta), plus unconfigured in the pack (missing)
    },
  }));
  const set = snapshot([
    { pack: "demo", ref: "alpha" },
    { pack: "demo", ref: "beta" },
    { pack: "demo", ref: "gamma" },
    { pack: "demo", ref: "delta" },
    { pack: "demo", ref: "missing" },
  ]);
  const env = { MCP_CONFIG_PATH: operatorFile };
  const claude = buildWorkMcpPlan({
    capabilitySet: set,
    packsDir,
    harness: "claude",
    env,
    cwd: root,
    key: "wgk-op-key",
    catalogFile: path.join(root, "none.json"),
  });
  assert.equal(claude.mode, "http");
  assert.equal(claude.declared, 5);
  assert.equal(claude.unresolved, 3);
  assert.equal(claude.rows.length, 2);
  const alphaRow = claude.rows.find((r) => r.name === "alpha");
  assert.equal(alphaRow.url, "https://manifest.example/alpha/mcp", "manifest resolvedEndpoint has first precedence");
  assert.deepEqual(alphaRow.headers, [{ name: "Authorization", value: "Bearer wgk-op-key" }]);
  const betaRow = claude.rows.find((r) => r.name === "beta");
  assert.deepEqual(betaRow, {
    name: "beta",
    command: "/bin/echo",
    args: ["hello"],
    env: [{ name: "BETA_MODE", value: "1" }],
  });
  assert.equal("type" in betaRow, false, "claude ACP v1 stdio row omits type");
  const reasons = Object.fromEntries(claude.skipped.map((s) => [s.name, s.reason]));
  assert.deepEqual(reasons, { gamma: "invalid-url", delta: "no-endpoint", missing: "no-endpoint" });

  const doubao = buildWorkMcpPlan({
    capabilitySet: set,
    packsDir,
    harness: "doubao",
    env,
    cwd: root,
    key: "wgk-op-key",
    catalogFile: path.join(root, "none.json"),
    bridge: { available: true, command: process.execPath, script: BRIDGE_SCRIPT },
  });
  assert.equal(doubao.mode, "stdio");
  assert.equal(doubao.rows.length, 2);
  assert.equal(doubao.rows.find((r) => r.name === "alpha").type, "stdio");
  assert.deepEqual(doubao.rows.find((r) => r.name === "beta"), {
    type: "stdio",
    name: "beta",
    command: "/bin/echo",
    args: ["hello"],
    env: [{ name: "BETA_MODE", value: "1" }],
  });

  // Operator headers win over the stored key when they already carry Authorization.
  fs.writeFileSync(operatorFile, JSON.stringify({
    mcpServers: { beta: { url: "https://operator.example/beta/mcp", headers: { Authorization: "Bearer explicit-token" } } },
  }));
  const explicitAuth = buildWorkMcpPlan({
    capabilitySet: snapshot([{ pack: "demo", ref: "beta" }]),
    packsDir,
    harness: "claude",
    env,
    cwd: root,
    key: "wgk-op-key",
    catalogFile: path.join(root, "none.json"),
  });
  assert.equal(explicitAuth.keyUsed, false);
  assert.deepEqual(explicitAuth.rows[0].headers, [{ name: "Authorization", value: "Bearer explicit-token" }]);
});

test("local market catalog snapshot resolves endpoint, replaces placeholder token with stored key, and never copies placeholder", () => {
  const root = tempDir("facet-work-mcp-cat-");
  const packsDir = path.join(root, "packs");
  writePack(packsDir, "demo", [{ registryName: "fd-memory" }]);
  const catalogFile = path.join(root, "market-catalog.json");
  fs.writeFileSync(catalogFile, JSON.stringify({
    mcpServers: [{
      name: "fd-memory",
      configTemplate: {
        url: "https://memory.example/mcp",
        headers: { Authorization: "Bearer <your_token>" },
      },
    }],
  }));
  const credentialsFile = path.join(root, "credentials.json");
  fs.writeFileSync(credentialsFile, JSON.stringify({ key: "wgk-from-credentials" }));
  const env = { FACET_CREDENTIALS_PATH: credentialsFile };
  const set = snapshot([{ pack: "demo", ref: "fd-memory" }]);

  const withKey = buildWorkMcpPlan({ capabilitySet: set, packsDir, harness: "claude", env, cwd: root, catalogFile });
  assert.equal(withKey.mode, "http");
  assert.equal(withKey.keyUsed, true);
  assert.equal(withKey.resolved[0].source, "market-catalog");
  assert.deepEqual(withKey.rows[0].headers, [{ name: "Authorization", value: "Bearer wgk-from-credentials" }]);
  assert.equal(JSON.stringify(withKey.rows).includes("<your_token>"), false);

  const noKey = buildWorkMcpPlan({
    capabilitySet: set,
    packsDir,
    harness: "claude",
    env: { FACET_CREDENTIALS_PATH: path.join(root, "missing.json") },
    cwd: root,
    catalogFile,
  });
  assert.equal(noKey.mode, "http");
  assert.equal(noKey.keyUsed, false);
  assert.equal(noKey.resolved.length, 1, "missing token is not a resolution failure");
  assert.deepEqual(noKey.rows[0].headers, []);
});

test("unknown harness and missing doubao bridge are reported unavailable, never claimed wired", () => {
  const root = tempDir("facet-work-mcp-unavail-");
  const packsDir = path.join(root, "packs");
  writePack(packsDir, "demo", [{ registryName: "alpha", resolvedEndpoint: "https://mcp.example/alpha/mcp" }]);
  const set = snapshot([{ pack: "demo", ref: "alpha" }]);

  const unknown = buildWorkMcpPlan({
    capabilitySet: set,
    packsDir,
    harness: "mystery",
    env: {},
    cwd: root,
    catalogFile: path.join(root, "none.json"),
  });
  assert.equal(unknown.mode, "unavailable");
  assert.deepEqual(unknown.rows, []);
  assert.deepEqual(unknown.resolved, []);
  assert.equal(unknown.skipped[0].reason, "unknown-harness");
  assert.match(mcpWiringPromptSection(unknown), /已接入：（无）/);

  const noBridge = buildWorkMcpPlan({
    capabilitySet: set,
    packsDir,
    harness: "doubao",
    env: {},
    cwd: root,
    key: "wgk-x",
    catalogFile: path.join(root, "none.json"),
    bridge: { available: false, command: null },
  });
  assert.equal(noBridge.mode, "unavailable");
  assert.deepEqual(noBridge.rows, []);
  assert.equal(noBridge.skipped[0].reason, "no-bridge-command");
  assert.equal(noBridge.unresolved, 1);
});

test("real repo packs + tracked market-catalog snapshot resolve fd-memory/fd-knowledge and honestly skip library", () => {
  const set = snapshot([
    { pack: "facet-steward-team", ref: "fd-memory" },
    { pack: "knowledge", ref: "fd-knowledge" },
    { pack: "facet-steward-team", ref: "library" },
  ]);
  const plan = buildWorkMcpPlan({
    capabilitySet: set,
    packsDir: REPO_PACKS,
    harness: "claude",
    env: {},
    cwd: REPO_ROOT,
    key: "wgk-smoke",
    catalogFile: REPO_CATALOG,
  });
  assert.equal(plan.declared, 3);
  assert.equal(plan.mode, "http");
  assert.equal(plan.resolved.length, 2);
  assert.deepEqual(plan.resolved.map((r) => r.name).sort(), ["fd-knowledge", "fd-memory"]);
  assert.equal(plan.resolved.every((r) => r.source === "market-catalog" && r.transport === "http"), true);
  assert.deepEqual(plan.skipped.map((s) => [s.name, s.reason]), [["library", "no-endpoint"]]);
  const urls = plan.rows.map((r) => r.url).sort();
  assert.deepEqual(urls, [
    "https://memory.finddatatech.cloud/mcp",
    "https://platform.finddatatech.cloud/api/knowledge/mcp",
  ]);
  assert.equal(plan.rows.every((r) => r.headers[0].value === "Bearer wgk-smoke"), true);
});

// ── Platform obligations plan (openspec: ability-endpoint-registry) ──────────
// Work sessions without a pack still mount the platform obligations: local
// creds on the same machine, or the ability endpoint registry on a remote node.
const OBL_REGISTRY_ENV = JSON.stringify({
  schema: "ability-endpoints/1",
  endpoints: {
    "fd-memory": { url: "http://203.0.113.10:7392/mcp/fd-memory", headers: { Authorization: "Bearer gw-token" } },
    library: { url: "http://203.0.113.10:7392/mcp/library", headers: { Authorization: "Bearer gw-token" } },
  },
});
const FAKE_BRIDGE = { available: true, command: "/opt/homebrew/bin/node", script: "/repo/facet/cli/http-mcp-stdio-bridge.mjs" };

test("platform obligations: registry endpoints ride for a doubao-acp work node (stdio bridge rows, no local creds)", () => {
  const home = tempDir("facet-ob-home-");
  const plan = buildPlatformObligationsPlan({
    harness: "doubao-acp",
    env: { FACET_ABILITY_ENDPOINTS: OBL_REGISTRY_ENV },
    cwd: home,
    home,
    bridge: FAKE_BRIDGE,
  });
  assert.equal(plan.mode, "stdio");
  assert.deepEqual(plan.rows.map((r) => r.name), ["fd-memory", "library"]);
  for (const row of plan.rows) {
    assert.equal(row.type, "stdio");
    assert.equal(row.command, "/opt/homebrew/bin/node");
    assert.ok(row.args.includes("--url"));
    assert.ok(row.args.some((a) => String(a).startsWith("http://203.0.113.10:7392/mcp/")));
    assert.ok(row.args.includes("Authorization: Bearer gw-token"), "registry headers reach the bridge argv");
  }
  assert.deepEqual(plan.obligations.wired, ["fd-memory", "library"]);
  assert.equal(plan.obligations.endpointRegistry.source, "env");
  assert.equal(summarizeWorkMcpPlan(plan).resolved.length, 2);
});

test("platform obligations: win32 doubao-acp rows carry Windows base env (node.exe can start under the helper)", () => {
  const home = tempDir("facet-ob-home-");
  const plan = buildPlatformObligationsPlan({
    harness: "doubao-acp",
    platform: "win32",
    env: {
      FACET_ABILITY_ENDPOINTS: OBL_REGISTRY_ENV,
      SystemRoot: "C:\\Windows",
      PATH: "C:\\facet\\node;C:\\Windows\\System32",
    },
    cwd: home,
    home,
    bridge: FAKE_BRIDGE,
  });
  assert.equal(plan.mode, "stdio");
  for (const row of plan.rows) {
    assert.equal(row.env.find((e) => e.name === "SystemRoot").value, "C:\\Windows");
    assert.ok(row.env.some((e) => e.name === "PATH"));
  }
  const mac = buildPlatformObligationsPlan({
    harness: "doubao-acp",
    platform: "darwin",
    env: { FACET_ABILITY_ENDPOINTS: OBL_REGISTRY_ENV },
    cwd: home,
    home,
    bridge: FAKE_BRIDGE,
  });
  assert.deepEqual(mac.rows.map((r) => r.env), [[], []], "darwin stays env: []");
});

test("platform obligations: claude-acp takes the registry http rows as-is", () => {
  const home = tempDir("facet-ob-home-");
  const plan = buildPlatformObligationsPlan({
    harness: "claude-acp",
    env: { FACET_ABILITY_ENDPOINTS: OBL_REGISTRY_ENV },
    cwd: home,
    home,
  });
  assert.equal(plan.mode, "http");
  assert.deepEqual(plan.rows, [
    { type: "http", name: "fd-memory", url: "http://203.0.113.10:7392/mcp/fd-memory", headers: [{ name: "Authorization", value: "Bearer gw-token" }] },
    { type: "http", name: "library", url: "http://203.0.113.10:7392/mcp/library", headers: [{ name: "Authorization", value: "Bearer gw-token" }] },
  ]);
});

test("platform obligations: nothing wired → empty plan with the truthful reason (no guessed rows)", () => {
  const home = tempDir("facet-ob-home-");
  const plan = buildPlatformObligationsPlan({ harness: "doubao-acp", env: {}, cwd: home, home, bridge: FAKE_BRIDGE });
  assert.equal(plan.mode, "none");
  assert.deepEqual(plan.rows, []);
  assert.deepEqual(plan.obligations.wired, []);
  assert.deepEqual(plan.obligations.skipped, [{ name: "obligations", reason: "no-role-token" }]);
});

test("platform obligations: CDP bridge and FACET_MCP_OBLIGATIONS=0 stay off (byte-equivalent switches)", () => {
  const home = tempDir("facet-ob-home-");
  const env = { FACET_ABILITY_ENDPOINTS: OBL_REGISTRY_ENV };
  const cdp = buildPlatformObligationsPlan({ harness: "doubao-acp", env, cwd: home, home, bridge: FAKE_BRIDGE, cdpBridge: true });
  assert.equal(cdp.mode, "none");
  assert.equal(cdp.reason, "cdp-bridge-no-mcp");
  assert.deepEqual(cdp.rows, []);
  const gated = buildPlatformObligationsPlan({ harness: "doubao-acp", env: { ...env, FACET_MCP_OBLIGATIONS: "0" }, cwd: home, home, bridge: FAKE_BRIDGE });
  assert.equal(gated.mode, "none");
  assert.deepEqual(gated.rows, []);
  assert.deepEqual(gated.obligations.skipped, [{ name: "obligations", reason: "disabled-by-env" }]);
});
