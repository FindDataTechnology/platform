// Object-template backed document deliverables for Tide development modes.
//
// Mode documents can opt into `format: "object"`: the deliverable is a
// versioned object instance (`<path>/instance.json`) pinned to an immutable
// template package in `objects/templates/<id>/<version>/`. This module bridges
// the existing object-template store with the sprint runtime:
//   - `validateModeDocumentTemplates`: mode validate checks pinned template
//     ids/versions/digests against `objects/registry/index.json`;
//   - `validateObjectDocument`: the documents gate validates the instance
//     envelope, template pin, blocks schema, placeholder checks, refs and
//     review status instead of only checking that a file exists;
//   - `scaffoldObjectDocuments`: packet startup pre-creates an empty draft
//     instance in the packet worktree so the session fills structured blocks.

import fs from "node:fs";
import path from "node:path";
import { initInstance, resolveTemplate, validateInstanceData } from "./object-templates/store.js";
import { resolvePacketConditions } from "./development-conditions.js";

const OBJECTS_DIR = "objects";
const OBJECT_DOC_STATUSES = new Set(["review", "approved"]);
const MAX_REPORTED_ERRORS = 8;

export function isObjectDocument(doc) {
  return doc?.format === "object";
}

export function objectStoreRoot(worktree) {
  return path.join(path.resolve(worktree), OBJECTS_DIR);
}

function insideRoot(root, target) {
  const base = path.resolve(root) + path.sep;
  const abs = path.resolve(target);
  return abs === path.resolve(root) || abs.startsWith(base);
}

function whenApplies(doc, packet) {
  if (!doc?.when) return true;
  return resolvePacketConditions(packet).includes(String(doc.when));
}

/**
 * Check pinned mode document templates against the repo object registry.
 * File-only documents on a repo without `objects/` stay backward compatible;
 * object documents require the registry and fail closed when it is absent.
 */
export function validateModeDocumentTemplates(documents = [], { repoRoot = null, errors = [] } = {}) {
  const root = repoRoot ? path.resolve(repoRoot) : null;
  const objectsRoot = root ? path.join(root, OBJECTS_DIR) : null;
  const registryFile = objectsRoot ? path.join(objectsRoot, "registry", "index.json") : null;
  const hasRegistry = Boolean(registryFile && fs.existsSync(registryFile));
  const docs = Array.isArray(documents) ? documents : [];
  for (let i = 0; i < docs.length; i += 1) {
    const doc = docs[i];
    const prefix = `documents[${i}]${doc?.id ? ` (${doc.id})` : ""}`;
    if (isObjectDocument(doc) && !hasRegistry) {
      errors.push(`${prefix} format=object requires objects/registry/index.json in repo`);
      continue;
    }
    if (!hasRegistry) continue;
    const pin = doc?.template;
    if (!pin?.id || !pin?.version) continue;
    try {
      const resolved = resolveTemplate(objectsRoot, `${pin.id}@${pin.version}`);
      if (resolved.digest !== pin.digest) {
        errors.push(
          `${prefix} template digest mismatch: declared ${pin.digest} but objects registry has ${resolved.digest} for ${pin.id}@${pin.version}`,
        );
      }
      if (resolved.deprecated) {
        errors.push(
          `${prefix} template ${pin.id}@${pin.version} is deprecated${resolved.replacedBy ? `; replace with ${resolved.replacedBy.id}@${resolved.replacedBy.version}` : ""}`,
        );
      }
    } catch (err) {
      errors.push(`${prefix} template ${pin.id}@${pin.version} is not resolvable in objects registry: ${err?.message ?? err}`);
    }
  }
  return errors;
}

function missingResult(base, detail) {
  return { ...base, status: "missing", detail };
}

function invalidResult(base, detail, object = null) {
  return { ...base, status: "invalid", detail, ...(object ? { object } : {}) };
}

/** Validate one object-format document instance in a packet worktree. */
export function validateObjectDocument({ worktree = null, doc = null } = {}) {
  const pin = doc?.template ?? {};
  const base = {
    format: "object",
    path: doc?.path ?? null,
    template: doc?.template ?? null,
  };
  if (!doc?.path) return invalidResult(base, "format=object 未声明对象实例路径");
  if (!worktree) return missingResult(base, "工作树不存在");
  const root = path.resolve(worktree);
  const target = path.resolve(root, doc.path);
  if (!insideRoot(root, target)) return missingResult(base, "文档路径越出工作树");
  const instanceFile = path.join(target, "instance.json");
  let stat = null;
  try { stat = fs.statSync(target); } catch { /* handled below */ }
  if (!stat || !stat.isDirectory()) return missingResult(base, "对象实例目录不存在");
  if (!fs.existsSync(instanceFile)) return missingResult(base, "对象实例缺少 instance.json");
  let data = null;
  try {
    data = JSON.parse(fs.readFileSync(instanceFile, "utf8"));
  } catch (err) {
    return invalidResult(base, `instance.json 不是合法 JSON：${err?.message ?? err}`);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return invalidResult(base, "instance.json 顶层必须是对象");

  const objectsRoot = objectStoreRoot(root);
  let report;
  try {
    report = validateInstanceData(objectsRoot, data, target, { checkRefs: true });
  } catch (err) {
    return invalidResult(base, `对象模板校验失败：${err?.message ?? err}`);
  }
  const errors = Array.isArray(report?.errors) ? [...report.errors] : [];
  const dataTemplate = data.template ?? {};
  if (dataTemplate.id !== pin.id || dataTemplate.version !== pin.version || dataTemplate.digest !== pin.digest) {
    errors.push({
      code: "DOCUMENT_TEMPLATE_PIN_MISMATCH",
      message: `实例模板 ${dataTemplate.id ?? "?"}@${dataTemplate.version ?? "?"} 与模式声明 ${pin.id ?? "?"}@${pin.version ?? "?"} 不一致`,
    });
  }
  if (!OBJECT_DOC_STATUSES.has(data.status)) {
    errors.push({
      code: "DOCUMENT_STATUS_NOT_REVIEWED",
      message: `对象状态为 ${data.status ?? "missing"}，交付物至少需要 review 或 approved`,
    });
  }
  const object = {
    schema: data.schema ?? null,
    id: data.id ?? null,
    title: data.title ?? null,
    status: data.status ?? null,
    version: data.version ?? null,
    template: dataTemplate,
    checks: Array.isArray(report?.checks) ? report.checks : [],
    warnings: Array.isArray(report?.warnings) ? report.warnings.slice(0, 5) : [],
    errors: errors.slice(0, MAX_REPORTED_ERRORS),
  };
  if (errors.length) {
    const summary = errors
      .slice(0, 3)
      .map((e) => `${e.code || "ERROR"}: ${e.message || e}`)
      .join("; ");
    return invalidResult(base, `对象实例校验失败：${summary}`, object);
  }
  return {
    ...base,
    status: "present",
    detail: `对象实例有效（${dataTemplate.id}@${dataTemplate.version} · ${data.status}）`,
    object,
  };
}

/**
 * Pre-create draft object instances for applicable object documents in a packet
 * worktree. Existing `instance.json` files are never overwritten so resumed
 * sessions and manual fixes keep their content.
 */
export function scaffoldObjectDocuments({ worktree = null, packet = null } = {}) {
  const docs = Array.isArray(packet?.documents) ? packet.documents : [];
  const results = { initialized: [], skipped: [], errors: [] };
  if (!worktree || !docs.length) return results;
  const root = path.resolve(worktree);
  const objectsRoot = objectStoreRoot(root);
  for (const doc of docs) {
    if (!isObjectDocument(doc)) continue;
    if (!whenApplies(doc, packet)) {
      results.skipped.push({ id: doc.id, reason: "when_not_triggered" });
      continue;
    }
    if (!doc.path) {
      results.errors.push({ id: doc.id, error: "format=object requires path" });
      continue;
    }
    const target = path.resolve(root, doc.path);
    if (!insideRoot(root, target)) {
      results.errors.push({ id: doc.id, error: "文档路径越出工作树" });
      continue;
    }
    const instanceFile = path.join(target, "instance.json");
    if (fs.existsSync(instanceFile)) {
      results.skipped.push({ id: doc.id, reason: "already_initialized" });
      continue;
    }
    try {
      if (fs.existsSync(target) && fs.readdirSync(target).length > 0) {
        throw new Error("目标目录非空但缺少 instance.json");
      }
      const templateRef = `${doc.template?.id}@${doc.template?.version}`;
      const rawId = `${packet.id ?? "packet"}-${doc.id}`;
      const normalized = rawId.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
      const instanceId = /^[a-z0-9]/.test(normalized) ? normalized : `doc-${normalized || "instance"}`;
      const res = initInstance(objectsRoot, {
        templateRef,
        outDir: target,
        id: instanceId,
        title: doc.title ?? doc.id,
        owner: "tide",
      });
      results.initialized.push({
        id: doc.id,
        path: doc.path,
        instanceId: res.instance.id,
        template: res.template,
      });
    } catch (err) {
      results.errors.push({ id: doc.id, error: String(err?.message ?? err) });
    }
  }
  return results;
}


function shortSha(sha) {
  return typeof sha === "string" && sha ? sha.slice(0, 8) : "未提交";
}

function areaForFile(file) {
  const parts = String(file || "").split("/").filter(Boolean);
  if (parts.length <= 1) return "(root)";
  if (parts[0] === "facet" && parts[1] === "web" && parts.length > 3) return parts.slice(0, 3).join("/");
  if (["facet", "lib", "test", "objects", "docs", "modes", "scripts"].includes(parts[0]) && parts.length > 2) {
    return parts.slice(0, 2).join("/");
  }
  return parts[0];
}

function cleanSessionSummary(raw) {
  const text = String(raw ?? "")
    .replace(/SPRINT_RESULT:\s*(?:DONE|BLOCKED)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length < 12) return "";
  if (/\b(?:TODO|TBD|FIXME)\b|__REQUIRED__/i.test(text)) return "";
  return text.slice(0, 220);
}

function isUntouchedChangeSummaryDraft(data) {
  if (!data || data.status !== "draft") return false;
  const b = data.blocks;
  if (!b || typeof b !== "object" || Array.isArray(b)) return false;
  const emptyStr = typeof b.summary !== "string" || b.summary.trim() === "";
  const emptyChanges = !Array.isArray(b.changes) || b.changes.length === 0;
  const emptyVerification = !Array.isArray(b.verification) || b.verification.length === 0;
  return emptyStr && emptyChanges && emptyVerification;
}

/**
 * Deterministically draft the untouched change-summary object from real packet
 * commit facts: session result marker, commit sha, and changed files. Human or
 * session-authored instances (status != draft, or any non-empty block) are
 * never overwritten. Verification uses the runner verify-command receipt when
 * supplied; otherwise it is recorded as pending and never fabricated as passed.
 */
export function buildAutoChangeSummary({ packet = {}, sprint = null, commit = null, sessionSummary = "", verificationReceipt = null } = {}) {
  const changedFiles = Array.isArray(commit?.changedFiles)
    ? commit.changedFiles
    : (Array.isArray(packet?.changedFiles) ? packet.changedFiles : []);
  const files = [...new Set(changedFiles.map((f) => String(f)).filter(Boolean))];
  const areas = new Map();
  for (const file of files) {
    const area = areaForFile(file);
    if (!areas.has(area)) areas.set(area, []);
    areas.get(area).push(file);
  }
  const changes = [...areas.entries()].slice(0, 8).map(([area, list]) => {
    const shown = list.slice(0, 6).join("、");
    const more = list.length > 6 ? ` 等 ${list.length} 个` : "";
    return {
      area,
      description: `更新 ${list.length} 个文件：${shown}${more}`.slice(0, 240),
    };
  });
  if (!changes.length) {
    changes.push({ area: "repository", description: "提交了工作树改动（提交已记录但文件清单为空）" });
  }
  const title = String(packet?.title ?? packet?.id ?? "工作包").trim() || "工作包";
  const sha = shortSha(commit?.commitSha ?? packet?.commitSha);
  const topAreas = [...areas.keys()].slice(0, 3).join("、") || "repository";
  const base = `完成「${title}」：提交 ${sha} 改动 ${files.length} 个文件，覆盖 ${topAreas}。`;
  const cleaned = cleanSessionSummary(sessionSummary ?? packet?.summary);
  const summary = (cleaned ? `${base} 会话结论：${cleaned}` : base).slice(0, 320);
  const marker = String(packet?.resultMarker ?? "DONE").toUpperCase();
  const verification = verificationReceipt ? [{
    command: String(verificationReceipt.command),
    result: String(verificationReceipt.result).slice(0, 600),
    status: verificationReceipt.status === "passed" ? "passed" : "failed",
  }] : [{
    command: `facet sprint run --id ${sprint?.sprintId ?? "<sprintId>"} --packet ${packet?.id ?? "<packetId>"}`,
    result: `会话结果 SPRINT_RESULT: ${marker}；提交 ${sha}；改动 ${files.length} 个文件（运行器自动起草，未额外执行测试命令）`,
    status: "pending",
  }];
  return { summary, changes, verification };
}

/**
 * Fill untouched draft object documents after a packet turn/commit. Currently
 * supports template `doc-change-summary`; other templates stay with the
 * session because their content requires domain judgement. Returns a summary
 * suitable for diagnostics on the packet record.
 */
export function autofillObjectDocuments({ worktree = null, packet = null, sprint = null, commit = null, stage = null, verificationReceipt = null } = {}) {
  const docs = Array.isArray(packet?.documents) ? packet.documents : [];
  const results = { filled: [], skipped: [], errors: [] };
  if (!worktree || !docs.length) return results;
  if (String(packet?.resultMarker ?? "").toUpperCase() !== "DONE") {
    results.skipped.push({ id: "*", reason: "result_not_done" });
    return results;
  }
  const root = path.resolve(worktree);
  const objectsRoot = objectStoreRoot(root);
  for (const doc of docs) {
    if (!isObjectDocument(doc)) continue;
    if (!whenApplies(doc, packet)) {
      results.skipped.push({ id: doc.id, reason: "when_not_triggered" });
      continue;
    }
    if (stage && doc.stage && doc.stage !== stage) {
      results.skipped.push({ id: doc.id, reason: "stage_not_reached" });
      continue;
    }
    if (!doc.path) {
      results.errors.push({ id: doc.id, error: "format=object requires path" });
      continue;
    }
    const target = path.resolve(root, doc.path);
    if (!insideRoot(root, target)) {
      results.errors.push({ id: doc.id, error: "文档路径越出工作树" });
      continue;
    }
    const instanceFile = path.join(target, "instance.json");
    if (!fs.existsSync(instanceFile)) {
      results.skipped.push({ id: doc.id, reason: "instance_not_scaffolded" });
      continue;
    }
    let data;
    try {
      data = JSON.parse(fs.readFileSync(instanceFile, "utf8"));
    } catch (err) {
      results.errors.push({ id: doc.id, error: `instance.json 不是合法 JSON：${err?.message ?? err}` });
      continue;
    }
    const templateId = data?.template?.id ?? doc?.template?.id;
    if (templateId !== "doc-change-summary") {
      results.skipped.push({ id: doc.id, reason: "no_autofill_generator" });
      continue;
    }
    if (!isUntouchedChangeSummaryDraft(data)) {
      results.skipped.push({ id: doc.id, reason: data?.status === "draft" ? "draft_has_content" : "not_draft" });
      continue;
    }
    const generated = buildAutoChangeSummary({ packet, sprint, commit, sessionSummary: packet?.summary, verificationReceipt });
    const changelogEntry = verificationReceipt
      ? `运行器根据真实提交、变更文件清单、会话结果与 verify 命令回执自动起草变更摘要（verification=${generated.verification[0].status}）`
      : "运行器根据真实提交、变更文件清单与会话结果自动起草变更摘要；验证记录待补充真实测试回执";
    const candidate = {
      ...data,
      status: "review",
      blocks: generated,
      changelog: [
        ...(Array.isArray(data.changelog) ? data.changelog : []),
        { version: data.version, change: changelogEntry },
      ],
    };
    try {
      const report = validateInstanceData(objectsRoot, candidate, target, { checkRefs: true });
      if (!report?.ok) {
        results.errors.push({ id: doc.id, error: "自动起草后的实例未通过校验", details: (report?.errors || []).slice(0, 3) });
        continue;
      }
      fs.writeFileSync(instanceFile, JSON.stringify(candidate, null, 2) + "\n");
      results.filled.push({ id: doc.id, path: doc.path, instanceId: candidate.id, changedFiles: generated.changes.length });
      if (verificationReceipt) results.verification = { status: generated.verification[0].status, command: generated.verification[0].command };
    } catch (err) {
      results.errors.push({ id: doc.id, error: `自动起草失败：${err?.message ?? err}` });
    }
  }
  return results;
}

export default {
  isObjectDocument,
  objectStoreRoot,
  validateModeDocumentTemplates,
  validateObjectDocument,
  scaffoldObjectDocuments,
  buildAutoChangeSummary,
  autofillObjectDocuments,
};