#!/usr/bin/env node
// Task 14.3: parseFlotillaTarget production parser with whitelist validation.
//   node --test scripts/test-flotilla-target-parse.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { parseFlotillaTarget } from "../lib/harness-catalog.js";

test("parseFlotillaTarget: bare 'flotilla' returns layer with null profile", () => {
  const r = parseFlotillaTarget("flotilla");
  assert.deepEqual(r, { layer: "flotilla", profile: null });
});

test("parseFlotillaTarget: 'flotilla:doubao' returns profile 'doubao' (in whitelist)", () => {
  const r = parseFlotillaTarget("flotilla:doubao");
  assert.deepEqual(r, { layer: "flotilla", profile: "doubao" });
});

test("parseFlotillaTarget: 'flotilla:deepseek-harness' returns profile (in whitelist)", () => {
  const r = parseFlotillaTarget("flotilla:deepseek-harness");
  assert.deepEqual(r, { layer: "flotilla", profile: "deepseek-harness" });
});

test("parseFlotillaTarget: 'flotilla:nope' returns null (unknown profile)", () => {
  const r = parseFlotillaTarget("flotilla:nope");
  assert.equal(r, null);
});

test("parseFlotillaTarget: 'claude-code' returns null (not a flotilla target)", () => {
  const r = parseFlotillaTarget("claude-code");
  assert.equal(r, null);
});

test("parseFlotillaTarget: 'flotilla:' (empty profile) returns null", () => {
  const r = parseFlotillaTarget("flotilla:");
  assert.equal(r, null);
});

test("parseFlotillaTarget: 'flotilla: claude-code' (with space) returns profile", () => {
  const r = parseFlotillaTarget("flotilla: claude-code");
  assert.deepEqual(r, { layer: "flotilla", profile: "claude-code" });
});

test("parseFlotillaTarget: all catalog profiles are accepted", () => {
  const profiles = [
    "claude-code", "codex", "cursor", "deepseek-harness", "doubao",
    "gemini", "hermes", "kimi", "opencode", "pi", "qoder", "qwen"
  ];
  for (const p of profiles) {
    const r = parseFlotillaTarget(`flotilla:${p}`);
    assert.deepEqual(r, { layer: "flotilla", profile: p }, `profile '${p}' should be accepted`);
  }
});