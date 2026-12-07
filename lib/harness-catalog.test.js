// harness-catalog —— 单一 harness 注册表的不变量红绿对照
// (openspec: unify-harness-capability-domain, spec harness-catalog)
//
// Run: node --test lib/harness-catalog.test.js

import assert from "node:assert/strict";
import { test } from "node:test";

const {
  HARNESS_CATALOG,
  canonicalHarnessId,
  getHarness,
  harnessesWithFacet,
  installHarnessIds,
  executeHarnessIds,
  validateHarnessCatalog,
  ADVISORY_CAPABILITIES,
  CAPABILITY_CONSUMERS,
} = await import("./harness-catalog.js");

test("catalog satisfies its own invariants", () => {
  assert.deepEqual(validateHarnessCatalog(), []);
});

test("every record has at least one facet", () => {
  for (const h of HARNESS_CATALOG.harnesses) {
    assert.ok(h.install || h.execute, `${h.id} has neither facet`);
  }
});

test("install ids are the 13 editor targets", () => {
  const ids = installHarnessIds();
  assert.equal(ids.length, 13);
  assert.ok(ids.includes("claude-code"));
  assert.ok(ids.includes("trae"));
  assert.ok(!ids.includes("dsh"), "dsh is execute-only");
});

test("execute ids include the default dsh harness and the ACP-mapped claude-code", () => {
  const ids = executeHarnessIds();
  assert.deepEqual(ids.sort(), ["claude-code", "cursor", "dsh"]);
  assert.ok(harnessesWithFacet("execute").every((h) => ["dsh", "acp", "cursor-agent", "cli"].includes(h.execute.adapter)));
});

test("aliases and runner names resolve to the canonical id", () => {
  assert.equal(canonicalHarnessId("acp-claude-code"), "claude-code");
  assert.equal(canonicalHarnessId("claude-code"), "claude-code");
  assert.equal(canonicalHarnessId("dsh"), "dsh");
  assert.equal(canonicalHarnessId("does-not-exist"), null);
  assert.equal(getHarness("acp-claude-code").id, "claude-code");
});

test("a GUI-only install target is not an execution harness", () => {
  for (const id of ["zcode", "qoder"]) {
    assert.equal(getHarness(id).execute, null, `${id} must not claim an execute facet`);
  }
});

test("every execute.capabilities key is advisory or has a consumer", () => {
  const registered = new Set([...ADVISORY_CAPABILITIES, ...CAPABILITY_CONSUMERS]);
  for (const h of HARNESS_CATALOG.harnesses) {
    for (const key of Object.keys(h.execute?.capabilities ?? {})) {
      assert.ok(registered.has(key), `capability '${key}' (${h.id}) is neither consumed nor registered advisory`);
    }
  }
  // Red control: a new key not in either set must be rejected by the same check.
  const unknown = "someNewFlag";
  assert.equal(registered.has(unknown), false, "an unregistered capability key must not pass the guard");
});
