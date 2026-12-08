// ── @finddatatechnology/facet-kernel ───────────────────────────────────────
//
// The open-core execution substrate kernel: five host-agnostic routing
// interfaces. Hosts (壹座 / 萬星 / any third-party harness) consume this package
// and supply their own adapters; the kernel never depends on a host. Import has
// no side effects, starts no clock and needs no network.

import * as harnessRoutes from "./harness.js";
import * as capabilityRoutes from "./capability.js";
import * as workRoutes from "./work.js";
import { createWorkStore } from "./work-store.js";
import { createMemoryRoute, createHttpMemoryRoute } from "./memory.js";
import { createEconomicRoute } from "./economic.js";
export * as harness from "./harness.js";
export * as capability from "./capability.js";
export * as work from "./work.js";
export { createWorkEngine, createWorkStore, createExecutorRegistry, createToolExecutor, createHarnessExecutor, dispatch, evaluateEvidence, parseCadence, nextOccurrence, cadencePeriodMs, occurrencesBetween, WORK_STATES, NOT_EXECUTED_REASONS, EVIDENCE_KINDS } from "./work.js";
export { createMemoryRoute, createHttpMemoryRoute } from "./memory.js";
export { createEconomicRoute } from "./economic.js";

export const SUBSTRATE_ROUTES = Object.freeze({
  harness: "adapter contract + registry (host supplies adapters)",
  capability: "pack format + manifest validation",
  memory: "user-root client seam (host supplies client)",
  economic: "provider interface (host supplies provider)",
  work: "task/cadence engine (host supplies executors; tick(now) is injected)",
});

/** Minimal callable shape each kernel route must provide. */
const ROUTE_MINIMA = {
  harness: { fns: ["createHarnessRegistry"], other: ["ADAPTER_CAPABILITIES"] },
  capability: { fns: ["validatePackManifest", "resolvePackId"], other: [] },
  memory: { fns: ["createMemoryRoute", "createHttpMemoryRoute"], other: [] },
  economic: { fns: ["createEconomicRoute"], other: [] },
  work: { fns: ["createWorkEngine", "createWorkStore", "parseCadence", "dispatch", "evaluateEvidence"], other: ["WORK_STATES", "NOT_EXECUTED_REASONS"] },
};

/** Check if a function exists and is callable. */
function _ok(fn) {
  return typeof fn === "function";
}

/** Minimal benign invocation per route (§5.1: typeof only proves existence, not callability). */
const ROUTE_PROBES = {
  harness: () => harnessRoutes.createHarnessRegistry({}),
  capability: () => {
    const manifest = capabilityRoutes.validatePackManifest({ name: "probe", skills: [] });
    return [manifest.id, capabilityRoutes.resolvePackId("probe", "probe")];
  },
  memory: () => [createMemoryRoute(null), createHttpMemoryRoute({})],
  economic: () => createEconomicRoute({}),
  // Probe the work route with an EPHEMERAL memory store: proving the engine
  // constructs must not create files under the user root at import/probe time.
  // No tick is called; no timer can exist.
  work: () => {
    const engine = workRoutes.createWorkEngine({ store: createWorkStore({ backend: "memory" }), holder: "probe" });
    return engine.summary();
  },
};

/** Per-route resolution report. All five are provided by this package. */
export function kernelCapabilities() {
  const caps = {
    harness: { ok: _ok(harnessRoutes.createHarnessRegistry) && Array.isArray(harnessRoutes.ADAPTER_CAPABILITIES) },
    capability: { ok: _ok(capabilityRoutes.validatePackManifest) && _ok(capabilityRoutes.resolvePackId) },
    memory: { ok: _ok(createMemoryRoute) && _ok(createHttpMemoryRoute) },
    economic: { ok: _ok(createEconomicRoute) },
    work: { ok: _ok(workRoutes.createWorkEngine) && _ok(workRoutes.parseCadence) && _ok(workRoutes.dispatch) && _ok(workRoutes.evaluateEvidence) },
  };
  for (const [route, required] of Object.entries(ROUTE_MINIMA)) {
    const mod = route === "harness" ? harnessRoutes : route === "capability" ? capabilityRoutes
      : route === "memory" ? { createMemoryRoute, createHttpMemoryRoute }
      : route === "work" ? workRoutes
      : { createEconomicRoute };
    const missing = [];
    for (const name of required.fns) {
      if (!_ok(mod[name])) missing.push(name);
    }
    for (const name of required.other) {
      if (!mod[name]) missing.push(name);
    }
    if (missing.length) {
      caps[route] = { ok: false, degraded: true, reason: `missing exports: ${missing.join(", ")}` };
    }
  }
  // §5.1: a function can exist yet throw on call — actually invoke each route
  // factory once with benign args so a broken export degrades loudly instead of
  // passing as a false green. Economic without a provider stays degraded (host
  // must inject one).
  const probed = {};
  for (const [route, probe] of Object.entries(ROUTE_PROBES)) {
    if (!caps[route].ok) continue; // already degraded on missing exports
    let value;
    try {
      value = probe();
    } catch (err) {
      caps[route] = { ok: false, degraded: true, reason: `${route} factory threw on minimal call: ${err?.message || err}` };
      continue;
    }
    probed[route] = value;
    if (value === null || typeof value !== "object") {
      caps[route] = { ok: false, degraded: true, reason: `${route} factory returned non-object on minimal call` };
    }
  }
  if (caps.economic.ok && !probed.economic?.available) {
    caps.economic = { ok: false, degraded: true, reason: "no provider supplied (host must inject one)" };
  }
  return caps;
}

/** Safe summary: no file paths, suitable for a public status surface. */
export function kernelSummary() {
  const routes = kernelCapabilities();
  const missing = Object.entries(routes).filter(([, v]) => !v.ok).map(([k]) => k);
  const degraded = Object.fromEntries(
    Object.entries(routes)
      .filter(([, v]) => v.degraded)
      .map(([k, v]) => [k, v.reason])
  );
  return {
    ok: missing.length === 0,
    routes: Object.fromEntries(Object.entries(routes).map(([k, v]) => [k, v.ok])),
    missing,
    ...(Object.keys(degraded).length ? { degraded } : {}),
  };
}

/** Assemble a kernel bound to a host's adapters / memory client / provider / work store. */
export function createKernel({
  adapters = {},
  memoryClient = null,
  economicProvider = null,
  credentialSources = {},
  workStore = null,
  workSpace = "default",
  workHolder = "host",
  workExecutors = [],
  workLedger = null,
  workJudge = null,
} = {}) {
  return {
    harness: harnessRoutes.createHarnessRegistry({ adapters }),
    capability: capabilityRoutes,
    memory: createMemoryRoute(memoryClient),
    economic: createEconomicRoute({ provider: economicProvider, sources: credentialSources }),
    work: workRoutes.createWorkEngine({
      // Without a host store the route still constructs (memory backend) but is
      // ephemeral: the host must pass a user-root store for durable tasks.
      store: workStore ?? createWorkStore({ backend: "memory" }),
      space: workSpace,
      holder: workHolder,
      executors: workExecutors,
      ledger: workLedger,
      judge: workJudge,
    }),
  };
}
