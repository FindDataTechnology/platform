// Session runtime layer — unit test
// Run: node --test packages/facet-kernel/src/session.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { createHarnessRegistry, assertAdapter } from "./harness.js";
import { createSession, createSessionFromAdapters, resolveProviderEnv, providerEnv, NO_PROVIDER_HELP } from "./session.js";
import { kernelCapabilities, kernelSummary, SUBSTRATE_ROUTES, createKernel } from "./index.js";

// A minimal fake adapter that satisfies the adapter contract
function makeFakeAdapter(overrides = {}) {
  const base = {
    name: "fake",
    start: async () => {},
    turn: async (text) => ({ text: `echo: ${text}`, stopReason: "complete", usage: {} }),
    stop: async () => {},
    pid: () => 12345,
    capabilities: () => ({ stream: false, cancel: false }),
    ...overrides,
  };
  return assertAdapter(base);
}

const BYOK = { baseUrl: "http://127.0.0.1:9", apiKey: "sk-byok", model: "byok-model" };

test("createSession: basic lifecycle — create → turn → stop → info", async () => {
  const adapter = makeFakeAdapter();
  const registry = createHarnessRegistry({ adapters: { fake: () => adapter } });
  const session = createSession({ harness: registry, key: "fake", spawnSpec: {}, provider: BYOK });

  // info before start
  const infoBefore = session.info();
  assert.equal(infoBefore.name, "fake");
  assert.deepEqual(infoBefore.capabilities, { stream: false, cancel: false });

  // turn executes
  const result = await session.turn("hello");
  assert.equal(result.text, "echo: hello");
  assert.equal(result.stopReason, "complete");

  // stop releases adapter
  await session.stop();

  // turn after stop should restart (new adapter lifecycle)
  const result2 = await session.turn("world");
  assert.equal(result2.text, "echo: world");
  assert.equal(result2.stopReason, "complete");

  // final stop
  await session.stop();
});

test("createSession: stop is idempotent", async () => {
  const adapter = makeFakeAdapter();
  const registry = createHarnessRegistry({ adapters: { fake: () => adapter } });
  const session = createSession({ harness: registry, key: "fake", spawnSpec: {}, provider: BYOK });

  await session.stop();
  await session.stop(); // should not throw
  await session.stop(); // should not throw
});

test("createSession: turn settles on adapter stopReason", async () => {
  const adapter = makeFakeAdapter({
    turn: async () => ({ text: "done", stopReason: "max-turns", usage: { tokens: 10 } }),
  });
  const registry = createHarnessRegistry({ adapters: { fake: () => adapter } });
  const session = createSession({ harness: registry, key: "fake", spawnSpec: {}, provider: BYOK });

  const result = await session.turn("test");
  assert.equal(result.stopReason, "max-turns");
  assert.equal(result.usage.tokens, 10);

  await session.stop();
});

test("createSessionFromAdapters: convenience factory works", async () => {
  const adapter = makeFakeAdapter();
  const session = createSessionFromAdapters({ adapters: { fake: () => adapter }, key: "fake", spawnSpec: {}, provider: BYOK });

  const result = await session.turn("direct");
  assert.equal(result.text, "echo: direct");

  await session.stop();
});

test("createSession: throws on invalid harness registry", () => {
  assert.throws(
    () => createSession({ harness: null, key: "fake", spawnSpec: {}, provider: BYOK }),
    /requires a valid harness registry/
  );
  assert.throws(
    () => createSession({ harness: {}, key: "fake", spawnSpec: {}, provider: BYOK }),
    /requires a valid harness registry/
  );
});

test("createSession: throws on missing or invalid key", () => {
  const registry = createHarnessRegistry({ adapters: { fake: () => makeFakeAdapter() } });
  assert.throws(
    () => createSession({ harness: registry, key: "", spawnSpec: {}, provider: BYOK }),
    /requires a string 'key'/
  );
  assert.throws(
    () => createSession({ harness: registry, key: 123, spawnSpec: {}, provider: BYOK }),
    /requires a string 'key'/
  );
});

test("createSession: rejects an unregistered harness name at construction", () => {
  const registry = createHarnessRegistry({ adapters: { fake: () => makeFakeAdapter() } });
  assert.throws(
    () => createSession({ harness: registry, key: "unknown", spawnSpec: {}, provider: BYOK }),
    /harness 'unknown' is not registered/
  );
});

test("kernelCapabilities: session route is reported", () => {
  const caps = kernelCapabilities();
  assert.ok(caps.session, "session route should exist in capabilities");
  assert.equal(caps.session.ok, true, "session route should be ok");
  assert.equal(typeof caps.session.degraded, "undefined", "session route should not be degraded");
});

test("kernelSummary: includes session route availability", () => {
  const summary = kernelSummary();
  assert.ok("session" in summary.routes, "session should be in summary.routes");
  assert.equal(summary.routes.session, true, "session route should be available");
  // Economic is degraded without provider (expected), but session is ok
  assert.equal(summary.routes.economic, false, "economic route degraded without provider (expected)");
});

test("SUBSTRATE_ROUTES: includes session description", () => {
  assert.ok("session" in SUBSTRATE_ROUTES);
  assert.equal(typeof SUBSTRATE_ROUTES.session, "string");
  assert.ok(SUBSTRATE_ROUTES.session.length > 0);
});

test("createKernel: includes session factory bound to harness registry", async () => {
  const adapter = makeFakeAdapter();
  const kernel = createKernel({ adapters: { fake: () => adapter } });

  assert.ok(typeof kernel.session.createSession === "function");
  assert.ok(typeof kernel.session.createSessionFromAdapters === "function");

  const session = kernel.session.createSession({ key: "fake", spawnSpec: {}, provider: BYOK });
  const result = await session.turn("kernel test");
  assert.equal(result.text, "echo: kernel test");
  await session.stop();
});

test("session: no leftover adapter after stop", async () => {
  let startCount = 0;
  let stopCount = 0;
  const adapter = makeFakeAdapter({
    start: async () => { startCount++; },
    stop: async () => { stopCount++; },
  });
  const registry = createHarnessRegistry({ adapters: { fake: () => adapter } });
  const session = createSession({ harness: registry, key: "fake", spawnSpec: {}, provider: BYOK });

  await session.turn("1");
  await session.turn("2");
  await session.stop();

  // start called once (lazy), stop called once
  assert.equal(startCount, 1);
  assert.equal(stopCount, 1);

  // another turn restarts
  await session.turn("3");
  await session.stop();
  assert.equal(startCount, 2);
  assert.equal(stopCount, 2);
});
