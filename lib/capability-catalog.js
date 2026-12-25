// ── Capability catalog (host side of capability-set/1) ─────────────────────
//
// The kernel module (`packages/facet-kernel/src/capability-assembly.js`) is
// pure: it knows atoms and sets, never a filesystem or a database. This file is
// the host glue that builds a catalog from real packs:
//
//   · packs/<id>/manifest.json         (repo layout, `facet capability` default)
//   · installed_packs rows             ({ packId, manifest } — app DB read face)
//
// Cost honesty: a declared `cost` wins. A skill atom with no declared cost gets
// an ESTIMATE from its SKILL.md byte size (bytes / 3 — mixed CJK/ASCII prose
// lands near 3 bytes per token). It is a proxy, not a measurement; it exists so
// the budget guard has something grounded to cut on before real token stats
// arrive. Missing file ⇒ cost stays null and the resolver falls back to
// DEFAULT_ATOM_COST_TOKENS.

import fs from "node:fs";
import path from "node:path";
import { capabilityAtomsFromManifest } from "../packages/facet-kernel/src/capability-assembly.js";

export const SKILL_COST_BYTES_PER_TOKEN = 3;
export const SKILL_COST_MIN_TOKENS = 120;
export const SKILL_COST_MAX_TOKENS = 20_000;

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/** Estimate a skill's context cost from its SKILL.md size; null when unreadable. */
export function estimateSkillCostTokens(packDir, skillName) {
  if (typeof packDir !== "string" || !packDir || typeof skillName !== "string" || !skillName) return null;
  try {
    const file = path.join(packDir, "skills", skillName, "SKILL.md");
    const bytes = fs.statSync(file).size;
    if (!Number.isFinite(bytes) || bytes <= 0) return null;
    const raw = Math.ceil(bytes / SKILL_COST_BYTES_PER_TOKEN);
    return Math.max(SKILL_COST_MIN_TOKENS, Math.min(SKILL_COST_MAX_TOKENS, raw));
  } catch {
    return null;
  }
}

function withSkillCostEstimate(atoms, packDir) {
  return atoms.map((atom) => {
    if (atom.kind !== "skill" || atom.cost != null) return atom;
    const est = estimateSkillCostTokens(packDir, atom.ref);
    return est == null ? atom : { ...atom, cost: est, costSource: "estimated-bytes" };
  });
}

/** Atoms of one pack directory (manifest.json inside). */
export function catalogFromPackDir(packDir) {
  const file = path.join(packDir, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  // Several older manifests carry no `id`; the directory name is the pack id
  // everywhere else in the installer — never collapse them all into "pack".
  const packId = typeof manifest?.id === "string" && manifest.id.trim() ? manifest.id.trim() : path.basename(packDir);
  return catalogFromManifest(manifest, { packDir, packId });
}

/** Atoms of one manifest object; `packDir` enables the SKILL.md cost estimate. */
export function catalogFromManifest(manifest, { packDir = null, packId = null } = {}) {
  const atoms = capabilityAtomsFromManifest(manifest, { packId: packId ?? manifest?.id ?? null });
  return packDir ? withSkillCostEstimate(atoms, packDir) : atoms;
}

/**
 * Build a catalog from a directory of pack directories (`<dir>/<pack>/manifest.json`).
 * Missing directory / unreadable manifest entries are reported in `skipped`,
 * never silently swallowed into an empty-looking healthy catalog.
 */
export function catalogFromPacksDir(packsDir) {
  const atoms = [];
  const skipped = [];
  let dirs = [];
  try {
    dirs = fs.readdirSync(packsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  } catch (err) {
    return { atoms, skipped: [{ dir: packsDir, reason: `unreadable packs dir: ${err?.code ?? "error"}` }], packCount: 0 };
  }
  let packCount = 0;
  for (const name of dirs) {
    const packDir = path.join(packsDir, name);
    if (!fs.existsSync(path.join(packDir, "manifest.json"))) continue;
    try {
      const packAtoms = catalogFromPackDir(packDir);
      atoms.push(...packAtoms);
      packCount += 1;
    } catch (err) {
      skipped.push({ dir: name, reason: err?.message || String(err) });
    }
  }
  return { atoms, skipped, packCount };
}

/** Build a catalog from `installed_packs` rows (`{ packId, manifest }`). */
export function catalogFromInstalledPacks(rows) {
  const atoms = [];
  const skipped = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!isPlainObject(row) || !isPlainObject(row.manifest)) {
      skipped.push({ dir: row?.packId ?? "(unknown)", reason: "manifest missing" });
      continue;
    }
    try {
      atoms.push(...catalogFromManifest(row.manifest, { packId: row.packId ?? null }));
    } catch (err) {
      skipped.push({ dir: row.packId ?? "(unknown)", reason: err?.message || String(err) });
    }
  }
  return { atoms, skipped, packCount: (Array.isArray(rows) ? rows.length : 0) - skipped.length };
}