// Environment inventory from the durable cell registry (openspec:
// virtualized-agent-environments, task 1.1b).
//
// The gateway's registry (`createCellRegistry` / `lib/cell-registry.js`) exposes
// `.all()` returning one durable row per cell. This is the live reader that maps
// those rows to environment facts via the pure inventory mapper. Read-only: it
// never spawns, wakes, or migrates.

import { environmentFactsFromCells } from "./environment-inventory.js";

/**
 * @param {{all: () => Array<object>}} registry a durable cell registry
 * @returns {Array<{envId,owner,state,hot,dims}>}
 */
export function readEnvironmentInventory(registry) {
  const rows = registry && typeof registry.all === "function" ? registry.all() : [];
  return environmentFactsFromCells(Array.isArray(rows) ? rows : []);
}
