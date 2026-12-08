#!/usr/bin/env node
// ── Scoped MCP connection-set union (cell-mcp-scoped-isolation D4 / phase 2) ──
//
// One cell = one dsh child = ONE mcp patch, but many sessions. The fix this
// test pins: a scoped composition is the STABLE shared baseline ∪ the private
// servers every ACTIVE preset references, so switching one session's preset
// cannot clobber another live session's servers (the shared-cell
// last-writer-wins race).
//
//   off    → activePresets is inert; the patch is byte-identical with or
//            without it (and keeps the old subtractive focus behavior)
//   cell   → two active presets with different private refs both survive;
//            unreferenced private rows do not; baseline is never dropped
//   budget → private over the hard limit is pruned deterministically while
//            the shared baseline stays whole
//
//   node --test scripts/test-mcp-scope-compose-union.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, after } from "node:test";
import yaml from "js-yaml";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-scope-union-"));
process.env.DB_PATH = path.join(TMP, "platform.db");
process.env.PLATFORM_DATA_DIR = path.join(TMP, "data");
process.env.DSH_HOME = path.join(TMP, "dsh");
process.env.MCP_CONFIG_PATH = path.join(TMP, "mcp.json");
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });
// Operator layer (always baseline).
fs.writeFileSync(
  process.env.MCP_CONFIG_PATH,
  JSON.stringify({ mcpServers: { "op-base": { command: "node", args: ["-e", ""] } } }),
);
// catalog.js binds agents.json at import — must never read the repo's own.
const CWD = path.join(TMP, "cwd");
fs.mkdirSync(CWD, { recursive: true });
fs.writeFileSync(path.join(CWD, "agents.json"), JSON.stringify({ agents: [], apps: [] }));
process.chdir(CWD);
delete process.env.MCP_SCOPE_MODE;
delete process.env.CELL_ID;
delete process.env.CELL_MCP_BUDGET;
delete process.env.CELL_MCP_HARD_LIMIT;

after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const db = await import("../db.js");
await db.initDb();
const catalog = await import("../catalog.js");
const extensionStore = await import("../extension-store.js");
const { writeMcpPatch, writeCatalogAgentPresets, streamingPresetIdsOf } = await import("../dsh-profile.js");

const OWNER = "owner@cell.test";
const PATCH = path.join(process.env.DSH_HOME, "profiles", "platform", "mcp.patch.yml");
const patchNames = () => {
  const doc = yaml.load(fs.readFileSync(PATCH, "utf8"));
  return doc.flatMap((row) => row.insert ?? []).map((e) => e.config.serverName).sort();
};
const compose = (opts = {}) =>
  writeMcpPatch({ ownerEmail: OWNER, userGroups: null, ...opts });

// ── Fixture: two packs, each persona referencing its OWN private server ─────
const pack = (id, mcpName, agentId) => ({
  manifest: {
    name: id,
    skills: [],
    mcpServers: [{ registryName: mcpName }],
    agents: [{ id: agentId, name: agentId, persona: "p", resources: { mcpServers: [mcpName] } }],
  },
  report: {
    skills: [],
    mcpServers: [{ name: mcpName, status: "installed" }],
    agents: [{ id: agentId, name: agentId, status: "installed" }],
  },
});
for (const p of [["pack-a", "priv-a", "alpha"], ["pack-b", "priv-b", "beta"], ["pack-c", "priv-c", "gamma"]]) {
  const [id, mcpName, agentId] = p;
  const { manifest, report } = pack(id, mcpName, agentId);
  db.upsertInstalledPack({ packId: id, name: id, version: 1, manifest, report });
}
await catalog.refresh(null);
writeCatalogAgentPresets([
  { type: "agent-remote", mode: "chat", id: "alpha", name: "alpha", description: "seed" },
  { type: "agent-remote", mode: "chat", id: "beta", name: "beta", description: "seed" },
  { type: "agent-remote", mode: "chat", id: "gamma", name: "gamma", description: "seed" },
]);

// Shared baseline row (absent scope) + two cell-private rows + a private row
// NO active preset references (must not appear).
for (const [name, config] of [
  ["shared-base", { url: "https://shared.example/mcp" }],
  ["priv-a", { url: "https://a.example/mcp", mcpScope: "cell", ownerEmail: OWNER }],
  ["priv-b", { url: "https://b.example/mcp", mcpScope: "cell", ownerEmail: OWNER }],
  ["priv-unused", { url: "https://u.example/mcp", mcpScope: "cell", ownerEmail: OWNER }],
]) {
  extensionStore.addMcpServer({ name, config });
}

test("off: activePresets is inert — composition byte-identical", async () => {
  delete process.env.MCP_SCOPE_MODE;
  await compose({ agentPreset: "alpha" });
  const withoutOption = fs.readFileSync(PATCH);
  await compose({ agentPreset: "alpha", activePresets: ["alpha", "beta"], streamingPresets: ["beta"] });
  const withOption = fs.readFileSync(PATCH);
  assert.deepEqual(withOption, withoutOption, "off patch bytes must not change when activePresets/streamingPresets are passed");
  // Old subtractive focus still applies off: beta's ref is dropped.
  const names = patchNames();
  assert.ok(names.includes("priv-a"), "off keeps the focused preset's ref");
  assert.equal(names.includes("priv-b"), false, "off keeps the pre-change focus behavior");
});

test("on: union keeps BOTH active presets' private servers (no clobbering)", async () => {
  process.env.MCP_SCOPE_MODE = "cell";
  await compose({ agentPreset: "alpha", activePresets: ["alpha", "beta"] });
  const names = patchNames();
  assert.ok(names.includes("op-base"), "mcp.json operator layer is baseline");
  assert.ok(names.includes("shared-base"), "shared-scope server is baseline");
  assert.ok(names.includes("priv-a"), "active preset alpha's private server is unioned");
  assert.ok(names.includes("priv-b"), "active preset beta's private server is unioned (same patch, no clobber)");
  assert.equal(names.includes("priv-unused"), false, "private server no active preset references is not mounted");
});

test("on: a private server no active preset references is not mounted", async () => {
  process.env.MCP_SCOPE_MODE = "cell";
  await compose({ agentPreset: "alpha", activePresets: [] });
  const names = patchNames();
  assert.ok(names.includes("priv-a"), "the default preset's private server is mounted");
  assert.equal(names.includes("priv-b"), false, "an inactive preset's private server stays out of the patch");
  assert.ok(names.includes("shared-base"), "baseline is always present");
});

test("on: a preset switch does not drop the other session's server", async () => {
  process.env.MCP_SCOPE_MODE = "cell";
  // alpha is now the deployment default; beta is still a live parked session.
  await compose({ agentPreset: "alpha", activePresets: ["beta"] });
  const names = patchNames();
  assert.ok(names.includes("priv-a"), "default preset's private server stays");
  assert.ok(names.includes("priv-b"), "the other live session's private server stays across the switch");
  assert.ok(names.includes("shared-base"), "baseline never dropped by focus");
});

test("on: budget overflow prunes private only, never baseline", async () => {
  process.env.MCP_SCOPE_MODE = "cell";
  // 31 private rows, all entitled to this cell; full mode ("standard") is
  // entitled to the whole private surface.
  for (let i = 0; i < 31; i++) {
    const name = `bulk-${String(i).padStart(2, "0")}`;
    extensionStore.addMcpServer({ name, config: { url: `https://${name}.example/mcp`, mcpScope: "cell", ownerEmail: OWNER } });
  }
  await compose({ agentPreset: "standard", activePresets: [] });
  const names = patchNames();
  const bulk = names.filter((n) => n.startsWith("bulk-"));
  assert.equal(bulk.length, 30, "private set is pruned to the hard limit 30");
  assert.equal(bulk.includes("bulk-30"), false, "the lowest-priority private server (name order) is dropped");
  assert.ok(bulk.includes("bulk-00"), "the rest of the private set survives");
  assert.ok(names.includes("shared-base"), "shared baseline survives pruning");
  assert.ok(names.includes("op-base"), "operator baseline survives pruning");
});

test("on: streaming presets come from the runtime's existing turn state", () => {
  // ctx.streamingSessions() is derived from ctx.turnStateBySession (context.js),
  // and bridge.preparedPreset(sid) is the session→preset map. No new tracker.
  const sessions = new Map([
    ["s-live", "beta"],
    ["s-idle", "gamma"],
  ]);
  const ctx = {
    currentPreset: "alpha",
    streamingSessions: () => ["s-live"],
    dshBridge: { preparedPreset: (sid) => sessions.get(sid) ?? null },
  };
  assert.deepEqual(streamingPresetIdsOf(ctx), ["beta"]);
  assert.deepEqual(streamingPresetIdsOf({}), [], "no turn state ⇒ no streaming preset");
});

test("on: hard-limit overflow drops the other active session, not the streaming one", async () => {
  process.env.MCP_SCOPE_MODE = "cell";
  process.env.CELL_MCP_SOFT_LIMIT = "1";
  process.env.CELL_MCP_HARD_LIMIT = "2";
  try {
    await compose({ agentPreset: "alpha", activePresets: ["alpha", "beta", "gamma"], streamingPresets: ["beta"] });
    const names = patchNames();
    assert.ok(names.includes("priv-b"), "streaming session beta's private server survives");
    assert.ok(names.includes("priv-a"), "default preset's private server outranks other active sessions");
    assert.equal(names.includes("priv-c"), false, "non-streaming other session is the one dropped");
    assert.ok(names.includes("shared-base"), "shared baseline never pruned");
  } finally {
    delete process.env.CELL_MCP_SOFT_LIMIT;
    delete process.env.CELL_MCP_HARD_LIMIT;
  }
});

test("on: a streaming session's private server outranks the default preset", async () => {
  process.env.MCP_SCOPE_MODE = "cell";
  process.env.CELL_MCP_SOFT_LIMIT = "1";
  process.env.CELL_MCP_HARD_LIMIT = "1";
  try {
    await compose({ agentPreset: "alpha", activePresets: ["alpha", "beta"], streamingPresets: ["beta"] });
    const names = patchNames();
    assert.ok(names.includes("priv-b"), "streaming beta kept at hard limit 1");
    assert.equal(names.includes("priv-a"), false, "default preset drops before a streaming session");
    assert.ok(names.includes("op-base"), "operator baseline is never a candidate");
  } finally {
    delete process.env.CELL_MCP_SOFT_LIMIT;
    delete process.env.CELL_MCP_HARD_LIMIT;
  }
});

// fix-tool-scope-empty-face-fallback (over-deny regression): a persona that
// declares ONLY shared-baseline servers narrows no tools, but that must not
// become "deny every MCP server". The writer records the callable servers in
// `fullSurfaceServers`; the reader's closed face allows exactly those.
test("on: a shared-only persona keeps shared callable and denies private", async () => {
  process.env.MCP_SCOPE_MODE = "cell";
  // An earlier test added 31 cell-private bulk rows; drop them so this
  // persona's mounted set is the shared baseline only (the present-empty case).
  for (const row of extensionStore.listMcpServers()) {
    if (String(row.name).startsWith("bulk-")) extensionStore.removeMcpServer(row.name);
  }
  // A custom preset that references only the shared baseline: no tool
  // allowlists, so its face is present-but-empty — the over-deny regression.
  const preset = db.createUserPreset({ name: "shared-only", persona: "p", mcpServers: ["shared-base"] });
  const presetId = preset.id;
  await catalog.refresh(null);
  writeCatalogAgentPresets(catalog.getChatAgentEntries());
  await compose({ agentPreset: presetId, activePresets: [presetId] });
  const filterPath = path.join(process.env.DSH_HOME, "profiles", "platform", "tool-filter.json");
  const doc = JSON.parse(fs.readFileSync(filterPath, "utf8"));
  const faceId = presetId.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
  const section = doc.byPreset[faceId];
  assert.deepEqual(section.mcpTools, {}, "nothing declared ⇒ present-empty face");
  assert.ok(section.fullSurfaceServers.includes("shared-base"), "shared baseline recorded as callable");

  process.env.TOOL_FILTER_PATH = filterPath;
  const bridge = await import(`../dsh-profile-template/platform-tool-scope.js?shared-only=${Date.now()}`);
  // Bridge behavior: shared is callable (spec: shared is always callable).
  assert.equal(bridge.mcpToolGuardReasonFor(faceId, "mcp__shared-base__any_leaf"), undefined);
  // A private server outside the shared/own set is denied.
  assert.match(bridge.mcpToolGuardReasonFor(faceId, "mcp__priv-a__a"), /tool allowlist/);
  // The roster restrict hides the private tool but keeps the shared one.
  let restricted = null;
  bridge.applyMcpToolRestrict({
    tools: {
      schemas: () => [{ name: "mcp__shared-base__any_leaf" }, { name: "mcp__priv-a__a" }, { name: "bash" }],
      restrict: (opts) => { restricted = opts; },
    },
  }, faceId);
  assert.deepEqual(restricted?.deny, ["mcp__priv-a__a"]);
  delete process.env.TOOL_FILTER_PATH;
});

test("on: budget tiers keep the default preset's private set over another active preset", async () => {
  process.env.MCP_SCOPE_MODE = "cell";
  // Fixture isolation (merge 2026-12-08): the shared-only test above removes the
  // bulk-* rows on purpose, so this test re-adds them instead of relying on
  // cross-test state.
  for (let i = 0; i < 31; i++) {
    const name = `bulk-${String(i).padStart(2, "0")}`;
    if (!extensionStore.listMcpServers().some((row) => row.name === name)) {
      extensionStore.addMcpServer({ name, config: { url: `https://${name}.example/mcp`, mcpScope: "cell", ownerEmail: OWNER } });
    }
  }
  // Full mode ("standard") is entitled to the whole private surface
  // (priv-a, priv-b, priv-unused, bulk-00..30 = 34), beta references priv-b.
  // The hard limit (30) must drop the tier-1 server first, then names.
  await compose({ agentPreset: "standard", activePresets: ["beta"] });
  let names = patchNames();
  assert.equal(names.includes("priv-b"), false, "tier 1 (other active preset) is pruned before tier 2 (default)");
  assert.equal(names.includes("bulk-30"), false, "name order breaks the equal-tier tie from the tail");
  assert.equal(names.includes("bulk-29"), true, "the first 30 default-tier names survive");
  assert.equal(names.includes("priv-a"), false, "the tail names of the default tier drop after the limit");
  assert.ok(names.includes("bulk-00"), "the default preset's private set survives");

  // An explicit streaming tier (presetPriorities beta=3) outranks the default
  // preset: beta's server now survives and two more default-tier names drop.
  await compose({ agentPreset: "standard", activePresets: ["beta"], presetPriorities: { beta: 3 } });
  names = patchNames();
  assert.ok(names.includes("priv-b"), "a streaming session's private server is pruned last");
  assert.equal(names.includes("bulk-30"), false);
  assert.equal(names.includes("bulk-29"), false);
  assert.equal(names.includes("bulk-28"), true, "one default-tier name survives the extra streaming slot");
  assert.ok(names.includes("bulk-00"));
});
