// Template-pin upgrade helpers for Tide mode documents and packet object instances.
//
// Two explicit, auditable operations close the template lifecycle loop:
//   - upgradeModeDocuments: rewrite `documents[].template` pins in mode.json to
//     registry `replacedBy` targets (or an explicit `--to`), dry-run by default;
//   - migratePacketDocuments: upgrade object instances in an active packet
//     worktree to a replacement/explicit template version, repoint the packet
//     document declaration (and stage overrides), refresh documentResults and
//     append a `packet.documentMigrations` audit entry. Mode snapshots remain
//     immutable; new sprints keep the mode-level plan until the mode itself is
//     upgraded.
//
// Fail-closed: deprecated targets, digest drift and invalid source instances
// never mutate files or packet records.

import fs from "node:fs";
import path from "node:path";
import { planInstanceUpgrade, resolveTemplate, upgradeInstanceInPlace } from "./object-templates/store.js";
import { validateModeDocumentTemplates, validateObjectDocument } from "./development-doc-objects.js";
import { loadDevModeSnapshot } from "./development-modes.js";

const MAX_MIGRATION_LOG = 50;
const FROZEN_PACKET_STATUSES = new Set(["integrated", "landed", "no_changes"]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function templateRef(pin) {
  return pin?.id && pin?.version ? `${pin.id}@${pin.version}` : null;
}

function samePin(a, b) {
  return Boolean(a && b) && a.id === b.id && a.version === b.version && a.digest === b.digest;
}

function insideRoot(root, target) {
  const base = path.resolve(root) + path.sep;
  const abs = path.resolve(target);
  return abs === path.resolve(root) || abs.startsWith(base);
}

function requireObjectsRoot(root) {
  const abs = path.resolve(root);
  const registry = path.join(abs, "registry", "index.json");
  if (!fs.existsSync(registry)) {
    const err = new Error(`objects registry not found: ${registry}`);
    err.code = "OBJECTS_REGISTRY_MISSING";
    throw err;
  }
  return abs;
}

function resolveUpgradeTarget(objectsRoot, pin, { toRef = null, filterByTemplateId = false } = {}) {
  if (!pin?.id || !pin?.version) {
    return { ok: false, code: "DOCUMENT_TEMPLATE_PIN_INCOMPLETE", message: "文档缺少完整 template pin（id/version/digest）" };
  }
  if (toRef) {
    const target = resolveTemplate(objectsRoot, String(toRef));
    if (target.deprecated) {
      return { ok: false, code: "TARGET_TEMPLATE_DEPRECATED", message: `目标模板 ${target.refString} 仍为 deprecated` };
    }
    if (target.id !== pin.id) {
      if (filterByTemplateId) return { ok: false, skipped: true, code: "TEMPLATE_ID_FILTERED" };
      return { ok: false, code: "TEMPLATE_ID_MISMATCH", message: `文档模板 ${pin.id} 与目标 ${target.id} 不一致` };
    }
    if (samePin(pin, target.ref)) return { ok: false, skipped: true, code: "ALREADY_ON_TARGET" };
    if (pin.digest && target.version === pin.version && target.digest !== pin.digest) {
      return { ok: false, code: "TEMPLATE_PIN_DRIFT", message: `声明摘要 ${pin.digest} 与注册表 ${target.refString} 不一致` };
    }
    return { ok: true, target, via: "explicit" };
  }
  let current;
  try {
    current = resolveTemplate(objectsRoot, `${pin.id}@${pin.version}`);
  } catch (err) {
    return { ok: false, code: err?.code ?? "TEMPLATE_UNRESOLVABLE", message: String(err?.message ?? err) };
  }
  if (current.deprecated && current.replacedBy?.id && current.replacedBy?.version) {
    let target = resolveTemplate(objectsRoot, `${current.replacedBy.id}@${current.replacedBy.version}`);
    let hops = 0;
    while (target.deprecated && target.replacedBy?.id && target.replacedBy?.version && hops < 8) {
      target = resolveTemplate(objectsRoot, `${target.replacedBy.id}@${target.replacedBy.version}`);
      hops += 1;
    }
    if (target.deprecated) {
      return { ok: false, code: "NO_ACTIVE_REPLACEMENT", message: `模板 ${target.refString} 的替换链仍全部 deprecated` };
    }
    if (target.id !== pin.id) {
      if (filterByTemplateId) return { ok: false, skipped: true, code: "TEMPLATE_ID_FILTERED" };
      return { ok: false, code: "TEMPLATE_ID_MISMATCH", message: `替换模板 ${target.id} 与原模板 ${pin.id} 不一致` };
    }
    if (samePin(pin, target.ref)) return { ok: false, skipped: true, code: "ALREADY_ON_TARGET" };
    return { ok: true, target, via: "replacedBy" };
  }
  if (pin.digest && current.digest !== pin.digest) {
    return { ok: false, code: "TEMPLATE_PIN_DRIFT", message: `声明摘要 ${pin.digest} 与注册表 ${current.refString} 不一致` };
  }
  return {
    ok: false,
    skipped: true,
    code: "NO_REPLACEMENT",
    message: current.deprecated
      ? `模板 ${current.refString} 已 deprecated 但未声明 replacedBy；请用 --to 指定目标版本`
      : `模板 ${current.refString} 未 deprecated；如需升级请用 --to 指定目标版本`,
  };
}

/** Rewrite a packet document pin in packet.documents and matching stage overrides. */
function repointPacketDocument(packet, docId, nextPin) {
  let touched = 0;
  if (Array.isArray(packet.documents)) {
    packet.documents = packet.documents.map((doc) => {
      if (doc?.id !== docId) return doc;
      touched += 1;
      return { ...doc, template: { ...nextPin } };
    });
  }
  if (isPlainObject(packet.stageOverrides)) {
    const next = {};
    for (const [stageId, override] of Object.entries(packet.stageOverrides)) {
      if (!isPlainObject(override)) { next[stageId] = override; continue; }
      const copy = { ...override };
      for (const field of ["addDocuments", "replaceDocuments"]) {
        if (!Array.isArray(copy[field])) continue;
        copy[field] = copy[field].map((doc) => {
          if (doc?.id !== docId) return doc;
          touched += 1;
          return { ...doc, template: { ...nextPin } };
        });
      }
      next[stageId] = copy;
    }
    packet.stageOverrides = next;
  }
  return touched;
}

function refreshedDocumentResult(packet, doc, worktree) {
  const existing = (Array.isArray(packet.documentResults) ? packet.documentResults : []).find((r) => r?.id === doc.id) ?? {};
  const validated = validateObjectDocument({ worktree, doc });
  return {
    id: doc.id,
    title: doc.title ?? existing.title ?? doc.id,
    stage: doc.stage ?? existing.stage ?? null,
    scope: doc.scope ?? existing.scope ?? "packet",
    required: Boolean(doc.required ?? existing.required),
    ...(doc.when ? { when: doc.when } : {}),
    applicable: existing.applicable !== false,
    format: "object",
    path: doc.path ?? existing.path ?? null,
    template: doc.template ?? existing.template ?? null,
    ...validated,
  };
}

/**
 * Dry-run or apply template upgrades for object documents of one packet.
 * `documents` is the effective document plan (after stage overrides).
 */
export function migratePacketDocuments({
  sprint = null,
  packet = null,
  documents = [],
  worktree = null,
  toRef = null,
  docId = null,
  fill = false,
  write = false,
  by = "operator",
  note = "",
  at = new Date().toISOString(),
} = {}) {
  if (!packet || typeof packet !== "object") {
    const err = new Error("packet is required");
    err.code = "USAGE";
    throw err;
  }
  if (FROZEN_PACKET_STATUSES.has(packet.status)) {
    const err = new Error(`packet ${packet.id ?? ""} is already ${packet.status}; documents are frozen`);
    err.code = "PACKET_FROZEN";
    err.details = { packetId: packet.id ?? null, status: packet.status };
    throw err;
  }
  const wt = path.resolve(worktree ?? packet.worktree ?? "");
  if (!worktree && !packet.worktree) {
    const err = new Error(`packet ${packet.id ?? ""} has no worktree`);
    err.code = "WORKTREE_MISSING";
    throw err;
  }
  if (!fs.existsSync(wt)) {
    const err = new Error(`packet worktree not found: ${wt}`);
    err.code = "WORKTREE_MISSING";
    err.details = { packetId: packet.id ?? null, worktree: wt };
    throw err;
  }
  const objectsRoot = requireObjectsRoot(path.join(wt, "objects"));
  const allDocs = (Array.isArray(documents) ? documents : []).filter((doc) => doc && doc.format === "object");
  const selected = docId ? allDocs.filter((doc) => doc.id === docId) : allDocs;
  if (docId && !selected.length) {
    const err = new Error(`object document not found in packet plan: ${docId}`);
    err.code = "DOCUMENT_NOT_FOUND";
    err.details = { packetId: packet.id ?? null, docId, available: allDocs.map((doc) => doc.id) };
    throw err;
  }
  if (toRef) resolveTemplate(objectsRoot, String(toRef));

  const results = [];
  let planned = 0;
  let migrated = 0;
  let skipped = 0;
  let failed = 0;
  for (const doc of selected) {
    const base = {
      docId: doc.id ?? null,
      title: doc.title ?? doc.id ?? null,
      path: doc.path ?? null,
      from: doc.template ? { id: doc.template.id, version: doc.template.version, digest: doc.template.digest ?? null } : null,
    };
    if (!doc.id || !doc.path) {
      failed += 1;
      results.push({ ...base, ok: false, status: "failed", code: "DOCUMENT_PATH_MISSING", message: "文档缺少 id 或 path" });
      continue;
    }
    const targetDir = path.resolve(wt, doc.path);
    if (!insideRoot(wt, targetDir)) {
      failed += 1;
      results.push({ ...base, ok: false, status: "failed", code: "DOCUMENT_PATH_ESCAPE", message: "文档路径越出工作树" });
      continue;
    }
    if (!fs.existsSync(path.join(targetDir, "instance.json"))) {
      failed += 1;
      results.push({ ...base, ok: false, status: "failed", code: "INSTANCE_MISSING", message: "对象实例目录不存在或缺少 instance.json" });
      continue;
    }
    let resolution;
    try {
      resolution = resolveUpgradeTarget(objectsRoot, doc.template, { toRef });
    } catch (err) {
      resolution = { ok: false, code: err?.code ?? "TEMPLATE_UNRESOLVABLE", message: String(err?.message ?? err) };
    }
    if (!resolution.ok) {
      if (resolution.skipped) {
        skipped += 1;
        results.push({ ...base, ok: true, status: "skipped", code: resolution.code, message: resolution.message ?? null });
      } else {
        failed += 1;
        results.push({ ...base, ok: false, status: "failed", code: resolution.code, message: resolution.message ?? String(resolution.code) });
      }
      continue;
    }
    const target = resolution.target;
    const to = { id: target.id, version: target.version, digest: target.digest };
    const ref = `${target.id}@${target.version}`;
    if (!write) {
      let plan;
      try {
        plan = planInstanceUpgrade(objectsRoot, targetDir, ref, { fill });
      } catch (err) {
        failed += 1;
        results.push({ ...base, to, ok: false, status: "failed", code: err?.code ?? "UPGRADE_PLAN_FAILED", message: String(err?.message ?? err) });
        continue;
      }
      if (plan.skipped) {
        skipped += 1;
        results.push({ ...base, to, ok: true, status: "skipped", code: "ALREADY_ON_TARGET", message: plan.reason ?? null });
      } else if (!plan.ok) {
        failed += 1;
        results.push({ ...base, to, ok: false, status: "failed", code: "UPGRADE_INVALID", message: "升级计划未通过校验", errors: plan.errors ?? [], schemaDiff: plan.schemaDiff ?? null });
      } else {
        planned += 1;
        results.push({
          ...base,
          to,
          ok: true,
          status: "planned",
          via: resolution.via,
          nextVersion: plan.nextVersion ?? null,
          filledFields: plan.filledFields ?? [],
          schemaDiff: plan.schemaDiff ?? null,
          warnings: plan.warnings ?? [],
        });
      }
      continue;
    }
    let applied;
    try {
      applied = upgradeInstanceInPlace(objectsRoot, targetDir, ref, { fill });
    } catch (err) {
      applied = { ok: false, code: err?.code ?? "UPGRADE_FAILED", errors: [{ code: err?.code ?? "UPGRADE_FAILED", message: String(err?.message ?? err) }] };
    }
    if (!applied.ok) {
      failed += 1;
      results.push({
        ...base,
        to,
        ok: false,
        status: "failed",
        code: applied.code ?? "UPGRADE_INVALID",
        message: "对象实例升级失败，未修改实例或 packet pin",
        errors: applied.errors ?? [],
        schemaDiff: applied.schemaDiff ?? null,
      });
      continue;
    }
    if (!Array.isArray(packet.documents) || !packet.documents.length) {
      packet.documents = (Array.isArray(documents) ? documents : [])
        .filter((item) => item && !item.overridden && item.id && item.path)
        .map((item) => ({ ...item, ...(item.template ? { template: { ...item.template } } : {}) }));
    }
    const nextPin = { id: target.id, version: target.version, digest: target.digest };
    const updatedDoc = { ...doc, template: nextPin };
    const touched = repointPacketDocument(packet, doc.id, nextPin);
    const nextResult = refreshedDocumentResult(packet, updatedDoc, wt);
    const resultsList = Array.isArray(packet.documentResults) ? packet.documentResults : [];
    const foundIndex = resultsList.findIndex((r) => r?.id === doc.id);
    if (foundIndex >= 0) packet.documentResults = resultsList.map((r, i) => (i === foundIndex ? nextResult : r));
    else packet.documentResults = [...resultsList, nextResult];
    const audit = {
      at,
      by: String(by ?? "operator").trim().slice(0, 80) || "operator",
      note: String(note ?? "").trim().slice(0, 500),
      action: "document_migrate",
      docId: doc.id,
      path: doc.path,
      from: base.from,
      to: nextPin,
      nextVersion: applied.nextVersion ?? null,
      filledFields: applied.filledFields ?? [],
      resultStatus: nextResult.status,
      status: nextResult.status,
    };
    packet.documentMigrations = [...(Array.isArray(packet.documentMigrations) ? packet.documentMigrations : []), audit].slice(-MAX_MIGRATION_LOG);
    migrated += 1;
    results.push({
      ...base,
      to: nextPin,
      ok: true,
      status: "migrated",
      via: resolution.via,
      touchedDocuments: touched,
      nextVersion: applied.nextVersion ?? null,
      filledFields: applied.filledFields ?? [],
      resultStatus: nextResult.status,
      result: nextResult,
    });
  }

  return {
    ok: failed === 0,
    dryRun: !write,
    fill: Boolean(fill),
    sprintId: sprint?.sprintId ?? null,
    packetId: packet.id ?? null,
    worktree: wt,
    to: toRef ? String(toRef) : null,
    doc: docId ? String(docId) : null,
    scanned: selected.length,
    planned,
    migrated,
    skipped,
    failed,
    results,
  };
}

/**
 * Dry-run or rewrite mode document pins to registry replacement targets.
 * `filterByTemplateId` makes an explicit `--to` apply only to documents using
 * that template id (other templates in the same mode are skipped, not failed).
 */
export function upgradeModeDocuments({
  repoRoot = process.cwd(),
  modesDir = null,
  modeId = null,
  toRef = null,
  write = false,
} = {}) {
  const root = path.resolve(repoRoot);
  const modesRoot = path.resolve(modesDir ?? path.join(root, "modes"));
  const objectsRoot = requireObjectsRoot(path.join(root, "objects"));
  if (toRef) {
    const target = resolveTemplate(objectsRoot, String(toRef));
    if (target.deprecated) {
      const err = new Error(`target template ${target.refString} is deprecated`);
      err.code = "TARGET_TEMPLATE_DEPRECATED";
      throw err;
    }
  }
  const modeDirs = [];
  if (modeId) {
    const dir = path.join(modesRoot, String(modeId));
    if (!fs.existsSync(path.join(dir, "mode.json"))) {
      const err = new Error(`development mode not found: ${modeId}`);
      err.code = "DEV_MODE_NOT_FOUND";
      throw err;
    }
    modeDirs.push({ id: String(modeId), dir });
  } else if (fs.existsSync(modesRoot)) {
    for (const entry of fs.readdirSync(modesRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (fs.existsSync(path.join(modesRoot, entry.name, "mode.json"))) modeDirs.push({ id: entry.name, dir: path.join(modesRoot, entry.name) });
    }
  }
  modeDirs.sort((a, b) => a.id.localeCompare(b.id));

  const modes = [];
  let plannedChanges = 0;
  let upgradedChanges = 0;
  let skipped = 0;
  let failed = 0;
  for (const { id, dir } of modeDirs) {
    const manifestPath = path.join(dir, "mode.json");
    let rawText;
    let manifest;
    try {
      rawText = fs.readFileSync(manifestPath, "utf8");
      manifest = JSON.parse(rawText);
    } catch (err) {
      failed += 1;
      modes.push({ id, manifestPath, ok: false, changed: 0, changes: [], skipped: 0, failed: 1, code: "MODE_MANIFEST_INVALID", message: String(err?.message ?? err) });
      continue;
    }
    const docs = Array.isArray(manifest.documents) ? manifest.documents : [];
    if (!docs.length) {
      skipped += 1;
      modes.push({ id, manifestPath, ok: true, changed: 0, changes: [], skipped: 1, failed: 0, code: "NO_DOCUMENTS", message: "模式未声明 documents（可能完全继承基础模式）" });
      continue;
    }
    const changes = [];
    const modeSkipped = [];
    const modeFailed = [];
    const nextDocs = docs.map((doc) => {
      if (!isPlainObject(doc) || !doc.template?.id || !doc.template?.version) return doc;
      const base = {
        documentId: doc.id ?? null,
        from: { id: doc.template.id, version: doc.template.version, digest: doc.template.digest ?? null },
      };
      let resolution;
      try {
        resolution = resolveUpgradeTarget(objectsRoot, doc.template, { toRef, filterByTemplateId: true });
      } catch (err) {
        resolution = { ok: false, code: err?.code ?? "TEMPLATE_UNRESOLVABLE", message: String(err?.message ?? err) };
      }
      if (!resolution.ok) {
        const item = { ...base, code: resolution.code, message: resolution.message ?? null };
        if (resolution.skipped) modeSkipped.push(item);
        else modeFailed.push(item);
        return doc;
      }
      const to = { id: resolution.target.id, version: resolution.target.version, digest: resolution.target.digest };
      changes.push({ ...base, to, via: resolution.via });
      return { ...doc, template: { ...to } };
    });
    if (modeFailed.length) {
      failed += modeFailed.length;
      modes.push({ id, manifestPath, ok: false, changed: 0, changes, skipped: modeSkipped.length, failed: modeFailed.length, errors: modeFailed, ...(modeSkipped.length ? { skippedItems: modeSkipped } : {}) });
      continue;
    }
    if (!changes.length) {
      skipped += 1;
      modes.push({ id, manifestPath, ok: true, changed: 0, changes: [], skipped: 1, failed: 0, ...(modeSkipped.length ? { skippedItems: modeSkipped } : {}) });
      continue;
    }
    const validationErrors = validateModeDocumentTemplates(nextDocs, { repoRoot: root, errors: [] });
    if (validationErrors.length) {
      failed += changes.length;
      modes.push({ id, manifestPath, ok: false, changed: 0, changes, skipped: modeSkipped.length, failed: changes.length, errors: validationErrors.map((message) => ({ code: "MODE_DOCUMENT_INVALID", message })) });
      continue;
    }
    if (!write) {
      plannedChanges += changes.length;
      modes.push({ id, manifestPath, ok: true, dryRun: true, changed: changes.length, changes, skipped: modeSkipped.length, failed: 0, ...(modeSkipped.length ? { skippedItems: modeSkipped } : {}) });
      continue;
    }
    const updated = { ...manifest, documents: nextDocs };
    const tmp = `${manifestPath}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(updated, null, 2) + "\n", "utf8");
      fs.renameSync(tmp, manifestPath);
      // Validate the effective mode snapshot; roll back manifest on failure.
      loadDevModeSnapshot(id, { repoRoot: root, dir: modesRoot });
    } catch (err) {
      try { fs.writeFileSync(manifestPath, rawText, "utf8"); } catch { /* best effort restore */ }
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
      failed += changes.length;
      modes.push({ id, manifestPath, ok: false, changed: 0, changes, skipped: modeSkipped.length, failed: changes.length, code: err?.code ?? "MODE_UPGRADE_FAILED", message: String(err?.message ?? err) });
      continue;
    }
    upgradedChanges += changes.length;
    modes.push({ id, manifestPath, ok: true, dryRun: false, changed: changes.length, changes, skipped: modeSkipped.length, failed: 0, ...(modeSkipped.length ? { skippedItems: modeSkipped } : {}) });
  }

  return {
    ok: failed === 0,
    dryRun: !write,
    write: Boolean(write),
    to: toRef ? String(toRef) : null,
    modesScanned: modes.length,
    changedModes: modes.filter((m) => m.changed > 0).length,
    plannedChanges: write ? 0 : plannedChanges,
    upgradedChanges,
    skipped,
    failed,
    modes,
  };
}

export default {
  migratePacketDocuments,
  upgradeModeDocuments,
};