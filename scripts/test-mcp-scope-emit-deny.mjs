#!/usr/bin/env node
// ── Closed-world writer emission (cell-mcp-scoped-isolation 3.1) ─────────────
//
// `packPersonaToolFaces()` must, under MCP_SCOPE_MODE != off, write `[]` into a
// preset's `byPreset.<id>.mcpTools` for every CONNECTED private server that the
// preset is not entitled to (entitled = shared baseline ∪ its own references
// per mcpScope/required_groups/cell). `normalizeMcpTools` reads `[]` as an empty
// Set = deny-all, so the phase-3 guard is only closed-world once this side
// emits it. Off must stay byte-identical: no injection, no empty sections.
//
//   node --test scripts/test-mcp-scope-emit-deny.mjs

import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, after } from "node:test";

const tmpRoot = mkdtempSync(path.join(tmpdir(), "mcp-scope-emit-"));
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = path.join(tmpRoot, "data");
process.env.DSH_HOME = path.join(tmpRoot, "dsh-home");
process.env.MCP_CONFIG_PATH = path.join(tmpRoot, "mcp.json");
writeFileSync(process.env.MCP_CONFIG_PATH, JSON.stringify({ mcpServers: {} }));
// catalog.js binds its local source at import; an empty fixture cwd keeps the
// repo's own agents.json out of this test.
const cwdFixture = path.join(tmpRoot, "cwd");
mkdirSync(cwdFixture, { recursive: true });
writeFileSync(path.join(cwdFixture, "agents.json"), JSON.stringify({ agents: [], apps: [] }));
process.chdir(cwdFixture);

const FILTER_PATH = path.join(process.env.DSH_HOME, "profiles", "platform", "tool-filter.json");
process.env.TOOL_FILTER_PATH = FILTER_PATH;
delete process.env.MCP_SCOPE_MODE;
delete process.env.CELL_ID;

const db = await import("../db.js");
await db.initDb();
const extensionStore = await import("../extension-store.js");
const { writeMcpPatch, writeCatalogAgentPresets } = await import("../dsh-profile.js");
const catalog = await import("../catalog.js");
const scope = await import("../dsh-profile-template/platform-tool-scope.js");

after(() => rmSync(tmpRoot, { recursive: true, force: true }));

const filterDoc = () => JSON.parse(readFileSync(FILTER_PATH, "utf8"));
const compose = async (opts = {}) => {
  await writeMcpPatch(opts);
  return filterDoc();
};

const OWNER = "owner@cell.test";
const PACK_ID = "pack-cw-emit";
// Personas: pa/pb/pc own one private server each (cell, cell, tenant); pd owns
// a private server with NO allowlist (entitled = full surface, omitted); pnone
// owns none, so scope mode must deny it every private server.
const manifest = {
  name: PACK_ID,
  mcpServers: [
    { registryName: "srv-a", allowTools: ["ta"] },
    { registryName: "srv-b", allowTools: ["tb"] },
    { registryName: "s-tenant", allowTools: ["tq"] },
    { registryName: "srv-full" },
  ],
  agents: [
    { id: "pa", name: "A", persona: "p", resources: { mcpServers: ["srv-a"], mcpTools: { "srv-a": ["ta"] } } },
    { id: "pb", name: "B", persona: "p", resources: { mcpServers: ["srv-b"], mcpTools: { "srv-b": ["tb"] } } },
    { id: "pc", name: "C", persona: "p", resources: { mcpServers: ["s-tenant"], mcpTools: { "s-tenant": ["tq"] } } },
    { id: "pd", name: "D", persona: "p", resources: { mcpServers: ["srv-full"] } },
    { id: "pnone", name: "N", persona: "p", resources: { mcpServers: [] } },
  ],
};
db.upsertInstalledPack({
  packId: PACK_ID,
  name: PACK_ID,
  version: 1,
  manifest,
  report: {
    skills: [],
    mcpServers: [],
    agents: manifest.agents.map((a) => ({ id: a.id, name: a.name, status: "installed" })),
  },
});

extensionStore.addMcpServer({ name: "srv-a", config: { url: "https://a.example/mcp", mcpScope: "cell", ownerEmail: OWNER } });
extensionStore.addMcpServer({ name: "srv-b", config: { url: "https://b.example/mcp", mcpScope: "cell", ownerEmail: OWNER } });
extensionStore.addMcpServer(
  { name: "s-tenant", config: { url: "https://t.example/mcp", mcpScope: "tenant" }, requiredGroups: ["team-a"] },
);
extensionStore.addMcpServer({ name: "srv-full", config: { url: "https://f.example/mcp", mcpScope: "cell", ownerEmail: OWNER } });
extensionStore.addMcpServer({ name: "s-shared", config: { url: "https://s.example/mcp" } });

writeCatalogAgentPresets(catalog.getChatAgentEntries());

const CALLER = { userGroups: ["team-a"], ownerEmail: OWNER };

// ── off: unchanged ───────────────────────────────────────────────────────────
test("off: no deny-all injected and empty-tool personas stay sectionless", async () => {
  delete process.env.MCP_SCOPE_MODE;
  const doc = await compose(CALLER);
  assert.ok(doc.byPreset, "sections exist for the tool-declaring personas");
  for (const [id, section] of Object.entries(doc.byPreset)) {
    for (const [srv, tools] of Object.entries(section.mcpTools)) {
      assert.ok(Array.isArray(tools) && tools.length > 0, `off keeps ${id}/${srv} as a real allowlist`);
    }
  }
  assert.deepEqual(doc.byPreset.pa.mcpTools, { "srv-a": ["ta"] });
  assert.deepEqual(doc.byPreset.pb.mcpTools, { "srv-b": ["tb"] });
  assert.deepEqual(doc.byPreset.pc.mcpTools, { "s-tenant": ["tq"] });
  assert.equal(doc.byPreset.pd, undefined, "off: a persona declaring no allowlist contributes no section");
  assert.equal(doc.byPreset.pnone, undefined, "off: a persona declaring no server contributes no section");
  // No `[]` anywhere in the serialized doc (byte-identical promise).
  assert.equal(readFileSync(FILTER_PATH, "utf8").includes("[]"), false);
});

// ── on: closed-world deny emission ───────────────────────────────────────────
test("on: each preset denies the connected private servers it does not own", async () => {
  process.env.MCP_SCOPE_MODE = "cell";
  try {
    const doc = await compose(CALLER);
    // pa owns srv-a: keeps its leaf face; denies every other private server.
    assert.deepEqual(doc.byPreset.pa.mcpTools["srv-a"], ["ta"], "entitled private keeps its allowlist");
    for (const srv of ["srv-b", "s-tenant", "srv-full"]) {
      assert.deepEqual(doc.byPreset.pa.mcpTools[srv], [], `pa denies ${srv}`);
    }
    // pb mirror.
    assert.deepEqual(doc.byPreset.pb.mcpTools["srv-b"], ["tb"]);
    for (const srv of ["srv-a", "s-tenant", "srv-full"]) assert.deepEqual(doc.byPreset.pb.mcpTools[srv], []);
    // pc owns the tenant server.
    assert.deepEqual(doc.byPreset.pc.mcpTools["s-tenant"], ["tq"]);
    for (const srv of ["srv-a", "srv-b", "srv-full"]) assert.deepEqual(doc.byPreset.pc.mcpTools[srv], []);
    // pd owns srv-full with no allowlist: omitted = full surface, but it still
    // denies every private server it does not own.
    assert.equal(Object.hasOwn(doc.byPreset.pd.mcpTools, "srv-full"), false, "entitled full-surface server is omitted");
    assert.deepEqual(doc.byPreset.pd.mcpTools, { "srv-a": [], "srv-b": [], "s-tenant": [] });
    // pnone owns nothing: every connected private server denied.
    assert.deepEqual(doc.byPreset.pnone.mcpTools, {
      "srv-a": [],
      "srv-b": [],
      "s-tenant": [],
      "srv-full": [],
    });
    // Shared baseline is NEVER written (absent = full surface).
    for (const id of ["pa", "pb", "pc", "pd", "pnone"]) {
      assert.equal(Object.hasOwn(doc.byPreset[id].mcpTools, "s-shared"), false, `${id}: shared baseline not denied`);
    }
  } finally {
    delete process.env.MCP_SCOPE_MODE;
  }
});

test("on: the emitted faces enforce through the per-preset guard", async () => {
  process.env.MCP_SCOPE_MODE = "cell";
  try {
    await compose(CALLER);
    const deny = (presetId, name) => (typeof scope.mcpToolGuardReasonFor(presetId, name) === "string" ? true : false);
    // Own private + its leaf: allowed. Another preset's private: denied.
    assert.equal(deny("pa", "mcp__srv-a__ta"), false);
    assert.equal(deny("pa", "mcp__srv-b__tb"), true);
    assert.equal(deny("pa", "mcp__s-tenant__tq"), true);
    // The tenant-owning preset reaches it; the cell-owning one does not.
    assert.equal(deny("pc", "mcp__s-tenant__tq"), false);
    // Entitled full-surface server (omitted face) and shared baseline are callable.
    assert.equal(deny("pd", "mcp__srv-full__anything"), false);
    assert.equal(deny("pa", "mcp__s-shared__anything"), false);
    // pnone owns nothing private: its private calls are denied.
    assert.equal(deny("pnone", "mcp__srv-a__ta"), true);
  } finally {
    delete process.env.MCP_SCOPE_MODE;
  }
});
