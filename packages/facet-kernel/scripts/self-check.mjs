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
} from "../src/index.js";

let ok = true;
const check = (label, cond) => {
  console.log(`[${cond ? "ok" : "FAIL"}] ${label}`);
  ok = ok && cond;
};

check("four routes present", Object.keys(kernelCapabilities()).length === 4);
// kernelSummary.ok is false for economic (no provider), so check missing routes
check("kernelSummary has 3 ok routes (harness/capability/memory)", kernelSummary().missing.length === 1 && kernelSummary().missing[0] === "economic");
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

// Economic route: createEconomicRoute is the only exported function; without provider it's degraded
check("economic route createEconomicRoute exists", typeof createKernel({}).economic.resolve === "function");
check("economic route degraded without provider", kernelCapabilities().economic.ok === false);
check("economic route reason mentions no provider", kernelCapabilities().economic.reason?.includes("no provider") === true);

// §5.1: kernelCapabilities now minimally CALLS each factory (not just typeof),
// so ok===true with no degraded reason proves the probe ran clean. (The throw
// path itself can't be triggered here — the kernel imports its own modules
// statically; breaking a factory in source flips these checks red.)
const capsProbed = kernelCapabilities();
check("§5.1 minimal-call probes: harness/capability/memory call clean",
  capsProbed.harness.ok === true && capsProbed.capability.ok === true && capsProbed.memory.ok === true
  && capsProbed.harness.degraded === undefined && capsProbed.capability.degraded === undefined
  && capsProbed.memory.degraded === undefined);

console.log(JSON.stringify({ self_check_ok: ok, routes: SUBSTRATE_ROUTES }, null, 2));
process.exit(ok ? 0 : 1);
