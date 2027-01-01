import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSkillReadiness,
  collectInstalledMcpBindings,
  evaluateSkillReadiness,
} from "./skill-readiness.js";

const packs = [
  {
    packId: "p1",
    name: "Pack One",
    manifest: {
      mcpServers: [
        { registryName: "srv-a" },
        { registryName: "srv-b", allowTools: ["a", "b"] },
        { registryName: "srv-c", allowTools: ["a"] },
        "srv-d",
        { registryName: "srv-zero", allowTools: [] },
      ],
    },
  },
];

const skills = [
  { id: "full", mcpServers: ["srv-a"], mcpToolsByServer: { "srv-a": ["t1", "t2"] } },
  { id: "exact", mcpServers: ["srv-b"], mcpToolsByServer: { "srv-b": ["b"] } },
  { id: "partial", mcpServers: ["srv-c"], mcpToolsByServer: { "srv-c": ["a", "z"] } },
  { id: "absent", mcpServers: ["srv-x"], mcpToolsByServer: { "srv-x": ["a"] } },
  { id: "fallback", mcpServers: ["srv-b"], mcpToolsByServer: {} },
  { id: "zero", mcpServers: ["srv-zero"], mcpToolsByServer: {} },
  { id: "plain", mcpServers: [] },
];

test("skills without MCP servers are status none", () => {
  const r = evaluateSkillReadiness({ id: "plain", mcpServers: [] }, new Map());
  assert.equal(r.status, "none");
  assert.deepEqual(r.servers, []);
  assert.deepEqual(r.missingServers, []);
  assert.deepEqual(r.missingTools, []);
});

test("buildSkillReadiness classifies ready / partial / missing / none against allowTools", () => {
  const res = buildSkillReadiness(skills, packs);
  assert.equal(res.bySkill.get("full").status, "ready");
  assert.equal(res.bySkill.get("full").servers[0].verification, "full_surface");
  assert.equal(res.bySkill.get("full").servers[0].allowedToolCount, null);
  assert.equal(res.bySkill.get("full").servers[0].fullSurface, true);

  const exact = res.bySkill.get("exact");
  assert.equal(exact.status, "ready");
  assert.equal(exact.servers[0].verification, "verified");
  assert.equal(exact.servers[0].allowedToolCount, 2);
  assert.deepEqual(exact.servers[0].packs, [{ packId: "p1", packName: "Pack One" }]);

  const partial = res.bySkill.get("partial");
  assert.equal(partial.status, "partial");
  assert.equal(partial.servers[0].verification, "missing_tools");
  assert.deepEqual(partial.servers[0].requiredTools, ["a", "z"]);
  assert.deepEqual(partial.servers[0].missingTools, ["z"]);
  assert.deepEqual(partial.missingTools, [{ server: "srv-c", tool: "z" }]);

  const absent = res.bySkill.get("absent");
  assert.equal(absent.status, "missing");
  assert.deepEqual(absent.missingServers, ["srv-x"]);
  assert.equal(absent.servers[0].verification, "missing");

  const fallback = res.bySkill.get("fallback");
  assert.equal(fallback.status, "ready");
  assert.equal(fallback.servers[0].verification, "unmapped");

  const zero = res.bySkill.get("zero");
  assert.equal(zero.status, "partial");
  assert.equal(zero.servers[0].verification, "no_tools_allowed");
  assert.equal(zero.servers[0].allowedToolCount, 0);

  assert.equal(res.bySkill.get("plain").status, "none");
  assert.deepEqual(res.summary, {
    installedPacks: 1,
    installedPackNames: ["Pack One"],
    skills: 7,
    ready: 3,
    partial: 2,
    missing: 1,
    none: 1,
    requiredServers: 5,
    installedServers: 4,
    missingServers: 1,
    missingServerList: ["srv-x"],
    note: res.summary.note,
  });
});

test("multiple installed packs union allowTools; any full-surface binding wins", () => {
  const merged = [
    { packId: "a", name: "A", manifest: { mcpServers: [{ registryName: "srv-m", allowTools: ["t1"] }] } },
    { packId: "b", name: "B", manifest: { mcpServers: [{ registryName: "srv-m", allowTools: ["t2"] }] } },
  ];
  const res = buildSkillReadiness(
    [{ id: "m", mcpServers: ["srv-m"], mcpToolsByServer: { "srv-m": ["t1", "t2"] } }],
    merged,
  );
  assert.equal(res.bySkill.get("m").status, "ready");
  assert.equal(res.bySkill.get("m").servers[0].verification, "verified");
  assert.deepEqual(
    res.bySkill.get("m").servers[0].packs.map((p) => p.packId),
    ["a", "b"],
  );

  const withFull = [...merged, { packId: "c", name: "C", manifest: { mcpServers: [{ registryName: "srv-m" }] } }];
  const full = buildSkillReadiness(
    [{ id: "m", mcpServers: ["srv-m"], mcpToolsByServer: { "srv-m": ["t1", "t2", "t9"] } }],
    withFull,
  );
  assert.equal(full.bySkill.get("m").status, "ready");
  assert.equal(full.bySkill.get("m").servers[0].verification, "full_surface");
});

test("first-party facet-core MCP is ready without any installed pack declaration", () => {
  const res = buildSkillReadiness(
    [{ id: "facet-core", mcpServers: ["facet-core"], mcpToolsByServer: {} }],
    [],
  );
  assert.equal(res.bySkill.get("facet-core").status, "ready");
  assert.equal(res.bySkill.get("facet-core").servers[0].verification, "full_surface");
  assert.equal(res.bySkill.get("facet-core").servers[0].packs[0].packId, "facet-builtin");
  assert.equal(res.summary.installedPacks, 0);
  assert.equal(res.summary.requiredServers, 1);
  assert.equal(res.summary.installedServers, 1);
  assert.deepEqual(res.summary.missingServerList, []);
});

test("collectInstalledMcpBindings accepts raw manifest rows and ignores malformed entries", () => {
  const idx = collectInstalledMcpBindings([
    { packId: "raw", name: "Raw", mcpServers: ["srv-r", { registryName: "srv-s", allowTools: ["x", "x"] }, null, {}] },
    { packId: "empty" },
  ]);
  assert.deepEqual(idx.packs, [
    { packId: "raw", packName: "Raw" },
    { packId: "empty", packName: "empty" },
  ]);
  assert.equal(idx.byServer.get("srv-r")[0].allowTools, null);
  assert.deepEqual(idx.byServer.get("srv-s")[0].allowTools, ["x"]);
});