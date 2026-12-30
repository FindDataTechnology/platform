// 401 replay must not resend the frozen Authorization snapshot (defect E):
// core writes config.headers() into init BEFORE the transport, so the retry
// rebuilds from the live token instead.

import test from "node:test";
import assert from "node:assert/strict";
import { freshAuthHeaders } from "./request-headers.ts";

test("replay replaces the frozen Authorization with the refreshed token", () => {
  const frozen = { "Content-Type": "application/json", Authorization: "Bearer old" };
  const live = { Authorization: "Bearer new" };
  assert.deepEqual(freshAuthHeaders(frozen, live), {
    "Content-Type": "application/json",
    Authorization: "Bearer new",
  });
});

test("no live token drops the stale Authorization (never auth as the old user)", () => {
  const frozen = { authorization: "Bearer old", "X-Trace": "t" };
  assert.deepEqual(freshAuthHeaders(frozen, {}), { "X-Trace": "t" });
});

test("lowercase variant is dropped too", () => {
  assert.deepEqual(freshAuthHeaders({ authorization: "Bearer old" }, {}), {});
});
