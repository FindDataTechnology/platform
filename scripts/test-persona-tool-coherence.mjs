#!/usr/bin/env node
// ── Persona tool coherence (scan-personas-in-tool-coherence 1.2/1.3/3.1/3.4) ─
//
// The publish gate now scans agent personas with the same explicit-reference
// regex as skills. A persona naming a tool the pack does not grant is a silent
// gap; a spec-FORBIDDEN grant must point only at "change the text".
//
//   node scripts/test-persona-tool-coherence.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const { skillDeclarationErrors } = await import("../lib/publish-tool-gate.js");

const manifest = (persona, allowTools = ["allowed"]) => ({
  name: "p",
  mcpServers: [{ registryName: "srv", allowTools }],
  skills: [{ name: "s", content: "noop" }],
  agents: [{ id: "arch", persona }],
});

const personaErrors = (m) =>
  skillDeclarationErrors(m).errors.filter((e) => e.code.startsWith("persona_"));
const personaWarnings = (m) =>
  skillDeclarationErrors(m).warnings.filter((e) => e.code.startsWith("persona_"));

test("a persona naming a GRANTED tool passes", () => {
  assert.deepEqual(personaErrors(manifest("用 mcp__srv__allowed 出稿")), []);
});

test("NEGATIVE: a persona naming an ungranted tool fails and is named", () => {
  const errs = personaErrors(manifest("调用 mcp__srv__other 落地"));
  assert.equal(errs.length, 1);
  assert.equal(errs[0].code, "persona_names_ungranted_tool");
  assert.equal(errs[0].entry, "agent[arch] → srv__other");
  assert.ok(errs[0].error.includes("add it to allowTools"));
});

test("NEGATIVE: a persona naming an absent server fails", () => {
  const errs = personaErrors(manifest("调用 mcp__ghost__x"));
  assert.equal(errs[0].code, "persona_names_absent_server");
});

test("fenced persona hits only warn", () => {
  const m = manifest("```\nmcp__srv__other\n```");
  assert.deepEqual(personaErrors(m), []);
  assert.equal(personaWarnings(m)[0].code, "persona_names_in_fence");
});

test("a spec-forbidden grant points only at changing the text", () => {
  const m = {
    name: "p",
    mcpServers: [{ registryName: "fleet-architect", allowTools: ["fleet_draft"] }],
    skills: [{ name: "s", content: "noop" }],
    agents: [{ id: "arch", persona: "批准后调用 mcp__fleet-architect__fleet_apply" }],
  };
  const errs = personaErrors(m);
  assert.equal(errs.length, 1);
  assert.equal(errs[0].code, "persona_names_ungranted_tool");
  assert.ok(errs[0].error.includes("forbidden to grant"));
  assert.ok(errs[0].error.includes("change the persona text"));
  assert.ok(!errs[0].error.includes("— add it to allowTools"));
});

test("the fleet-architect seed no longer tells its persona to apply directly", () => {
  const seed = JSON.parse(readFileSync(new URL("../docs/fleet-architect.seed.json", import.meta.url), "utf8"));
  assert.ok(!seed.agents[0].persona.includes("fleet_apply"));
  assert.deepEqual(personaErrors(seed), []);
});

test("the same ungranted tool named in a skill AND a persona gets both code families", () => {
  const m = manifest("调用 mcp__srv__other 落地");
  m.skills[0].content = "调用 mcp__srv__other 落地";
  const errs = skillDeclarationErrors(m).errors;
  const hit = errs.filter((e) => e.entry.endsWith("srv__other"));
  assert.equal(hit.length, 2);
  assert.ok(hit.some((e) => e.code === "skill_names_ungranted_tool"));
  assert.ok(hit.some((e) => e.code === "persona_names_ungranted_tool"));
});
