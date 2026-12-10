// pack-memory-scope-runtime 1.1 — `store.home` resolves to a PROJECT under the
// token's own root, and never to an address.
//
// The two halves of the rule are proved separately because they fail for
// different reasons:
//
//   · the enum chooses a partition (fleet → shared, member → <agent>, person →
//     u/<user>), with the root coming from identity;
//   · every address form is refused BEFORE any path arithmetic, and refused with
//     the `store_home_addressed` code so the author reads "that is an address",
//     not "unknown word".
//
// Negative arms are the load-bearing ones: a member token declaring `person` must
// be refused (not silently routed to the nearest partition), and an id that
// carries a separator or a root prefix must not be able to reshape the namespace.
//
//   node --test openspec/changes/pack-memory-scope-runtime/tests/

import test from "node:test";
import assert from "node:assert/strict";

import { HOMES_BY_TOKEN_FAMILY, TOKEN_FAMILIES, resolveStoreHome } from "../../../../lib/pack-memory.js";

const MEMBER = { family: "member", packId: "tide", agentId: "tide-implementer" };
const PERSON = { family: "person", user: "alice" };

/** The one invariant every successful resolution carries: no escape from the root. */
function assertInsideRoot(resolved, label) {
  const rootPath = resolved.root.replace("-", "/");
  assert.ok(
    resolved.namespace === rootPath || resolved.namespace.startsWith(`${rootPath}/`),
    `${label}: ${resolved.namespace} must stay under root ${resolved.root}`,
  );
  assert.ok(!resolved.namespace.includes(".."), `${label}: no traversal segment`);
  assert.ok(!resolved.namespace.includes("//"), `${label}: no empty segment`);
}

test("fleet lands in the pack's shared project, the same one for every member", () => {
  const a = resolveStoreHome({ home: "fleet", identity: MEMBER });
  const b = resolveStoreHome({ home: "fleet", identity: { ...MEMBER, agentId: "tide-reviewer" } });
  assert.equal(a.ok, true);
  assert.equal(a.root, "d-tide");
  assert.equal(a.project, "shared");
  assert.equal(a.namespace, "d/tide/shared");
  assert.equal(b.namespace, a.namespace, "two members of one pack read one shared project");
  assertInsideRoot(a, "fleet");
});

test("member lands in that member's own project, not shared", () => {
  const own = resolveStoreHome({ home: "member", identity: MEMBER });
  assert.equal(own.ok, true);
  assert.equal(own.namespace, "d/tide/tide-implementer");
  assert.notEqual(own.project, "shared");
  assert.equal(own.root, "d-tide", "root is the pack, the project is the member");
  assertInsideRoot(own, "member");
});

test("person lands on the owner root and never crosses owners", () => {
  const alice = resolveStoreHome({ home: "person", identity: PERSON });
  const bob = resolveStoreHome({ home: "person", identity: { family: "person", user: "bob" } });
  assert.equal(alice.ok, true);
  assert.equal(alice.root, "u-alice");
  assert.equal(alice.namespace, "u/alice");
  assert.equal(alice.project, null, "the person root is the project");
  assert.equal(bob.namespace, "u/bob");
  assert.notEqual(alice.namespace, bob.namespace);
  assertInsideRoot(alice, "person");
});

test("the namespace pair is a property of the identity, not of the chosen home", () => {
  // A member whose home is the shared project still owns a project: a read filter
  // must be able to ask for both sides without re-deriving them.
  const fleet = resolveStoreHome({ home: "fleet", identity: MEMBER });
  assert.deepEqual(fleet.namespaces, { own: "d/tide/tide-implementer", shared: "d/tide/shared" });

  const own = resolveStoreHome({ home: "member", identity: MEMBER });
  assert.deepEqual(own.namespaces, fleet.namespaces);

  const person = resolveStoreHome({ home: "person", identity: PERSON });
  assert.deepEqual(person.namespaces, { own: "u/alice", shared: null }, "a person token has no pack");
});

test("a member token declaring person is refused, naming family and declaration", () => {
  const refused = resolveStoreHome({ home: "person", identity: MEMBER });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "store_home_family_mismatch");
  assert.match(refused.error, /family=member/);
  assert.match(refused.error, /"person"/);
  assert.equal(refused.namespaces, null, "a refused resolution hands out no namespace");
  assert.equal(refused.root, undefined);
});

test("a person token declaring member is refused instead of borrowing a pack", () => {
  const refused = resolveStoreHome({ home: "member", identity: PERSON });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "store_home_family_mismatch");
  assert.match(refused.error, /family=person/);
});

test("every address form is refused with the address code, before any path math", () => {
  const addresses = ["d-mypack", "u-alice", "d/mypack/agentA", "/var/lib/fd-memory/u-alice", "sqlite:///x.db", "nested.d/x"];
  for (const home of addresses) {
    const refused = resolveStoreHome({ home, identity: MEMBER });
    assert.equal(refused.ok, false, `${home}: refused`);
    assert.equal(refused.code, "store_home_addressed", `${home}: address code, not "unknown enum"`);
    assert.equal(refused.code === "store_home_invalid", false, `${home}: must not hide behind the enum error`);
  }
});

test("a real enum is required: an unknown word is refused as an enum, not as an address", () => {
  const refused = resolveStoreHome({ home: "project", identity: MEMBER });
  assert.equal(refused.code, "store_home_invalid");
});

test("an identity that cannot supply the partition's id is refused, never guessed", () => {
  const noAgent = resolveStoreHome({ home: "member", identity: { family: "member", packId: "tide" } });
  assert.equal(noAgent.ok, false);
  assert.equal(noAgent.code, "identity_missing");

  const noPack = resolveStoreHome({ home: "fleet", identity: { family: "member", agentId: "x" } });
  assert.equal(noPack.code, "identity_missing");

  const noUser = resolveStoreHome({ home: "person", identity: { family: "person" } });
  assert.equal(noUser.code, "identity_missing");
});

test("ids that could reshape the namespace are refused", () => {
  for (const identity of [
    { family: "member", packId: "../etc", agentId: "a" },
    { family: "member", packId: "tide", agentId: "a/b" },
    { family: "member", packId: "d-tide", agentId: "a" },
    { family: "member", packId: "tide", agentId: "a..b" },
    { family: "person", user: "u-alice" },
  ]) {
    const refused = resolveStoreHome({ home: identity.family === "person" ? "person" : "member", identity });
    assert.equal(refused.ok, false, JSON.stringify(identity));
    assert.equal(refused.code, "identity_segment_invalid", JSON.stringify(identity));
  }
});

test("an unusable family is named instead of defaulting to a store", () => {
  for (const identity of [undefined, null, {}, { family: "owner" }]) {
    const refused = resolveStoreHome({ home: "fleet", identity });
    assert.equal(refused.ok, false);
    assert.equal(refused.code, "identity_invalid", JSON.stringify(identity));
    assert.equal(refused.namespaces, null);
  }
});

test("the family vocabulary stays closed and smaller than the home vocabulary", () => {
  assert.deepEqual([...TOKEN_FAMILIES], ["fleet", "member", "person"]);
  for (const family of TOKEN_FAMILIES) {
    assert.ok(HOMES_BY_TOKEN_FAMILY[family].length > 0, `${family}: resolves something`);
  }
  assert.deepEqual([...HOMES_BY_TOKEN_FAMILY.person], ["person"], "a person token owns exactly one root");
});
