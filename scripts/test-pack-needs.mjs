#!/usr/bin/env node
// ── pack.needs manifest shape (deliver-capability-scoped-views task 4.1) ────
//
// `needs` is the optional set of semantic capability ids a pack depends on.
// Shape only — existence lives at the publish/install gate (it needs the
// catalog over the network). Absent MUST keep validation byte-identical.
//
//   node test-pack-needs.mjs   (or: node --test scripts/test-pack-needs.mjs)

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
const hasCode = (errs, code) => errs.some((e) => e.code === code);

test("absent needs validates identically (no narrowing forced)", () => {
  assert.deepEqual(validatePackManifest(BASE), []);
});

test("a legal needs array passes", () => {
  assert.deepEqual(validatePackManifest({ ...BASE, needs: ["price.close", "gdp.cn"] }), []);
});

test("NEGATIVE: a non-string entry is named", () => {
  const errs = validatePackManifest({ ...BASE, needs: ["price.close", 42] });
  assert.ok(hasCode(errs, "needs_entry_invalid"));
  assert.ok(errs.some((e) => e.entry === "needs[1]"));
});

test("NEGATIVE: an empty/blank id is refused", () => {
  assert.ok(hasCode(validatePackManifest({ ...BASE, needs: ["  "] }), "needs_entry_invalid"));
});

test("NEGATIVE: a non-array needs is refused, not silently ignored", () => {
  assert.ok(hasCode(validatePackManifest({ ...BASE, needs: "price.close" }), "needs_must_be_array"));
});

test("NEGATIVE: over the ceiling is named", () => {
  const needs = Array.from({ length: 65 }, (_, i) => `cap.${i}`);
  assert.ok(hasCode(validatePackManifest({ ...BASE, needs }), "needs_too_many"));
});
