// ── @finddatatechnology/facet-kernel ───────────────────────────────────────
//
// The open-core execution substrate kernel: four host-agnostic routing
// interfaces. Hosts (壹座 / 萬星 / any third-party harness) consume this package
// and supply their own adapters; the kernel never depends on a host. Import has
// no side effects and needs no network.

import * as harness from "./harness.js";
import * as capability from "./capability.js";
import { createMemoryRoute } from "./memory.js";
import { createEconomicRoute, resolveCredential } from "./economic.js";
export * as harness from "./harness.js";
export * as capability from "./capability.js";
export { createMemoryRoute, createHttpMemoryRoute } from "./memory.js";
export { createEconomicRoute, resolveCredential, CREDENTIAL_RESOLUTION_ORDER } from "./economic.js";

export const SUBSTRATE_ROUTES = Object.freeze({
  harness: "adapter contract + registry (host supplies adapters)",
  capability: "pack format + manifest validation",
  memory: "user-root client seam (host supplies client)",
  economic: "provider interface + credential resolution chain",
});

function _ok(fn) {
  return typeof fn === "function";
}

/** Per-route resolution report. All four are provided by this package. */
export function kernelCapabilities() {
  return {
    harness: { ok: _ok(harness.createHarnessRegistry) && Array.isArray(harness.ADAPTER_CAPABILITIES) },
    capability: { ok: _ok(capability.validatePackManifest) && _ok(capability.resolvePackId) },
    memory: { ok: _ok(createMemoryRoute) },
    economic: { ok: _ok(createEconomicRoute) && _ok(resolveCredential) },
  };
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
    harness: harness.createHarnessRegistry({ adapters }),
    capability,
    memory: createMemoryRoute(memoryClient),
    economic: createEconomicRoute({ provider: economicProvider, sources: credentialSources }),
  };
}
