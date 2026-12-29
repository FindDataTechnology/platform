// objects/lib/store.mjs
// object-template/1 引擎：模板包校验、不可变发布、引用解析、替换/升级、实例校验与模式文档计划。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { treeDigest } from "./canonical.js";
import { validateSchema, validateSchemaDefinition } from "./schema.js";

export class ObjectError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = "ObjectError";
    this.code = code;
    this.details = details;
  }
}

export const KNOWN_CHECKS = new Set(["no-placeholder-markers", "refs-resolve", "skills-resolve"]);
export const KNOWN_RENDERERS = new Set(["html-sections@1"]);
export const ENVELOPE = "spec-envelope/1";
export const INSTANCE_SCHEMA = "object-instance/1";
export const TEMPLATE_SCHEMA = "object-template/1";
export const REGISTRY_SCHEMA = "object-registry/1";
export const MODE_PLAN_SCHEMA = "tide-development-mode-documents/1";

export function objectsRoot(explicit) {
  if (explicit) return path.resolve(explicit);
  if (process.env.OBJECTS_ROOT) return path.resolve(process.env.OBJECTS_ROOT);
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
}

export function registryPath(root) {
  return path.join(root, "registry", "index.json");
}

export function skillCatalogPath(root, explicit) {
  if (explicit) return path.resolve(explicit);
  if (process.env.OBJECT_SKILL_CATALOG) return path.resolve(process.env.OBJECT_SKILL_CATALOG);
  return path.join(root, "skills-catalog.json");
}

export function loadSkillCatalog(root, explicit) {
  const file = skillCatalogPath(root, explicit);
  if (!fs.existsSync(file)) return null;
  let raw;
  try {
    raw = readJson(file);
  } catch (e) {
    throw new ObjectError("SKILL_CATALOG_INVALID", `skills 目录不是合法 JSON：${file}（${e.message}）`);
  }
  if (!isPlainObject(raw) || raw.schema !== "skill-catalog/1" || !Array.isArray(raw.skills)) {
    throw new ObjectError("SKILL_CATALOG_INVALID", `skills 目录不符合 skill-catalog/1：${file}`);
  }
  const skillIds = new Set();
  for (const s of raw.skills) {
    if (typeof s === "string") skillIds.add(s);
    else if (isPlainObject(s) && typeof s.id === "string" && s.id) {
      for (const field of ["mcpServers", "mcpTools", "sources"]) {
        if (s[field] !== undefined && (!Array.isArray(s[field]) || s[field].some((x) => typeof x !== "string" || !x))) {
          throw new ObjectError("SKILL_CATALOG_INVALID", `skills 目录条目 ${s.id}.${field} 必须是字符串数组：${file}`);
        }
      }
      if (s.mcpToolsByServer !== undefined) {
        if (!isPlainObject(s.mcpToolsByServer)) {
          throw new ObjectError("SKILL_CATALOG_INVALID", `skills 目录条目 ${s.id}.mcpToolsByServer 必须是 server → tools 对象：${file}`);
        }
        const servers = new Set(Array.isArray(s.mcpServers) ? s.mcpServers : []);
        const tools = new Set(Array.isArray(s.mcpTools) ? s.mcpTools : []);
        for (const [server, list] of Object.entries(s.mcpToolsByServer)) {
          if (!server || !Array.isArray(list) || list.some((x) => typeof x !== "string" || !x)) {
            throw new ObjectError("SKILL_CATALOG_INVALID", `skills 目录条目 ${s.id}.mcpToolsByServer.${server} 必须是字符串数组：${file}`);
          }
          if (!servers.has(server)) {
            throw new ObjectError("SKILL_CATALOG_INVALID", `skills 目录条目 ${s.id}.mcpToolsByServer.${server} 未出现在 mcpServers 中：${file}`);
          }
          for (const tool of list) {
            if (!tools.has(tool)) {
              throw new ObjectError("SKILL_CATALOG_INVALID", `skills 目录条目 ${s.id}.mcpToolsByServer.${server} 引用了未出现在 mcpTools 中的 ${tool}：${file}`);
            }
          }
        }
      }
      skillIds.add(s.id);
    } else throw new ObjectError("SKILL_CATALOG_INVALID", `skills 目录条目缺少 id：${file}`);
  }
  const toolkitIds = new Set();
  for (const t of Array.isArray(raw.toolkits) ? raw.toolkits : []) {
    if (typeof t === "string") toolkitIds.add(t);
    else if (isPlainObject(t) && typeof t.id === "string" && t.id) toolkitIds.add(t.id);
    else throw new ObjectError("SKILL_CATALOG_INVALID", `toolkits 目录条目缺少 id：${file}`);
  }
  return { file, raw, skillIds, toolkitIds };
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

export function compareSemver(a, b) {
  const pa = String(a).replace(/[-+].*$/, "").split(".").map(Number);
  const pb = String(b).replace(/[-+].*$/, "").split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x - y;
  }
  return String(a).localeCompare(String(b));
}

function bumpPatch(version) {
  const m = String(version).match(/^(\d+)\.(\d+)\.(\d+)(.*)$/);
  if (!m) return version;
  return `${m[1]}.${m[2]}.${Number(m[3]) + 1}${m[4] || ""}`;
}

function relInside(dir, rel) {
  if (typeof rel !== "string" || !rel || path.isAbsolute(rel)) return null;
  const abs = path.resolve(dir, rel);
  const base = path.resolve(dir) + path.sep;
  if (!abs.startsWith(base)) return null;
  return abs;
}

export async function readRegistry(root) {
  const file = registryPath(root);
  if (!fs.existsSync(file)) return { schema: REGISTRY_SCHEMA, templates: {} };
  const index = readJson(file);
  if (index.schema !== REGISTRY_SCHEMA || !isPlainObject(index.templates)) {
    throw new ObjectError("REGISTRY_INVALID", `registry/index.json 不是合法的 ${REGISTRY_SCHEMA}`);
  }
  return index;
}

async function writeRegistry(root, index) {
  writeJson(registryPath(root), index);
}

export function validateTemplatePackage(dir) {
  const errors = [];
  const warnings = [];
  let manifest = null;
  const manifestFile = path.join(dir, "template.json");
  if (!fs.existsSync(manifestFile)) {
    errors.push({ code: "TEMPLATE_MANIFEST_MISSING", message: `缺少 template.json：${dir}` });
    return { ok: false, errors, warnings, manifest, digest: null, files: [] };
  }
  try {
    manifest = readJson(manifestFile);
  } catch (e) {
    errors.push({ code: "TEMPLATE_MANIFEST_INVALID", message: `template.json 不是合法 JSON：${e.message}` });
    return { ok: false, errors, warnings, manifest, digest: null, files: [] };
  }
  if (!isPlainObject(manifest)) {
    errors.push({ code: "TEMPLATE_MANIFEST_INVALID", message: "template.json 顶层必须是对象" });
    return { ok: false, errors, warnings, manifest: null, digest: null, files: [] };
  }
  if (manifest.schema !== TEMPLATE_SCHEMA) errors.push({ code: "TEMPLATE_SCHEMA_INVALID", message: `schema 必须是 ${TEMPLATE_SCHEMA}` });
  if (!/^[a-z][a-z0-9-]*$/.test(manifest.objectType || "")) errors.push({ code: "TEMPLATE_FIELD_INVALID", message: "objectType 必须匹配 ^[a-z][a-z0-9-]*$" });
  if (!/^[a-z0-9][a-z0-9-]*$/.test(manifest.id || "")) errors.push({ code: "TEMPLATE_FIELD_INVALID", message: "id 必须匹配 ^[a-z0-9][a-z0-9-]*$" });
  if (!/^\d+\.\d+\.\d+$/.test(manifest.version || "")) errors.push({ code: "TEMPLATE_FIELD_INVALID", message: "version 必须是 X.Y.Z" });
  if (!/^[a-z][a-z0-9-]*$/.test(manifest.kind || "")) errors.push({ code: "TEMPLATE_FIELD_INVALID", message: "kind 必须匹配 ^[a-z][a-z0-9-]*$" });
  for (const field of ["title", "description"]) {
    if (typeof manifest[field] !== "string" || !manifest[field].trim()) errors.push({ code: "TEMPLATE_FIELD_INVALID", message: `${field} 必须是非空字符串` });
  }
  if (manifest.envelope !== ENVELOPE) errors.push({ code: "TEMPLATE_FIELD_INVALID", message: `envelope 必须是 ${ENVELOPE}` });
  if (!Array.isArray(manifest.checks) || manifest.checks.some((c) => typeof c !== "string" || !KNOWN_CHECKS.has(c))) {
    errors.push({ code: "TEMPLATE_FIELD_INVALID", message: `checks 只能包含已知校验器：${[...KNOWN_CHECKS].join(", ")}` });
  }
  if (!Array.isArray(manifest.views) || manifest.views.length === 0) {
    errors.push({ code: "TEMPLATE_FIELD_INVALID", message: "views 必须是非空数组" });
  } else {
    const seen = new Set();
    for (const view of manifest.views) {
      if (!isPlainObject(view) || !view.id || !view.renderer) {
        errors.push({ code: "TEMPLATE_FIELD_INVALID", message: "view 必须包含 id 与 renderer" });
        continue;
      }
      if (seen.has(view.id)) errors.push({ code: "TEMPLATE_FIELD_INVALID", message: `重复的 view id：${view.id}` });
      seen.add(view.id);
      if (!KNOWN_RENDERERS.has(view.renderer)) errors.push({ code: "TEMPLATE_FIELD_INVALID", message: `未知 renderer：${view.renderer}` });
    }
  }

  for (const [field, code] of [["blocksSchema", "BLOCKS_SCHEMA_MISSING"], ["prompt", "PROMPT_MISSING"]]) {
    const rel = manifest[field];
    const abs = relInside(dir, rel);
    if (!abs) errors.push({ code: "TEMPLATE_FIELD_INVALID", message: `${field} 必须是包内相对路径` });
    else if (!fs.existsSync(abs)) errors.push({ code, message: `引用的文件不存在：${rel}` });
  }
  if (manifest.attachments !== undefined) {
    if (!Array.isArray(manifest.attachments)) {
      errors.push({ code: "TEMPLATE_FIELD_INVALID", message: "attachments 必须是数组" });
    } else {
      for (const item of manifest.attachments) {
        if (!isPlainObject(item) || typeof item.path !== "string") {
          errors.push({ code: "TEMPLATE_FIELD_INVALID", message: "attachments 条目必须包含 path" });
          continue;
        }
        const abs = relInside(dir, item.path);
        if (!abs) errors.push({ code: "TEMPLATE_FIELD_INVALID", message: `attachment 必须是包内相对路径：${item.path}` });
        else if (!fs.existsSync(abs)) errors.push({ code: "ATTACHMENT_MISSING", message: `附件不存在：${item.path}` });
      }
    }
  }

  let blocksSchema = null;
  const schemaAbs = relInside(dir, manifest.blocksSchema);
  if (schemaAbs && fs.existsSync(schemaAbs)) {
    try {
      blocksSchema = readJson(schemaAbs);
      if (!isPlainObject(blocksSchema) || blocksSchema.type !== "object" || !isPlainObject(blocksSchema.properties)) {
        errors.push({ code: "BLOCKS_SCHEMA_INVALID", message: "blocksSchema 顶层必须是 type=object 且包含 properties" });
      } else {
        for (const issue of validateSchemaDefinition(blocksSchema)) {
          errors.push({ code: "BLOCKS_SCHEMA_INVALID", path: issue.path, message: issue.message });
        }
      }
    } catch (e) {
      errors.push({ code: "BLOCKS_SCHEMA_INVALID", message: `blocksSchema 不是合法 JSON：${e.message}` });
    }
  }

  let digest = null;
  let files = [];
  try {
    const result = treeDigest(dir);
    digest = result.digest;
    files = result.files;
  } catch (e) {
    errors.push({ code: "TEMPLATE_PACKAGE_INVALID", message: e.message });
  }
  return { ok: errors.length === 0, errors, warnings, manifest, blocksSchema, digest, files };
}

export function templateDirFor(root, id, version) {
  return path.join(root, "templates", id, version);
}

export function resolveTemplate(root, ref) {
  if (typeof ref !== "string" || !ref.includes("@")) {
    throw new ObjectError("INVALID_TEMPLATE_REF", `模板引用必须是 <id>@<version|latest>：${ref}`);
  }
  const at = ref.lastIndexOf("@");
  const id = ref.slice(0, at);
  const requested = ref.slice(at + 1) || "latest";
  const index = readJson(registryPath(root));
  const versions = index.templates?.[id];
  if (!isPlainObject(versions) || Object.keys(versions).length === 0) {
    throw new ObjectError("UNKNOWN_TEMPLATE", `未注册的模板对象：${id}`);
  }
  let version = requested;
  const all = Object.keys(versions).sort(compareSemver);
  if (requested === "latest") {
    const active = all.filter((v) => versions[v].status !== "deprecated");
    if (active.length === 0) throw new ObjectError("NO_ACTIVE_TEMPLATE", `模板 ${id} 没有可用版本（全部 deprecated）`);
    version = active[active.length - 1];
  } else if (!versions[version]) {
    throw new ObjectError("UNKNOWN_TEMPLATE_VERSION", `模板 ${id} 未注册版本 ${requested}`);
  }
  const entry = versions[version];
  const dir = templateDirFor(root, id, version);
  if (!fs.existsSync(dir)) throw new ObjectError("TEMPLATE_PACKAGE_MISSING", `模板包目录不存在：${id}@${version}`);
  const check = validateTemplatePackage(dir);
  if (!check.ok) {
    throw new ObjectError("TEMPLATE_PACKAGE_INVALID", `模板包校验失败：${id}@${version}`, { errors: check.errors });
  }
  if (check.digest !== entry.digest) {
    throw new ObjectError("TEMPLATE_PACKAGE_TAMPERED", `模板包内容与注册表摘要不一致：${id}@${version}（请发布新版本，不要原地修改旧版本）`, {
      expected: entry.digest, actual: check.digest,
    });
  }
  const m = check.manifest;
  if (m.id !== id || m.version !== version || m.kind !== entry.kind || m.objectType !== entry.objectType) {
    throw new ObjectError("TEMPLATE_REGISTRY_MISMATCH", `模板包 manifest 与注册表元数据不一致：${id}@${version}`);
  }
  return {
    id,
    version,
    digest: entry.digest,
    dir,
    manifest: m,
    blocksSchema: check.blocksSchema,
    files: check.files,
    entry,
    deprecated: entry.status === "deprecated",
    replacedBy: entry.replacedBy || null,
    ref: { id, version, digest: entry.digest },
    refString: `${id}@${version}`,
  };
}

function copyDirSafe(src, dst) {
  const walk = (from, to, rel = "") => {
    fs.mkdirSync(to, { recursive: true });
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      if (entry.name === ".DS_Store") continue;
      const absFrom = path.join(from, entry.name);
      const absTo = path.join(to, entry.name);
      const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) throw new ObjectError("TEMPLATE_PACKAGE_INVALID", `模板包不允许符号链接：${nextRel}`);
      if (entry.isDirectory()) walk(absFrom, absTo, nextRel);
      else if (entry.isFile()) fs.copyFileSync(absFrom, absTo);
    }
  };
  walk(src, dst);
}

export function publishTemplate(root, srcDir) {
  const source = path.resolve(srcDir);
  const validated = validateTemplatePackage(source);
  if (!validated.ok) {
    return { ok: false, errors: validated.errors };
  }
  const { manifest, digest } = validated;
  const target = templateDirFor(root, manifest.id, manifest.version);
  if (path.resolve(target) !== source) {
    if (fs.existsSync(target)) {
      const existing = validateTemplatePackage(target);
      if (!existing.ok || existing.digest !== digest) {
        return { ok: false, errors: [{ code: "TEMPLATE_VERSION_IMMUTABLE", message: `模板包已存在且内容不同：${manifest.id}@${manifest.version}；请提升版本号` }] };
      }
    } else {
      copyDirSafe(source, target);
      const copied = validateTemplatePackage(target);
      if (!copied.ok || copied.digest !== digest) {
        return { ok: false, errors: [{ code: "TEMPLATE_COPY_FAILED", message: "复制模板包后摘要不一致" }] };
      }
    }
  }
  const indexFile = registryPath(root);
  let index;
  if (fs.existsSync(indexFile)) {
    index = readJson(indexFile);
    if (!isPlainObject(index) || index.schema !== REGISTRY_SCHEMA || !isPlainObject(index.templates)) {
      return { ok: false, errors: [{ code: "REGISTRY_INVALID", message: `registry/index.json 不符合 ${REGISTRY_SCHEMA}` }] };
    }
  } else {
    index = { schema: REGISTRY_SCHEMA, templates: {} };
  }
  if (!isPlainObject(index.templates)) index.templates = {};
  const existing = index.templates[manifest.id]?.[manifest.version];
  if (existing) {
    if (existing.digest !== digest) {
      return { ok: false, errors: [{ code: "TEMPLATE_VERSION_IMMUTABLE", message: `已发布版本不可原地修改：${manifest.id}@${manifest.version}；请提升版本号并发布新对象`, expected: existing.digest, actual: digest }] };
    }
    return { ok: true, status: "already-published", id: manifest.id, version: manifest.version, digest, fileCount: validated.files.length };
  }
  if (!index.templates[manifest.id]) index.templates[manifest.id] = {};
  index.templates[manifest.id][manifest.version] = {
    digest,
    objectType: manifest.objectType,
    kind: manifest.kind,
    title: manifest.title,
    status: "active",
    fileCount: validated.files.length,
  };
  writeRegistry(root, index);
  return { ok: true, status: "published", id: manifest.id, version: manifest.version, digest, fileCount: validated.files.length };
}

export function replaceTemplate(root, oldRef, newRef) {
  const oldT = resolveTemplate(root, oldRef);
  const newT = resolveTemplate(root, newRef);
  if (oldT.id === newT.id && oldT.version === newT.version && oldT.digest === newT.digest) {
    throw new ObjectError("REPLACE_NOOP", "新旧模板引用相同，无需替换");
  }
  const index = readJson(registryPath(root));
  const entry = index.templates[oldT.id][oldT.version];
  entry.status = "deprecated";
  entry.replacedBy = { id: newT.id, version: newT.version, digest: newT.digest };
  writeRegistry(root, index);
  return { ok: true, from: oldT.ref, to: newT.ref, replacedBy: entry.replacedBy };
}

export function listTemplates(root) {
  const index = readJson(registryPath(root));
  const out = [];
  for (const id of Object.keys(index.templates).sort()) {
    const versions = index.templates[id];
    const sorted = Object.keys(versions).sort(compareSemver);
    const active = sorted.filter((v) => versions[v].status !== "deprecated");
    const latest = active.length ? active[active.length - 1] : null;
    for (const version of sorted) {
      const e = versions[version];
      out.push({
        id, version, digest: e.digest, objectType: e.objectType, kind: e.kind, title: e.title,
        status: e.status || "active", latest: version === latest, fileCount: e.fileCount ?? null,
        replacedBy: e.replacedBy || null,
      });
    }
  }
  return out;
}

export function diffTemplates(root, aRef, bRef) {
  const a = resolveTemplate(root, aRef);
  const b = resolveTemplate(root, bRef);
  const aFiles = new Map(a.files.map((f) => [f.path, f.sha256]));
  const bFiles = new Map(b.files.map((f) => [f.path, f.sha256]));
  const added = [];
  const removed = [];
  const changed = [];
  for (const p of [...new Set([...aFiles.keys(), ...bFiles.keys()])].sort()) {
    if (!aFiles.has(p)) added.push(p);
    else if (!bFiles.has(p)) removed.push(p);
    else if (aFiles.get(p) !== bFiles.get(p)) changed.push(p);
  }
  const reqA = new Set(a.blocksSchema.required || []);
  const reqB = new Set(b.blocksSchema.required || []);
  const propsA = new Set(Object.keys(a.blocksSchema.properties || {}));
  const propsB = new Set(Object.keys(b.blocksSchema.properties || {}));
  const optA = [...propsA].filter((k) => !reqA.has(k));
  const optB = [...propsB].filter((k) => !reqB.has(k));
  const minus = (x, y) => [...x].filter((v) => !y.has(v)).sort();
  const optionalA = new Set(optA), optionalB = new Set(optB);
  return {
    from: a.ref,
    to: b.ref,
    kind: { from: a.manifest.kind, to: b.manifest.kind, changed: a.manifest.kind !== b.manifest.kind },
    objectType: { from: a.manifest.objectType, to: b.manifest.objectType, changed: a.manifest.objectType !== b.manifest.objectType },
    files: { added, removed, changed },
    blocks: {
      required: { added: minus(reqB, reqA), removed: minus(reqA, reqB) },
      optional: { added: minus(optionalB, optionalA), removed: minus(optionalA, optionalB) },
    },
  };
}

function isPlainObjectStrict(v) {
  return isPlainObject(v);
}

export function validateInstanceData(root, data, baseDir, options = {}) {
  const errors = [];
  const warnings = [];
  const checksRun = [];
  if (!isPlainObjectStrict(data)) {
    errors.push({ code: "ENVELOPE_INVALID", message: "instance 顶层必须是对象" });
    return { ok: false, errors, warnings, checks: checksRun, template: null, instance: data };
  }
  if (data.schema !== INSTANCE_SCHEMA) errors.push({ code: "ENVELOPE_INVALID", message: `schema 必须是 ${INSTANCE_SCHEMA}` });
  if (data.envelope !== ENVELOPE) errors.push({ code: "ENVELOPE_INVALID", message: `envelope 必须是 ${ENVELOPE}` });
  if (!/^[a-z0-9][a-z0-9-]*$/.test(data.id || "")) errors.push({ code: "ENVELOPE_INVALID", message: "id 必须匹配 ^[a-z0-9][a-z0-9-]*$" });
  if (typeof data.title !== "string" || !data.title.trim()) errors.push({ code: "ENVELOPE_INVALID", message: "title 必须是非空字符串" });
  if (!/^\d+\.\d+\.\d+$/.test(String(data.version || ""))) errors.push({ code: "ENVELOPE_INVALID", message: "version 必须是 X.Y.Z" });
  if (!["draft", "review", "approved", "archived"].includes(data.status)) errors.push({ code: "ENVELOPE_INVALID", message: "status 必须是 draft|review|approved|archived" });
  if (typeof data.owner !== "string" || !data.owner.trim()) errors.push({ code: "ENVELOPE_INVALID", message: "owner 必须是非空字符串" });
  if (typeof data.objectType !== "string" || !data.objectType) errors.push({ code: "ENVELOPE_INVALID", message: "objectType 必填" });
  if (typeof data.kind !== "string" || !data.kind) errors.push({ code: "ENVELOPE_INVALID", message: "kind 必填" });
  if (!isPlainObject(data.template) || !data.template.id || !data.template.version || !/^sha256:[a-f0-9]{64}$/.test(data.template.digest || "")) {
    errors.push({ code: "ENVELOPE_INVALID", message: "template 必须包含 {id, version, digest: sha256:...}" });
  }
  if (!Array.isArray(data.changelog) || data.changelog.length === 0) {
    errors.push({ code: "ENVELOPE_INVALID", message: "changelog 必须是非空数组" });
  } else {
    data.changelog.forEach((c, i) => {
      if (!isPlainObject(c) || typeof c.change !== "string" || !c.change.trim()) {
        errors.push({ code: "ENVELOPE_INVALID", path: `changelog[${i}]`, message: "changelog 条目必须包含非空 change" });
      }
    });
  }
  if (data.refs !== undefined && !Array.isArray(data.refs)) errors.push({ code: "ENVELOPE_INVALID", path: "refs", message: "refs 必须是数组" });
  if (data.mode !== undefined && (!isPlainObject(data.mode) || typeof data.mode.id !== "string" || !data.mode.id)) {
    errors.push({ code: "ENVELOPE_INVALID", path: "mode", message: "mode 必须是 {id, stage?}" });
  }
  if (!isPlainObject(data.blocks)) errors.push({ code: "ENVELOPE_INVALID", path: "blocks", message: "blocks 必须是对象" });

  let template = null;
  if (isPlainObject(data.template) && data.template.id && data.template.version) {
    try {
      template = resolveTemplate(root, `${data.template.id}@${data.template.version}`);
      if (template.digest !== data.template.digest) {
        errors.push({ code: "TEMPLATE_DIGEST_MISMATCH", message: `实例固定摘要与模板对象不一致：${data.template.id}@${data.template.version}`, expected: template.digest, actual: data.template.digest });
      }
      if (template.manifest.objectType !== data.objectType) errors.push({ code: "OBJECT_TYPE_MISMATCH", message: `实例 objectType=${data.objectType} 与模板 ${template.manifest.objectType} 不一致` });
      if (template.manifest.kind !== data.kind) errors.push({ code: "KIND_MISMATCH", message: `实例 kind=${data.kind} 与模板 ${template.manifest.kind} 不一致` });
      if (template.deprecated) warnings.push({ code: "TEMPLATE_DEPRECATED", message: `实例仍固定使用已废弃模板 ${template.refString}${template.replacedBy ? `（建议升级到 ${template.replacedBy.id}@${template.replacedBy.version}）` : ""}` });
    } catch (e) {
      if (e instanceof ObjectError) errors.push({ code: e.code, message: e.message, details: e.details });
      else throw e;
    }
  }

  if (template && isPlainObject(data.blocks)) {
    for (const issue of validateSchema(template.blocksSchema, data.blocks, "$.blocks")) {
      errors.push({ code: "BLOCK_SCHEMA", path: issue.path, message: issue.message });
    }
    for (const check of template.manifest.checks) {
      checksRun.push(check);
      if (check === "skills-resolve") {
        let catalog = null;
        try {
          catalog = options.skillCatalog || loadSkillCatalog(root, options.skillCatalogPath);
        } catch (e) {
          if (e instanceof ObjectError) errors.push({ code: e.code, message: e.message, details: e.details });
          else throw e;
        }
        const capabilities = Array.isArray(data.blocks.capabilities) ? data.blocks.capabilities : [];
        let refsSeen = 0;
        capabilities.forEach((capability, i) => {
          if (!isPlainObject(capability)) return;
          for (const [field, allowed] of [["skills", catalog?.skillIds], ["toolkits", catalog?.toolkitIds]]) {
            if (!Array.isArray(capability[field])) continue;
            capability[field].forEach((id, j) => {
              refsSeen++;
              if (!catalog) return;
              if (!allowed.has(id)) {
                errors.push({
                  code: field === "skills" ? "SKILL_UNKNOWN" : "TOOLKIT_UNKNOWN",
                  path: `$.blocks.capabilities[${i}].${field}[${j}]`,
                  message: `${field} 引用不存在于 skills-catalog.json：${id}`,
                });
              }
            });
          }
        });
        if (refsSeen > 0 && !catalog) {
          errors.push({ code: "SKILL_CATALOG_MISSING", path: "$.blocks.capabilities", message: `存在 ${refsSeen} 条 skills/toolkits 引用，但找不到 skills-catalog.json，无法解析` });
        }
      }
      if (check === "no-placeholder-markers") {
        const walk = (value, p) => {
          if (typeof value === "string" && /__REQUIRED__|\b(TODO|TBD|FIXME)\b/i.test(value)) {
            errors.push({ code: "CHECK_PLACEHOLDER", path: p, message: "内容包含占位符标记（TODO/TBD/FIXME/__REQUIRED__）" });
          } else if (Array.isArray(value)) value.forEach((v, i) => { walk(v, `${p}[${i}]`); });
          else if (isPlainObject(value)) for (const [k, v] of Object.entries(value)) walk(v, `${p}.${k}`);
        };
        walk(data.blocks, "$.blocks");
      }
      if (check === "refs-resolve" && options.checkRefs !== false) {
        const refs = Array.isArray(data.refs) ? data.refs : [];
        refs.forEach((ref, i) => {
          if (!isPlainObject(ref) || typeof ref.path !== "string" || !ref.path) {
            errors.push({ code: "REF_INVALID", path: `refs[${i}]`, message: "ref 必须包含 path" });
            return;
          }
          if (path.isAbsolute(ref.path)) {
            errors.push({ code: "REF_INVALID", path: `refs[${i}]`, message: "ref.path 必须使用相对路径（保证仓库可迁移）" });
            return;
          }
          const abs = path.resolve(baseDir, ref.path);
          const exists = fs.existsSync(abs);
          if (!exists) {
            if (ref.required === false) warnings.push({ code: "REF_MISSING_OPTIONAL", path: `refs[${i}]`, message: `可选引用暂不存在：${ref.path}` });
            else errors.push({ code: "REF_MISSING", path: `refs[${i}]`, message: `引用不存在：${ref.path}` });
          }
        });
      }
    }
  }
  return { ok: errors.length === 0, errors, warnings, checks: checksRun, template, instance: data };
}

export function validateInstance(root, dir) {
  const file = path.join(dir, "instance.json");
  if (!fs.existsSync(file)) {
    return { ok: false, errors: [{ code: "INSTANCE_FILE_MISSING", message: `缺少 instance.json：${dir}` }], warnings: [], checks: [], template: null, instance: null };
  }
  let data;
  try {
    data = readJson(file);
  } catch (e) {
    return { ok: false, errors: [{ code: "INSTANCE_JSON_INVALID", message: `instance.json 不是合法 JSON：${e.message}` }], warnings: [], checks: [], template: null, instance: null };
  }
  return validateInstanceData(root, data, dir);
}

function skeletonFromSchema(schema) {
  if (!isPlainObject(schema)) return null;
  if (schema.default !== undefined) return structuredClone(schema.default);
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0];
  if (type === "object") {
    const obj = {};
    const req = new Set(schema.required || []);
    for (const [key, sub] of Object.entries(schema.properties || {})) {
      if (req.has(key)) obj[key] = skeletonFromSchema(sub);
    }
    return obj;
  }
  if (type === "array") return [];
  if (type === "string") return "";
  if (type === "number" || type === "integer") return 0;
  if (type === "boolean") return false;
  if (type === "null") return null;
  return null;
}

export function initInstance(root, { templateRef, outDir, id, title, owner }) {
  const template = resolveTemplate(root, templateRef);
  const dest = path.resolve(outDir);
  if (fs.existsSync(dest) && fs.readdirSync(dest).length > 0) {
    throw new ObjectError("OUT_EXISTS", `目标目录非空：${dest}`);
  }
  const instanceId = id || path.basename(dest);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(instanceId)) throw new ObjectError("INVALID_INSTANCE_ID", `instance id 不合法：${instanceId}`);
  const instance = {
    schema: INSTANCE_SCHEMA,
    envelope: ENVELOPE,
    id: instanceId,
    title: title || template.manifest.title,
    version: "0.1.0",
    status: "draft",
    owner: owner || "unassigned",
    objectType: template.manifest.objectType,
    kind: template.manifest.kind,
    template: { ...template.ref },
    blocks: skeletonFromSchema(template.blocksSchema),
    refs: [],
    changelog: [{ version: "0.1.0", change: `由模板 ${template.refString} 初始化` }],
  };
  fs.mkdirSync(dest, { recursive: true });
  writeJson(path.join(dest, "instance.json"), instance);
  return { ok: true, outDir: dest, instance, template: template.refString, digest: template.digest };
}

function copyDirExcept(src, dst, skipNames = new Set()) {
  const walk = (from, to, rel = "") => {
    fs.mkdirSync(to, { recursive: true });
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      if (entry.name === ".DS_Store") continue;
      const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (skipNames.has(nextRel)) continue;
      const absFrom = path.join(from, entry.name);
      const absTo = path.join(to, entry.name);
      if (entry.isSymbolicLink()) throw new ObjectError("UPGRADE_INVALID", `实例目录不允许符号链接：${nextRel}`);
      if (entry.isDirectory()) walk(absFrom, absTo, nextRel);
      else if (entry.isFile()) fs.copyFileSync(absFrom, absTo);
    }
  };
  walk(src, dst);
}

/** Structural diff between two template block schemas (migration planning). */
export function diffBlockSchemas(fromSchema, toSchema, basePath = "$.blocks", out = null) {
  const diff = out ?? { addedProperties: [], removedProperties: [], requiredAdded: [], requiredRemoved: [], typeChanged: [] };
  const from = isPlainObject(fromSchema) ? fromSchema : {};
  const to = isPlainObject(toSchema) ? toSchema : {};
  const fromProps = isPlainObject(from.properties) ? from.properties : {};
  const toProps = isPlainObject(to.properties) ? to.properties : {};
  const fromReq = new Set(Array.isArray(from.required) ? from.required : []);
  const toReq = new Set(Array.isArray(to.required) ? to.required : []);
  for (const key of Object.keys(toProps)) {
    const pathKey = `${basePath}.${key}`;
    if (!Object.prototype.hasOwnProperty.call(fromProps, key)) diff.addedProperties.push(pathKey);
    else {
      const a = fromProps[key] || {};
      const b = toProps[key] || {};
      const aType = JSON.stringify(a.type ?? null);
      const bType = JSON.stringify(b.type ?? null);
      if (aType !== bType) diff.typeChanged.push({ path: pathKey, from: a.type ?? null, to: b.type ?? null });
      if ((a.type === "object" || b.type === "object") && (isPlainObject(a.properties) || isPlainObject(b.properties))) {
        diffBlockSchemas(a, b, pathKey, diff);
      }
    }
    if (toReq.has(key) && !fromReq.has(key)) diff.requiredAdded.push(pathKey);
  }
  for (const key of Object.keys(fromProps)) {
    if (!Object.prototype.hasOwnProperty.call(toProps, key)) diff.removedProperties.push(`${basePath}.${key}`);
  }
  for (const key of fromReq) {
    if (!toReq.has(key)) diff.requiredRemoved.push(`${basePath}.${key}`);
  }
  return diff;
}

function fillMissingRequired(schema, value, basePath, filled) {
  if (!isPlainObject(schema) || !isPlainObject(value)) return;
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  if (type !== "object" && !isPlainObject(schema.properties)) return;
  const props = isPlainObject(schema.properties) ? schema.properties : {};
  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const key of required) {
    if (!props[key]) continue;
    const pathKey = `${basePath}.${key}`;
    if (value[key] === undefined) {
      value[key] = skeletonFromSchema(props[key]);
      filled.push(pathKey);
    } else if (isPlainObject(value[key])) {
      fillMissingRequired(props[key], value[key], pathKey, filled);
    }
  }
  for (const [key, sub] of Object.entries(props)) {
    if (value[key] !== undefined && isPlainObject(value[key])) fillMissingRequired(sub, value[key], `${basePath}.${key}`, filled);
  }
}

function buildUpgradeCandidate(root, old, oldDir, target, { fill = false } = {}) {
  const candidate = structuredClone(old);
  const fromRef = `${old.template.id}@${old.template.version}`;
  const newVersion = bumpPatch(old.version);
  candidate.template = { ...target.ref };
  candidate.objectType = target.manifest.objectType;
  candidate.kind = target.manifest.kind;
  candidate.version = newVersion;
  candidate.changelog = [...(old.changelog || []), { version: newVersion, change: `模板升级：${fromRef} → ${target.refString}` }];
  const filledFields = [];
  if (fill) fillMissingRequired(target.blocksSchema, candidate.blocks, "$.blocks", filledFields);
  const migration = {
    fromTemplate: fromRef,
    fromDigest: old.template.digest,
    toTemplate: target.refString,
    toDigest: target.digest,
    fromVersion: old.version,
    toVersion: newVersion,
  };
  if (filledFields.length) migration.filledFields = filledFields;
  candidate.migrations = [...(old.migrations || []), migration];
  const report = validateInstanceData(root, candidate, oldDir, { checkRefs: false });
  return { candidate, fromRef, newVersion, filledFields, report };
}

/** Dry-run upgrade plan for one instance directory against a target template ref. */
export function planInstanceUpgrade(root, dir, toRef, { fill = false } = {}) {
  const sourceDir = path.resolve(dir);
  const oldReport = validateInstance(root, sourceDir);
  const target = resolveTemplate(root, toRef);
  if (!oldReport.ok) return { ok: false, code: "SOURCE_INSTANCE_INVALID", dir: sourceDir, errors: oldReport.errors, warnings: [] };
  const old = oldReport.instance;
  if (old.template.id !== target.id) {
    return { ok: false, code: "TEMPLATE_ID_MISMATCH", dir: sourceDir, errors: [{ code: "TEMPLATE_ID_MISMATCH", message: `实例模板 ${old.template.id} 与目标 ${target.id} 不一致` }] };
  }
  if (old.template.version === target.version && old.template.digest === target.digest) {
    return { ok: true, skipped: true, reason: "already_on_target", dir: sourceDir, from: { ref: `${old.template.id}@${old.template.version}`, digest: old.template.digest }, to: target.ref };
  }
  const built = buildUpgradeCandidate(root, old, sourceDir, target, { fill });
  const diff = diffBlockSchemas(oldReport.template?.blocksSchema ?? null, target.blocksSchema);
  return {
    ok: built.report.ok,
    dir: sourceDir,
    from: { ref: built.fromRef, digest: old.template.digest, version: old.version },
    to: { ...target.ref, version: target.version },
    nextVersion: built.newVersion,
    schemaDiff: diff,
    filledFields: built.filledFields,
    errors: built.report.errors,
    warnings: built.report.warnings,
  };
}

/** Upgrade one instance into a NEW directory (source is never modified). */
export function upgradeInstance(root, dir, toRef, outDir, { fill = false } = {}) {
  const sourceDir = path.resolve(dir);
  const dest = path.resolve(outDir);
  if (sourceDir === dest) throw new ObjectError("OUT_EXISTS", "升级必须写到新目录，不能覆盖原实例");
  const oldReport = validateInstance(root, sourceDir);
  if (!oldReport.ok) throw new ObjectError("SOURCE_INSTANCE_INVALID", "源实例校验失败，不能升级", { errors: oldReport.errors });
  if (fs.existsSync(dest) && fs.readdirSync(dest).length > 0) throw new ObjectError("OUT_EXISTS", `目标目录非空：${dest}`);
  const target = resolveTemplate(root, toRef);
  const old = oldReport.instance;
  if (old.template.id !== target.id) throw new ObjectError("TEMPLATE_ID_MISMATCH", `实例模板 ${old.template.id} 与目标 ${target.id} 不一致`);
  const built = buildUpgradeCandidate(root, old, sourceDir, target, { fill });
  const { candidate, fromRef } = built;
  if (!built.report.ok) {
    throw new ObjectError("UPGRADE_INVALID", `升级到 ${target.refString} 后校验失败，未写入目标目录`, { errors: built.report.errors });
  }
  copyDirExcept(sourceDir, dest, new Set(["instance.json", "rendered"]));
  writeJson(path.join(dest, "instance.json"), candidate);
  return { ok: true, outDir: dest, from: { ref: fromRef, digest: old.template.digest }, to: target.ref, instance: candidate, filledFields: built.filledFields, errors: [] };
}

/** In-place atomic upgrade of one instance directory. */
export function upgradeInstanceInPlace(root, dir, toRef, { fill = false } = {}) {
  const sourceDir = path.resolve(dir);
  const oldReport = validateInstance(root, sourceDir);
  if (!oldReport.ok) return { ok: false, code: "SOURCE_INSTANCE_INVALID", dir: sourceDir, errors: oldReport.errors };
  const target = resolveTemplate(root, toRef);
  const old = oldReport.instance;
  if (old.template.id !== target.id) return { ok: false, code: "TEMPLATE_ID_MISMATCH", dir: sourceDir, errors: [{ code: "TEMPLATE_ID_MISMATCH", message: `实例模板 ${old.template.id} 与目标 ${target.id} 不一致` }] };
  const built = buildUpgradeCandidate(root, old, sourceDir, target, { fill });
  if (!built.report.ok) return { ok: false, code: "UPGRADE_INVALID", dir: sourceDir, errors: built.report.errors, schemaDiff: diffBlockSchemas(oldReport.template?.blocksSchema ?? null, target.blocksSchema) };
  writeJson(path.join(sourceDir, "instance.json"), built.candidate);
  const after = validateInstance(root, sourceDir);
  return { ok: after.ok, dir: sourceDir, from: { ref: built.fromRef, digest: old.template.digest }, to: target.ref, nextVersion: built.newVersion, filledFields: built.filledFields, errors: after.errors };
}

function collectInstanceDirs(root, dirs) {
  const skipRoot = path.resolve(root);
  const out = [];
  const seen = new Set();
  const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    if (entries.some((entry) => entry.isFile() && entry.name === "instance.json")) {
      const abs = path.resolve(dir);
      if (!seen.has(abs)) { seen.add(abs); out.push(abs); }
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if ([".git", "node_modules", "dist", "build", "coverage"].includes(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      if (abs === skipRoot || abs.startsWith(path.join(skipRoot, "templates") + path.sep)) continue;
      walk(abs);
    }
  };
  for (const dir of dirs) walk(path.resolve(dir));
  return out.sort();
}

/**
 * Scan a repo (or explicit dirs) for object instances pinned to a template and
 * upgrade them to `toRef`. Dry-run by default; `write: true` applies validated
 * upgrades atomically and reports per-instance schema diffs/errors.
 */
export function migrateInstances(root, { toRef, fromRef = null, dirs = [], write = false, fill = false } = {}) {
  if (!toRef) throw new ObjectError("USAGE", "toRef is required");
  const target = resolveTemplate(root, toRef);
  const wantedFrom = typeof fromRef === "string" && fromRef.trim() ? fromRef.trim() : null;
  const searchDirs = dirs.length ? dirs : [path.dirname(path.resolve(root))];
  const instanceDirs = collectInstanceDirs(root, searchDirs);
  const results = [];
  for (const dir of instanceDirs) {
    let data;
    try { data = readJson(path.join(dir, "instance.json")); } catch { continue; }
    if (!isPlainObject(data?.template) || data.template.id !== target.id) continue;
    const currentRef = `${data.template.id}@${data.template.version}`;
    if (wantedFrom && wantedFrom !== data.template.id && wantedFrom !== currentRef) continue;
    if (data.template.version === target.version && data.template.digest === target.digest) {
      results.push({ dir, skipped: true, reason: "already_on_target", from: currentRef, to: target.refString });
      continue;
    }
    if (!write) {
      const plan = planInstanceUpgrade(root, dir, `${target.id}@${target.version}`, { fill });
      results.push({ ...plan, dryRun: true });
    } else {
      const applied = upgradeInstanceInPlace(root, dir, `${target.id}@${target.version}`, { fill });
      results.push({ ...applied, dryRun: false });
    }
  }
  const changed = results.filter((r) => !r.skipped);
  const failed = changed.filter((r) => !r.ok);
  return {
    ok: failed.length === 0,
    root: path.resolve(root),
    target: target.refString,
    from: wantedFrom,
    write: Boolean(write),
    fill: Boolean(fill),
    scanned: instanceDirs.length,
    matched: results.length,
    upgraded: write ? changed.filter((r) => r.ok).length : 0,
    planned: !write ? changed.filter((r) => r.ok).length : 0,
    failed: failed.length,
    skipped: results.filter((r) => r.skipped).length,
    results,
  };
}

export function planMode(root, modeFile) {
  const abs = path.resolve(modeFile);
  if (!fs.existsSync(abs)) throw new ObjectError("MODE_FILE_MISSING", `mode 文档计划不存在：${abs}`);
  let doc;
  try {
    doc = readJson(abs);
  } catch (e) {
    throw new ObjectError("MODE_PLAN_INVALID", `mode 文档计划不是合法 JSON：${e.message}`);
  }
  if (!isPlainObject(doc) || doc.schema !== MODE_PLAN_SCHEMA) throw new ObjectError("MODE_PLAN_INVALID", `schema 必须是 ${MODE_PLAN_SCHEMA}`);
  if (typeof doc.modeId !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(doc.modeId)) throw new ObjectError("MODE_PLAN_INVALID", "modeId 不合法");
  if (!Array.isArray(doc.documents) || doc.documents.length === 0) throw new ObjectError("MODE_PLAN_INVALID", "documents 必须是非空数组");
  const seen = new Set();
  const documents = doc.documents.map((d, i) => {
    if (!isPlainObject(d)) throw new ObjectError("MODE_PLAN_INVALID", `documents[${i}] 必须是对象`);
    if (typeof d.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(d.id)) throw new ObjectError("MODE_PLAN_INVALID", `documents[${i}].id 不合法`);
    if (seen.has(d.id)) throw new ObjectError("MODE_PLAN_INVALID", `documents[${i}].id 重复：${d.id}`);
    seen.add(d.id);
    if (typeof d.stage !== "string" || !d.stage.trim()) throw new ObjectError("MODE_PLAN_INVALID", `documents[${i}].stage 必填`);
    if (d.required !== undefined && typeof d.required !== "boolean") throw new ObjectError("MODE_PLAN_INVALID", `documents[${i}].required 必须是布尔值`);
    if (d.when !== undefined && typeof d.when !== "string") throw new ObjectError("MODE_PLAN_INVALID", `documents[${i}].when 必须是字符串`);
    const scope = d.scope === undefined ? "packet" : d.scope;
    if (!["domain", "packet", "run"].includes(scope)) throw new ObjectError("MODE_PLAN_INVALID", `documents[${i}].scope 必须是 domain|packet|run`);
    const format = d.format === undefined ? "file" : d.format;
    if (!["file", "object"].includes(format)) throw new ObjectError("MODE_PLAN_INVALID", `documents[${i}].format 必须是 file|object`);
    if (d.path !== undefined && (typeof d.path !== "string" || !d.path.trim() || path.isAbsolute(d.path) || d.path.includes(".."))) {
      throw new ObjectError("MODE_PLAN_INVALID", `documents[${i}].path 必须是安全的相对路径`);
    }
    let ref;
    if (typeof d.template === "string" && d.template.includes("@")) {
      ref = d.template;
    } else if (isPlainObject(d.template) && typeof d.template.id === "string" && typeof d.template.version === "string" && typeof d.template.digest === "string") {
      if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(d.template.version)) {
        throw new ObjectError("MODE_PLAN_INVALID", `documents[${i}].template.version 必须是精确版本号（不能是 latest）`);
      }
      ref = `${d.template.id}@${d.template.version}`;
    } else {
      throw new ObjectError("MODE_PLAN_INVALID", `documents[${i}].template 必须是固定 pin 对象 {id,version,digest}（或兼容的 id@version）`);
    }
    let t;
    try {
      t = resolveTemplate(root, ref);
    } catch (e) {
      if (e instanceof ObjectError) throw new ObjectError(e.code, `${d.id}: ${e.message}`, e.details);
      throw e;
    }
    if (t.deprecated) throw new ObjectError("TEMPLATE_DEPRECATED", `${d.id} 引用了已废弃模板 ${t.refString}${t.replacedBy ? `，请改用 ${t.replacedBy.id}@${t.replacedBy.version}` : ""}`);
    if (isPlainObject(d.template) && d.template.digest !== t.digest) {
      throw new ObjectError("MODE_TEMPLATE_DIGEST_MISMATCH", `${d.id}: mode 计划 pin 摘要与对象库 registry 不一致（${d.template.digest} != ${t.digest}）`);
    }
    return {
      id: d.id,
      stage: d.stage,
      scope,
      required: d.required !== false,
      when: d.when || "always",
      template: t.ref,
      templateRef: ref,
      title: d.title || t.manifest.title,
      format,
      path: d.path || null,
      objectType: t.manifest.objectType,
      kind: t.manifest.kind,
    };
  });
  return { schema: "object-document-plan/1", modeId: doc.modeId, modeFile: path.relative(root, abs), documents };
}

export function checkAll(root) {
  const errors = [];
  const warnings = [];
  const index = readJson(registryPath(root));
  const registered = new Set();
  let templateVersions = 0;
  for (const [id, versions] of Object.entries(index.templates || {})) {
    for (const [version, entry] of Object.entries(versions)) {
      templateVersions++;
      registered.add(`${id}@${version}`);
      const dir = templateDirFor(root, id, version);
      const check = validateTemplatePackage(dir);
      if (!check.ok) {
        for (const e of check.errors) errors.push({ scope: "template", id, version, code: e.code, message: e.message });
        continue;
      }
      if (check.digest !== entry.digest) {
        errors.push({ scope: "template", id, version, code: "TEMPLATE_PACKAGE_TAMPERED", message: `包摘要 ${check.digest} != 注册表 ${entry.digest}` });
      }
    }
  }
  const templatesDir = path.join(root, "templates");
  if (fs.existsSync(templatesDir)) {
    for (const id of fs.readdirSync(templatesDir).sort()) {
      const idDir = path.join(templatesDir, id);
      if (!fs.statSync(idDir).isDirectory()) continue;
      for (const version of fs.readdirSync(idDir).sort()) {
        if (!fs.existsSync(path.join(idDir, version, "template.json"))) continue;
        if (!registered.has(`${id}@${version}`)) {
          errors.push({ scope: "template", id, version, code: "TEMPLATE_NOT_PUBLISHED", message: "模板包存在于 templates/ 但未发布到 registry" });
        }
      }
    }
  }

  let instanceCount = 0;
  const instancesDir = path.join(root, "instances");
  if (fs.existsSync(instancesDir)) {
    for (const name of fs.readdirSync(instancesDir).sort()) {
      const dir = path.join(instancesDir, name);
      if (!fs.statSync(dir).isDirectory() || !fs.existsSync(path.join(dir, "instance.json"))) continue;
      instanceCount++;
      const report = validateInstance(root, dir);
      for (const e of report.errors) errors.push({ scope: "instance", name, code: e.code, path: e.path, message: e.message });
      for (const w of report.warnings) warnings.push({ scope: "instance", name, code: w.code, path: w.path, message: w.message });
    }
  }

  let modeCount = 0;
  const modesDir = path.join(root, "modes");
  if (fs.existsSync(modesDir)) {
    for (const file of fs.readdirSync(modesDir).sort()) {
      if (!file.endsWith(".json")) continue;
      modeCount++;
      try {
        planMode(root, path.join(modesDir, file));
      } catch (e) {
        errors.push({ scope: "mode", file, code: e.code || "MODE_PLAN_INVALID", message: e.message });
      }
    }
  }
  return {
    ok: errors.length === 0,
    templates: { count: templateVersions },
    instances: { count: instanceCount },
    modes: { count: modeCount },
    errors,
    warnings,
  };
}

export { readJson, writeJson };