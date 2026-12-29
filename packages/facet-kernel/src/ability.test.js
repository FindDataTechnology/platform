import test from "node:test";
import assert from "node:assert/strict";
import {
  abilityDigest,
  canonicalJson,
  compareSemver,
  normalizeAbilityRefs,
  resolveAbilityBindings,
  satisfiesRange,
  selectVersion,
  validateAbilityManifest,
} from "./ability.js";

const base = (over = {}) => ({
  schema: "ability/1",
  id: "legal-research",
  name: "法律检索",
  description: "检索法律法规与案例并核验效力",
  version: "1.0.0",
  skills: [{ name: "research", content: "先核验效力，再给结论。" }],
  ...over,
});

test("validateAbilityManifest accepts a minimal skill ability", () => {
  assert.deepEqual(validateAbilityManifest(base()), { ok: true, errors: [] });
});

test("validateAbilityManifest rejects bad id/version and empty ability", () => {
  const r = validateAbilityManifest(base({ id: "Bad ID", version: "v1", skills: [] }));
  assert.equal(r.ok, false);
  const codes = r.errors.map((e) => e.code || e.entry);
  assert.ok(codes.includes("ABILITY_ID_INVALID"));
  assert.ok(codes.includes("ABILITY_VERSION_INVALID"));
  assert.ok(codes.includes("ABILITY_EMPTY"));
});

test("semver ranges select the highest compatible version", () => {
  const versions = ["1.0.0", "1.2.0", "1.2.3", "1.3.0", "2.0.0", "2.1.0-beta.1"];
  assert.equal(selectVersion(versions, "*"), "2.0.0");
  assert.equal(selectVersion(versions, "^1.0.0"), "1.3.0");
  assert.equal(selectVersion(versions, "~1.2.0"), "1.2.3");
  assert.equal(selectVersion(versions, "1.x"), "1.3.0");
  assert.equal(selectVersion(versions, ">=1.2.1 <1.3.0"), "1.2.3");
  assert.equal(selectVersion(versions, "2.1.0-beta.1"), "2.1.0-beta.1");
  assert.equal(satisfiesRange("1.2.3", "^1.2.0"), true);
  assert.equal(satisfiesRange("2.0.0", "^1.2.0"), false);
  assert.equal(compareSemver("1.3.0", "1.2.3") > 0, true);
});

test("normalizeAbilityRefs accepts strings and objects", () => {
  const r = normalizeAbilityRefs(["legal-research", { id: "legal-draft", range: "^1.0.0", channel: "canary" }]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.refs, [
    { id: "legal-research", range: "*", channel: null },
    { id: "legal-draft", range: "^1.0.0", channel: "canary" },
  ]);
  assert.equal(normalizeAbilityRefs([{ id: "Bad" }]).ok, false);
});

test("resolveAbilityBindings pins exact ranges and follows wildcard updates", () => {
  const v100 = base({ version: "1.0.0" });
  const v110 = base({ version: "1.1.0", skills: [{ name: "research", content: "更新后的检索指引" }] });
  const v200 = base({ version: "2.0.0" });
  const versionsById = { "legal-research": [v100, v110, v200] };
  const exact = resolveAbilityBindings({ bindings: [{ id: "legal-research", range: "1.0.0" }], versionsById, now: "2026-12-29T00:00:00Z" });
  assert.equal(exact.ok, true);
  assert.equal(exact.snapshot.abilities[0].version, "1.0.0");
  const caret = resolveAbilityBindings({ bindings: [{ id: "legal-research", range: "^1.0.0" }], versionsById });
  assert.equal(caret.snapshot.abilities[0].version, "1.1.0");
  const floating = resolveAbilityBindings({ bindings: ["legal-research"], versionsById, channelsById: { "legal-research": { stable: "1.0.0" } } });
  assert.equal(floating.snapshot.abilities[0].version, "1.0.0", "channel stable pins version when no range given");
  const updated = resolveAbilityBindings({ bindings: ["legal-research"], versionsById, channelsById: { "legal-research": { stable: "1.1.0" } } });
  assert.notEqual(updated.snapshot.digest, floating.snapshot.digest);
  assert.equal(updated.snapshot.abilities[0].digest, abilityDigest(v110));
});

test("resolveAbilityBindings reports missing ability", () => {
  const r = resolveAbilityBindings({ bindings: [{ id: "nope" }], versionsById: {} });
  assert.equal(r.ok, false);
  assert.match(r.errors[0].error, /not published/);
});

test("canonicalJson is key-order independent", () => {
  assert.equal(canonicalJson({ b: 1, a: { y: 2, x: 1 } }), canonicalJson({ a: { x: 1, y: 2 }, b: 1 }));
});

test("validateAbilityManifest validates compatibility declaration", () => {
  assert.equal(validateAbilityManifest(base({ compatibility: { breaking: true, notes: "v2 contract" } })).ok, true);
  assert.equal(validateAbilityManifest(base({ compatibility: { breaking: false } })).ok, true);
  for (const bad of ["yes", { breaking: "true" }, { notes: "no flag" }, { breaking: true, notes: 7 }]) {
    const r = validateAbilityManifest(base({ compatibility: bad }));
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.ok(r.errors.some((e) => e.entry === "compatibility" || String(e.entry || "").startsWith("compatibility.") || String(e.error).includes("compatibility")));
  }
});

test("resolveAbilityBindings skips deprecated versions for ranges and reports lifecycle on pins", () => {
  const v100 = base({ version: "1.0.0" });
  const v110 = base({ version: "1.1.0" });
  const versionsById = { "legal-research": [v100, v110] };
  const replacedBy = { abilityId: "legal-research", version: "1.1.0" };
  const lifecycleById = { "legal-research@1.0.0": { status: "deprecated", replacedBy } };

  const range = resolveAbilityBindings({ bindings: [{ id: "legal-research", range: "^1.0.0" }], versionsById, lifecycleById });
  assert.equal(range.ok, true);
  assert.equal(range.snapshot.abilities[0].version, "1.1.0");

  const pinned = resolveAbilityBindings({ bindings: [{ id: "legal-research", range: "1.0.0" }], versionsById, lifecycleById });
  assert.equal(pinned.ok, false);
  assert.equal(pinned.errors[0].lifecycle, "deprecated");
  assert.equal(pinned.errors[0].version, "1.0.0");
  assert.deepEqual(pinned.errors[0].replacedBy, replacedBy);

  const channel = resolveAbilityBindings({
    bindings: [{ id: "legal-research" }],
    versionsById,
    channelsById: { "legal-research": { stable: "1.0.0" } },
    lifecycleById,
  });
  assert.equal(channel.ok, false);
  assert.equal(channel.errors[0].lifecycle, "deprecated");

  const allDeprecated = resolveAbilityBindings({
    bindings: [{ id: "legal-research", range: "^1.0.0" }],
    versionsById,
    lifecycleById: { "legal-research@1.0.0": { status: "deprecated", replacedBy }, "legal-research@1.1.0": { status: "archived" } },
  });
  assert.equal(allDeprecated.ok, false);
  assert.equal(allDeprecated.errors[0].version, "1.1.0");
  assert.equal(allDeprecated.errors[0].lifecycle, "archived");
  assert.equal(allDeprecated.errors[0].unavailable.length, 2);
});

test("validateAbilityManifest accepts optional compatibility declaration", () => {
  assert.deepEqual(
    validateAbilityManifest(base({ compatibility: { breaking: true, notes: "契约升级：skills 结构变化" } })),
    { ok: true, errors: [] },
  );
  assert.deepEqual(validateAbilityManifest(base({ compatibility: { breaking: false } })), { ok: true, errors: [] });
});

test("validateAbilityManifest rejects malformed compatibility declarations", () => {
  for (const compatibility of ["breaking", { breaking: "yes" }, { notes: "missing breaking" }, { breaking: true, notes: 42 }]) {
    const r = validateAbilityManifest(base({ compatibility }));
    assert.equal(r.ok, false);
    assert.ok(r.errors.some((e) => e.code === "ABILITY_COMPATIBILITY_INVALID"), JSON.stringify(compatibility));
    assert.ok(r.errors.some((e) => e.entry?.startsWith("compatibility")));
  }
});
