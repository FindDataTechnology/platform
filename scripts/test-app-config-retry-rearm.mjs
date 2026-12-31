// distinguish-market-transient-from-unconnected — after the automatic
// 2s/4s/8s self-heal chain goes quiet, a user pressing "retry" must start a
// fresh chain instead of issuing one more dead-end read that arms nothing.
// Fresh process so the store's configLoaded/retry state is untouched.
// Run: node --test scripts/test-app-config-retry-rearm.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { loadAppConfig } from "../web/src/lib/app-config-store.ts";

test("manual retry re-arms the backoff chain after it exhausted its 3 attempts", async () => {
  const realWindow = globalThis.window;
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const realFetch = globalThis.fetch;
  const delays = [];
  let pending = null;
  globalThis.window = {};
  globalThis.setTimeout = (fn, ms) => {
    delays.push(ms);
    pending = fn;
    return 1;
  };
  globalThis.clearTimeout = () => {};
  globalThis.fetch = async () => {
    throw new Error("timeout / upstream down");
  };
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  try {
    await loadAppConfig(); // first failure → schedules the 2s self-heal
    for (let i = 0; i < 3; i += 1) {
      const fire = pending;
      pending = null;
      fire();
      await flush();
    }
    assert.deepEqual(delays, [2000, 4000, 8000], "three automatic attempts, then quiet");
    await loadAppConfig(); // exhausted: no more self-heal
    assert.equal(delays.length, 3, "the auto chain stays exhausted");
    await loadAppConfig(0, { resetBackoff: true }); // the user's retry button
    assert.deepEqual(delays, [2000, 4000, 8000, 2000], "manual retry starts the sequence over");
  } finally {
    globalThis.window = realWindow;
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
    globalThis.fetch = realFetch;
  }
});
