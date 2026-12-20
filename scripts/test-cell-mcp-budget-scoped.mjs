#!/usr/bin/env node
// ── Budget AFTER scope: private-only pruning (cell-mcp-scoped-isolation 4.1–4.4)
//
// The scoped compose unions private servers from every active preset. Without
// a budget the union blows dsh's serial 60s MCP init and the whole cell stops
// starting; with the wrong budget it would prune the shared baseline that every
// session needs. `prunePrivateToBudget` is the pure policy:
//
//   - count AFTER scope filtering, distinct `registryName` (via mcpNamesOf)
//   - hard 30 / soft 22 (existing defaults)
//   - deterministic priority: running/streaming session (3) > default preset
//     (2) > other active preset (1) > inactive (0); equal tiers break by name
//   - dropped servers are named one by one with a reason
//   - shared NEVER participates, even if it leaks into privateNames
//   - an over-limit shared baseline only warns; it is never pruned
//   - `installBudgetVerdict` (install-face entry) keeps its old behavior
//
//   node --test scripts/test-cell-mcp-budget-scoped.mjs

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_MCP_HARD_LIMIT,
  DEFAULT_MCP_SOFT_LIMIT,
  installBudgetVerdict,
  mcpBudgetCheck,
  mcpNamesOf,
  prunePrivateToBudget,
} from "../lib/cell-mcp-budget.js";

const names = (n, prefix = "p") =>
  Array.from({ length: n }, (_, i) => `${prefix}-${String(i).padStart(2, "0")}`);
const manifest = (...registryNames) => ({ mcpServers: registryNames.map((registryName) => ({ registryName })) });
const cleanEnv = () => {
  const env = {};
  for (const k of ["CELL_MCP_BUDGET", "CELL_MCP_HARD_LIMIT", "CELL_MCP_SOFT_LIMIT", "MCP_SCOPE_MODE"]) delete env[k];
  return env;
};

test("defaults are the documented hard 30 / soft 22", () => {
  assert.equal(DEFAULT_MCP_HARD_LIMIT, 30);
  assert.equal(DEFAULT_MCP_SOFT_LIMIT, 22);
});

test("31 private servers → exactly ONE lowest-priority server is dropped; shared stays whole", () => {
  const privateNames = names(31);
  const shared = ["s-shared-a", "s-shared-b", "s-shared-c"];
  const priorities = Object.fromEntries(privateNames.map((n) => [n, 1]));
  priorities["p-30"] = 0; // the streaming/default tiers all beat this one
  const out = prunePrivateToBudget({
    privateNames: [...privateNames, ...shared, "p-00"], // duplicates + shared leakage
    priorities,
    sharedNames: shared,
    env: cleanEnv(),
  });
  assert.equal(out.level, "hard");
  assert.equal(out.privateCount, 31, "distinct private only; shared never counted");
  assert.equal(out.kept.length, 30);
  assert.deepEqual(out.pruned.map((d) => d.name), ["p-30"]);
  assert.match(out.pruned[0].reason, /hard limit 30/);
  assert.match(out.pruned[0].reason, /priority 0/);
  assert.equal(out.kept.includes("p-00"), true, "the duplicated name is counted once and kept");
  for (const s of shared) assert.equal(out.kept.includes(s), false, `${s} never enters the private kept set`);
});

test("priority tiers dominate name order (streaming > default > active > inactive)", () => {
  // 31 names; the alphabetically FIRST is the least important tier, and the
  // alphabetically LAST sits in the most important tier. Tier must win.
  const privateNames = names(31);
  const priorities = Object.fromEntries(privateNames.map((n) => [n, 1]));
  priorities["p-00"] = 0; // inactive
  priorities["p-30"] = 3; // running/streaming
  const out = prunePrivateToBudget({ privateNames, priorities, env: cleanEnv() });
  assert.deepEqual(out.pruned.map((d) => d.name), ["p-00"]);
  assert.ok(out.kept.includes("p-30"));

  // Tier 2 (default preset) also beats tier 1 regardless of name.
  const tied = names(31);
  const p2 = Object.fromEntries(tied.map((n) => [n, 1]));
  p2["p-00"] = 2;
  p2["p-30"] = 1;
  const out2 = prunePrivateToBudget({ privateNames: tied, priorities: p2, env: cleanEnv() });
  assert.deepEqual(out2.pruned.map((d) => d.name), ["p-30"], "equal-tier names break by codepoint order");
});

test("soft limit (22 < n ≤ 30) warns but prunes nothing", () => {
  const out = prunePrivateToBudget({ privateNames: names(23), env: cleanEnv() });
  assert.equal(out.level, "soft");
  assert.equal(out.kept.length, 23);
  assert.deepEqual(out.pruned, []);
});

test("an over-limit shared baseline only warns; it is never pruned or counted", () => {
  const shared = names(31, "s");
  const out = prunePrivateToBudget({ privateNames: shared, sharedNames: shared, env: cleanEnv() });
  assert.equal(out.level, "ok");
  assert.equal(out.privateCount, 0);
  assert.deepEqual(out.kept, []);
  assert.deepEqual(out.pruned, []);

  // 31 shared + 20 private in scope mode: private count is 20 → under soft,
  // shared is reported protected and nothing is refused/pruned.
  const check = mcpBudgetCheck({
    existingManifests: [{ mcpServers: [...shared, ...names(20)].map((registryName) => ({ registryName })) }],
    sharedNames: shared,
    env: { MCP_SCOPE_MODE: "cell" },
  });
  assert.equal(check.level, "ok");
  assert.equal(check.privateCount, 20);
  assert.equal(check.protectedShared.length, 31);
  assert.deepEqual(check.prune, undefined);
});

test("distinct registryName counting reuses mcpNamesOf", () => {
  const union = new Set();
  for (const m of [manifest("a", "b", "a"), manifest("b", "c")]) {
    for (const n of mcpNamesOf(m)) union.add(n);
  }
  assert.deepEqual([...union].sort(), ["a", "b", "c"]);
  const out = prunePrivateToBudget({ privateNames: [...union, ...union], env: cleanEnv() });
  assert.equal(out.privateCount, 3);
});

test("installBudgetVerdict keeps its pre-change policy", () => {
  // Already over the hard limit and this pack adds no new server → install is
  // allowed with a warning (the repair path).
  const over = [manifest(...names(31))];
  const noAdd = installBudgetVerdict({ existingManifests: over, incomingManifest: manifest("p-00"), env: cleanEnv() });
  assert.equal(noAdd.level, "hard");
  assert.equal(noAdd.refuse, false);
  assert.match(noAdd.message, /adds no new MCP server/);

  // Adding a 32nd server at the ceiling → refused.
  const adds = installBudgetVerdict({ existingManifests: over, incomingManifest: manifest("brand-new"), env: cleanEnv() });
  assert.equal(adds.level, "hard");
  assert.equal(adds.refuse, true);
  assert.deepEqual(adds.added, ["brand-new"]);

  // Soft is advisory.
  const soft = installBudgetVerdict({ existingManifests: [manifest(...names(25))], env: cleanEnv() });
  assert.equal(soft.level, "soft");
  assert.equal(soft.refuse, false);

  // The documented rollback point still disables the gate.
  const disabled = installBudgetVerdict({
    existingManifests: over,
    incomingManifest: manifest("brand-new"),
    env: { CELL_MCP_BUDGET: "off" },
  });
  assert.equal(disabled.level, "disabled");
  assert.equal(disabled.refuse, false);
  assert.equal(disabled.disabled, true);

  // Scope mode: shared baseline is exempt, so a cell with 31 shared + 1 new
  // private server is NOT refused (private count 1).
  const scoped = installBudgetVerdict({
    existingManifests: [manifest(...names(31, "s"))],
    incomingManifest: manifest("one-private"),
    sharedNames: names(31, "s"),
    env: { MCP_SCOPE_MODE: "cell" },
  });
  assert.equal(scoped.level, "ok");
  assert.equal(scoped.refuse, false);
  assert.equal(scoped.privateCount, 1);
});
