import assert from "node:assert/strict";
import { buildSolutionAbilities } from "../facet/domain-abilities.js";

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

console.log("facet domain abilities: ok");