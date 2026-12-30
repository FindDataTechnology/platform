import test from "node:test";
import assert from "node:assert/strict";
import { assertLeaseInvariant } from "../server/tide-lease-invariant.js";
import { startConductorLoop } from "../server/tide-conductor-loop.js";

test("valid limits pass", () => {
  assert.equal(assertLeaseInvariant({ heartbeatMs: 30_000, leaseMs: 90_000 }), true);
});

test("heartbeatMs 0 throws", () => {
  assert.throws(
    () => assertLeaseInvariant({ heartbeatMs: 0, leaseMs: 90_000 }),
    (e) => e.code === "LEASE_INVARIANT_BROKEN" && /heartbeatMs=0/.test(e.message),
  );
});

test("leaseMs < 2*heartbeatMs throws", () => {
  assert.throws(
    () => assertLeaseInvariant({ heartbeatMs: 30_000, leaseMs: 40_000 }),
    (e) => e.code === "LEASE_INVARIANT_BROKEN" && /leaseMs=40000/.test(e.message),
  );
});

test("startConductorLoop throws on bad limits", () => {
  assert.throws(
    () => startConductorLoop({ runners: () => ({}), heartbeatMs: 0, leaseMs: 90_000 }),
    (e) => e.code === "LEASE_INVARIANT_BROKEN",
  );
  assert.throws(
    () => startConductorLoop({ runners: () => ({}), heartbeatMs: 30_000, leaseMs: 40_000 }),
    (e) => e.code === "LEASE_INVARIANT_BROKEN",
  );
});
