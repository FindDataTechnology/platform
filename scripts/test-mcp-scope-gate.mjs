#!/usr/bin/env node
// ── MCP scoped isolation (cell-mcp-scoped-isolation, phase 1) ────────────────
//
// Proves the configurable MCP scope axis: MCP_SCOPE_MODE ∈ {off|cell|tenant}
// with OFF as the byte-identical default, and a per-server `mcpScope`
// (extension_configs.config_json; absent = shared) as the sibling of the
// requiredGroups runtime gate.
//
//   off    → same server set as before (regression)
//   tenant → kept only when the caller's groups intersect required_groups
//   cell   → kept only for the owning cell (cellId / owner email)
//   absent → shared, always kept
//
//   node scripts/test-mcp-scope-gate.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { after } from "node:test";
import yaml from "js-yaml";

// Env before any module import (paths/env resolve at module load).
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-scope-"));
process.env.DB_PATH = path.join(TMP, "platform.db");
process.env.PLATFORM_DATA_DIR = TMP;
process.env.DSH_HOME = path.join(TMP, "dsh");
process.env.MCP_CONFIG_PATH = path.join(TMP, "mcp.json");
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });
fs.writeFileSync(process.env.MCP_CONFIG_PATH, JSON.stringify({ mcpServers: {} }));
process.chdir(TMP);
delete process.env.MCP_SCOPE_MODE;
delete process.env.CELL_ID;

after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const db = await import("../db.js");
const extensionStore = await import("../extension-store.js");
const { writeMcpPatch } = await import("../dsh-profile.js");

await db.initDb();
assert.equal(db.isDbReady(), true);

async function patchNames(userGroups, { ownerEmail = null } = {}) {
  const p = await writeMcpPatch({ userGroups, ownerEmail });
  const doc = yaml.load(fs.readFileSync(p, "utf8"));
  return doc[0].insert.map((e) => e.config.serverName);
}

// Capture structured scope warnings emitted synchronously by composition.
const SCOPE_TAG = "[mcp-scope] ";
function scopeEvents(lines) {
  return lines
    .filter((l) => l.startsWith(SCOPE_TAG))
    .map((l) => JSON.parse(l.slice(SCOPE_TAG.length)));
}

async function patchWithWarnings(userGroups, opts) {
  const orig = console.warn;
  const lines = [];
  console.warn = (...a) => { lines.push(a.join(" ")); };
  try {
    return { names: await patchNames(userGroups, opts), lines };
  } finally {
    console.warn = orig;
  }
}

// Seed the full matrix once: shared, a group-gated tenant row, a cell row.
extensionStore.addMcpServer({ name: "s-shared", config: { url: "https://s.example/mcp" } });
extensionStore.addMcpServer({
  name: "s-tenant",
  config: { url: "https://t.example/mcp", mcpScope: "tenant" },
  requiredGroups: ["team-a"],
});
extensionStore.addMcpServer({
  name: "s-tenant-ungated",
  config: { url: "https://tu.example/mcp", mcpScope: "tenant" },
});
extensionStore.addMcpServer({
  name: "s-cell",
  config: { url: "https://c.example/mcp", mcpScope: "cell", cellId: "cell-a" },
});
extensionStore.addMcpServer({
  name: "s-cell-owner",
  config: { url: "https://co.example/mcp", mcpScope: "cell", ownerEmail: "owner@cell.test" },
});
extensionStore.addMcpServer({ name: "s-absent", config: { url: "https://a.example/mcp" } });
extensionStore.addMcpServer({
  name: "s-invalid",
  config: { url: "https://g.example/mcp", mcpScope: "group" },
});

test("off (default) keeps every server — byte-identical regression", async () => {
  // Groups that satisfy the PRE-EXISTING requiredGroups gate; off must then
  // apply no scope filter at all (cell rows from other cells still visible).
  const names = await patchNames(["team-a"], { ownerEmail: "other@cell.test" });
  for (const n of ["s-shared", "s-tenant", "s-tenant-ungated", "s-cell", "s-cell-owner", "s-absent", "s-invalid"]) {
    assert.ok(names.includes(n), `off keeps ${n}`);
  }
});

test("tenant mode: gate on required_groups intersection", async () => {
  process.env.MCP_SCOPE_MODE = "tenant";
  const member = await patchNames(["team-a"]);
  assert.ok(member.includes("s-tenant"), "intersecting group keeps tenant row");
  assert.ok(member.includes("s-shared"), "shared always kept");
  assert.ok(member.includes("s-absent"), "absent mcpScope defaults shared");
  assert.ok(member.includes("s-tenant-ungated") === false, "tenant row with no groups is fail-closed");
  assert.ok(member.includes("s-cell") === false, "cell row not kept by tenant caller");

  const stranger = await patchNames(["team-b"]);
  assert.equal(stranger.includes("s-tenant"), false, "non-intersecting group drops tenant row");
  assert.ok(stranger.includes("s-shared"), "shared still kept for stranger");

  const machine = await patchNames(null);
  assert.ok(machine.includes("s-tenant"), "auth off (no identity) keeps tenant row — base-gate parity");
});

test("cell mode: kept only for the owning cell", async () => {
  process.env.MCP_SCOPE_MODE = "cell";
  delete process.env.CELL_ID;

  // Owner email axis.
  const owner = await patchNames([], { ownerEmail: "owner@cell.test" });
  assert.ok(owner.includes("s-cell-owner"), "owner email matches its cell row");
  assert.ok(owner.includes("s-shared"), "shared always kept");

  const other = await patchNames([], { ownerEmail: "other@cell.test" });
  assert.equal(other.includes("s-cell-owner"), false, "different owner drops cell row");
  assert.equal(other.includes("s-cell"), false, "cellId row unseen without matching CELL_ID");

  // Cell-id axis.
  process.env.CELL_ID = "cell-a";
  assert.ok((await patchNames([])).includes("s-cell"), "matching CELL_ID keeps its row");
  process.env.CELL_ID = "cell-b";
  assert.equal((await patchNames([])).includes("s-cell"), false, "other CELL_ID drops it");

  delete process.env.CELL_ID;
});

test("absent mcpScope is shared even under a strict mode", async () => {
  process.env.MCP_SCOPE_MODE = "cell";
  const names = await patchNames([], { ownerEmail: "nobody@cell.test" });
  assert.ok(names.includes("s-absent"), "absent defaults shared");
  assert.ok(names.includes("s-shared"), "explicit shared kept");
});

test("invalid mcpScope warns and fails safe as shared", async () => {
  process.env.MCP_SCOPE_MODE = "tenant";
  const { names, lines } = await patchWithWarnings(["team-a"], { ownerEmail: "other@cell.test" });
  assert.ok(names.includes("s-invalid"), "unknown scope is shared — not widened to cell/tenant");
  const ev = scopeEvents(lines).find((e) => e.server === "s-invalid");
  assert.ok(ev, "invalid scope emits a structured warning");
  assert.equal(ev.code, "invalid_mcp_scope");
  assert.equal(ev.mcpScope, "group");
});

test("tenant without required_groups warns and stays fail-closed", async () => {
  process.env.MCP_SCOPE_MODE = "tenant";
  const { names, lines } = await patchWithWarnings(["team-a"]);
  assert.equal(names.includes("s-tenant-ungated"), false, "incomplete tenant row is dropped");
  const ev = scopeEvents(lines).find((e) => e.server === "s-tenant-ungated");
  assert.ok(ev, "incomplete tenant emits a structured warning");
  assert.equal(ev.code, "tenant_without_groups");
});

test("valid declarations emit no scope warning", async () => {
  process.env.MCP_SCOPE_MODE = "tenant";
  const { lines } = await patchWithWarnings(["team-a"]);
  const servers = scopeEvents(lines).map((e) => e.server);
  for (const n of ["s-shared", "s-tenant", "s-absent"]) {
    assert.equal(servers.includes(n), false, `valid ${n} warns nothing`);
  }
});

test("off emits no scope warning", async () => {
  delete process.env.MCP_SCOPE_MODE;
  const { names, lines } = await patchWithWarnings(["team-a"], { ownerEmail: "other@cell.test" });
  assert.ok(names.includes("s-invalid"), "off keeps the invalid row without filtering");
  assert.deepEqual(scopeEvents(lines), [], "off emits no structured scope warnings");
});
