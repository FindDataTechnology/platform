// ── Ability composition (能力组装) contract ────────────────────────────────
//
// Implements ADR-0038 / docs/domain-patterns/ability-composition-requirement.md:
// an ability is a reusable capability kit, not only a handler contract. Its
// delivery surfaces are:
//   contract   — required semantic boundary (input/output/boundary)
//   toolkit    — optional callable helpers/skills delivered with the ability
//   components — optional reusable UI components
//   dashboards — optional dashboard fragments/views
//
// Packs reference abilities semantically (`{ id, range }` or `id@range`) and
// never copy the implementation. This module is deterministic and offline.
// Tests: lib/ability-composition.test.mjs.

import fs from "node:fs";
import path from "node:path";

export const ABILITY_COMPOSITION_SCHEMA = "ability-composition/v1";
export const ABILITY_DELIVERY_SURFACES = Object.freeze(["contract", "toolkit", "components", "dashboards"]);
const KEBAB_RE = /^[a-z0-9][a-z0-9-]*$/;
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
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
    if (!KEBAB_RE.test(id) || !range) return { ok: false, error: "ABILITY_REF_INVALID", message: `能力引用非法：${ref}` };
    return { ok: true, id, range };
  }
  if (!isObject(ref) || !nonEmptyString(ref.id) || !nonEmptyString(ref.range)) {
    return { ok: false, error: "ABILITY_REF_INVALID", message: "能力引用需包含 id 与 range" };
  }
  if (!KEBAB_RE.test(ref.id.trim())) return { ok: false, error: "ABILITY_REF_INVALID", message: `能力 id 非法：${ref.id}` };
  const parsedRange = ref.range.trim().split(/\s+/);
  if (!parsedRange.every((t) => parseComparator(t))) {
    return { ok: false, error: "ABILITY_RANGE_INVALID", message: `能力版本范围非法：${ref.range}` };
  }
  return { ok: true, id: ref.id.trim(), range: ref.range.trim() };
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
  if (entry.entry !== undefined) {
    if (!nonEmptyString(entry.entry)) {
      errors.push({ code: "ABILITY_SURFACE_ENTRY_INVALID", path: `${at}.entry`, message: `${surface} 条目 ${id} 的 entry 必须是非空路径` });
    } else if (root && !fs.existsSync(path.resolve(root, entry.entry))) {
      errors.push({ code: "ABILITY_SURFACE_ENTRY_MISSING", path: `${at}.entry`, message: `${surface} 条目 ${id} 的入口文件不存在：${entry.entry}` });
    }
  }
  for (const [i, testPath] of (Array.isArray(entry.tests) ? entry.tests : []).entries()) {
    if (!nonEmptyString(testPath) || (root && !fs.existsSync(path.resolve(root, testPath)))) {
      errors.push({ code: "ABILITY_SURFACE_TEST_MISSING", path: `${at}.tests[${i}]`, message: `${surface} 条目 ${id} 的测试证据不存在：${String(testPath)}` });
    }
  }
  if (surface === "dashboards" && entry.route !== undefined && !nonEmptyString(entry.route)) {
    errors.push({ code: "ABILITY_SURFACE_ROUTE_INVALID", path: `${at}.route`, message: `dashboard 条目 ${id} 的 route 必须是非空字符串` });
  }
}

/**
 * Validate an ability manifest as a composable capability kit.
 * contract is mandatory; toolkit/components/dashboards are optional surfaces.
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
  if (!nonEmptyString(manifest.id) || !KEBAB_RE.test(manifest.id.trim())) {
    errors.push({ code: "ABILITY_ID_INVALID", path: "id", message: "能力 id 必须是 kebab-case" });
  }
  if (!nonEmptyString(manifest.name)) errors.push({ code: "ABILITY_NAME_MISSING", path: "name", message: "能力缺少 name" });
  if (!parseAbilityVersion(manifest.version)) errors.push({ code: "ABILITY_VERSION_INVALID", path: "version", message: "能力 version 必须是 semver" });
  if (!nonEmptyString(manifest.summary)) errors.push({ code: "ABILITY_SUMMARY_MISSING", path: "summary", message: "能力缺少 summary" });

  if (!isObject(manifest.contract) && !nonEmptyString(manifest.contract)) {
    errors.push({ code: "ABILITY_CONTRACT_MISSING", path: "contract", message: "能力必须提供 contract 语义契约" });
  } else if (isObject(manifest.contract)) {
    for (const field of ["input", "output", "boundary"]) {
      if (!nonEmptyString(manifest.contract[field])) {
        errors.push({ code: "ABILITY_CONTRACT_FIELD_MISSING", path: `contract.${field}`, message: `contract 缺少 ${field}` });
      }
    }
  }

  const seen = new Set();
  for (const surface of ["toolkit", "components", "dashboards"]) {
    const list = manifest[surface];
    if (list === undefined) continue;
    if (!Array.isArray(list)) {
      errors.push({ code: "ABILITY_SURFACE_INVALID", path: surface, message: `${surface} 必须是数组` });
      continue;
    }
    for (const entry of list) checkSurfaceEntry(entry, surface, root, errors, seen);
  }

  const declared = ["contract", ...["toolkit", "components", "dashboards"].filter((s) => Array.isArray(manifest[s]) && manifest[s].length > 0)];
  if (!nonEmptyString(manifest.host_mount) && (manifest.toolkit || manifest.components || manifest.dashboards)) {
    warnings.push({ code: "ABILITY_HOST_MOUNT_NOT_DECLARED", path: "host_mount", message: "携带 toolkit/components/dashboards 的能力建议声明 host_mount（主题/i18n/鉴权/租户/路由注入面）" });
  }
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
      for (const err of result.errors) errors.push({ ...err, path: `packs/${entry.name}/manifest.json#${err.path}` });
    }
  }
  return { ok: errors.length === 0, checked, errors, abilities: manifests.size };
}
