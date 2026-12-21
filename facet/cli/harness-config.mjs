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
      // 临时退役的 harness（如先停用 doubao-cdp，全量走 doubao-acp）：卡级解析
      // 命中这里时按 priority 顺序落到首个未禁用通道，不要求重写 tasks.yaml。
      disabledHarnesses: Array.isArray(doc?.disabledHarnesses)
        ? doc.disabledHarnesses.filter((n) => typeof n === "string" && n.trim()).map((n) => n.trim())
        : [],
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
    return { default: null, packs: {}, agents: {}, models: {}, priority: [], disabledHarnesses: [], limits: {}, subagents: "prefer", rolePrefs: {} };
  }
}

export function saveHarnessConfig(config) {
  // 超配不落盘（facet-slot-policy-by-pack 1.2）：ΣperPack 只是 total 的切分，
  // 超出就是配置 bug，与 permits 同风格 fail-fast——具名 code，且判在写之前，
  // 所以拒写之后文件一个字节都不动。非法值（负数/小数/非数）不在这里拦：它们
  // 由写面 validateHarnessPrefs 拒，若这里也抛，一个手改错的份额会把**所有**
  // 无关偏好（subagents/priority）一起锁死，反而逼人去编辑文件绕过闸门。
  const audit = auditPackQuotas({ config });
  if (!audit.ok && audit.code === "PACK_QUOTA_OVER_TOTAL") {
    const err = new Error(`PACK_QUOTA_OVER_TOTAL: limits.perPack 合计 ${audit.sum} 超过 limits.total ${audit.total}——份额只能切分总量`);
    err.code = audit.code;
    err.sum = audit.sum;
    err.total = audit.total;
    throw err;
  }
  const file = harnessConfigPath();
  mkdirSync(path.dirname(file), { recursive: true });
  const doc = { schema: SCHEMA, default: config.default ?? null, packs: config.packs ?? {}, agents: config.agents ?? {} };
  if (config.models && Object.keys(config.models).length) doc.models = config.models;
  if (Array.isArray(config.priority) && config.priority.length) doc.priority = config.priority;
  if (Array.isArray(config.disabledHarnesses) && config.disabledHarnesses.length) doc.disabledHarnesses = config.disabledHarnesses;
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
 * Concurrency limit for a harness, the overall cap, the hourly ceiling — and,
 * when a pack is named, that pack's share of the same pool. Pure. Absent config
 * = no limit (Infinity) so old installs behave identically.
 *   limits = { perHarness: { doubao: 7, claude: 5 }, total: 11, perPack: { tide: 2 } }
 * The pack share is STACKED, never substituted: perHarness/total still answer
 * "what can this machine run", `packLimit` only narrows the slice one pack may
 * spend. Unlabelled callers (no `pack`) get packLimit=Infinity — the shape is
 * the same four keys either way, so a caller can read it without a branch.
 */
export function harnessLimitFor({ name, pack = null, config = null } = {}) {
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
  return { perHarness, total, perHarnessPerHour, packLimit: packLimitFor({ pack, config }) };
}

/**
 * Named cross-harness live pool（例：big-card-fallback = codex-acp + claude-acp 合计 ≤8）。
 * 读侧 fail-open：坏配置返回 null（admit 不挂池闸），写侧由 validateHarnessPrefs 拒。
 */
export function harnessPoolFor({ id, config = null } = {}) {
  const poolId = typeof id === "string" ? id.trim() : "";
  if (!poolId) return null;
  const raw = config?.limits?.perHarnessPools?.[poolId];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (!Array.isArray(raw.members)) return null;
  const members = [...new Set(
    raw.members
      .map((m) => (typeof m === "string" ? m.trim().toLowerCase() : ""))
      .filter(Boolean),
  )];
  const maxLive = Number(raw.maxLive);
  if (!members.length || !Number.isFinite(maxLive) || maxLive <= 0 || Math.floor(maxLive) !== maxLive) return null;
  return { id: poolId, members, maxLive };
}

/** The keys `limits` may carry. A key outside this set is a write error, never dropped. */
export const LIMIT_KEYS = Object.freeze(["total", "perHarness", "perHarnessPerHour", "perPack", "perHarnessPools"]);

/**
 * Pure: one `limits.perPack` value → `{ ok, value }`. `0` is LEGAL and real —
 * the pack gets no slot at all; absent is not a quota (no pack ceiling). A
 * present-but-bad value is rejected here so the read surface and the audit can
 * disagree on purpose: reads fail open (an admit path must never throw on a
 * bad config), while auditPackQuotas names the entry and the write gate refuses
 * to store it.
 */
export function normalizePackQuota(raw) {
  if (raw === undefined || raw === null || raw === "") return { ok: false, absent: true, reason: "absent" };
  if (typeof raw === "boolean") return { ok: false, reason: "not-a-number" };
  const n = typeof raw === "string" ? Number(raw.trim()) : Number(raw);
  if (!Number.isFinite(n)) return { ok: false, reason: "not-a-number" };
  if (Math.floor(n) !== n) return { ok: false, reason: "not-an-integer" };
  if (n < 0) return { ok: false, reason: "negative" };
  return { ok: true, value: n };
}

/**
 * Live-slot quota for one pack (user 2026-12-15「比例与数量归 facet 配，准入顺序
 * 归 pack 排」). Pure: the pack names its share, this store only answers the cap.
 *   limits = { perPack: { tide: 2 } }
 * Absent config / absent pack → Infinity (no pack-level ceiling: a single-pack
 * install keeps the old behaviour byte for byte). 0 is a real value — the pack
 * gets no slot at all. Fails OPEN on a bad value by design (see
 * normalizePackQuota); auditPackQuotas is the judge that names it.
 *
 * Same judge harnessLimitFor exposes as `packLimit`, so there is one rule, not
 * two; kept exported because admit-side callers resolve the cap on its own.
 */
export function packLimitFor({ pack, config = null } = {}) {
  const id = typeof pack === "string" ? pack.trim() : "";
  if (!id) return Infinity;
  const q = normalizePackQuota(config?.limits?.perPack?.[id]);
  return q.ok ? q.value : Infinity;
}

/**
 * Fail-fast verdict over the pack split, in the style of validateSegmentPermits
 * (lib/flow-policy.mjs): a pure judge returning a NAMED code, and the writer
 * refuses — never truncate silently. Over-allocation (Σ perPack > total) is the
 * case that matters: the shares are a division of `total`, not new physical
 * limits, so a sum past `total` is a config bug the operator must see.
 * No finite `total` = nothing to exceed.
 */
export function auditPackQuotas({ config = null } = {}) {
  const lim = config?.limits ?? {};
  // Informational, not a fault: a key the reader ignores (`perPac`) is preserved
  // on disk, so the read surface reports it instead of swallowing it. Whether it
  // is fatal is the caller's call (the write gate refuses it).
  const unknownKeys = Object.keys(lim).filter((k) => !LIMIT_KEYS.includes(k));
  const total = Number.isFinite(Number(lim.total)) && Number(lim.total) > 0 ? Number(lim.total) : Infinity;
  const perPack = {};
  const invalid = [];
  let sum = 0;
  const raw = lim.perPack;
  if (raw == null) return { ok: true, sum, total, perPack, invalid, unknownKeys };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, code: "PACK_QUOTA_INVALID", sum, total, perPack, invalid: [{ pack: null, value: raw }], unknownKeys };
  }
  for (const [pack, v] of Object.entries(raw)) {
    // A key that is not exactly a pack id (`" tide"`, `""`) would never be
    // found by packLimitFor → an unlimited pack nobody configured. Name it.
    if (!pack.trim() || pack !== pack.trim()) {
      invalid.push({ pack, value: v, reason: "bad-pack-id" });
      continue;
    }
    const q = normalizePackQuota(v);
    if (!q.ok) {
      invalid.push({ pack, value: v, reason: q.reason });
      continue;
    }
    perPack[pack] = q.value;
    sum += q.value;
  }
  if (invalid.length) return { ok: false, code: "PACK_QUOTA_INVALID", sum, total, perPack, invalid, unknownKeys };
  if (Number.isFinite(total) && sum > total) return { ok: false, code: "PACK_QUOTA_OVER_TOTAL", sum, total, perPack, invalid, unknownKeys };
  return { ok: true, sum, total, perPack, invalid, unknownKeys };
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
  if ("disabledHarnesses" in doc) {
    if (!Array.isArray(doc.disabledHarnesses)) return { ok: false, error: "disabledHarnesses 是数组（如 [\"doubao-cdp\"]）" };
    const names = [];
    for (const raw of doc.disabledHarnesses) {
      const r = nameOk(raw, "disabledHarnesses");
      if (r.error) return { ok: false, error: r.error };
      if (!names.includes(r.name)) names.push(r.name);
    }
    value.disabledHarnesses = names;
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
    if (!lim || typeof lim !== "object" || Array.isArray(lim)) return { ok: false, error: "limits 是 {total?, perHarness?, perHarnessPerHour?, perPack?, perHarnessPools?} 对象" };
    // 不认识的键 = 拼错 = 用户以为配了其实没有。这里拒，不静默丢（perHarnessPerHour
    // 原先就落在这个洞里：写面吞掉、读面 harnessLimitFor 却读它）。
    const unknown = Object.keys(lim).filter((k) => !LIMIT_KEYS.includes(k));
    if (unknown.length) return { ok: false, error: `limits 不认识的键：${unknown.join(", ")}（只接受 ${LIMIT_KEYS.join("/")}）` };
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
    if (lim.perHarnessPerHour != null) {
      const raw = lim.perHarnessPerHour;
      if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "limits.perHarnessPerHour 是 {harness: N|0|-1|\"unlimited\"} 对象" };
      const per = {};
      for (const [k, v] of Object.entries(raw)) {
        const r = nameOk(k, "limits.perHarnessPerHour");
        if (r.error) return { ok: false, error: r.error };
        if (v === "unlimited") { per[r.name] = "unlimited"; continue; }
        const n = Number(v);
        if (!Number.isFinite(n) || Math.floor(n) !== n) return { ok: false, error: `limits.perHarnessPerHour.${k} 需要整数或 "unlimited"（收到 ${JSON.stringify(v)}）` };
        per[r.name] = n;
      }
      out.perHarnessPerHour = per;
    }
    if (lim.perPack != null) {
      if (typeof lim.perPack !== "object" || Array.isArray(lim.perPack)) return { ok: false, error: "limits.perPack 是 {pack: N} 对象（0 = 该 pack 不给槽位）" };
      const per = {};
      for (const [k, v] of Object.entries(lim.perPack)) {
        // pack id 是自由名（tide / data-lake …），不走 harness 名检查；但空白与
        // 首尾空格会被 packLimitFor 的精确查表漏掉 → 在这里拒，别让份额静默失效。
        const id = typeof k === "string" ? k.trim() : "";
        if (!id || id !== k) return { ok: false, error: `limits.perPack 的键「${k}」需要非空 pack id（不带空白）` };
        // 非负整数：0 合法且是真值（一个槽位都不给），负/小数/非数不是份额。
        const q = normalizePackQuota(v);
        if (!q.ok) return { ok: false, error: `limits.perPack.${k} 需要非负整数（收到 ${JSON.stringify(v)}）` };
        per[id] = q.value;
      }
      out.perPack = per;
    }
    if (lim.perHarnessPools != null) {
      const raw = lim.perHarnessPools;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return { ok: false, error: "limits.perHarnessPools 是 {poolId: {members:[harness...], maxLive:N}} 对象" };
      }
      const pools = {};
      for (const [k, v] of Object.entries(raw)) {
        const id = typeof k === "string" ? k.trim() : "";
        if (!id || id !== k) return { ok: false, error: `limits.perHarnessPools 的键「${k}」需要非空 pool id（不带空白）` };
        if (!v || typeof v !== "object" || Array.isArray(v)) {
          return { ok: false, error: `limits.perHarnessPools.${k} 需要 {members, maxLive} 对象` };
        }
        const extra = Object.keys(v).filter((f) => f !== "members" && f !== "maxLive");
        if (extra.length) return { ok: false, error: `limits.perHarnessPools.${k} 不认识的字段：${extra.join(", ")}（只接受 members/maxLive）` };
        if (!Array.isArray(v.members) || v.members.length === 0) {
          return { ok: false, error: `limits.perHarnessPools.${k}.members 需要非空 harness 数组` };
        }
        const members = [];
        for (const rawMember of v.members) {
          const r = nameOk(rawMember, `limits.perHarnessPools.${k}.members`);
          if (r.error) return { ok: false, error: r.error };
          if (!members.includes(r.name)) members.push(r.name);
        }
        const n = posInt(v.maxLive, `limits.perHarnessPools.${k}.maxLive`);
        if (n.error) return { ok: false, error: n.error };
        pools[id] = { members, maxLive: n.n };
      }
      out.perHarnessPools = pools;
    }
    value.limits = out;
    // 同一份 patch 里既有 total 又有 perPack 时当场判定（total 在磁盘上时由
    // saveHarnessConfig 审合并后的整份文档——那里两个数才同时可见）。
    const audit = auditPackQuotas({ config: { limits: out } });
    if (audit.code === "PACK_QUOTA_OVER_TOTAL") {
      return { ok: false, error: `limits.perPack 合计 ${audit.sum} 超过 limits.total ${audit.total}——份额只能切分总量`, code: audit.code };
    }
  }
  if ("subagents" in doc) {
    if (!SUBAGENT_LEVELS.includes(doc.subagents)) return { ok: false, error: `subagents 只接受 ${SUBAGENT_LEVELS.join("|")}` };
    value.subagents = doc.subagents;
  }
  return { ok: true, value };
}
