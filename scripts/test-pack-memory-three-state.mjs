// pack-memory-scope-runtime 1.2 — declared / effective / enforced.
//
// The row has to answer three different questions, and a refactor that folds any
// two of them back together is the defect this test exists to catch:
//
//   declared   what the manifest (or a more specific level) wrote
//   effective  what that declaration chain resolves to
//   enforced   what the data plane actually applies — a value, or one of
//              "legacy" / "unverified" / "denied"
//
// The load-bearing negative arm is a DECLARED key with NO consumer: `effective`
// is `member` while `enforced` is `unverified`. That row must not read as "the
// team stores in its member partition". `executed` (the paas-local consumer
// column) is kept alongside so existing callers do not change meaning.
//
//   node --test scripts/test-pack-memory-three-state.mjs

import test from "node:test";
import assert from "node:assert/strict";

import {
  EXECUTED_MEMORY_SUBKEYS,
  MEMORY_ENFORCEMENT_STATES,
  MEMORY_SUBKEYS,
  isEnforcedValue,
  memoryRows,
  resolveReadPolicy,
  validateAgentMemory,
  validateMemoryBlock,
} from "../lib/pack-memory.js";

/** The tide declaration this change makes live (pack-memory-scope-runtime 4.1). */
const TIDE = {
  store: { home: "member" },
  read: { scope: "own+shared" },
  write: { authority: "private" },
};

/**
 * The sub-keys the fd-memory data plane applies once tasks 1.1 / 3.1 of the
 * surrounding change land: storage partition, read filter, write gate, plus the
 * already-wired read budget and the pack-root processor switch.
 *
 * Passed explicitly because this module defaults to the MEASURED set — a key
 * whose consumer has not shipped must keep reporting `unverified`, not a rule.
 */
const TIDE_DATA_PLANE = ["store.home", "read.scope", "read.budget", "write.authority", "process.distill"];

const ROW_KEYS = ["declared", "inherited_from", "effective", "executed", "enforced"];

test("every row carries all five columns in the same order", () => {
  const rows = memoryRows([["pack", {}]]);
  assert.deepEqual(Object.keys(rows), [...MEMORY_SUBKEYS], "one row per sub-key, axis order");
  for (const sub of MEMORY_SUBKEYS) {
    assert.deepEqual(Object.keys(rows[sub]), ROW_KEYS, `${sub}: five columns`);
  }
});

test("an undeclared pack stays legacy: declared null, no enforced narrowing", () => {
  const rows = memoryRows([]);
  for (const sub of MEMORY_SUBKEYS) {
    assert.equal(rows[sub].declared, null, `${sub}: nothing declared`);
    assert.equal(
      rows[sub].enforced,
      MEMORY_ENFORCEMENT_STATES.LEGACY,
      `${sub}: undeclared ⇒ legacy, never "in force"`,
    );
    assert.notEqual(rows[sub].enforced, MEMORY_ENFORCEMENT_STATES.UNVERIFIED, `${sub}: legacy is not unverified`);
  }
  // Legacy says nothing about what the platform default resolves to — the two
  // columns stay independent facts.
  assert.equal(rows["store.home"].effective, "fleet");
  assert.equal(rows["read.scope"].effective, "own+shared");
  assert.equal(rows["write.authority"].effective, null, "authority has no platform default");
  // The paas-local consumer column is untouched by the new column.
  assert.equal(rows["read.scope"].executed, true);
  assert.equal(rows["store.home"].executed, false);
});

test("declaring member resolves to member but is unverified until a consumer exists", () => {
  const rows = memoryRows([["pack", TIDE]]);
  // read.scope has a consumer in this repo (the fleet-context injector) even
  // under the MEASURED default, so it is enforced while store.home is not.
  assert.equal(rows["read.scope"].declared, "own+shared");
  assert.equal(rows["read.scope"].effective, "own+shared");
  assert.equal(rows["read.scope"].enforced, "own+shared");
  assert.equal(rows["store.home"].declared, "member");
  assert.equal(rows["store.home"].effective, "member");
  assert.equal(
    rows["store.home"].enforced,
    MEMORY_ENFORCEMENT_STATES.UNVERIFIED,
    "resolving to member and applying member are different facts",
  );
  assert.equal(rows["write.authority"].declared, "private");
  assert.equal(rows["write.authority"].effective, "private");
  assert.equal(rows["write.authority"].enforced, MEMORY_ENFORCEMENT_STATES.UNVERIFIED);
  assert.equal(isEnforcedValue(rows["store.home"].enforced), false);
  assert.equal(isEnforcedValue(rows["read.scope"].enforced), true);
});

test("with the data plane the change ships, declared values become enforced values", () => {
  const rows = memoryRows([["pack", TIDE]], { enforcedBy: TIDE_DATA_PLANE });
  for (const sub of ["store.home", "read.scope", "write.authority"]) {
    assert.equal(rows[sub].enforced, rows[sub].effective, `${sub}: enforced == effective`);
    assert.equal(isEnforcedValue(rows[sub].enforced), true, `${sub}: a real value, not a sentinel`);
  }
  assert.equal(rows["store.home"].enforced, "member");
  assert.equal(rows["write.authority"].enforced, "private");
  // The process counters remain declared-but-unexecuted by the data plane too:
  // their absence from the data-plane set is what keeps them honest.
  const counters = memoryRows([["pack", { process: { cold_after_days: 90 } }]], { enforcedBy: TIDE_DATA_PLANE });
  assert.equal(counters["process.cold_after_days"].enforced, MEMORY_ENFORCEMENT_STATES.UNVERIFIED);
});

test("per-role authority narrows the pack default and reports from the agent level", () => {
  // Same shape the tide roles pack now declares: pack default private, the two
  // decision-making roles widen to shared.
  const pack = TIDE;
  const conductor = memoryRows(
    [["agent", { write: { authority: "shared" } }], ["pack", pack]],
    { enforcedBy: TIDE_DATA_PLANE },
  );
  const worker = memoryRows(
    [["agent", { write: { authority: "private" } }], ["pack", pack]],
    { enforcedBy: TIDE_DATA_PLANE },
  );
  assert.equal(conductor["write.authority"].declared, "shared");
  assert.equal(conductor["write.authority"].effective, "shared");
  assert.equal(conductor["write.authority"].inherited_from, "agent");
  assert.equal(conductor["write.authority"].enforced, "shared");
  assert.equal(worker["write.authority"].declared, "private");
  assert.equal(worker["write.authority"].effective, "private");
  assert.equal(worker["write.authority"].enforced, "private");
  // Same pack, two roles, two answers — the reconciliation face exists.
  assert.notEqual(conductor["write.authority"].enforced, worker["write.authority"].enforced);
});

test("a grant narrower than the declaration reports effective none / enforced denied", () => {
  // Task 5.2's shape: declared shared, no pack rw. Denial is only meaningful
  // where something was declared, so an undeclared key stays legacy.
  const rows = memoryRows([["pack", { write: { authority: "shared" } }]], {
    enforcedBy: TIDE_DATA_PLANE,
    deniedBy: ["write.authority"],
  });
  assert.equal(rows["write.authority"].declared, "shared");
  assert.equal(rows["write.authority"].effective, "none");
  assert.equal(rows["write.authority"].enforced, MEMORY_ENFORCEMENT_STATES.DENIED);
  // Other axes are untouched by the refusal.
  assert.equal(rows["store.home"].enforced, MEMORY_ENFORCEMENT_STATES.LEGACY);
  assert.equal(isEnforcedValue(rows["write.authority"].enforced), false);
});

test("resolveReadPolicy carries enforced separately from executed", () => {
  const undeclared = resolveReadPolicy({});
  assert.equal(undeclared.enforced.scope, MEMORY_ENFORCEMENT_STATES.LEGACY);
  assert.equal(undeclared.executed.scope, true, "the injector exists; nothing is declared");

  const off = resolveReadPolicy({ packManifest: { memory: { read: { scope: "off" } } } });
  assert.equal(off.scope, "off");
  assert.equal(off.enforced.scope, "off", "a declared read switch is applied");
  assert.equal(off.rows["read.scope"].enforced, "off");
});

test("the tide declaration shape validates for the pack and each role", () => {
  // Shape half of task 4.1: every block below is literally what the manifests
  // carry; the real manifests are checked with validate_manifest.py.
  assert.deepEqual(validateMemoryBlock(TIDE, "memory"), [], "pack-level declaration");
  for (const role of ["shared", "private"]) {
    assert.deepEqual(
      validateAgentMemory({ write: { authority: role } }, undefined, "agents[0].memory"),
      [],
      `agents[].memory.write.authority=${role}`,
    );
  }
  // The data plane set must not silently drop a declared axis it claims.
  for (const sub of TIDE_DATA_PLANE) {
    assert.ok(MEMORY_SUBKEYS.includes(sub), `${sub} is a real sub-key`);
  }
  assert.equal(EXECUTED_MEMORY_SUBKEYS.has("store.home"), false, "the paas-local executed set is unchanged");
});
