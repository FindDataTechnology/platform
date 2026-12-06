#!/usr/bin/env node
// Self-check for @finddatatechnology/facet-kernel (task 1.1 verdict).
// Asserts the four routes resolve, the contract helpers behave, and import has
// no side effects / no network. Plain node, not a test runner.

import {
  kernelSummary,
  kernelCapabilities,
  createKernel,
  createHttpMemoryRoute,
  SUBSTRATE_ROUTES,
  harness,
  capability,
  resolveCredential,
  CREDENTIAL_RESOLUTION_ORDER,
} from "../src/index.js";

let ok = true;
const check = (label, cond) => {
  console.log(`[${cond ? "ok" : "FAIL"}] ${label}`);
  ok = ok && cond;
};

check("four routes present", Object.keys(kernelCapabilities()).length === 4);
check("kernelSummary ok", kernelSummary().ok === true);
check("capability: CJK-only name falls back to draft-pack", capability.validatePackManifest({ name: "识律 电商", skills: ["a", "b"] }).id === "draft-pack");
check("capability: skills normalized", capability.validatePackManifest({ name: "x", skills: ["a", { name: "b" }] }).skills.length === 2);

const fakeAdapter = {
  name: "fake",
  start: async () => ({}),
  turn: async () => "OK",
  stop: async () => {},
  pid: () => 1,
  capabilities: () => ({ stream: true }),
};
const registry = harness.createHarnessRegistry({ adapters: { fake: () => fakeAdapter } });
check("harness registry creates a valid adapter", registry.create("fake").name === "fake");
check("harness registry rejects unknown name", (() => { try { registry.create("nope"); return false; } catch { return true; } })());
check("assertAdapter rejects a missing method", (() => { try { harness.assertAdapter({ name: "bad" }); return false; } catch { return true; } })());

check("credential order has 4 steps", CREDENTIAL_RESOLUTION_ORDER.length === 4);
check("resolveCredential prefers request", resolveCredential({ credential: "r" }, { byok: "b" }).kind === "request");
check("resolveCredential falls to serviceDefault", resolveCredential({}, { serviceDefault: "d" }).kind === "serviceDefault");

const kernel = createKernel();
check("createKernel memory unavailable without client", kernel.memory.available === false);
check("createKernel economic unavailable without provider", kernel.economic.available === false);
check("http memory route unavailable without token", createHttpMemoryRoute({}).available === false);
check("http memory route available with token", createHttpMemoryRoute({ baseUrl: "http://x", token: "t" }).available === true);
check("http memory route exposes mutate", typeof createHttpMemoryRoute({ baseUrl: "http://x", token: "t" }).mutate === "function");

// §3.1 mutate: missing prerequisite degrades to null; an unknown op is rejected
// BEFORE any network call (the injected fetch must never run).
check("http memory mutate returns null without token", (await createHttpMemoryRoute({}).mutate({ path: "p", op: "set_tier" })) === null);
let unknownOpRejected = false;
try {
  await createHttpMemoryRoute({
    baseUrl: "http://x",
    token: "t",
    fetchImpl: async () => { throw new Error("unknown op must not be forwarded"); },
  }).mutate({ path: "p", op: "bogus" });
} catch (e) {
  unknownOpRejected = e?.code === "INVALID_MEMORY_OP";
}
check("http memory mutate rejects unknown op before forwarding", unknownOpRejected);

console.log(JSON.stringify({ self_check_ok: ok, routes: SUBSTRATE_ROUTES }, null, 2));
process.exit(ok ? 0 : 1);
