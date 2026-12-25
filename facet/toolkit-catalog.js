// ── Facet toolkit catalog ──────────────────────────────────────────────────
//
// Discovery model for every named toolkit declared by installed packs AND by
// platform layer providers. THIS FILE IS A PROJECTION of the shared
// capability registry (`capability-registry.js`): pack `manifest.toolkits[]`
// and platform provider declarations both land in the same registry, so the
// catalog route and `#/infra` never compute two different answers.

import {
  buildCapabilityRegistry,
  normalizeInstalledPacks,
} from "./capability-registry.js";

/** Project installed packs into toolkit entries (one per declared toolkit). */
export function packToolkitEntries(installedPacks = []) {
  const registry = buildCapabilityRegistry({
    packs: normalizeInstalledPacks(installedPacks),
    builtins: [],
    platformDeclarations: [],
  });
  return registry.capabilities.toolkits.filter((t) => t.source === "pack");
}

export function buildToolkitCatalogPayload({
  packs = [],
  now = Date.now(),
  store = null,
  error = null,
  platformDeclarations = undefined,
  workspaceUrl = undefined,
} = {}) {
  const registry = buildCapabilityRegistry({
    packs: normalizeInstalledPacks(packs),
    builtins: [],
    ...(platformDeclarations !== undefined ? { platformDeclarations } : {}),
    ...(workspaceUrl !== undefined ? { workspaceUrl } : {}),
  });
  return {
    ok: true,
    toolkits: registry.capabilities.toolkits,
    sources: ["platform_layers", "installed_packs"],
    sampledAt: now,
    ...(store ? { store } : {}),
    ...(error ? { error } : {}),
  };
}