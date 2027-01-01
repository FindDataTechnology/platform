import test from "node:test";
import assert from "node:assert/strict";
import {
  isTransientProjectionDbError,
  withProjectionDbRetry,
} from "../lib/work-narrative-projectors.js";

test("transient projection DB errors are classified", () => {
  assert.equal(isTransientProjectionDbError(new Error("Connection terminated due to connection timeout")), true);
  assert.equal(isTransientProjectionDbError(new Error("ECONNRESET")), true);
  assert.equal(isTransientProjectionDbError(new Error("syntax error at or near")), false);
});

test("projection DB retry recovers from one transient connection timeout", async () => {
  let calls = 0;
  const result = await withProjectionDbRetry(async () => {
    calls += 1;
    if (calls === 1) throw new Error("Connection terminated due to connection timeout");
    return "ok";
  }, { retries: 1, delayMs: 1 });
  assert.equal(result, "ok");
  assert.equal(calls, 2);
});

test("projection DB retry does not retry non-transient errors", async () => {
  let calls = 0;
  await assert.rejects(
    withProjectionDbRetry(async () => {
      calls += 1;
      throw new Error("permission denied for table changes");
    }, { retries: 1, delayMs: 1 }),
    /permission denied/,
  );
  assert.equal(calls, 1);
});