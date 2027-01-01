// Tide development-mode plugins (tide-development-mode/1).
//
// A development mode is a small, repo-local plugin under `modes/<id>/`:
//   - mode.json declares how a sprint is planned (sources / selection / groupBy),
//     defaults for execution, the auxiliary materials to inject into prompts,
//     optional document deliverables pinned to exact object-template versions,
//     and an optional `method` block (stages / gates / roles) that names the
//     engineering philosophy behind those stages;
//   - materials live beside the manifest and are snapshotted into the sprint
//     record at plan time so a run is reproducible even if the repo moves on.
//   - documents are declarations pinned to exact object-template versions;
//     when `objects/registry/index.json` exists in the repo, mode validation
//     checks every pin against that registry (id, version, digest, deprecation);
//     `format: "object"` documents are validated as object instances at runtime.
//   - method is also declarative: its stages/gates are snapshotted, exposed to
//     the board/API, and injected into packet prompts; no second scheduler.
//
// The sprint kernel (worktrees, slots, quota continue, integration, landing,
// board/API) stays shared. Modes only declare differences.

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { normalizeMethod, summarizeMethod } from "./development-methods.js";
import { validateModeDocumentTemplates } from "./development-doc-objects.js";
import { DEFAULT_TIDE_CONCURRENCY, resolveSprintCapacityLimit } from "./tide-concurrency.js";
import { resolveGovernance } from "./workflow-templates.js";

export const DEV_MODE_SCHEMA = "tide-development-mode/1";
export const DOCUMENT_SCOPE_VALUES = Object.freeze(["domain", "packet", "run"]);
export const DEV_MODE_SNAPSHOT_SCHEMA = "tide-development-mode-snapshot/1";
export const DEFAULT_DEV_MODE_ID = "fast-sprint";

const ID_RE = /^[a-z][a-z0-9-]{1,63}$/;
const MATERIAL_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const DOCUMENT_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const DOCUMENT_STAGE_RE = /^[a-z][a-z0-9-]{0,31}$/;
const DOCUMENT_CONDITION_RE = /^[a-z][a-z0-9_-]{0,63}$/;
const DOCUMENT_SCOPES = new Set(["domain", "packet", "run"]);
const TEMPLATE_ID_RE = /^[a-z][a-z0-9-]{1,63}$/;
const TEMPLATE_VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const TEMPLATE_DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const DOCUMENT_PATH_RE = /^[A-Za-z0-9._/{}-]+$/;
const MAX_DOCUMENTS = 32;
const VALID_SOURCES = new Set(["blueprints", "changes", "domain-patterns"]);
const VALID_SELECTION = new Set(["round-robin", "priority"]);
const VALID_GROUP_BY = new Set(["blueprint", "source", "change", "story", "domain"]);
const ORCHESTRATION_STRATEGIES = new Set(["batch", "per-item", "scope-stream", "exploration-round"]);
const STRATEGY_DEFAULTS = {
  batch: { label: "Sprint", workUnit: "story", timebox: "sprint" },
  "per-item": { label: "工作项", workUnit: "item", timebox: "none" },
  "scope-stream": { label: "领域工作流", workUnit: "domain-cycle", timebox: "none" },
  "exploration-round": { label: "探索轮", workUnit: "hypothesis", timebox: "none" },
};
const MAX_MATERIAL_CHARS = 20_000;
const MAX_TOTAL_MATERIAL_CHARS = 40_000;
const MAX_INHERITANCE_DEPTH = 8;

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sha256(text) {
  return createHash("sha256").update(String(text ?? ""), "utf8").digest("hex");
}

function relativeInside(root, target) {
  const absRoot = path.resolve(root);
  const absTarget = path.resolve(target);
  if (!absTarget.startsWith(absRoot + path.sep)) return null;
  return path.relative(absRoot, absTarget).split(path.sep).join("/");
}

function modeError(code, message, details = null) {
  const err = new Error(message);
  err.code = code;
  if (details) err.details = details;
  return err;
}

const BUILTIN_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUILTIN_MODES_DIR = path.join(BUILTIN_REPO_ROOT, "modes");

function hasDevModes(dir) {
  return Boolean(dir) && fs.existsSync(path.join(dir, DEFAULT_DEV_MODE_ID, "mode.json"));
}

export function resolveDevModesDir({ repoRoot = null, dir = null, env = process.env } = {}) {
  if (dir) return path.resolve(dir);
  const fromEnv = env?.FACET_DEV_MODES_DIR || env?.TIDE_DEV_MODES_DIR;
  if (fromEnv && String(fromEnv).trim()) return path.resolve(String(fromEnv).trim());
  if (repoRoot) {
    const local = path.resolve(String(repoRoot), "modes");
    // 显式 repoRoot 下有 modes/ 目录就认它（即使不是完整的仓库布局，例如测试夹具），
    // 只有业务仓根本没有 modes/ 时才回退到运行时内置 modes。
    if (fs.existsSync(local)) return local;
  }
  if (hasDevModes(BUILTIN_MODES_DIR)) return BUILTIN_MODES_DIR;
  if (repoRoot) return path.resolve(String(repoRoot), "modes");
  return path.resolve(process.cwd(), "modes");
}

function normalizePlanning(raw, errors, { env = process.env } = {}) {
  const capacityLimit = resolveSprintCapacityLimit(env);
  if (!isPlainObject(raw)) {
    errors.push("planning must be an object");
    return { sources: [], selection: "round-robin", groupBy: "blueprint", capacity: Math.min(DEFAULT_TIDE_CONCURRENCY, capacityLimit), limit: Math.min(DEFAULT_TIDE_CONCURRENCY, capacityLimit) };
  }
  const rawSources = Array.isArray(raw.sources) ? raw.sources.map((s) => String(s ?? "").trim()).filter(Boolean) : [];
  if (!rawSources.length) errors.push("planning.sources must contain at least one of blueprints, changes");
  for (const source of rawSources) {
    if (!VALID_SOURCES.has(source)) errors.push(`planning.sources contains unsupported source: ${source}`);
  }
  const selection = String(raw.selection ?? "round-robin").trim() || "round-robin";
  if (!VALID_SELECTION.has(selection)) errors.push(`planning.selection must be one of ${[...VALID_SELECTION].join(", ")}`);
  const groupBy = String(raw.groupBy ?? "blueprint").trim() || "blueprint";
  if (!VALID_GROUP_BY.has(groupBy)) errors.push(`planning.groupBy must be one of ${[...VALID_GROUP_BY].join(", ")}`);
  const capacity = raw.capacity === undefined ? Math.min(DEFAULT_TIDE_CONCURRENCY, capacityLimit) : Number(raw.capacity);
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > capacityLimit) errors.push(`planning.capacity must be an integer in 1..${capacityLimit}`);
  const limit = raw.limit === undefined ? capacity : Number(raw.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) errors.push("planning.limit must be an integer in 1..200");
  return {
    sources: [...new Set(rawSources)],
    selection,
    groupBy,
    capacity: Number.isInteger(capacity) && capacity >= 1 && capacity <= capacityLimit ? capacity : Math.min(DEFAULT_TIDE_CONCURRENCY, capacityLimit),
    limit: Number.isInteger(limit) && limit >= 1 && limit <= 200 ? limit : Math.min(DEFAULT_TIDE_CONCURRENCY, capacityLimit),
  };
}

function normalizeOrchestration(raw, errors, { planning = null } = {}) {
  if (raw !== undefined && !isPlainObject(raw)) {
    errors.push("orchestration must be an object when provided");
    return null;
  }
  const src = isPlainObject(raw) ? raw : {};
  const strategy = String(src.strategy ?? "batch").trim() || "batch";
  if (!ORCHESTRATION_STRATEGIES.has(strategy)) {
    errors.push(`orchestration.strategy must be one of ${[...ORCHESTRATION_STRATEGIES].join(", ")}`);
  }
  const defaults = STRATEGY_DEFAULTS[strategy] ?? STRATEGY_DEFAULTS.batch;
  const label = typeof src.label === "string" && src.label.trim() ? src.label.trim().slice(0, 40) : defaults.label;
  const workUnit = typeof src.workUnit === "string" && src.workUnit.trim() ? src.workUnit.trim().slice(0, 64) : defaults.workUnit;
  const timebox = src.timebox === undefined ? defaults.timebox : String(src.timebox).trim();
  if (!["sprint", "none"].includes(timebox)) errors.push("orchestration.timebox must be sprint or none");
  const fallbackMax = strategy === "per-item" ? 1 : Math.max(1, Math.min(200, Number(planning?.limit) || Number(planning?.capacity) || DEFAULT_TIDE_CONCURRENCY));
  const maxItems = src.maxItems === undefined ? fallbackMax : Number(src.maxItems);
  if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > 200) errors.push("orchestration.maxItems must be an integer in 1..200");
  if (strategy === "per-item" && Number.isInteger(maxItems) && maxItems !== 1) errors.push("orchestration.maxItems must be 1 for per-item strategy");
  const description = typeof src.description === "string" ? src.description.trim().slice(0, 1000) : "";
  return {
    strategy,
    label,
    workUnit,
    timebox,
    maxItems: Number.isInteger(maxItems) ? maxItems : fallbackMax,
    ...(description ? { description } : {}),
  };
}

function normalizeCentralVerify(raw, errors) {
  if (raw === undefined || raw === null) return null;
  if (!isPlainObject(raw)) {
    errors.push("execution.centralVerify must be an object when provided");
    return null;
  }
  const command = String(raw.command ?? "").trim();
  if (!command) errors.push("execution.centralVerify.command must be a non-empty string");
  const timeoutMs = raw.timeoutMs === undefined ? 1_800_000 : Number(raw.timeoutMs);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 60_000 || timeoutMs > 7_200_000) {
    errors.push("execution.centralVerify.timeoutMs must be an integer in 60000..7200000");
  }
  const batchSize = raw.batchSize === undefined ? 6 : Number(raw.batchSize);
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 200) {
    errors.push("execution.centralVerify.batchSize must be an integer in 1..200");
  }
  const required = raw.required === undefined ? true : Boolean(raw.required);
  if (!command) return null;
  return {
    command,
    timeoutMs: Number.isInteger(timeoutMs) ? timeoutMs : 1_800_000,
    batchSize: Number.isInteger(batchSize) ? batchSize : 6,
    required,
  };
}

function normalizeExecution(raw, errors) {
  if (raw !== undefined && !isPlainObject(raw)) errors.push("execution must be an object when provided");
  const src = isPlainObject(raw) ? raw : {};
  const harness = String(src.harness ?? "doubao-acp").trim() || "doubao-acp";
  const autoIntegrate = Boolean(src.autoIntegrate);
  if (src.autoLand === true) {
    errors.push("execution.autoLand is not supported: landing main requires batch CI evidence and an explicit `facet sprint release` approval");
  }
  const autoLand = false;
  const landRemote = String(src.landRemote ?? "gitee").trim() || "gitee";
  const timeoutMs = src.timeoutMs === undefined ? 1_800_000 : Number(src.timeoutMs);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 7_200_000) {
    errors.push("execution.timeoutMs must be an integer in 1000..7200000");
  }
  const centralVerify = normalizeCentralVerify(src.centralVerify, errors);
  return {
    harness,
    autoIntegrate,
    autoLand,
    landRemote,
    timeoutMs: Number.isInteger(timeoutMs) ? timeoutMs : 1_800_000,
    ...(centralVerify ? { centralVerify } : {}),
  };
}

function normalizePrompt(raw, errors) {
  if (raw !== undefined && !isPlainObject(raw)) errors.push("prompt must be an object when provided");
  const src = isPlainObject(raw) ? raw : {};
  const role = typeof src.role === "string" && src.role.trim() ? src.role.trim() : null;
  const resultMarker = typeof src.resultMarker === "string" && src.resultMarker.trim() ? src.resultMarker.trim() : null;
  const constraints = [];
  if (src.constraints !== undefined) {
    if (!Array.isArray(src.constraints)) errors.push("prompt.constraints must be an array of strings");
    else {
      for (const item of src.constraints) {
        if (typeof item !== "string" || !item.trim()) errors.push("prompt.constraints items must be non-empty strings");
        else constraints.push(item.trim());
      }
    }
  }
  return { role, constraints, resultMarker };
}

function loadMaterials(raw, { modeDir, repoRoot, errors, allowedStages = null }) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    errors.push("materials must be an array when provided");
    return [];
  }
  const seen = new Set();
  const out = [];
  let totalChars = 0;
  for (let index = 0; index < raw.length; index += 1) {
    const item = raw[index];
    const prefix = `materials[${index}]`;
    if (!isPlainObject(item)) {
      errors.push(`${prefix} must be an object`);
      continue;
    }
    const id = String(item.id ?? "").trim();
    const title = String(item.title ?? "").trim();
    if (!MATERIAL_ID_RE.test(id)) errors.push(`${prefix}.id must match ${MATERIAL_ID_RE}`);
    if (seen.has(id)) errors.push(`${prefix}.id duplicates another material: ${id}`);
    if (!title) errors.push(`${prefix}.title must be a non-empty string`);
    let stages = null;
    if (item.stages !== undefined) {
      if (!Array.isArray(item.stages) || item.stages.length === 0) {
        errors.push(`${prefix}.stages must be a non-empty array of stage ids when provided`);
      } else {
        stages = [];
        const seenStages = new Set();
        for (const rawStage of item.stages) {
          const stageId = String(rawStage ?? "").trim();
          if (!stageId) {
            errors.push(`${prefix}.stages items must be non-empty strings`);
            continue;
          }
          if (seenStages.has(stageId)) continue;
          if (allowedStages && !allowedStages.has(stageId)) {
            errors.push(`${prefix}.stages references unknown stage: ${stageId}`);
          }
          seenStages.add(stageId);
          stages.push(stageId);
        }
      }
    }
    const hasFile = typeof item.file === "string" && item.file.trim();
    const hasText = typeof item.text === "string" && item.text.trim();
    if (hasFile === hasText) {
      errors.push(`${prefix} must provide exactly one of file or text`);
      continue;
    }
    let content = "";
    let fileRel = null;
    if (hasFile) {
      const rawFile = item.file.trim();
      if (path.isAbsolute(rawFile)) {
        errors.push(`${prefix}.file must be relative to the mode directory`);
        continue;
      }
      const target = path.resolve(modeDir, rawFile);
      const inside = relativeInside(modeDir, target);
      if (!inside) {
        errors.push(`${prefix}.file escapes the mode directory: ${rawFile}`);
        continue;
      }
      let stat = null;
      try { stat = fs.statSync(target); } catch { /* handled below */ }
      if (!stat || !stat.isFile()) {
        errors.push(`${prefix}.file does not exist: ${rawFile}`);
        continue;
      }
      try { content = fs.readFileSync(target, "utf8"); } catch (err) {
        errors.push(`${prefix}.file is unreadable: ${rawFile} (${err?.message ?? err})`);
        continue;
      }
      fileRel = relativeInside(repoRoot, target) || relativeInside(modeDir, target) || rawFile;
    } else {
      content = String(item.text);
    }
    const normalizedContent = content.replace(/\r\n/g, "\n").trim();
    if (!normalizedContent) {
      errors.push(`${prefix} content must not be empty`);
      continue;
    }
    if (normalizedContent.length > MAX_MATERIAL_CHARS) {
      errors.push(`${prefix} content is too long (${normalizedContent.length} > ${MAX_MATERIAL_CHARS} chars)`);
      continue;
    }
    totalChars += normalizedContent.length;
    if (totalChars > MAX_TOTAL_MATERIAL_CHARS) {
      errors.push(`materials total content is too long (> ${MAX_TOTAL_MATERIAL_CHARS} chars)`);
      break;
    }
    seen.add(id);
    out.push({
      id,
      title,
      file: fileRel,
      ...(stages && stages.length ? { stages } : {}),
      content: normalizedContent,
      chars: normalizedContent.length,
      sha256: sha256(normalizedContent),
    });
  }
  return out;
}

export function normalizeDocuments(raw, errors) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    errors.push("documents must be an array when provided");
    return [];
  }
  if (raw.length > MAX_DOCUMENTS) errors.push(`documents must contain at most ${MAX_DOCUMENTS} entries`);
  const seen = new Set();
  const out = [];
  for (let index = 0; index < raw.length; index += 1) {
    const item = raw[index];
    const prefix = `documents[${index}]`;
    if (!isPlainObject(item)) {
      errors.push(`${prefix} must be an object`);
      continue;
    }
    const id = String(item.id ?? "").trim();
    if (!DOCUMENT_ID_RE.test(id)) errors.push(`${prefix}.id must match ${DOCUMENT_ID_RE}`);
    if (id) {
      if (seen.has(id)) errors.push(`${prefix}.id duplicates another document: ${id}`);
      seen.add(id);
    }
    const hasTitle = item.title !== undefined;
    const title = typeof item.title === "string" ? item.title.trim() : "";
    if (hasTitle && !title) errors.push(`${prefix}.title must be a non-empty string when provided`);
    const stage = String(item.stage ?? "").trim();
    if (!DOCUMENT_STAGE_RE.test(stage)) errors.push(`${prefix}.stage must match ${DOCUMENT_STAGE_RE}`);
    if (typeof item.required !== "boolean") errors.push(`${prefix}.required must be a boolean`);
    let scope = "packet";
    if (item.scope !== undefined) {
      scope = String(item.scope ?? "").trim();
      if (!DOCUMENT_SCOPES.has(scope)) errors.push(`${prefix}.scope must be one of domain|packet|run when provided`);
    }
    let when = null;
    if (item.when !== undefined) {
      when = String(item.when ?? "").trim();
      if (!DOCUMENT_CONDITION_RE.test(when)) errors.push(`${prefix}.when must match ${DOCUMENT_CONDITION_RE} when provided`);
    }
    let docPath = null;
    if (item.path !== undefined) {
      docPath = String(item.path ?? "").trim();
      if (!docPath) errors.push(`${prefix}.path must be a non-empty string when provided`);
      else if (!DOCUMENT_PATH_RE.test(docPath) || docPath.startsWith("/") || docPath.includes("..")) {
        errors.push(`${prefix}.path must be a relative path without ".." or absolute prefixes`);
        docPath = null;
      } else if (docPath.length > 300) {
        errors.push(`${prefix}.path is too long (${docPath.length} > 300 chars)`);
        docPath = null;
      }
    }
    let format = "file";
    if (item.format !== undefined) {
      format = String(item.format ?? "").trim();
      if (!["file", "object"].includes(format)) errors.push(`${prefix}.format must be "file" or "object" when provided`);
    }
    if (format === "object" && !docPath) errors.push(`${prefix}.format=object requires a relative output path`);
    const template = item.template;
    if (!isPlainObject(template)) {
      errors.push(`${prefix}.template must be an object with pinned id, version and digest (not @latest)`);
      continue;
    }
    const templateId = String(template.id ?? "").trim();
    const templateVersion = String(template.version ?? "").trim();
    const templateDigest = String(template.digest ?? "").trim();
    if (!TEMPLATE_ID_RE.test(templateId)) errors.push(`${prefix}.template.id must match ${TEMPLATE_ID_RE}`);
    if (!TEMPLATE_VERSION_RE.test(templateVersion)) errors.push(`${prefix}.template.version must be an exact semver version (for example 1.0.0)`);
    if (!TEMPLATE_DIGEST_RE.test(templateDigest)) errors.push(`${prefix}.template.digest must be sha256:<64 lowercase hex>`);
    out.push({
      id,
      title: title || id,
      stage,
      scope,
      required: Boolean(item.required),
      ...(when ? { when } : {}),
      ...(docPath ? { path: docPath } : {}),
      format,
      template: {
        id: templateId,
        version: templateVersion,
        digest: templateDigest,
      },
    });
  }
  return out;
}


function deepMergePlain(base, override) {
  if (!isPlainObject(base) || !isPlainObject(override)) return override === undefined ? base : override;
  const out = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    out[key] = isPlainObject(value) && isPlainObject(base[key]) ? deepMergePlain(base[key], value) : value;
  }
  return out;
}

function mergeByIdDeep(baseList, overrideList) {
  if (!Array.isArray(overrideList)) return overrideList;
  const out = (Array.isArray(baseList) ? baseList : []).map((item) => (isPlainObject(item) ? { ...item } : item));
  const index = new Map();
  out.forEach((item, i) => {
    if (isPlainObject(item) && typeof item.id === "string") index.set(item.id, i);
  });
  for (const item of overrideList) {
    if (!isPlainObject(item)) {
      out.push(item);
      continue;
    }
    const id = typeof item.id === "string" ? item.id.trim() : "";
    if (id && index.has(id)) {
      out[index.get(id)] = deepMergePlain(out[index.get(id)], item);
    } else {
      if (id) index.set(id, out.length);
      out.push(item);
    }
  }
  return out;
}

function mergeInheritedMaterials(baseMaterials, rawMaterials, { modeDir, repoRoot, errors, allowedStages = null }) {
  const out = (Array.isArray(baseMaterials) ? baseMaterials : []).map((item) => ({ ...item }));
  if (rawMaterials === undefined) return out;
  const child = loadMaterials(rawMaterials, { modeDir, repoRoot, errors, allowedStages });
  const index = new Map(out.map((item, i) => [item.id, i]));
  for (const item of child) {
    if (index.has(item.id)) out[index.get(item.id)] = item;
    else {
      index.set(item.id, out.length);
      out.push(item);
    }
  }
  const totalChars = out.reduce((sum, item) => sum + (Number(item.chars) || 0), 0);
  if (totalChars > MAX_TOTAL_MATERIAL_CHARS) errors.push(`materials total content is too long (> ${MAX_TOTAL_MATERIAL_CHARS} chars)`);
  return out;
}

function mergeInheritedDocuments(baseDocuments, rawDocuments, errors) {
  const base = (Array.isArray(baseDocuments) ? baseDocuments : []).map((item) => ({
    ...item,
    ...(item?.template ? { template: { ...item.template } } : {}),
  }));
  if (rawDocuments === undefined) return base;
  if (!Array.isArray(rawDocuments)) {
    errors.push("documents must be an array when provided");
    return base;
  }
  const out = base.map((item) => ({ ...item, ...(item.template ? { template: { ...item.template } } : {}) }));
  const index = new Map(out.map((item, i) => [item?.id, i]));
  for (const item of rawDocuments) {
    if (!isPlainObject(item)) {
      out.push(item);
      continue;
    }
    const id = item.id === undefined ? "" : String(item.id).trim();
    if (id && index.has(id)) {
      const existing = out[index.get(id)];
      const mergedTemplate = isPlainObject(item.template)
        ? { ...(existing.template ?? {}), ...item.template }
        : (item.template !== undefined ? item.template : existing.template);
      out[index.get(id)] = { ...existing, ...item, ...(mergedTemplate !== undefined ? { template: mergedTemplate } : {}) };
    } else {
      if (id) index.set(id, out.length);
      out.push(item);
    }
  }
  return normalizeDocuments(out, errors);
}

function mergeInheritedMethod(baseMethod, rawMethod, { errors = [], documents = [] } = {}) {
  if (rawMethod === undefined) return baseMethod ?? null;
  if (!isPlainObject(rawMethod)) {
    errors.push("method must be an object when provided");
    return baseMethod ?? null;
  }
  const base = isPlainObject(baseMethod) ? baseMethod : null;
  const merged = base ? { ...base, ...rawMethod } : { ...rawMethod };
  if (base) {
    for (const field of ["stages", "gates", "roles"]) {
      if (rawMethod[field] !== undefined) merged[field] = mergeByIdDeep(base[field] ?? [], rawMethod[field]);
    }
    if (rawMethod.bindings !== undefined) {
      merged.bindings = isPlainObject(rawMethod.bindings)
        ? deepMergePlain(base.bindings ?? {}, rawMethod.bindings)
        : rawMethod.bindings;
    }
  }
  return normalizeMethod(merged, { errors, documents });
}

function validateInheritedManifest(manifest, base, { modeId, modeDir, repoRoot, env = process.env }) {
  const errors = [];
  if (!isPlainObject(manifest)) return { ok: false, errors: ["mode.json must be a JSON object"], normalized: null };
  if (manifest.schema !== DEV_MODE_SCHEMA) errors.push(`schema must be ${DEV_MODE_SCHEMA}`);
  const id = String(manifest.id ?? "").trim();
  if (!ID_RE.test(id)) errors.push("id must match /^[a-z][a-z0-9-]{1,63}$/");
  if (id !== modeId) errors.push(`manifest id (${id || "missing"}) must match folder name (${modeId})`);
  const extendsId = String(manifest.extends ?? "").trim();
  if (!ID_RE.test(extendsId)) errors.push("extends must match /^[a-z][a-z0-9-]{1,63}$/");
  if (extendsId === id) errors.push("a development mode cannot extend itself");
  const name = typeof manifest.name === "string" ? manifest.name.trim() : base.name;
  if (!name) errors.push("name must be a non-empty string");
  const version = manifest.version === undefined ? base.version : String(manifest.version).trim();
  if (!version) errors.push("version must not be empty");
  const description = manifest.description === undefined
    ? (base.description ?? "")
    : (typeof manifest.description === "string" ? manifest.description.trim() : "");
  const planning = normalizePlanning(deepMergePlain(base.planning, manifest.planning), errors, { env });
  const orchestration = normalizeOrchestration(deepMergePlain(base.orchestration, manifest.orchestration), errors, { planning });
  const execution = normalizeExecution(deepMergePlain(base.execution, manifest.execution), errors);
  const prompt = normalizePrompt(deepMergePlain(base.prompt, manifest.prompt), errors);
  const documents = mergeInheritedDocuments(base.documents, manifest.documents, errors);
  validateModeDocumentTemplates(documents, { repoRoot, errors });
  const method = mergeInheritedMethod(base.method, manifest.method, { errors, documents });
  const allowedStages = new Set((Array.isArray(method?.stages) ? method.stages : []).map((s) => s.id));
  const materials = mergeInheritedMaterials(base.materials, manifest.materials, { modeDir, repoRoot, errors, allowedStages });
  const baseGovernanceSpec = isPlainObject(base.governance)
    ? {
      template: base.governance.template,
      params: {
        ...(base.governance.stateMachine ? { stateMachine: base.governance.stateMachine } : {}),
        ...(base.governance.verification ? { verification: base.governance.verification } : {}),
        ...(base.governance.release ? { release: base.governance.release } : {}),
        ...(base.governance.worktree ? { worktree: base.governance.worktree } : {}),
        ...(base.governance.recovery ? { recovery: base.governance.recovery } : {}),
        ...(base.governance.preflight ? { preflight: base.governance.preflight } : {}),
      },
    }
    : { template: null, params: {} };
  const childGov = isPlainObject(manifest.governance) ? manifest.governance : {};
  const mergedGovSpec = {
    ...(childGov.template !== undefined ? { template: childGov.template } : baseGovernanceSpec.template ? { template: baseGovernanceSpec.template } : {}),
    ...(childGov.version !== undefined ? { version: childGov.version } : {}),
    params: deepMergePlain(baseGovernanceSpec.params, isPlainObject(childGov.params) ? childGov.params : {}),
  };
  const govResult = resolveGovernance({ governance: mergedGovSpec, strategy: orchestration?.strategy, repoRoot, env, modeId: id });
  if (!govResult.ok) for (const e of govResult.errors) errors.push(`governance: ${e}`);
  if (manifest.default !== undefined && typeof manifest.default !== "boolean") errors.push("default must be a boolean when provided");
  return {
    ok: errors.length === 0,
    errors,
    normalized: {
      id,
      name,
      description,
      version,
      planning,
      orchestration,
      execution,
      prompt,
      materials,
      documents,
      method,
      governance: govResult.ok ? govResult.governance : null,
      default: manifest.default === true,
      extends: extendsId,
      lineage: [...(Array.isArray(base.lineage) ? base.lineage : [base.id]), id],
    },
  };
}

export function validateDevModeManifest(manifest, { expectedId = null, modeDir, repoRoot = null, env = process.env } = {}) {
  const errors = [];
  if (!isPlainObject(manifest)) {
    return { ok: false, errors: ["mode.json must be a JSON object"] };
  }
  if (manifest.schema !== DEV_MODE_SCHEMA) {
    errors.push(`schema must be ${DEV_MODE_SCHEMA}`);
  }
  const id = String(manifest.id ?? "").trim();
  if (!ID_RE.test(id)) errors.push("id must match /^[a-z][a-z0-9-]{1,63}$/");
  if (expectedId && id !== expectedId) errors.push(`manifest id (${id || "missing"}) must match folder name (${expectedId})`);
  const name = typeof manifest.name === "string" ? manifest.name.trim() : "";
  if (!name) errors.push("name must be a non-empty string");
  const version = manifest.version === undefined ? "1" : String(manifest.version).trim();
  if (!version) errors.push("version must not be empty");
  const description = typeof manifest.description === "string" ? manifest.description.trim() : "";
  const planning = normalizePlanning(manifest.planning, errors, { env });
  const orchestration = normalizeOrchestration(manifest.orchestration, errors, { planning });
  const execution = normalizeExecution(manifest.execution, errors);
  const prompt = normalizePrompt(manifest.prompt, errors);
  const documents = normalizeDocuments(manifest.documents, errors);
  validateModeDocumentTemplates(documents, { repoRoot, errors });
  const method = normalizeMethod(manifest.method, { errors, documents });
  const allowedStages = new Set((Array.isArray(method?.stages) ? method.stages : []).map((s) => s.id));
  const materials = loadMaterials(manifest.materials, { modeDir: modeDir || process.cwd(), repoRoot: repoRoot || modeDir || process.cwd(), errors, allowedStages });
  if (manifest.default !== undefined && typeof manifest.default !== "boolean") errors.push("default must be a boolean when provided");
  const govResult = resolveGovernance({ governance: manifest.governance ?? null, strategy: orchestration?.strategy, repoRoot: repoRoot || modeDir || process.cwd(), env, modeId: id });
  if (!govResult.ok) for (const e of govResult.errors) errors.push(`governance: ${e}`);
  return {
    ok: errors.length === 0,
    errors,
    normalized: {
      id,
      name,
      description,
      version,
      planning,
      orchestration,
      execution,
      prompt,
      materials,
      documents,
      method,
      governance: govResult.ok ? govResult.governance : null,
      default: manifest.default === true,
    },
  };
}

function loadDevModeSnapshotInternal(id = DEFAULT_DEV_MODE_ID, { repoRoot = null, dir = null, env = process.env } = {}, { chain = [], depth = 0 } = {}) {
  const modeId = String(id ?? "").trim();
  if (!ID_RE.test(modeId)) {
    throw modeError("DEV_MODE_INVALID", `invalid development mode id: ${id}`, { id: modeId });
  }
  const modesDir = resolveDevModesDir({ repoRoot, dir, env });
  const modeDir = path.join(modesDir, modeId);
  const manifestFile = path.join(modeDir, "mode.json");
  if (!fs.existsSync(manifestFile)) {
    throw modeError("DEV_MODE_NOT_FOUND", `development mode not found: ${modeId} (${manifestFile})`, { id: modeId, manifestFile });
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
  } catch (err) {
    throw modeError("DEV_MODE_INVALID", `cannot parse development mode manifest: ${manifestFile} (${err?.message ?? err})`, { id: modeId });
  }
  const root = path.resolve(repoRoot || process.cwd());
  const validationRoot = path.resolve(modesDir) === path.resolve(BUILTIN_MODES_DIR) ? BUILTIN_REPO_ROOT : root;
  let validated;
  if (isPlainObject(manifest) && manifest.extends !== undefined) {
    const extendsId = String(manifest.extends ?? "").trim();
    if (!ID_RE.test(extendsId)) {
      throw modeError("DEV_MODE_INVALID", `invalid development mode ${modeId}: extends must match /^[a-z][a-z0-9-]{1,63}$/`, { id: modeId, extends: extendsId });
    }
    if (extendsId === modeId) {
      throw modeError("DEV_MODE_INVALID", `invalid development mode ${modeId}: a development mode cannot extend itself`, { id: modeId, extends: extendsId });
    }
    const lineage = [...chain, modeId];
    if (lineage.includes(extendsId) || depth >= MAX_INHERITANCE_DEPTH) {
      throw modeError("DEV_MODE_INVALID", `invalid development mode ${modeId}: extends cycle or depth exceeded (${[...lineage, extendsId].join(" -> ")})`, { id: modeId, chain: [...lineage, extendsId] });
    }
    if (!fs.existsSync(path.join(modesDir, extendsId, "mode.json"))) {
      throw modeError("DEV_MODE_INVALID", `invalid development mode ${modeId}: extends unknown mode ${extendsId}`, { id: modeId, extends: extendsId });
    }
    const baseSnapshot = loadDevModeSnapshotInternal(extendsId, { repoRoot, dir: modesDir, env }, { chain: lineage, depth: depth + 1 });
    validated = validateInheritedManifest(manifest, baseSnapshot, { modeId, modeDir, repoRoot: validationRoot, env });
    if (!validated.ok) {
      throw modeError("DEV_MODE_INVALID", `invalid development mode ${modeId}: ${validated.errors.join("; ")}`, { id: modeId, errors: validated.errors });
    }
  } else {
    validated = validateDevModeManifest(manifest, { expectedId: modeId, modeDir, repoRoot: validationRoot, env });
    if (!validated.ok) {
      throw modeError("DEV_MODE_INVALID", `invalid development mode ${modeId}: ${validated.errors.join("; ")}`, { id: modeId, errors: validated.errors });
    }
  }
  const norm = validated.normalized;
  const manifestPath = relativeInside(root, manifestFile) || manifestFile;
  const digest = sha256(JSON.stringify({
    id: norm.id,
    version: norm.version,
    planning: norm.planning,
    orchestration: norm.orchestration,
    execution: norm.execution,
    prompt: norm.prompt,
    materials: norm.materials.map((m) => ({ id: m.id, title: m.title, file: m.file, sha256: m.sha256, ...(m.stages?.length ? { stages: m.stages } : {}) })),
    documents: norm.documents,
    method: norm.method,
    governance: norm.governance,
    default: Boolean(norm.default),
    ...(norm.extends ? { extends: norm.extends, lineage: norm.lineage } : {}),
  }));
  return {
    schema: DEV_MODE_SNAPSHOT_SCHEMA,
    id: norm.id,
    name: norm.name,
    description: norm.description,
    version: norm.version,
    manifestPath,
    digest,
    planning: norm.planning,
    orchestration: norm.orchestration,
    execution: norm.execution,
    prompt: norm.prompt,
    materials: norm.materials,
    documents: norm.documents,
    method: norm.method,
    governance: norm.governance,
    default: Boolean(norm.default),
    ...(norm.extends ? { extends: norm.extends, lineage: norm.lineage } : {}),
  };
}


export function resolveDispatchDir(env = process.env) {
  const raw = typeof env?.TIDE_DISPATCH_DIR === "string" ? env.TIDE_DISPATCH_DIR.trim() : "";
  return raw ? path.resolve(raw) : path.join(os.homedir(), ".facet", "dispatch");
}

export function activeDevModeFile({ env = process.env } = {}) {
  return path.join(resolveDispatchDir(env), "dev-mode");
}

export function readActiveDevModeSelector({ env = process.env } = {}) {
  const fromEnv = String(env?.TIDE_DEV_MODE || env?.TIDE_SPRINT_DEV_MODE || "").trim();
  if (fromEnv) return { selector: fromEnv, source: "env", file: activeDevModeFile({ env }) };
  const file = activeDevModeFile({ env });
  let raw = "";
  try { raw = fs.readFileSync(file, "utf8").trim(); } catch { /* no active selector */ }
  if (!raw) return { selector: null, source: null, file };
  return { selector: raw, source: "active-file", file };
}

export function findDefaultDevModeId({ repoRoot = null, dir = null, env = process.env } = {}) {
  const listed = listDevModes({ repoRoot, dir, env });
  const valid = listed.modes.filter((mode) => mode.ok !== false);
  const declared = valid.find((mode) => mode.default === true);
  if (declared) return { id: declared.id, source: "manifest-default", file: declared.manifestPath ?? null };
  const fallback = valid.find((mode) => mode.id === DEFAULT_DEV_MODE_ID);
  if (fallback) return { id: fallback.id, source: "fallback-default", file: fallback.manifestPath ?? null };
  return null;
}

/**
 * Resolve the effective mode id using the documented chain:
 * explicit CLI id -> active selector (env/active file; `auto` handled by caller) ->
 * manifest `default: true` -> fast-sprint -> none.
 * An active selector of `none` means "no override", so it falls back to default.
 */
export function resolveDevModeSelection({ explicit = null, repoRoot = null, dir = null, env = process.env } = {}) {
  const explicitId = typeof explicit === "string" ? explicit.trim() : "";
  if (explicitId === "none") return { id: null, source: "explicit-none", selector: null, activeFile: activeDevModeFile({ env }) };
  if (explicitId) return { id: explicitId, source: "explicit", selector: explicitId, activeFile: activeDevModeFile({ env }) };
  const active = readActiveDevModeSelector({ env });
  const selector = active.selector;
  if (selector && selector !== "none" && selector !== "auto" && selector !== "recommend") {
    return { id: selector, source: active.source, selector, activeFile: active.file };
  }
  if (selector === "auto" || selector === "recommend") {
    return { id: null, source: "auto", selector, activeFile: active.file };
  }
  const fallback = findDefaultDevModeId({ repoRoot, dir, env });
  return {
    id: fallback?.id ?? null,
    source: fallback?.source ?? "none",
    selector: selector === "none" ? "none" : null,
    activeFile: active.file,
  };
}

export function loadDevModeSnapshot(id = DEFAULT_DEV_MODE_ID, { repoRoot = null, dir = null, env = process.env } = {}) {
  return loadDevModeSnapshotInternal(id, { repoRoot, dir, env }, { chain: [], depth: 0 });
}

export function summarizeDevMode(snapshot) {
  if (!snapshot || typeof snapshot !== "object") return null;
  return {
    schema: snapshot.schema ?? DEV_MODE_SNAPSHOT_SCHEMA,
    id: snapshot.id,
    name: snapshot.name,
    description: snapshot.description ?? "",
    version: snapshot.version ?? "1",
    manifestPath: snapshot.manifestPath ?? null,
    digest: snapshot.digest ?? null,
    ...(snapshot.extends ? { extends: snapshot.extends, lineage: Array.isArray(snapshot.lineage) ? [...snapshot.lineage] : null } : {}),
    planning: snapshot.planning ?? null,
    orchestration: snapshot.orchestration ?? null,
    execution: snapshot.execution ?? null,
    governance: snapshot.governance ?? null,
    default: Boolean(snapshot.default),
    materials: Array.isArray(snapshot.materials)
      ? snapshot.materials.map((m) => ({
        id: m.id,
        title: m.title,
        file: m.file ?? null,
        ...(Array.isArray(m.stages) && m.stages.length ? { stages: [...m.stages] } : {}),
        chars: m.chars ?? (typeof m.content === "string" ? m.content.length : null),
        sha256: m.sha256 ?? null,
      }))
      : [],
    documents: Array.isArray(snapshot.documents)
      ? snapshot.documents.map((d) => ({
        id: d.id,
        title: d.title ?? d.id,
        stage: d.stage ?? null,
        scope: d.scope ?? "packet",
        required: Boolean(d.required),
        ...(d.when ? { when: d.when } : {}),
        ...(d.path ? { path: d.path } : {}),
        format: d.format ?? "file",
        template: d.template ?? null,
      }))
      : [],
    method: summarizeMethod(snapshot.method),
  };
}

export function listDevModes({ repoRoot = null, dir = null, env = process.env } = {}) {
  const modesDir = resolveDevModesDir({ repoRoot, dir, env });
  let entries = [];
  try { entries = fs.readdirSync(modesDir, { withFileTypes: true }); } catch { return { dir: modesDir, modes: [] }; }
  const modes = [];
  for (const entry of entries.filter((e) => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    const dirForMode = path.join(modesDir, entry.name);
    if (!fs.existsSync(path.join(dirForMode, "mode.json"))) continue;
    try {
      const snapshot = loadDevModeSnapshot(entry.name, { repoRoot, dir: modesDir, env });
      modes.push({ ok: true, ...summarizeDevMode(snapshot) });
    } catch (err) {
      modes.push({
        ok: false,
        id: entry.name,
        error: { code: err?.code ?? "DEV_MODE_INVALID", message: err?.message ?? String(err), ...(err?.details ? { details: err.details } : {}) },
      });
    }
  }
  return { dir: modesDir, modes };
}

export default {
  DEV_MODE_SCHEMA,
  DEV_MODE_SNAPSHOT_SCHEMA,
  DOCUMENT_SCOPE_VALUES,
  DEFAULT_DEV_MODE_ID,
  resolveDevModesDir,
  activeDevModeFile,
  readActiveDevModeSelector,
  findDefaultDevModeId,
  resolveDevModeSelection,
  validateDevModeManifest,
  loadDevModeSnapshot,
  summarizeDevMode,
  listDevModes,
};