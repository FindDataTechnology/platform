// ── Facet toolkit catalog ──────────────────────────────────────────────────
//
// Discovery model for every named toolkit declared by installed packs. A pack
// may declare several `manifest.toolkits[]` bundles; each becomes one catalog
// entry carrying its stable id, owning pack and selected MCP references. The
// catalog reads the installed_packs rows live, so installing/upgrading/
// uninstalling a pack changes this face without touching host code.

import { normalizeToolkits } from "../lib/pack-toolkit-spec.js";

/** Project installed packs into toolkit entries (one per declared toolkit). */
export function packToolkitEntries(installedPacks = []) {
  const packs = Array.isArray(installedPacks) ? installedPacks : [];
  const entries = [];
  for (const pack of packs) {
    const packId = String(pack?.packId ?? pack?.id ?? "").trim();
    if (!packId) continue;
    const toolkits = normalizeToolkits(pack?.manifest);
    if (toolkits.length === 0) continue;
    const packName = String(pack?.name ?? packId);
    const version = pack?.version ?? null;
    for (const tk of toolkits) {
      entries.push({
        key: `pack:${packId}:${tk.id}`,
        id: `${packId}:${tk.id}`,
        toolkitId: tk.id,
        title: tk.title,
        description: tk.description,
        packId,
        packName,
        version,
        source: "pack",
        mcpServers: tk.mcpServers.map((s) => ({
          registryName: s.registryName,
          allowTools: s.allowTools,
        })),
      });
    }
  }
  return entries;
}

export function buildToolkitCatalogPayload({
  packs = [],
  now = Date.now(),
  store = null,
  error = null,
} = {}) {
  return {
    ok: true,
    toolkits: packToolkitEntries(packs),
    sources: ["installed_packs"],
    sampledAt: now,
    ...(store ? { store } : {}),
    ...(error ? { error } : {}),
  };
}
