// ── Ability composition (能力组装) contract ────────────────────────────────
//
// Implements ADR-0038 / docs/domain-patterns/ability-composition-requirement.md:
// an ability is a reusable capability kit, not only a handler contract. Its
// delivery surfaces are:
//   contract   — required semantic boundary (input/output/boundary)
//   toolkit    — optional callable helpers/skills delivered with the ability
//   components — optional reusable UI components
//   dashboards — optional dashboard fragments/views (widgets + workbench spec)
//
// Packs reference abilities semantically (`{ id, range }` or `id@range`) and
// never copy the implementation. This module is deterministic and offline.
// Tests: lib/ability-composition.test.mjs.

import fs from "node:fs";
import path from "node:path";

export const ABILITY_COMPOSITION_SCHEMA = "ability-composition/v1";
export const ABILITY_COMPOSITION_AUDIT_SCHEMA = "ability-composition-audit/v1";
export const ABILITY_DELIVERY_SURFACES = Object.freeze(["contract", "toolkit", "components", "dashboards"]);
// Matches the kernel ability id grammar (dots are kept for legacy ids such as
// pack.distribute); new ids should use kebab-case.
const ABILITY_ID_RE = /^[a-z0-9][a-z0-9._-]*$/;
const KEBAB_RE = /^[a-z0-9][a-z0-9-]*$/;
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const HOST_MOUNT_KEYS = ["theme", "i18n", "auth", "tenancy", "router"];

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function fileExistsMaybe(root, relPath) {
  if (!root || !nonEmptyString(relPath)) return true;
  try {
    return fs.existsSync(path.resolve(root, relPath));
  } catch {
    return false;
  }
}

export function parseAbilityVersion(version) {
  if (typeof version !== "string") return null;
  const m = SEMVER_RE.exec(version.trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), prerelease: m[4] || "" };
}

export function compareAbilityVersions(a, b) {
  const left = typeof a === "string" ? parseAbilityVersion(a) : a;
  const right = typeof b === "string" ? parseAbilityVersion(b) : b;
  if (!left || !right) return NaN;
  for (const key of ["major", "minor", "patch"]) {
    if (left[key] !== right[key]) return left[key] > right[key] ? 1 : -1;
  }
  if (left.prerelease === right.prerelease) return 0;
  if (!left.prerelease) return 1;
  if (!right.prerelease) return -1;
  return left.prerelease > right.prerelease ? 1 : -1;
}

function parseComparator(token) {
  const m = /^(>=|<=|>|<|=|\^|~)?\s*v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(token.trim());
  if (!m) return null;
  return { op: m[1] || "=", version: m[2] };
}

/** Supports exact, ^, ~, >=, >, <=, < and space-separated AND comparators. */
export function satisfiesAbilityRange(version, range) {
  const v = parseAbilityVersion(version);
  if (!v || !nonEmptyString(range)) return false;
  const tokens = range.trim().split(/\s+/);
  for (const token of tokens) {
    const c = parseComparator(token);
    if (!c) return false;
    const target = parseAbilityVersion(c.version);
    const cmp = compareAbilityVersions(v, target);
    if (Number.isNaN(cmp)) return false;
    if (c.op === "=" && cmp !== 0) return false;
    if (c.op === ">=" && cmp < 0) return false;
    if (c.op === ">" && cmp <= 0) return false;
    if (c.op === "<=" && cmp > 0) return false;
    if (c.op === "<" && cmp >= 0) return false;
    if (c.op === "^") {
      const upper = target.major > 0
        ? { major: target.major + 1, minor: 0, patch: 0, prerelease: "" }
        : { major: 0, minor: target.minor + 1, patch: 0, prerelease: "" };
      if (cmp < 0 || compareAbilityVersions(v, upper) >= 0) return false;
    }
    if (c.op === "~") {
      const upper = { major: target.major, minor: target.minor + 1, patch: 0, prerelease: "" };
      if (cmp < 0 || compareAbilityVersions(v, upper) >= 0) return false;
    }
  }
  return true;
}

/**
 * Parse a semantic ability reference. Accepted shapes:
 *   "meeting@^1.0.0"  |  { id: "meeting", range: "^1.0.0" }
 */
export function parseAbilityRef(ref) {
  if (typeof ref === "string") {
    const at = ref.lastIndexOf("@");
    if (at <= 0) return { ok: false, error: "ABILITY_REF_INVALID", message: `能力引用需为 id@range：${ref}` };
    const id = ref.slice(0, at).trim();
    const range = ref.slice(at + 1).trim();
    if (!ABILITY_ID_RE.test(id) || !range) return { ok: false, error: "ABILITY_REF_INVALID", message: `能力引用非法：${ref}` };
    return { ok: true, id, range };
  }
  if (!isObject(ref) || !nonEmptyString(ref.id) || !nonEmptyString(ref.range)) {
    return { ok: false, error: "ABILITY_REF_INVALID", message: "能力引用需包含 id 与 range" };
  }
  if (!ABILITY_ID_RE.test(ref.id.trim())) return { ok: false, error: "ABILITY_REF_INVALID", message: `能力 id 非法：${ref.id}` };
  const parsedRange = ref.range.trim().split(/\s+/);
  if (!parsedRange.every((t) => parseComparator(t))) {
    return { ok: false, error: "ABILITY_RANGE_INVALID", message: `能力版本范围非法：${ref.range}` };
  }
  return { ok: true, id: ref.id.trim(), range: ref.range.trim() };
}

function checkPathEntry(root, value, errors, code, message, at) {
  if (!nonEmptyString(value)) {
    errors.push({ code, path: at, message });
    return false;
  }
  if (root && !fileExistsMaybe(root, value)) {
    errors.push({ code: "ABILITY_SURFACE_ENTRY_MISSING", path: at, message: `${message.replace(/^.*需要/, "入口文件")}不存在：${value}` });
    return false;
  }
  return true;
}

function checkTests(entry, surface, root, errors, at) {
  if (!Array.isArray(entry.tests) || entry.tests.length === 0) {
    errors.push({
      code: "ABILITY_SURFACE_TESTS_REQUIRED",
      path: `${at}.tests`,
      message: `${surface} 条目 ${entry.id || "?"} 必须声明至少一条契约测试或可运行证据`,
    });
    return;
  }
  for (const [i, testPath] of entry.tests.entries()) {
    if (!nonEmptyString(testPath) || !fileExistsMaybe(root, testPath)) {
      errors.push({
        code: "ABILITY_SURFACE_TEST_MISSING",
        path: `${at}.tests[${i}]`,
        message: `${surface} 条目 ${entry.id || "?"} 的测试证据不存在：${String(testPath)}`,
      });
    }
  }
}

function checkToolkitContract(entry, errors, at) {
  if (!Array.isArray(entry.tools) || entry.tools.length === 0) {
    errors.push({ code: "ABILITY_TOOLKIT_TOOLS_REQUIRED", path: `${at}.tools`, message: `toolkit 条目 ${entry.id} 必须声明非空 tools[]` });
    return;
  }
  for (const [i, tool] of entry.tools.entries()) {
    const toolAt = `${at}.tools[${i}]`;
    if (!isObject(tool) || !nonEmptyString(tool.name)) {
      errors.push({ code: "ABILITY_TOOLKIT_TOOL_INVALID", path: toolAt, message: "tool 需要 name 与非空契约" });
      continue;
    }
    for (const field of ["input", "output", "permission", "example", "evaluation"]) {
      if (tool[field] === undefined || tool[field] === null || (typeof tool[field] === "string" && !tool[field].trim()) || (typeof tool[field] === "object" && !Array.isArray(tool[field]) && Object.keys(tool[field]).length === 0) || (Array.isArray(tool[field]) && tool[field].length === 0)) {
        errors.push({ code: "ABILITY_TOOLKIT_TOOL_FIELD_MISSING", path: `${toolAt}.${field}`, message: `tool ${tool.name} 缺少 ${field}` });
      }
    }
  }
}

function checkComponentContract(entry, errors, at) {
  if (!["headless", "atom", "composite"].includes(entry.layer)) {
    errors.push({ code: "ABILITY_COMPONENT_LAYER_INVALID", path: `${at}.layer`, message: `component ${entry.id} 的 layer 必须是 headless|atom|composite` });
  }
  const stringArray = (value) => Array.isArray(value) && value.length > 0 && value.every((v) => nonEmptyString(v));
  if (!stringArray(entry.props)) {
    errors.push({ code: "ABILITY_COMPONENT_CONTRACT_INVALID", path: `${at}.props`, message: `component ${entry.id} 需要声明的 props[]（宿主注入约定）` });
  }
  if (!stringArray(entry.events)) {
    errors.push({ code: "ABILITY_COMPONENT_CONTRACT_INVALID", path: `${at}.events`, message: `component ${entry.id} 需要声明 events[]` });
  }
  if (entry.slots !== undefined && !stringArray(entry.slots)) {
    errors.push({ code: "ABILITY_COMPONENT_CONTRACT_INVALID", path: `${at}.slots`, message: `component ${entry.id} 的 slots 必须是字符串数组` });
  }
}

function checkDashboardContract(entry, root, errors, at) {
  if (!nonEmptyString(entry.route)) {
    errors.push({ code: "ABILITY_SURFACE_ROUTE_INVALID", path: `${at}.route`, message: `dashboard 条目 ${entry.id} 的 route 必须是非空字符串` });
  }
  if (!nonEmptyString(entry.spec) || !fileExistsMaybe(root, entry.spec)) {
    errors.push({
      code: "ABILITY_DASHBOARD_SPEC_MISSING",
      path: `${at}.spec`,
      message: `dashboard 条目 ${entry.id} 需要可解析的 workbench-spec/1 文件`,
    });
  }
  if (!Array.isArray(entry.widgets) || entry.widgets.length === 0) {
    errors.push({ code: "ABILITY_DASHBOARD_WIDGETS_REQUIRED", path: `${at}.widgets`, message: `dashboard 条目 ${entry.id} 必须声明可组合的 widgets[]` });
    return;
  }
  for (const [i, widget] of entry.widgets.entries()) {
    const wAt = `${at}.widgets[${i}]`;
    if (!isObject(widget) || !nonEmptyString(widget.id) || !KEBAB_RE.test(widget.id.trim())) {
      errors.push({ code: "ABILITY_WIDGET_INVALID", path: `${wAt}.id`, message: "widget 需要 kebab-case id" });
      continue;
    }
    if (!nonEmptyString(widget.name)) {
      errors.push({ code: "ABILITY_WIDGET_INVALID", path: `${wAt}.name`, message: `widget ${widget.id} 缺少 name` });
    }
    if (!nonEmptyString(widget.type)) {
      errors.push({ code: "ABILITY_WIDGET_INVALID", path: `${wAt}.type`, message: `widget ${widget.id} 缺少 type` });
    }
    if (!nonEmptyString(widget.binding)) {
      errors.push({ code: "ABILITY_WIDGET_INVALID", path: `${wAt}.binding`, message: `widget ${widget.id} 缺少 data binding` });
    }
    if (!nonEmptyString(widget.refresh)) {
      errors.push({ code: "ABILITY_WIDGET_INVALID", path: `${wAt}.refresh`, message: `widget ${widget.id} 缺少 refresh 策略` });
    }
    if (widget.actions !== undefined && (!Array.isArray(widget.actions) || !widget.actions.every((a) => nonEmptyString(a)))) {
      errors.push({ code: "ABILITY_WIDGET_INVALID", path: `${wAt}.actions`, message: `widget ${widget.id} 的 actions 必须是字符串数组` });
    }
  }
}

function checkSurfaceEntry(entry, surface, root, errors, seen) {
  const at = `${surface}[${seen.size}]`;
  if (!isObject(entry)) {
    errors.push({ code: "ABILITY_SURFACE_ENTRY_INVALID", path: at, message: `${surface} 条目必须是对象` });
    return;
  }
  if (!nonEmptyString(entry.id) || !KEBAB_RE.test(entry.id.trim())) {
    errors.push({ code: "ABILITY_SURFACE_ID_INVALID", path: at, message: `${surface} 条目需要 kebab-case id` });
    return;
  }
  const id = entry.id.trim();
  if (seen.has(id)) {
    errors.push({ code: "ABILITY_SURFACE_DUPLICATE", path: at, message: `交付面 id 重复：${id}` });
    return;
  }
  seen.add(id);
  if (!nonEmptyString(entry.name)) {
    errors.push({ code: "ABILITY_SURFACE_NAME_MISSING", path: `${at}.name`, message: `${surface} 条目 ${id} 缺少 name` });
  }
  checkPathEntry(root, entry.entry, errors, "ABILITY_SURFACE_ENTRY_REQUIRED", `${surface} 条目 ${id} 需要可运行的 entry 路径`, `${at}.entry`);
  checkTests(entry, surface, root, errors, at);
  if (surface === "toolkit") checkToolkitContract(entry, errors, at);
  if (surface === "components") checkComponentContract(entry, errors, at);
  if (surface === "dashboards") checkDashboardContract(entry, root, errors, at);
}

/**
 * Validate an ability manifest as a composable capability kit.
 * contract is mandatory; toolkit/components/dashboards are optional surfaces.
 * A declared delivery surface must carry a real entry, contract metadata and
 * executable test evidence; declaration-only entries fail closed.
 */
export function validateAbilityComposition(manifest, { root = null } = {}) {
  const errors = [];
  const warnings = [];
  if (!isObject(manifest)) {
    return { ok: false, errors: [{ code: "ABILITY_INVALID", path: "$", message: "能力清单必须是对象" }], warnings };
  }
  if (manifest.schema !== "ability/1") {
    errors.push({ code: "ABILITY_SCHEMA_INVALID", path: "schema", message: "能力清单 schema 必须为 ability/1" });
  }
  if (!nonEmptyString(manifest.id) || !ABILITY_ID_RE.test(manifest.id.trim())) {
    errors.push({ code: "ABILITY_ID_INVALID", path: "id", message: "能力 id 非法" });
  }
  if (!nonEmptyString(manifest.name)) errors.push({ code: "ABILITY_NAME_MISSING", path: "name", message: "能力缺少 name" });
  if (!parseAbilityVersion(manifest.version)) errors.push({ code: "ABILITY_VERSION_INVALID", path: "version", message: "能力 version 必须是 semver" });
  if (!nonEmptyString(manifest.summary)) errors.push({ code: "ABILITY_SUMMARY_MISSING", path: "summary", message: "能力缺少 summary" });

  if (!isObject(manifest.contract)) {
    errors.push({ code: "ABILITY_CONTRACT_MISSING", path: "contract", message: "能力必须提供 contract 语义契约对象" });
  } else {
    for (const field of ["input", "output", "boundary"]) {
      if (!nonEmptyString(manifest.contract[field])) {
        errors.push({ code: "ABILITY_CONTRACT_FIELD_MISSING", path: `contract.${field}`, message: `contract 缺少 ${field}` });
      }
    }
  }

  const seen = new Set();
  let declaredExtra = false;
  for (const surface of ["toolkit", "components", "dashboards"]) {
    const list = manifest[surface];
    if (list === undefined) continue;
    if (!Array.isArray(list)) {
      errors.push({ code: "ABILITY_SURFACE_INVALID", path: surface, message: `${surface} 必须是数组` });
      continue;
    }
    if (list.length > 0) declaredExtra = true;
    for (const entry of list) checkSurfaceEntry(entry, surface, root, errors, seen);
  }

  if (declaredExtra) {
    if (!isObject(manifest.host_mount)) {
      errors.push({
        code: "ABILITY_HOST_MOUNT_MISSING",
        path: "host_mount",
        message: "携带 toolkit/components/dashboards 的能力必须声明 host_mount（theme/i18n/auth/tenancy/router 由宿主注入）",
      });
    } else {
      for (const key of HOST_MOUNT_KEYS) {
        if (!nonEmptyString(manifest.host_mount[key])) {
          errors.push({ code: "ABILITY_HOST_MOUNT_INVALID", path: `host_mount.${key}`, message: `host_mount 缺少 ${key} 注入面` });
        }
      }
    }
  }

  const declared = ["contract", ...["toolkit", "components", "dashboards"].filter((s) => Array.isArray(manifest[s]) && manifest[s].length > 0)];
  return { ok: errors.length === 0, schema: ABILITY_COMPOSITION_SCHEMA, declared_surfaces: declared, errors, warnings };
}

export function listAbilityManifests(root = process.cwd()) {
  const base = path.join(root, "abilities");
  const out = [];
  if (!fs.existsSync(base)) return out;
  const walk = (dir, depth) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory() && depth < 4) walk(full, depth + 1);
      else if (entry.isFile() && entry.name.endsWith(".json")) out.push(full);
    }
  };
  walk(base, 0);
  return out.sort();
}

function isAbilitySpecFile(rel, doc) {
  if (path.basename(rel) === "ability.json") return true;
  return isObject(doc) && doc.schema === "ability/1" && isObject(doc.contract);
}

export function loadAbilityManifests(root = process.cwd()) {
  const manifests = new Map();
  const invalid = [];
  for (const file of listAbilityManifests(root)) {
    const rel = path.relative(root, file);
    try {
      const doc = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!isAbilitySpecFile(rel, doc)) continue;
      if (!isObject(doc) || !nonEmptyString(doc.id)) {
        invalid.push({ file: rel, reason: "缺少 id" });
        continue;
      }
      if (manifests.has(doc.id)) {
        invalid.push({ file: rel, reason: `能力 id 重复：${doc.id}` });
        continue;
      }
      const summary = nonEmptyString(doc.summary) ? doc.summary : nonEmptyString(doc.description) ? doc.description : doc.summary;
      manifests.set(doc.id, { ...doc, summary, __file: rel });
    } catch (error) {
      invalid.push({ file: rel, reason: error.message });
    }
  }
  return { manifests, invalid };
}

/** Resolve semantic references against loaded manifests. */
export function resolveAbilityReferences(refs, manifests) {
  const map = manifests instanceof Map ? manifests : new Map(Object.entries(manifests || {}));
  const errors = [];
  const resolved = [];
  for (const [i, raw] of (Array.isArray(refs) ? refs : []).entries()) {
    const parsed = parseAbilityRef(raw);
    if (!parsed.ok) {
      errors.push({ code: parsed.error, path: `abilityRefs[${i}]`, message: parsed.message });
      continue;
    }
    const manifest = map.get(parsed.id);
    if (!manifest) {
      errors.push({ code: "ABILITY_NOT_FOUND", path: `abilityRefs[${i}]`, message: `未找到能力实现：${parsed.id}` });
      continue;
    }
    if (!satisfiesAbilityRange(manifest.version, parsed.range)) {
      errors.push({ code: "ABILITY_RANGE_MISMATCH", path: `abilityRefs[${i}]`, message: `${parsed.id}@${manifest.version} 不满足 ${parsed.range}` });
      continue;
    }
    resolved.push({ id: parsed.id, range: parsed.range, version: manifest.version, file: manifest.__file || "" });
  }
  return { ok: errors.length === 0, resolved, errors };
}

/** Validate all pack abilityRefs resolve to compatible ability manifests. */
export function validatePackAbilityReferences(root = process.cwd()) {
  const { manifests, invalid } = loadAbilityManifests(root);
  const errors = [...invalid.map((item) => ({ code: "ABILITY_MANIFEST_INVALID", path: item.file, message: item.reason }))];
  const checked = [];
  const references = [];
  const packsDir = path.join(root, "packs");
  if (fs.existsSync(packsDir)) {
    for (const entry of fs.readdirSync(packsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue;
      const manifestFile = path.join(packsDir, entry.name, "manifest.json");
      if (!fs.existsSync(manifestFile)) continue;
      let doc;
      try {
        doc = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
      } catch (error) {
        errors.push({ code: "PACK_MANIFEST_INVALID", path: path.relative(root, manifestFile), message: error.message });
        continue;
      }
      if (!Array.isArray(doc.abilityRefs)) continue;
      const result = resolveAbilityReferences(doc.abilityRefs, manifests);
      checked.push({ pack: entry.name, refs: doc.abilityRefs.length, ok: result.ok });
      for (const ref of result.resolved) references.push({ pack: entry.name, ...ref });
      for (const err of result.errors) errors.push({ ...err, path: `packs/${entry.name}/manifest.json#${err.path}` });
    }
  }
  return { ok: errors.length === 0, checked, references, errors, abilities: manifests.size };
}

/**
 * Real delivery-surface + semantic-reference audit used by the domain
 * `ability-composition` gate and patrol. Declaration-only abilities (contract
 * without a runnable surface) are allowed, but the platform must prove at least
 * one full kit (contract + toolkit + components + dashboards) referenced by at
 * least two packs, and every declared surface/ref must resolve.
 */
export function auditAbilityComposition(root = process.cwd()) {
  const repoRoot = path.resolve(root);
  const hasAbilities = fs.existsSync(path.join(repoRoot, "abilities"));
  const hasPacks = fs.existsSync(path.join(repoRoot, "packs"));
  if (!hasAbilities && !hasPacks) {
    return {
      schema: ABILITY_COMPOSITION_AUDIT_SCHEMA,
      ok: true,
      skipped: true,
      reason: "no abilities/ or packs/ directories in this root",
      counts: { abilities: 0, kits: 0, full_kits: 0, cross_pack_kits: 0, packs: 0, references: 0 },
      kits: [],
      crossPackKits: [],
      packs: [],
      errors: [],
      warnings: [],
    };
  }
  const { manifests, invalid } = loadAbilityManifests(repoRoot);
  const errors = invalid.map((item) => ({ code: "ABILITY_MANIFEST_INVALID", path: item.file, message: item.reason }));
  const warnings = [];
  const kits = [];
  for (const [id, manifest] of [...manifests.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const result = validateAbilityComposition(manifest, { root: repoRoot });
    warnings.push(...result.warnings.map((w) => ({ ...w, ability: id })));
    for (const err of result.errors) {
      errors.push({ code: err.code, path: `${manifest.__file}#${err.path}`, message: `${id}: ${err.message}` });
    }
    if (result.declared_surfaces.length > 1) {
      kits.push({
        id,
        version: manifest.version,
        file: manifest.__file,
        surfaces: result.declared_surfaces,
        full: ABILITY_DELIVERY_SURFACES.every((s) => result.declared_surfaces.includes(s)),
      });
    }
  }

  const packRefs = validatePackAbilityReferences(repoRoot);
  errors.push(...packRefs.errors);
  const consumersById = new Map();
  for (const ref of packRefs.references) {
    if (!consumersById.has(ref.id)) consumersById.set(ref.id, new Set());
    consumersById.get(ref.id).add(ref.pack);
  }
  const kitsWithConsumers = kits.map((kit) => ({
    ...kit,
    consumers: [...(consumersById.get(kit.id) || [])].sort(),
  }));
  const fullKits = kitsWithConsumers.filter((k) => k.full);
  const crossPackKits = fullKits.filter((k) => k.consumers.length >= 2);

  if (packRefs.references.length === 0) {
    errors.push({ code: "ABILITY_REFS_NONE", path: "packs", message: "没有任何 pack 通过 abilityRefs 语义引用 Ability" });
  }
  if (kits.length === 0) {
    errors.push({ code: "ABILITY_KIT_DELIVERY_MISSING", path: "abilities", message: "没有 Ability 声明 toolkit/components/dashboards 交付面" });
  }
  if (fullKits.length === 0) {
    errors.push({ code: "ABILITY_KIT_FULL_SAMPLE_MISSING", path: "abilities", message: "没有 Ability 同时交付 contract+toolkit+components+dashboards" });
  }
  if (crossPackKits.length === 0) {
    errors.push({ code: "ABILITY_KIT_CROSS_PACK_REF_MISSING", path: "packs", message: "没有完整 Ability 被至少两个 pack 通过 abilityRefs 引用" });
  }

  return {
    schema: ABILITY_COMPOSITION_AUDIT_SCHEMA,
    ok: errors.length === 0,
    skipped: false,
    counts: {
      abilities: manifests.size,
      kits: kits.length,
      full_kits: fullKits.length,
      cross_pack_kits: crossPackKits.length,
      packs: packRefs.checked.length,
      references: packRefs.references.length,
    },
    kits: kitsWithConsumers,
    crossPackKits,
    packs: packRefs.checked,
    references: packRefs.references,
    errors,
    warnings,
  };
}

/** Compact gate verdict for domain pattern evaluation. */
export function evaluateAbilityCompositionGate(root = process.cwd()) {
  const audit = auditAbilityComposition(root);
  if (audit.ok) {
    const summary = audit.crossPackKits.length > 0
      ? audit.crossPackKits
          .map((kit) => `kit=${kit.id}@${kit.version} surfaces=${kit.surfaces.join("+")} packs=${kit.consumers.join(",")}`)
          .join("; ") + ` refs=${audit.counts.references}`
      : audit.skipped ? "无 abilities/packs 目录（fixture）" : "ok";
    return { status: "pass", detail: `能力组装真实交付面与语义引用通过：${summary}`, audit };
  }
  const first = audit.errors.slice(0, 3).map((e) => `${e.code}:${e.message}`).join("；");
  const more = audit.errors.length > 3 ? ` 等 ${audit.errors.length} 项` : "";
  return { status: "gap", detail: `能力组装真实交付面/语义引用未通过：${first}${more}`, audit };
}
