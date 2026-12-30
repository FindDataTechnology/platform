// runtime-dirs.mjs — the single source of the runtime DIRECTORIES the desktop
// installer must pack (desktop-catch-up-release).
//
// Two consumers, one list:
//   - electron-builder.js generates its positive files-list entries from it
//   - scripts/verify-bundle.js proves every project-relative spawn path in
//     supervisor/descriptors.js lands inside this list and exists on disk
//
// The bug class this closes has three shipped instances: a runtime directory
// referenced by code but absent from the packaging file list —
//   2026-10-07  lib/       packaged app died on ERR_MODULE_NOT_FOUND at boot
//   v1.3.10     services/  exe died on "Cannot find services/search-relay/scoped-token.js"
//   v1.3.13     agent-runner/ (probable) fleet seat spawn fails after pairing
// Root-level runtime FILES (server.js, paths.js, *.json data) ride the files
// list's file globs and are out of this list's scope.

import fs from "node:fs";
import path from "node:path";

export const RUNTIME_DIRS = [
  "lib", // shared server-side modules (2026-10-07 lesson)
  "server", // HTTP/WS routes and server modules
  "gateway", // gateway wiring
  "services", // late-joining service runtimes (v1.3.10 lesson)
  "agent-runner", // desktop fleet seat runner — supervisor descriptor spawn (v1.3.13 lesson)
  "dsh-profile-template", // dsh profile scaffold + bridge plugin, materialized at runtime
  "electron", // desktop shell: main / preload / preferences
  "supervisor", // child-process supervisor + descriptors
  "bootstrap", // first-run bootstrap
  // server-side imports of the core workspace package (role recipes/surfaces,
  // imported as .ts and run on the bundled Node ≥23's type stripping) — caught
  // by the v1.3.18 local dist boot smoke, would have bricked the installer.
  // (Note: server/routes/bots.js's "../bots/…" resolves INSIDE server/** —
  // relative import paths resolve from the importing file, not the root.)
  "packages",
  // facet/ — server/plugin-catalog.js imports ../facet/supply-catalog.js, and
  // facet/fleets-db.js is the facet runtime's own module. Nothing pulled it in
  // until the first real installer build caught it (v1.3.29: the packaged app
  // crash-looped on ERR_MODULE_NOT_FOUND for facet/supply-catalog.js, which
  // surfaced as "steward.json never appeared" in installer-e2e). Fourth
  // instance of this bug class — see the header.
  "facet",
];

// Descriptor-referenced directories that ride DEDICATED files-list entries of
// their own (node_modules/**, public/**, web/dist/**, skills/**) rather than
// the RUNTIME_DIRS-generated block. The coverage gate accepts either set —
// what it refuses is a referenced directory with NO packing path at all.
export const PACKED_ELSEWHERE_DIRS = ["node_modules", "public", "web", "skills"];

// Supervisor descriptors spawn children with project-relative entry paths:
//   args: [path.join(projectRoot, "agent-runner", "index.js")]
// Extract every such reference as { kind: "dir"|"file", name } — a multi-segment
// path's first segment is a directory, a single segment is a root file.
export function descriptorSpawnRefs(source) {
  const refs = [];
  const seen = new Set();
  const re = /path\.join\(\s*projectRoot\s*,\s*(?:"([^"]+)"|'([^']+)')/g;
  for (let m = re.exec(String(source ?? "")); m; m = re.exec(String(source ?? ""))) {
    const first = (m[1] ?? m[2]).split("/")[0];
    if (!first || seen.has(first)) continue;
    seen.add(first);
    refs.push({ kind: first.includes(".") ? "file" : "dir", name: first });
  }
  return refs;
}

// The gate verify-bundle runs before packing: every descriptor-referenced
// directory must be a RUNTIME_DIRS member (hence in the files list) and every
// referenced entry must exist in the build tree. Returns problem strings; an
// empty array means the packaged tree will cover the descriptor spawn graph.
// Root-level import targets: a file under server/ that does
// `import ... from "../facet/supply-catalog.js"` reaches a TOP-LEVEL
// directory. The descriptor gate above only covers spawn paths, so four
// releases shipped without a directory the server actually imports
// (lib/ 2026-10-07, services/ v1.3.10, agent-runner/ v1.3.13, facet/ v1.3.29
// — the last one crash-looped the packaged app and read as "steward never
// booted"). Scan the runtime JS for those imports and require the target dir
// to be packed.
export function importTargetDirs({ root, dirs = ["server", "supervisor", "electron", "lib"] } = {}) {
  const found = new Set();
  const IMPORT_RE = /(?:^|\n)\s*(?:import|export)[^\n]*?from\s+["'](\.\.\/[^"']+)["']|(?:^|\n)\s*import\(\s*["'](\.\.\/[^"']+)["']/g;
  for (const dir of dirs) {
    const base = path.join(root, dir);
    if (!fs.existsSync(base)) continue;
    for (const entry of fs.readdirSync(base, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.[cm]?js$/.test(entry.name)) continue;
      const file = path.join(entry.parentPath ?? entry.path, entry.name);
      const src = fs.readFileSync(file, "utf8");
      for (const m of src.matchAll(IMPORT_RE)) {
        const spec = m[1] ?? m[2];
        const first = spec.replace(/^\.\.\//, "").split("/")[0];
        if (first && !first.startsWith(".")) found.add(first);
      }
    }
  }
  return found;
}

// Directories that legitimately exist outside the packed set: source-only
// trees and build inputs that never run in the packaged app.
const NOT_RUNTIME = new Set(["test", "tests", "e2e", "scripts", "openspec", "docs", "app", "web", "dist-opensource", "dsh-matrix", "k8s", "argocd", "site-plaza", "site-zhiyu", "miniapp", "demo", "evidence", "reports", "logs"]);

export function importCoverageProblems({ root, dirs } = {}) {
  const covered = new Set([...RUNTIME_DIRS, ...PACKED_ELSEWHERE_DIRS]);
  const problems = [];
  for (const dir of importTargetDirs({ root, dirs })) {
    if (NOT_RUNTIME.has(dir) || covered.has(dir)) continue;
    if (!fs.existsSync(path.join(root, dir)) || !fs.statSync(path.join(root, dir)).isDirectory()) continue;
    problems.push(
      `runtime code imports ../${dir}/… but ${dir}/ is in neither RUNTIME_DIRS nor PACKED_ELSEWHERE_DIRS — the packaged app would crash on ERR_MODULE_NOT_FOUND`,
    );
  }
  return problems;
}

export function runtimeDirCoverageProblems({ root, descriptorSource }) {
  const covered = new Set([...RUNTIME_DIRS, ...PACKED_ELSEWHERE_DIRS]);
  const problems = [];
  for (const ref of descriptorSpawnRefs(descriptorSource)) {
    if (ref.kind === "dir" && !covered.has(ref.name)) {
      problems.push(
        `supervisor descriptor spawns ${ref.name}/… but it is in neither RUNTIME_DIRS nor PACKED_ELSEWHERE_DIRS (scripts/lib/runtime-dirs.mjs) — the installer would omit it`,
      );
    }
    if (!fs.existsSync(path.join(root, ref.name))) {
      problems.push(`descriptor-referenced ${ref.kind} missing from the build tree: ${ref.name}`);
    }
  }
  for (const d of RUNTIME_DIRS) {
    if (!fs.existsSync(path.join(root, d))) {
      problems.push(`RUNTIME_DIRS entry missing from the build tree: ${d}`);
    }
  }
  return problems;
}
