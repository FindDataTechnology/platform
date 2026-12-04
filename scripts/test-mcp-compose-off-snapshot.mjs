#!/usr/bin/env node
// ── MCP compose OFF snapshot (cell-mcp-scoped-isolation, task 1.6) ────────────
//
// Stronger than the set-equality regression in test-mcp-scope-gate.mjs: with
// MCP_SCOPE_MODE unset / "off" / an unknown literal, the FULL composition —
// mcp.json baseline + DB rows (varied mcpScope / requiredGroups) + a focused
// pack preset + a stored overlay add/remove — must emit the SAME BYTES as the
// checked-in golden captured from the default-off writer.
//
//   node --test scripts/test-mcp-compose-off-snapshot.mjs
//   MCP_SNAPSHOT_UPDATE=1 node --test scripts/test-mcp-compose-off-snapshot.mjs

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const GOLDEN = join(REPO_ROOT, "scripts", "fixtures", "mcp-compose-off-snapshot.golden.json");
const UPDATE = process.env.MCP_SNAPSHOT_UPDATE === "1";

// Env before any module import (paths/env resolve at module load). Pin the
// knobs that otherwise leak into the patch bytes from a developer's shell.
const tmpRoot = mkdtempSync(join(tmpdir(), "mcp-compose-snapshot-"));
process.env.DB_PATH = join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = join(tmpRoot, "data");
process.env.DSH_HOME = join(tmpRoot, "dsh-home");
process.env.MCP_CONFIG_PATH = join(tmpRoot, "mcp.json");
process.env.MCP_STARTUP_TIMEOUT_MS = "3000";
process.env.MCP_REMOTE_STARTUP_TIMEOUT_MS = "2500";
for (const k of ["MCP_STARTUP_CORE", "MCP_SATELLITE_HOST_URL", "DSH_PROFILE", "CELL_ID", "MCP_SCOPE_MODE"]) {
  delete process.env[k];
}
// The code default for full-mode scope is now ON; this snapshot pins the
// pre-union composition, so it must opt out explicitly.
process.env.FULL_MODE_TOOL_SCOPE = "off";
// catalog.js binds its file at import; the repo's own agents.json must never
// be read here (established test trick).
const cwdFixture = join(tmpRoot, "cwd");
mkdirSync(cwdFixture, { recursive: true });
writeFileSync(join(cwdFixture, "agents.json"), JSON.stringify({ agents: [], apps: [] }));
// Operator layer: two baseline names, one shadowed by a DB row, one removed
// by the overlay below.
writeFileSync(
  process.env.MCP_CONFIG_PATH,
  JSON.stringify({
    mcpServers: {
      "op-base": { url: "https://op-base.example/mcp" },
      "op-remove": { url: "https://op-remove.example/mcp" },
    },
  }),
);
process.chdir(cwdFixture);

const db = await import("../db.js");
await db.initDb();
const extensionStore = await import("../extension-store.js");
const { writeMcpPatch, writeCatalogAgentPresets } = await import("../dsh-profile.js");
const catalog = await import("../catalog.js");

const PACK_ID = "snap-pack";
const PRESET = "snap-alpha";
const url = (name) => `https://${name}.example/mcp`;

// DB rows: shared / tenant / cell / unknown scope, gated and disabled rows.
// name → [config, extra]; `op-base` shadows the mcp.json baseline with a
// requiredGroups gate that the composing identity (team-a) satisfies.
for (const [name, config, extra] of [
  ["op-base", { url: url("op-base-db"), mcpScope: "shared" }, { requiredGroups: ["team-a"] }],
  ["op-remove", { url: url("op-remove") }, {}],
  ["pack-ref", { url: url("pack-ref"), mcpScope: "shared" }, {}],
  ["tenant-private", { url: url("tenant-private"), mcpScope: "tenant" }, {}],
  ["cell-private", { url: url("cell-private"), mcpScope: "cell", cellId: "snap-cell" }, {}],
  ["unknown-scope", { url: url("unknown-scope"), mcpScope: "group" }, {}],
  ["gated-out", { url: url("gated-out") }, { requiredGroups: ["team-b"] }],
  ["disabled", { url: url("disabled") }, { enabled: false }],
]) {
  extensionStore.addMcpServer({
    name,
    config,
    enabled: extra.enabled ?? true,
    requiredGroups: extra.requiredGroups ?? null,
  });
}

db.upsertInstalledPack({
  packId: PACK_ID,
  name: "快照测试包",
  version: 1,
  manifest: {
    name: "快照测试包",
    mcpServers: [{ registryName: "pack-ref", allowTools: ["ref_read", "ref_write"] }],
    agents: [{
      id: PRESET,
      name: "快照角色",
      persona: "p",
      resources: { mcpServers: ["pack-ref"], mcpTools: { "pack-ref": ["ref_read"] } },
    }],
  },
  report: { agents: [{ id: PRESET, name: "快照角色", status: "installed" }] },
});
writeCatalogAgentPresets([{ type: "agent-remote", mode: "chat", id: PRESET, name: PRESET, description: "seed" }]);
await catalog.refresh(null);

// Focused preset with a stored diff: three additions (including the private
// and unknown-scope rows) and one baseline removal.
db.setFocusOverlay(PRESET, {
  addMcp: ["tenant-private", "cell-private", "unknown-scope", "gated-out"],
  removeMcp: ["op-remove"],
  addSkills: [],
  removeSkills: [],
});

const PROFILE = join(process.env.DSH_HOME, "profiles", "platform");
const PATCH = join(PROFILE, "mcp.patch.yml");
const FILTER = join(PROFILE, "tool-filter.json");
const snapshot = async () => {
  await writeMcpPatch({ agentPreset: PRESET, userGroups: ["team-a"], ownerEmail: null });
  return { mcpPatch: readFileSync(PATCH, "utf8"), toolFilter: readFileSync(FILTER, "utf8") };
};

after(() => rmSync(tmpRoot, { recursive: true, force: true }));

test("golden fixture is present and shaped", async () => {
  if (UPDATE) {
    delete process.env.MCP_SCOPE_MODE;
    mkdirSync(dirname(GOLDEN), { recursive: true });
    writeFileSync(GOLDEN, JSON.stringify(await snapshot(), null, 2) + "\n");
    return;
  }
  assert.ok(existsSync(GOLDEN), `${GOLDEN} missing — regenerate with MCP_SNAPSHOT_UPDATE=1`);
  const golden = JSON.parse(readFileSync(GOLDEN, "utf8"));
  assert.equal(typeof golden.mcpPatch, "string", "golden.mcpPatch is the exact patch bytes");
  assert.equal(typeof golden.toolFilter, "string", "golden.toolFilter is the exact filter bytes");
  assert.ok(golden.mcpPatch.includes("tenant-private"), "golden actually exercises the overlay add");
  assert.ok(!golden.mcpPatch.includes("op-remove"), "golden actually exercises the overlay remove");
  assert.ok(!golden.mcpPatch.includes("gated-out"), "golden exercises the requiredGroups gate");
  assert.ok(golden.toolFilter.includes('"byPreset"'), "golden carries the focused preset's tool face");
});

test("unset / off / unknown mode emit byte-identical patch + filter", async () => {
  assert.ok(existsSync(GOLDEN), "run the golden test first");
  const golden = JSON.parse(readFileSync(GOLDEN, "utf8"));
  for (const mode of [undefined, "off", "bogus-mode", "OFF"]) {
    if (mode === undefined) delete process.env.MCP_SCOPE_MODE;
    else process.env.MCP_SCOPE_MODE = mode;
    const actual = await snapshot();
    const label = `MCP_SCOPE_MODE=${mode ?? "(unset)"}`;
    assert.equal(actual.mcpPatch, golden.mcpPatch, `mcp.patch.yml drifted under ${label}`);
    assert.equal(actual.toolFilter, golden.toolFilter, `tool-filter.json drifted under ${label}`);
  }
});

test("red proof: tenant mode changes the composition", async () => {
  assert.ok(existsSync(GOLDEN), "run the golden test first");
  const golden = JSON.parse(readFileSync(GOLDEN, "utf8"));
  process.env.MCP_SCOPE_MODE = "tenant";
  try {
    const actual = await snapshot();
    assert.notEqual(actual.mcpPatch, golden.mcpPatch, "tenant mode must move the patch bytes");
    assert.ok(!actual.mcpPatch.includes("tenant-private"), "tenant row without groups is fail-closed under tenant mode");
    assert.ok(!actual.mcpPatch.includes("cell-private"), "cell row is not for a tenant caller");
  } finally {
    delete process.env.MCP_SCOPE_MODE;
  }
});
