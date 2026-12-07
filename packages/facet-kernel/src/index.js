// ── @finddatatechnology/facet-kernel ───────────────────────────────────────
//
// The open-core execution substrate kernel: four host-agnostic routing
// interfaces. Hosts (壹座 / 萬星 / any third-party harness) consume this package
// and supply their own adapters; the kernel never depends on a host. Import has
// no side effects and needs no network.

import * as harnessRoutes from "./harness.js";
import * as capabilityRoutes from "./capability.js";
import { createMemoryRoute, createHttpMemoryRoute } from "./memory.js";
import { createEconomicRoute } from "./economic.js";
export * as harness from "./harness.js";
export * as capability from "./capability.js";
export { createMemoryRoute, createHttpMemoryRoute } from "./memory.js";
export { createEconomicRoute, resolveCredential, CREDENTIAL_RESOLUTION_ORDER } from "./economic.js";
// NOTE: resolveCredential/CREDENTIAL_RESOLUTION_ORDER are [KERNEL PROVIDER INTERFACE]
// — the kernel's provider fallback chain. They are NOT the host's economic route
// (which is lib/credential-resolve.js, marked own-implementation in source-of-truth.json).

export const SUBSTRATE_ROUTES = Object.freeze({
  harness: "adapter contract + registry (host supplies adapters)",
  capability: "pack format + manifest validation",
  memory: "user-root client seam (host supplies client)",
  economic: "provider interface + credential resolution chain",
});

function _ok(fn) {
  return typeof fn === "function";
}

/** Minimal callable shape each kernel route must provide. */
const ROUTE_MINIMA = {
  harness: { fns: ["createHarnessRegistry"], other: ["ADAPTER_CAPABILITIES"] },
  capability: { fns: ["validatePackManifest", "resolvePackId"], other: [] },
  memory: { fns: ["createMemoryRoute", "createHttpMemoryRoute"], other: [] },
  economic: { fns: ["createEconomicRoute"], other: [] },
};

/** Per-route resolution report. All four are provided by this package. */
export function kernelCapabilities() {
  const caps = {
    harness: { ok: _ok(harnessRoutes.createHarnessRegistry) && Array.isArray(harnessRoutes.ADAPTER_CAPABILITIES) },
    capability: { ok: _ok(capabilityRoutes.validatePackManifest) && _ok(capabilityRoutes.resolvePackId) },
    memory: { ok: _ok(createMemoryRoute) && _ok(createHttpMemoryRoute) },
    economic: { ok: _ok(createEconomicRoute) },
  };
  for (const [route, required] of Object.entries(ROUTE_MINIMA)) {
    const mod = route === "harness" ? harnessRoutes : route === "capability" ? capabilityRoutes
      : route === "memory" ? { createMemoryRoute, createHttpMemoryRoute }
      : { createEconomicRoute };
    const missing = [];
    for (const name of required.fns) {
      if (!_ok(mod[name])) missing.push(name);
    }
    for (const name of required.other) {
      if (!mod[name]) missing.push(name);
    }
    if (missing.length) {
      caps[route] = { ok: false, missing };
    }
  }
  return caps;
}

/** Safe summary: no file paths, suitable for a public status surface. */
export function kernelSummary() {
  const routes = kernelCapabilities();
  const missing = Object.entries(routes).filter(([, v]) => !v.ok).map(([k]) => k);
  return {
    ok: missing.length === 0,
    routes: Object.fromEntries(Object.entries(routes).map(([k, v]) => [k, v.ok])),
    missing,
  };
}

/** Assemble a kernel bound to a host's adapters / memory client / provider. */
export function createKernel({ adapters = {}, memoryClient = null, economicProvider = null, credentialSources = {} } = {}) {
  return {
    harness: harnessRoutes.createHarnessRegistry({ adapters }),
    capability: capabilityRoutes,
    memory: createMemoryRoute(memoryClient),
    economic: createEconomicRoute({ provider: economicProvider, sources: credentialSources }),
  };
}
