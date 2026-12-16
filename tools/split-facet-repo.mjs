#!/usr/bin/env node
// One-way mirror: paas tree → the standalone facet repo (openspec: facet-own-repo 1.3).
//
// Transitional shape (proposal §2): paas keeps facet/ until phase 3, and
// FindDataTechnology/facet receives exactly the facet-side face:
//   facet/**  ·  packages/facet-*/**  ·  .github/workflows/facet-image.yml
// Everything else in paas (server/, gateway/, other packages) stays behind —
// the scope allowlist below is the whole boundary, and the test pins it with
// a negative fixture.
//
// Source files come from `git ls-files`, so untracked/ignored trees
// (node_modules, dist) can never leak into the mirror.
//
// Run:
//   node tools/split-facet-repo.mjs --target <dir> [--source <dir>] [--dry-run]
//
// Writing is compare-then-write, so a second run over an unchanged source
// writes zero files (idempotent by construction, not by a stamp file).
// shortcut: files deleted from the source linger in the target until phase 3
// tears down facet/ in paas; upgrade if the target accumulates orphan files.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "../scripts/lib/entrypoint.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const IN_SCOPE = [
  (p) => p.startsWith("facet/"),
  (p) => /^packages\/facet-[^/]+\//.test(p),
  (p) => p === ".github/workflows/facet-image.yml",
];

/** Filter a repo-relative tracked-file list down to the facet face. */
export function selectMirrorPaths(tracked) {
  return tracked.filter((p) => IN_SCOPE.some((hit) => hit(p))).sort();
}

/** Tracked files under `root` (repo-relative), via git — never the fs walk. */
export function trackedFiles(root) {
  return execFileSync("git", ["-C", root, "ls-files"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\n")
    .filter(Boolean);
}

/**
 * Copy the facet face from sourceRoot to targetRoot.
 * Returns { paths, written, unchanged, dryRun }; dry run computes the same plan
 * and touches nothing (not even the target directory).
 */
export function mirrorTree({ sourceRoot, targetRoot, tracked, dryRun = false }) {
  const paths = selectMirrorPaths(tracked ?? trackedFiles(sourceRoot));
  const written = [];
  const unchanged = [];
  for (const rel of paths) {
    const body = readFileSync(path.join(sourceRoot, rel));
    const dest = path.join(targetRoot, rel);
    if (existsSync(dest) && readFileSync(dest).equals(body)) {
      unchanged.push(rel);
      continue;
    }
    written.push(rel);
    if (dryRun) continue;
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, body);
  }
  return { paths, written, unchanged, dryRun };
}

if (isEntrypoint(import.meta.url)) {
  const argv = process.argv.slice(2);
  const arg = (name, fallback) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
  };
  if (argv.includes("-h") || argv.includes("--help")) {
    process.stdout.write("usage: node tools/split-facet-repo.mjs --target <dir> [--source <dir>] [--dry-run]\n");
    process.exit(0);
  }
  const target = arg("target");
  if (!target) {
    process.stderr.write("split-facet-repo: --target <dir> is required\n");
    process.exit(1);
  }
  const result = mirrorTree({
    sourceRoot: path.resolve(arg("source", REPO)),
    targetRoot: path.resolve(target),
    dryRun: argv.includes("--dry-run"),
  });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
