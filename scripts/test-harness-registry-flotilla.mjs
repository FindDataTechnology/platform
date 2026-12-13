#!/usr/bin/env node
// 14.2: the flotilla kind must exist at the DECLARATION door — registry kind,
// hostability (no ACP argv needed, profile checked against the catalog), and a
// structured refusal when the runtime factory is not wired (never a silent
// fallback to the plain ACP lane).
//
//   node --test scripts/test-harness-registry-flotilla.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createHarnessRegistry, harnessRoute, hostabilityVerdict } from "../agent-runner/harness/registry.js";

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

// ── 14.3: descriptor harness → hosted lane → profile (the production link) ──

test("hosts(): a profile-qualified declaration is hostable, an unknown profile is not", () => {
  const r = createHarnessRegistry({ acpCommands: {} });
  assert.equal(r.hosts("flotilla"), true);
  assert.equal(r.hosts("flotilla:doubao"), true);
  assert.equal(r.hosts("flotilla:deepseek-harness"), true);
  assert.equal(r.hosts("flotilla:nope"), false, "unknown profile must stay unhosted");
  assert.equal(r.hosts("flotilla:"), false, "an empty profile is malformed, not the bare layer");
  assert.equal(r.hosts("claude-code"), false, "no ACP allowlist entry → not hostable");
});

test("harnessRoute(): 'flotilla:doubao' keeps its profile and resolves to the flotilla lane", () => {
  const r = createHarnessRegistry({ acpCommands: {} });
  assert.deepEqual(harnessRoute(r, "flotilla:doubao"), {
    requested: "flotilla:doubao",
    harnessName: "flotilla:doubao",
    hosted: true,
    kind: "flotilla",
  });
  assert.deepEqual(harnessRoute(r, "flotilla"), {
    requested: "flotilla",
    harnessName: "flotilla",
    hosted: true,
    kind: "flotilla",
  });
  const unknown = harnessRoute(r, "flotilla:nope");
  assert.equal(unknown.hosted, false);
  assert.equal(unknown.kind, "flotilla", "the lane is still named; hosting is the refusal");
});

test("create('flotilla:doubao') hands the factory profile 'doubao' (spec.profile link)", () => {
  const seen = [];
  const r = createHarnessRegistry({
    acpCommands: {},
    flotillaFactory: (args) => { seen.push(args); return { kind: "fake-flotilla-adapter" }; },
  });
  const spawnSpec = { cwd: "/work", flotilla: { tenantId: "t1", cellId: "c1" } };
  const adapter = r.create("flotilla:doubao", { key: "agent-1", spawnSpec });
  assert.equal(adapter.kind, "fake-flotilla-adapter");
  assert.equal(seen.length, 1);
  assert.equal(seen[0].profile, "doubao");
  assert.equal(seen[0].key, "agent-1");
  assert.deepEqual(seen[0].spawnSpec.flotilla, { tenantId: "t1", cellId: "c1" });
});

// ── production allowlist shape (review r4 must-fix #1) ──────────────────────
//
// fd-infra-deploy/all-services/prod/agent-runner-serving.yaml:223 carries
// exactly {"acp-claude-code": ["claude-code-acp"]}. The catalog registers
// `flotilla:<id>` as an alias of <id> in a second pass, so
// canonicalHarnessId("flotilla:claude-code") === "claude-code" and alias
// resolution returned the runner's `acp-claude-code` entry — the turn then ran
// on the legacy acp.js lane with no flotilla record, no lease binding and no
// `detail.flotilla` evidence. `flotilla:claude-code` is one of the two
// declaration spellings the spec and task 7.4 name.
const PROD_ALLOWLIST = { "acp-claude-code": ["claude-code-acp"] };

test("production allowlist: flotilla:claude-code is never hijacked by acp-claude-code", () => {
  const r = createHarnessRegistry({ acpCommands: PROD_ALLOWLIST });
  assert.deepEqual(harnessRoute(r, "flotilla:claude-code"), {
    requested: "flotilla:claude-code",
    harnessName: "flotilla:claude-code",
    hosted: true,
    kind: "flotilla",
  });
  assert.equal(r.hosts("flotilla:claude-code"), true);
  // The negative control in the same allowlist: the legacy descriptor must
  // still bind to the runner's ACP entry — the fix narrows nothing else.
  assert.deepEqual(harnessRoute(r, "claude-code"), {
    requested: "claude-code",
    harnessName: "acp-claude-code",
    hosted: true,
    kind: "acp",
  });
  // An unknown profile stays unhosted on its own lane; it is not rerouted to
  // the ACP entry either.
  const unknown = harnessRoute(r, "flotilla:nope");
  assert.equal(unknown.hosted, false);
  assert.equal(unknown.harnessName, "flotilla:nope");
  assert.equal(unknown.kind, "flotilla");
});

test("production allowlist: create('flotilla:claude-code') keeps profile 'claude-code'", () => {
  const seen = [];
  const r = createHarnessRegistry({
    acpCommands: PROD_ALLOWLIST,
    flotillaFactory: (args) => { seen.push(args); return { kind: "fake-flotilla-adapter" }; },
  });
  r.create("flotilla:claude-code", { key: "agent-2", spawnSpec: {} });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].profile, "claude-code");
});
