#!/usr/bin/env node
// ── Harness declaration validation (unify-harness-capability-domain) ────────
//
// The install set (root `harnesses`) and the execute facet (serving.harness/
// harnesses) resolve through the canonical catalog. Unknown NAMES stay legal
// on the serving contract (forward-declared runner harnesses resolve
// host-side), but an id the catalog knows and marks install-only can never be
// a serving harness.
//
//   node --test scripts/test-harness-manifest.mjs

import assert from "node:assert/strict";
import { test } from "node:test";

const { validatePackManifest } = await import("../lib/pack-manifest.js");

const BASE = {
  name: "金融-分析",
  description: "财务分析工作流",
  tags: ["金融"],
  skills: [{ name: "fin-statement-analysis", description: "财报分析", content: "# v1\n逐步分析。" }],
  mcpServers: [{ registryName: "fd-open-data-mcp" }],
  agents: [{ id: "pack-fingpt", name: "FingPt 分析师", persona: "你是严谨的金融分析师。" }],
};
const withServing = (serving) => ({ ...BASE, agents: [{ ...BASE.agents[0], serving }] });
const hasCode = (errs, code) => errs.some((e) => e.code === code);

test("root harnesses accepts install-capable ids", () => {
  assert.deepEqual(validatePackManifest({ ...BASE, harnesses: ["claude-code", "cursor"] }), []);
});

test("root harnesses refuses an unknown id and an execute-only id", () => {
  assert.ok(hasCode(validatePackManifest({ ...BASE, harnesses: ["no-such-harness"] }), "HARNESS_NOT_INSTALLABLE"));
  assert.ok(hasCode(validatePackManifest({ ...BASE, harnesses: ["dsh"] }), "HARNESS_NOT_INSTALLABLE"));
});

test("serving.harness refuses an install-only catalog id", () => {
  assert.ok(hasCode(validatePackManifest(withServing({ protocol: "a2a", harness: "zcode" })), "HARNESS_NOT_EXECUTABLE"));
});

test("serving.harness accepts execute-capable ids and forward-declared names", () => {
  assert.deepEqual(validatePackManifest(withServing({ protocol: "a2a", harness: "acp-claude-code" })), []);
  assert.deepEqual(validatePackManifest(withServing({ protocol: "a2a", harness: "dsh" })), []);
  assert.deepEqual(validatePackManifest(withServing({ protocol: "a2a", harness: "my-custom-harness" })), []);
});

test("serving.harnesses refuses an install-only catalog id", () => {
  assert.ok(hasCode(validatePackManifest(withServing({ protocol: "a2a", harnesses: ["dsh", "zcode"] })), "HARNESS_NOT_EXECUTABLE"));
});
