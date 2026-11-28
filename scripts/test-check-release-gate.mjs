// Release gate (harden-desktop-release-lane 2.1): a pre-release or a
// non-increasing version must never reach the lane.

import test from "node:test";
import assert from "node:assert/strict";
import { gateVerdict } from "./check-release-gate.mjs";

test("formal version newer than the lane passes", () => {
  const v = gateVerdict({ version: "1.3.28", laneVersion: "1.3.27" });
  assert.equal(v.ok, true);
  assert.equal(v.code, "ok");
});

test("pre-release markers are refused, whatever the lane says", () => {
  for (const version of ["1.3.29-test", "1.4.0-beta.1", "2.0.0+meta"]) {
    const v = gateVerdict({ version, laneVersion: "1.3.27" });
    assert.equal(v.ok, false, version);
    assert.equal(v.code, "not-formal");
  }
});

test("equal or older versions are refused (no lane overwrite with the same number)", () => {
  assert.equal(gateVerdict({ version: "1.3.27", laneVersion: "1.3.27" }).code, "not-newer");
  assert.equal(gateVerdict({ version: "1.3.26", laneVersion: "1.3.27" }).code, "not-newer");
});

test("an unreadable lane proceeds with a warning (a lane outage must not block a release)", () => {
  const v = gateVerdict({ version: "1.3.28", laneVersion: null });
  assert.equal(v.ok, true);
  assert.equal(v.code, "no-lane");
});

