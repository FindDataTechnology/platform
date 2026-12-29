import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { validatePackManifest } from "../lib/pack-manifest.js";
import {
  DOMAIN_SOLUTION_MCP_PACK_IDS,
  REPO_ROOT,
  refreshDomainSolutionMcpPacks,
} from "./domain-mcp-pack.js";
import { buildSkillReadiness } from "./skill-readiness.js";

function readPack(id) {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "packs", id, "manifest.json"), "utf8"));
}

function installedPacks() {
  return DOMAIN_SOLUTION_MCP_PACK_IDS.map((id) => {
    const manifest = readPack(id);
    return { packId: id, packName: manifest.name, manifest };
  });
}

function fakeDb() {
  const rows = new Map();
  const prefs = new Map();
  const calls = [];
  return {
    rows,
    calls,
    isDbReady: () => true,
    getPreference: (k) => prefs.get(k),
    getInstalledPack: (id) => rows.get(id) ?? null,
    upsertInstalledPack: (row) => {
      calls.push(row);
      rows.set(row.packId, { ...(rows.get(row.packId) ?? {}), ...row });
      return rows.get(row.packId);
    },
  };
}

test("domain MCP declaration packs are valid and each stays within the 6-ref manifest cap", () => {
  assert.equal(DOMAIN_SOLUTION_MCP_PACK_IDS.length, 5);
  for (const id of DOMAIN_SOLUTION_MCP_PACK_IDS) {
    const manifest = readPack(id);
    assert.deepEqual(validatePackManifest(manifest), [], `${id} manifest must validate`);
    assert.ok(manifest.mcpServers.length > 0 && manifest.mcpServers.length <= 6);
    assert.equal(manifest.id, id);
  }
});

test("bundled declarations cover every skills-catalog MCP dependency", () => {
  const catalog = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "objects", "skills-catalog.json"), "utf8"));
  const res = buildSkillReadiness(catalog.skills, installedPacks());
  assert.equal(res.summary.skills, catalog.skills.length);
  // batch 2 (2026-12-30) added 7 versioned-ability skills with no MCP dependency: 88→95, none 29→36; ready stays 59.
  assert.equal(res.summary.skills, 95);
  assert.equal(res.summary.ready, 59);
  assert.equal(res.summary.partial, 0);
  assert.equal(res.summary.missing, 0);
  assert.equal(res.summary.none, 36);
  assert.equal(res.summary.requiredServers, 14);
  assert.equal(res.summary.installedServers, 14);
  assert.deepEqual(res.summary.missingServerList, []);
  const core = res.bySkill.get("facet-core");
  assert.equal(core.status, "ready", "first-party facet-core MCP is injected by facet sessions, not an installed pack");
  const troubled = [...res.bySkill.entries()].filter(([, r]) => r.status === "partial" || r.status === "missing");
  assert.deepEqual(troubled, [], "no skill may be partial or miss a server without updating the declaration packs");
  const erp = res.bySkill.get("erp-order-to-cash-discipline");
  assert.equal(erp.status, "ready");
  const vertical = erp.servers.find((s) => s.server === "fd-erp-vertical-api");
  assert.equal(vertical.allowedToolCount, 9, "fd-erp-vertical-api must expose its real 9-tool read surface");
  assert.equal(vertical.verification, "unmapped", "ERP skills do not declare tool-level requirements; server-level readiness stays explicit");
  const verticalManifest = readPack("domain-mcp-erp").mcpServers.find((s) => s.registryName === "fd-erp-vertical-api");
  assert.ok(verticalManifest.allowTools.includes("list_invoice_requests"), "use the real tool name from tool-surface.json");
  assert.ok(!verticalManifest.allowTools.includes("se_list_invoice_requests"), "REST route prefix is not the MCP tool name");
});

test("refreshDomainSolutionMcpPacks installs the 5 builtin packs and is idempotent on reboot", () => {
  const db = fakeDb();
  const dashboardBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "domain-mcp-dashboards-"));
  try {
    const first = refreshDomainSolutionMcpPacks({ db, log: () => {}, dashboardBaseDir });
    assert.deepEqual(first.installed, DOMAIN_SOLUTION_MCP_PACK_IDS);
    assert.deepEqual(first.refreshed, []);
    assert.equal(db.rows.size, 5);
    for (const id of DOMAIN_SOLUTION_MCP_PACK_IDS) {
      const board = path.join(dashboardBaseDir, id, ".dashboards", "pack-overview", "web", "index.html");
      assert.ok(fs.existsSync(board), `${id} dashboard assets must be materialized on first install`);
      assert.ok(fs.readFileSync(board, "utf8").includes("管理看板"));
    }
    const callsAfterFirst = db.calls.length;
    const second = refreshDomainSolutionMcpPacks({ db, log: () => {}, dashboardBaseDir });
    assert.deepEqual(second.installed, []);
    assert.deepEqual(second.refreshed, []);
    assert.equal(db.calls.length, callsAfterFirst, "unchanged manifests must not rewrite installed_packs");
  } finally {
    fs.rmSync(dashboardBaseDir, { recursive: true, force: true });
  }
});

test("a tombstoned domain pack is not resurrected on reboot", () => {
  const db = fakeDb();
  const prefs = new Map([["bootstrap.removed.domain-mcp-legal", true]]);
  db.getPreference = (k) => prefs.get(k);
  const dashboardBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "domain-mcp-dashboards-"));
  try {
    const res = refreshDomainSolutionMcpPacks({ db, log: () => {}, dashboardBaseDir });
    assert.ok(!res.installed.includes("domain-mcp-legal"));
    assert.ok(!db.rows.has("domain-mcp-legal"));
  } finally {
    fs.rmSync(dashboardBaseDir, { recursive: true, force: true });
  }
});
