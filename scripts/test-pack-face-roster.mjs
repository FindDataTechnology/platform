#!/usr/bin/env node
// ── Pack face → preset roster (onboard-commitment-market-solution 1.5) ───────
//
// The defect this pins, measured on cell 3fdc7b8e8ac03b68 (image sha-2150e04):
// 承诺市场 · 需求方 declares 6 MCP servers and NO `agents`. Every preset/face
// derivation iterates `manifest.agents`, so the installed pack produced
//   · no catalog entry  → no preset row to create a thread on
//   · byPreset = {}     → no per-preset tool face in tool-filter.json
//   · faceForPreset → null → nothing to trim to
// and its servers only ever composed in FULL mode (26 servers / 312 tools,
// fd-commitment-registry = 6 live tools) — installed, paid for, unusable from
// any role.
//
//   face      a persona-less pack yields one implicit persona `pack-<id>` whose
//             resources are the pack's own mcpServers and whose face is each
//             server's allowTools (effectiveMcpTools semantics, unchanged)
//   declared  a pack WITH agents is untouched — no extra persona appears
//   boundary  a skills-only pack still yields nothing (no face to pin)
//   roster    declared vs registered vs missing vs repaired(rebuilt once)
//   reverse   PACK_FACE_IMPLICIT=0 restores the old null face (the red run)
//
//   node --test scripts/test-pack-face-roster.mjs

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const { packPersonas, packFaceAgentId, declaredServerNames, rosterReport, patchServerNames } =
  await import("../lib/pack-face.js");

// The live manifest as installed on 3fdc (5 refs — the market version omits
// fd-recruitment-mcp; the local fleet-packs copy declares 6).
const COMMITMENT_SERVERS = [
  { registryName: "fd-find-data-business-mcp", allowTools: ["ia35_company_search", "wenshu_search", "wenshu_read", "province_wage_read", "law_search", "law_read"] },
  { registryName: "fd-legal-search-mcp", allowTools: ["law_semantic_search", "law_reference", "legal_docs_search", "legal_docs_read"] },
  { registryName: "wire-build-mcp", allowTools: ["wire_artifact_form_create", "wire_artifact_get", "wire_artifact_list"] },
  { registryName: "fd-commitment-registry", allowTools: ["register_criterion", "create_commitment", "record_verdict", "get_commitment", "get_verdict", "mark_stale_verdicts"] },
  { registryName: "capability-catalog", allowTools: ["list_capabilities", "resolve_for"] },
];

const installedCommitment = {
  packId: "sZCzVC4Jg6NOdg5JfdPFdQ",
  name: "承诺市场 · 需求方",
  manifest: {
    name: "承诺市场 · 需求方",
    description: "承诺-核验市场",
    version: 2,
    agents: [],
    mcpServers: COMMITMENT_SERVERS,
    skills: [{ name: "commitment-market" }],
  },
};

test("face: a persona-less pack yields one implicit persona carrying its servers", () => {
  const personas = packPersonas(installedCommitment);
  assert.equal(personas.length, 1);
  const face = personas[0];
  assert.equal(face.id, "pack-szczvc4jg6nodg5jfdpfdq");
  assert.equal(face.id, packFaceAgentId("sZCzVC4Jg6NOdg5JfdPFdQ"));
  assert.deepEqual(face.resources.mcpServers, declaredServerNames(installedCommitment.manifest));
  assert.equal(face.resources.mcpServers.length, 5);
  assert.equal(face.packFace, true);
  // roster alphabet: dsh silently skips anything else
  assert.match(face.id, /^[a-z0-9][a-z0-9-]*$/);
});

test("declared: a pack WITH agents is untouched — no extra persona appears", () => {
  const withAgents = {
    packId: "pack-with-agents",
    name: "有无",
    manifest: {
      name: "有无",
      agents: [{ id: "auditor-x", name: "审计员", resources: { mcpServers: ["fd-legal-search-mcp"] } }],
      mcpServers: COMMITMENT_SERVERS,
    },
  };
  const personas = packPersonas(withAgents);
  assert.equal(personas.length, 1);
  assert.equal(personas[0].id, "auditor-x");
  assert.equal(personas[0].packFace, undefined);
});

test("boundary: a skills-only pack still yields nothing (no face to pin)", () => {
  const skillsOnly = { packId: "skills-only", name: "只有技能", manifest: { name: "只有技能", agents: [], mcpServers: [] } };
  assert.deepEqual(packPersonas(skillsOnly), []);
});

test("roster: short before, complete after one rebuild — repaired names the delta", () => {
  const declared = declaredServerNames(installedCommitment.manifest);
  const before = ["fd-legal-search-mcp", "capability-catalog"];
  const short = rosterReport({ declared, before });
  assert.deepEqual(short.missing, ["fd-find-data-business-mcp", "wire-build-mcp", "fd-commitment-registry"]);
  assert.deepEqual(short.registered, before);
  assert.equal(short.complete, false);
  assert.deepEqual(short.repaired, []);

  const after = [...before, "fd-find-data-business-mcp", "wire-build-mcp", "fd-commitment-registry"];
  const fixed = rosterReport({ declared, before, after });
  assert.deepEqual(fixed.missing, []);
  assert.equal(fixed.complete, true);
  assert.deepEqual(fixed.repaired, ["fd-commitment-registry", "fd-find-data-business-mcp", "wire-build-mcp"]);
});

test("roster: a still-missing server stays missing (no fabricated 'registered')", () => {
  const declared = ["a", "b", "c"];
  const r = rosterReport({ declared, before: ["a"], after: ["a", "b"] });
  assert.deepEqual(r.missing, ["c"]);
  assert.deepEqual(r.repaired, ["b"]);
  assert.equal(r.complete, false);
});

test("patch reader: writer shape and legacy object shape both read; garbage is null not empty", () => {
  const doc = [
    { id: "platform-mcp-servers", insert: [{ id: "mcp-fd-commitment-registry", name: "@deepseek-ai/dsh-mcp-client", config: { serverName: "fd-commitment-registry" } }] },
    { disable: ["x"] },
  ];
  assert.deepEqual(patchServerNames(JSON.stringify(doc)), ["fd-commitment-registry"]);
  const legacy = [{ insert: { "legacy-server": { config: {} } } }];
  assert.deepEqual(patchServerNames(JSON.stringify(legacy)), ["legacy-server"]);
  assert.equal(patchServerNames("::: not yaml :::"), null);
});

test("reverse self-proof: PACK_FACE_IMPLICIT=0 restores the pre-fix null face", () => {
  const script = `
    const { packPersonas } = await import(${JSON.stringify(path.join(HERE, "..", "lib", "pack-face.js"))});
    const installed = ${JSON.stringify(installedCommitment)};
    process.stdout.write(JSON.stringify(packPersonas(installed)));
  `;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { ...process.env, PACK_FACE_IMPLICIT: "0" },
    encoding: "utf8",
  });
  assert.deepEqual(JSON.parse(out), []);
});

// The composer's own derivation, not a copy: the SAME function the write path
// uses to decide what to trim a preset's patch to. Before the fix this returned
// null for a persona-less pack (install-time "nothing to trim to").
test("integration: faceForPresetFromPacks resolves the pack face to the commitment 6", () => {
  const script = `
    const { faceForPresetFromPacks } = await import(${JSON.stringify(path.join(HERE, "..", "dsh-profile.js"))});
    const installed = ${JSON.stringify(installedCommitment)};
    const face = faceForPresetFromPacks([installed], "pack-szczvc4jg6nodg5jfdpfdq");
    const other = faceForPresetFromPacks([installed], "no-such-preset");
    process.stdout.write(JSON.stringify({ face, other }));
  `;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { ...process.env, DSH_HOME: execFileSync(process.execPath, ["-e", "process.stdout.write(require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'pfr-')))"], { encoding: "utf8" }), PACK_FACE_IMPLICIT: "1" },
    encoding: "utf8",
  });
  const { face, other } = JSON.parse(out.trim().split("\n").pop());
  assert.ok(face, "pack face must resolve (was null before the fix)");
  assert.deepEqual(face["fd-commitment-registry"], ["register_criterion", "create_commitment", "record_verdict", "get_commitment", "get_verdict", "mark_stale_verdicts"]);
  assert.equal(Object.keys(face).length, 5);
  assert.equal(other, null, "an unknown preset still declares nothing — never a fabricated face");
});