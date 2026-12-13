// Browser capability domain + browser-steps acceptance kind tests.
// Run: node --test facet/browser-domain/broker.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createBrowserBroker } from "./broker.js";
import { createContextStore } from "./context-store.js";
import { createCdpCloudProvider } from "./providers/cdp.js";
import { createSteelProvider } from "./providers/steel.js";
import { normalizeCardAcceptance, evaluateAcceptance } from "../../server/task-flow.js";
import { resolveBrowserSteps } from "../../server/browser-steps-probe.js";

// A fake Steel that records the context it was handed and answers commands.
function fakeSteel({ results = [{ ok: true }] } = {}) {
  const seen = { acquires: [], runs: [], releases: [] };
  const provider = {
    name: "steel",
    capabilities: { liveView: true, headless: true, cdp: true, screenshots: true, contextReuse: true },
    async acquire({ context } = {}) {
      seen.acquires.push(context);
      return { ok: true, sessionId: `s${seen.acquires.length}`, cdpEndpoint: "ws://x", liveViewUrl: "http://lv" };
    },
    async run({ steps } = {}) {
      seen.runs.push(steps);
      const failed = results.find((r) => r.ok === false);
      return failed ? { status: "fail", reason: "boom" } : { status: "pass", evidence: { ran: steps.length } };
    },
    async release(id) {
      seen.releases.push(id);
      return { ok: true };
    },
    async liveView() {
      return { ok: true, url: "http://lv" };
    },
  };
  return { provider, seen };
}

test("A form runs steps and releases the session", async () => {
  const { provider, seen } = fakeSteel();
  const broker = createBrowserBroker({ providers: { steel: provider }, contextStore: createContextStore() });
  const out = await broker.run({ owner: "a@x.com", steps: [{ op: "goto", url: "https://e" }] });
  assert.equal(out.status, "pass");
  assert.equal(seen.runs.length, 1);
  assert.deepEqual(seen.releases, ["s1"], "A-form session must be released");
});

test("A form fail from provider stays fail", async () => {
  const { provider } = fakeSteel({ results: [{ ok: false }] });
  const broker = createBrowserBroker({ providers: { steel: provider }, contextStore: createContextStore() });
  const out = await broker.run({ owner: "a@x.com", steps: [{ op: "goto", url: "https://e" }] });
  assert.equal(out.status, "fail");
});

test("no owner is unknown, never a session", async () => {
  const { provider, seen } = fakeSteel();
  const broker = createBrowserBroker({ providers: { steel: provider }, contextStore: createContextStore() });
  const out = await broker.run({ owner: null, steps: [{ op: "goto", url: "x" }] });
  assert.equal(out.status, "unknown");
  assert.equal(seen.acquires.length, 0);
});

test("owner context is seeded into the session (isolation spine)", async () => {
  const { provider, seen } = fakeSteel();
  const store = createContextStore();
  await store.set("a@x.com", "steel", { cookies: "A" });
  const broker = createBrowserBroker({ providers: { steel: provider }, contextStore: store });
  await broker.run({ owner: "a@x.com", steps: [{ op: "goto", url: "https://e" }] });
  await broker.run({ owner: "b@x.com", steps: [{ op: "goto", url: "https://e" }] });
  assert.deepEqual(seen.acquires[0], { cookies: "A" }, "A sees its own context");
  assert.equal(seen.acquires[1], null, "B sees no context");
});

test("capability honesty: lease-only provider refuses A form", async () => {
  const cdp = createCdpCloudProvider({ cdpEndpoint: "ws://cloud" });
  const broker = createBrowserBroker({ providers: { "cdp-cloud": cdp }, contextStore: createContextStore() });
  const out = await broker.run({ owner: "a@x.com", steps: [{ op: "goto", url: "x" }] });
  assert.equal(out.status, "unavailable");
});

test("live view requires a liveView provider", async () => {
  const cdp = createCdpCloudProvider({ cdpEndpoint: "ws://cloud" });
  const broker = createBrowserBroker({ providers: { "cdp-cloud": cdp }, contextStore: createContextStore() });
  const out = await broker.liveView({ owner: "a@x.com", sessionId: "s1" });
  assert.equal(out.ok, false);
});

test("unknown provider name is refused, not silently swapped", async () => {
  const { provider } = fakeSteel();
  const broker = createBrowserBroker({ providers: { steel: provider }, contextStore: createContextStore() });
  const out = await broker.acquire({ owner: "a@x.com", provider: "does-not-exist" });
  assert.equal(out.ok, false);
});

test("steel provider runs steps one at a time; assertText reads page text via eval", async () => {
  const sent = [];
  const fakeFetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    sent.push(body.commands);
    // eval returns page text so assertText can match "Hi" (real Steel's a11y
    // snapshot intermittently comes back empty; innerText does not).
    const isEval = body.commands.some((c) => c.command === "eval");
    const results = isEval ? [{ command: "eval", ok: true, value: "Hi there" }] : [{ ok: true }];
    return { ok: true, status: 200, text: async () => JSON.stringify({ results }) };
  };
  const steel = createSteelProvider({ baseUrl: "http://steel", fetchImpl: fakeFetch });
  const out = await steel.run({ sessionId: "s1", steps: [{ op: "goto", url: "https://e" }, { op: "assertText", text: "Hi" }, { op: "click", target: "#go" }] });
  assert.equal(out.status, "pass");
  // Actions map to Steel commands; assertText becomes an eval text read, not a wait.
  assert.deepEqual(sent[0], [{ command: "navigate", url: "https://e" }]);
  assert.equal(sent[1][0].command, "eval");
  assert.deepEqual(sent[2], [{ command: "click", target: "#go" }]);
});

test("steel assertText falls back to the snapshot when eval is unavailable", async () => {
  const fakeFetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    const isEval = body.commands.some((c) => c.command === "eval");
    if (isEval) return { ok: true, status: 200, text: async () => JSON.stringify({ results: [{ command: "eval", ok: false, error: "eval disabled" }] }) };
    const isSnap = body.commands.some((c) => c.command === "snapshot");
    const results = isSnap ? [{ command: "snapshot", ok: true, snapshot: 'StaticText "Hi there"' }] : [{ ok: true }];
    return { ok: true, status: 200, text: async () => JSON.stringify({ results }) };
  };
  const steel = createSteelProvider({ baseUrl: "http://steel", fetchImpl: fakeFetch });
  const out = await steel.run({ sessionId: "s1", steps: [{ op: "goto", url: "https://e" }, { op: "assertText", text: "Hi" }] });
  assert.equal(out.status, "pass");
});

test("steel assertText fails honestly when the text is absent", async () => {
  const fakeFetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    const isEval = body.commands.some((c) => c.command === "eval");
    const isSnap = body.commands.some((c) => c.command === "snapshot");
    const results = isEval
      ? [{ command: "eval", ok: true, value: "nothing here" }]
      : isSnap ? [{ command: "snapshot", ok: true, snapshot: "nothing here" }] : [{ ok: true }];
    return { ok: true, status: 200, text: async () => JSON.stringify({ results }) };
  };
  const steel = createSteelProvider({ baseUrl: "http://steel", fetchImpl: fakeFetch });
  const out = await steel.run({ sessionId: "s1", steps: [{ op: "goto", url: "https://e" }, { op: "assertText", text: "Hi" }] });
  assert.equal(out.status, "fail");
  assert.match(out.reason, /not found/);
});

test("browser-steps validation requires non-empty steps", () => {
  const empty = normalizeCardAcceptance([{ kind: "browser-steps" }]);
  assert.equal(empty.errors.length, 1);
  assert.match(empty.errors[0].error, /non-empty steps/);
  const ok = normalizeCardAcceptance([{ kind: "browser-steps", steps: [{ op: "goto", url: "x" }] }]);
  assert.equal(ok.errors.length, 0);
  assert.deepEqual(ok.assertions[0].steps, [{ op: "goto", url: "x" }]);
});

test("browser-steps evaluator reads the resolved verdict map", () => {
  const declared = [{ id: "b1", kind: "browser-steps", steps: [{ op: "goto", url: "x" }] }];
  const pass = evaluateAcceptance(declared, { facts: { browserSteps: { b1: "pass" } } });
  assert.equal(pass.outcome, "pass");
  const unknown = evaluateAcceptance(declared, { facts: { browserSteps: {} } });
  assert.equal(unknown.outcome, "unknown");
  assert.equal(unknown.machine[0].outcome, "unknown");
});

test("resolveBrowserSteps runs only browser-steps assertions", async () => {
  const calls = [];
  const runner = async (a) => {
    calls.push(a.id);
    return "pass";
  };
  const declared = [
    { id: "f1", kind: "file-contains", target: "a", expect: "b" },
    { id: "b1", kind: "browser-steps", steps: [{ op: "goto", url: "x" }] },
  ];
  const map = await resolveBrowserSteps(declared, runner);
  assert.deepEqual(calls, ["b1"]);
  assert.deepEqual(map, { b1: "pass" });
});

// ── 6.4: login-state degradation is honest (no fake session) ──────────────────

test("unreachable context store -> context_store_unavailable, NO session acquired", async () => {
  const { provider, seen } = fakeSteel();
  const broken = {
    async get() { throw new Error("ECONNREFUSED pg:5432"); },
    async set() {}, async has() { return false; }, async delete() {},
  };
  const broker = createBrowserBroker({ providers: { steel: provider }, contextStore: broken });
  const runOut = await broker.run({ owner: "a@x.com", steps: [{ op: "goto", url: "https://e" }] });
  assert.equal(runOut.status, "unavailable");
  assert.equal(runOut.reason, "context_store_unavailable");
  const acqOut = await broker.acquire({ owner: "a@x.com" });
  assert.equal(acqOut.ok, false);
  assert.equal(acqOut.reason, "context_store_unavailable");
  assert.equal(seen.acquires.length, 0, "no browser may be launched when the store is unreachable");
});

test("expired login -> needs_reauth with the live-view handle, never a fake session", async () => {
  const { provider, seen } = fakeSteel();
  provider.acquire = async ({ context } = {}) => {
    seen.acquires.push(context);
    return { ok: false, reason: "needs_reauth", needsReauth: true, liveViewUrl: "http://lv/relogin" };
  };
  const store = createContextStore();
  await store.set("a@x.com", "steel", { cookies: "expired" });
  const broker = createBrowserBroker({ providers: { steel: provider }, contextStore: store });
  const out = await broker.run({ owner: "a@x.com", steps: [{ op: "goto", url: "https://e" }] });
  assert.equal(out.status, "needs_reauth");
  assert.equal(out.liveViewUrl, "http://lv/relogin", "the re-login affordance rides along");
  assert.notEqual(out.status, "pass");
  assert.equal(seen.runs?.length ?? 0, 0, "no steps ran on a logged-out session");
  const acqOut = await broker.acquire({ owner: "a@x.com" });
  assert.equal(acqOut.ok, false);
  assert.equal(acqOut.status, "needs_reauth");
});

test("a provider reporting context_expired in-band is also needs_reauth (not generic failure)", async () => {
  const { provider } = fakeSteel();
  provider.acquire = async () => ({ ok: false, reason: "context_expired" });
  const broker = createBrowserBroker({ providers: { steel: provider }, contextStore: createContextStore() });
  const out = await broker.acquire({ owner: "a@x.com" });
  assert.equal(out.status, "needs_reauth");
});

test("steel: a step that lands on a sign-in page is needs_reauth (6.4), not a generic fail", async () => {
  const fakeFetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    const isSnap = body.commands.some((c) => c.command === "snapshot");
    const results = isSnap
      ? [{ command: "snapshot", ok: true, snapshot: "Sign in to continue  Password" }]
      : [{ command: "click", ok: false, error: { message: "element not found" } }];
    // The page object carries the redirected URL.
    return { ok: true, status: 200, text: async () => JSON.stringify({ results, page: { url: "https://site.example/login?next=/app" } }) };
  };
  const steel = createSteelProvider({ baseUrl: "http://steel", fetchImpl: fakeFetch });
  const out = await steel.run({ sessionId: "s1", steps: [{ op: "click", target: "#go" }] });
  assert.equal(out.status, "needs_reauth");
  assert.match(out.reason, /sign-in|expired/);
});

test("steel: ordinary element-missing failure stays fail (negative control)", async () => {
  const fakeFetch = async () => {
    const results = [{ command: "click", ok: false, error: { message: "element not found" } }];
    return { ok: true, status: 200, text: async () => JSON.stringify({ results, page: { url: "https://site.example/app" } }) };
  };
  const steel = createSteelProvider({ baseUrl: "http://steel", fetchImpl: fakeFetch });
  const out = await steel.run({ sessionId: "s1", steps: [{ op: "click", target: "#go" }] });
  assert.equal(out.status, "fail");
});
