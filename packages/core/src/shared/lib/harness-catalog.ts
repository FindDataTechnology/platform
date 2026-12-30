// ── Harness catalog projection (openspec: unify-harness-capability-domain) ───
//
// The web bundle reads the ONE canonical catalog file the server, gateway and
// runner read — no hand-typed second table here (D1/D3). Facet ids are derived
// at module load; the pickers below bound their options to these ids.

import HARNESS_CATALOG from "@platform/lib/harness-catalog.json" with { type: "json" };

type CatalogHarness = {
  id: string;
  install?: unknown;
  execute?: { names?: string[] } | null;
  aliases?: string[];
};

const HARNESSES = (HARNESS_CATALOG as { harnesses: CatalogHarness[] }).harnesses;

/** Canonical install-target ids (records carrying the `install` facet). */
export const INSTALL_HARNESS_IDS: string[] = HARNESSES.filter((h) => h.install).map((h) => h.id);

/** Canonical execution-harness ids (records carrying the `execute` facet). */
export const EXECUTE_HARNESS_IDS: string[] = HARNESSES.filter((h) => h.execute).map((h) => h.id);

// Every name an execution-facet record answers to (canonical id, aliases and
// runner names): a serving declaration may name any of them.
const EXECUTE_NAMES = new Set<string>();
for (const h of HARNESSES) {
  if (!h.execute) continue;
  EXECUTE_NAMES.add(h.id);
  for (const n of h.aliases ?? []) EXECUTE_NAMES.add(n);
  for (const n of h.execute.names ?? []) EXECUTE_NAMES.add(n);
}

/** Install targets a pack offers: its declared `manifest.harnesses` bounded to
 *  catalog install ids; absent/empty = every install-capable id. */
export function installTargetsFor(manifest?: { harnesses?: string[] } | null): string[] {
  const declared = manifest?.harnesses;
  if (!Array.isArray(declared) || declared.length === 0) return [...INSTALL_HARNESS_IDS];
  return INSTALL_HARNESS_IDS.filter((id) => declared.includes(id));
}

/** Execution harnesses a serving agent may run on: its declared
 *  `serving.harnesses` (else `serving.harness`, else the platform default),
 *  bounded to catalog execution names. */
export function executeHarnessesFor(serving?: { harness?: string; harnesses?: string[] } | null): string[] {
  const declared = serving?.harnesses?.length ? serving.harnesses : serving?.harness ? [serving.harness] : ["dsh"];
  const allowed = declared.filter((name) => EXECUTE_NAMES.has(name));
  return allowed.length > 0 ? allowed : ["dsh"];
}
