// check-needs-refs.test.mjs — pack.needs validation against the catalog (4.2)
// A pack declaring `needs` with unknown capability ids must be named, never
// silently dropped. The check respects the same CAPABILITY_CHECK_MODE gate.

import { test } from "node:test";
import assert from "node:assert/strict";
import { checkNeedsRefs, describeNeedsFailures } from "../lib/check-capability-refs.js";

test("checkNeedsRefs: all needs known -> ok", async () => {
  const result = await checkNeedsRefs(
    { name: "test-pack", needs: ["price.close", "company.info"] },
    { loadIds: async () => new Set(["price.close", "company.info", "other.things"]) },
  );
  assert.equal(result.ok, true);
  assert.equal(result.missing.length, 0);
});

test("checkNeedsRefs: unknown needs are named", async () => {
  const result = await checkNeedsRefs(
    { name: "test-pack", needs: ["price.close", "nonexistent.cap"] },
    { loadIds: async () => new Set(["price.close", "company.info"]) },
  );
  assert.equal(result.ok, false);
  assert.equal(result.missing.length, 1);
  assert.equal(result.missing[0].cap, "nonexistent.cap");
  assert.equal(result.missing[0].pack, "test-pack");
});

test("checkNeedsRefs: no needs -> ok (byte-identical prior behavior)", async () => {
  const result = await checkNeedsRefs(
    { name: "test-pack" },
    { loadIds: async () => new Set() },
  );
  assert.equal(result.ok, true);
  assert.equal(result.missing.length, 0);
});

test("checkNeedsRefs: catalog unavailable -> degraded, not fail", async () => {
  const result = await checkNeedsRefs(
    { name: "test-pack", needs: ["price.close"] },
    { loadIds: async () => { throw new Error("connection refused"); } },
  );
  assert.equal(result.catalogUnavailable, true);
  assert.equal(result.degraded, true);
  assert.equal(result.ok, true); // degrade-open: not a hard fail
});

test("checkNeedsRefs: catalog unavailable with no needs -> not degraded", async () => {
  const result = await checkNeedsRefs(
    { name: "test-pack" },
    { loadIds: async () => { throw new Error("down"); } },
  );
  assert.equal(result.catalogUnavailable, false);
  assert.equal(result.degraded, false);
});

test("describeNeedsFailures: names the unknown ids", () => {
  const result = { missing: [{ cap: "bad.id", pack: "my-pack" }, { cap: "another.bad", pack: "my-pack" }] };
  const text = describeNeedsFailures(result);
  assert.ok(text.includes("bad.id"));
  assert.ok(text.includes("another.bad"));
});

test("describeNeedsFailures: catalog-unavailable branch", () => {
  const result = { catalogUnavailable: true, reason: "capability catalog unavailable: ECONNREFUSED" };
  assert.ok(describeNeedsFailures(result).includes("capability catalog unavailable"));
});