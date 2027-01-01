// Deterministic MCP composition fixture shared by
// `test-mcp-compose-off-snapshot.mjs` and the one-off baseline capture run
// against the pre-phase-1 commit (cell-mcp-scoped-isolation 1.6).
//
// The checked-in goldens were captured by running THIS scenario against the
// trunk that phase 1 was merged into — cc47583c5 (integrate/ship4, right before
// the cell-mcp-scope merge). They were first captured on c133d686 (the cell
// branch's own parent), which predates the MCP reconnect/startup-pin work that
// landed on trunk in between; that made the byte comparison drift for reasons
// unrelated to scope mode. Recaptured 2026-12-08 against cc47583c5:
//   scripts/fixtures/mcp-compose-off.golden.yml
//   scripts/fixtures/mcp-compose-off-tool-filter.golden.json
//
// Every input dimension the writer composes is represented:
//   mcp.json (operator layer) + DB rows (enabled/disabled, groups, cell/tenant
//   scope markers) + focus (a pack persona with mcpKeep refs) + the preset's
//   stored overlay (addMcp/removeMcp).
//
// Determinism rules: no timestamps, no repo-absolute paths (stdio entries pin
// an explicit cwd), no ambient env beyond what the test pins. Identical bytes
// on every machine and run.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const OWNER = "owner@cell.test";
export const PROFILE = "platform";
export const WORKSPACE = "/golden/workspace";
export const PACK_ID = "pack-compose-off";
export const PRESET_ID = "alpha";

export const MCP_JSON = {
  mcpServers: {
    "op-stdio": { command: "node", args: ["op.js", "--flag"], cwd: WORKSPACE },
    "op-http": { url: "https://op.example/mcp" },
  },
};

export const PACK = {
  packId: PACK_ID,
  manifest: {
    name: PACK_ID,
    skills: [],
    mcpServers: [
      { registryName: "cell-own", allowTools: ["read", "write"] },
      { registryName: "shared-db" },
    ],
    agents: [
      {
        id: PRESET_ID,
        name: "Alpha",
        persona: "compose-off fixture persona",
        resources: {
          mcpServers: ["cell-own", "shared-db"],
          mcpTools: { "cell-own": ["read"] },
        },
      },
    ],
  },
  report: {
    skills: [],
    mcpServers: [],
    agents: [{ id: PRESET_ID, name: "Alpha", status: "installed" }],
  },
};

// [name, config, requiredGroups, enabled] — insertion order is part of the
// bytes (the writer preserves it), so this list is the ordering truth.
export const DB_ROWS = [
  ["pack-baseline", { url: "https://baseline.example/mcp" }],
  ["shared-db", { url: "https://shared.example/mcp" }],
  ["cell-own", { url: "https://cell-own.example/mcp", mcpScope: "cell", ownerEmail: OWNER }],
  ["cell-other", { url: "https://cell-other.example/mcp", mcpScope: "cell", ownerEmail: "other@cell.test" }],
  ["tenant-in", { url: "https://tenant-in.example/mcp", mcpScope: "tenant" }, ["team-a"]],
  ["tenant-out", { url: "https://tenant-out.example/mcp", mcpScope: "tenant" }, ["team-b"]],
  ["overlay-add", { url: "https://overlay.example/mcp" }],
  ["disabled-db", { url: "https://disabled.example/mcp" }, null, false],
];

/** Materialize the file-layer inputs; returns the cwd fixture path. */
export function seedFiles(dirs) {
  mkdirSync(join(dirs.dshHome, "profiles", PROFILE), { recursive: true });
  writeFileSync(dirs.mcpConfig, `${JSON.stringify(MCP_JSON, null, 2)}\n`);
  const cwd = join(dirs.dshHome, "cwd");
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, "agents.json"), JSON.stringify({ agents: [], apps: [] }));
  return cwd;
}

/** Seed the DB layer + focus overlay. Call after chdir(seedFiles(...)). */
export async function seedDb() {
  const db = await import("../../db.js");
  await db.initDb();
  const extensionStore = await import("../../extension-store.js");
  const catalog = await import("../../catalog.js");
  const dshProfile = await import("../../dsh-profile.js");

  db.upsertInstalledPack({
    packId: PACK.packId,
    name: PACK.packId,
    version: 1,
    manifest: PACK.manifest,
    report: PACK.report,
  });
  for (const [name, config, requiredGroups = null, enabled = true] of DB_ROWS) {
    extensionStore.addMcpServer({ name, config, requiredGroups, enabled });
  }
  await catalog.refresh(null);
  dshProfile.writeCatalogAgentPresets(catalog.getChatAgentEntries());
  // Focus overlay: add a DB row the persona does not reference, remove one it
  // does — both directions are part of the composition output.
  db.setFocusOverlay(PRESET_ID, {
    addMcp: ["overlay-add"],
    removeMcp: ["shared-db"],
    addSkills: [],
    removeSkills: [],
  });
}

/** Run the composed write for the focused preset. */
export async function compose(dshProfile, dirs) {
  await dshProfile.writeMcpPatch({
    dirs,
    workspace: WORKSPACE,
    ownerEmail: OWNER,
    userGroups: ["team-a"],
    agentPreset: PRESET_ID,
    enrichmentEnabled: false,
  });
}

export function outputPaths(dirs) {
  const profileDir = join(dirs.dshHome, "profiles", dirs.profileName ?? PROFILE);
  return {
    patch: join(profileDir, "mcp.patch.yml"),
    toolFilter: join(profileDir, "tool-filter.json"),
  };
}
