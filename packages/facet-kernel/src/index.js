// ── @finddatatechnology/facet-kernel ───────────────────────────────────────
//
// The open-core execution substrate kernel: five host-agnostic routing
// interfaces. Hosts (壹座 / 萬星 / any third-party harness) consume this package
// and supply their own adapters; the kernel never depends on a host. Import has
// no side effects and needs no network. Built-in harnesses are dsh (kernel owns
// profile+adapter, host injects transport) and acp (host injects the adapter):
// its minimal profile ships here, its spawn transport stays with the host.

import * as harnessRoutes from "./harness.js";
import * as capabilityRoutes from "./capability.js";
import { createMemoryRoute, createHttpMemoryRoute } from "./memory.js";
import { createEconomicRoute } from "./economic.js";
import { createSession, createSessionFromAdapters } from "./session.js";
import { createDshAdapterFactory, materializeDshProfile } from "./dsh.js";
export * as harness from "./harness.js";
export * as capability from "./capability.js";
export * as dsh from "./dsh.js";
export { createMemoryRoute, createHttpMemoryRoute } from "./memory.js";
export { createEconomicRoute } from "./economic.js";
export { createSession, createSessionFromAdapters, resolveProviderEnv, providerEnv } from "./session.js";
export {
  createDshAdapterFactory,
  materializeDshProfile,
  DshSessionAdapter,
  DSH_DEFAULT_PROFILE,
  DSH_DEFAULT_PROVIDER,
  DSH_PROFILE_BUNDLE,
  DSH_PROFILE_SOURCE,
} from "./dsh.js";

export const SUBSTRATE_ROUTES = Object.freeze({
  harness: "adapter contract + registry (host supplies adapters)",
  capability: "pack format + manifest validation",
  memory: "user-root client seam (host supplies client)",
  economic: "provider interface (host supplies provider)",
  session: "turn loop + adapter lifecycle + provider resolution (host supplies adapters)",
});

/** Minimal callable shape each kernel route must provide. */
const ROUTE_MINIMA = {
  harness: { fns: ["createHarnessRegistry"], other: ["ADAPTER_CAPABILITIES"] },
  capability: { fns: ["validatePackManifest", "resolvePackId"], other: [] },
  memory: { fns: ["createMemoryRoute", "createHttpMemoryRoute"], other: [] },
  economic: { fns: ["createEconomicRoute"], other: [] },
  session: { fns: ["createSession", "createSessionFromAdapters", "createDshAdapterFactory", "materializeDshProfile"], other: [] },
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
  session: () => {
    // Session needs a harness registry with at least a fake adapter AND a
    // provider — the run layer refuses to construct without one (no silent
    // platform fallback). The probe supplies a throwaway BYOK credential.
    const fakeAdapter = {
      name: "fake",
      start: async () => {},
      turn: async () => ({ text: "ok", stopReason: "complete" }),
      stop: async () => {},
      pid: () => 0,
      capabilities: () => ({}),
    };
    const registry = harnessRoutes.createHarnessRegistry({ adapters: { fake: () => fakeAdapter } });
    return createSession({
      harness: registry,
      key: "fake",
      spawnSpec: {},
      provider: { baseUrl: "http://probe.invalid", apiKey: "probe", model: "probe" },
    });
  },
};

/** Per-route resolution report. All five are provided by this package. */
export function kernelCapabilities() {
  const caps = {
    harness: { ok: _ok(harnessRoutes.createHarnessRegistry) && Array.isArray(harnessRoutes.ADAPTER_CAPABILITIES) },
    capability: { ok: _ok(capabilityRoutes.validatePackManifest) && _ok(capabilityRoutes.resolvePackId) },
    memory: { ok: _ok(createMemoryRoute) && _ok(createHttpMemoryRoute) },
    economic: { ok: _ok(createEconomicRoute) },
    session: { ok: _ok(createSession) && _ok(createSessionFromAdapters), harnesses: ["dsh"] },
  };
  for (const [route, required] of Object.entries(ROUTE_MINIMA)) {
    const mod = route === "harness" ? harnessRoutes : route === "capability" ? capabilityRoutes
      : route === "memory" ? { createMemoryRoute, createHttpMemoryRoute }
      : route === "economic" ? { createEconomicRoute }
      : { createSession, createSessionFromAdapters, createDshAdapterFactory, materializeDshProfile };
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
  // Session probe returns a session object with turn/stop/info — verify shape
  if (caps.session.ok && probed.session) {
    const s = probed.session;
    if (typeof s.turn !== "function" || typeof s.stop !== "function" || typeof s.info !== "function") {
      caps.session = { ok: false, degraded: true, reason: "session factory returned invalid shape" };
    }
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

/**
 * Assemble a kernel bound to a host's adapters / memory client / provider.
 *
 * `dshClientFactory` (optional) registers the built-in dsh harness under the
 * name "dsh" — the host supplies only the spawn transport; the profile and the
 * turn adapter come from the kernel. An explicit `adapters.dsh` wins.
 */
export function createKernel({
  adapters = {},
  memoryClient = null,
  economicProvider = null,
  credentialSources = {},
  dshClientFactory = null,
  acpAdapterFactory = null,
} = {}) {
  // Built-in harnesses. The kernel never imports a host's adapter class (it must
  // not depend on a host); the host injects a factory that builds one. `dsh`
  // gets its profile/adapter from the kernel (only the transport is injected);
  // `acp` is fully the host's adapter class (agent-runner/harness/acp.js) behind
  // a factory, registered under "acp" so createSession({ key: "acp" }) works.
  // An explicit `adapters.<name>` always wins over a built-in factory.
  const withDsh = dshClientFactory && !adapters.dsh
    ? { ...adapters, dsh: createDshAdapterFactory({ clientFactory: dshClientFactory }) }
    : adapters;
  const registered = acpAdapterFactory && !withDsh.acp
    ? { ...withDsh, acp: acpAdapterFactory }
    : withDsh;
  const harnessRegistry = harnessRoutes.createHarnessRegistry({ adapters: registered });
  return {
    harness: harnessRegistry,
    capability: capabilityRoutes,
    memory: createMemoryRoute(memoryClient),
    economic: createEconomicRoute({ provider: economicProvider, sources: credentialSources }),
    session: {
      createSession: (options) => createSession({ harness: harnessRegistry, ...options }),
      createSessionFromAdapters: (options) => createSessionFromAdapters({ adapters: registered, ...options }),
      materializeDshProfile,
    },
  };
}

// Session supervision (agent-session-supervisor): tiered recovery for long turns.
export {
  RECOVERY_TIERS,
  OUTCOMES,
  DEFAULT_LIMITS,
  planTiers,
  classifyAttemptOutcome,
  renderSeed,
  isRetryableError,
  createSessionSupervisor,
  runTurnSupervised,
} from "./session-supervise.js";
