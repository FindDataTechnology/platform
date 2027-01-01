// ── Pack manifest abilityRefs writeback (dry-run / apply) ───────────────────
//
// Domain migration produces a ready-only ability ref plan grouped by packId.
// This module locates local pack manifests (`manifest.json` with `id` matching
// the packId) and merges missing refs without overwriting or reordering any
// existing binding. Blocked abilities are never written.

import fs from "node:fs";
import path from "node:path";

export const PACK_REF_WRITEBACK_SCHEMA = "ability-pack-ref-writeback/1";
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", "coverage"]);

function trimStr(value) {
  return typeof value === "string" ? value.trim() : "";
}

function refId(entry) {
  if (typeof entry === "string") {
    const clean = entry.trim();
    if (!clean) return null;
    const at = clean.indexOf("@");
    return at > 0 ? clean.slice(0, at) : clean;
  }
  if (entry && typeof entry === "object") return trimStr(entry.id ?? entry.abilityId ?? entry.ability_id) || null;
  return null;
}

/** Build the ready-only pack ref writeback plan from a domain import report. */
export function buildPackRefPlan(report) {
  const plan = {};
  const items = Array.isArray(report?.items) ? report.items : [];
  for (const item of items) {
    const packId = trimStr(item?.packId);
    if (!packId) continue;
    if (!plan[packId]) {
      const binding = report?.packBindings?.[packId];
      plan[packId] = {
        packId,
        pack: trimStr(binding?.pack) || packId,
        desiredRefs: [],
        blockedAbilityIds: [],
        skippedAbilityIds: [],
      };
    }
    const entry = plan[packId];
    if (item.status === "ready") {
      if (!entry.desiredRefs.some((ref) => ref.id === item.id)) entry.desiredRefs.push({ id: item.id, range: "*" });
    } else if (item.status === "blocked") {
      entry.blockedAbilityIds.push(item.id);
    } else {
      entry.skippedAbilityIds.push(item.id);
    }
  }
  for (const entry of Object.values(plan)) {
    entry.desiredRefs.sort((a, b) => a.id.localeCompare(b.id));
    entry.blockedAbilityIds = [...new Set(entry.blockedAbilityIds)].sort();
    entry.skippedAbilityIds = [...new Set(entry.skippedAbilityIds)].sort();
  }
  return plan;
}

/**
 * Merge desired refs into existing manifest `abilityRefs`, preserving every
 * existing entry verbatim (order + range/channel included). Only missing ids
 * are appended.
 */
export function mergePackAbilityRefs(existingRefs, desiredRefs) {
  const existing = Array.isArray(existingRefs) ? [...existingRefs] : [];
  const seen = new Set();
  for (const entry of existing) {
    const id = refId(entry);
    if (id) seen.add(id);
  }
  const added = [];
  for (const desired of Array.isArray(desiredRefs) ? desiredRefs : []) {
    const id = refId(desired);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const next = typeof desired === "string" ? { id: desired, range: "*" } : { ...desired };
    if (typeof next.id !== "string" || !next.id) next.id = id;
    if (!next.range) next.range = "*";
    existing.push(next);
    added.push(id);
  }
  return { refs: existing, added, changed: added.length > 0 };
}

function readManifestFile(file) {
  try {
    const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return null;
    return manifest;
  } catch {
    return null;
  }
}

function walkManifests(root, out, depth = 0) {
  if (depth > 4) return;
  let stat;
  try { stat = fs.statSync(root); } catch { return; }
  if (stat.isFile()) {
    if (path.basename(root) === "manifest.json" || root.endsWith(".json")) {
      const manifest = readManifestFile(root);
      const id = trimStr(manifest?.id);
      if (id && !out.has(id)) out.set(id, { manifestPath: root, manifest });
    }
    return;
  }
  if (!stat.isDirectory()) return;
  const manifestFile = path.join(root, "manifest.json");
  if (fs.existsSync(manifestFile)) {
    const manifest = readManifestFile(manifestFile);
    const id = trimStr(manifest?.id);
    if (id && !out.has(id)) {
      out.set(id, { manifestPath: manifestFile, manifest });
      return;
    }
  }
  let entries = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
    walkManifests(path.join(root, entry.name), out, depth + 1);
  }
}

/** Index local pack manifests by their manifest.id (first match wins). */
export function indexPackManifests(packsDirs = []) {
  const index = new Map();
  for (const dir of Array.isArray(packsDirs) ? packsDirs : []) {
    if (!dir) continue;
    walkManifests(path.resolve(dir), index);
  }
  return index;
}

function writeJsonAtomic(file, value, fsImpl = fs) {
  const body = `${JSON.stringify(value, null, 2)}\n`;
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fsImpl.writeFileSync(tmp, body);
  fsImpl.renameSync(tmp, file);
}

/**
 * Determine/apply pack manifest ref writebacks for a domain import report.
 * `eligibleAbilityIds` (optional Set/array) restricts desired refs to abilities
 * that were actually published or already present during `--apply`.
 */
export function applyPackRefWritebacks({
  report,
  eligibleAbilityIds = null,
  packsDirs = [],
  apply = false,
  fsImpl = fs,
} = {}) {
  const plan = report?.packRefPlan && typeof report.packRefPlan === "object" ? report.packRefPlan : buildPackRefPlan(report);
  const eligible = eligibleAbilityIds == null
    ? null
    : eligibleAbilityIds instanceof Set
      ? eligibleAbilityIds
      : new Set(Array.isArray(eligibleAbilityIds) ? eligibleAbilityIds : []);
  const index = indexPackManifests(packsDirs);
  const results = [];
  let updated = 0;
  let wouldUpdate = 0;
  let unchanged = 0;
  let failed = 0;

  for (const entry of Object.values(plan)) {
    const desired = (entry.desiredRefs || []).filter((ref) => !eligible || eligible.has(ref.id));
    const deferred = (entry.desiredRefs || []).filter((ref) => eligible && !eligible.has(ref.id)).map((ref) => ref.id);
    const hit = index.get(entry.packId);
    if (!hit) {
      failed += 1;
      results.push({
        packId: entry.packId,
        pack: entry.pack,
        status: "failed",
        error: "pack_manifest_not_found",
        added: [],
        blockedAbilityIds: entry.blockedAbilityIds || [],
        ...(deferred.length ? { deferredAbilityIds: deferred } : {}),
      });
      continue;
    }
    let current;
    try {
      current = JSON.parse(fsImpl.readFileSync(hit.manifestPath, "utf8"));
    } catch (err) {
      failed += 1;
      results.push({ packId: entry.packId, pack: entry.pack, manifestPath: hit.manifestPath, status: "failed", error: `manifest_read_failed: ${err.message}`, added: [] });
      continue;
    }
    const merged = mergePackAbilityRefs(current.abilityRefs, desired);
    if (!merged.changed) {
      unchanged += 1;
      results.push({
        packId: entry.packId,
        pack: entry.pack,
        manifestPath: hit.manifestPath,
        status: "unchanged",
        added: [],
        abilityRefs: merged.refs,
        blockedAbilityIds: entry.blockedAbilityIds || [],
        ...(deferred.length ? { deferredAbilityIds: deferred } : {}),
      });
      continue;
    }
    if (apply) {
      const next = { ...current, abilityRefs: merged.refs };
      try {
        writeJsonAtomic(hit.manifestPath, next, fsImpl);
        updated += 1;
        results.push({
          packId: entry.packId,
          pack: entry.pack,
          manifestPath: hit.manifestPath,
          status: "updated",
          added: merged.added,
          abilityRefs: merged.refs,
          blockedAbilityIds: entry.blockedAbilityIds || [],
          ...(deferred.length ? { deferredAbilityIds: deferred } : {}),
        });
      } catch (err) {
        failed += 1;
        results.push({ packId: entry.packId, pack: entry.pack, manifestPath: hit.manifestPath, status: "failed", error: `manifest_write_failed: ${err.message}`, added: merged.added });
      }
    } else {
      wouldUpdate += 1;
      results.push({
        packId: entry.packId,
        pack: entry.pack,
        manifestPath: hit.manifestPath,
        status: "would_update",
        added: merged.added,
        abilityRefs: merged.refs,
        blockedAbilityIds: entry.blockedAbilityIds || [],
        ...(deferred.length ? { deferredAbilityIds: deferred } : {}),
      });
    }
  }

  return {
    schema: PACK_REF_WRITEBACK_SCHEMA,
    mode: apply ? "apply" : "dry-run",
    packsDirs: (Array.isArray(packsDirs) ? packsDirs : []).map((d) => path.resolve(d)),
    packCount: Object.keys(plan).length,
    updated,
    wouldUpdate,
    unchanged,
    failed,
    results,
  };
}
