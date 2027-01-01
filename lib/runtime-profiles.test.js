// runtime-profiles —— 档位表读取器与不变量红绿对照
// (openspec: runtime-profile-tiers-and-subagents, spec runtime-profile-tier)
//
// Run: node --test lib/runtime-profiles.test.js

import assert from "node:assert/strict";
import { test } from "node:test";

const {
  RUNTIME_PROFILE_TABLE,
  RUNTIME_KNOBS,
  getTier,
  tierIds,
  isKnownTier,
  resolveSubagents,
  validateTierTable,
  standardSubagentSlots,
  MAX_SUBAGENT_SLOTS,
} = await import("./runtime-profiles.js");

test("the shipped table satisfies its own invariants", () => {
  assert.deepEqual(validateTierTable(), []);
});

test("the four closed knobs match the spec vocabulary", () => {
  assert.deepEqual([...RUNTIME_KNOBS], ["composition", "toolFace", "mcpStartup", "subagents"]);
});

test("three tiers are declared: standard / service-minimal / service-reception", () => {
  assert.deepEqual(tierIds(), ["standard", "service-minimal", "service-reception"]);
  for (const id of tierIds()) assert.ok(isKnownTier(id));
  assert.equal(isKnownTier("turbo"), false);
  assert.equal(getTier("turbo"), null);
  assert.equal(getTier(undefined), null);
});

test("standard's four axes equal the pre-change baseline constants", () => {
  const std = getTier("standard");
  assert.equal(std.composition, "standard");
  assert.equal(std.toolFace, "full");
  assert.equal(std.mcpStartup, "all");
  const sub = resolveSubagents(std);
  assert.equal(sub.max, 8); // upstream dsh-subagent default — kept byte-identical
  assert.deepEqual(sub.models, []);
  assert.equal(standardSubagentSlots(), 8);
  assert.ok(MAX_SUBAGENT_SLOTS >= 8);
});

test("a minimal tier reduces every axis away from standard", () => {
  for (const id of ["service-minimal", "service-reception"]) {
    const t = getTier(id);
    assert.equal(t.composition, "minimal");
    assert.equal(t.toolFace, "chat");
    assert.equal(t.mcpStartup, "core");
    assert.equal(resolveSubagents(t).max, 0);
    assert.ok(Array.isArray(t.compositionDisabledRows) && t.compositionDisabledRows.length > 0);
  }
});

test("resolveSubagents accepts the integer shorthand and the object shape", () => {
  assert.deepEqual(resolveSubagents({ subagents: 2 }), { max: 2, models: [] });
  assert.deepEqual(resolveSubagents({ subagents: { max: 3, models: ["cheap-model"] } }), { max: 3, models: ["cheap-model"] });
  assert.deepEqual(resolveSubagents("service-minimal"), { max: 0, models: [] });
  assert.equal(resolveSubagents("does-not-exist"), null);
});

test("validateTierTable names each illegal tier condition", () => {
  const base = JSON.parse(JSON.stringify(RUNTIME_PROFILE_TABLE));
  const problems = (draft) => validateTierTable(draft);

  // Missing required field.
  const noName = JSON.parse(JSON.stringify(base));
  delete noName.tiers[1].name;
  assert.ok(problems(noName).some((p) => /'service-minimal'\.name/.test(p)));

  // Negative subagent slot.
  const negative = JSON.parse(JSON.stringify(base));
  negative.tiers[1].subagents = { max: -1, models: [] };
  assert.ok(problems(negative).some((p) => /subagents\.max.*0\.\.8/.test(p)));

  // Slot above the ceiling.
  const over = JSON.parse(JSON.stringify(base));
  over.tiers[1].subagents = { max: 99, models: [] };
  assert.ok(problems(over).some((p) => /subagents\.max/.test(p)));

  // Unknown composition / toolFace / mcpStartup.
  for (const [field, re] of [
    ["composition", /'standard'\.composition/],
    ["toolFace", /'standard'\.toolFace/],
    ["mcpStartup", /'standard'\.mcpStartup/],
  ]) {
    const draft = JSON.parse(JSON.stringify(base));
    draft.tiers[0][field] = "turbo";
    assert.ok(problems(draft).some((p) => re.test(p)), `expected a ${field} error`);
  }

  // models must be an array of strings.
  const badModels = JSON.parse(JSON.stringify(base));
  badModels.tiers[0].subagents = { max: 2, models: [42] };
  assert.ok(problems(badModels).some((p) => /subagents\.models/.test(p)));

  // Duplicate tier id.
  const dup = JSON.parse(JSON.stringify(base));
  dup.tiers.push({ ...dup.tiers[1], id: "service-minimal" });
  assert.ok(problems(dup).some((p) => /duplicate tier id/.test(p)));

  // A minimal tier without a disable list is refused; a standard tier must not carry one.
  const noDisabled = JSON.parse(JSON.stringify(base));
  noDisabled.tiers[1].compositionDisabledRows = [];
  assert.ok(problems(noDisabled).some((p) => /compositionDisabledRows/.test(p)));
  const stdDisabled = JSON.parse(JSON.stringify(base));
  stdDisabled.tiers[0].compositionDisabledRows = ["tool-bash"];
  assert.ok(problems(stdDisabled).some((p) => /composition is standard/.test(p)));

  // The standard tier is mandatory.
  const noStandard = JSON.parse(JSON.stringify(base));
  noStandard.tiers = noStandard.tiers.filter((t) => t.id !== "standard");
  assert.ok(problems(noStandard).some((p) => /standard/.test(p)));
});
