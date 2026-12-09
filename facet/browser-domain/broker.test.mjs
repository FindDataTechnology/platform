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
  store.set("a@x.com", "steel", { cookies: "A" });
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

test("steel provider maps step vocabulary to Steel commands", async () => {
  let captured = null;
  const fakeFetch = async (_url, opts) => {
    captured = JSON.parse(opts.body);
    return { ok: true, status: 200, text: async () => JSON.stringify({ results: [{ ok: true }] }) };
  };
  const steel = createSteelProvider({ baseUrl: "http://steel", fetchImpl: fakeFetch });
  await steel.run({ sessionId: "s1", steps: [{ op: "goto", url: "https://e" }, { op: "assertText", text: "Hi" }, { op: "click", target: "#go" }] });
  assert.deepEqual(captured.commands, [
    { command: "navigate", url: "https://e" },
    { command: "wait", text: "Hi" },
    { command: "click", target: "#go" },
  ]);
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
