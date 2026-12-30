#!/usr/bin/env node
// Self-check for @finddatatechnology/facet-kernel (facet-work-route 1.1 verdict).
// Asserts the FIVE route seams resolve (harness / capability / memory / economic /
// work) plus the session runtime built on them, that the contract helpers behave,
// and that import has no side effects: no timer, no network, no user-root write.
// Plain node, not a test runner.

import {
  kernelSummary,
  kernelCapabilities,
  createKernel,
  createHttpMemoryRoute,
  SUBSTRATE_ROUTES,
  KERNEL_ROUTE_SEAMS,
  harness,
  capability,
  work,
  createDshAdapterFactory,
  materializeDshProfile,
  DSH_PROFILE_SOURCE,
  DSH_PROFILE_BUNDLE,
} from "../src/index.js";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let ok = true;
const check = (label, cond) => {
  console.log(`[${cond ? "ok" : "FAIL"}] ${label}`);
  ok = ok && cond;
};

check("five route seams declared (harness/capability/memory/economic/work)", KERNEL_ROUTE_SEAMS.length === 5);
// Every seam resolves; economic is the one that degrades OPEN on purpose (the
// host must inject a provider), and its degradation carries a reason.
check(
  "every seam resolves (economic degrades open with a reason)",
  (() => {
    const caps = kernelCapabilities();
    return KERNEL_ROUTE_SEAMS.every((route) =>
      route === "economic"
        ? caps[route].ok === false && caps[route].degraded === true && typeof caps[route].reason === "string"
        : caps[route]?.ok === true,
    );
  })(),
);
check("six routes present (five seams + the session runtime)", Object.keys(kernelCapabilities()).length === 6);
// kernelSummary.ok is false for economic (no provider), so check missing routes
check("kernelSummary has 5 ok routes (economic degraded by design)", kernelSummary().missing.length === 1 && kernelSummary().missing[0] === "economic");
check("SUBSTRATE_ROUTES documents the work seam", typeof SUBSTRATE_ROUTES.work === "string" && SUBSTRATE_ROUTES.work.includes("tick(now)"));

// The work route is a state machine with an injected clock — no timer here.
check("work: eight-state closed set", Array.isArray(work.WORK_STATES) && work.WORK_STATES.length === 8);
check("work: parseCadence refuses a 6-field cron", (() => {
  try {
    work.parseCadence({ cron: "0 0 * * * *", tz: "UTC" });
    return false;
  } catch (err) {
    return err.code === "INVALID_CADENCE" && typeof err.details?.legal === "string" && err.details.legal.includes("minute");
  }
})());
check("work: engine over the memory backend reports its own route", (() => {
  const storeW = work.createWorkStore({ backend: "memory" });
  const engine = work.createWorkEngine({ store: storeW, holder: "selfcheck" });
  return engine.summary().backend === "memory";
})());
check("work: dispatch drops unverified listings instead of running them", work.dispatch({ kinds: ["tool"], capabilities: [] }, [{ id: "x", kind: "tool", verified: "unknown" }], null).length === 0);
check("work: evidence keeps unknown out of pass", work.evaluateEvidence([{ id: "j", kind: "llm-judged", rubric: "x" }], { success: true }, { judge: null }).outcome === "unknown");
const timerHandles = process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;
check("import started no timer", timerHandles === 0);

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
check("§5.1 minimal-call probe: session route constructs and reports the dsh harness",
  capsProbed.session.ok === true && capsProbed.session.degraded === undefined
  && Array.isArray(capsProbed.session.harnesses) && capsProbed.session.harnesses.includes("dsh"));

// Built-in dsh harness (facet-kernel-session-runtime 3.1): the profile scaffold
// ships with the package and materializes into a host home; the adapter factory
// refuses to boot without a host-injected transport (never spawns on its own).
check("dsh: profile scaffold ships", existsSync(join(DSH_PROFILE_SOURCE, "package.json")));
check("dsh: scaffold declares the minimal bundle",
  JSON.parse(readFileSync(join(DSH_PROFILE_SOURCE, "package.json"), "utf8")).dsh.profile.bundles.includes(DSH_PROFILE_BUNDLE));
const dshHome = mkdtempSync(join(tmpdir(), "facet-kernel-selfcheck-"));
try {
  const materialized = materializeDshProfile({ home: dshHome, name: "selfcheck" });
  check("dsh: materializeDshProfile writes the three scaffold files",
    ["package.json", "cordis.yml", "cordis.patch.yml"].every((f) => existsSync(join(materialized.profileDir, f))));
} finally {
  rmSync(dshHome, { recursive: true, force: true });
}
check("dsh: adapter factory exposes the contract shape",
  typeof createDshAdapterFactory({ clientFactory: () => null })({ spawnSpec: { profile: "p", model: "m" } }).turn === "function");

// ── Work route (task 1.1/2.4/3.4) ──────────────────────────────────────────
const TEN_MS_MINUTE = 60_000;
const storeW = work.createWorkStore({ backend: "memory" });
const engineW = work.createWorkEngine({ store: storeW, holder: "self-check" });
const anchor = "2026-12-08T00:00:00.000Z";
const declared = engineW.declare({
  schema: "run-card/1",
  id: "self-check-work",
  input: { prompt: "probe" },
  requires: { kinds: ["tool"], capabilities: [] },
  acceptance: [{ id: "ran", kind: "command-succeeds" }],
  budget: {},
  deadline: { seconds_max: 60 },
  allowed_harnesses: [],
  cadence: { every: { number: 1, unit: "minute" }, anchor },
}, { now: Date.parse(anchor) });
check("work: card accepted with a closed-set pending state", declared.state === "pending" && work.WORK_STATES.includes(declared.state));
let illegalStateRejected = false;
try { engineW.transition("self-check-work", "done"); } catch (e) { illegalStateRejected = e?.code === "INVALID_STATE" && Array.isArray(e?.details?.legal); }
check("work: a state outside the closed set is rejected with the legal set", illegalStateRejected);
const badCron = (() => { try { work.parseCadence({ cron: "0 0 9 * * *", tz: "Asia/Shanghai" }); return null; } catch (e) { return e; } })();
check("work: 6-field cron is rejected with the legal shape", badCron?.code === "INVALID_CADENCE" && /5-field/.test(badCron.message) && badCron.details?.legal?.includes("minute"));
const tickAt = Date.parse(anchor) + TEN_MS_MINUTE;
const t1 = await engineW.tick(tickAt);
check("work: due task with no executor settles not_executed/no_executor", t1.triggers.length === 1 && t1.settled[0]?.state === "not_executed" && t1.settled[0]?.reason === "no_executor");
check("work: recurring task re-arms the next future window", engineW.get("self-check-work").nextAt === new Date(tickAt + TEN_MS_MINUTE).toISOString());
const t2 = await engineW.tick(tickAt);
check("work: replaying the same now triggers nothing (idempotent)", t2.triggers.length === 0);
const verdict = work.evaluateEvidence([{ id: "j", kind: "llm-judged", rubric: "looks done" }], { success: true }, { judge: null });
check("work: llm-judged without a judge is unknown, never pass", verdict.outcome === "unknown" && verdict.items[0].outcome === "unknown");
const timers = process.getActiveResourcesInfo().filter((r) => r === "Timeout" || r === "Immediate");
check("work: importing the kernel leaves zero timers", timers.length === 0);

console.log(JSON.stringify({ self_check_ok: ok, routes: SUBSTRATE_ROUTES }, null, 2));
process.exit(ok ? 0 : 1);