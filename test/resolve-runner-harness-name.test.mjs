// Runner-side harness name resolution (harness-catalog-runner-name)
//
//   node --test test/resolve-runner-harness-name.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createHarnessRegistry } from "../agent-runner/harness/registry.js";

const reg = createHarnessRegistry({ acpCommands: { "acp-claude-code": ["claude-code-acp"] } });

test("catalog id resolves to the runner-side name", () => {
  assert.equal(reg.resolveName("claude-code"), "acp-claude-code");
  // The resolved name is hostable — the exact check manager's preflight makes.
  assert.ok(reg.names().includes(reg.resolveName("claude-code")));
});

test("runner-side name resolves to itself", () => {
  assert.equal(reg.resolveName("acp-claude-code"), "acp-claude-code");
});

test("default dsh stays dsh", () => {
  assert.equal(reg.resolveName("dsh"), "dsh");
});

test("unknown name passes through unchanged (preflight still refuses)", () => {
  const resolved = reg.resolveName("not-a-harness");
  assert.equal(resolved, "not-a-harness");
  assert.equal(reg.names().includes(resolved), false);
});

test("known catalog id with no runner entry passes through (not hosted here)", () => {
  // zcode is install-only in the catalog; this runner hosts no execute entry.
  assert.equal(reg.resolveName("zcode"), "zcode");
  assert.equal(reg.names().includes("zcode"), false);
});
