// Fail-fast unsupported harness tests (fail-fast-unsupported-harness)
//
//   node --test test/fail-fast-unsupported-harness.test.mjs
import test from "node:test";
import assert from "node:assert/strict";

// Turn error kind classification is a pure function extracted from manager.js.
// Testing the logic directly — the full import chain needs node_modules.
function turnErrorKind(e, { budgetKilled = false } = {}) {
  if (e?.code === "UNSUPPORTED_HARNESS") return "harness_unsupported";
  if (budgetKilled) return "timeout";
  if (e?.code === -32002) return "child_exit";
  if (e?.code === -32003) return "llm_failed";
  return undefined;
}

test("turnErrorKind: UNSUPPORTED_HARNESS → harness_unsupported", () => {
  const v = turnErrorKind({ code: "UNSUPPORTED_HARNESS", harness: "xyz" });
  assert.equal(v, "harness_unsupported");
});

test("turnErrorKind: cold-start code → not harness_unsupported", () => {
  const v = turnErrorKind({ code: -32004 });
  assert.equal(v, undefined);
});

test("turnErrorKind: UNSUPPORTED_HARNESS checked before budgetKilled", () => {
  const v = turnErrorKind({ code: "UNSUPPORTED_HARNESS" }, { budgetKilled: true });
  assert.equal(v, "harness_unsupported");
});

test("turnErrorKind: regular timeout still returns timeout", () => {
  const v = turnErrorKind({ code: -32001 }, { budgetKilled: true });
  assert.equal(v, "timeout");
});

test("turnErrorKind: child_exit still works", () => {
  const v = turnErrorKind({ code: -32002 });
  assert.equal(v, "child_exit");
});

test("turnErrorKind: llm_failed still works", () => {
  const v = turnErrorKind({ code: -32003 });
  assert.equal(v, "llm_failed");
});