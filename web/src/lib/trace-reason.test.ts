// surface-trace-failure-reason negative/positive cases. Runs under node --test
// (TS type stripping, no Vite build) — same lane as object-links.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { reasonOf, reasonLine } from "./trace-reason.ts";

test("reason from payload.event.data.failure.message", () => {
  const r = reasonOf({ event: { data: { failure: { message: "500: Failed to validate API key", code: "SERVER" } } } });
  assert.equal(r.reason, "500: Failed to validate API key");
  assert.equal(r.code, "SERVER");
  assert.match(reasonLine(r), /SERVER/);
});

test("reason falls back to frame.reason.failure.message", () => {
  const r = reasonOf({ frame: { reason: { failure: { message: "ECONNRESET" } } } });
  assert.equal(r.reason, "ECONNRESET");
  assert.equal(r.code, null);
});

test("reason falls back to event.data.message (string only)", () => {
  assert.equal(reasonOf({ event: { data: { message: "upstream 502" } } }).reason, "upstream 502");
  // assistant message is an OBJECT (content array) — it is not a reason.
  assert.equal(reasonOf({ event: { data: { message: { content: [] } } } }).reason, null);
});

test("no failure data: reason null, code kept if present (never invented)", () => {
  const r = reasonOf({ event: { data: { failure: { code: "SERVER" } } } });
  assert.equal(r.reason, null);
  assert.equal(r.code, "SERVER");
  assert.equal(reasonLine(r), "code: SERVER");
  // With the unknown label the line says the reason was not recorded, not a
  // bare code that looks like a diagnosis.
  assert.equal(reasonLine(r, "原因未记录"), "原因未记录 · SERVER");
});

test("empty payload: null/null", () => {
  assert.deepEqual(reasonOf(null), { reason: null, code: null });
  assert.deepEqual(reasonOf({}), { reason: null, code: null });
});
