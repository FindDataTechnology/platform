// Harness name canonicalization unit tests (canonicalize-harness-names)
//
//   node --test test/canonicalize-harness-names.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { sameHarness, canonicalHarnessId } from "../lib/harness-catalog.js";

test("claude-code vs acp-claude-code → same (alias)", () => {
  const v = sameHarness("claude-code", "acp-claude-code");
  assert.equal(v.same, true);
  assert.equal(v.normalized, true);
});

test("dsh vs claude-code → not same", () => {
  const v = sameHarness("dsh", "claude-code");
  assert.equal(v.same, false);
});

test("foo vs foo → same, not normalized", () => {
  const v = sameHarness("foo", "foo");
  assert.equal(v.same, true);
  assert.equal(v.normalized, false);
});

test("cursor-agent vs cursor → same (alias)", () => {
  const v = sameHarness("cursor-agent", "cursor");
  assert.equal(v.same, true);
  assert.equal(v.normalized, true);
});

test("canonicalHarnessId resolves known aliases", () => {
  assert.equal(canonicalHarnessId("acp-claude-code"), "claude-code");
  assert.equal(canonicalHarnessId("claude-code"), "claude-code");
  assert.equal(canonicalHarnessId("cursor-agent"), "cursor");
  assert.equal(canonicalHarnessId("dsh"), "dsh");
  assert.equal(canonicalHarnessId("unknown"), null);
});

test("sameHarness: unknown name vs known alias → not same", () => {
  const v = sameHarness("unknown", "acp-claude-code");
  assert.equal(v.same, false);
  assert.equal(v.normalized, true);
});

test("sameHarness: both unknown but equal → same", () => {
  const v = sameHarness("foo", "foo");
  assert.equal(v.same, true);
  assert.equal(v.normalized, false);
});