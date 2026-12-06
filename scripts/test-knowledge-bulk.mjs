import test from "node:test";
import assert from "node:assert/strict";
import { summarizeBulkReport } from "../web/src/lib/knowledge-bulk.ts";

test("summarizeBulkReport counts successes and names failed ids", () => {
  const r = summarizeBulkReport({
    succeeded: 2,
    failed: 1,
    results: [
      { id: "a", ok: true },
      { id: "b", ok: true },
      { id: "missing", ok: false },
    ],
  });
  assert.deepEqual(r, { ok: 2, failed: 1, failedIds: ["missing"] });
});

test("summarizeBulkReport is empty-safe", () => {
  const r = summarizeBulkReport({ succeeded: 0, failed: 0, results: [] });
  assert.deepEqual(r, { ok: 0, failed: 0, failedIds: [] });
});
