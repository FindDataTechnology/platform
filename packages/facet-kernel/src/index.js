// ── @finddatatechnology/facet-kernel ───────────────────────────────────────
//
// The open-core execution substrate kernel: five host-agnostic ROUTE SEAMS
// (harness / capability / memory / economic / work) plus the session runtime
// built on them. Hosts (壹座 / 万星 / any third-party harness) consume this
// package and supply their own adapters and executors; the kernel never depends
// on a host. Import has no side effects, starts no timer and needs no network. Built-in harnesses are dsh (kernel owns
// profile+adapter, host injects transport) and acp (host injects the adapter):
// its minimal profile ships here, its spawn transport stays with the host.

import * as harnessRoutes from "./harness.js";
import * as capabilityRoutes from "./capability.js";
import * as workRoutes from "./work.js";
import { createWorkStore } from "./work-store.js";
import { createMemoryRoute, createHttpMemoryRoute } from "./memory.js";
import { createEconomicRoute } from "./economic.js";
import { createSession, createSessionFromAdapters } from "./session.js";
import { createDshAdapterFactory, materializeDshProfile } from "./dsh.js";
export * as harness from "./harness.js";
export * as capability from "./capability.js";
export * as capabilityAssembly from "./capability-assembly.js";
export * as ability from "./ability.js";
export * as abilityHostProfile from "./ability-host-profile.js";
export * as abilityParity from "./ability-parity.js";
export * as abilityService from "./ability-service.js";
export * as capabilityProfile from "./capability-profile.js";
export * as work from "./work.js";
export { createWorkEngine, createWorkStore, createExecutorRegistry, createToolExecutor, createHarnessExecutor, createSessionHarnessExecutor, dispatch, evaluateEvidence, parseCadence, nextOccurrence, cadencePeriodMs, occurrencesBetween, WORK_STATES, NOT_EXECUTED_REASONS, EVIDENCE_KINDS, CARD_FIELDS, CARD_FORBIDDEN_FIELDS, WORK_LEDGER_FIELDS, attributeUsage, chooseBackend, WORK_BOOK_FILES, NODE_PROFILE_FIELDS, nodeProfileLabels, matchNodeResources } from "./work.js";
export {
  ABILITY_SCHEMA,
  ABILITY_MOUNT_SCHEMA,
  canonicalJson,
  abilityDigest,
  parseSemver,
  isValidSemver,
  compareSemver,
  satisfiesRange,
  selectVersion,
  validateAbilityManifest,
  normalizeAbilityRefs,
  normalizePackAbilityRefs,
  resolveAbilityBindings,
  diffAbilityManifests,
} from "./ability.js";
export {
  CAPABILITY_SET_SCHEMA,
  CAPABILITY_KINDS,
  validateCapabilityDeclarations,
  capabilityAtomsFromManifest,
  scoreCapabilityAtom,
  resolveCapabilitySet,
  capabilitySetDigest,
  verifyCapabilitySetSnapshot,
} from "./capability-assembly.js";
export {
  CAPABILITY_PROFILE_SCHEMA,
  CAPABILITY_PROFILE_RESOLVE_SCHEMA,
  validateCapabilityProfile,
  resolveCapabilityProfile,
} from "./capability-profile.js";
export {
  CAPABILITY_ATTRIBUTION_SCHEMA,
  CAPABILITY_PROPOSALS_SCHEMA,
  capabilityAttribution,
  proposeCapabilityRevisions,
} from "./capability-attribution.js";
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
  work: "task + cadence engine (host supplies executors and the clock; tick(now) is injected)",
  session: "turn loop + adapter lifecycle + provider resolution (host supplies adapters)",
});

/**
 * The five route SEAMS a host consumes and the attribution ledger must account
 * for (substrate-kernel: harness / 能力 / 记忆 / 经济 / 工作). `session` above is
 * the turn-loop runtime composed from them, not a seam of its own, so it is not
 * in this list — the ledger check compares against exactly these five.
 */
export const KERNEL_ROUTE_SEAMS = Object.freeze(["harness", "capability", "memory", "economic", "work"]);

/** Minimal callable shape each kernel route must provide. */
const ROUTE_MINIMA = {
  harness: { fns: ["createHarnessRegistry"], other: ["ADAPTER_CAPABILITIES"] },
  capability: { fns: ["validatePackManifest", "resolvePackId"], other: [] },
  memory: { fns: ["createMemoryRoute", "createHttpMemoryRoute"], other: [] },
  economic: { fns: ["createEconomicRoute"], other: [] },
  work: { fns: ["createWorkEngine", "createWorkStore", "parseCadence", "dispatch", "evaluateEvidence", "createSessionHarnessExecutor"], other: ["WORK_STATES", "NOT_EXECUTED_REASONS"] },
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
  work: () => {
    // Probe the work route with an EPHEMERAL memory store: proving the engine
    // constructs must not create files under the user root at import/probe time.
    // No tick is called; no timer can exist.
    const engine = workRoutes.createWorkEngine({ store: createWorkStore({ backend: "memory" }), holder: "probe" });
    return { summary: engine.summary(), states: workRoutes.WORK_STATES.length };
  },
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
    work: { ok: _ok(workRoutes.createWorkEngine) && _ok(workRoutes.parseCadence) && _ok(workRoutes.dispatch) && _ok(workRoutes.evaluateEvidence) && _ok(workRoutes.createSessionHarnessExecutor) && _ok(createWorkStore) && Array.isArray(workRoutes.WORK_STATES) },
    session: { ok: _ok(createSession) && _ok(createSessionFromAdapters), harnesses: ["dsh"] },
  };
  for (const [route, required] of Object.entries(ROUTE_MINIMA)) {
    const mod = route === "harness" ? harnessRoutes : route === "capability" ? capabilityRoutes
      : route === "memory" ? { createMemoryRoute, createHttpMemoryRoute }
      : route === "economic" ? { createEconomicRoute }
      : route === "work" ? { createWorkEngine: workRoutes.createWorkEngine, createWorkStore: workRoutes.createWorkStore, ...workRoutes }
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
  // The work route reports itself through its own summary: the states map must
  // enumerate all eight states and the state count must be 8.
  if (caps.work.ok && probed.work && (Object.keys(probed.work.summary?.states ?? {}).length !== 8 || probed.work.states !== 8)) {
    caps.work = { ok: false, degraded: true, reason: "work engine summary is not self-consistent" };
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
 * Assemble a kernel bound to a host's adapters / memory client / provider / work store.
 *
 * `dshClientFactory` (optional) registers the built-in dsh harness under the
 * name "dsh" — the host supplies only the spawn transport; the profile and the
 * turn adapter come from the kernel. An explicit `adapters.dsh` wins.
 * `acpAdapterFactory` (optional) registers the ACP harness under "acp".
 * Work route parameters allow the host to inject a durable store, executors, ledger, and judge.
 */
export function createKernel({
  adapters = {},
  memoryClient = null,
  economicProvider = null,
  credentialSources = {},
  dshClientFactory = null,
  acpAdapterFactory = null,
  workStore = null,
  workSpace = "default",
  workHolder = "host",
  workExecutors = [],
  workLedger = null,
  workJudge = null,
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

  // Work engine: if host provides a store, use it; otherwise create ephemeral memory store.
  // The host supplies executors and drives tick(now); the kernel owns the
  // clock contract, not a second timer.
  const workEngine = workRoutes.createWorkEngine({
    store: workStore ?? createWorkStore({ backend: "memory" }),
    space: workSpace,
    holder: workHolder,
    executors: workExecutors,
    ledger: workLedger,
    judge: workJudge,
  });

  return {
    harness: harnessRegistry,
    capability: capabilityRoutes,
    memory: createMemoryRoute(memoryClient),
    economic: createEconomicRoute({ provider: economicProvider, sources: credentialSources }),
    work: workEngine,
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