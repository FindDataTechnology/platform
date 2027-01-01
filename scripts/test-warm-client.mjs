// Client warm trigger (openspec: copilot-wake-latency 3.2).
//
//   node --test scripts/test-warm-client.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { warmWorkspace, resetWarmDedupe } from "../web/src/lib/warm.ts";

test("fires once, then dedupes inside the window, then fires again after reset", () => {
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = (url, init) => {
    calls.push({ url, method: init?.method });
    return Promise.resolve({ ok: true });
  };
  try {
    resetWarmDedupe();
    warmWorkspace();
    warmWorkspace();
    assert.equal(calls.length, 1, "two intents in one window cost one request");
    assert.equal(calls[0].url, "/api/warm");
    assert.equal(calls[0].method, "POST");
    resetWarmDedupe();
    warmWorkspace();
    assert.equal(calls.length, 2);
  } finally {
    globalThis.fetch = orig;
  }
});

test("a failing warm never throws at the caller", () => {
  const orig = globalThis.fetch;
  globalThis.fetch = () => Promise.reject(new Error("offline"));
  try {
    resetWarmDedupe();
    assert.doesNotThrow(() => warmWorkspace());
  } finally {
    globalThis.fetch = orig;
  }
});
