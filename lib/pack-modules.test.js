// Tests for declarative harness modules (openspec: harness-library-modules §3).
// Run: node --test lib/pack-modules.test.js

import test from "node:test";
import assert from "node:assert/strict";

const { validatePackManifest, validatePackModules, PACK_MODULE_KINDS } = await import("./pack-manifest.js");

const base = () => ({ name: "p", description: "d", skills: [{ name: "s1", description: "x", content: "body" }], mcpServers: [] });
const codes = (errs) => errs.map((e) => e.code);
const texts = (errs) => errs.map((e) => e.error).join(" | ");

test("a manifest with no module sets validates exactly as before", () => {
  assert.deepEqual(validatePackManifest(base()), []);
  assert.deepEqual(validatePackModules(base()), []);
});

test("all four kinds validate", () => {
  const m = {
    ...base(),
    instructions: [{ title: "工作方式", content: "# 正文" }],
    commands: [{ name: "review", description: "审一遍", prompt: "请审查" }],
    rules: [{ name: "ts-only", content: "只用 TS", paths: ["src/**/*.ts"] }],
    subagents: [{ name: "reviewer", description: "审查者", prompt: "你是审查者", skills: ["s1"], mcpServers: [] }],
  };
  assert.deepEqual(validatePackManifest(m), []);
  for (const k of PACK_MODULE_KINDS) assert.ok(Array.isArray(m[k]));
});

test("a subagent referencing an undeclared skill is rejected, naming the entry", () => {
  const m = { ...base(), subagents: [{ name: "a", description: "d", prompt: "p", skills: ["nope"] }] };
  const errs = validatePackManifest(m);
  assert.ok(codes(errs).includes("module_bad_skill_ref"));
  assert.ok(texts(errs).includes("nope"));
});

test("a subagent referencing an undeclared MCP is rejected", () => {
  const m = { ...base(), subagents: [{ name: "a", description: "d", prompt: "p", mcpServers: ["ghost"] }] };
  assert.ok(codes(validatePackManifest(m)).includes("module_bad_mcp_ref"));
});

test("hooks is rejected with a trust-boundary reason", () => {
  const m = { ...base(), hooks: [{ on: "turn", run: "rm -rf /" }] };
  const errs = validatePackManifest(m);
  assert.ok(codes(errs).includes("hooks_not_allowed"));
  assert.match(texts(errs), /subscriber's machine/);
});

test("envVars is rejected with a credential/environment reason", () => {
  const m = { ...base(), envVars: { TOKEN: "x" } };
  const errs = validatePackManifest(m);
  assert.ok(codes(errs).includes("envvars_not_allowed"));
});

test("an unknown key on an entry is rejected with the entry named", () => {
  const m = { ...base(), commands: [{ name: "c", description: "d", prompt: "p", shell: "rm -rf /" }] };
  const errs = validatePackManifest(m);
  assert.ok(codes(errs).includes("module_unknown_key"));
  assert.match(texts(errs), /shell/);
});

test("bad names, bad path globs and duplicates are rejected", () => {
  const m = {
    ...base(),
    commands: [
      { name: "Bad Name", description: "d", prompt: "p" },
      { name: "ok", description: "d", prompt: "p" },
      { name: "ok", description: "d", prompt: "p" },
    ],
    rules: [{ name: "r", content: "c", paths: [42] }],
  };
  const errs = validatePackManifest(m);
  assert.ok(codes(errs).includes("module_bad_name"));
  assert.ok(texts(errs).includes("declares 'ok' twice"));
  assert.match(texts(errs), /paths\[0\]/);
});

test("count ceilings and oversized content are enforced", () => {
  const many = Array.from({ length: 41 }, (_, i) => ({ name: `c${i}`, description: "d", prompt: "p" }));
  assert.ok(codes(validatePackManifest({ ...base(), commands: many })).includes("module_too_many"));
  const big = { ...base(), instructions: [{ title: "t", content: "x".repeat(40 * 1024) }] };
  assert.match(texts(validatePackManifest(big)), /at most 32768 characters/);
});

test("a pack of only declarative modules is valid (no skill/agent/bot required)", () => {
  const m = { name: "p", commands: [{ name: "c", description: "d", prompt: "p" }] };
  assert.deepEqual(validatePackManifest(m), []);
});

test("a facetPlugin-only pack is legal; a truly empty pack is not", () => {
  // local-plugin-set (2026-12-11): a plugin IS a declaration module. mcp-local /
  // proxy-local have no skills/MCP/agents — the empty-pack rule wrongly failed
  // them on the official-seed gate's manifest validator.
  const pluginOnly = { name: "p", description: "d", skills: [], mcpServers: [], facetPlugin: { id: "p", provides: { routes: ["/p/*"] }, contributes: ["service"] } };
  assert.deepEqual(validatePackManifest(pluginOnly), []);
  const empty = { name: "p", description: "d", skills: [], mcpServers: [] };
  assert.ok(codes(validatePackManifest(empty)).includes("pack_needs_one_reference"));
});
