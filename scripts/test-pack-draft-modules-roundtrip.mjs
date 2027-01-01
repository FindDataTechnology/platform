// Round-trip rules for declarative harness modules in the pack draft path
// (harness-library-modules 3.5).
// Run: node --test scripts/test-pack-draft-modules-roundtrip.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { pickDraftModules, DRAFT_MODULE_KINDS } from "../web/src/lib/packDraftLift.ts";
import { validatePackManifest } from "../lib/pack-manifest.js";

const instructions = [{ title: "工作方式", content: "# 先结论后细节" }];
const commands = [{ name: "review", description: "审一遍", prompt: "请审查这次改动" }];
const rules = [{ name: "ts-only", content: "只用 TS", paths: ["src/**/*.ts"] }];
const subagents = [{ name: "reviewer", description: "审查者", prompt: "你是审查者", skills: ["s1"] }];
const skill = { name: "s1", description: "d", content: "body" };

test("a draft without modules lifts none of them (old drafts stay byte-identical)", () => {
  assert.deepEqual(pickDraftModules({ skills: [skill], mcpServers: [], agents: [] }), {});
  assert.deepEqual(pickDraftModules(undefined), {});
});

test("an empty module array is absent, not []", () => {
  assert.deepEqual(pickDraftModules({ commands: [] }), {});
});

test("authored modules lift verbatim and the result passes the server validator", () => {
  const lifted = pickDraftModules({ skills: [skill], instructions, commands, rules, subagents });
  assert.deepEqual(lifted, { instructions, commands, rules, subagents });
  const manifest = { name: "p", skills: [skill], mcpServers: [], agents: [], ...lifted };
  assert.deepEqual(validatePackManifest(manifest), []);
  for (const k of DRAFT_MODULE_KINDS) assert.ok(k in lifted);
});

test("hook/envVars are not draft module kinds at all", () => {
  assert.equal(DRAFT_MODULE_KINDS.includes("hooks"), false);
  assert.equal(DRAFT_MODULE_KINDS.includes("envVars"), false);
  assert.deepEqual(pickDraftModules({ hooks: [{ run: "x" }], envVars: { A: "1" } }), {});
});

test("a lifted bad reference still fails the server validator (no silent rewrite)", () => {
  const lifted = pickDraftModules({ subagents: [{ name: "a", description: "d", prompt: "p", skills: ["ghost"] }] });
  const manifest = { name: "p", skills: [skill], mcpServers: [], agents: [], ...lifted };
  assert.ok(validatePackManifest(manifest).some((e) => e.code === "module_bad_skill_ref"));
});
