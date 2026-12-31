/**
 * One runtime, one version — proved from the lockfiles, not from a comment.
 *
 * The supply gate can prove a package is registered and unique *as a capability*
 * (`syntax-highlight` has one active runtime). It cannot prove both front-ends
 * resolve that runtime to the *same release*: `web/package-lock.json` and
 * `facet/web/package-lock.json` are independent trees, so shiki 1.29.2 in one
 * and 2.x in the other is a green gate and two copies of the grammar engine.
 *
 * This module reads each lockfile's own entry for a package (falling back to the
 * installed `node_modules/<pkg>/package.json` when a lockfile is stale or the
 * package is linked), then reports every package that lands on more than one
 * version across the roots that actually import it.
 *
 * It never guesses: a package with no readable version anywhere is reported as
 * `unknown`, not silently skipped.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Lockfile that governs a front-end root, nearest first. */
function lockfilesFor(repoRoot, roots) {
  return roots.map((root) => {
    const candidates = [
      join(repoRoot, root, "package-lock.json"),
      // facet/web is a workspace-less nested app; its lockfile lives beside it,
      // and the repo root lockfile covers packages/*.
      join(repoRoot, "package-lock.json"),
    ];
    const found = candidates.find((file) => existsSync(file));
    return { root, lockfile: found ?? null };
  });
}

function versionFromLockfile(lockfile, pkg) {
  if (!lockfile) return null;
  let data;
  try {
    data = JSON.parse(readFileSync(lockfile, "utf8"));
  } catch {
    return null;
  }
  const entry = data.packages?.[`node_modules/${pkg}`];
  if (entry?.version) return { version: entry.version, from: "lockfile" };
  // npm links workspace packages without a version in some lockfile layouts.
  if (entry?.link) return { version: "link", from: "lockfile-link" };
  return null;
}

function versionFromInstalled(repoRoot, root, pkg) {
  const file = join(repoRoot, root, "node_modules", pkg, "package.json");
  if (!existsSync(file)) return null;
  try {
    const { version } = JSON.parse(readFileSync(file, "utf8"));
    return version ? { version, from: "installed" } : null;
  } catch {
    return null;
  }
}

/**
 * @param {object} args
 * @param {string} args.repoRoot
 * @param {string[]} args.roots       front-end roots, e.g. ["web", "facet/web"]
 * @param {Array<{pkg:string, root:string}>} args.imports  scanned imports
 * @returns {{checked:number, conflicts:Array<{pkg:string, level:"error"|"warn", sites:Array<{root:string,version:string,from:string}>}>, unknown:string[]}}
 */
export function versionReport({ repoRoot, roots, imports }) {
  const byPkg = new Map();
  for (const item of imports) {
    if (!item?.pkg) continue;
    if (!byPkg.has(item.pkg)) byPkg.set(item.pkg, new Set());
    byPkg.get(item.pkg).add(item.root);
  }

  const tables = lockfilesFor(repoRoot, roots);
  const conflicts = [];
  const unknown = [];
  let checked = 0;

  for (const [pkg, importers] of byPkg) {
    // Only roots that import it *and* have a resolvable version can disagree.
    const sites = [];
    for (const root of importers) {
      const table = tables.find((entry) => entry.root === root);
      if (!table) continue;
      const found = versionFromLockfile(table.lockfile, pkg) ?? versionFromInstalled(repoRoot, root, pkg);
      if (!found) continue;
      if (found.version === "link") continue;
      sites.push({ root, version: found.version, from: found.from });
    }
    if (sites.length === 0) {
      unknown.push(pkg);
      continue;
    }
    checked += 1;
    const distinct = new Set(sites.map((site) => site.version));
    if (distinct.size > 1) {
      // A major split means two incompatible runtimes in one product (React 18
      // and 19 hooks, echarts 5 and 6 typings). A minor/patch split is drift:
      // worth printing, not worth a red gate.
      const majors = new Set(sites.map((site) => site.version.split(".")[0]));
      conflicts.push({ pkg, level: majors.size > 1 ? "error" : "warn", sites });
    }
  }

  return { checked, conflicts, unknown };
}

/** Human-readable site list: `web@1.29.2 (lockfile)`, … */
export const describeSites = (sites) =>
  sites.map((site) => `${site.root}@${site.version} (${site.from})`).join(", ");

export const registryDirOf = (file) => dirname(file);
