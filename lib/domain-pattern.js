// ── Domain Pattern (领域范式) object store + constructor ─────────────────────
//
// A domain blueprint answers WHAT a domain wants; a domain pattern answers HOW
// this class of domains is built, verified and upgraded. This module is the
// deterministic constructor described in docs/domain-patterns/README.md:
//
//   validateDomainPatterns  — pattern docs + map + blueprint pins gate
//   planDomainPattern       — blueprint + map + project state → diff/actions
//   applyDomainPattern      — dry-run by default; with write=true inserts a
//                             missing pin, upgrades an outdated pin (--upgrade),
//                             or migrates to the map's pattern id (--migrate)
//   applyAllDomainPatterns  — bulk version of apply across non-exempt domains
//   verifyDomainPattern     — evaluate the pattern's verification gates and
//                             emit a coverage report; missing dated receipts
//                             stay gap/pending, never pass
//   verifyAllDomainPatterns — portfolio view across all domains
//   diffPatternVersions     — section-level diff between two pattern versions
//   diffDomainPatternPin    — domain pinned version vs latest version
//
// No network, no model calls. Tests: lib/domain-pattern.test.mjs.

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import yaml from "js-yaml";
import { capabilityEvidenceMatches, loadPlatformCapabilities, validatePlatformCapabilities } from "./platform-capabilities.js";
import { evaluateAbilityCompositionGate } from "./ability-composition.js";

export const DOMAIN_PATTERN_SCHEMA = "domain-pattern/v1";
export const DOMAIN_PATTERN_MAP_SCHEMA = "domain-pattern-map/v1";
export const PATTERN_DIR = "docs/domain-patterns";
export const PATTERN_STATUSES = Object.freeze(["draft", "active", "deprecated"]);
export const MODULE_KINDS = Object.freeze(["scaffold", "generated", "editable"]);
export const PATTERN_CHECK_KINDS = Object.freeze([
  "keyword-ready",
  "freshness",
  "ready-acceptance-min",
  "ready-acceptance-complete",
  "domain-entry-reachable",
  "surface-copy-fact",
  "platform-bindings",
  "orchestration-bindings",
  "long-horizon-ready",
  "verification-bindings-coverage",
  "solution-instance-healthy",
]);
export const DOMAIN_PATTERN_PLAN_SCHEMA = "domain-pattern-plan/v1";
export const DOMAIN_PATTERN_REPORT_SCHEMA = "domain-pattern-report/v1";
export const DOMAIN_PATTERN_PORTFOLIO_SCHEMA = "domain-pattern-portfolio/v1";
export const DOMAIN_PATTERN_APPLY_SCHEMA = "domain-pattern-apply/v1";
export const DOMAIN_PATTERN_APPLY_ALL_SCHEMA = "domain-pattern-apply-all/v1";
export const DOMAIN_PATTERN_DIFF_SCHEMA = "domain-pattern-diff/v1";
export const DOMAIN_PATTERN_SCAFFOLD_SCHEMA = "domain-pattern-scaffold/v1";
export const DOMAIN_PATTERN_SCAFFOLD_ALL_SCHEMA = "domain-pattern-scaffold-all/v1";
export const DOMAIN_PATTERN_MODULE_COVERAGE_SCHEMA = "domain-pattern-module-coverage/v1";

const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const SEMVER_RE = /^\d+\.\d+\.\d+$/;
export const PATTERN_PIN_RE = /^([a-z0-9][a-z0-9-]*)@(\d+\.\d+\.\d+)$/;

function isObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function nonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

function rel(root, file) {
  return path.relative(root, file).split(path.sep).join("/");
}

function readYaml(file) {
  try {
    return { doc: yaml.load(fs.readFileSync(file, "utf8")), error: null };
  } catch (err) {
    return { doc: null, error: err.message };
  }
}

function readJson(file) {
  try {
    return { doc: JSON.parse(fs.readFileSync(file, "utf8")), error: null };
  } catch (err) {
    return { doc: null, error: err.message };
  }
}

/** Parse a `pattern: <id>@<version>` pin. Returns null when malformed. */
export function parsePatternPin(pin) {
  if (typeof pin !== "string") return null;
  const m = pin.trim().match(PATTERN_PIN_RE);
  return m ? { id: m[1], version: m[2] } : null;
}

export function patternKey(id, version) {
  return `${id}@${version}`;
}

// ── Managed generated file contract ────────────────────────────────────────
// `modules[].kind: generated` files must start with this marker; the future
// generator/writer may only rewrite files whose marker matches the same
// pattern module, never hand-written or scaffold/editable files.

export const GENERATED_MARKER_PREFIX = "@generated-by: domain-pattern";

export function buildGeneratedHeader({ patternId, version, moduleId } = {}) {
  if (!nonEmptyString(patternId) || !SEMVER_RE.test(String(version)) || !nonEmptyString(moduleId)) {
    throw new Error("buildGeneratedHeader: 需要 patternId、x.y.z version 与 moduleId");
  }
  return `// ${GENERATED_MARKER_PREFIX}/${patternId}@${version} module=${moduleId}\n`;
}

export function parseGeneratedMarker(text) {
  if (typeof text !== "string") return null;
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const m = firstLine.match(/^\/\/ @generated-by: domain-pattern\/([a-z0-9][a-z0-9-]*)@(\d+\.\d+\.\d+) module=([A-Za-z0-9._-]+)$/);
  return m ? { patternId: m[1], version: m[2], moduleId: m[3] } : null;
}

/**
 * Write-protection boundary for generated files. Returns allowed/refuse;
 * refuses to overwrite a file without a marker or owned by another module.
 */
export function checkManagedWrite({ existingText = null, patternId, version, moduleId } = {}) {
  const header = buildGeneratedHeader({ patternId, version, moduleId });
  if (existingText === null || existingText === undefined) return { allowed: true, action: "create", header };
  const marker = parseGeneratedMarker(existingText);
  if (!marker) {
    return { allowed: false, action: "refuse", reason: "目标文件不是受管生成文件（首行缺 @generated-by 标记），拒绝覆盖" };
  }
  if (marker.patternId !== patternId || marker.moduleId !== moduleId) {
    return {
      allowed: false,
      action: "refuse",
      reason: `目标文件属于 ${marker.patternId}@${marker.version} module=${marker.moduleId}，与当前写入 ${patternId}@${version} module=${moduleId} 不匹配`,
    };
  }
  return { allowed: true, action: "rewrite", header, previousVersion: marker.version };
}

/** Render a managed generated file text (header + body); throws on bad args. */
export function renderManagedFile({ patternId, version, moduleId, body = "" } = {}) {
  const header = buildGeneratedHeader({ patternId, version, moduleId });
  const text = String(body);
  return header + (text.endsWith("\n") || text === "" ? text : `${text}\n`);
}

function compareSemver(a, b) {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1;
  }
  return 0;
}

function latestVersionsOf(docs, { activeOnly = false } = {}) {
  const latestById = new Map();
  for (const { doc } of docs) {
    if (!isObject(doc) || !nonEmptyString(doc.id) || !SEMVER_RE.test(String(doc.version))) continue;
    if (activeOnly && doc.status !== "active") continue;
    const prev = latestById.get(doc.id);
    if (!prev || compareSemver(doc.version, prev) > 0) latestById.set(doc.id, String(doc.version));
  }
  return latestById;
}

function todayIsoDate() {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

/** Validate one domain-pattern/v1 document; returns a list of issues. */

function validateDeclarativeCheck(check, at, issue) {
  if (!isObject(check)) {
    issue("PATTERN_CHECK_INVALID", at, "verification[].check 必须是对象");
    return;
  }
  if (!PATTERN_CHECK_KINDS.includes(check.kind)) {
    issue("PATTERN_CHECK_KIND_UNKNOWN", `${at}.kind`, `未知 check.kind「${check.kind}」，支持：${PATTERN_CHECK_KINDS.join(" / ")}`);
    return;
  }
  if (check.kind === "keyword-ready") {
    if (!Array.isArray(check.keywords) || check.keywords.length === 0 || check.keywords.some((k) => !nonEmptyString(k))) {
      issue("PATTERN_CHECK_KEYWORDS_INVALID", `${at}.keywords`, "keyword-ready 需要非空字符串数组 keywords");
    }
    if (check.match !== undefined && !["any", "all"].includes(check.match)) {
      issue("PATTERN_CHECK_MATCH_INVALID", `${at}.match`, "match 只能是 any 或 all");
    }
    if (check.title !== undefined && typeof check.title !== "boolean") {
      issue("PATTERN_CHECK_TITLE_INVALID", `${at}.title`, "title 只能是布尔值");
    }
    if (check.requireAcceptance !== undefined && typeof check.requireAcceptance !== "boolean") {
      issue("PATTERN_CHECK_ACCEPTANCE_INVALID", `${at}.requireAcceptance`, "requireAcceptance 只能是布尔值");
    }
    if (check.orKeywords !== undefined && (!Array.isArray(check.orKeywords) || check.orKeywords.length === 0 || check.orKeywords.some((k) => !nonEmptyString(k)))) {
      issue("PATTERN_CHECK_OR_KEYWORDS_INVALID", `${at}.orKeywords`, "orKeywords 必须是非空字符串数组");
    }
  }
  if (check.kind === "ready-acceptance-min") {
    if (!Number.isInteger(check.min) || check.min < 1) {
      issue("PATTERN_CHECK_MIN_INVALID", `${at}.min`, "ready-acceptance-min 需要整数 min ≥ 1");
    }
  }
  if (check.kind === "platform-bindings") {
    if (!Array.isArray(check.required) || check.required.length === 0 || check.required.some((c) => !nonEmptyString(c))) {
      issue("PATTERN_CHECK_PLATFORM_BINDINGS_INVALID", `${at}.required`, "platform-bindings 需要非空字符串数组 required");
    }
  }
  if (check.kind === "orchestration-bindings") {
    if (!Array.isArray(check.required) || check.required.length === 0 || check.required.some((c) => !nonEmptyString(c))) {
      issue("PATTERN_CHECK_ORCHESTRATION_BINDINGS_INVALID", `${at}.required`, "orchestration-bindings 需要非空字符串数组 required");
    }
  }
  if (check.kind === "long-horizon-ready") {
    if (!Array.isArray(check.keywords) || check.keywords.length === 0 || check.keywords.some((k) => !nonEmptyString(k))) {
      issue("PATTERN_CHECK_KEYWORDS_INVALID", `${at}.keywords`, "long-horizon-ready 需要非空字符串数组 keywords");
    }
    if (check.min !== undefined && (!Number.isInteger(check.min) || check.min < 1)) {
      issue("PATTERN_CHECK_MIN_INVALID", `${at}.min`, "long-horizon-ready 需要整数 min ≥ 1");
    }
  }
  if (check.kind === "verification-bindings-coverage" && check.min !== undefined && (!Number.isInteger(check.min) || check.min < 1)) {
    issue("PATTERN_CHECK_MIN_INVALID", `${at}.min`, "verification-bindings-coverage 需要整数 min ≥ 1");
  }
}

export function validatePatternDoc(doc, { file = "pattern" } = {}) {
  const errors = [];
  const issue = (code, field, message) => errors.push({ code, file, field, message });
  if (!isObject(doc)) {
    issue("PATTERN_NOT_OBJECT", "", "范式必须是 YAML 映射");
    return errors;
  }
  // YAML parses an unquoted `updated: 2026-12-31` as a Date; accept both forms.
  for (const field of ["schema", "id", "version", "status", "updated", "name", "summary"]) {
    const v = doc[field];
    const ok = field === "updated" ? (nonEmptyString(v) || v instanceof Date) : nonEmptyString(v);
    if (!ok) issue("PATTERN_FIELD_MISSING", field, `缺必填字段「${field}」`);
  }
  if (doc.schema !== undefined && doc.schema !== DOMAIN_PATTERN_SCHEMA) {
    issue("PATTERN_SCHEMA_UNKNOWN", "schema", `schema 必须是 ${DOMAIN_PATTERN_SCHEMA}`);
  }
  if (doc.id !== undefined && !ID_RE.test(String(doc.id))) {
    issue("PATTERN_ID_INVALID", "id", `id「${doc.id}」必须是 kebab-case`);
  }
  if (doc.version !== undefined && !SEMVER_RE.test(String(doc.version))) {
    issue("PATTERN_VERSION_INVALID", "version", `version「${doc.version}」必须是 x.y.z`);
  }
  if (doc.status !== undefined && !PATTERN_STATUSES.includes(doc.status)) {
    issue("PATTERN_STATUS_INVALID", "status", `status 必须是 ${PATTERN_STATUSES.join(" / ")}`);
  }
  if (!Array.isArray(doc.changelog) || doc.changelog.length === 0) {
    issue("PATTERN_CHANGELOG_MISSING", "changelog", "「changelog」必须是非空数组，记录每个版本的变更");
  } else {
    doc.changelog.forEach((entry, i) => {
      const at = `changelog[${i}]`;
      if (!isObject(entry) || !nonEmptyString(entry.version) || !nonEmptyString(entry.note) || !(nonEmptyString(entry.date) || entry.date instanceof Date)) {
        issue("PATTERN_CHANGELOG_INVALID", at, "每条 changelog 必须有 version / date / note");
      }
    });
    if (nonEmptyString(doc.version) && isObject(doc.changelog[0]) && doc.changelog[0].version !== doc.version) {
      issue("PATTERN_CHANGELOG_VERSION_MISMATCH", "changelog[0].version", `最新 changelog 版本「${doc.changelog[0].version}」应等于顶层 version「${doc.version}」`);
    }
  }
  for (const field of ["applies_when", "blueprint_requires", "verification"]) {
    const v = doc[field];
    if (!Array.isArray(v) || v.length === 0) {
      issue("PATTERN_LIST_EMPTY", field, `「${field}」必须是非空数组`);
      continue;
    }
    if (field === "verification") {
      const seen = new Set();
      v.forEach((item, i) => {
        if (!isObject(item) || !nonEmptyString(item.id) || !nonEmptyString(item.gate)) {
          issue("PATTERN_GATE_INVALID", `verification[${i}]`, "每条验收门必须有 id 与 gate");
          return;
        }
        if (seen.has(item.id)) issue("PATTERN_GATE_ID_DUPLICATE", `verification[${i}].id`, `验收门 id「${item.id}」重复`);
        else seen.add(item.id);
        if (item.check !== undefined) validateDeclarativeCheck(item.check, `verification[${i}].check`, issue);
      });
    } else {
      v.forEach((item, i) => {
        if (!nonEmptyString(item)) issue("PATTERN_LIST_ITEM", `${field}[${i}]`, "列表项必须是非空字符串");
      });
    }
  }
  const declaredCapabilities = new Set();
  const requirePlatformBindings = SEMVER_RE.test(String(doc.version)) && compareSemver(doc.version, "0.3.0") >= 0;
  if (requirePlatformBindings && !isObject(doc.platform_bindings)) {
    issue("PATTERN_PLATFORM_BINDINGS_MISSING", "platform_bindings", "0.3.0 及以上范式必须声明 platform_bindings 平台能力绑定");
  }
  if (doc.platform_bindings !== undefined) {
    const pb = doc.platform_bindings;
    if (!isObject(pb)) {
      issue("PATTERN_PLATFORM_BINDINGS_INVALID", "platform_bindings", "platform_bindings 必须是对象");
    } else {
      if (pb.schema !== undefined && pb.schema !== "platform-bindings/v1") {
        issue("PATTERN_PLATFORM_BINDINGS_SCHEMA", "platform_bindings.schema", "platform_bindings.schema 必须是 platform-bindings/v1");
      }
      if (!Array.isArray(pb.required) || pb.required.length === 0) {
        issue("PATTERN_PLATFORM_BINDINGS_REQUIRED", "platform_bindings.required", "platform_bindings.required 必须是非空数组");
      } else {
        const seenCap = new Set();
        pb.required.forEach((b, i) => {
          const at = `platform_bindings.required[${i}]`;
          if (!isObject(b) || !nonEmptyString(b.capability) || !nonEmptyString(b.purpose)) {
            issue("PATTERN_PLATFORM_BINDINGS_ITEM", at, "required 条目必须有 capability 与 purpose");
            return;
          }
          if (seenCap.has(b.capability)) issue("PATTERN_PLATFORM_BINDINGS_DUPLICATE", `${at}.capability`, `能力「${b.capability}」重复`);
          else seenCap.add(b.capability);
          declaredCapabilities.add(b.capability);
        });
      }
      if (pb.conditional !== undefined) {
        if (!Array.isArray(pb.conditional)) {
          issue("PATTERN_PLATFORM_BINDINGS_CONDITIONAL", "platform_bindings.conditional", "conditional 必须是数组");
        } else {
          pb.conditional.forEach((b, i) => {
            const at = `platform_bindings.conditional[${i}]`;
            if (!isObject(b) || !nonEmptyString(b.capability) || !nonEmptyString(b.when) || !nonEmptyString(b.purpose)) {
              issue("PATTERN_PLATFORM_BINDINGS_CONDITIONAL_ITEM", at, "conditional 条目必须有 capability / when / purpose");
              return;
            }
            if (declaredCapabilities.has(b.capability)) {
              issue("PATTERN_PLATFORM_BINDINGS_DUPLICATE", `${at}.capability`, `能力「${b.capability}」在 required/conditional 中重复`);
            } else {
              declaredCapabilities.add(b.capability);
            }
          });
        }
      }
      if (!Array.isArray(pb.forbidden_reimplementations) || pb.forbidden_reimplementations.length === 0 || pb.forbidden_reimplementations.some((x) => !nonEmptyString(x))) {
        issue("PATTERN_PLATFORM_BINDINGS_FORBIDDEN", "platform_bindings.forbidden_reimplementations", "forbidden_reimplementations 必须是非空字符串数组");
      }
    }
  }
  if (!Array.isArray(doc.modules) || doc.modules.length === 0) {
    issue("PATTERN_MODULES_EMPTY", "modules", "「modules」必须是非空数组");
  } else {
    const moduleIds = new Set();
    doc.modules.forEach((m, i) => {
      const at = `modules[${i}]`;
      if (!isObject(m)) {
        issue("PATTERN_MODULE_INVALID", at, "module 必须是对象");
        return;
      }
      if (!nonEmptyString(m.id)) issue("PATTERN_MODULE_ID", `${at}.id`, "module 缺 id");
      else if (moduleIds.has(m.id)) issue("PATTERN_MODULE_ID_DUPLICATE", `${at}.id`, `module id「${m.id}」重复`);
      else moduleIds.add(m.id);
      if (!nonEmptyString(m.responsibility)) issue("PATTERN_MODULE_RESPONSIBILITY", `${at}.responsibility`, "module 缺 responsibility");
      if (!MODULE_KINDS.includes(m.kind)) issue("PATTERN_MODULE_KIND", `${at}.kind`, `module.kind 必须是 ${MODULE_KINDS.join(" / ")}`);
      if (m.uses !== undefined) {
        if (!Array.isArray(m.uses) || m.uses.length === 0 || m.uses.some((u) => !nonEmptyString(u))) {
          issue("PATTERN_MODULE_USES_INVALID", `${at}.uses`, "module.uses 必须是非空字符串数组");
        } else if (declaredCapabilities.size > 0) {
          const unknown = m.uses.filter((u) => !declaredCapabilities.has(u));
          if (unknown.length > 0) issue("PATTERN_MODULE_USES_UNKNOWN", `${at}.uses`, `引用了未在 platform_bindings 声明的平台能力：${unknown.join(", ")}`);
        }
      }
    });
  }
  if (!isObject(doc.frontend) || !Array.isArray(doc.frontend.pages) || doc.frontend.pages.length === 0) {
    issue("PATTERN_FRONTEND_INVALID", "frontend", "frontend 必须含非空 pages");
  } else {
    if (!Array.isArray(doc.frontend.principles) || doc.frontend.principles.length === 0) {
      issue("PATTERN_FRONTEND_PRINCIPLES", "frontend.principles", "frontend.principles 必须是非空数组");
    }
    if (!nonEmptyString(doc.frontend.i18n)) {
      issue("PATTERN_FRONTEND_I18N", "frontend.i18n", "frontend.i18n 必须写明多语言约定");
    }
  }
  if (!isObject(doc.abilities) || !Array.isArray(doc.abilities.domains) || doc.abilities.domains.length === 0) {
    issue("PATTERN_ABILITIES_INVALID", "abilities", "abilities 必须含非空 domains");
  } else {
    for (const field of ["contract_fields", "gates", "permissions"]) {
      const v = doc.abilities[field];
      if (!Array.isArray(v) || v.length === 0) {
        issue("PATTERN_ABILITIES_FIELD", `abilities.${field}`, `abilities.${field} 必须是非空数组`);
      }
    }
  }
  if (!Array.isArray(doc.data_integration) || doc.data_integration.length === 0) {
    issue("PATTERN_DATA_INTEGRATION_INVALID", "data_integration", "data_integration 必须是非空数组");
  }
  if (!Array.isArray(doc.patrol) || doc.patrol.length === 0) {
    issue("PATTERN_PATROL_INVALID", "patrol", "patrol 必须是非空数组");
  }
  if (doc.migrations !== undefined) {
    if (!Array.isArray(doc.migrations)) {
      issue("PATTERN_MIGRATIONS_INVALID", "migrations", "migrations 必须是数组");
    } else {
      doc.migrations.forEach((m, i) => {
        const at = `migrations[${i}]`;
        if (!isObject(m) || !nonEmptyString(m.to)) {
          issue("PATTERN_MIGRATION_INVALID", at, "每条 migration 必须是对象且含非空 to（版本迁移用 from/to/steps，跨范式迁移用 to/rule）");
          return;
        }
        if (m.from !== undefined) {
          if (!SEMVER_RE.test(String(m.from)) || !SEMVER_RE.test(String(m.to))) {
            issue("PATTERN_MIGRATION_INVALID", at, "版本迁移的 from/to 必须是 x.y.z");
          } else if (compareSemver(m.from, m.to) >= 0) {
            issue("PATTERN_MIGRATION_INVALID", at, `migration 要求 from < to（收到 ${m.from} → ${m.to}）`);
          }
          if (!Array.isArray(m.steps) || m.steps.length === 0 || m.steps.some((step) => !nonEmptyString(step))) {
            issue("PATTERN_MIGRATION_INVALID", `${at}.steps`, "版本迁移必须有非空 steps 字符串数组");
          }
        } else if (m.steps !== undefined) {
          if (!Array.isArray(m.steps) || m.steps.length === 0 || m.steps.some((step) => !nonEmptyString(step))) {
            issue("PATTERN_MIGRATION_INVALID", `${at}.steps`, "migration.steps 必须是非空字符串数组");
          }
        } else if (!nonEmptyString(m.rule)) {
          issue("PATTERN_MIGRATION_INVALID", at, "非版本迁移需要非空 rule 或 steps");
        }
        for (const field of ["note", "rule"]) {
          if (m[field] !== undefined && !nonEmptyString(m[field])) {
            issue("PATTERN_MIGRATION_INVALID", `${at}.${field}`, `migration.${field} 必须是非空字符串`);
          }
        }
      });
    }
  }
  return errors;
}

/** Load docs/domain-patterns/patterns/*.yaml. */
export function loadPatternDocs({ root = process.cwd() } = {}) {
  const dir = path.join(root, PATTERN_DIR, "patterns");
  const out = { docs: [], errors: [] };
  if (!fs.existsSync(dir)) {
    out.errors.push({ code: "PATTERN_DIR_MISSING", file: rel(root, dir), message: "patterns 目录不存在" });
    return out;
  }
  for (const name of fs.readdirSync(dir).sort()) {
    if (!/\.ya?ml$/.test(name)) continue;
    const file = path.join(dir, name);
    const { doc, error } = readYaml(file);
    if (error) {
      out.errors.push({ code: "PATTERN_YAML_INVALID", file: rel(root, file), message: error });
      continue;
    }
    out.docs.push({ file: rel(root, file), doc });
  }
  return out;
}

/** Load the domain → pattern map (docs/domain-patterns/domain-pattern-map.yaml). */
export function loadPatternMap({ root = process.cwd() } = {}) {
  const file = path.join(root, PATTERN_DIR, "domain-pattern-map.yaml");
  if (!fs.existsSync(file)) {
    return { map: null, error: { code: "MAP_MISSING", file: rel(root, file), message: "对照表不存在" } };
  }
  const { doc, error } = readYaml(file);
  if (error) return { map: null, error: { code: "MAP_YAML_INVALID", file: rel(root, file), message: error } };
  if (!isObject(doc) || doc.schema !== DOMAIN_PATTERN_MAP_SCHEMA || !isObject(doc.domains)) {
    return { map: null, error: { code: "MAP_SCHEMA_INVALID", file: rel(root, file), message: `对照表必须是 ${DOMAIN_PATTERN_MAP_SCHEMA} 且含 domains 映射` } };
  }
  return { map: doc, error: null };
}

function loadDomainCatalog({ root }) {
  const file = path.join(root, "web/public/domains.json");
  const { doc, error } = readJson(file);
  if (error || !isObject(doc) || !Array.isArray(doc.domains)) {
    return { entries: new Map(), error: error || "web/public/domains.json 缺 domains 数组" };
  }
  const entries = new Map();
  for (const entry of doc.domains) {
    if (isObject(entry) && nonEmptyString(entry.id)) entries.set(entry.id, entry);
  }
  return { entries, error: null };
}

function blueprintPath(root, domain) {
  return path.join(root, "product-blueprints", `${domain}.yaml`);
}

function solutionInstancePath(root, domain) {
  return path.join(root, "objects/instances", `${domain}-solution`, "instance.json");
}

/**
 * Resolve a domain's capability-solution instance. The canonical directory is
 * objects/instances/<domain>-solution, but some domains keep their instance
 * under a historical id (e.g. serious-text → legal-solution-abilities), so fall
 * back to scanning instance.domain when the canonical path is absent.
 */
export function findSolutionInstance(root, domain) {
  const dir = path.join(root, "objects/instances");
  const preferred = solutionInstancePath(root, domain);
  const matches = [];
  if (fs.existsSync(dir)) {
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name, "instance.json");
      if (!fs.existsSync(file)) continue;
      const { doc, error } = readJson(file);
      if (error || !isObject(doc)) continue;
      if (doc.kind !== "capability-solution" || doc.domain !== domain) continue;
      matches.push({ file, doc });
    }
  }
  const exact = matches.find((m) => path.resolve(m.file) === path.resolve(preferred));
  if (exact) return exact;
  if (matches.length > 0) return matches[0];
  return null;
}

function isValidIsoDate(v) {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
}

function domainItemExemptions(map, domain) {
  const row = isObject(map?.domains) && isObject(map.domains[domain]) ? map.domains[domain] : null;
  return Array.isArray(row?.exemptions) ? row.exemptions : [];
}

/** Well-formed, unexpired item exemptions for one domain (used by verify). */
function activeItemExemptions(map, domain) {
  const today = todayIsoDate();
  return domainItemExemptions(map, domain).filter(
    (e) =>
      isObject(e) &&
      nonEmptyString(e.item) &&
      nonEmptyString(e.reason) &&
      nonEmptyString(e.owner) &&
      isValidIsoDate(e.expiresAt) &&
      e.expiresAt >= today,
  );
}

/**
 * Gate: validate every pattern doc, the map, its coverage of domains.json, and
 * every blueprint `pattern:` pin (missing pins are warnings; mismatched pins
 * are errors).
 */
export function validateDomainPatterns({ root = process.cwd() } = {}) {
  const errors = [];
  const warnings = [];
  const pushErr = (code, file, message) => errors.push({ code, file, message });
  const pushWarn = (code, file, message) => warnings.push({ code, file, message });

  const { docs, errors: loadErrors } = loadPatternDocs({ root });
  errors.push(...loadErrors);

  const byKey = new Map();
  for (const { file, doc } of docs) {
    const docErrors = validatePatternDoc(doc, { file });
    errors.push(...docErrors);
    if (docErrors.length > 0 || !isObject(doc)) continue;
    const key = patternKey(doc.id, doc.version);
    if (byKey.has(key)) pushErr("PATTERN_DUPLICATE", file, `重复的范式版本 ${key}`);
    else byKey.set(key, doc);
  }

  const capabilityRegistry = validatePlatformCapabilities({ root });
  errors.push(...capabilityRegistry.errors);
  if (capabilityRegistry.ok) {
    const registeredCapabilities = new Set(capabilityRegistry.capabilityIds || []);
    for (const { file, doc } of docs) {
      if (!isObject(doc) || !isObject(doc.platform_bindings)) continue;
      const bindings = [
        ...(Array.isArray(doc.platform_bindings.required) ? doc.platform_bindings.required : []),
        ...(Array.isArray(doc.platform_bindings.conditional) ? doc.platform_bindings.conditional : []),
      ];
      const reported = new Set();
      for (const binding of bindings) {
        const cap = isObject(binding) ? binding.capability : null;
        if (nonEmptyString(cap) && !registeredCapabilities.has(cap) && !reported.has(cap)) {
          reported.add(cap);
          pushErr("PATTERN_PLATFORM_CAPABILITY_UNKNOWN", file, `范式 ${doc.id}@${doc.version} 引用了未在平台能力注册表登记的能力「${cap}」`);
        }
      }
    }
  }

  const { map, error: mapError } = loadPatternMap({ root });
  if (mapError) errors.push(mapError);

  const latestById = latestVersionsOf(docs, { activeOnly: true });

  const catalog = loadDomainCatalog({ root });
  if (catalog.error) errors.push({ code: "DOMAIN_CATALOG_INVALID", file: "web/public/domains.json", message: catalog.error });

  const pinned = [];
  const unpinned = [];
  const behind = [];
  const exempt = [];
  if (map) {
    const mapIds = new Set(Object.keys(map.domains));
    if (!catalog.error) {
      for (const id of catalog.entries.keys()) {
        if (!mapIds.has(id)) pushErr("MAP_DOMAIN_MISSING", rel(root, path.join(root, PATTERN_DIR, "domain-pattern-map.yaml")), `domain「${id}」不在对照表里`);
      }
      for (const id of mapIds) {
        if (!catalog.entries.has(id)) pushErr("MAP_DOMAIN_UNKNOWN", rel(root, path.join(root, PATTERN_DIR, "domain-pattern-map.yaml")), `对照表中的「${id}」不在 domains.json`);
      }
    }
    for (const [domain, row] of Object.entries(map.domains)) {
      const mapPin = isObject(row) ? row.pattern : null;
      const parsed = parsePatternPin(mapPin);
      if (!parsed) {
        pushErr("MAP_PATTERN_INVALID", rel(root, path.join(root, PATTERN_DIR, "domain-pattern-map.yaml")), `${domain}: pattern「${mapPin}」不是 <id>@<version>`);
        continue;
      }
      if (!byKey.has(patternKey(parsed.id, parsed.version))) {
        pushErr("MAP_PATTERN_UNKNOWN", rel(root, path.join(root, PATTERN_DIR, "domain-pattern-map.yaml")), `${domain}: 范式 ${mapPin} 不在 patterns/ 中`);
      }
      const mapFile = rel(root, path.join(root, PATTERN_DIR, "domain-pattern-map.yaml"));
      if (row?.exemptions !== undefined) {
        if (!Array.isArray(row.exemptions)) {
          pushErr("MAP_ITEM_EXEMPTIONS_INVALID", mapFile, `${domain}: exemptions 必须是数组`);
        } else {
          const patternDoc = byKey.get(patternKey(parsed.id, parsed.version)) || null;
          const knownItems = new Set([
            ...(Array.isArray(patternDoc?.verification) ? patternDoc.verification.map((g) => g?.id) : []),
            ...(Array.isArray(patternDoc?.modules) ? patternDoc.modules.map((m) => m?.id) : []),
          ]);
          const seenItems = new Set();
          for (const [i, ex] of row.exemptions.entries()) {
            if (!isObject(ex) || !nonEmptyString(ex.item) || !nonEmptyString(ex.reason) || !nonEmptyString(ex.owner) || !nonEmptyString(ex.expiresAt)) {
              pushErr("MAP_ITEM_EXEMPTION_INVALID", mapFile, `${domain}: exemptions[${i}] 需要 item / reason / owner / expiresAt`);
              continue;
            }
            if (seenItems.has(ex.item)) pushErr("MAP_ITEM_EXEMPTION_DUPLICATE", mapFile, `${domain}: exemptions 中 item「${ex.item}」重复`);
            else seenItems.add(ex.item);
            if (!isValidIsoDate(ex.expiresAt) || ex.expiresAt < todayIsoDate()) {
              pushErr("MAP_ITEM_EXEMPTION_EXPIRED", mapFile, `${domain}: item「${ex.item}」豁免已过期（${ex.expiresAt}），请补证据或续期说明`);
            }
            if (knownItems.size > 0 && !knownItems.has(ex.item)) {
              pushWarn("MAP_ITEM_EXEMPTION_UNKNOWN", mapFile, `${domain}: item「${ex.item}」不在范式 ${mapPin} 的 verification/modules 中`);
            }
          }
        }
      }
      const exemption = isObject(row?.exempt) ? row.exempt : null;
      if (exemption) {
        if (!nonEmptyString(exemption.reason) || !nonEmptyString(exemption.owner) || !nonEmptyString(exemption.expiresAt)) {
          pushErr("MAP_EXEMPTION_INVALID", mapFile, `${domain}: exempt 需要 reason / owner / expiresAt`);
          continue;
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(exemption.expiresAt) || exemption.expiresAt < todayIsoDate()) {
          pushErr("MAP_EXEMPTION_EXPIRED", mapFile, `${domain}: exempt 已过期（${exemption.expiresAt}），请补蓝图 pin 或续期说明`);
          continue;
        }
        exempt.push(domain);
        continue;
      }
      const bpFile = blueprintPath(root, domain);
      if (!fs.existsSync(bpFile)) {
        unpinned.push(domain);
        pushWarn("BLUEPRINT_MISSING", rel(root, bpFile), `${domain}: 蓝图不存在，无法校验 pattern pin`);
        continue;
      }
      const { doc, error } = readYaml(bpFile);
      if (error || !isObject(doc)) {
        pushErr("BLUEPRINT_YAML_INVALID", rel(root, bpFile), `${domain}: 蓝图无法解析: ${error}`);
        continue;
      }
      if (doc.pattern === undefined) {
        unpinned.push(domain);
        pushWarn("BLUEPRINT_PATTERN_MISSING", rel(root, bpFile), `${domain}: 蓝图未声明 pattern（对照表建议 ${mapPin}）`);
        continue;
      }
      const bpParsed = parsePatternPin(doc.pattern);
      if (!bpParsed) {
        pushErr("BLUEPRINT_PATTERN_INVALID", rel(root, bpFile), `${domain}: pattern「${doc.pattern}」不是 <id>@<version>`);
        continue;
      }
      if (!byKey.has(patternKey(bpParsed.id, bpParsed.version))) {
        pushErr("BLUEPRINT_PATTERN_UNKNOWN", rel(root, bpFile), `${domain}: 范式 ${doc.pattern} 不在 patterns/ 中`);
        continue;
      }
      if (doc.pattern !== mapPin) {
        pushErr("BLUEPRINT_PATTERN_DRIFT", rel(root, bpFile), `${domain}: 蓝图 pin「${doc.pattern}」与对照表「${mapPin}」不一致`);
        continue;
      }
      pinned.push(domain);
      if (byKey.get(patternKey(bpParsed.id, bpParsed.version))?.status === "deprecated") {
        pushWarn("BLUEPRINT_PATTERN_DEPRECATED", rel(root, bpFile), `${domain}: pin ${doc.pattern} 指向 deprecated 版本`);
      }
      if (byKey.get(patternKey(bpParsed.id, bpParsed.version))?.status === "draft") {
        pushWarn("BLUEPRINT_PATTERN_DRAFT", rel(root, bpFile), `${domain}: pin ${doc.pattern} 指向 draft 试点版本（迁移验收后可提升为 active）`);
      }
      const latest = latestById.get(bpParsed.id);
      if (latest && compareSemver(bpParsed.version, latest) < 0) {
        behind.push(domain);
        pushWarn("BLUEPRINT_PATTERN_OUTDATED", rel(root, bpFile), `${domain}: pin ${doc.pattern} 落后于最新 ${bpParsed.id}@${latest}`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    counts: {
      patterns: new Set([...byKey.keys()].map((k) => k.split("@")[0])).size,
      versions: byKey.size,
      capabilities: capabilityRegistry.counts.capabilities,
      capabilityImplementations: capabilityRegistry.counts.implementations,
      domains: map ? Object.keys(map.domains).length : 0,
      pinned: pinned.length,
      unpinned: unpinned.length,
      behind: behind.length,
      exempt: exempt.length,
    },
    pinned,
    unpinned,
    behind,
    exempt,
    patterns: [...byKey.keys()],
  };
}

/**
 * Version-lag patrol: domains whose blueprint pin is behind the newest
 * available version of the same pattern id.
 */
export function collectPatternLag({ root = process.cwd() } = {}) {
  const { docs } = loadPatternDocs({ root });
  const latestById = latestVersionsOf(docs, { activeOnly: true });
  const { map } = loadPatternMap({ root });
  const lag = [];
  if (!map) return lag;
  for (const domain of Object.keys(map.domains).sort()) {
    if (isObject(map.domains[domain]?.exempt)) continue;
    const bpFile = blueprintPath(root, domain);
    if (!fs.existsSync(bpFile)) continue;
    const { doc } = readYaml(bpFile);
    if (!isObject(doc) || !nonEmptyString(doc.pattern)) continue;
    const parsed = parsePatternPin(doc.pattern);
    if (!parsed) continue;
    const latest = latestById.get(parsed.id);
    if (!latest || compareSemver(parsed.version, latest) >= 0) continue;
    lag.push({
      domain,
      blueprint: rel(root, bpFile),
      pin: doc.pattern,
      patternId: parsed.id,
      currentVersion: parsed.version,
      latestVersion: latest,
      latestPin: `${parsed.id}@${latest}`,
    });
  }
  return lag;
}

// ── Pilot gate evaluators ───────────────────────────────────────────────────

function storyText(story) {
  const list = [story?.title, story?.i_want, story?.so_that];
  for (const a of Array.isArray(story?.acceptance) ? story.acceptance : []) {
    list.push(a?.given, a?.when, a?.then);
  }
  return list.filter((v) => typeof v === "string").join(" ");
}

function storiesOf(blueprint) {
  return Array.isArray(blueprint?.user_stories) ? blueprint.user_stories.filter(isObject) : [];
}

function readyStories(blueprint) {
  return storiesOf(blueprint).filter((s) => s.status === "ready" || s.status === "verified");
}

function hasCompleteAcceptance(story) {
  const acc = Array.isArray(story?.acceptance) ? story.acceptance : [];
  return acc.length > 0 && acc.every((a) => isObject(a) && nonEmptyString(a.given) && nonEmptyString(a.when) && nonEmptyString(a.then));
}

function freshnessGate(domainEntry) {
  const lastVerified = domainEntry?.status?.last_verified;
  const checkedAt = domainEntry?.evidence?.checked_at;
  if (nonEmptyString(lastVerified) && nonEmptyString(checkedAt)) {
    return { status: "pass", detail: `last_verified=${lastVerified}，checked_at=${checkedAt}` };
  }
  return { status: "gap", detail: "domains.json 条目缺 status.last_verified 或 evidence.checked_at" };
}

function evaluateRetrievalCatalogGate(id, { blueprint, domainEntry }) {
  const ready = readyStories(blueprint);
  const all = storiesOf(blueprint);
  switch (id) {
    case "sample-queries": {
      const hit = ready.find((s) => /检索|查询|查/.test(storyText(s)) && Array.isArray(s.acceptance) && s.acceptance.length > 0);
      return hit
        ? { status: "pass", detail: `ready 样例故事：${hit.id}` }
        : { status: "gap", detail: "缺 status=ready/verified 且带验收的检索样例故事" };
    }
    case "provenance": {
      const hit = ready.find((s) => /来源|出处|许可|provenance/i.test(storyText(s)));
      return hit
        ? { status: "pass", detail: `来源/许可口径落在 ready 故事：${hit.id}` }
        : { status: "gap", detail: "ready 故事里没有来源/许可/出处口径" };
    }
    case "empty-vs-error": {
      const re = (s) => /空结果/.test(storyText(s)) && /(故障|不可用|通道)/.test(storyText(s));
      const hit = ready.find(re);
      if (hit) return { status: "pass", detail: `空结果与通道故障区分落在 ready 故事：${hit.id}` };
      const draft = all.find((s) => re(s) && s.status !== "ready" && s.status !== "verified");
      return draft
        ? { status: "gap", detail: `仅 draft 故事覆盖（${draft.id}），缺 ready/verified 回执` }
        : { status: "gap", detail: "没有故事覆盖空结果与通道故障的区分" };
    }
    case "freshness":
      return freshnessGate(domainEntry);
    default:
      return { status: "pending", detail: `未定义评估器：${id}` };
  }
}

function evaluateAnalysisWorkbenchGate(id, { blueprint, instance, domainEntry }) {
  const ready = readyStories(blueprint);
  switch (id) {
    case "reproducible-sample": {
      const samples = ready.filter(hasCompleteAcceptance);
      return samples.length >= 2
        ? { status: "pass", detail: `${samples.length} 条 ready 样例故事带完整 Given/When/Then` }
        : { status: "gap", detail: `仅 ${samples.length} 条 ready 样例故事带完整验收，需要 ≥ 2` };
    }
    case "evidence-chain": {
      const bad = ready.filter((s) => !hasCompleteAcceptance(s));
      if (ready.length > 0 && bad.length === 0) {
        return { status: "pass", detail: `${ready.length} 条 ready 故事的验收链完整` };
      }
      return { status: "gap", detail: `ready 故事缺完整验收：${bad.map((s) => s.id).join(", ") || "无 ready 故事"}` };
    }
    case "calibration": {
      const hit = ready.find((s) => /校准|基准|回测|backtest|calibrat/i.test(storyText(s)) || /校准|基准|回测|backtest|calibrat/i.test(String(s?.title ?? "")));
      if (hit) return { status: "pass", detail: `校准/基准口径落在 ready 故事：${hit.id}` };
      const gapMention = (Array.isArray(instance?.blocks?.gaps) ? instance.blocks.gaps : []).some((g) => /校准|基准|回测|backtest/i.test(String(g)));
      return { status: "gap", detail: gapMention ? "instance gaps 已明示缺校准/回测证据" : "缺基准/校准证据" };
    }
    case "freshness":
      return freshnessGate(domainEntry);
    default:
      return { status: "pending", detail: `未定义评估器：${id}` };
  }
}


function evaluateDeclarativeCheck(check, { blueprint, domainEntry, moduleImplementations, domain, root }) {
  const ready = readyStories(blueprint);
  const all = storiesOf(blueprint);
  switch (check.kind) {
    case "keyword-ready": {
      const keywords = Array.isArray(check.keywords) ? check.keywords.map(String) : [];
      const orKeywords = Array.isArray(check.orKeywords) ? check.orKeywords.map(String) : [];
      const hay = (s) => `${check.title === false ? "" : String(s?.title ?? "")} ${storyText(s)}`;
      const hitFn = (s) => {
        if (check.requireAcceptance === true && !(Array.isArray(s?.acceptance) && s.acceptance.length > 0)) return false;
        const text = hay(s);
        const base = check.match === "all" ? keywords.every((k) => text.includes(k)) : keywords.some((k) => text.includes(k));
        return base && (orKeywords.length === 0 || orKeywords.some((k) => text.includes(k)));
      };
      const hit = ready.find(hitFn);
      if (hit) return { status: "pass", detail: `${check.passLabel || "关键词验收门通过"}：${hit.id}` };
      const draft = all.find((s) => s.status !== "ready" && s.status !== "verified" && hitFn(s));
      return draft
        ? { status: "gap", detail: `仅 draft 故事覆盖（${draft.id}），缺 ready/verified 回执` }
        : { status: "gap", detail: check.gapLabel || "缺满足关键词条件的 ready 故事" };
    }
    case "freshness":
      return freshnessGate(domainEntry);
    case "ready-acceptance-min": {
      const min = Number.isInteger(check.min) ? check.min : 2;
      const samples = ready.filter(hasCompleteAcceptance);
      return samples.length >= min
        ? { status: "pass", detail: `${samples.length} 条 ready 样例故事带完整 Given/When/Then（min=${min}）` }
        : { status: "gap", detail: `仅 ${samples.length} 条 ready 样例故事带完整验收，需要 ≥ ${min}` };
    }
    case "ready-acceptance-complete": {
      const bad = ready.filter((s) => !hasCompleteAcceptance(s));
      if (ready.length > 0 && bad.length === 0) return { status: "pass", detail: `${ready.length} 条 ready 故事的验收链完整` };
      return { status: "gap", detail: `ready 故事缺完整验收：${bad.map((s) => s.id).join(", ") || "无 ready 故事"}` };
    }
    case "domain-entry-reachable": {
      const url = domainEntry?.entry?.url;
      const faces = Array.isArray(domainEntry?.faces) ? domainEntry.faces.length : 0;
      const verified = nonEmptyString(domainEntry?.status?.last_verified) || domainEntry?.evidence?.public_ok === true;
      if (nonEmptyString(url) && (faces > 0 || verified)) {
        return { status: "pass", detail: `入口 ${url}；faces=${faces}，last_verified=${domainEntry?.status?.last_verified ?? "无"}` };
      }
      return { status: "gap", detail: "domains.json 缺 entry.url 或可达性/核验记录" };
    }
    case "surface-copy-fact": {
      const hasDistinct = nonEmptyString(domainEntry?.distinct) || nonEmptyString(domainEntry?.dossier?.distinct);
      const hasScope = Array.isArray(blueprint?.out_of_scope) && blueprint.out_of_scope.length > 0;
      if (hasDistinct && hasScope) return { status: "pass", detail: "domains.json 口径（distinct）与蓝图 out_of_scope 字段齐备" };
      return { status: "gap", detail: `口径字段检查：distinct=${hasDistinct}，out_of_scope=${hasScope}` };
    }
    case "platform-bindings": {
      const required = Array.isArray(check.required) ? check.required.map(String).filter(Boolean) : [];
      if (required.length === 0) return { status: "pending", detail: "platform-bindings 检查未声明 required 能力" };
      const bound = new Map();
      for (const [moduleId, evaluation] of moduleImplementations || []) {
        if (evaluation?.state !== "implemented") continue;
        const bindings = Array.isArray(evaluation.doc?.platform_bindings) ? evaluation.doc.platform_bindings : [];
        for (const binding of bindings) {
          if (isObject(binding) && nonEmptyString(binding.capability) && !bound.has(binding.capability)) {
            bound.set(binding.capability, moduleId);
          }
        }
      }
      const missing = required.filter((cap) => !bound.has(cap));
      if (missing.length === 0) {
        if (required.includes("ability-composition")) {
          const real = evaluateAbilityCompositionGate(root || process.cwd());
          if (real.status !== "pass") return real;
          const summary = required.map((cap) => `${cap}@${bound.get(cap)}`).join(", ");
          return { status: "pass", detail: `${check.passLabel || "平台能力绑定齐备"}：${summary}；${real.detail}` };
        }
        const summary = required.map((cap) => `${cap}@${bound.get(cap)}`).join(", ");
        return { status: "pass", detail: `${check.passLabel || "平台能力绑定齐备"}：${summary}` };
      }
      return { status: "gap", detail: `${check.gapLabel || "缺平台能力绑定"}：${missing.join(", ")}` };
    }
    case "orchestration-bindings": {
      const required = Array.isArray(check.required) ? check.required.map(String).filter(Boolean) : [];
      if (required.length === 0) return { status: "pending", detail: "orchestration-bindings 检查未声明 required 能力" };
      const bound = new Map();
      for (const [moduleId, evaluation] of moduleImplementations || []) {
        if (evaluation?.state !== "implemented") continue;
        for (const binding of Array.isArray(evaluation.doc?.platform_bindings) ? evaluation.doc.platform_bindings : []) {
          if (isObject(binding) && nonEmptyString(binding.capability) && !bound.has(binding.capability)) bound.set(binding.capability, moduleId);
        }
      }
      const missing = required.filter((cap) => !bound.has(cap));
      if (missing.length === 0) {
        return { status: "pass", detail: `${check.passLabel || "编排能力绑定齐备"}：${required.length} 项` };
      }
      return { status: "gap", detail: `${check.gapLabel || "缺编排能力绑定"}：${missing.join(", ")}` };
    }
    case "long-horizon-ready": {
      const keywords = Array.isArray(check.keywords) ? check.keywords.map(String) : [];
      const min = Number.isInteger(check.min) ? check.min : 3;
      const hay = (s) => `${String(s?.title ?? "")} ${storyText(s)}`;
      const matched = ready.filter((s) => keywords.some((k) => hay(s).includes(k)) && hasCompleteAcceptance(s));
      return matched.length >= min
        ? { status: "pass", detail: `${check.passLabel || "长程编排故事落在 ready 验收面"}：${matched.length}/${min}（${matched.slice(0, 3).map((s) => s.id).join(", ")}）` }
        : { status: "gap", detail: `${check.gapLabel || "缺覆盖长程编排的 ready 故事"}：${matched.length}/${min}` };
    }
    case "verification-bindings-coverage": {
      const min = Number.isInteger(check.min) ? check.min : 2;
      const bindingsFile = path.join(root || process.cwd(), "verification", "bindings", `${domain || "unknown"}.yaml`);
      const fragmentsDir = path.join(root || process.cwd(), "verification", "bindings");
      let count = 0;
      let sources = [];
      if (fs.existsSync(bindingsFile)) {
        const { doc } = readYaml(bindingsFile);
        const list = Array.isArray(doc?.bindings) ? doc.bindings : Array.isArray(doc) ? doc : [];
        count += list.length;
        sources.push(path.basename(bindingsFile));
      }
      if (fs.existsSync(fragmentsDir)) {
        for (const name of fs.readdirSync(fragmentsDir).sort()) {
          if (!name.endsWith(".yaml") || name === `${domain}.yaml` || !name.includes(domain || " ")) continue;
          const { doc } = readYaml(path.join(fragmentsDir, name));
          const list = Array.isArray(doc?.bindings) ? doc.bindings : Array.isArray(doc) ? doc : [];
          if (list.length > 0) { count += list.length; sources.push(name); }
        }
      }
      // The canonical bindings may also live in the root verification.yaml manifest.
      if (count === 0 && domain) {
        const manifest = readYaml(path.join(root || process.cwd(), "verification", "verification.yaml")).doc;
        const all = Array.isArray(manifest?.bindings) ? manifest.bindings : [];
        count = all.filter((b) => isObject(b) && String(b.blueprint || "").includes(domain)).length;
        if (count > 0) sources.push("verification/verification.yaml");
      }
      return count >= min
        ? { status: "pass", detail: `${check.passLabel || "验证绑定覆盖 ready 故事场景"}：${count} 条（${sources.join(", ")}）` }
        : { status: "gap", detail: `${check.gapLabel || "缺场景级 verification/bindings 绑定"}：${count}/${min}` };
    }
    case "solution-instance-healthy": {
      const hasScope = Array.isArray(blueprint?.out_of_scope) && blueprint.out_of_scope.length > 0;
      const instance = findSolutionInstance(root || process.cwd(), domain);
      const hasPatrol = fs.existsSync(path.join(root || process.cwd(), "scripts", "domain-docs-patrol.mjs"));
      if (instance && hasPatrol && hasScope) {
        return { status: "pass", detail: `${check.passLabel || "solution-design 实例与巡检口径齐备"}：${path.relative(root || process.cwd(), instance.file)}` };
      }
      return { status: "gap", detail: `${check.gapLabel || "缺 solution-design 实例或巡检口径"}：instance=${Boolean(instance)} patrol=${hasPatrol} scope=${hasScope}` };
    }
    default:
      return { status: "pending", detail: `未定义声明式检查：${check.kind}` };
  }
}

function evaluateGates(pattern, ctx) {
  const gates = Array.isArray(pattern?.verification) ? pattern.verification : [];
  return gates.map((g) => {
    let result;
    if (isObject(g.check)) result = evaluateDeclarativeCheck(g.check, ctx);
    else if (pattern.id === "retrieval-catalog") result = evaluateRetrievalCatalogGate(g.id, ctx);
    else if (pattern.id === "analysis-workbench") result = evaluateAnalysisWorkbenchGate(g.id, ctx);
    else if (pattern.id === "execution-tooling") result = evaluateExecutionToolingGate(g.id, ctx);
    else if (pattern.id === "transaction-fulfillment") result = evaluateTransactionFulfillmentGate(g.id, ctx);
    else if (pattern.id === "surface-entry") result = evaluateSurfaceEntryGate(g.id, ctx);
    else result = { status: "pending", detail: `未定义评估器：${pattern.id}` };
    return { id: g.id, gate: g.gate, ...result };
  });
}

// Shared text-keyword gate: pass only when a ready/verified story covers the
// topic; a draft-only mention stays a gap with the draft story id named.
function keywordGate(blueprint, re, { passLabel, gapLabel }) {
  const ready = readyStories(blueprint);
  const all = storiesOf(blueprint);
  const hit = ready.find((s) => re.test(storyText(s)) || re.test(String(s?.title ?? "")));
  if (hit) return { status: "pass", detail: `${passLabel}：${hit.id}` };
  const draft = all.find((s) => s.status !== "ready" && s.status !== "verified" && (re.test(storyText(s)) || re.test(String(s?.title ?? ""))));
  return draft
    ? { status: "gap", detail: `仅 draft 故事覆盖（${draft.id}），缺 ready/verified 回执` }
    : { status: "gap", detail: gapLabel };
}

function evaluateExecutionToolingGate(id, ctx) {
  const { blueprint } = ctx;
  switch (id) {
    case "e2e-run":
      return keywordGate(blueprint, /端到端|跑通|真出片|真跑|实跑|渲染成|e2e/i, { passLabel: "端到端执行样例落在 ready 故事", gapLabel: "缺端到端跑通的 ready 样例故事" });
    case "failure-path":
      return keywordGate(blueprint, /失败|回滚|重试|错误码|降级/, { passLabel: "失败/回滚路径落在 ready 故事", gapLabel: "缺失败与回滚路径的 ready 故事" });
    case "permission-gate":
      return keywordGate(blueprint, /权限|审批|授权|未授权|沙箱|护栏|拒绝/, { passLabel: "权限/审批路径落在 ready 故事", gapLabel: "缺权限审批门禁的 ready 故事" });
    default:
      return { status: "pending", detail: `未定义评估器：${id}` };
  }
}

function evaluateTransactionFulfillmentGate(id, ctx) {
  const { blueprint } = ctx;
  switch (id) {
    case "state-machine-tests":
      return keywordGate(blueprint, /状态机|状态迁移|非法迁移|状态流转|履约状态/, { passLabel: "状态机测试落在 ready 故事", gapLabel: "缺状态机/合法迁移测试的 ready 故事" });
    case "idempotency":
      return keywordGate(blueprint, /幂等|重复提交|重复回调|去重/, { passLabel: "幂等测试落在 ready 故事", gapLabel: "缺幂等/去重的 ready 故事" });
    case "reconciliation":
      return keywordGate(blueprint, /对账|账本|差异清单|借贷自洽/, { passLabel: "对账/账本证据落在 ready 故事", gapLabel: "缺对账/账本的 ready 故事" });
    case "after-sales-path":
      return keywordGate(blueprint, /退款|售后|撤销|退货|取消订单/, { passLabel: "售后/退款路径落在 ready 故事", gapLabel: "缺售后/退款路径的 ready 故事" });
    default:
      return { status: "pending", detail: `未定义评估器：${id}` };
  }
}

function evaluateSurfaceEntryGate(id, ctx) {
  const { blueprint, domainEntry } = ctx;
  switch (id) {
    case "link-reachable": {
      const url = domainEntry?.entry?.url;
      const faces = Array.isArray(domainEntry?.faces) ? domainEntry.faces.length : 0;
      const verified = nonEmptyString(domainEntry?.status?.last_verified) || domainEntry?.evidence?.public_ok === true;
      if (nonEmptyString(url) && (faces > 0 || verified)) {
        return { status: "pass", detail: `入口 ${url}；faces=${faces}，last_verified=${domainEntry?.status?.last_verified ?? "无"}` };
      }
      return { status: "gap", detail: "domains.json 缺 entry.url 或可达性/核验记录" };
    }
    case "copy-fact-check": {
      const hasDistinct = nonEmptyString(domainEntry?.distinct) || nonEmptyString(domainEntry?.dossier?.distinct);
      const hasScope = Array.isArray(blueprint?.out_of_scope) && blueprint.out_of_scope.length > 0;
      if (hasDistinct && hasScope) {
        return { status: "pass", detail: "domains.json 口径（distinct）与蓝图 out_of_scope 字段齐备" };
      }
      return { status: "gap", detail: `口径字段检查：distinct=${hasDistinct}，out_of_scope=${hasScope}` };
    }
    default:
      return { status: "pending", detail: `未定义评估器：${id}` };
  }
}

// ── Plan / apply / verify ───────────────────────────────────────────────────

export function planDomainPattern({ root = process.cwd(), domain } = {}) {
  const items = [];
  const actions = [];
  const decisions = [];
  const item = (id, ok, detail) => items.push({ id, status: ok ? "ok" : "gap", detail });
  const fail = (detail) => {
    actions.push({ action: "fail", detail });
    return { schema: DOMAIN_PATTERN_PLAN_SCHEMA, domain, ok: false, error: detail, items, actions, decisions };
  };

  if (!nonEmptyString(domain)) return fail("缺少 domain");

  const catalog = loadDomainCatalog({ root });
  if (catalog.error) return fail(`domains.json 不可读：${catalog.error}`);
  const domainEntry = catalog.entries.get(domain);
  item("domain-catalog-entry", Boolean(domainEntry), domainEntry ? "domains.json 有该领域条目" : `domains.json 缺领域「${domain}」`);

  const { map } = loadPatternMap({ root });
  const mapRow = isObject(map?.domains?.[domain]) ? map.domains[domain] : null;
  const mapPin = mapRow ? mapRow.pattern : null;
  const mapParsed = parsePatternPin(mapPin);
  const mapExempt = isObject(mapRow?.exempt);
  if (mapExempt) {
    decisions.push(`对照表声明豁免（owner=${mapRow.exempt.owner ?? "?"}，expiresAt=${mapRow.exempt.expiresAt ?? "?"}），不生成 pin 动作`);
  }

  const bpFile = blueprintPath(root, domain);
  let blueprint = null;
  if (fs.existsSync(bpFile)) {
    const { doc, error } = readYaml(bpFile);
    if (error || !isObject(doc)) item("blueprint-parse", false, `蓝图无法解析：${error}`);
    else blueprint = doc;
  }
  item("blueprint-file", Boolean(blueprint), blueprint ? `${rel(root, bpFile)} 存在` : `蓝图不存在：${rel(root, bpFile)}`);

  let pin = blueprint?.pattern ?? null;
  let migrationSteps = [];
  if (blueprint && pin === null) {
    if (mapParsed && !mapExempt) {
      actions.push({ action: "insert-blueprint-pin", file: rel(root, bpFile), pin: mapPin, after: "updated" });
      decisions.push(`蓝图未声明 pattern；apply --write 可插入「pattern: ${mapPin}」并自动抬 version/补 history`);
    } else if (!mapExempt) {
      decisions.push("蓝图未声明 pattern，且对照表没有该领域的建议范式");
    }
  }
  if (pin !== null) {
    const parsed = parsePatternPin(pin);
    item("blueprint-pattern-pin", Boolean(parsed), parsed ? `pattern=${pin}` : `pattern「${pin}」格式非法`);
    if (parsed && mapPin && pin !== mapPin) {
      decisions.push(`蓝图 pin「${pin}」与对照表「${mapPin}」不一致（drift）`);
      if (mapParsed && !mapExempt) {
        actions.push({
          action: "migrate-blueprint-pin",
          domain,
          file: rel(root, bpFile),
          from: pin,
          to: mapPin,
        });
        decisions.push(`apply --migrate 可按对照表把蓝图 pin 从「${pin}」迁到「${mapPin}」（version+1、updated、history；不改对照表）`);
      }
    }
    if (mapParsed && pin === mapPin && parsed && !mapExempt) {
      pin = mapPin;
      const { docs } = loadPatternDocs({ root });
      const latest = latestVersionsOf(docs, { activeOnly: true }).get(parsed.id);
      if (latest && compareSemver(parsed.version, latest) < 0) {
        const latestPin = `${parsed.id}@${latest}`;
        actions.push({
          action: "upgrade-pattern-pin",
          domain,
          file: rel(root, bpFile),
          mapFile: rel(root, path.join(root, PATTERN_DIR, "domain-pattern-map.yaml")),
          from: pin,
          to: latestPin,
        });
        decisions.push(`蓝图与对照表均 pin ${pin}，最新为 ${latestPin}；apply --upgrade 可同步升级（蓝图 version+1、updated、history 与对照表 pattern 行）`);
        const latestDoc = docs.find((d) => d.doc?.id === parsed.id && d.doc?.version === latest)?.doc || null;
        const applicable = (Array.isArray(latestDoc?.migrations) ? latestDoc.migrations : []).filter(
          (m) => isObject(m) && m.from === parsed.version && m.to === latest,
        );
        migrationSteps = applicable.flatMap((m) => (Array.isArray(m.steps) ? m.steps.map(String) : []));
        if (migrationSteps.length > 0) {
          decisions.push(`迁移说明（${parsed.id}@${parsed.version} → @${latest}）：${migrationSteps.join("；")}`);
        }
      }
    }
  }

  if (blueprint) {
    const required = ["outcomes", "roles", "out_of_scope", "user_stories"];
    const missing = required.filter((k) => !Array.isArray(blueprint[k]) || blueprint[k].length === 0);
    item("blueprint-required-fields", missing.length === 0, missing.length === 0 ? "outcomes/roles/out_of_scope/user_stories 齐备" : `缺或为空：${missing.join(", ")}`);
    const stories = storiesOf(blueprint);
    const seen = new Set();
    const dup = [];
    const badAcc = [];
    for (const s of stories) {
      if (!nonEmptyString(s.id)) badAcc.push("missing-id");
      else if (seen.has(s.id)) dup.push(s.id);
      else seen.add(s.id);
      if (!hasCompleteAcceptance(s)) badAcc.push(s.id || "?");
    }
    item("blueprint-stories", dup.length === 0 && badAcc.length === 0, dup.length === 0 && badAcc.length === 0
      ? `${stories.length} 条故事，验收齐备`
      : `故事问题：重复 id=${dup.join(",") || "无"}；验收不完整=${badAcc.join(",") || "无"}`);
    const draftCount = stories.filter((s) => s.status !== "ready" && s.status !== "verified").length;
    if (draftCount > 0) decisions.push(`${draftCount} 条故事为 draft/其他状态，按现有 Tide 闭环继续补带日期回执（不伪造 ready）`);
  }

  const instFound = findSolutionInstance(root, domain);
  const instFile = instFound?.file ?? solutionInstancePath(root, domain);
  let instance = null;
  if (instFound) {
    instance = instFound.doc;
  } else if (fs.existsSync(instFile)) {
    const { doc, error } = readJson(instFile);
    if (error) item("solution-instance-parse", false, `solution 实例无法解析：${error}`);
    else instance = doc;
  }
  item("solution-instance", Boolean(instance), instance ? `${rel(root, instFile)} 存在` : `缺 solution 实例：未在 objects/instances/*/instance.json 找到 domain=${domain} 的 capability-solution`);
  if (instance) {
    item("solution-instance-domain", instance.domain === domain, instance.domain === domain ? `domain=${domain}` : `instance.domain=${instance.domain} 与 ${domain} 不一致`);
    const caps = Array.isArray(instance?.blocks?.capabilities) ? instance.blocks.capabilities.length : 0;
    const ev = Array.isArray(instance?.blocks?.evidence) ? instance.blocks.evidence.length : 0;
    item("solution-instance-blocks", caps > 0 && ev > 0, `capabilities=${caps}，evidence=${ev}`);
    const refs = Array.isArray(instance?.refs) ? instance.refs : [];
    const broken = refs.filter((r) => !nonEmptyString(r?.path) || !fs.existsSync(path.resolve(path.dirname(instFile), r.path)));
    item("solution-instance-refs", broken.length === 0, broken.length === 0 ? `${refs.length} 条 refs 均可解析` : `断链 refs：${broken.map((r) => r?.id || r?.path || "?").join(", ")}`);
  } else {
    decisions.push(`需要按 doc-capability-solution 模板创建 objects/instances/${domain}-solution/instance.json（构造器暂不自动生成业务实例）`);
  }

  return {
    schema: DOMAIN_PATTERN_PLAN_SCHEMA,
    domain,
    ok: items.every((i) => i.status === "ok"),
    pin,
    mapPin,
    migrations: migrationSteps,
    items,
    actions,
    decisions,
  };
}

export function verifyDomainPattern({ root = process.cwd(), domain } = {}) {
  const plan = planDomainPattern({ root, domain });
  if (plan.error) return { ...plan, schema: DOMAIN_PATTERN_REPORT_SCHEMA, ok: false };
  const { patterns } = (() => {
    const { docs } = loadPatternDocs({ root });
    const m = new Map();
    for (const { doc } of docs) {
      if (isObject(doc) && nonEmptyString(doc.id) && nonEmptyString(doc.version)) m.set(patternKey(doc.id, doc.version), doc);
    }
    return { patterns: m };
  })();
  const parsed = parsePatternPin(plan.pin);
  const pattern = parsed ? patterns.get(patternKey(parsed.id, parsed.version)) : null;

  const bpFile = blueprintPath(root, domain);
  const { doc: blueprint } = readYaml(bpFile);
  const foundInst = findSolutionInstance(root, domain);
  const instance = foundInst?.doc ?? null;
  const catalog = loadDomainCatalog({ root });
  const domainEntry = catalog.entries.get(domain) || null;
  const { map } = loadPatternMap({ root });
  const activeEx = activeItemExemptions(map, domain);
  const exemptModuleIds = new Set(activeEx.map((e) => e.item));
  const scaffoldPlan = planModuleScaffold({ root, domain });
  const moduleEntries = (scaffoldPlan.modules || []).map((m) =>
    exemptModuleIds.has(m.moduleId) && m.status !== "exempt"
      ? { ...m, status: "exempt", originalStatus: m.status }
      : m,
  );
  const moduleFiles = summarizeModuleCoverage(moduleEntries, { skipped: scaffoldPlan.skipped, error: scaffoldPlan.error || null });
  const contractPlan = scaffoldPlan.contract || null;
  let contractInfo = null;
  if (contractPlan) {
    const raw = contractPlan.status;
    const status = raw === "up-to-date" ? "ok" : raw === "blocked" ? "blocked" : "gap";
    contractInfo = { file: contractPlan.file, status, rawStatus: raw, action: contractPlan.action, ...(contractPlan.reason ? { reason: contractPlan.reason } : {}) };
  } else if (!scaffoldPlan.skipped) {
    contractInfo = { file: null, status: "gap", rawStatus: "error", action: "none", error: scaffoldPlan.error || "无法规划范式契约文件" };
  }
  if (contractInfo) {
    moduleFiles.contract = contractInfo;
    if (contractInfo.status !== "ok") {
      moduleFiles.status = contractInfo.status === "blocked" ? "blocked" : moduleFiles.status === "blocked" ? "blocked" : "gap";
    }
  }

  const moduleImplementations = new Map();
  const platformRegistry = loadPlatformCapabilities({ root }).doc;
  for (const m of scaffoldPlan.modules || []) {
    if (!nonEmptyString(m.moduleId) || !nonEmptyString(m.file)) continue;
    moduleImplementations.set(m.moduleId, evaluateModuleImplementation(root, path.dirname(path.join(root, m.file)), platformRegistry));
  }
  const rawGates = pattern
    ? evaluateGates(pattern, { blueprint, instance, domainEntry, root, domain, moduleImplementations })
    : [{ id: "pattern", gate: "范式 pin 可解析", status: "gap", detail: plan.pin ? `找不到范式 ${plan.pin}` : "蓝图未声明 pattern" }];
  const gates = rawGates.map((g) => {
    const ex = activeEx.find((e) => e.item === g.id);
    if (!ex) return g;
    return {
      ...g,
      status: "exempt",
      detail: `item 豁免（owner=${ex.owner}，expiresAt=${ex.expiresAt}）：${ex.reason}；原判定=${g.status}`,
      originalStatus: g.status,
    };
  });

  const stories = storiesOf(blueprint);
  const storySummary = {
    total: stories.length,
    ready: stories.filter((s) => s.status === "ready").length,
    verified: stories.filter((s) => s.status === "verified").length,
    draft: stories.filter((s) => s.status === "draft").length,
    other: stories.filter((s) => !["ready", "verified", "draft"].includes(s.status)).length,
  };

  const moduleFileGaps = moduleEntries
    .filter((m) => ["missing", "stale", "blocked"].includes(m.status))
    .map((m) => ({ kind: "module-file", id: `${m.moduleId}:${m.status}`, status: m.status, detail: `${m.file}${m.reason ? ` — ${m.reason}` : ""}` }));
  if (contractInfo && contractInfo.status !== "ok") {
    moduleFileGaps.push({
      kind: "pattern-contract",
      id: `contract:${contractInfo.rawStatus}`,
      status: contractInfo.rawStatus,
      detail: `${contractInfo.file || "-"}${contractInfo.reason ? ` — ${contractInfo.reason}` : contractInfo.error ? ` — ${contractInfo.error}` : ""}`,
    });
  }
  const openGaps = [
    ...plan.items.filter((i) => i.status !== "ok").map((i) => ({ kind: "module", id: i.id, detail: i.detail })),
    ...moduleFileGaps,
    ...gates.filter((g) => g.status !== "pass" && g.status !== "exempt").map((g) => ({ kind: "gate", id: g.id, status: g.status, detail: g.detail })),
  ];
  const moduleFilesOk = moduleFiles.status === "ok" || moduleFiles.status === "exempt";

  return {
    schema: DOMAIN_PATTERN_REPORT_SCHEMA,
    domain,
    ok: plan.items.every((i) => i.status === "ok") && gates.every((g) => g.status === "pass" || g.status === "exempt") && moduleFilesOk,
    pattern: parsed ? { id: parsed.id, version: parsed.version, status: pattern?.status ?? "unknown" } : null,
    modules: plan.items,
    moduleFiles,
    gates,
    itemExemptions: activeEx.map((e) => ({ item: e.item, reason: e.reason, owner: e.owner, expiresAt: e.expiresAt })),
    stories: storySummary,
    openGaps,
    decisions: plan.decisions,
  };
}

/** Insert `pattern: <pin>` after the `updated:` line (or after `version:`). */
export function insertBlueprintPatternPin(text, pin) {
  if (typeof text !== "string" || !parsePatternPin(pin)) throw new Error("insertBlueprintPatternPin: 需要文本与合法 pin");
  if (/^pattern:\s*\S+/m.test(text)) throw new Error("insertBlueprintPatternPin: 蓝图已有 pattern 字段");
  const lines = text.split(/\r?\n/);
  let idx = lines.findIndex((l) => /^updated:\s*/.test(l));
  if (idx < 0) idx = lines.findIndex((l) => /^version:\s*/.test(l));
  if (idx < 0) throw new Error("insertBlueprintPatternPin: 找不到 updated:/version: 行");
  lines.splice(idx + 1, 0, `pattern: ${pin}`);
  return lines.join("\n");
}

/**
 * Full deterministic pin mutation for blueprints missing `pattern`:
 * bump version +1, set updated date, insert pattern line, prepend a history
 * entry (creating the history block when absent). Throws when a pattern pin
 * already exists — apply never overwrites an existing pin.
 */
export function pinBlueprintPatternText(text, pin, { date = todayIsoDate(), note = null } = {}) {
  if (typeof text !== "string" || !parsePatternPin(pin)) throw new Error("pinBlueprintPatternText: 需要文本与合法 pin");
  if (/^pattern:\s*\S+/m.test(text)) throw new Error("pinBlueprintPatternText: 蓝图已有 pattern 字段");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) throw new Error("pinBlueprintPatternText: date 必须是 YYYY-MM-DD");
  const vMatch = text.match(/^version:\s*(\d+)\s*$/m);
  if (!vMatch) throw new Error("pinBlueprintPatternText: 找不到顶层 version 行");
  const newVersion = Number(vMatch[1]) + 1;
  let next = text.replace(/^version:\s*\d+\s*$/m, `version: ${newVersion}`);
  if (/^updated:\s*/m.test(next)) {
    next = next.replace(/^updated:\s*.*$/m, `updated: ${date}`);
  } else {
    next = next.replace(new RegExp(`^(version:\\s*${newVersion}\\s*)$`, "m"), `$1\nupdated: ${date}`);
  }
  next = insertBlueprintPatternPin(next, pin);
  const historyNote = note || `声明领域范式 pin：pattern=${pin}（docs/domain-patterns/），apply 自动补登；故事与验收不变。`;
  const hm = next.match(/^history:[ \t]*\n(?:[ \t]*\n)*/m);
  if (hm && hm.index !== undefined) {
    const insertAt = hm.index + hm[0].length;
    const after = next.slice(insertAt);
    const im = after.match(/^([ \t]*)-\s+version:/m);
    const indent = im ? im[1] : "  ";
    const entry =
      `${indent}- version: ${newVersion}\n` +
      `${indent}  date: ${date}\n` +
      `${indent}  note: >-\n` +
      `${indent}    ${historyNote}\n`;
    next = next.slice(0, insertAt) + entry + next.slice(insertAt);
  } else {
    const suffix = next.endsWith("\n") ? "" : "\n";
    next += `${suffix}\nhistory:\n  - version: ${newVersion}\n    date: ${date}\n    note: >-\n      ${historyNote}\n`;
  }
  return { text: next, version: newVersion, pattern: pin, date };
}

function prependHistoryEntry(text, newVersion, date, historyNote) {
  const hm = text.match(/^history:[ \t]*\n(?:[ \t]*\n)*/m);
  if (hm && hm.index !== undefined) {
    const insertAt = hm.index + hm[0].length;
    const after = text.slice(insertAt);
    const im = after.match(/^([ \t]*)-\s+version:/m);
    const indent = im ? im[1] : "  ";
    const entry =
      `${indent}- version: ${newVersion}\n` +
      `${indent}  date: ${date}\n` +
      `${indent}  note: >-\n` +
      `${indent}    ${historyNote}\n`;
    return text.slice(0, insertAt) + entry + text.slice(insertAt);
  }
  const suffix = text.endsWith("\n") ? "" : "\n";
  return `${text}${suffix}\nhistory:\n  - version: ${newVersion}\n    date: ${date}\n    note: >-\n      ${historyNote}\n`;
}

function bumpBlueprintHeader(text, date) {
  const vMatch = text.match(/^version:\s*(\d+)\s*$/m);
  if (!vMatch) throw new Error("找不到顶层 version 行");
  const newVersion = Number(vMatch[1]) + 1;
  let next = text.replace(/^version:\s*\d+\s*$/m, `version: ${newVersion}`);
  if (/^updated:\s*/m.test(next)) {
    next = next.replace(/^updated:\s*.*$/m, `updated: ${date}`);
  } else {
    next = next.replace(new RegExp(`^(version:\\s*${newVersion}\\s*)$`, "m"), `$1\nupdated: ${date}`);
  }
  return { text: next, version: newVersion };
}

/**
 * Upgrade an existing blueprint pin to a newer version of the SAME pattern id:
 * replace `pattern:`, bump version +1, set updated date, prepend history entry.
 */
export function upgradeBlueprintPatternText(text, pin, { date = todayIsoDate(), note = null } = {}) {
  if (typeof text !== "string" || !parsePatternPin(pin)) throw new Error("upgradeBlueprintPatternText: 需要文本与合法 pin");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) throw new Error("upgradeBlueprintPatternText: date 必须是 YYYY-MM-DD");
  const pm = text.match(/^pattern:\s*(\S+)\s*$/m);
  if (!pm) throw new Error("upgradeBlueprintPatternText: 蓝图未声明 pattern");
  const from = pm[1];
  const fp = parsePatternPin(from);
  const tp = parsePatternPin(pin);
  if (!fp) throw new Error(`upgradeBlueprintPatternText: 现有 pattern「${from}」非法`);
  if (fp.id !== tp.id) throw new Error(`upgradeBlueprintPatternText: 不能跨范式升级（${from} → ${pin}）`);
  if (from === pin) throw new Error(`upgradeBlueprintPatternText: 已是 ${pin}`);
  const bumped = bumpBlueprintHeader(text, date);
  let next = bumped.text.replace(/^pattern:\s*\S+\s*$/m, `pattern: ${pin}`);
  const historyNote = note || `升级领域范式 pin：${from} → ${pin}（docs/domain-patterns/），apply --upgrade 自动改 pin；故事与验收不变。`;
  next = prependHistoryEntry(next, bumped.version, date, historyNote);
  return { text: next, version: bumped.version, pattern: pin, date, from };
}

/**
 * Migrate a blueprint pin to another pattern pin (same or different pattern
 * id). Used by `apply --migrate` after the map row has already been switched
 * to the new pattern; bumps version/date/history but does not touch the map.
 */
export function migrateBlueprintPatternText(text, pin, { date = todayIsoDate(), note = null } = {}) {
  if (typeof text !== "string" || !parsePatternPin(pin)) throw new Error("migrateBlueprintPatternText: 需要文本与合法 pin");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) throw new Error("migrateBlueprintPatternText: date 必须是 YYYY-MM-DD");
  const pm = text.match(/^pattern:\s*(\S+)\s*$/m);
  if (!pm) throw new Error("migrateBlueprintPatternText: 蓝图未声明 pattern");
  const from = pm[1];
  if (!parsePatternPin(from)) throw new Error(`migrateBlueprintPatternText: 现有 pattern「${from}」非法`);
  if (from === pin) throw new Error(`migrateBlueprintPatternText: 已是 ${pin}`);
  const bumped = bumpBlueprintHeader(text, date);
  let next = bumped.text.replace(/^pattern:\s*\S+\s*$/m, `pattern: ${pin}`);
  const historyNote = note || `迁移领域范式 pin：${from} → ${pin}（docs/domain-patterns/），apply --migrate 自动改 pin；故事与验收不变。`;
  next = prependHistoryEntry(next, bumped.version, date, historyNote);
  return { text: next, version: bumped.version, pattern: pin, date, from };
}

/** Rewrite one domain's `pattern:` value in domain-pattern-map.yaml text. */
export function updateMapPatternPinText(text, domain, pin) {
  if (typeof text !== "string" || !nonEmptyString(domain) || !parsePatternPin(pin)) {
    throw new Error("updateMapPatternPinText: 需要文本、domain 与合法 pin");
  }
  const esc = domain.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(^[ \\t]*${esc}:[ \\t]*\\n(?:[ \\t]+[^\\n]*\\n)*?[ \\t]+pattern:[ \\t]*)(\\S+)`, "m");
  if (!re.test(text)) throw new Error(`updateMapPatternPinText: 对照表里找不到领域 ${domain} 的 pattern 行`);
  return text.replace(re, `$1${pin}`);
}

export function applyDomainPattern({ root = process.cwd(), domain, write = false, upgrade = false, migrate = false, scaffold = false, date, note } = {}) {
  const plan = planDomainPattern({ root, domain });
  if (plan.error) return { schema: DOMAIN_PATTERN_APPLY_SCHEMA, domain, ok: false, error: plan.error, written: [], planned: [], decisions: plan.decisions };
  const written = [];
  const planned = [];
  for (const action of plan.actions) {
    if (action.action === "insert-blueprint-pin") {
      const file = path.join(root, action.file);
      if (!write) {
        planned.push(action);
        continue;
      }
      const result = pinBlueprintPatternText(fs.readFileSync(file, "utf8"), action.pin, { date, note });
      fs.writeFileSync(file, result.text, "utf8");
      written.push({ file: action.file, action: action.action, pin: action.pin, version: result.version, date: result.date });
      continue;
    }
    if (action.action === "upgrade-pattern-pin") {
      if (!upgrade) {
        planned.push(action);
        continue;
      }
      if (!write) {
        planned.push({ ...action, skipped: "write=false" });
        continue;
      }
      const bpFile = path.join(root, action.file);
      const mapFile = path.join(root, action.mapFile);
      const bpResult = upgradeBlueprintPatternText(fs.readFileSync(bpFile, "utf8"), action.to, { date, note });
      const mapText = fs.readFileSync(mapFile, "utf8");
      const nextMap = updateMapPatternPinText(mapText, domain, action.to);
      fs.writeFileSync(bpFile, bpResult.text, "utf8");
      fs.writeFileSync(mapFile, nextMap, "utf8");
      written.push({
        file: action.file,
        action: action.action,
        from: action.from,
        pin: action.to,
        version: bpResult.version,
        date: bpResult.date,
      });
      written.push({ file: action.mapFile, action: "update-map-pin", pin: action.to });
      continue;
    }
    if (action.action === "migrate-blueprint-pin") {
      if (!migrate) {
        planned.push(action);
        continue;
      }
      if (!write) {
        planned.push({ ...action, skipped: "write=false" });
        continue;
      }
      const bpFile = path.join(root, action.file);
      const res = migrateBlueprintPatternText(fs.readFileSync(bpFile, "utf8"), action.to, { date, note });
      fs.writeFileSync(bpFile, res.text, "utf8");
      written.push({
        file: action.file,
        action: action.action,
        from: action.from,
        pin: action.to,
        version: res.version,
        date: res.date,
      });
      continue;
    }
    planned.push(action);
  }
  let moduleScaffold = null;
  if (scaffold) {
    if (!write) {
      const targetAction = plan.actions.find((a) => ["insert-blueprint-pin", "upgrade-pattern-pin", "migrate-blueprint-pin"].includes(a.action));
      const targetPin = targetAction ? targetAction.to || targetAction.pin : null;
      if (targetPin && targetPin !== plan.pin) {
        const previewPlan = planModuleScaffold({ root, domain, pin: targetPin });
        const previewPlanned = [
          ...(previewPlan.planned || []),
          ...(previewPlan.contract && ["missing", "stale"].includes(previewPlan.contract.status)
            ? [{ moduleId: previewPlan.contract.moduleId, action: previewPlan.contract.action, file: previewPlan.contract.file }]
            : []),
        ];
        moduleScaffold = {
          schema: DOMAIN_PATTERN_SCAFFOLD_SCHEMA,
          ok: previewPlan.ok,
          domain,
          dryRun: true,
          preview: true,
          previewPin: targetPin,
          pattern: previewPlan.pattern || null,
          modules: previewPlan.modules || [],
          contract: previewPlan.contract || null,
          written: [],
          planned: previewPlanned,
          upToDate: previewPlan.upToDate || [],
          blocked: previewPlan.blocked || [],
        };
      } else {
        moduleScaffold = applyModuleScaffold({ root, domain, write: false });
      }
    } else {
      moduleScaffold = applyModuleScaffold({ root, domain, write: true });
    }
  }
  const moduleBlocked = Array.isArray(moduleScaffold?.blocked) ? moduleScaffold.blocked.length : 0;
  return {
    schema: DOMAIN_PATTERN_APPLY_SCHEMA,
    domain,
    ok: !moduleScaffold || (moduleScaffold.ok !== false && moduleBlocked === 0),
    write: Boolean(write),
    written,
    planned,
    moduleScaffold,
    migrations: plan.migrations || [],
    decisions: plan.decisions,
  };
}

/**
 * Bulk constructor: run applyDomainPattern over every non-exempt domain in
 * domains.json, so a pattern version bump can be rolled out in one command.
 */
export function applyAllDomainPatterns({ root = process.cwd(), write = false, upgrade = false, migrate = false, scaffold = false, date, note } = {}) {
  const catalog = loadDomainCatalog({ root });
  if (catalog.error) return { schema: DOMAIN_PATTERN_APPLY_ALL_SCHEMA, ok: false, error: catalog.error, written: [], planned: [], domains: [] };
  const { map } = loadPatternMap({ root });
  const domains = [];
  const written = [];
  const planned = [];
  for (const id of [...catalog.entries.keys()].sort()) {
    const row = isObject(map) && isObject(map.domains) ? map.domains[id] : null;
    if (isObject(row?.exempt)) {
      domains.push({ domain: id, skipped: "exempt", written: [], planned: [] });
      continue;
    }
    const res = applyDomainPattern({ root, domain: id, write, upgrade, migrate, scaffold, date, note });
    if (!res.ok) {
      domains.push({ domain: id, ok: false, error: res.error, written: [], planned: res.planned || [], moduleScaffold: res.moduleScaffold || null });
      continue;
    }
    domains.push({ domain: id, ok: true, written: res.written, planned: res.planned, moduleScaffold: res.moduleScaffold || null });
    written.push(...res.written.map((w) => ({ domain: id, ...w })));
    planned.push(...res.planned.map((a) => ({ domain: id, ...a })));
  }
  const moduleWritten = domains.reduce((a, d) => a + (Array.isArray(d.moduleScaffold?.written) ? d.moduleScaffold.written.length : 0), 0);
  const modulePlanned = domains.reduce((a, d) => a + (Array.isArray(d.moduleScaffold?.planned) ? d.moduleScaffold.planned.length : 0), 0);
  const moduleBlocked = domains.reduce((a, d) => a + (Array.isArray(d.moduleScaffold?.blocked) ? d.moduleScaffold.blocked.length : 0), 0);
  return {
    schema: DOMAIN_PATTERN_APPLY_ALL_SCHEMA,
    ok: domains.every((d) => d.ok !== false) && moduleBlocked === 0,
    write: Boolean(write),
    upgrade: Boolean(upgrade),
    migrate: Boolean(migrate),
    scaffold: Boolean(scaffold),
    written,
    planned,
    moduleWritten,
    modulePlanned,
    moduleBlocked,
    domains,
  };
}

/**
 * Compare two versions of the same pattern object section by section.
 */
export function diffPatternVersions({ root = process.cwd(), patternId, from, to } = {}) {
  const schema = DOMAIN_PATTERN_DIFF_SCHEMA;
  if (!nonEmptyString(patternId) || !nonEmptyString(from) || !nonEmptyString(to)) {
    return { schema, ok: false, error: "diff 需要 patternId / from / to" };
  }
  const { docs, errors } = loadPatternDocs({ root });
  if (errors.length > 0) return { schema, ok: false, error: `范式 docs 校验失败（${errors.length} 项）` };
  const find = (version) => docs.find((d) => isObject(d.doc) && d.doc.id === patternId && d.doc.version === version)?.doc ?? null;
  const before = find(from);
  const after = find(to);
  if (!before || !after) {
    const missing = [!before ? `${patternId}@${from}` : null, !after ? `${patternId}@${to}` : null].filter(Boolean);
    return { schema, ok: false, error: `找不到范式版本：${missing.join(" / ")}` };
  }
  const canonical = (v) => {
    if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
    if (isObject(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
    return JSON.stringify(v ?? null);
  };
  const skip = new Set(["version", "updated"]);
  const fields = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  const sections = [];
  for (const field of fields) {
    if (skip.has(field)) continue;
    const b = before[field];
    const a = after[field];
    if (canonical(b) === canonical(a)) {
      sections.push({ field, status: "unchanged" });
    } else if (b === undefined) {
      sections.push({ field, status: "added", after: a });
    } else if (a === undefined) {
      sections.push({ field, status: "removed", before: b });
    } else {
      sections.push({ field, status: "changed", before: b, after: a });
    }
  }
  return {
    schema,
    ok: true,
    patternId,
    from,
    to,
    changedFields: sections.filter((s) => s.status !== "unchanged").map((s) => s.field),
    sections,
  };
}

/** Diff a domain's pinned pattern version against the latest version of that id. */
export function diffDomainPatternPin({ root = process.cwd(), domain } = {}) {
  const schema = DOMAIN_PATTERN_DIFF_SCHEMA;
  if (!nonEmptyString(domain)) return { schema, ok: false, error: "缺少 domain" };
  const { map } = loadPatternMap({ root });
  const mapPin = isObject(map?.domains?.[domain]) ? map.domains[domain].pattern : null;
  if (!parsePatternPin(mapPin)) return { schema, ok: false, error: `领域 ${domain} 在对照表中没有合法 pattern pin` };
  const parsed = parsePatternPin(mapPin);
  const { docs } = loadPatternDocs({ root });
  const latest = latestVersionsOf(docs, { activeOnly: true }).get(parsed.id);
  if (!latest) return { schema, ok: false, error: `找不到范式 id=${parsed.id} 的 active 版本` };
  const behind = compareSemver(parsed.version, latest) < 0;
  const diff = behind
    ? diffPatternVersions({ root, patternId: parsed.id, from: parsed.version, to: latest })
    : { schema: DOMAIN_PATTERN_DIFF_SCHEMA, ok: true, patternId: parsed.id, from: parsed.version, to: parsed.version, changedFields: [], sections: [] };
  return { ...diff, domain, pinnedPin: mapPin, latestPin: `${parsed.id}@${latest}`, behind };
}

/**
 * Portfolio-level verification: run verifyDomainPattern across every domain in
 * web/public/domains.json. Exempt domains are reported as `exempt` and unpinned
 * ones as `unpinned`; only `ok` and `exempt` count toward overall ok.
 */
export function verifyAllDomainPatterns({ root = process.cwd() } = {}) {
  const catalog = loadDomainCatalog({ root });
  if (catalog.error) return { schema: DOMAIN_PATTERN_PORTFOLIO_SCHEMA, ok: false, error: catalog.error, counts: {}, rows: [] };
  const validated = validateDomainPatterns({ root });
  const rows = [];
  for (const id of [...catalog.entries.keys()].sort()) {
    if (validated.exempt.includes(id)) {
      rows.push({ domain: id, status: "exempt", pattern: null, gatesPass: 0, gatesGap: 0, gatesPending: 0, gatesExempt: 0, openGates: [], modulesStatus: "exempt", moduleMissing: 0, moduleStale: 0, moduleBlocked: 0, modulePending: 0, moduleImplemented: 0 });
      continue;
    }
    const v = verifyDomainPattern({ root, domain: id });
    if (!v.pattern) {
      rows.push({ domain: id, status: "unpinned", pattern: null, gatesPass: 0, gatesGap: 0, gatesPending: 0, gatesExempt: 0, openGates: [], modulesStatus: "unpinned", moduleMissing: 0, moduleStale: 0, moduleBlocked: 0, modulePending: 0, moduleImplemented: 0 });
      continue;
    }
    const gates = v.gates || [];
    const count = (s) => gates.filter((g) => g.status === s).length;
    const moduleFiles = v.moduleFiles || { status: "ok", missing: 0, stale: 0, blocked: 0, pending: 0, implemented: 0 };
    rows.push({
      domain: id,
      status: v.ok ? "ok" : "gap",
      pattern: `${v.pattern.id}@${v.pattern.version}`,
      gatesPass: count("pass"),
      gatesGap: count("gap"),
      gatesPending: count("pending"),
      gatesExempt: count("exempt"),
      openGates: gates.filter((g) => g.status !== "pass" && g.status !== "exempt").map((g) => ({ id: g.id, status: g.status })),
      modulesStatus: moduleFiles.status,
      moduleMissing: moduleFiles.missing || 0,
      moduleStale: moduleFiles.stale || 0,
      moduleBlocked: moduleFiles.blocked || 0,
      modulePending: moduleFiles.pending || 0,
      moduleImplemented: moduleFiles.implemented || 0,
    });
  }
  const countStatus = (s) => rows.filter((r) => r.status === s).length;
  const counts = {
    domains: rows.length,
    ok: countStatus("ok"),
    gap: countStatus("gap"),
    exempt: countStatus("exempt"),
    unpinned: countStatus("unpinned"),
    gatePass: rows.reduce((a, r) => a + r.gatesPass, 0),
    gateGap: rows.reduce((a, r) => a + r.gatesGap, 0),
    gatePending: rows.reduce((a, r) => a + r.gatesPending, 0),
    gateExempt: rows.reduce((a, r) => a + r.gatesExempt, 0),
    moduleGap: rows.filter((r) => r.modulesStatus === "gap" || r.modulesStatus === "blocked").length,
    moduleMissing: rows.reduce((a, r) => a + (r.moduleMissing || 0), 0),
    moduleStale: rows.reduce((a, r) => a + (r.moduleStale || 0), 0),
    moduleBlocked: rows.reduce((a, r) => a + (r.moduleBlocked || 0), 0),
    modulePending: rows.reduce((a, r) => a + (r.modulePending || 0), 0),
    moduleImplemented: rows.reduce((a, r) => a + (r.moduleImplemented || 0), 0),
  };
  return {
    schema: DOMAIN_PATTERN_PORTFOLIO_SCHEMA,
    ok: counts.gap === 0 && counts.unpinned === 0 && counts.moduleGap === 0,
    counts,
    rows,
  };
}


// ── Module scaffold materialization ─────────────────────────────────────────
// Turns pattern `modules[]` into per-domain placeholder files:
//   - scaffold / editable → domains/<domain>/pattern-modules/<pattern>/<module>/README.md
//     (created only when missing; never overwritten)
//   - generated → same dir /manifest.mjs, carrying the @generated-by marker
//     and rewritten only under the checkManagedWrite boundary.

export function moduleScaffoldDir({ root = process.cwd(), domain, patternId, moduleId }) {
  return path.join(root, "domains", domain, "pattern-modules", patternId, moduleId);
}

function moduleSkeletonReadme({ domain, pattern, module }) {
  const artifacts = Array.isArray(module.artifacts) ? module.artifacts : [];
  const lines = [
    `# ${domain} / ${pattern.id} / ${module.id}`,
    "",
    `> 由领域范式构造器创建（pattern ${pattern.id}@${pattern.version}，module kind=${module.kind}）。`,
    "> 本文件只在缺失时创建，已存在不覆盖，请在此补充实现说明、接口约定与证据。",
    "",
    `- 责任：${module.responsibility || ""}`,
    ...(Array.isArray(module.uses) && module.uses.length > 0 ? [`- 平台能力绑定：${module.uses.join("、")}`] : []),
    `- 产出物清单：`,
    ...artifacts.map((a) => `  - [ ] ${a}`),
    "",
  ];
  return lines.join("\n");
}

function moduleManifestText({ domain, pattern, module }) {
  const payload = {
    schema: "domain-pattern-module/v1",
    domain,
    pattern: { id: pattern.id, version: pattern.version },
    module: module.id,
    kind: module.kind,
    responsibility: module.responsibility || "",
    artifacts: Array.isArray(module.artifacts) ? module.artifacts : [],
    status: "pending",
  };
  return `${renderManagedFile({
    patternId: pattern.id,
    version: pattern.version,
    moduleId: module.id,
    body: `export default ${JSON.stringify(payload, null, 2)};\n`,
  })}`;
}

const CONTRACT_MODULE_ID = "_contract";

function moduleContractText({ domain, pattern }) {
  const payload = {
    schema: "domain-pattern-contract/v1",
    domain,
    pattern: { id: pattern.id, version: pattern.version, name: pattern.name || "" },
    applies_when: Array.isArray(pattern.applies_when) ? pattern.applies_when : [],
    blueprint_requires: Array.isArray(pattern.blueprint_requires) ? pattern.blueprint_requires : [],
    frontend: isObject(pattern.frontend) ? pattern.frontend : {},
    abilities: isObject(pattern.abilities) ? pattern.abilities : {},
    data_integration: Array.isArray(pattern.data_integration) ? pattern.data_integration : [],
    platform_bindings: isObject(pattern.platform_bindings) ? pattern.platform_bindings : null,
    verification: (Array.isArray(pattern.verification) ? pattern.verification : []).map((v) => ({ id: v?.id, gate: v?.gate })),
    patrol: Array.isArray(pattern.patrol) ? pattern.patrol : [],
    migrations: pattern.migrations ?? [],
  };
  return `${renderManagedFile({
    patternId: pattern.id,
    version: pattern.version,
    moduleId: CONTRACT_MODULE_ID,
    body: `export default ${JSON.stringify(payload, null, 2)};\n`,
  })}`;
}

// 模块实现证据：受管 manifest 始终由构造器重写；手写 implementation.json 记录
// 真实实现状态与证据路径（status=implemented + 非空 evidence 才算实现），
// scaffold 不覆盖它，readiness 优先读取它。
// evidence 条目约定：
//   path:<repo-relative-path>  本仓文件，必须存在
//   external:<sibling-path>    兄弟产品仓入口，CI 不要求存在
//   story:<blueprint-story-id> 蓝图 ready 故事
// 兼容旧的裸路径写法（按本仓文件校验）。
function parseModuleEvidenceEntry(root, entry) {
  if (typeof entry !== "string" || !entry.trim()) return { kind: "invalid", ok: false, raw: entry };
  const raw = entry.trim();
  if (raw.startsWith("story:")) {
    const id = raw.slice("story:".length).trim();
    return { kind: "story", ok: id.length > 0, raw };
  }
  if (raw.startsWith("external:")) {
    const target = raw.slice("external:".length).trim();
    return { kind: "external", ok: target.length > 0, raw };
  }
  const rel = raw.startsWith("path:") ? raw.slice("path:".length).trim() : raw;
  if (!rel) return { kind: "path", ok: false, raw };
  if (rel.startsWith("../")) return { kind: "external", ok: rel.length > 3, raw };
  return { kind: "path", ok: fs.existsSync(path.resolve(root, rel)), raw };
}

function evaluateModuleImplementation(root, absDir, platformRegistry = null) {
  const file = path.join(absDir, "implementation.json");
  if (!fs.existsSync(file)) return { state: "absent", doc: null, evidence: [], invalidEvidence: [] };
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    return { state: "invalid", doc: null, evidence: [], invalidEvidence: [], reason: `implementation.json 无法解析：${error.message}` };
  }
  if (doc?.status !== "implemented") {
    return { state: "pending", doc, evidence: [], invalidEvidence: [], reason: `status=${doc?.status || "missing"}` };
  }
  const entries = Array.isArray(doc.evidence) ? doc.evidence : [];
  if (entries.length === 0) {
    return { state: "invalid", doc, evidence: [], invalidEvidence: [], reason: "evidence 为空" };
  }
  const checked = entries.map((entry) => parseModuleEvidenceEntry(root, entry));
  const invalidEvidence = checked.filter((item) => !item.ok);
  if (doc.platform_bindings !== undefined) {
    if (!Array.isArray(doc.platform_bindings)) {
      invalidEvidence.push({ kind: "platform-binding", ok: false, raw: "platform_bindings" });
    } else {
      doc.platform_bindings.forEach((binding, i) => {
        if (!isObject(binding) || !nonEmptyString(binding.capability)) {
          invalidEvidence.push({ kind: "platform-binding", ok: false, raw: `platform_bindings[${i}]:capability` });
          return;
        }
        const bindingEvidence = Array.isArray(binding.evidence) ? binding.evidence : [];
        if (bindingEvidence.length === 0) {
          invalidEvidence.push({ kind: "platform-binding", ok: false, raw: `platform:${binding.capability}:evidence-empty` });
          return;
        }
        for (const entry of bindingEvidence) {
          const parsed = parseModuleEvidenceEntry(root, entry);
          if (!parsed.ok) invalidEvidence.push({ kind: "platform-binding", ok: false, raw: `platform:${binding.capability}:${String(entry)}` });
        }
        if (platformRegistry) {
          const registryCheck = capabilityEvidenceMatches(platformRegistry, binding.capability, bindingEvidence);
          if (!registryCheck.ok) {
            invalidEvidence.push({ kind: "platform-binding", ok: false, raw: `platform:${binding.capability}:registry-mismatch（${registryCheck.reason}）` });
          }
        }
      });
    }
  }
  if (invalidEvidence.length > 0) {
    return { state: "stale", doc, evidence: checked, invalidEvidence, reason: "证据或平台能力绑定路径不存在/为空" };
  }
  return { state: "implemented", doc, evidence: checked, invalidEvidence: [] };
}

function readModuleImplementation(root, absDir, platformRegistry = null) {
  const evaluation = evaluateModuleImplementation(root, absDir, platformRegistry);
  return evaluation.state === "implemented" ? evaluation.doc : null;
}

/** 巡检所有模块的 implementation.json 证据与可选 checks；runChecks 时去重执行命令。 */
export function auditDomainPatternModuleEvidence({ root = process.cwd(), runChecks = false, timeoutMs = 120000 } = {}) {
  const repoRoot = path.resolve(root);
  const modulesRoot = path.join(repoRoot, "domains");
  const platformRegistry = loadPlatformCapabilities({ root: repoRoot }).doc;
  const items = [];
  const walk = (dir, depth) => {
    if (depth > 4) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs, depth + 1);
      } else if (entry.name === "implementation.json") {
        const modDir = path.dirname(abs);
        const parts = path.relative(repoRoot, modDir).split(path.sep);
        // domains/<domain>/pattern-modules/<pattern>/<module>
        const domain = parts[1] || "";
        const patternId = parts[3] || "";
        const moduleId = parts[4] || "";
        const evaluation = evaluateModuleImplementation(repoRoot, modDir, platformRegistry);
        const checks = Array.isArray(evaluation.doc?.checks)
          ? evaluation.doc.checks.filter((c) => typeof c === "string" && c.trim()).map((c) => c.trim())
          : [];
        const platformBindings = Array.isArray(evaluation.doc?.platform_bindings)
          ? evaluation.doc.platform_bindings.map((b) => (isObject(b) && nonEmptyString(b.capability) ? b.capability : "")).filter(Boolean)
          : [];
        const item = {
          domain,
          patternId,
          moduleId,
          file: path.relative(repoRoot, abs).split(path.sep).join("/"),
          state: evaluation.state,
          ok: evaluation.state === "implemented",
          reason: evaluation.reason || "",
          evidenceCount: evaluation.evidence.length,
          invalidEvidence: evaluation.invalidEvidence.map((e) => e.raw),
          checks,
          platformBindings,
          platformBindingsValid: evaluation.invalidEvidence.every((e) => e.kind !== "platform-binding"),
          checkResults: [],
        };
        items.push(item);
      }
    }
  };
  if (fs.existsSync(modulesRoot)) {
    for (const domainEntry of fs.readdirSync(modulesRoot, { withFileTypes: true })) {
      if (!domainEntry.isDirectory()) continue;
      const patternRoot = path.join(modulesRoot, domainEntry.name, "pattern-modules");
      if (!fs.existsSync(patternRoot)) continue;
      for (const patternEntry of fs.readdirSync(patternRoot, { withFileTypes: true })) {
        if (patternEntry.isDirectory()) walk(path.join(patternRoot, patternEntry.name), 3);
      }
    }
  }
  const uniqueChecks = [...new Set(items.flatMap((item) => item.checks))].sort();
  const checkMap = new Map();
  if (runChecks) {
    for (const command of uniqueChecks) {
      const startedAt = Date.now();
      const result = spawnSync(command, {
        cwd: repoRoot,
        shell: true,
        encoding: "utf8",
        timeout: timeoutMs,
        maxBuffer: 20 * 1024 * 1024,
        env: { ...process.env, CI: process.env.CI || "" },
      });
      checkMap.set(command, {
        command,
        ok: result.status === 0 && !result.error,
        exitCode: result.status,
        durationMs: Date.now() - startedAt,
        error: result.error ? String(result.error.message || result.error) : "",
        outputTail: `${result.stdout || ""}\n${result.stderr || ""}`.trim().slice(-1200),
      });
    }
  }
  for (const item of items) {
    item.checkResults = item.checks.map((command) =>
      checkMap.get(command) || { command, ok: null, skipped: true, exitCode: null, durationMs: 0, error: "", outputTail: "" },
    );
    if (runChecks && item.checkResults.some((r) => r.skipped === false || r.ok === false)) item.ok = false;
  }
  const checks = [...checkMap.values()];
  const counts = {
    total: items.length,
    implemented: items.filter((i) => i.state === "implemented").length,
    pending: items.filter((i) => i.state === "pending").length,
    stale: items.filter((i) => i.state === "stale").length,
    invalid: items.filter((i) => i.state === "invalid").length,
    missing: items.filter((i) => i.state === "absent").length,
    checksTotal: checks.length,
    checksPassed: checks.filter((c) => c.ok).length,
    checksFailed: checks.filter((c) => !c.ok).length,
    checkLinks: items.reduce((n, i) => n + i.checks.length, 0),
  };
  return {
    schema: "domain-pattern-module-evidence-audit/v1",
    root: repoRoot,
    runChecks: Boolean(runChecks),
    ok: items.every((i) => i.state === "implemented") && (!runChecks || counts.checksFailed === 0),
    counts,
    checks,
    items,
  };
}

export function planModuleScaffold({ root = process.cwd(), domain, pin = null } = {}) {
  const schema = DOMAIN_PATTERN_SCAFFOLD_SCHEMA;
  if (!nonEmptyString(domain)) return { schema, ok: false, error: "缺少 domain" };
  const { map } = loadPatternMap({ root });
  const mapRow = isObject(map) && isObject(map.domains) ? map.domains[domain] : null;
  if (isObject(mapRow?.exempt)) {
    return { schema, ok: true, domain, skipped: "exempt", pattern: null, modules: [], planned: [], upToDate: [], blocked: [] };
  }
  const bpFile = blueprintPath(root, domain);
  if (!fs.existsSync(bpFile)) return { schema, ok: false, error: `蓝图不存在：${rel(root, bpFile)}` };
  const { doc: blueprint, error } = readYaml(bpFile);
  if (error || !isObject(blueprint)) return { schema, ok: false, error: `蓝图无法解析：${error || "not an object"}` };
  const effectivePin = pin || blueprint.pattern;
  const parsed = parsePatternPin(effectivePin);
  if (!parsed) return { schema, ok: false, error: `领域 ${domain} 蓝图未声明合法 pattern` };
  const { docs } = loadPatternDocs({ root });
  const pattern = docs.find((d) => d.doc?.id === parsed.id && d.doc?.version === parsed.version)?.doc || null;
  if (!pattern) return { schema, ok: false, error: `找不到范式 ${effectivePin}` };
  const platformRegistry = loadPlatformCapabilities({ root }).doc;

  const modules = [];
  for (const module of Array.isArray(pattern.modules) ? pattern.modules : []) {
    if (!isObject(module) || !nonEmptyString(module.id)) continue;
    const artifactDir = moduleScaffoldDir({ root, domain, patternId: parsed.id, moduleId: module.id });
    const relDir = path.relative(root, artifactDir);
    const kind = module.kind;
    if (kind === "generated") {
      const file = path.join(relDir, "manifest.mjs");
      const abs = path.join(root, file);
      const existingText = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null;
      const desired = moduleManifestText({ domain, pattern, module });
      const guard = checkManagedWrite({ existingText, patternId: parsed.id, version: parsed.version, moduleId: module.id });
      const baseReadiness = existingText === null ? "missing" : /"status":\s*"pending"/.test(existingText) ? "pending" : "implemented";
      const readiness = existingText !== null && readModuleImplementation(root, path.dirname(abs), platformRegistry) ? "implemented" : baseReadiness;
      if (!guard.allowed) {
        modules.push({ moduleId: module.id, kind, responsibility: module.responsibility || "", artifacts: module.artifacts || [], file, status: "blocked", action: "refuse", reason: guard.reason, readiness });
      } else if (existingText === null) {
        modules.push({ moduleId: module.id, kind, responsibility: module.responsibility || "", artifacts: module.artifacts || [], file, status: "missing", action: "create-generated", readiness });
      } else if (existingText === desired) {
        modules.push({ moduleId: module.id, kind, responsibility: module.responsibility || "", artifacts: module.artifacts || [], file, status: "up-to-date", action: "none", readiness });
      } else {
        modules.push({ moduleId: module.id, kind, responsibility: module.responsibility || "", artifacts: module.artifacts || [], file, status: "stale", action: "rewrite-generated", readiness });
      }
    } else {
      const file = path.join(relDir, "README.md");
      const abs = path.join(root, file);
      const exists = fs.existsSync(abs);
      let readiness = "missing";
      if (exists) {
        const text = fs.readFileSync(abs, "utf8");
        readiness = readModuleImplementation(root, path.dirname(abs), platformRegistry)
          ? "implemented"
          : /由领域范式构造器创建/.test(text) && /^\s*- \[ \]/m.test(text) ? "pending" : "implemented";
      }
      modules.push({
        moduleId: module.id,
        kind,
        responsibility: module.responsibility || "",
        artifacts: module.artifacts || [],
        file,
        status: exists ? "exists" : "missing",
        action: exists ? "none" : kind === "editable" ? "create-editable" : "create-scaffold",
        readiness,
      });
    }
  }
  const planned = modules.filter((m) => m.status === "missing" || m.status === "stale").map((m) => ({ moduleId: m.moduleId, action: m.action, file: m.file }));
  const upToDate = modules.filter((m) => m.status === "exists" || m.status === "up-to-date").map((m) => ({ moduleId: m.moduleId, file: m.file }));
  const blocked = modules.filter((m) => m.status === "blocked").map((m) => ({ moduleId: m.moduleId, file: m.file, reason: m.reason }));

  const contractFile = path.join("domains", domain, "pattern-modules", parsed.id, "contract.mjs");
  const contractAbs = path.join(root, contractFile);
  const contractExisting = fs.existsSync(contractAbs) ? fs.readFileSync(contractAbs, "utf8") : null;
  const contractDesired = moduleContractText({ domain, pattern });
  const contractGuard = checkManagedWrite({
    existingText: contractExisting,
    patternId: parsed.id,
    version: parsed.version,
    moduleId: CONTRACT_MODULE_ID,
  });
  let contract;
  if (!contractGuard.allowed) {
    contract = { moduleId: CONTRACT_MODULE_ID, kind: "generated", file: contractFile, status: "blocked", action: "refuse", reason: contractGuard.reason };
    blocked.push({ moduleId: CONTRACT_MODULE_ID, file: contractFile, reason: contractGuard.reason });
  } else if (contractExisting === null) {
    contract = { moduleId: CONTRACT_MODULE_ID, kind: "generated", file: contractFile, status: "missing", action: "create-generated" };
  } else if (contractExisting === contractDesired) {
    contract = { moduleId: CONTRACT_MODULE_ID, kind: "generated", file: contractFile, status: "up-to-date", action: "none" };
  } else {
    contract = { moduleId: CONTRACT_MODULE_ID, kind: "generated", file: contractFile, status: "stale", action: "rewrite-generated" };
  }
  return {
    schema,
    ok: blocked.length === 0,
    domain,
    pattern: { id: pattern.id, version: pattern.version, name: pattern.name || "" },
    modules,
    contract,
    planned,
    upToDate,
    blocked,
  };
}

function summarizeModuleCoverage(entries = [], { skipped = null, error = null } = {}) {
  if (skipped) return { status: "exempt", total: 0, missing: 0, stale: 0, blocked: 0, exempt: 0, pending: 0, implemented: 0, planned: [] };
  if (error) return { status: "gap", total: 0, missing: 0, stale: 0, blocked: 0, exempt: 0, pending: 0, implemented: 0, planned: [], error };
  const by = (st) => entries.filter((m) => m.status === st);
  const missing = by("missing");
  const stale = by("stale");
  const blocked = by("blocked");
  const exempt = by("exempt");
  const live = entries.filter((m) => m.status !== "exempt");
  return {
    status: blocked.length > 0 ? "blocked" : missing.length + stale.length > 0 ? "gap" : "ok",
    total: entries.length,
    missing: missing.length,
    stale: stale.length,
    blocked: blocked.length,
    exempt: exempt.length,
    pending: live.filter((m) => m.readiness === "pending").length,
    implemented: live.filter((m) => m.readiness === "implemented").length,
    planned: [...missing, ...stale].map((m) => ({ moduleId: m.moduleId, action: m.action, file: m.file })),
    blockedDetails: blocked.map((m) => ({ moduleId: m.moduleId, file: m.file, reason: m.reason || "" })),
  };
}

export function applyModuleScaffold({ root = process.cwd(), domain, write = false } = {}) {
  const schema = DOMAIN_PATTERN_SCAFFOLD_SCHEMA;
  const plan = planModuleScaffold({ root, domain });
  if (plan.error || plan.skipped) {
    return { ...plan, schema, dryRun: !write, written: [], planned: plan.planned || [] };
  }
  if (!write) {
    return { schema, ok: plan.ok, domain, dryRun: true, pattern: plan.pattern, modules: plan.modules, contract: plan.contract, written: [], planned: plan.planned, upToDate: plan.upToDate, blocked: plan.blocked };
  }
  const { docs } = loadPatternDocs({ root });
  const pattern = docs.find((d) => d.doc?.id === plan.pattern.id && d.doc?.version === plan.pattern.version)?.doc || null;
  const byId = new Map((pattern?.modules || []).filter(isObject).map((m) => [m.id, m]));
  const written = [];
  const blocked = [...plan.blocked];
  const contract = plan.contract;
  if (contract && ["missing", "stale"].includes(contract.status)) {
    const abs = path.join(root, contract.file);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const existingText = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null;
    const guard = checkManagedWrite({
      existingText,
      patternId: pattern.id,
      version: pattern.version,
      moduleId: CONTRACT_MODULE_ID,
    });
    if (!guard.allowed) {
      blocked.push({ moduleId: CONTRACT_MODULE_ID, file: contract.file, reason: guard.reason });
    } else {
      fs.writeFileSync(abs, moduleContractText({ domain, pattern }), "utf8");
      written.push({ moduleId: CONTRACT_MODULE_ID, action: contract.action, file: contract.file });
    }
  }
  for (const m of plan.modules) {
    if (!["missing", "stale"].includes(m.status)) continue;
    const abs = path.join(root, m.file);
    const module = byId.get(m.moduleId);
    if (!module) continue;
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    if (m.kind === "generated") {
      const desired = moduleManifestText({ domain, pattern, module });
      const existingText = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null;
      const guard = checkManagedWrite({ existingText, patternId: pattern.id, version: pattern.version, moduleId: module.id });
      if (!guard.allowed) {
        blocked.push({ moduleId: m.moduleId, file: m.file, reason: guard.reason });
        continue;
      }
      fs.writeFileSync(abs, desired, "utf8");
      written.push({ moduleId: m.moduleId, action: m.action, file: m.file });
    } else {
      if (fs.existsSync(abs)) continue;
      const text = moduleSkeletonReadme({ domain, pattern, module });
      fs.writeFileSync(abs, text, { flag: "wx" });
      written.push({ moduleId: m.moduleId, action: m.action, file: m.file });
    }
  }
  return {
    schema,
    ok: blocked.length === 0,
    domain,
    dryRun: false,
    pattern: plan.pattern,
    modules: plan.modules,
    contract,
    written,
    planned: [],
    upToDate: plan.upToDate,
    blocked,
  };
}

export function applyAllModuleScaffolds({ root = process.cwd(), write = false } = {}) {
  const schema = DOMAIN_PATTERN_SCAFFOLD_ALL_SCHEMA;
  const catalog = loadDomainCatalog({ root });
  if (catalog.error) return { schema, ok: false, error: catalog.error, domains: [], written: 0, planned: 0, blocked: 0 };
  const validated = validateDomainPatterns({ root });
  const domains = [];
  for (const id of [...catalog.entries.keys()].sort()) {
    if (validated.exempt.includes(id)) {
      domains.push({ domain: id, skipped: "exempt" });
      continue;
    }
    domains.push(applyModuleScaffold({ root, domain: id, write }));
  }
  const ok = domains.every((d) => d.skipped || d.ok !== false);
  return {
    schema,
    ok,
    dryRun: !write,
    domains,
    written: domains.reduce((a, d) => a + (Array.isArray(d.written) ? d.written.length : 0), 0),
    planned: domains.reduce((a, d) => a + (Array.isArray(d.planned) ? d.planned.length : 0), 0),
    blocked: domains.reduce((a, d) => a + (Array.isArray(d.blocked) ? d.blocked.length : 0), 0),
  };
}


/** Module-file coverage gate across all non-exempt domains (for strict checks). */
export function collectDomainPatternModuleCoverage({ root = process.cwd() } = {}) {
  const schema = DOMAIN_PATTERN_MODULE_COVERAGE_SCHEMA;
  const catalog = loadDomainCatalog({ root });
  if (catalog.error) return { schema, ok: false, error: catalog.error, counts: {}, rows: [] };
  const { map } = loadPatternMap({ root });
  const rows = [];
  for (const id of [...catalog.entries.keys()].sort()) {
    const mapRow = isObject(map) && isObject(map.domains) ? map.domains[id] : null;
    if (isObject(mapRow?.exempt)) {
      rows.push({ domain: id, status: "exempt", pattern: null, total: 0, missing: 0, stale: 0, blocked: 0, exempt: 0 });
      continue;
    }
    const plan = planModuleScaffold({ root, domain: id });
    if (plan.error) {
      rows.push({ domain: id, status: "unpinned", pattern: null, total: 0, missing: 0, stale: 0, blocked: 0, exempt: 0, error: plan.error });
      continue;
    }
    const activeEx = activeItemExemptions(map, id);
    const exemptIds = new Set(activeEx.map((e) => e.item));
    const entries = (plan.modules || []).map((m) =>
      exemptIds.has(m.moduleId) ? { ...m, status: "exempt", originalStatus: m.status } : m,
    );
    const summary = summarizeModuleCoverage(entries);
    const c = plan.contract || null;
    const contractRaw = c?.status || "missing";
    const contractStatus = contractRaw === "up-to-date" ? "ok" : contractRaw === "blocked" ? "blocked" : "gap";
    const status = contractStatus === "blocked" || summary.status === "blocked" ? "blocked" : contractStatus === "gap" || summary.status === "gap" ? "gap" : "ok";
    rows.push({
      domain: id,
      status,
      pattern: plan.pattern ? `${plan.pattern.id}@${plan.pattern.version}` : null,
      total: summary.total,
      missing: summary.missing,
      stale: summary.stale,
      blocked: summary.blocked,
      exempt: summary.exempt,
      pending: summary.pending,
      implemented: summary.implemented,
      blockedDetails: summary.blockedDetails,
      contract: c ? { file: c.file, status: contractStatus, rawStatus: contractRaw, action: c.action, ...(c.reason ? { reason: c.reason } : {}) } : { file: null, status: "gap", rawStatus: "missing", action: "none" },
    });
  }
  const counts = {
    domains: rows.length,
    ok: rows.filter((r) => r.status === "ok").length,
    gap: rows.filter((r) => r.status === "gap" || r.status === "blocked").length,
    blocked: rows.filter((r) => r.status === "blocked").length,
    exempt: rows.filter((r) => r.status === "exempt").length,
    unpinned: rows.filter((r) => r.status === "unpinned").length,
    missing: rows.reduce((a, r) => a + (r.missing || 0), 0),
    stale: rows.reduce((a, r) => a + (r.stale || 0), 0),
    moduleBlocked: rows.reduce((a, r) => a + (r.blocked || 0), 0),
    contractGap: rows.filter((r) => r.contract && r.contract.status !== "ok").length,
    contractMissing: rows.filter((r) => r.contract?.rawStatus === "missing").length,
    contractStale: rows.filter((r) => r.contract?.rawStatus === "stale").length,
    contractBlocked: rows.filter((r) => r.contract?.rawStatus === "blocked").length,
    pending: rows.reduce((a, r) => a + (r.pending || 0), 0),
    implemented: rows.reduce((a, r) => a + (r.implemented || 0), 0),
  };
  return {
    schema,
    ok: counts.gap === 0 && counts.unpinned === 0,
    counts,
    rows,
  };
}


// ── Verification gap work orders ────────────────────────────────────────────
// Turns verify --all open gates into deterministic Tide change folders; never
// fabricates pass or auto-exempts — each change lists the concrete open gates.

export function domainPatternGapChangeId(domainId) {
  const safe = String(domainId ?? "").trim().replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!safe) throw new Error(`invalid domain id: ${JSON.stringify(domainId)}`);
  return `domain-pattern-gates-${safe}`;
}

export function collectDomainPatternGateGaps({ root = process.cwd() } = {}) {
  const portfolio = verifyAllDomainPatterns({ root });
  if (portfolio.error) return { ok: false, error: portfolio.error, domains: 0, gates: 0, gaps: [] };
  const gaps = [];
  for (const row of portfolio.rows) {
    if (!Array.isArray(row.openGates) || row.openGates.length === 0) continue;
    const report = verifyDomainPattern({ root, domain: row.domain });
    const gateById = new Map((report.gates || []).map((g) => [g.id, g]));
    const gates = row.openGates.map((open) => {
      const g = gateById.get(open.id);
      return {
        id: open.id,
        status: open.status,
        gate: g?.gate || open.id,
        detail: g?.detail || "",
      };
    });
    gaps.push({
      domain: row.domain,
      pattern: row.pattern,
      blueprint: `product-blueprints/${row.domain}.yaml`,
      gates,
    });
  }
  return {
    ok: true,
    domains: gaps.length,
    gates: gaps.reduce((a, g) => a + g.gates.length, 0),
    gaps,
  };
}

function gateGapChangeFiles(gap) {
  const changeId = domainPatternGapChangeId(gap.domain);
  const gateLines = gap.gates.map((g) => `- \`${g.id}\`（${g.status}）${g.gate}${g.detail ? `：${g.detail}` : ""}`).join("\n");
  const gateNames = gap.gates.map((g) => `${g.id}(${g.status})`).join(", ");
  const proposal = `---
domain: ${gap.domain}
generated-by: domain-pattern-gap-patrol
change-id: ${changeId}
---

# 领域范式验收缺口：${gap.domain}（${gap.pattern}）

确定性构造器（\`scripts/domain-pattern.mjs gaps\` / \`collectDomainPatternGateGaps\`）发现该领域有未过验收门：

${gateLines}

缺口必须用真实 ready 故事与带日期回执补齐，不得伪造 pass；若某项确不适用，在
\`docs/domain-patterns/domain-pattern-map.yaml\` 的 \`${gap.domain}\` 条目登记带期限
\`exemptions: [{item, reason, owner, expiresAt}]\`，由校验门与 verify 检查。
`;
  const tasks = `# 领域范式验收缺口：${gap.domain}

- [ ] 运行 \`node scripts/domain-pattern.mjs verify --domain ${gap.domain} --json\`，确认缺口：${gateNames}
- [ ] 在 \`${gap.blueprint}\` 为每个缺口补 ready 故事与带日期回执（或补真实证据脚本/回执文件）
- [ ] 如某项确不适用，在 \`docs/domain-patterns/domain-pattern-map.yaml\` 的 \`${gap.domain}\` 条目登记带期限 \`exemptions\`（reason/owner/expiresAt）
- [ ] 运行 \`node scripts/domain-pattern.mjs verify --domain ${gap.domain}\`，确认报告 ok
- [ ] 运行 \`node scripts/check-domain-patterns.mjs --strict\`
`;
  return { changeId, proposal, tasks };
}

/** Deterministically create active gate-gap changes; existing folders are never overwritten. */
export function enqueueDomainPatternGateChanges({ root = process.cwd(), gaps = [], dryRun = false } = {}) {
  const repoRoot = path.resolve(root);
  const enqueued = [];
  const existing = [];
  const wouldEnqueue = [];
  for (const gap of [...gaps].sort((a, b) => a.domain.localeCompare(b.domain))) {
    const files = gateGapChangeFiles(gap);
    const changeDir = path.join(repoRoot, "openspec", "changes", files.changeId);
    if (fs.existsSync(changeDir)) {
      existing.push({ domainId: gap.domain, changeId: files.changeId, path: path.relative(repoRoot, changeDir) });
      continue;
    }
    if (dryRun) {
      wouldEnqueue.push({ domainId: gap.domain, changeId: files.changeId, path: path.relative(repoRoot, changeDir) });
      continue;
    }
    fs.mkdirSync(changeDir, { recursive: true });
    fs.writeFileSync(path.join(changeDir, "proposal.md"), files.proposal);
    fs.writeFileSync(path.join(changeDir, "tasks.md"), files.tasks);
    enqueued.push({ domainId: gap.domain, changeId: files.changeId, path: path.relative(repoRoot, changeDir) });
  }
  return { enqueued, existing, wouldEnqueue };
}
