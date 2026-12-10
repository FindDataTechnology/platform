#!/usr/bin/env node
// 14.2: the flotilla kind must exist at the DECLARATION door — registry kind,
// hostability (no ACP argv needed, profile checked against the catalog), and a
// structured refusal when the runtime factory is not wired (never a silent
// fallback to the plain ACP lane).
//
//   node --test scripts/test-harness-registry-flotilla.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createHarnessRegistry, hostabilityVerdict } from "../agent-runner/harness/registry.js";

test("registry declares the flotilla kind, including the flotilla:<profile> spelling", () => {
  const r = createHarnessRegistry({ acpCommands: {} });
  assert.equal(r.kindOf("flotilla"), "flotilla");
  assert.equal(r.kindOf("flotilla:doubao"), "flotilla");
  assert.equal(r.kindOf("flotilla:deepseek-harness"), "flotilla");
  assert.equal(r.kindOf("dsh"), "dsh");
});

test("hostability: flotilla needs no ACP argv; profiles are checked against the catalog", () => {
  assert.equal(hostabilityVerdict("flotilla", { acpCommands: {} }).hosted, true);
  assert.equal(hostabilityVerdict("flotilla:doubao", { acpCommands: {} }).hosted, true);
  assert.equal(hostabilityVerdict("flotilla:deepseek-harness", { acpCommands: {} }).hosted, true);
  const bad = hostabilityVerdict("flotilla:nope", { acpCommands: {} });
  assert.equal(bad.hosted, false);
  assert.match(bad.reason, /not in the catalog's flotilla\.profiles/);
});

test("create() without a wired factory refuses honestly (no silent ACP fallback)", () => {
  const r = createHarnessRegistry({ acpCommands: {} });
  assert.throws(
    () => r.create("flotilla", { key: "k", spawnSpec: {} }),
    (e) => e.code === "UNSUPPORTED_HARNESS" && /flotilla harness factory was not wired/.test(e.message),
  );
});
