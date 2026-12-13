// distinguish-market-transient-from-unconnected — a slow/failed /api/config must
// read as UNKNOWN (configLoaded=false), never as the terminal "this deployment
// has no market" (packMarketplace=false as a fact). Pure store, node --test.
// Run: node --test scripts/test-app-config-transient.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { getAppConfig, loadAppConfig } from "../web/src/lib/app-config-store.ts";

function stubFetch(impl) {
  globalThis.fetch = impl;
}

test("before any read the config is explicitly unloaded (not a false market)", () => {
  assert.equal(getAppConfig().configLoaded, false);
});

test("a failed read keeps configLoaded=false so consumers render 'unknown', not 'unconnected'", async () => {
  stubFetch(async () => {
    throw new Error("timeout / upstream down");
  });
  const c = await loadAppConfig();
  assert.equal(c.configLoaded, false);
  assert.equal(c.packMarketplace, false, "placeholder default, but configLoaded says it is not a fact");
});

test("a successful read flips configLoaded=true and carries the real value", async () => {
  stubFetch(async () => ({ json: async () => ({ packMarketplace: true }) }));
  const c = await loadAppConfig();
  assert.equal(c.configLoaded, true);
  assert.equal(c.packMarketplace, true);
});

test("timeoutMs=0 means no timeout (retry path), not an immediate abort", async () => {
  let signal;
  stubFetch(async (_url, init) => {
    signal = init?.signal;
    return { json: async () => ({ packMarketplace: true }) };
  });
  await loadAppConfig(0);
  assert.equal(signal, undefined, "no AbortSignal when the caller asks for an unbounded read");
});
