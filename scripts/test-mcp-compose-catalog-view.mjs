#!/usr/bin/env node
// ── Cold compose: one merged catalog view per composition ───────────────────
//
// packPersonaToolFaces and the scoped union derive EVERY preset's face; each
// deriveScope used to re-merge registry + installed packs + user presets.
// A 139-preset cell paid 282 merges per compose (~14s of the cold wake).
// These tests pin the merge count AND that repeated compositions still emit
// the same patch/tool-filter bytes.
//
//   node --test scripts/test-mcp-compose-catalog-view.mjs

import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
const TMP = mkdtempSync(join(tmpdir(), "mcp-compose-catalog-view-"));
const HOME = join(TMP, "home");
const CWD = join(TMP, "cwd");
const N_PRESETS = 139;
mkdirSync(join(HOME, "profiles", "platform"), { recursive: true });
mkdirSync(CWD, { recursive: true });
writeFileSync(join(CWD, "agents.json"), JSON.stringify({ agents: [], apps: [] }));
const servers = Object.fromEntries(
  Array.from({ length: 39 }, (_, i) => {
    const name = `srv-${String(i).padStart(2, "0")}`;
    return [name, { command: "node", args: ["-e", ""], cwd: CWD }];
  }),
);
writeFileSync(join(HOME, "mcp.json"), JSON.stringify({ mcpServers: servers }));
writeFileSync(
  join(HOME, ".agent-presets.defs.json"),
  JSON.stringify(
    Array.from({ length: N_PRESETS }, (_, i) => {
      const id = `preset-${String(i).padStart(3, "0")}`;
      return { id, entryId: id, name: id, order: i, persona: "probe" };
    }),
  ),
);
process.env.DB_PATH = join(TMP, "platform.db");
process.env.PLATFORM_DATA_DIR = join(TMP, "data");
process.env.DSH_HOME = HOME;
process.env.MCP_CONFIG_PATH = join(HOME, "mcp.json");
process.env.MCP_SCOPE_MODE = "cell";
delete process.env.MCP_SATELLITE_HOST_URL;
process.chdir(CWD);

const db = await import("../db.js");
await db.initDb();
for (let i = 0; i < N_PRESETS; i++) {
  const id = `preset-${String(i).padStart(3, "0")}`;
  db.createUserPreset({ id, name: id, persona: "probe", mcpServers: ["srv-00"] });
}
const catalog = await import("../catalog.js");
const { writeMcpPatch } = await import("../dsh-profile.js");
const PATCH = join(HOME, "profiles", "platform", "mcp.patch.yml");
const FILTER = join(HOME, "profiles", "platform", "tool-filter.json");
const compose = () => writeMcpPatch({
  dirs: { dshHome: HOME, profileName: "platform" },
  ownerEmail: "probe@cell.test",
  userGroups: null,
  agentPreset: "preset-000",
  activePresets: ["preset-001", "preset-002"],
  workspace: CWD,
  returnEntries: true,
});
after(() => rmSync(TMP, { recursive: true, force: true }));

test("a 139-preset compose merges the catalog once, not once per derivation", async () => {
  await compose(); // warm imports / first-write cost
  const before = catalog.catalogMergeCount();
  const out = await compose();
  const merges = catalog.catalogMergeCount() - before;
  assert.ok(merges <= 2, `expected one merged catalog view per compose, got ${merges}`);
  assert.equal(out.entries.length, 39, "all 39 servers still compose");
});

test("every preset keeps its tool face and two compositions emit identical bytes", async () => {
  await compose();
  const first = [readFileSync(PATCH), readFileSync(FILTER)];
  const faces = JSON.parse(first[1].toString()).byPreset;
  assert.equal(Object.keys(faces ?? {}).length, N_PRESETS, "all 139 preset faces remain");
  await compose();
  const second = [readFileSync(PATCH), readFileSync(FILTER)];
  assert.deepEqual(second, first, "repeated compositions changed the patch or tool filter");
});
