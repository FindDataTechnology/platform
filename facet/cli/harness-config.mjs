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
      // ACP preference plane (user 2026-12-10): per-harness model, a preference
      // ORDER, and concurrency LIMITS. All optional; absent = old behaviour.
      models: doc?.models && typeof doc.models === "object" ? doc.models : {},
      priority: Array.isArray(doc?.priority) ? doc.priority.filter((n) => typeof n === "string") : [],
      limits: doc?.limits && typeof doc.limits === "object" ? doc.limits : {},
      // Sub-agent preference for dispatched work: "max" | "prefer" | "off".
      // Absent = "prefer" (the historical prompt guidance).
      subagents: ["max", "prefer", "off"].includes(doc?.subagents) ? doc.subagents : "prefer",
    };
  } catch {
    return { default: null, packs: {}, agents: {}, models: {}, priority: [], limits: {}, subagents: "prefer" };
  }
}

export function saveHarnessConfig(config) {
  const file = harnessConfigPath();
  mkdirSync(path.dirname(file), { recursive: true });
  const doc = { schema: SCHEMA, default: config.default ?? null, packs: config.packs ?? {}, agents: config.agents ?? {} };
  if (config.models && Object.keys(config.models).length) doc.models = config.models;
  if (Array.isArray(config.priority) && config.priority.length) doc.priority = config.priority;
  if (config.limits && Object.keys(config.limits).length) doc.limits = config.limits;
  if (config.subagents && config.subagents !== "prefer") doc.subagents = config.subagents;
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

/**
 * Model for the chosen harness (user 2026-12-10: claude-acp→deepseek-flash,
 * doubao→deepseek-v4.1-flash). Priority: explicit --model > config.models[name]
 * > null (the harness's own default). Pure.
 */
export function resolveHarnessModel({ name, explicit = null, config = null } = {}) {
  const ex = typeof explicit === "string" && explicit.trim() ? explicit.trim() : null;
  if (ex) return { model: ex, origin: "explicit" };
  const m = config?.models?.[name];
  if (typeof m === "string" && m.trim()) return { model: m.trim(), origin: `config.models.${name}` };
  return { model: null, origin: "harness-default" };
}

/**
 * Which harness to prefer when the caller did not name one AND the layers above
 * produced only the builtin: the config's `priority` order, first available.
 * Pure: `available` is the caller's list (e.g. locally installed ACP harnesses).
 *   priority=["doubao","claude"] + available={doubao,claude} → doubao
 */
export function resolvePreferredHarness({ priority = [], available = [] } = {}) {
  const have = new Set(available);
  for (const name of priority) if (have.has(name)) return name;
  return null;
}

/**
 * Concurrency limit for a harness, and the overall cap. Pure. Absent config =
 * no limit (Infinity) so old installs behave identically.
 *   limits = { perHarness: { doubao: 7, claude: 5 }, total: 11 }
 */
export function harnessLimitFor({ name, config = null } = {}) {
  const lim = config?.limits ?? {};
  const per = lim.perHarness?.[name];
  const perHarness = Number.isFinite(Number(per)) && Number(per) > 0 ? Number(per) : Infinity;
  const total = Number.isFinite(Number(lim.total)) && Number(lim.total) > 0 ? Number(lim.total) : Infinity;
  return { perHarness, total };
}

/** The set of names `set` may write: catalog ids you can actually drive. */
export function knownHarnessNames(catalogIds) {
  const ids = new Set(Array.isArray(catalogIds) ? catalogIds : []);
  ids.add(BUILTIN_HARNESS); // always valid
  return ids;
}
