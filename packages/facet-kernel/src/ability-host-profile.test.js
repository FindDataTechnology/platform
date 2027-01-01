import test from "node:test";
import assert from "node:assert/strict";
import {
  HOST_PROFILE_SCHEMA,
  diffHostProfiles,
  hostProfileSupports,
  normalizeAbilityHostProfile,
  validateAbilityHostProfile,
} from "./ability-host-profile.js";

const cloud = () => ({
  mountModes: ["service", "spawn"],
  isolation: "pod",
  egress: "declared-only",
  warmPool: "warm",
  redundancy: "multi-node",
  channelRouting: "canary",
  releaseLag: "seconds",
});

const localCell = () => ({
  mountModes: ["resident", "spawn"],
  isolation: "cell",
  egress: "declared-only",
  releaseLag: "days",
});

test("validateAbilityHostProfile accepts an empty profile (nothing declared = nothing supported)", () => {
  assert.deepEqual(validateAbilityHostProfile({}), { ok: true, errors: [] });
  assert.deepEqual(validateAbilityHostProfile(undefined), { ok: true, errors: [] });
});

test("validateAbilityHostProfile rejects unknown fields instead of ignoring them", () => {
  const r = validateAbilityHostProfile({ isolation: "pod", gpuCount: 8 });
  assert.equal(r.ok, false);
  assert.equal(r.errors[0].code, "HOST_PROFILE_UNKNOWN_FIELD");
  assert.equal(r.errors[0].field, "gpuCount");
});

test("validateAbilityHostProfile rejects values outside the closed set", () => {
  assert.equal(validateAbilityHostProfile({ isolation: "vm" }).errors[0].code, "HOST_PROFILE_INVALID_VALUE");
  assert.equal(validateAbilityHostProfile({ mountModes: "service" }).errors[0].code, "HOST_PROFILE_INVALID_VALUE");
  assert.equal(validateAbilityHostProfile({ mountModes: ["resident", "teleport"] }).errors[0].code, "HOST_PROFILE_INVALID_VALUE");
});

test("normalizeAbilityHostProfile marks undeclared fields as unsupported, never as a guessed default", () => {
  const p = normalizeAbilityHostProfile(localCell());
  assert.equal(p.schema, HOST_PROFILE_SCHEMA);
  assert.equal(p.isolation, "cell");
  assert.equal(p.warmPool, null);
  assert.equal(p.redundancy, null);
  assert.ok(p.unsupported.includes("warmPool"));
  assert.ok(p.unsupported.includes("redundancy"));
  assert.deepEqual(p.mountModes, ["resident", "spawn"]);
});

test("hostProfileSupports fails closed on a missing field and names the reason", () => {
  const r = hostProfileSupports(localCell(), { warmPool: "warm" });
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing, [{ field: "warmPool", need: "warm", have: null, reason: "unsupported" }]);
});

test("hostProfileSupports reports a declaration mismatch distinctly from a missing one", () => {
  const r = hostProfileSupports(cloud(), { mountMode: "service", isolation: "pod" });
  assert.equal(r.ok, false);
  assert.equal(r.missing.length, 1);
  assert.equal(r.missing[0].field, "mountMode");
  assert.equal(r.missing[0].reason, "unknown-field");

  const mismatch = hostProfileSupports(localCell(), { isolation: "pod" });
  assert.equal(mismatch.missing[0].reason, "mismatch");
  assert.equal(mismatch.missing[0].have, "cell");
});

test("hostProfileSupports accepts a multi-valued mount mode and a satisfied scalar", () => {
  assert.equal(hostProfileSupports(cloud(), { mountModes: "service", isolation: "pod", egress: "declared-only" }).ok, true);
  assert.equal(hostProfileSupports(cloud(), { mountModes: "resident" }).ok, false);
});

test("diffHostProfiles reports only declared differences", () => {
  const d = diffHostProfiles(localCell(), cloud());
  assert.equal(d.same, false);
  assert.equal(d.fields.isolation.a, "cell");
  assert.equal(d.fields.isolation.b, "pod");
  assert.ok(!("unsupported" in d.fields));
  assert.equal(diffHostProfiles(cloud(), cloud()).same, true);
});
