// ── Asset Durability（资产耐久性：规范锁 + 产物缓存）─────────────────────────
//
// 解决「范式变更频繁，但不想把精力花在重写所有实现/产物上」的核心问题：
//
//   1. 四类资产边界（policy 驱动）
//      spec      规范资产：不可原地改写，只能发新版本（领域范式、Ability 规范、蓝图）
//      fact      执行事实/证据：append-only（模块实现证据等）
//      artifact  可再生产物：由锁定规范重建（受管 contract/manifest、README）
//      derived   派生视图：从事实重算（本模块预留类）
//
//   2. 规范锁（spec lock）
//      对版本化规范做语义摘要。同版本内容被改 → 违规；抬版本/新增版本 → 允许并提示重锁。
//
//   3. 产物缓存（rebuild plan / rebuild）
//      复用 domain-pattern 的 planModuleScaffold/applyModuleScaffold：
//      只重建 stale/missing 的受管产物，其余领域/文件是 cache hit；
//      产物写保护、生成标记、领域 pin 都沿用既有构造器。
//
//   4. Ability 规范层 vs 实现层
//      abilitySpecDigest 只取语义字段（忽略入口/测试/实现路径等），
//      classifyAbilityChange 判定实现重建 / 规范变更 / 破坏性变更 / 同版本改写禁令，
//      让训练样本继续以 id@version@digest 对齐，不被重新生成污染。
//
// No network, no model calls. Tests: lib/asset-durability.test.mjs.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import {
  applyModuleScaffold,
  loadPatternDocs,
  loadPatternMap,
  parseGeneratedMarker,
  planModuleScaffold,
} from "./domain-pattern.js";

export const ASSET_DURABILITY_SCHEMA = "asset-durability/v1";
export const ASSET_DURABILITY_POLICY_SCHEMA = "asset-durability-policy/1";
export const ASSET_SPEC_LOCK_SCHEMA = "asset-spec-lock/1";
export const ASSET_SPEC_LOCK_CHECK_SCHEMA = "asset-spec-lock-check/1";
export const ASSET_ARTIFACT_BOUNDARY_SCHEMA = "artifact-boundary-check/1";
export const ASSET_REBUILD_PLAN_SCHEMA = "asset-rebuild-plan/1";
export const ASSET_REBUILD_RECEIPT_SCHEMA = "asset-rebuild-receipt/1";
export const ABILITY_CHANGE_SCHEMA = "ability-change-assessment/1";

export const DURABILITY_POLICY_PATH = "config/durability/policy.json";
export const DURABILITY_LOCK_PATH = "config/durability/spec-lock.json";
export const REBUILD_GENERATOR_VERSION = "domain-pattern-scaffold/1";

export const DURABILITY_CLASSES = Object.freeze({
  spec: Object.freeze({
    label: "规范资产",
    durable: true,
    regenerable: false,
    change: "new-version",
    description: "承载语义、接口承诺与训练坐标；只能发新版本，不允许原地改写",
  }),
  fact: Object.freeze({
    label: "事实与证据",
    durable: true,
    regenerable: false,
    change: "append-only",
    description: "执行/验收留下的历史事实；只追加不覆盖，可从事实重算派生视图",
  }),
  artifact: Object.freeze({
    label: "可再生产物",
    durable: false,
    regenerable: true,
    change: "rebuild",
    description: "实现、页面、受管生成文件与文档；由锁定规范重建，可整份替换",
  }),
  derived: Object.freeze({
    label: "派生视图",
    durable: false,
    regenerable: true,
    change: "recompute",
    description: "看板、报告、导出与聚合视图；由事实/规范重算",
  }),
});

const LOCKED_VERSIONINGS = new Set(["immutable-file", "ability-version", "blueprint-version"]);
const VERSIONING_VALUES = new Set(["immutable-file", "ability-version", "blueprint-version", "governed", "none"]);
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "coverage", ".next", ".turbo", ".cache"]);

export function sha256Hex(text) {
  return crypto.createHash("sha256").update(String(text)).digest("hex");
}

/** Stable JSON stringify (sorted object keys, no undefined) for content-addressed digests. */
export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

export function fileDigest(text) {
  return sha256Hex(String(text));
}

function parseSemver(version) {
  const m = String(version ?? "").match(/^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  return 0;
}

function compareVersions(a, b) {
  const sa = String(a ?? "");
  const sb = String(b ?? "");
  if (sa === sb) return 0;
  const semverCmp = compareSemver(sa, sb);
  if (semverCmp !== null) return semverCmp;
  if (/^\d+$/.test(sa) && /^\d+$/.test(sb)) return Number(sa) < Number(sb) ? -1 : 1;
  return sa < sb ? -1 : 1;
}

function semverLevel(prev, next) {
  const pa = parseSemver(prev);
  const pb = parseSemver(next);
  if (!pa || !pb) return "unknown";
  if (pb[0] > pa[0]) return "major";
  if (pb[1] > pa[1]) return "minor";
  if (pb[2] > pa[2]) return "patch";
  return "none";
}

function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        i += 1;
        if (glob[i + 1] === "/") {
          i += 1;
          re += "(?:.*/)?";
        } else {
          re += ".*";
        }
      } else {
        re += "[^/]*";
      }
    } else if (c === "?") {
      re += "[^/]";
    } else {
      re += /[.+^${}()|[\]\\]/.test(c) ? `\\${c}` : c;
    }
  }
  return new RegExp(`^${re}$`);
}

function walkFiles(root, absDir, out) {
  let entries;
  try {
    entries = fs.readdirSync(absDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue;
      walkFiles(root, path.join(absDir, ent.name), out);
    } else if (ent.isFile()) {
      out.push(path.relative(root, path.join(absDir, ent.name)).split(path.sep).join("/"));
    }
  }
}

export function expandGlob({ root, glob }) {
  const segments = String(glob).split("/");
  const wildcardIdx = segments.findIndex((s) => /[*?]/.test(s));
  if (wildcardIdx === -1) {
    const abs = path.join(root, glob);
    return fs.existsSync(abs) && fs.statSync(abs).isFile() ? [glob] : [];
  }
  const base = segments.slice(0, wildcardIdx).join("/");
  const absBase = path.join(root, base);
  if (!fs.existsSync(absBase)) return [];
  const files = [];
  if (fs.statSync(absBase).isFile()) files.push(base);
  else walkFiles(root, absBase, files);
  const re = globToRegExp(glob);
  return files.filter((f) => re.test(f)).sort();
}

export function loadDurabilityPolicy({ root = process.cwd() } = {}) {
  const file = path.join(root, DURABILITY_POLICY_PATH);
  if (!fs.existsSync(file)) {
    return {
      policy: null,
      error: { code: "DURABILITY_POLICY_MISSING", file: DURABILITY_POLICY_PATH, message: "耐久性策略文件不存在" },
    };
  }
  try {
    const policy = JSON.parse(fs.readFileSync(file, "utf8"));
    const validation = validateDurabilityPolicy(policy);
    return { policy, validation };
  } catch (error) {
    return {
      policy: null,
      validation: { ok: false, errors: [{ code: "DURABILITY_POLICY_INVALID_JSON", message: String(error?.message || error) }] },
      error: { code: "DURABILITY_POLICY_INVALID_JSON", message: String(error?.message || error) },
    };
  }
}

export function validateDurabilityPolicy(policy) {
  const errors = [];
  if (!policy || typeof policy !== "object" || Array.isArray(policy)) {
    return { ok: false, errors: [{ code: "DURABILITY_POLICY_NOT_OBJECT", message: "policy 必须是对象" }] };
  }
  if (policy.schema !== ASSET_DURABILITY_POLICY_SCHEMA) {
    errors.push({ code: "DURABILITY_POLICY_SCHEMA_INVALID", message: `schema 必须是 ${ASSET_DURABILITY_POLICY_SCHEMA}` });
  }
  if (!Array.isArray(policy.rules) || policy.rules.length === 0) {
    errors.push({ code: "DURABILITY_POLICY_RULES_EMPTY", message: "rules 必须是非空数组" });
    return { ok: false, errors };
  }
  const ids = new Set();
  for (const [i, rule] of policy.rules.entries()) {
    if (!rule || typeof rule !== "object") {
      errors.push({ code: "DURABILITY_RULE_INVALID", message: `rules[${i}] 必须是对象` });
      continue;
    }
    if (!rule.id || typeof rule.id !== "string") errors.push({ code: "DURABILITY_RULE_ID_INVALID", message: `rules[${i}].id 必填` });
    else if (ids.has(rule.id)) errors.push({ code: "DURABILITY_RULE_ID_DUPLICATE", message: `重复规则 id: ${rule.id}` });
    else ids.add(rule.id);
    if (!DURABILITY_CLASSES[rule.class]) errors.push({ code: "DURABILITY_RULE_CLASS_INVALID", message: `rules[${i}].class 非法: ${rule.class}` });
    if (!rule.glob || typeof rule.glob !== "string") errors.push({ code: "DURABILITY_RULE_GLOB_INVALID", message: `rules[${i}].glob 必填` });
    if (rule.versioning !== undefined && !VERSIONING_VALUES.has(rule.versioning)) {
      errors.push({ code: "DURABILITY_RULE_VERSIONING_INVALID", message: `rules[${i}].versioning 非法: ${rule.versioning}` });
    }
  }
  return { ok: errors.length === 0, errors };
}

function ruleMap(policy) {
  return (policy?.rules || []).map((rule) => ({
    ...rule,
    re: globToRegExp(rule.glob),
  }));
}

export function classifyAssetPath(policy, relPath) {
  const p = String(relPath).split(path.sep).join("/");
  for (const rule of ruleMap(policy)) {
    if (rule.re.test(p)) return rule;
  }
  return null;
}

/** Inventory all policy-matched files, grouped by durability class. */
export function inventoryAssets({ root = process.cwd(), policy = null } = {}) {
  const loaded = policy ? { policy, validation: validateDurabilityPolicy(policy) } : loadDurabilityPolicy({ root });
  if (!loaded.policy || !loaded.validation?.ok) {
    return {
      schema: ASSET_DURABILITY_SCHEMA,
      ok: false,
      error: loaded.error || loaded.validation?.errors || [],
      counts: {},
      classes: DURABILITY_CLASSES,
      rules: [],
      items: [],
    };
  }
  const rules = [];
  const items = [];
  const counts = {};
  for (const rule of loaded.policy.rules) {
    const files = expandGlob({ root, glob: rule.glob });
    rules.push({ id: rule.id, class: rule.class, glob: rule.glob, versioning: rule.versioning || null, count: files.length });
    for (const rel of files) {
      const abs = path.join(root, rel);
      const bytes = fs.existsSync(abs) ? fs.statSync(abs).size : 0;
      items.push({ path: rel, class: rule.class, ruleId: rule.id, bytes });
      counts[rule.class] = (counts[rule.class] || 0) + 1;
    }
  }
  for (const cls of Object.keys(DURABILITY_CLASSES)) {
    if (counts[cls] === undefined) counts[cls] = 0;
  }
  return {
    schema: ASSET_DURABILITY_SCHEMA,
    ok: true,
    policyVersion: loaded.policy.version ?? null,
    counts,
    total: items.length,
    classes: DURABILITY_CLASSES,
    rules,
    items,
  };
}

function semanticDigestFromText(relPath, text) {
  const ext = path.extname(relPath).toLowerCase();
  try {
    const doc = ext === ".json" ? JSON.parse(text) : ext === ".yaml" || ext === ".yml" ? yaml.load(text) : text;
    return { digest: sha256Hex(canonicalJson(doc)), doc };
  } catch (error) {
    return { digest: sha256Hex(text), doc: null, error: String(error?.message || error) };
  }
}

function specIdentity({ relPath, rule, doc }) {
  if (rule.versioning === "immutable-file") {
    const base = path.basename(relPath, path.extname(relPath));
    const id = doc && typeof doc === "object" ? doc.id || base.split("@")[0] : base.split("@")[0];
    const version = doc && typeof doc === "object" ? doc.version || base.split("@")[1] : base.split("@")[1];
    return { key: `pattern:${id}@${version}`, identity: { id, version: String(version ?? "") } };
  }
  if (rule.versioning === "ability-version") {
    if (!doc || typeof doc !== "object" || !doc.id || !doc.version) {
      return { key: `ability-path:${relPath}`, identity: { id: null, version: null }, error: "ability.json 缺 id/version" };
    }
    return { key: `ability:${doc.id}`, identity: { id: doc.id, version: String(doc.version) } };
  }
  if (rule.versioning === "blueprint-version") {
    const domain = path.basename(relPath, path.extname(relPath));
    return {
      key: `blueprint:${domain}`,
      identity: { domain, version: doc && typeof doc === "object" ? String(doc.version ?? "") : "" },
    };
  }
  return { key: `${rule.id}:${relPath}`, identity: {} };
}

/** Build the semantic spec lock over versioned durable specs. Deterministic (no timestamps). */
export function buildSpecLock({ root = process.cwd(), policy = null } = {}) {
  const loaded = policy ? { policy, validation: validateDurabilityPolicy(policy) } : loadDurabilityPolicy({ root });
  if (!loaded.policy || !loaded.validation?.ok) {
    return {
      schema: ASSET_SPEC_LOCK_SCHEMA,
      ok: false,
      error: loaded.error || loaded.validation?.errors || [],
      entries: [],
    };
  }
  const entries = [];
  const errors = [];
  for (const rule of loaded.policy.rules) {
    if (!LOCKED_VERSIONINGS.has(rule.versioning)) continue;
    for (const rel of expandGlob({ root, glob: rule.glob })) {
      const abs = path.join(root, rel);
      const text = fs.readFileSync(abs, "utf8");
      const parsed = semanticDigestFromText(rel, text);
      if (parsed.error) {
        errors.push({ code: "SPEC_PARSE_ERROR", path: rel, message: parsed.error });
        continue;
      }
      const { key, identity, error } = specIdentity({ relPath: rel, rule, doc: parsed.doc });
      if (error) errors.push({ code: "SPEC_IDENTITY_INVALID", path: rel, message: error });
      entries.push({
        key,
        class: "spec",
        path: rel,
        versioning: rule.versioning,
        identity,
        digest: parsed.digest,
      });
    }
  }
  entries.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { schema: ASSET_SPEC_LOCK_SCHEMA, ok: errors.length === 0, policyVersion: loaded.policy.version ?? null, entries, errors };
}

export function writeSpecLock({ root = process.cwd(), policy = null } = {}) {
  const lock = buildSpecLock({ root, policy });
  if (!lock.ok) return lock;
  const abs = path.join(root, DURABILITY_LOCK_PATH);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, `${JSON.stringify(lock, null, 2)}\n`, "utf8");
  return { ...lock, written: DURABILITY_LOCK_PATH };
}

function loadSpecLock({ root = process.cwd(), lock = null } = {}) {
  if (lock) return { lock, error: null };
  const file = path.join(root, DURABILITY_LOCK_PATH);
  if (!fs.existsSync(file)) {
    return { lock: null, error: { code: "SPEC_LOCK_MISSING", file: DURABILITY_LOCK_PATH, message: "规范锁不存在，先运行 durability lock --write" } };
  }
  try {
    return { lock: JSON.parse(fs.readFileSync(file, "utf8")), error: null };
  } catch (error) {
    return { lock: null, error: { code: "SPEC_LOCK_INVALID_JSON", file: DURABILITY_LOCK_PATH, message: String(error?.message || error) } };
  }
}

/**
 * Check locked specs for illegal in-place mutation. New versions are reported as
 * informational drift (not a failure) unless strictLock=true.
 */
export function checkSpecLock({ root = process.cwd(), policy = null, lock = null, strictLock = false } = {}) {
  const current = buildSpecLock({ root, policy });
  if (!current.ok) {
    return { schema: ASSET_SPEC_LOCK_CHECK_SCHEMA, ok: false, error: current.error || current.errors || [], violations: [], info: [], counts: {} };
  }
  const loaded = loadSpecLock({ root, lock });
  if (loaded.error) {
    return { schema: ASSET_SPEC_LOCK_CHECK_SCHEMA, ok: false, error: loaded.error, violations: [], info: [], counts: {} };
  }
  const lockedMap = new Map((loaded.lock.entries || []).map((e) => [e.key, e]));
  const currentMap = new Map(current.entries.map((e) => [e.key, e]));
  const violations = [];
  const info = [];
  const counts = { locked: lockedMap.size, current: currentMap.size, matched: 0, advanced: 0, unlocked: 0, mutated: 0, removed: 0 };
  for (const [key, prev] of lockedMap) {
    const next = currentMap.get(key);
    if (!next) {
      counts.removed += 1;
      violations.push({
        code: "LOCKED_SPEC_REMOVED",
        key,
        path: prev.path,
        message: `已锁定的规范被移除：${prev.path}（允许新增版本，不允许删除历史版本事实）`,
      });
      continue;
    }
    if (prev.digest === next.digest) {
      counts.matched += 1;
      continue;
    }
    if (prev.versioning === "immutable-file") {
      counts.mutated += 1;
      violations.push({
        code: "IMMUTABLE_SPEC_MUTATED",
        key,
        path: next.path,
        message: `${prev.path} 是版本化不可变规范（${key}），内容被原地改写；请新增版本文件而不是改写已发布版本`,
      });
      continue;
    }
    const cmp = compareVersions(prev.identity?.version, next.identity?.version);
    if (cmp === 0) {
      counts.mutated += 1;
      violations.push({
        code: "SPEC_VERSION_NOT_BUMPED",
        key,
        path: next.path,
        previousVersion: prev.identity?.version,
        currentVersion: next.identity?.version,
        message: `${prev.path} 内容已变化但版本仍为 ${prev.identity?.version}；请抬 version 后再落盘`,
      });
    } else if (cmp > 0) {
      counts.mutated += 1;
      violations.push({
        code: "SPEC_VERSION_DOWNGRADED",
        key,
        path: next.path,
        previousVersion: prev.identity?.version,
        currentVersion: next.identity?.version,
        message: `${prev.path} 版本回退：${prev.identity?.version} → ${next.identity?.version}`,
      });
    } else {
      counts.advanced += 1;
      info.push({
        code: "SPEC_VERSION_ADVANCED",
        key,
        path: next.path,
        previousVersion: prev.identity?.version,
        currentVersion: next.identity?.version,
        message: `规范已升级：${key} ${prev.identity?.version} → ${next.identity?.version}（运行 durability lock --write 重锁）`,
      });
    }
  }
  for (const [key, next] of currentMap) {
    if (lockedMap.has(key)) continue;
    counts.unlocked += 1;
    const entry = {
      code: "UNLOCKED_SPEC",
      key,
      path: next.path,
      message: `新增规范尚未入锁：${next.path}（${key}）；运行 durability lock --write`,
    };
    if (strictLock) violations.push({ ...entry, code: "UNLOCKED_SPEC_STRICT" });
    else info.push(entry);
  }
  return {
    schema: ASSET_SPEC_LOCK_CHECK_SCHEMA,
    ok: violations.length === 0,
    counts,
    violations,
    info,
    lockSchema: loaded.lock.schema || null,
  };
}

/** Verify managed generated artifacts carry a valid marker and belong to their path owner. */
export function checkArtifactBoundary({ root = process.cwd(), policy = null } = {}) {
  const loaded = policy ? { policy, validation: validateDurabilityPolicy(policy) } : loadDurabilityPolicy({ root });
  if (!loaded.policy || !loaded.validation?.ok) {
    return { schema: ASSET_ARTIFACT_BOUNDARY_SCHEMA, ok: false, error: loaded.error || loaded.validation?.errors || [], counts: {}, violations: [] };
  }
  const violations = [];
  let checked = 0;
  for (const rule of loaded.policy.rules) {
    if (!rule.marker) continue;
    for (const rel of expandGlob({ root, glob: rule.glob })) {
      checked += 1;
      const abs = path.join(root, rel);
      const text = fs.readFileSync(abs, "utf8");
      const marker = parseGeneratedMarker(text);
      if (!marker) {
        violations.push({
          code: "GENERATED_ARTIFACT_UNMARKED",
          path: rel,
          message: `${rel} 匹配受管生成物规则但首行缺 @generated-by 标记；手写实现不应放进受管生成物路径`,
        });
        continue;
      }
      const segs = rel.split("/");
      const pmIdx = segs.indexOf("pattern-modules");
      const dirPatternId = pmIdx >= 0 ? segs[pmIdx + 1] : null;
      const base = path.basename(rel);
      const expectedModuleId = base === "contract.mjs" ? "_contract" : base === "manifest.mjs" ? path.basename(path.dirname(rel)) : null;
      if ((dirPatternId && marker.patternId !== dirPatternId) || (expectedModuleId && marker.moduleId !== expectedModuleId)) {
        violations.push({
          code: "GENERATED_ARTIFACT_OWNER_MISMATCH",
          path: rel,
          marker,
          expected: { patternId: dirPatternId, moduleId: expectedModuleId },
          message: `${rel} 生成标记归属（${marker.patternId} module=${marker.moduleId}）与路径归属不一致`,
        });
      }
    }
  }
  return {
    schema: ASSET_ARTIFACT_BOUNDARY_SCHEMA,
    ok: violations.length === 0,
    counts: { checked, violations: violations.length },
    violations,
  };
}

function summaryOfPlan(plan) {
  return {
    ok: plan.ok,
    totals: plan.totals,
  };
}

function findOrphanArtifacts({ root, domain, pin }) {
  const dir = path.join(root, "domains", domain, "pattern-modules");
  if (!fs.existsSync(dir)) return [];
  const out = [];
  const walk = (absDir) => {
    for (const ent of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (ent.isDirectory()) {
        walk(path.join(absDir, ent.name));
        continue;
      }
      if (!ent.isFile() || !ent.name.endsWith(".mjs")) continue;
      const abs = path.join(absDir, ent.name);
      const marker = parseGeneratedMarker(fs.readFileSync(abs, "utf8"));
      if (!marker) continue;
      if (marker.patternId !== pin.id || marker.version !== pin.version) {
        out.push({
          path: path.relative(root, abs).split(path.sep).join("/"),
          patternId: marker.patternId,
          version: marker.version,
          moduleId: marker.moduleId,
          expected: { patternId: pin.id, version: pin.version },
        });
      }
    }
  };
  walk(dir);
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** Compute a cache/rebuild plan for all (or one) domains using the existing scaffold planner. */
export function planRebuild({ root = process.cwd(), domain = null } = {}) {
  const { map, error } = loadPatternMap({ root });
  if (error) {
    return { schema: ASSET_REBUILD_PLAN_SCHEMA, ok: false, error, domains: [], totals: {} };
  }
  const { docs } = loadPatternDocs({ root });
  const patternFiles = new Map();
  for (const d of docs) {
    if (d.doc && d.doc.id && d.doc.version) patternFiles.set(`${d.doc.id}@${d.doc.version}`, d.file);
  }
  const ids = Object.keys(map.domains || {}).sort();
  const rows = [];
  for (const id of ids) {
    if (domain && id !== domain) continue;
    const row = map.domains[id];
    if (row && row.exempt) {
      rows.push({ domain: id, state: "exempt", skipped: "exempt", filesToRebuild: [], orphanArtifacts: [] });
      continue;
    }
    const plan = planModuleScaffold({ root, domain: id });
    if (plan.error) {
      rows.push({ domain: id, state: "error", error: plan.error, filesToRebuild: [], orphanArtifacts: [] });
      continue;
    }
    if (plan.skipped) {
      rows.push({ domain: id, state: "exempt", skipped: plan.skipped, filesToRebuild: [], orphanArtifacts: [] });
      continue;
    }
    const filesToRebuild = [];
    if (plan.contract && ["missing", "stale"].includes(plan.contract.status)) {
      filesToRebuild.push({
        moduleId: "_contract",
        file: plan.contract.file,
        action: plan.contract.action,
        status: plan.contract.status,
      });
    }
    for (const m of Array.isArray(plan.modules) ? plan.modules : []) {
      if (!["missing", "stale"].includes(m.status)) continue;
      filesToRebuild.push({ moduleId: m.moduleId, kind: m.kind, file: m.file, action: m.action, status: m.status });
    }
    const blocked = Array.isArray(plan.blocked) ? plan.blocked : [];
    const pin = `${plan.pattern.id}@${plan.pattern.version}`;
    const patternRel = patternFiles.get(pin) || `docs/domain-patterns/patterns/${pin}.yaml`;
    const patternAbs = path.join(root, patternRel);
    const patternDigest = fs.existsSync(patternAbs) ? fileDigest(fs.readFileSync(patternAbs, "utf8")) : null;
    const blueprintRel = `product-blueprints/${id}.yaml`;
    const blueprintAbs = path.join(root, blueprintRel);
    const blueprintText = fs.existsSync(blueprintAbs) ? fs.readFileSync(blueprintAbs, "utf8") : "";
    const blueprintDigest = blueprintText ? fileDigest(blueprintText) : null;
    const cacheKey = sha256Hex(
      canonicalJson({
        generator: REBUILD_GENERATOR_VERSION,
        domain: id,
        pin,
        patternDigest,
        blueprintDigest,
      }),
    );
    const artifactsUpToDate =
      (Array.isArray(plan.upToDate) ? plan.upToDate.length : 0) + (plan.contract && plan.contract.status === "up-to-date" ? 1 : 0);
    const orphanArtifacts = findOrphanArtifacts({ root, domain: id, pin: plan.pattern });
    const state = blocked.length > 0 ? "blocked" : filesToRebuild.length > 0 ? "stale" : "fresh";
    rows.push({
      domain: id,
      state,
      pattern: plan.pattern,
      pin,
      cacheKey,
      filesToRebuild,
      blocked,
      artifactsUpToDate,
      orphanArtifacts,
    });
  }
  const live = rows.filter((r) => !["exempt", "error"].includes(r.state));
  const totals = {
    domains: rows.length,
    liveDomains: live.length,
    freshDomains: live.filter((r) => r.state === "fresh").length,
    staleDomains: live.filter((r) => r.state === "stale").length,
    blockedDomains: live.filter((r) => r.state === "blocked").length,
    errorDomains: rows.filter((r) => r.state === "error").length,
    filesToRebuild: live.reduce((n, r) => n + r.filesToRebuild.length, 0),
    artifactsUpToDate: live.reduce((n, r) => n + (r.artifactsUpToDate || 0), 0),
    orphanArtifacts: live.reduce((n, r) => n + r.orphanArtifacts.length, 0),
  };
  const cacheHitRatio = totals.liveDomains > 0 ? Number((totals.freshDomains / totals.liveDomains).toFixed(4)) : 1;
  return {
    schema: ASSET_REBUILD_PLAN_SCHEMA,
    ok: totals.errorDomains === 0 && totals.blockedDomains === 0,
    generator: REBUILD_GENERATOR_VERSION,
    selectedDomain: domain,
    totals: { ...totals, cacheHitRatio },
    domains: rows,
  };
}

/**
 * Rebuild only stale/missing managed artifacts. Default dry-run; write=true
 * delegates to applyModuleScaffold (write-protected) and re-plans to verify.
 */
export function rebuildArtifacts({ root = process.cwd(), domain = null, write = false } = {}) {
  const before = planRebuild({ root, domain });
  if (!before.ok && before.error) {
    return { schema: ASSET_REBUILD_RECEIPT_SCHEMA, ok: false, dryRun: !write, error: before.error, before: null, after: null, written: [], domains: [] };
  }
  const targets = before.domains.filter((r) => r.state === "stale");
  const plannedFiles = targets.flatMap((r) => r.filesToRebuild.map((f) => ({ domain: r.domain, ...f })));
  if (!write) {
    return {
      schema: ASSET_REBUILD_RECEIPT_SCHEMA,
      ok: before.ok,
      dryRun: true,
      written: [],
      planned: plannedFiles,
      before: summaryOfPlan(before),
      after: null,
      domains: targets.map((r) => ({
        domain: r.domain,
        cacheKey: r.cacheKey,
        state: r.state,
        filesToRebuild: r.filesToRebuild,
      })),
    };
  }
  const domainResults = [];
  const written = [];
  const blocked = [];
  for (const target of targets) {
    const result = applyModuleScaffold({ root, domain: target.domain, write: true });
    const files = Array.isArray(result.written) ? result.written : [];
    written.push(...files.map((f) => ({ domain: target.domain, ...f })));
    if (Array.isArray(result.blocked) && result.blocked.length > 0) {
      blocked.push(...result.blocked.map((b) => ({ domain: target.domain, ...b })));
    }
    domainResults.push({
      domain: target.domain,
      cacheKey: target.cacheKey,
      beforeState: target.state,
      written: files,
      blocked: result.blocked || [],
    });
  }
  const after = planRebuild({ root, domain });
  const afterByDomain = new Map(after.domains.map((r) => [r.domain, r]));
  for (const row of domainResults) {
    row.afterState = afterByDomain.get(row.domain)?.state || "unknown";
  }
  const outputDigest = sha256Hex(
    canonicalJson(
      written
        .map((w) => {
          const abs = path.join(root, w.file);
          return { file: w.file, digest: fs.existsSync(abs) ? fileDigest(fs.readFileSync(abs, "utf8")) : null };
        })
        .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0)),
    ),
  );
  return {
    schema: ASSET_REBUILD_RECEIPT_SCHEMA,
    ok: blocked.length === 0 && after.ok && after.totals.staleDomains === 0 && after.totals.blockedDomains === 0,
    dryRun: false,
    written,
    blocked,
    outputsDigest: outputDigest,
    before: summaryOfPlan(before),
    after: summaryOfPlan(after),
    domains: domainResults,
    afterPlan: after,
  };
}

// ── Ability 规范层 vs 实现层 ────────────────────────────────────────────────

// 仅表示“实现如何落地/如何留证”的键：不进入 Ability 语义摘要。
// 任何语义字段（contract / skills / mcpServers / permissions / toolkit 工具 schema…）都保留。
const ABILITY_IMPLEMENTATION_KEYS = new Set([
  "implementation",
  "implementedBy",
  "implementationPath",
  "entry",
  "entrypoint",
  "entryFile",
  "entryPath",
  "source",
  "sourcePath",
  "files",
  "tests",
  "testFiles",
  "evidence",
  "artifacts",
  "artifactPath",
  "artifactDigest",
  "generatedBy",
  "contentHash",
  "buildSha",
  "commit",
  "checks",
]);

const ABILITY_META_KEYS = new Set([
  "version",
  "compatibility",
  "deprecated",
  "supersededBy",
  "publishedAt",
  "publishedBy",
  "digest",
  "updatedAt",
]);

function stripImplementationFields(value) {
  if (Array.isArray(value)) return value.map((v) => stripImplementationFields(v));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (ABILITY_IMPLEMENTATION_KEYS.has(k)) continue;
      out[k] = stripImplementationFields(v);
    }
    return out;
  }
  return value;
}

function sortedObjectKeys(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.keys(value).sort();
}

/** Semantic projection of an ability/1 manifest: implementation bindings + lifecycle metadata removed. */
export function abilitySpecProjection(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return null;
  const stripped = stripImplementationFields(manifest);
  const out = { ...stripped };
  for (const k of ABILITY_META_KEYS) delete out[k];
  return out;
}

export function abilitySpecDigest(manifest) {
  const projection = abilitySpecProjection(manifest);
  return projection ? sha256Hex(canonicalJson(projection)) : null;
}

export function abilityManifestDigest(manifest) {
  return manifest && typeof manifest === "object" ? sha256Hex(canonicalJson(manifest)) : null;
}

function changedTopLevelKeys(a, b) {
  const keys = new Set([...sortedObjectKeys(a), ...sortedObjectKeys(b)]);
  return [...keys].filter((k) => canonicalJson(a?.[k] ?? null) !== canonicalJson(b?.[k] ?? null)).sort();
}

/**
 * Classify a proposed ability manifest change against the durability contract.
 * - same version + different content      → IMMUTABLE_VERSION_MUTATED (reject)
 * - version up + same spec digest         → implementation-regeneration (allowed)
 * - version up + spec digest changed      → spec-change (major requires compatibility.breaking)
 * - version down                          → VERSION_DOWNGRADE (reject)
 */
export function classifyAbilityChange(previous, next) {
  if (!previous || !next || typeof previous !== "object" || typeof next !== "object" || Array.isArray(previous) || Array.isArray(next)) {
    return { schema: ABILITY_CHANGE_SCHEMA, ok: false, code: "ABILITY_MANIFEST_INVALID", kind: "invalid", message: "需要两个 ability manifest 对象" };
  }
  const prevDigest = abilityManifestDigest(previous);
  const nextDigest = abilityManifestDigest(next);
  const prevSpecDigest = abilitySpecDigest(previous);
  const nextSpecDigest = abilitySpecDigest(next);
  const prevSpec = abilitySpecProjection(previous);
  const nextSpec = abilitySpecProjection(next);
  const changedSpecFields = changedTopLevelKeys(prevSpec, nextSpec);
  const changedAllFields = changedTopLevelKeys(previous, next);
  const implementationFieldsChanged = changedAllFields.filter((k) => !changedSpecFields.includes(k));
  const base = {
    schema: ABILITY_CHANGE_SCHEMA,
    previous: { id: previous.id ?? null, version: previous.version ?? null, digest: prevDigest, specDigest: prevSpecDigest },
    next: { id: next.id ?? null, version: next.version ?? null, digest: nextDigest, specDigest: nextSpecDigest },
    changedSpecFields,
    implementationFieldsChanged,
  };
  if (previous.id !== next.id) {
    return {
      ...base,
      ok: false,
      kind: "identity-change",
      code: "ABILITY_ID_CHANGED",
      message: `Ability id 改变：${previous.id} → ${next.id}；rename 必须通过 append-only 谱系关系登记`,
    };
  }
  const cmp = compareSemver(previous.version, next.version);
  if (cmp === null) {
    return { ...base, ok: false, kind: "invalid", code: "ABILITY_VERSION_INVALID", message: `版本不是合法 semver：${previous.version} / ${next.version}` };
  }
  if (cmp === 0) {
    if (prevDigest === nextDigest) {
      return { ...base, ok: true, kind: "noop", code: "NOOP", requiresNewVersion: false, trainingImpact: "none", message: "内容完全一致，无变更" };
    }
    return {
      ...base,
      ok: false,
      kind: "in-place-mutation",
      code: "IMMUTABLE_VERSION_MUTATED",
      requiresNewVersion: true,
      trainingImpact: "forbidden",
      message: `Ability ${previous.id}@${previous.version} 已发布版本不可原地改写；实现重建或规范变更都必须抬 version 发布新版本`,
    };
  }
  if (cmp > 0) {
    return {
      ...base,
      ok: false,
      kind: "version-downgrade",
      code: "VERSION_DOWNGRADE",
      requiresNewVersion: true,
      trainingImpact: "forbidden",
      message: `版本回退 ${previous.version} → ${next.version} 不被允许`,
    };
  }
  const level = semverLevel(previous.version, next.version);
  if (prevSpecDigest === nextSpecDigest) {
    return {
      ...base,
      ok: true,
      kind: "implementation-regeneration",
      code: "IMPLEMENTATION_REGENERATION",
      versionLevel: level,
      requiresNewVersion: true,
      requiresLineageReview: false,
      breaking: false,
      trainingImpact: "same-spec-new-version",
      message: `仅实现层变化（语义规范未变）；发布 ${next.version} 作为同一规范的新版本，旧版本与训练样本保持不变`,
    };
  }
  const majorChanged = level === "major";
  const breakingDeclared = next.compatibility?.breaking === true;
  if (majorChanged && !breakingDeclared) {
    return {
      ...base,
      ok: false,
      kind: "spec-change",
      code: "BREAKING_CHANGE_UNDECLARED",
      versionLevel: level,
      requiresNewVersion: true,
      requiresLineageReview: true,
      breaking: true,
      trainingImpact: "new-spec-version",
      message: `规范发生破坏性变化（major ${previous.version} → ${next.version}），必须在 manifest 声明 compatibility.breaking=true`,
    };
  }
  return {
    ...base,
    ok: true,
    kind: majorChanged ? "breaking-spec-change" : "spec-change",
    code: majorChanged ? "BREAKING_SPEC_CHANGE" : "SPEC_CHANGE",
    versionLevel: level,
    requiresNewVersion: true,
    requiresLineageReview: true,
    breaking: majorChanged,
    trainingImpact: "new-spec-version",
    message: majorChanged
      ? `破坏性规范变更已声明；新版本 ${next.version} 与旧版本通过 append-only 谱系关联，旧训练样本不改写`
      : `规范变更（${changedSpecFields.join(", ") || "语义字段"}）；新版本 ${next.version} 建立新的训练/执行坐标`,
  };
}

/** High-level status: spec lock + artifact boundary + rebuild cache summary. */
export function durabilityStatus({ root = process.cwd(), strict = false } = {}) {
  const inventory = inventoryAssets({ root });
  const specCheck = checkSpecLock({ root, strictLock: strict });
  const boundary = checkArtifactBoundary({ root });
  const plan = planRebuild({ root });
  const staleViolations =
    strict && plan.totals.staleDomains > 0
      ? plan.domains
          .filter((d) => d.state === "stale")
          .map((d) => ({
            code: "STALE_MANAGED_ARTIFACT",
            domain: d.domain,
            files: d.filesToRebuild.map((f) => f.file),
            message: `领域 ${d.domain} 有 ${d.filesToRebuild.length} 个受管产物落后于锁定规范；运行 durability rebuild --write`,
          }))
      : [];
  const violations = [...(specCheck.violations || []), ...(boundary.violations || []), ...staleViolations];
  return {
    schema: ASSET_DURABILITY_SCHEMA,
    ok: inventory.ok && specCheck.ok && boundary.ok && violations.length === 0,
    inventory: { counts: inventory.counts, total: inventory.total },
    specLock: specCheck,
    artifactBoundary: boundary,
    rebuild: { totals: plan.totals, staleDomains: plan.domains.filter((d) => d.state === "stale").map((d) => ({ domain: d.domain, files: d.filesToRebuild.map((f) => f.file) })) },
    violations,
    info: [...(specCheck.info || [])],
  };
}
