import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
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

test("bundled declarations cover skills-catalog MCP readiness except the documented fd-erp-vertical-api gap", () => {
  const catalog = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "objects", "skills-catalog.json"), "utf8"));
  const res = buildSkillReadiness(catalog.skills, installedPacks());
  assert.equal(res.summary.skills, catalog.skills.length);
  assert.equal(res.summary.skills, 63);
  assert.equal(res.summary.ready, 56);
  assert.equal(res.summary.partial, 0);
  assert.equal(res.summary.missing, 2);
  assert.equal(res.summary.none, 5);
  assert.equal(res.summary.requiredServers, 13);
  assert.equal(res.summary.installedServers, 12);
  assert.deepEqual(res.summary.missingServerList, ["fd-erp-vertical-api"], "only the server with no official declaration may remain missing");
  const unexpected = [...res.bySkill.entries()].filter(([, r]) => {
    if (r.status === "partial") return true;
    if (r.status === "missing") return r.missingServers.some((srv) => srv !== "fd-erp-vertical-api");
    return false;
  });
  assert.deepEqual(unexpected, [], "no skill may be partial or miss another server without updating the declaration packs");
  const missingIds = [...res.bySkill.entries()].filter(([, r]) => r.status === "missing").map(([id]) => id).sort();
  assert.deepEqual(missingIds, ["erp-order-to-cash-discipline", "erp-posting-discipline"]);
});

test("refreshDomainSolutionMcpPacks installs the 5 builtin packs and is idempotent on reboot", () => {
  const db = fakeDb();
  const first = refreshDomainSolutionMcpPacks({ db, log: () => {} });
  assert.deepEqual(first.installed, DOMAIN_SOLUTION_MCP_PACK_IDS);
  assert.deepEqual(first.refreshed, []);
  assert.equal(db.rows.size, 5);
  const callsAfterFirst = db.calls.length;
  const second = refreshDomainSolutionMcpPacks({ db, log: () => {} });
  assert.deepEqual(second.installed, []);
  assert.deepEqual(second.refreshed, []);
  assert.equal(db.calls.length, callsAfterFirst, "unchanged manifests must not rewrite installed_packs");
});

test("a tombstoned domain pack is not resurrected on reboot", () => {
  const db = fakeDb();
  const prefs = new Map([["bootstrap.removed.domain-mcp-legal", true]]);
  db.getPreference = (k) => prefs.get(k);
  const res = refreshDomainSolutionMcpPacks({ db, log: () => {} });
  assert.ok(!res.installed.includes("domain-mcp-legal"));
  assert.ok(!db.rows.has("domain-mcp-legal"));
});
