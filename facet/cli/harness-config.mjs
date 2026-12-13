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
      // 岗位级 harness/model 偏好（user 2026-12-13：「规划岗用 codex 配合 smart
      // 模型，合并岗用 claude 配合 smart，执行岗用 doubao/claude 配合 deepseek」）。
      // 键是岗位名（planner/proposer/implementer/reviewer/verifier/steward/
      // dispatcher），值是 {harness, model|null}。tide-run-backlog 在每卡解析时
      // 读它；看板把同一份文档铺成可改的表单。
      rolePrefs: doc?.rolePrefs && typeof doc.rolePrefs === "object" ? doc.rolePrefs : {},
    };
  } catch {
    return { default: null, packs: {}, agents: {}, models: {}, priority: [], limits: {}, subagents: "prefer", rolePrefs: {} };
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
  if (config.rolePrefs && Object.keys(config.rolePrefs).length) doc.rolePrefs = config.rolePrefs;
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
  // Hourly NEW-session ceiling per harness (user 2026-12-12: doubao ≤30/h,
  // claude unlimited). null = not declared → the ledger's global default
  // governs; "unlimited"/-1/0 = explicitly none; N>0 = that ceiling.
  const raw = lim.perHarnessPerHour?.[name];
  let perHarnessPerHour = null;
  if (raw !== undefined) {
    if (raw === "unlimited" || raw === -1 || raw === 0) perHarnessPerHour = Infinity;
    else if (Number.isFinite(Number(raw)) && Number(raw) > 0) perHarnessPerHour = Number(raw);
  }
  return { perHarness, total, perHarnessPerHour };
}

/** The set of names `set` may write: catalog ids you can actually drive. */
export function knownHarnessNames(catalogIds) {
  const ids = new Set(Array.isArray(catalogIds) ? catalogIds : []);
  ids.add(BUILTIN_HARNESS); // always valid
  return ids;
}

export const SUBAGENT_LEVELS = ["max", "prefer", "off"];

/**
 * Validate + normalise the ACP preference plane as written by ANY surface
 * (CLI subcommands, the dashboard POST, a hand-edited file). Pure: `known` is
 * the caller's name checker (default: accept any non-empty name). Returns
 * `{ ok:true, value }` with ONLY the preference keys present in `patch`, or
 * `{ ok:false, error }`. `packs`/`agents` are deliberately not editable here —
 * they are per-pack selections the CLI's own subcommands own.
 */
export function validateHarnessPrefs(patch, { known = null } = {}) {
  const doc = patch && typeof patch === "object" ? patch : {};
  const check = typeof known === "function" ? known : (n) => Boolean(n);
  const value = {};
  const nameOk = (n, what) => {
    const s = typeof n === "string" ? n.trim().toLowerCase() : "";
    if (!s) return { error: `${what} 需要非空名字` };
    if (!check(s)) return { error: `${what}「${s}」不是已知 harness` };
    return { name: s };
  };
  const posInt = (v, what) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0 || Math.floor(n) !== n) return { error: `${what} 需要正整数（收到 ${JSON.stringify(v)}）` };
    return { n };
  };

  if (patch && typeof patch === "object" && "default" in doc) {
    if (doc.default == null || doc.default === "") value.default = null;
    else {
      const r = nameOk(doc.default, "default");
      if (r.error) return { ok: false, error: r.error };
      value.default = r.name;
    }
  }
  if ("priority" in doc) {
    if (!Array.isArray(doc.priority)) return { ok: false, error: "priority 是数组（如 [\"doubao\",\"claude\"]）" };
    const names = [];
    for (const raw of doc.priority) {
      const r = nameOk(raw, "priority");
      if (r.error) return { ok: false, error: r.error };
      names.push(r.name);
    }
    value.priority = [...new Set(names)];
  }
  if ("models" in doc) {
    if (!doc.models || typeof doc.models !== "object" || Array.isArray(doc.models)) return { ok: false, error: "models 是 {harness: model} 对象" };
    const models = {};
    for (const [k, v] of Object.entries(doc.models)) {
      const r = nameOk(k, "models");
      if (r.error) return { ok: false, error: r.error };
      const m = typeof v === "string" ? v.trim() : "";
      if (!m) return { ok: false, error: `models.${k} 需要非空模型名` };
      models[r.name] = m;
    }
    value.models = models;
  }
  if ("limits" in doc) {
    const lim = doc.limits;
    if (!lim || typeof lim !== "object" || Array.isArray(lim)) return { ok: false, error: "limits 是 {total?, perHarness?} 对象" };
    const out = {};
    if (lim.total != null) {
      const r = posInt(lim.total, "limits.total");
      if (r.error) return { ok: false, error: r.error };
      out.total = r.n;
    }
    if (lim.perHarness != null) {
      if (typeof lim.perHarness !== "object" || Array.isArray(lim.perHarness)) return { ok: false, error: "limits.perHarness 是 {harness: N} 对象" };
      const per = {};
      for (const [k, v] of Object.entries(lim.perHarness)) {
        const r = nameOk(k, "limits.perHarness");
        if (r.error) return { ok: false, error: r.error };
        const n = posInt(v, `limits.perHarness.${k}`);
        if (n.error) return { ok: false, error: n.error };
        per[r.name] = n.n;
      }
      out.perHarness = per;
    }
    value.limits = out;
  }
  if ("subagents" in doc) {
    if (!SUBAGENT_LEVELS.includes(doc.subagents)) return { ok: false, error: `subagents 只接受 ${SUBAGENT_LEVELS.join("|")}` };
    value.subagents = doc.subagents;
  }
  return { ok: true, value };
}
