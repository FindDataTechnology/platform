// pack-memory-scope-runtime 1.2 / 5.2 — the read face's three states, composed.
//
// `declared` / `effective` / `enforced` answer three different questions, and the
// only thing a UI may render as "in force" is `enforced` carrying a real value:
//
//   declared   what a manifest (or a more specific level) wrote
//   effective  what the chain resolves to
//   enforced   what the data plane actually applies — a value, or legacy /
//              unverified / denied
//
// Two compositions are load-bearing here:
//
//   · declared `shared` + no pack rw → declared=shared / effective=none /
//     enforced=denied, and the key is NOT in `inForce` (task 5.2 — the row must
//     not read as "it works because I declared it");
//   · declared with no data-plane consumer → `unverified`, in `heldBack`, while
//     `executed` keeps reporting the paas-measured truth (D4 — declaring is not
//     applying).
//
//   node --test openspec/changes/pack-memory-scope-runtime/tests/

import test from "node:test";
import assert from "node:assert/strict";

import {
  EXECUTED_MEMORY_SUBKEYS,
  MEMORY_ENFORCEMENT_STATES,
  MEMORY_SUBKEYS,
  SCOPE_RUNTIME_SUBKEYS,
  describeMemoryScope,
  isEnforcedValue,
} from "../../../../lib/pack-memory.js";

/** What the tide team declares (tasks 4.1): one pack block, per-role authority. */
const TIDE_PACK = {
  store: { home: "member" },
  read: { scope: "own+shared" },
  write: { authority: "private" },
  process: { distill: "on" },
};

const MEMBER = { family: "member", packId: "tide", agentId: "tide-implementer" };
const CONDUCTOR = { family: "member", packId: "tide", agentId: "tide-dispatch" };

test("an undeclared pack reads as legacy on every axis, with nothing in force", () => {
  const face = describeMemoryScope({ levels: [], enforcedBy: SCOPE_RUNTIME_SUBKEYS });
  for (const sub of MEMORY_SUBKEYS) {
    assert.equal(face.rows[sub].declared, null, `${sub}: nothing declared`);
    assert.equal(face.rows[sub].enforced, MEMORY_ENFORCEMENT_STATES.LEGACY, `${sub}: legacy, not "in force"`);
    assert.equal(isEnforcedValue(face.rows[sub].enforced), false, `${sub}: renders as a sentinel`);
  }
  assert.deepEqual(face.inForce, [], "legacy is not a declared rule");
  assert.deepEqual(face.heldBack, [], "nothing was held back: nothing was promised");
});

test("a wired declaration lands in inForce; the counters stay held back", () => {
  const face = describeMemoryScope({
    levels: [["pack", { ...TIDE_PACK, process: { distill: "on", cold_after_days: 90 } }]],
    identity: MEMBER,
    enforcedBy: SCOPE_RUNTIME_SUBKEYS,
  });
  for (const sub of ["store.home", "read.scope", "write.authority"]) {
    assert.equal(isEnforcedValue(face.rows[sub].enforced), true, `${sub}: enforced value`);
    assert.ok(face.inForce.includes(sub), `${sub}: listed as in force`);
  }
  // `read.budget` is NOT declared by this pack, so it resolves from the platform
  // default and applies no narrowing: legacy, exactly like an undeclared key
  // (D6). Declared and defaulted are different facts even when both resolve.
  assert.equal(face.rows["read.budget"].declared, null);
  assert.equal(face.rows["read.budget"].effective, 1200);
  assert.equal(face.rows["read.budget"].enforced, MEMORY_ENFORCEMENT_STATES.LEGACY);
  assert.equal(face.inForce.includes("read.budget"), false);
  assert.deepEqual(face.rows["store.home"], {
    declared: "member",
    inherited_from: "pack",
    effective: "member",
    executed: false,
    enforced: "member",
  });
  // cold_after_days has no eviction pass, so declaring it must not put it in force.
  assert.equal(face.rows["process.cold_after_days"].enforced, MEMORY_ENFORCEMENT_STATES.UNVERIFIED);
  const held = face.heldBack.find((row) => row.sub === "process.cold_after_days");
  assert.ok(held, "the declared-but-unapplied key is surfaced");
  assert.match(held.why, /no data-plane consumer/);
  assert.equal(face.inForce.includes("process.cold_after_days"), false);
});

test("without a wired caller the same declaration reports unverified, not in force", () => {
  // Default `enforcedBy` is the MEASURED set: paas has no consumer for store.home
  // or write.authority yet, and the read face must not pretend otherwise.
  const face = describeMemoryScope({ levels: [["pack", TIDE_PACK]] });
  assert.equal(face.rows["store.home"].effective, "member", "the declaration resolves");
  assert.equal(face.rows["store.home"].enforced, MEMORY_ENFORCEMENT_STATES.UNVERIFIED, "but is not applied");
  assert.equal(face.rows["write.authority"].enforced, MEMORY_ENFORCEMENT_STATES.UNVERIFIED);
  assert.equal(face.rows["read.scope"].enforced, "own+shared", "the injector really does read this one");
  assert.equal(face.inForce.includes("store.home"), false);
  assert.ok(face.heldBack.some((row) => row.sub === "store.home"));
});

test("declared shared + no pack rw: declared shared / effective none / enforced denied", () => {
  const face = describeMemoryScope({
    levels: [["pack", { write: { authority: "shared" } }]],
    grant: { packRw: false },
    enforcedBy: SCOPE_RUNTIME_SUBKEYS,
  });
  const row = face.rows["write.authority"];
  assert.equal(row.declared, "shared");
  assert.equal(row.effective, "none");
  assert.equal(row.enforced, MEMORY_ENFORCEMENT_STATES.DENIED);
  assert.equal(isEnforcedValue(row.enforced), false, 'the row must not read "already in force"');
  assert.equal(face.inForce.includes("write.authority"), false);

  const held = face.heldBack.find((entry) => entry.sub === "write.authority");
  assert.ok(held);
  assert.match(held.why, /grant is narrower/);

  // The write verdict and the row agree: one 403, one row, same three values.
  assert.equal(face.write.allowed, false);
  assert.equal(face.write.status, 403);
  assert.equal(face.write.declared, row.declared);
  assert.equal(face.write.effective, row.effective);
  assert.equal(face.write.enforced, row.enforced);

  // Other axes are untouched by the refusal.
  assert.equal(face.rows["store.home"].enforced, MEMORY_ENFORCEMENT_STATES.LEGACY);
});

test("per-role authority: the conductor widens, the worker does not, both enforced", () => {
  const conductor = describeMemoryScope({
    levels: [["agent", { write: { authority: "shared" } }], ["pack", TIDE_PACK]],
    identity: CONDUCTOR,
    enforcedBy: SCOPE_RUNTIME_SUBKEYS,
  });
  const worker = describeMemoryScope({
    levels: [["agent", { write: { authority: "private" } }], ["pack", TIDE_PACK]],
    identity: MEMBER,
    enforcedBy: SCOPE_RUNTIME_SUBKEYS,
  });
  assert.equal(conductor.rows["write.authority"].declared, "shared");
  assert.equal(conductor.rows["write.authority"].enforced, "shared");
  assert.equal(conductor.write.allowed, true);

  assert.equal(worker.rows["write.authority"].declared, "private");
  assert.equal(worker.rows["write.authority"].enforced, "private");
  assert.equal(worker.write.allowed, false);
  assert.equal(worker.write.code, "write_authority_private");

  // Same pack, two roles, two answers: the reconciliation face exists.
  assert.notEqual(conductor.rows["write.authority"].enforced, worker.rows["write.authority"].enforced);
});

test("the store decision is carried on the same face, from the same identity", () => {
  const face = describeMemoryScope({
    levels: [["agent", { store: { home: "fleet" } }], ["pack", TIDE_PACK]],
    identity: MEMBER,
    enforcedBy: SCOPE_RUNTIME_SUBKEYS,
  });
  assert.equal(face.store.ok, true);
  assert.equal(face.store.namespace, "d/tide/shared", "the agent switched its landing partition");
  assert.deepEqual(face.store.namespaces, { own: "d/tide/tide-implementer", shared: "d/tide/shared" });
});

test("a refused store declaration reaches the face as a refusal, not a namespace", () => {
  const face = describeMemoryScope({
    levels: [["pack", { store: { home: "d-tide" } }]],
    identity: MEMBER,
    enforcedBy: SCOPE_RUNTIME_SUBKEYS,
  });
  assert.equal(face.store.ok, false);
  assert.equal(face.store.code, "store_home_addressed");
  assert.equal(face.store.namespace, undefined);
});

test("read.injected follows the switch, and `off` never means deleted", () => {
  const on = describeMemoryScope({ levels: [["pack", TIDE_PACK]] });
  assert.deepEqual(on.read, { scope: "own+shared", budget: 1200, injected: true });

  const off = describeMemoryScope({ levels: [["pack", { read: { scope: "off" } }]] });
  assert.equal(off.read.injected, false);
  assert.equal(off.read.scope, "off");
});

test("the two consumer sets stay separate: executed is measured, enforced is claimed", () => {
  for (const sub of SCOPE_RUNTIME_SUBKEYS) {
    assert.ok(MEMORY_SUBKEYS.includes(sub), `${sub}: a real sub-key`);
  }
  // The measured column must NOT have been widened to match the claim — if a
  // future change wires these for real, this test is where that gets recorded.
  assert.deepEqual([...EXECUTED_MEMORY_SUBKEYS].sort(), ["process.distill", "read.budget", "read.scope"]);

  const face = describeMemoryScope({ levels: [["pack", TIDE_PACK]], enforcedBy: SCOPE_RUNTIME_SUBKEYS });
  assert.equal(face.rows["store.home"].executed, false);
  assert.equal(face.rows["write.authority"].executed, false);
  assert.deepEqual(face.unexecuted, ["store.home", "write.authority"], "declared and still not consumed here");
});
