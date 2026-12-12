// kernel-economic-provider.js — the host's economic route: the kernel's
// createEconomicRoute seam with 壹座's credential cascade plugged in as the
// provider (openspec: converge-kernel-consumption-and-attribution).
//
// The cascade in credential-resolve.js stays the single implementation of
// "tool > server > user > none". This module only wraps it in the shape the
// kernel route accepts, so the host consumes the kernel interface instead of
// owning a second route.

import { createEconomicRoute } from "../packages/facet-kernel/src/economic.js";
import { resolveCredentialField } from "./credential-resolve.js";

/**
 * Provider for createEconomicRoute. `request` is the cascade's call shape
 * ({owner, scope, field, server?, tool?, cryptoOpts?}); the kernel's model /
 * provider fields pass through when a caller supplies them, and `credential`
 * carries the cascade's {value, layer}.
 */
export const credentialProvider = {
  async resolve(request = {}) {
    const { value, layer } = await resolveCredentialField(request);
    return {
      model: request.model ?? null,
      provider: request.provider ?? null,
      credential: value == null ? null : { value, layer },
    };
  },
  // No metering at this boundary today — a null delegate, not invented metering.
  meter() {
    return null;
  },
};

/** The host's economic route: the kernel seam + this host's provider. */
export const economicRoute = createEconomicRoute({ provider: credentialProvider });

/** One credential field through the kernel route, in the cascade's own result shape. */
export async function resolveCredentialViaKernel(request) {
  const { credential } = await economicRoute.resolve(request);
  return credential ?? { value: null, layer: "none" };
}
