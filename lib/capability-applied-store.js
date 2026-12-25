// Durable applied-file store for capability revisions.
//
// The revision ledger (~/.facet/capability-revisions.json) records *that* a
// revision was applied, but the runtime files it edits (packs/*/manifest.json,
// capability-profiles/*.yaml) live in an operator-managed runtime tree that
// may be re-synced from a source checkout. When that happens, auto-applied
// cost/trigger/calibration changes silently disappear.
//
// After every successful apply we snapshot each changed file (full content +
// sha256) under <root>/capability-applied/files/<kind>/<relPath> and keep an
// index.json. The scheduled loop tick reconciles runtime files back to their
// snapshots before reading/applying, so an auto-apply survives a runtime tree
// sync. An optional source root (FACET_CAPSET_SOURCE_ROOT) can also be
// mirrored when its target file already exists, so a git checkout stops
// drifting too.
//
// No secrets are stored here: these are pack manifests and capability profiles.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export const CAPABILITY_APPLIED_STORE_SCHEMA = "capability-applied-store/1";
export const CAPABILITY_APPLIED_RECONCILE_SCHEMA = "capability-applied-reconcile/1";

const VALID_KINDS = new Set(["packs", "profiles"]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sha256(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function writeFileAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

export function resolveAppliedStoreDir({ root = null, env = process.env, home = null, storeDir = null } = {}) {
  if (typeof storeDir === "string" && storeDir.trim()) return path.resolve(storeDir.trim());
  if (typeof env?.FACET_CAPABILITY_APPLIED_DIR === "string" && env.FACET_CAPABILITY_APPLIED_DIR.trim()) {
    return path.resolve(env.FACET_CAPABILITY_APPLIED_DIR.trim());
  }
  let rootDir;
  if (typeof root === "string" && root.trim()) rootDir = path.resolve(root.trim());
  else if (typeof env?.FACET_ROOT === "string" && env.FACET_ROOT.trim()) rootDir = path.resolve(env.FACET_ROOT.trim());
  else rootDir = path.join(home ?? os.homedir(), ".facet");
  return path.join(rootDir, "capability-applied");
}

function storeIndexFile(storeDir) {
  return path.join(storeDir, "index.json");
}

function snapshotPathFor(storeDir, kind, relPath) {
  return path.join(storeDir, "files", kind, ...relPath.split("/"));
}

function assertKind(kind) {
  if (!VALID_KINDS.has(kind)) {
    throw Object.assign(new Error(`unknown applied-store kind '${kind}'`), { code: "INVALID_APPLIED_STORE" });
  }
}

function normalizeRelPath(relPath) {
  if (typeof relPath !== "string" || !relPath.trim()) {
    throw Object.assign(new Error("applied-store entry needs a relPath"), { code: "INVALID_APPLIED_STORE" });
  }
  const normalized = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized || normalized.split("/").some((part) => !part || part === "." || part === "..")) {
    throw Object.assign(new Error(`applied-store entry path escapes its root: '${relPath}'`), { code: "INVALID_APPLIED_STORE" });
  }
  return normalized;
}

export function readAppliedStore(storeDir) {
  const indexFile = storeIndexFile(storeDir);
  if (!fs.existsSync(indexFile)) {
    return { schema: CAPABILITY_APPLIED_STORE_SCHEMA, files: {} };
  }
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(indexFile, "utf8"));
  } catch (err) {
    throw Object.assign(new Error(`capability applied store index is not valid JSON: ${err.message}`), {
      code: "INVALID_APPLIED_STORE",
    });
  }
  if (!isPlainObject(doc) || doc.schema !== CAPABILITY_APPLIED_STORE_SCHEMA || !isPlainObject(doc.files)) {
    throw Object.assign(new Error("capability applied store index has an unexpected shape"), {
      code: "INVALID_APPLIED_STORE",
    });
  }
  return doc;
}

/**
 * Snapshot changed runtime files into the durable store.
 * entries: [{kind: "packs"|"profiles", relPath: "demo/manifest.json", filePath: "/abs/..."}]
 */
export function recordAppliedFiles({
  storeDir = null,
  entries = [],
  revisionId = null,
  by = null,
  now = Date.now(),
  env = process.env,
  sourceRoot = undefined,
  root = null,
} = {}) {
  const dir = resolveAppliedStoreDir({ root, env, storeDir });
  const indexFile = storeIndexFile(dir);
  const doc = readAppliedStore(dir);
  const at = new Date(now).toISOString();
  const unique = new Map();
  for (const entry of entries) {
    if (!isPlainObject(entry)) continue;
    assertKind(entry.kind);
    const relPath = normalizeRelPath(entry.relPath);
    const key = `${entry.kind}/${relPath}`;
    if (!unique.has(key)) unique.set(key, { ...entry, relPath, key });
  }
  const effectiveSourceRoot =
    typeof sourceRoot === "string" && sourceRoot.trim()
      ? path.resolve(sourceRoot.trim())
      : typeof env?.FACET_CAPSET_SOURCE_ROOT === "string" && env.FACET_CAPSET_SOURCE_ROOT.trim()
        ? path.resolve(env.FACET_CAPSET_SOURCE_ROOT.trim())
        : null;

  const recorded = [];
  const snapshots = [];
  const sourceMirror = [];
  const nextFiles = { ...doc.files };

  for (const entry of unique.values()) {
    const sourceFile = entry.filePath ? path.resolve(String(entry.filePath)) : null;
    if (!sourceFile || !fs.existsSync(sourceFile)) {
      throw Object.assign(new Error(`applied file is missing: ${entry.key}`), { code: "APPLIED_FILE_MISSING" });
    }
    const content = fs.readFileSync(sourceFile);
    const digest = sha256(content);
    const snapFile = snapshotPathFor(dir, entry.kind, entry.relPath);
    writeFileAtomic(snapFile, content);
    nextFiles[entry.key] = {
      kind: entry.kind,
      relPath: entry.relPath,
      sha256: digest,
      bytes: content.length,
      revisionId: revisionId ?? null,
      updatedAt: at,
    };
    recorded.push(entry.key);
    snapshots.push({ key: entry.key, kind: entry.kind, relPath: entry.relPath, content });
  }

  if (numberRecorded(recorded) === 0) {
    return { schema: CAPABILITY_APPLIED_STORE_SCHEMA, ok: true, storeDir: dir, indexFile, recorded: [], sourceMirror };
  }

  for (const snap of snapshots) {
    if (!effectiveSourceRoot) break;
    const targetBase = snap.kind === "packs"
      ? path.join(effectiveSourceRoot, "packs")
      : path.join(effectiveSourceRoot, "capability-profiles");
    const target = path.join(targetBase, ...snap.relPath.split("/"));
    if (!fs.existsSync(target)) {
      sourceMirror.push({ key: snap.key, written: false, reason: "source-target-missing" });
      continue;
    }
    writeFileAtomic(target, snap.content);
    sourceMirror.push({ key: snap.key, written: true });
  }

  const indexDoc = {
    ...doc,
    schema: CAPABILITY_APPLIED_STORE_SCHEMA,
    files: nextFiles,
    lastRevisionId: revisionId ?? doc.lastRevisionId ?? null,
    lastAppliedBy: by ?? doc.lastAppliedBy ?? null,
    updatedAt: at,
  };
  writeFileAtomic(indexFile, `${JSON.stringify(indexDoc, null, 2)}\n`);
  return { schema: CAPABILITY_APPLIED_STORE_SCHEMA, ok: true, storeDir: dir, indexFile, recorded, sourceMirror };
}

function numberRecorded(recorded) {
  return Array.isArray(recorded) ? recorded.length : 0;
}

/**
 * Reconcile runtime files back to their durable snapshots. Only files present
 * in the store are touched; untouched runtime files are left alone.
 */
export function reconcileAppliedFiles({
  storeDir = null,
  root = null,
  env = process.env,
  packsDir = null,
  profilesDir = null,
  dryRun = false,
} = {}) {
  const dir = resolveAppliedStoreDir({ root, env, storeDir });
  const doc = readAppliedStore(dir);
  const keys = Object.keys(doc.files).sort();
  const restored = [];
  const upToDate = [];
  const skipped = [];
  const missingSnapshots = [];
  const corruptSnapshots = [];

  for (const key of keys) {
    const entry = doc.files[key];
    if (!isPlainObject(entry)) {
      skipped.push({ key, reason: "invalid-entry" });
      continue;
    }
    let kind;
    let relPath;
    try {
      kind = entry.kind;
      assertKind(kind);
      relPath = normalizeRelPath(entry.relPath ?? key.split("/").slice(1).join("/"));
    } catch {
      skipped.push({ key, reason: "invalid-entry" });
      continue;
    }
    const base = kind === "packs"
      ? (typeof packsDir === "string" && packsDir ? path.resolve(packsDir) : null)
      : (typeof profilesDir === "string" && profilesDir ? path.resolve(profilesDir) : null);
    if (!base) {
      skipped.push({ key, reason: kind === "packs" ? "no-packs-dir" : "no-profiles-dir" });
      continue;
    }
    const target = path.join(base, ...relPath.split("/"));
    const relCheck = path.relative(base, target);
    if (!relCheck || relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
      skipped.push({ key, reason: "path-escape" });
      continue;
    }
    const snapFile = snapshotPathFor(dir, kind, relPath);
    if (!fs.existsSync(snapFile)) {
      missingSnapshots.push({ key, snapshot: snapFile });
      continue;
    }
    const snapContent = fs.readFileSync(snapFile);
    const snapSha = sha256(snapContent);
    if (typeof entry.sha256 === "string" && entry.sha256 && entry.sha256 !== snapSha) {
      corruptSnapshots.push({ key, expected: entry.sha256, actual: snapSha });
      continue;
    }
    const targetContent = fs.existsSync(target) ? fs.readFileSync(target) : null;
    if (targetContent && sha256(targetContent) === snapSha) {
      upToDate.push(key);
      continue;
    }
    const action = targetContent ? "overwritten" : "recreated";
    if (dryRun) {
      restored.push({ key, action: "would-restore", reason: action, file: target });
      continue;
    }
    writeFileAtomic(target, snapContent);
    restored.push({ key, action, file: target, sha256: snapSha });
  }

  return {
    schema: CAPABILITY_APPLIED_RECONCILE_SCHEMA,
    ok: corruptSnapshots.length === 0,
    storeDir: dir,
    checked: keys.length,
    restored,
    upToDate,
    skipped,
    missingSnapshots,
    corruptSnapshots,
    dryRun,
  };
}