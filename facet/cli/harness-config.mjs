// ── Harness default resolution (harness-default-resolution) ─────────────────
//
// Today facet chat hardcodes the default harness (CHAT_DEFAULT_HARNESS = "dsh")
// and resolveAcpAgent probes only "claude". This store lets a user pick a
// default at three layers — global, per-pack, per-(pack,agent) — and a single
// resolver picks the harness for a turn. Same shape as key-bindings.mjs (0600
// JSON under ~/.facet), so it reads like the rest of the CLI's state.
//
// File: <FACET_HARNESS_CONFIG or <FACET_HOME||~>/.facet/harness.json> (0600).
// Values are harness NAMES (catalog ids), never commands — a selection, not a
// runtime config, the same rule as serving.harness.

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export const BUILTIN_HARNESS = "dsh";
export const SCHEMA = "facet-harness-config/v1";

export function harnessConfigPath() {
  if (process.env.FACET_HARNESS_CONFIG) return process.env.FACET_HARNESS_CONFIG;
  const root = process.env.FACET_HOME || homedir();
  return path.join(root, ".facet", "harness.json");
}

export function loadHarnessConfig() {
  try {
    const doc = JSON.parse(readFileSync(harnessConfigPath(), "utf8"));
    return {
      default: typeof doc?.default === "string" && doc.default ? doc.default : null,
      packs: doc?.packs && typeof doc.packs === "object" ? doc.packs : {},
      agents: doc?.agents && typeof doc.agents === "object" ? doc.agents : {},
    };
  } catch {
    return { default: null, packs: {}, agents: {} };
  }
}

export function saveHarnessConfig(config) {
  const file = harnessConfigPath();
  mkdirSync(path.dirname(file), { recursive: true });
  const doc = { schema: SCHEMA, default: config.default ?? null, packs: config.packs ?? {}, agents: config.agents ?? {} };
  writeFileSync(file, JSON.stringify(doc, null, 2) + "\n", "utf8");
  chmodSync(file, 0o600);
}

/**
 * Resolve the harness for one turn. Pure (config passed in) so it is testable
 * without touching disk.
 *
 * Order: explicit > agent(pack,agent) > pack > global default > builtin(dsh).
 * Returns { name, origin } — origin names the layer that decided, so a harness
 * chosen by an agent override is distinguishable from the global default
 * (needed for honest status/`list`).
 */
export function resolveHarness({ packId = null, agentId = null, explicit = null, config = null } = {}) {
  const cfg = config ?? { default: null, packs: {}, agents: {} };
  const pick = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

  const ex = pick(explicit);
  if (ex) return { name: ex, origin: "explicit" };

  if (packId != null && agentId != null) {
    const a = pick(cfg.agents?.[packId]?.[agentId]);
    if (a) return { name: a, origin: "agent" };
  }
  if (packId != null) {
    const p = pick(cfg.packs?.[packId]);
    if (p) return { name: p, origin: "pack" };
  }
  const d = pick(cfg.default);
  if (d) return { name: d, origin: "default" };

  return { name: BUILTIN_HARNESS, origin: "builtin" };
}

/** The set of names `set` may write: catalog ids you can actually drive. */
export function knownHarnessNames(catalogIds) {
  const ids = new Set(Array.isArray(catalogIds) ? catalogIds : []);
  ids.add(BUILTIN_HARNESS); // always valid
  return ids;
}
