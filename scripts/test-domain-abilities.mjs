import assert from "node:assert/strict";
import {
  buildSolutionAbilities,
  buildAbilityCatalog,
  buildAbilityInventory,
  hydrateDomainsPayload,
} from "../facet/domain-abilities.js";

const domain = {
  id: "serious-text",
  backing: {
    packBindings: [
      { packId: "p-work", displayName: "工作台", role: "专业", requirement: "required" },
      { packId: "p-self", displayName: "自助", role: "自助", requirement: "optional" },
    ],
  },
  abilities: [
    {
      id: "research", label: "法律检索", packId: "p-work", audience: "professional",
      skills: ["s1", "s2"], toolkits: ["tk1"],
    },
    {
      id: "selfhelp", label: "法律自助", packId: "p-self", audience: "self-service",
      skills: ["s9"],
    },
  ],
};
const packRows = [
  {
    packId: "p-work", name: "工作台", version: "1",
    manifest: {
      skills: [{ name: "s1" }, { name: "s2" }],
      toolkits: [{ id: "tk1", title: "工具包", mcpServers: [] }],
    },
  },
  { packId: "p-self", name: "自助", version: "1", manifest: { skills: [{ name: "s9" }] } },
];

// Happy path: every skill/toolkit resolves and all pack capabilities are exposed.
{
  const r = buildSolutionAbilities(domain, packRows, new Date("2026-12-27T00:00:00Z"));
  assert.equal(r.schema, "solution-abilities/v1");
  assert.equal(r.ok, true);
  assert.equal(r.summary.packs_ready, 2);
  assert.equal(r.summary.abilities, 2);
  assert.equal(r.summary.skills, 3);
  assert.equal(r.summary.toolkits, 1);
  assert.equal(r.summary.unassigned_skills, 0);
  assert.deepEqual(r.issues, []);
  assert.deepEqual(r.abilities[0].missingSkills, []);
  assert.equal(r.abilities[0].packVersion, "1");
  assert.equal(r.abilities[0].pack, "工作台"); // falls back to binding displayName
}

// Drift: missing skill + toolkit, unbound pack, duplicate ability, unassigned pack skill.
{
  const bad = structuredClone(domain);
  bad.abilities.push(
    { id: "research", label: "dup", packId: "p-work", skills: ["s1"] },
    { id: "ghost", label: "ghost", packId: "p-ghost", skills: ["x"] },
    { id: "broken", label: "broken", packId: "p-work", skills: ["s-missing"], toolkits: ["tk-missing"] },
  );
  const rows = structuredClone(packRows);
  rows[0].manifest.skills.push({ name: "s-orphan" });
  const r = buildSolutionAbilities(bad, rows);
  assert.equal(r.ok, false);
  const codes = r.issues.map((i) => i.code).sort();
  assert.ok(codes.includes("ability_duplicate"));
  assert.ok(codes.includes("ability_pack_unbound"));
  assert.ok(codes.includes("ability_skill_missing"));
  assert.ok(codes.includes("ability_toolkit_missing"));
  const broken = r.abilities.find((a) => a.id === "broken");
  assert.deepEqual(broken.missingSkills, ["s-missing"]);
  assert.deepEqual(broken.missingToolkits, ["tk-missing"]);
  assert.equal(r.summary.unassigned_skills, 1);
  assert.deepEqual(r.unassigned.skills, [{ packId: "p-work", pack: "工作台", id: "s-orphan" }]);
}

// Missing published pack: binding exists, no manifest row -> explicit issue.
{
  const r = buildSolutionAbilities(domain, [packRows[0]]);
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((i) => i.code === "ability_pack_missing" && i.packId === "p-self"));
  assert.equal(r.packs.find((p) => p.packId === "p-self").ready, false);
}

// No ability layer: empty/safe report (generic for other domains).
{
  const r = buildSolutionAbilities({ id: "other", backing: { packBindings: [] } }, []);
  assert.equal(r.ok, true);
  assert.deepEqual(r.abilities, []);
}

// Cross-domain catalog: aggregates authored domains, skips domains without abilities,
// carries domain/line context, and surfaces any issue from any domain.
{
  const other = { id: "plain", label: "无能力层", line: "wire" };
  const second = {
    id: "health",
    label: "健康",
    label_en: "Health",
    line: "care",
    lineLabel: "照护",
    lineLabel_en: "Care",
    backing: { packBindings: [{ packId: "p-h", displayName: "健康包" }] },
    abilities: [{ id: "triage", label: "分诊", packId: "p-h", audience: "professional", skills: ["s-h"] }],
  };
  const catalog = buildAbilityCatalog(
    [other, domain, second],
    new Map([
      ["serious-text", packRows],
      ["health", [{ packId: "p-h", name: "健康包", version: "2", manifest: { skills: [{ name: "s-h" }] } }]],
    ]),
    new Date("2026-12-27T01:00:00Z"),
  );
  assert.equal(catalog.schema, "ability-catalog/v1");
  assert.equal(catalog.ok, true);
  assert.deepEqual(catalog.summary, {
    domains: 2, packs: 3, packs_ready: 3, abilities: 3, abilities_with_interface: 0, bindings: 3, skills: 4, toolkits: 1,
    unassigned_skills: 0, unassigned_toolkits: 0, issues: 0,
    refs: { packs: 3, abilities: 3, skills: 4, toolkits: 1 },
  });
  assert.equal(catalog.schema_version, 2);
  assert.equal(catalog.abilities.length, 3);
  assert.equal(catalog.bindings.length, 3);
  assert.deepEqual(catalog.domains.map((d) => d.domainId), ["serious-text", "health"]);
  assert.equal(catalog.domains[1].domainLabel_en, "Health");
  assert.equal(catalog.domains[1].lineLabel, "照护");
  assert.equal(catalog.domains[0].abilities.length, 2);
  // Missing pack rows propagate as issues into the aggregate.
  const broken = buildAbilityCatalog([domain], new Map(), new Date("2026-12-27T01:00:00Z"));
  assert.equal(broken.ok, false);
  assert.ok(broken.summary.issues > 0);
  assert.deepEqual(buildAbilityCatalog([], new Map()).domains, []);
}

// Canonical model: top-level abilityCatalog + domainBindings hydrate the same
// domain reports; summary counts are unique across shared abilities/packs.
{
  const shared = {
    id: "shared-ability", label: "共享能力", packId: "p-work", skills: ["s1", "s2"], toolkits: ["tk1"],
  };
  const canonical = hydrateDomainsPayload({
    domains: [domain, { ...domain, id: "second-domain", abilities: undefined }],
    abilityCatalog: [...domain.abilities, shared],
    domainBindings: [
      { domainId: "serious-text", abilityId: "research", relation: "owns" },
      { domainId: "serious-text", abilityId: "selfhelp", relation: "owns" },
      { domainId: "serious-text", abilityId: "shared-ability", relation: "owns" },
      { domainId: "second-domain", abilityId: "shared-ability", relation: "calls" },
    ],
  });
  assert.equal(canonical[0].abilities.length, 3);
  assert.equal(canonical[1].abilities.length, 1);
  assert.equal(canonical[1].abilities[0].id, "shared-ability");
  const bindings = new Map([[domain.id, packRows], ["second-domain", packRows]]);
  const r = buildAbilityCatalog(canonical, bindings, new Date("2026-12-27T02:00:00Z"), {
    abilityCatalog: [...domain.abilities, shared],
    domainBindings: [
      { domainId: "serious-text", abilityId: "research", relation: "owns" },
      { domainId: "serious-text", abilityId: "selfhelp", relation: "owns" },
      { domainId: "serious-text", abilityId: "shared-ability", relation: "owns" },
      { domainId: "second-domain", abilityId: "shared-ability", relation: "calls" },
    ],
    allPackRows: packRows,
  });
  // Summary is unique assets: 3 unique abilities (4 domain bindings/refs), 2 unique packs, 3 skills, 1 toolkit.
  assert.equal(r.summary.abilities, 3);
  assert.equal(r.summary.bindings, 4);
  assert.equal(r.summary.packs, 2);
  assert.equal(r.summary.skills, 3);
  assert.equal(r.summary.refs.abilities, 4);
  const sharedOut = r.abilities.find((a) => a.id === "shared-ability");
  assert.deepEqual(sharedOut.domainIds.sort(), ["second-domain", "serious-text"]);
}

// Unique inventory separates asset counts from reference sums.
{
  const rows = [
    ...packRows,
    {
      packId: "p-dash", name: "看板包", version: "1",
      manifest: {
        skills: [{ name: "s1" }],
        toolkits: [{ id: "tk2", title: "看板", mcpServers: [{ registryName: "srv-a", allowTools: ["t1", "t2"] }] }],
        dashboards: [{ id: "board-1", title: "看板", files: { "index.html": "<html></html>" } }],
      },
    },
  ];
  const inv = buildAbilityInventory({
    allPackRows: rows,
    abilities: domain.abilities,
    bindings: [{ domainId: "serious-text", abilityId: "research" }, { domainId: "serious-text", abilityId: "selfhelp" }],
    now: new Date("2026-12-27T03:00:00Z"),
  });
  assert.equal(inv.schema, "ability-inventory/v1");
  assert.equal(inv.packs.total, 3);
  assert.equal(inv.skills.unique, 3); // s1/s2/s9 (duplicate s1 across packs counted once)
  assert.equal(inv.toolkits.unique, 2);
  assert.equal(inv.mcp.servers_unique, 1);
  assert.equal(inv.mcp.tools_unique, 2);
  assert.equal(inv.dashboards.declarations, 1);
  assert.equal(inv.abilities.bound, 2);
  assert.equal(inv.abilities.unbound, 0);
}

console.log("facet domain abilities: ok");