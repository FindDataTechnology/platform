#!/usr/bin/env node
// Committed-tree completeness gate (2026-11-28).
//
// What this catches: a file the IMAGE will contain imports a relative `.js`
// module the COMMIT does not contain. Images are cut from `git archive <ref>`
// and the Dockerfile's `COPY . .` takes the whole tree, so an import of a module
// that only ever existed in someone's working tree is absent at boot:
//
//   2026-11-28  lib/fleet-ops-manager.js imported ./team-structure.js, which
//               had never been `git add`ed → image run 46037755619 died with
//               ERR_MODULE_NOT_FOUND: file:///app/lib/team-structure.js while
//               every local run was green.
//
// Scope: the RUNTIME reachability set, not the whole repo. Build/test/docs trees
// (scripts/, e2e/, docs/, openspec/, test/) legitimately contain string literals
// that look like imports, and shipping them is not a claim this gate makes. The
// roots below are the directories the image actually runs from.
//
//   node scripts/check-committed-tree.mjs [--root <dir>]
//
// Exit 0 = every relative import reachable from the runtime roots lands in the
// commit. Exit 1 = at least one does not, or a runtime-root file is untracked
// (it would be absent from the image too).

import { execFileSync } from "node:child_process";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { resolve, dirname, join, normalize, relative, extname } from "node:path";
import { RUNTIME_ROOTS, RUNTIME_FILES, CODE_EXT, importCandidates, SCAN_EXCLUDE_SUBDIRS } from "./lib/runtime-scan-roots.mjs";

const argRoot = process.argv.indexOf("--root");
const ROOT = resolve(argRoot > -1 ? process.argv[argRoot + 1] : resolve(import.meta.dirname, ".."));
// `git ls-files` on the full repo is >1 MiB (25k+ paths); execFileSync's default
// maxBuffer is 1 MiB, so it threw ENOBUFS and the catch below used to report
// "not a git repository" while exiting 0 — the gate silently passed on a real
// repo. Give it a generous buffer and fail loud on any git error.
const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();

// Known-good exceptions: a runtime import that is deliberately pending a commit
// by whoever owns that work. Keep this EMPTY in the steady state — every entry
// is a defect that will ship a broken image the moment the importing commit
// lands without its module.
const BASELINE = new Set([
  // fleet-run-workbench §2 (in flight, another session owns it): server.js's
  // uncommitted workbench-host change imports this file. Delete this line when
  // that change is committed WITH the module.
  "server.js->server/run-workbench-host.js",
]);

// Untracked files sitting in a runtime root are also absent from the image, so
// they fail the gate. Keep this EMPTY in the steady state — gitignore'd build
// artefacts under runtime roots are the only legitimate entries.
const UNTRACKED_BASELINE = new Set([]);

// Roots/files the image runs from, shared with check-import-integrity (single
// definition: scripts/lib/runtime-scan-roots.mjs).
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "dist-opensource", "__pycache__", "test-results"]);

let tracked;
try {
  tracked = new Set(git("ls-files").split("\n").filter(Boolean));
} catch (err) {
  const reason = String(err?.message ?? err).split("\n")[0].slice(0, 200);
  console.error(`check-committed-tree: git ls-files failed in ${ROOT} — cannot verify the committed tree (${reason}).`);
  process.exit(1);
}

const IMPORT_RE =
  /(?:^|[^\w$.])(?:import\s*\(\s*|import\s[^;()]*?from\s*|export\s[^;()]*?from\s*|import\s+)["'](\.{1,2}\/[^"']+)["']/g;

// Same marker as check-import-integrity / check-orphan-test-imports / unit-shard:
// a `// workspace-only:` suite resolves sibling repos a single-repo checkout
// does not carry, so its imports being outside the commit is by design.
const WORKSPACE_MARK = /^\s*\/\/\s*workspace-only:/m;

function* walk(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (SKIP_DIRS.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.isFile() && CODE_EXT.test(e.name)) yield p;
  }
}

const defects = [];
const untracked = [];
const seen = new Set();
function check(fileRel, src) {
  if (WORKSPACE_MARK.test(src.slice(0, 4000))) return;
  for (const m of src.matchAll(IMPORT_RE)) {
    const spec = m[1];
    const ext = extname(spec);
    if (ext && !CODE_EXT.test(ext)) continue; // styles/data assets are not module imports
    const base = normalize(join(dirname(fileRel), spec));
    const key = `${fileRel}->${base}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (BASELINE.has(key)) continue;
    const candidates = importCandidates(base);
    if (candidates.some((c) => tracked.has(c))) continue;
    const onDisk = candidates.find((c) => existsSync(join(ROOT, c)));
    if (onDisk) defects.push({ file: fileRel, target: onDisk });
    // Absent from disk entirely is a different bug (check-import-integrity).
  }
}

for (const f of RUNTIME_FILES) {
  if (!tracked.has(f)) {
    if (!UNTRACKED_BASELINE.has(f) && existsSync(join(ROOT, f))) untracked.push(f);
    continue;
  }
  check(f, readFileSync(join(ROOT, f), "utf8"));
}
const EXCL = new Set(SCAN_EXCLUDE_SUBDIRS.map((d) => d.replace(/\/+$/, "")));
for (const root of RUNTIME_ROOTS) {
  for (const abs of walk(join(ROOT, root))) {
    const rel = relative(ROOT, abs);
    if ([...EXCL].some((d) => rel === d || rel.startsWith(d + "/"))) continue;
    if (!tracked.has(rel)) {
      if (!UNTRACKED_BASELINE.has(rel)) untracked.push(rel);
      continue;
    }
    check(rel, readFileSync(abs, "utf8"));
  }
}

if (defects.length === 0 && untracked.length === 0) {
  console.log("check-committed-tree: OK — every relative import reachable from the runtime roots is committed.");
  process.exit(0);
}

if (defects.length > 0) {
  console.error(
    `check-committed-tree: ${defects.length} runtime import(s) point at a file the commit does not contain.\n` +
      "The image is cut from the commit, so these would be absent at boot:",
  );
  for (const d of defects) console.error(`  ${d.file}  ->  ${d.target}  (in the working tree, not committed)`);
}
if (untracked.length > 0) {
  console.error(
    `check-committed-tree: ${untracked.length} runtime file(s) are untracked — the image would omit them:`,
  );
  for (const f of untracked) console.error(`  ${f}`);
}
console.error("\n  fix: git add the file(s), or change/remove the import.");
process.exit(1);