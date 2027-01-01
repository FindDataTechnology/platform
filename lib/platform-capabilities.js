// ── Platform Capabilities (平台能力注册中心) ───────────────────────────────
//
// Single source of truth for platform-owned abilities/infrastructure that
// domain patterns may bind to. Each capability lists canonical implementation
// files and the exported symbols that prove the capability is real.
//
// No network, no model calls. Tests: lib/platform-capabilities.test.mjs.

import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";

export const PLATFORM_CAPABILITIES_SCHEMA = "platform-capabilities/v1";
export const PLATFORM_CAPABILITIES_FILE = "docs/domain-patterns/platform-capabilities.yaml";
const CAPABILITY_ID_RE = /^[a-z][a-z0-9-]*$/;

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function normalizeRelPath(value) {
  return value.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function resolveWithin(root, relPath) {
  const base = path.resolve(root);
  const abs = path.resolve(base, relPath);
  if (abs !== base && !abs.startsWith(`${base}${path.sep}`)) return null;
  return abs;
}

function implementationFile(absPath) {
  let stat;
  try {
    stat = fs.statSync(absPath);
  } catch {
    return null;
  }
  if (stat.isFile()) return absPath;
  if (stat.isDirectory()) {
    for (const indexName of ["index.js", "index.mjs"]) {
      const candidate = path.join(absPath, indexName);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    }
  }
  return null;
}

function fileExportsSymbol(text, symbol) {
  const escaped = escapeRegExp(symbol);
  const declared = new RegExp(`export\\s+(?:async\\s+)?(?:function|const|let|var|class)\\s+${escaped}\\b`);
  const namedExport = new RegExp(`export\\s*\\{[^}]*\\b${escaped}\\b`);
  return declared.test(text) || namedExport.test(text);
}

/** Load the platform capability registry document. */
export function loadPlatformCapabilities({ root = process.cwd() } = {}) {
  const file = path.join(root, PLATFORM_CAPABILITIES_FILE);
  if (!fs.existsSync(file)) {
    return { doc: null, error: { code: "PLATFORM_CAPABILITIES_MISSING", file: PLATFORM_CAPABILITIES_FILE, message: "平台能力注册表不存在" } };
  }
  try {
    const doc = yaml.load(fs.readFileSync(file, "utf8"));
    return { doc, error: null };
  } catch (error) {
    return { doc: null, error: { code: "PLATFORM_CAPABILITIES_YAML_INVALID", file: PLATFORM_CAPABILITIES_FILE, message: String(error?.message || error) } };
  }
}

/** Structural + implementation/export validation of the registry itself. */
export function validatePlatformCapabilities({ root = process.cwd() } = {}) {
  const errors = [];
  const pushErr = (code, message, file = PLATFORM_CAPABILITIES_FILE) => errors.push({ code, file, message });
  const { doc, error } = loadPlatformCapabilities({ root });
  if (error) {
    errors.push(error);
    return { ok: false, errors, doc: null, counts: { capabilities: 0, implementations: 0, exports: 0 }, capabilityIds: [] };
  }
  if (!isPlainObject(doc) || doc.schema !== PLATFORM_CAPABILITIES_SCHEMA || !isPlainObject(doc.capabilities)) {
    pushErr("PLATFORM_CAPABILITIES_SCHEMA_INVALID", `平台能力注册表必须是 ${PLATFORM_CAPABILITIES_SCHEMA} 且含 capabilities 映射`);
    return { ok: false, errors, doc: null, counts: { capabilities: 0, implementations: 0, exports: 0 }, capabilityIds: [] };
  }

  const capabilityIds = Object.keys(doc.capabilities);
  if (capabilityIds.length === 0) {
    pushErr("PLATFORM_CAPABILITIES_EMPTY", "平台能力注册表 capabilities 不能为空");
  }

  let implementationsCount = 0;
  let exportsCount = 0;
  for (const [capabilityId, entry] of Object.entries(doc.capabilities)) {
    const at = `capabilities.${capabilityId}`;
    if (!CAPABILITY_ID_RE.test(capabilityId)) {
      pushErr("PLATFORM_CAPABILITY_ID_INVALID", `${at}: 能力 id 必须是 kebab-case（${CAPABILITY_ID_RE}）`);
    }
    if (!isPlainObject(entry)) {
      pushErr("PLATFORM_CAPABILITY_INVALID", `${at}: 能力条目必须是对象`);
      continue;
    }
    for (const field of ["name", "purpose", "owner"]) {
      if (!nonEmptyString(entry[field])) {
        pushErr("PLATFORM_CAPABILITY_FIELD_MISSING", `${at}.${field}: 必须是非空字符串`);
      }
    }
    if (!Array.isArray(entry.implementations) || entry.implementations.length === 0) {
      pushErr("PLATFORM_CAPABILITY_IMPLEMENTATIONS_MISSING", `${at}.implementations: 必须是非空数组`);
      continue;
    }
    const seenPaths = new Set();
    entry.implementations.forEach((impl, index) => {
      const implAt = `${at}.implementations[${index}]`;
      if (!isPlainObject(impl) || !nonEmptyString(impl.path)) {
        pushErr("PLATFORM_CAPABILITY_IMPLEMENTATION_INVALID", `${implAt}: 必须有 path`);
        return;
      }
      implementationsCount += 1;
      const relPath = normalizeRelPath(impl.path.trim());
      if (seenPaths.has(relPath)) {
        pushErr("PLATFORM_CAPABILITY_IMPLEMENTATION_DUPLICATE", `${implAt}: 实现路径「${relPath}」重复`);
        return;
      }
      seenPaths.add(relPath);
      const abs = resolveWithin(root, relPath);
      if (!abs) {
        pushErr("PLATFORM_CAPABILITY_PATH_INVALID", `${implAt}: 实现路径「${relPath}」越出仓库范围`);
        return;
      }
      const file = implementationFile(abs);
      if (!file) {
        pushErr("PLATFORM_CAPABILITY_PATH_MISSING", `${implAt}: 实现路径「${relPath}」不存在或缺少 index.js/index.mjs`);
        return;
      }
      if (!Array.isArray(impl.exports) || impl.exports.length === 0 || impl.exports.some((name) => !nonEmptyString(name))) {
        pushErr("PLATFORM_CAPABILITY_EXPORTS_INVALID", `${implAt}.exports: 必须是非空字符串数组`);
        return;
      }
      const text = fs.readFileSync(file, "utf8");
      for (const symbol of impl.exports) {
        exportsCount += 1;
        if (!fileExportsSymbol(text, symbol.trim())) {
          pushErr("PLATFORM_CAPABILITY_EXPORT_MISSING", `${implAt}: 「${relPath}」没有导出符号「${symbol}」`);
        }
      }
    });
  }

  return {
    ok: errors.length === 0,
    errors,
    doc,
    counts: { capabilities: capabilityIds.length, implementations: implementationsCount, exports: exportsCount },
    capabilityIds,
  };
}

/** Map capability id -> canonical implementation path set (normalized). */
export function capabilityCanonicalPaths(registryDoc) {
  const out = new Map();
  if (!isPlainObject(registryDoc?.capabilities)) return out;
  for (const [capabilityId, entry] of Object.entries(registryDoc.capabilities)) {
    const paths = new Set();
    for (const impl of Array.isArray(entry?.implementations) ? entry.implementations : []) {
      if (isPlainObject(impl) && nonEmptyString(impl.path)) paths.add(normalizeRelPath(impl.path.trim()));
    }
    out.set(capabilityId, paths);
  }
  return out;
}

/**
 * Check a module's platform binding evidence against the registry:
 * - capability must be registered;
 * - at least one evidence entry must be a repo path pointing to one of the
 *   capability's canonical implementation paths.
 */
export function capabilityEvidenceMatches(registryDoc, capability, evidence = []) {
  const canonical = capabilityCanonicalPaths(registryDoc).get(capability);
  if (!canonical || canonical.size === 0) {
    return { ok: false, reason: `能力「${capability}」未在平台能力注册表登记` };
  }
  const pathEntries = [];
  for (const entry of Array.isArray(evidence) ? evidence : []) {
    if (!nonEmptyString(entry)) continue;
    const raw = entry.trim();
    if (raw.startsWith("story:") || raw.startsWith("external:")) continue;
    const relPath = raw.startsWith("path:") ? raw.slice("path:".length).trim() : raw;
    if (!relPath) continue;
    pathEntries.push(normalizeRelPath(relPath));
  }
  const hit = pathEntries.find((p) => canonical.has(p));
  if (!hit) {
    return {
      ok: false,
      reason: `能力「${capability}」绑定证据未指向登记实现（允许：${[...canonical].join(", ")}）`,
    };
  }
  return { ok: true, path: hit };
}
