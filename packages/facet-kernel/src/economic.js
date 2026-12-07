// ── Economic routing (substrate-kernel-package) ────────────────────────────
//
// Model x subscription routing is a KERNEL INTERFACE, not a paid implementation.
// The paid service (词元 / sub2api) is the managed default; a self-hoster plugs
// its own provider and the local turn must not depend on the managed one.
// Credential resolution order is fixed; the host supplies the sources.

/** The credential resolution chain (request → BYOK → line pool → service default).
 *  [KERNEL PROVIDER INTERFACE] This is the kernel's provider credential chain,
 *  NOT the host's user credential resolution (which lives in lib/credential-resolve.js).
 *  Hosts must not depend on this for per-user credential lookup.
 */
export const CREDENTIAL_RESOLUTION_ORDER = Object.freeze([
  "request", // credential named on the request itself
  "byok", // tenant's own provider key
  "linePool", // a product line's shared pool key
  "serviceDefault", // the deployment default
]);

/**
 * Pick the credential per the fixed chain.
 * [KERNEL PROVIDER INTERFACE] Part of the kernel's provider fallback chain.
 * NOT the host's user credential resolution.
 * @param {{ credential?: unknown } | null} request
 * @param {{ byok?: unknown, linePool?: unknown, serviceDefault?: unknown }} sources
 * @returns {{ kind: string, credential: unknown }}
 */
export function resolveCredential(request, sources = {}) {
  const candidates = {
    request: request?.credential,
    byok: sources?.byok,
    linePool: sources?.linePool,
    serviceDefault: sources?.serviceDefault,
  };
  for (const kind of CREDENTIAL_RESOLUTION_ORDER) {
    const credential = candidates[kind];
    if (credential) return { kind, credential };
  }
  return { kind: "none", credential: null };
}

/**
 * Host-agnostic economic route over a provider the host supplies. A provider
 * implements resolve(request) -> {model, provider, credential} and
 * meter(usage, scope). Zero provider here: without one the route is unavailable
 * and falls back to the built-in resolution against the host's sources.
 */
export function createEconomicRoute({ provider = null, sources = {} } = {}) {
  const hasProvider = Boolean(provider) && typeof provider.resolve === "function";
  return {
    available: hasProvider,
    resolve(request) {
      if (hasProvider) return provider.resolve(request);
      return resolveCredential(request, sources);
    },
    meter(usage, scope) {
      if (typeof provider?.meter === "function") return provider.meter(usage, scope);
      return null;
    },
    providerPlug(spec) {
      // The host swaps `provider` for its own; kept as a no-op marker here so a
      // self-hoster can advertise a provider without the managed one.
      return { plugged: Boolean(spec), managed: false };
    },
  };
}
