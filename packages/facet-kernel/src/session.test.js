// Session runtime layer — unit test
// Run: node --test packages/facet-kernel/src/session.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHarnessRegistry, assertAdapter } from "./harness.js";
import { createSession, createSessionFromAdapters, resolveProviderEnv, providerEnv, NO_PROVIDER_HELP } from "./session.js";
import { kernelCapabilities, kernelSummary, SUBSTRATE_ROUTES, createKernel, materializeDshProfile, DSH_PROFILE_BUNDLE } from "./index.js";

// A minimal fake adapter that satisfies the adapter contract. Its turn
// signature is the REAL one — `turn(sessionId, text, opts)` — so the session
// layer is exercised against the same shape the ACP and dsh adapters use.
function makeFakeAdapter(overrides = {}) {
  const base = {
    name: "fake",
    start: async () => {},
    turn: async (sessionId, text) => ({ text: `echo[${sessionId}]: ${text}`, stopReason: "complete", usage: {} }),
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
  assert.deepEqual(infoBefore.provider, { kind: "request", api: "anthropic", model: BYOK.model });
  assert.equal(JSON.stringify(infoBefore).includes(BYOK.apiKey), false, "info() never leaks the secret");

  // turn executes
  const result = await session.turn("hello");
  assert.equal(result.text, "echo[main]: hello");
  assert.equal(result.stopReason, "complete");

  // stop releases adapter
  await session.stop();

  // turn after stop should restart (new adapter lifecycle)
  const result2 = await session.turn("world");
  assert.equal(result2.text, "echo[main]: world");
  assert.equal(result2.stopReason, "complete");

  // final stop
  await session.stop();
});

test("createSession: turn carries the adapter's (sessionId, text) signature", async () => {
  const seen = [];
  const adapter = makeFakeAdapter({
    turn: async (sessionId, text, opts) => {
      seen.push({ sessionId, text, opts });
      return { text: `ok:${sessionId}`, stopReason: "complete" };
    },
  });
  const registry = createHarnessRegistry({ adapters: { fake: () => adapter } });
  const session = createSession({ harness: registry, key: "fake", spawnSpec: {}, provider: BYOK });

  await session.turn("first");
  await session.turn("second", { sessionId: "alt", onDelta: () => {} });
  assert.equal(seen[0].sessionId, "main");
  assert.equal(seen[0].text, "first");
  assert.equal(seen[1].sessionId, "alt");
  assert.equal(seen[1].text, "second");
  assert.equal(typeof seen[1].opts.onDelta, "function", "adapter options are forwarded");
  assert.equal("sessionId" in seen[1].opts, false, "sessionId is not leaked into the adapter options");

  await session.stop();
});

test("createSession: forward the host's clientFactory to the adapter factory", async () => {
  let factoryOptions = null;
  const adapter = makeFakeAdapter();
  const registry = createHarnessRegistry({
    adapters: {
      fake: (options) => {
        factoryOptions = options;
        return adapter;
      },
    },
  });
  const transport = () => ({ start() {}, initialize() {}, subscribe() {}, prompt() {}, stop() {} });
  const session = createSession({ harness: registry, key: "fake", spawnSpec: { profile: "p" }, provider: BYOK, clientFactory: transport });

  const result = await session.turn("hello");
  assert.equal(result.text, "echo[main]: hello");
  assert.equal(factoryOptions.clientFactory, transport, "the transport seam reaches the factory");
  assert.equal(factoryOptions.spawnSpec.profile, "p");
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
  assert.equal(result.text, "echo[main]: direct");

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

test("providerEnv: BYOK maps onto the protocol's wire env (anthropic / openai / deepseek)", () => {
  assert.deepEqual(providerEnv({ ...BYOK, api: "anthropic" }), {
    ANTHROPIC_BASE_URL: BYOK.baseUrl,
    ANTHROPIC_AUTH_TOKEN: BYOK.apiKey,
  });
  assert.deepEqual(providerEnv({ ...BYOK, api: "openai" }), {
    OPENAI_BASE_URL: BYOK.baseUrl,
    OPENAI_API_KEY: BYOK.apiKey,
  });
  assert.deepEqual(providerEnv({ ...BYOK, api: "deepseek" }), {
    DEEPSEEK_BASE_URL: BYOK.baseUrl,
    DEEPSEEK_API_KEY: BYOK.apiKey,
  });
  assert.throws(() => providerEnv({ ...BYOK, api: "nope" }), /unknown provider api 'nope'/);
  assert.throws(() => providerEnv({ baseUrl: BYOK.baseUrl }), (err) => err.code === "INCOMPLETE_PROVIDER");
});

test("resolveProviderEnv: the economic chain resolves BYOK and refuses with no provider", () => {
  const resolved = resolveProviderEnv({ provider: { ...BYOK, api: "anthropic" } });
  assert.equal(resolved.kind, "request");
  assert.equal(resolved.env.ANTHROPIC_BASE_URL, BYOK.baseUrl);

  const byByok = resolveProviderEnv({ sources: { byok: { ...BYOK, api: "openai" } } });
  assert.equal(byByok.kind, "byok");
  assert.equal(byByok.env.OPENAI_API_KEY, BYOK.apiKey);

  assert.throws(
    () => resolveProviderEnv({}),
    (err) => err.code === "NO_PROVIDER" && err.paths.length === 2 && err.paths === NO_PROVIDER_HELP
  );
});

test("createSession: injects BYOK env into the spawn spec without touching the host object", () => {
  const hostSpec = Object.freeze({ cwd: "/w", env: Object.freeze({ KEEP: "1" }) });
  let seenSpec = null;
  const registry = createHarnessRegistry({
    adapters: { fake: (options) => { seenSpec = options.spawnSpec; return makeFakeAdapter(); } },
  });
  createSession({ harness: registry, key: "fake", spawnSpec: hostSpec, provider: { ...BYOK, api: "anthropic" } });

  assert.equal(seenSpec.env.ANTHROPIC_BASE_URL, BYOK.baseUrl);
  assert.equal(seenSpec.env.ANTHROPIC_AUTH_TOKEN, BYOK.apiKey);
  assert.equal(seenSpec.env.KEEP, "1");
  assert.equal(seenSpec.model, BYOK.model);
  assert.equal(hostSpec.env.ANTHROPIC_BASE_URL, undefined, "the host spec is not mutated");
});

test("materializeDshProfile: writes the three scaffold files and links the module tree", () => {
  const home = mkdtempSync(join(tmpdir(), "facet-kernel-dsh-"));
  try {
    const modulesDir = fileURLToPath(new URL("../../../node_modules/", import.meta.url));
    const materialized = materializeDshProfile({ home, name: "probe-profile", modulesDir });
    assert.equal(materialized.profile, "probe-profile");
    assert.equal(materialized.profileDir, join(home, "profiles", "probe-profile"));
    for (const file of ["package.json", "cordis.yml", "cordis.patch.yml"]) {
      assert.ok(existsSync(join(materialized.profileDir, file)), `${file} materialized`);
    }
    const manifest = JSON.parse(readFileSync(join(materialized.profileDir, "package.json"), "utf8"));
    assert.deepEqual(manifest.dsh.profile.bundles, [DSH_PROFILE_BUNDLE]);
    assert.ok(existsSync(join(home, "profiles", "node_modules")), "the host module tree is linked");
    assert.throws(() => materializeDshProfile({}), /requires a string 'home'/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("kernelCapabilities: session route is reported", () => {
  const caps = kernelCapabilities();
  assert.ok(caps.session, "session route should exist in capabilities");
  assert.equal(caps.session.ok, true, "session route should be ok");
  assert.equal(typeof caps.session.degraded, "undefined", "session route should not be degraded");
  assert.deepEqual(caps.session.harnesses, ["dsh"], "the built-in dsh harness is advertised");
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
  assert.ok(typeof kernel.session.materializeDshProfile === "function");

  const session = kernel.session.createSession({ key: "fake", spawnSpec: {}, provider: BYOK });
  const result = await session.turn("kernel test");
  assert.equal(result.text, "echo[main]: kernel test");
  await session.stop();
});

test("createKernel: a dshClientFactory registers the built-in dsh harness", () => {
  const kernel = createKernel({ dshClientFactory: () => ({ start() {}, initialize() {}, subscribe() {}, prompt() {}, stop() {} }) });
  assert.deepEqual(kernel.harness.names(), ["dsh"]);
  const adapter = kernel.harness.create("dsh", { spawnSpec: { profile: "p", model: "m" } });
  assert.equal(adapter.name, "dsh");
  // resume/reset joined the vocabulary with agent-session-supervisor 2.2; the
  // kernel dsh adapter reports BOTH false (restart-only ladder, 4.1).
  // historyInjection added in conversation-fork-replay (2026-12-11).
  assert.deepEqual(adapter.capabilities(), { liveModel: false, cancel: false, stream: false, perSessionPreset: false, cohost: false, asks: false, resume: false, reset: false, historyInjection: false });

  // An explicit adapters.dsh wins over the built-in.
  const custom = makeFakeAdapter();
  const withCustom = createKernel({ adapters: { dsh: () => custom }, dshClientFactory: () => null });
  assert.equal(withCustom.harness.create("dsh", {}), custom);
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

test("createKernel: acpAdapterFactory registers the built-in acp harness (host injects the class)", async () => {
  const adapter = makeFakeAdapter({ name: "acp" });
  const kernel = createKernel({ acpAdapterFactory: () => adapter });
  assert.deepEqual(kernel.harness.names().sort(), ["acp"]);
  const session = kernel.session.createSession({ key: "acp", spawnSpec: {}, provider: { baseUrl: "http://x", apiKey: "k", model: "m", api: "anthropic" } });
  const r = await session.turn("hi");
  assert.equal(r.text, "echo[main]: hi");
  await session.stop();
  // an explicit adapters.acp beats the factory
  const explicit = makeFakeAdapter({ name: "acp" });
  const k2 = createKernel({ adapters: { acp: () => explicit }, acpAdapterFactory: () => makeFakeAdapter({ name: "other" }) });
  assert.equal(k2.harness.create("acp", {}), explicit);
});

// ── 2.4 control plane: cancel / reset / status / capabilities ────────────────

test("2.4 cancel prefers cancelTurn, falls back to request, refuses without capability", async () => {
  // 1) native cancelTurn wins
  const withNative = makeFakeAdapter({ cancelTurn: async (id) => ({ ok: true, via: "cancelTurn", id }) });
  const s1 = createSession({ harness: createHarnessRegistry({ adapters: { fake: () => withNative } }), key: "fake", provider: BYOK });
  await s1.turn("hi"); // start the runtime
  assert.deepEqual(await s1.cancel(), { ok: true, via: "cancelTurn", id: "main" });

  // 2) no cancelTurn but capabilities.cancel → request("session/cancel")
  let requested = null;
  const viaRequest = makeFakeAdapter({
    capabilities: () => ({ cancel: true }),
    request: async (method, params) => { requested = { method, params }; return { ok: true }; },
  });
  const s2 = createSession({ harness: createHarnessRegistry({ adapters: { fake: () => viaRequest } }), key: "fake", provider: BYOK });
  await s2.turn("hi");
  assert.deepEqual(await s2.cancel("ctx-9"), { ok: true });
  assert.deepEqual(requested, { method: "session/cancel", params: { sessionId: "ctx-9" } });

  // 3) neither → structured unsupportedCapability (code -32006)
  const bare = makeFakeAdapter();
  const s3 = createSession({ harness: createHarnessRegistry({ adapters: { fake: () => bare } }), key: "fake", provider: BYOK });
  await s3.turn("hi");
  await assert.rejects(s3.cancel(), (e) => e.code === -32006 && /cancel/.test(e.message));
});

test("2.4 reset uses releaseSession; without it reports unsupported (never guesses)", async () => {
  const releasable = makeFakeAdapter({ releaseSession: async () => ({ ok: true }) });
  const s1 = createSession({ harness: createHarnessRegistry({ adapters: { fake: () => releasable } }), key: "fake", provider: BYOK });
  await s1.turn("hi");
  assert.deepEqual(await s1.reset(), { ok: true, adapter: "fake" });

  const bare = makeFakeAdapter();
  const s2 = createSession({ harness: createHarnessRegistry({ adapters: { fake: () => bare } }), key: "fake", provider: BYOK });
  await s2.turn("hi");
  const r = await s2.reset();
  assert.equal(r.ok, false);
  assert.equal(r.reason, "unsupported");
});

test("2.4 status().activeTurns flips across turn; capabilities().control derives from the adapter", async () => {
  const full = makeFakeAdapter({
    capabilities: () => ({ cancel: true, resume: true, reset: true }),
    cancelTurn: async () => ({ ok: true }),
    releaseSession: async () => ({ ok: true }),
  });
  const s = createSession({ harness: createHarnessRegistry({ adapters: { fake: () => full } }), key: "fake", provider: BYOK });
  assert.equal(s.status().started, false);
  assert.equal(s.status().activeTurns, 0);
  await s.turn("hi");
  assert.equal(s.status().started, true);
  assert.equal(s.status().activeTurns, 1);
  assert.equal(s.status().pid, 12345);
  await s.stop();
  assert.equal(s.status().started, false);

  // kernel dsh reports all-false control (no cancel/resume/reset/fork capabilities)
  const kernelDsh = makeFakeAdapter({ capabilities: () => ({}) });
  const d = createSession({ harness: createHarnessRegistry({ adapters: { fake: () => kernelDsh } }), key: "fake", provider: BYOK });
  await d.turn("x");
  assert.deepEqual(d.capabilities().control, { cancel: false, resume: false, reset: false, fork: false });
});

// ── conversation-fork-replay: forkSession ──────────────────────────────────────

test("forkSession: records history and returns turnId", async () => {
  const adapter = makeFakeAdapter();
  const registry = createHarnessRegistry({ adapters: { fake: () => adapter } });
  const session = createSession({ harness: registry, key: "fake", spawnSpec: {}, provider: BYOK });

  const r1 = await session.turn("first");
  assert.equal(typeof r1.turnId, "string");
  assert.ok(r1.turnId.length > 0);

  const r2 = await session.turn("second");
  assert.equal(typeof r2.turnId, "string");
  assert.notEqual(r1.turnId, r2.turnId);

  const history = session.getHistory();
  assert.equal(history.length, 4); // user1, assistant1, user2, assistant2
  assert.equal(history[0].role, "user");
  assert.equal(history[0].content, "first");
  assert.equal(history[1].role, "assistant");
  assert.equal(history[2].role, "user");
  assert.equal(history[2].content, "second");

  await session.stop();
});

test("forkSession: adapter without historyInjection returns structured error", async () => {
  const adapter = makeFakeAdapter({ capabilities: () => ({ historyInjection: false }) });
  const registry = createHarnessRegistry({ adapters: { fake: () => adapter } });
  const session = createSession({ harness: registry, key: "fake", spawnSpec: {}, provider: BYOK });

  await session.turn("hello");

  const result = await session.forkSession("non-existent");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "history_injection_not_supported");
  assert.equal(result.capability, "historyInjection");

  await session.stop();
});

test("forkSession: rejects unknown turnId", async () => {
  const adapter = makeFakeAdapter({ capabilities: () => ({ historyInjection: true }) });
  const registry = createHarnessRegistry({ adapters: { fake: () => adapter } });
  const session = createSession({ harness: registry, key: "fake", spawnSpec: {}, provider: BYOK });

  await session.turn("hello");
  const history = session.getHistory();
  assert.ok(history.length > 0, 'history recorded at least one turn');

  await assert.rejects(
    session.forkSession("unknown-turn"),
    (err) => err.code === "TURN_NOT_FOUND" && err.turnId === "unknown-turn"
  );

  await session.stop();
});

test("forkSession: adapter with historyInjection creates forked session with prefix", async () => {
  let forkCalls = 0;
  const adapter = makeFakeAdapter({
    capabilities: () => ({ historyInjection: true }),
    forkSession: async (sessionId, historyPrefix) => {
      forkCalls++;
      assert.equal(typeof sessionId, "string");
      assert.ok(Array.isArray(historyPrefix));
      if (forkCalls === 1) {
        // First fork: from first user turn (index 0) -> empty prefix
        assert.equal(historyPrefix.length, 0);
      } else if (forkCalls === 2) {
        // Second fork: from second user turn (index 2) -> prefix has 2 items (first user + first assistant)
        assert.equal(historyPrefix.length, 2);
        assert.equal(historyPrefix[0].role, "user");
        assert.equal(historyPrefix[0].content, "first");
        assert.equal(historyPrefix[1].role, "assistant");
      }
      return { ok: true };
    },
  });
  const registry = createHarnessRegistry({ adapters: { fake: () => adapter } });
  const session = createSession({ harness: registry, key: "fake", spawnSpec: {}, provider: BYOK });

  await session.turn("first");
  await session.turn("second");
  const history = session.getHistory();
  const firstUserTurnId = history[0].turnId; // "first" user turn

  const result = await session.forkSession(firstUserTurnId);
  // Success is discriminated by `ok: true` — the same field the refusal sets
  // false (a caller cannot tell the two shapes apart otherwise; found by 4.1).
  assert.equal(result.ok, true);
  assert.ok(result.session);
  assert.ok(result.historyPrefix);
  assert.equal(result.historyPrefix.length, 0); // fork from first turn = empty prefix
  assert.deepEqual(result.lineage, { forkedFrom: { sessionId: "main", turnId: firstUserTurnId } });

  // fork from second user turn
  const secondUserTurnId = history[2].turnId; // "second" user turn
  const result2 = await session.forkSession(secondUserTurnId);
  assert.equal(result2.historyPrefix.length, 2); // first user + first assistant

  assert.equal(forkCalls, 2);
  await session.stop();
});

test("forkSession: capabilities().control.fork derives from adapter historyInjection", async () => {
  const without = makeFakeAdapter({ capabilities: () => ({}) });
  const s1 = createSession({ harness: createHarnessRegistry({ adapters: { fake: () => without } }), key: "fake", provider: BYOK });
  await s1.turn("hi");
  assert.equal(s1.capabilities().control.fork, false);

  const withInjection = makeFakeAdapter({ capabilities: () => ({ historyInjection: true }) });
  const s2 = createSession({ harness: createHarnessRegistry({ adapters: { fake: () => withInjection } }), key: "fake", provider: BYOK });
  await s2.turn("hi");
  assert.equal(s2.capabilities().control.fork, true);
});

// ── conversation-fork-replay 2.1: the completed contract ─────────────────────
// A fork is: prefix strictly BEFORE the turn, the turn as the edit object, the
// reply it replaced carried alongside, and a forked handle that keeps its own
// history (so a fork can be re-forked). Fail-closed stays first.

/** A source session with two rounds; returns the ids a caller forks on. */
async function twoRoundSession({ historyInjection = true } = {}) {
  const forks = [];
  const adapter = makeFakeAdapter({
    capabilities: () => ({ historyInjection }),
    forkSession: async (sessionId, prefix) => {
      forks.push({ sessionId, prefix });
      return { ok: true };
    },
  });
  const registry = createHarnessRegistry({ adapters: { fake: () => adapter } });
  const session = createSession({ harness: registry, key: "fake", spawnSpec: {}, provider: BYOK });
  await session.turn("第一问");
  await session.turn("第二问");
  const history = session.getHistory();
  return {
    session,
    forks,
    turns: {
      firstUser: history[0],
      firstAssistant: history[1],
      secondUser: history[2],
      secondAssistant: history[3],
    },
  };
}

test("2.1 forkSession(sessionId, turnId): the kernel-level two-argument contract", async () => {
  const { session, forks, turns } = await twoRoundSession();
  const result = await session.forkSession("main", turns.secondUser.turnId);

  assert.ok(result.session, "a fork returns a session handle");
  assert.deepEqual(result.lineage, { forkedFrom: { sessionId: "main", turnId: turns.secondUser.turnId } });
  // Prefix is the rounds BEFORE the fork point — one round here.
  assert.equal(result.historyPrefix.length, 2);
  assert.equal(result.historyPrefix[0].content, "第一问");
  assert.equal(result.historyPrefix[1].role, "assistant");
  // The edited turn and the reply it replaces travel with the fork.
  assert.deepEqual(result.forkedTurn, { turnId: turns.secondUser.turnId, text: "第二问" });
  assert.equal(result.original.turnId, turns.secondAssistant.turnId);
  assert.equal(result.original.text, "echo[main]: 第二问");
  // The adapter received exactly the prefix (it is the only one who primes).
  assert.equal(forks.length, 1);
  assert.equal(forks[0].prefix.length, 2);
  await session.stop();
});

test("2.1 forkSession(sessionId, …) refuses a handle that is not that session", async () => {
  const { session, turns } = await twoRoundSession();
  await assert.rejects(
    session.forkSession("someone-else", turns.secondUser.turnId),
    (err) => err.code === "SESSION_MISMATCH",
  );
  await session.stop();
});

test("2.1 fail-closed: no session, no prefix, no adapter start when historyInjection is off", async () => {
  let factoryCalls = 0;
  const adapter = makeFakeAdapter({ capabilities: () => ({ historyInjection: false }) });
  const registry = createHarnessRegistry({
    adapters: {
      fake: () => {
        factoryCalls += 1;
        return adapter;
      },
    },
  });
  const session = createSession({ harness: registry, key: "fake", spawnSpec: {}, provider: BYOK });
  const result = await session.turn("hello");
  const before = factoryCalls;

  const fork = await session.forkSession(result.turnId);
  assert.deepEqual(fork, { ok: false, reason: "history_injection_not_supported", capability: "historyInjection" });
  assert.equal(fork.session, undefined, "MUST NOT hand back a context-free session");
  assert.equal(fork.historyPrefix, undefined, "no prefix is claimed when the adapter cannot inject it");
  // Capability is checked BEFORE anything is spawned: a refusal costs no runtime.
  assert.equal(factoryCalls, before, "a refused fork must not create an adapter");
  await session.stop();
});

test("2.1 the forked handle owns its history and can be forked again (one model call per turn)", async () => {
  const turnsSeen = [];
  const adapter = makeFakeAdapter({
    capabilities: () => ({ historyInjection: true }),
    turn: async (sessionId, text) => {
      turnsSeen.push({ sessionId, text });
      return { text: `re:${text}`, stopReason: "complete" };
    },
    forkSession: async () => ({ ok: true }),
  });
  const registry = createHarnessRegistry({ adapters: { fake: () => adapter } });
  const session = createSession({ harness: registry, key: "fake", spawnSpec: {}, provider: BYOK });
  const r1 = await session.turn("第一问");
  await session.turn("第二问");

  const fork = await session.forkSession(r1.turnId);
  assert.equal(fork.historyPrefix.length, 0, "forking the first round has an empty prefix");

  // The re-run is ONE adapter turn: the prefix is context, not replayed calls.
  const replay = await fork.session.turn("改过的问法");
  assert.equal(typeof replay.turnId, "string");
  assert.deepEqual(turnsSeen.map((t) => t.text), ["第一问", "第二问", "改过的问法"]);
  assert.equal(replay.text, "re:改过的问法");

  // The forked handle's history = prefix + its own round (source untouched).
  const forkedHistory = fork.session.getHistory();
  assert.equal(forkedHistory.length, 2);
  assert.equal(forkedHistory[0].content, "改过的问法");
  assert.equal(forkedHistory[1].content, "re:改过的问法");
  assert.deepEqual(fork.session.getLineage(), { forkedFrom: { sessionId: "main", turnId: r1.turnId } });
  // The source session still holds exactly its own two rounds.
  assert.equal(session.getHistory().length, 4);
  assert.equal(session.getLineage(), null);

  // A fork of a fork cuts on the forked history and names the forked session
  // (its own random id), never the root: lineage stays a chain, not a label.
  const second = await fork.session.forkSession(forkedHistory[0].turnId);
  assert.equal(second.lineage.forkedFrom.turnId, forkedHistory[0].turnId);
  assert.notEqual(second.lineage.forkedFrom.sessionId, "main");
  assert.equal(second.historyPrefix.length, 0);
  await session.stop();
});

test("2.1 projectForkTurns maps records onto the conversation-contract turn shape", async () => {
  const { projectForkTurns } = await import("./session.js");
  const projected = projectForkTurns([
    { turnId: "u1", role: "user", content: "问题" },
    { turnId: "a1", role: "assistant", content: "回答" },
    { turnId: "a2", role: "assistant", content: "" },
  ]);
  assert.deepEqual(projected, [
    { id: "u1", role: "user", text: "问题" },
    { id: "a1", role: "assistant", blocks: [{ kind: "text", text: "回答" }], streaming: false },
    { id: "a2", role: "assistant", blocks: [], streaming: false },
  ]);
  assert.deepEqual(projectForkTurns(null), []);
});

test("2.1 projectForkResult is the route body: id + lineage + prefix turns + edit target", async () => {
  const { projectForkResult } = await import("./session.js");
  const { session, turns } = await twoRoundSession();
  const fork = await session.forkSession(turns.secondUser.turnId);
  const body = projectForkResult({ sessionId: "fork-1", result: fork });

  assert.equal(body.id, "fork-1");
  assert.deepEqual(body.lineage, { forkedFrom: { sessionId: "main", turnId: turns.secondUser.turnId } });
  assert.equal(body.turns.length, 2);
  assert.equal(body.turns[0].id, turns.firstUser.turnId);
  assert.deepEqual(body.forkedTurn, { turnId: turns.secondUser.turnId, text: "第二问" });
  assert.equal(body.original.text, "echo[main]: 第二问");
  assert.throws(() => projectForkResult({ sessionId: "x", result: { ok: false } }), TypeError);
  await session.stop();
});

test("2.2 dsh adapter reports the structured refusal instead of an empty session", async () => {
  const { DshSessionAdapter } = await import("./dsh.js");
  const adapter = new DshSessionAdapter({ spawnSpec: { profile: "p" } });
  const refused = await adapter.forkSession("new-session", [{ turnId: "u1", role: "user", content: "x" }]);
  assert.deepEqual(refused, { ok: false, reason: "history_injection_not_supported", capability: "historyInjection" });
  assert.equal(refused.session, undefined);
  // And it says so in capabilities, which is what the kernel gates on.
  assert.equal(adapter.capabilities().historyInjection, false);
});

test("2.2 a dsh-backed kernel session fails closed end-to-end", async () => {
  const { DshSessionAdapter } = await import("./dsh.js");
  const registry = createHarnessRegistry({ adapters: { dsh: () => new DshSessionAdapter({ spawnSpec: { profile: "p" }, clientFactory: () => null }) } });
  const session = createSession({ harness: registry, key: "dsh", spawnSpec: { profile: "p" }, provider: BYOK });
  const fork = await session.forkSession("turn-1");
  assert.equal(fork.ok, false);
  assert.equal(fork.reason, "history_injection_not_supported");
  assert.equal(fork.session, undefined);
});
