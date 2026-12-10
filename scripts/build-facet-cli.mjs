#!/usr/bin/env node
// ── Facet CLI bundle builder (openspec: refactor-facet-cli-structure, task 0) ─
//
// The published package cannot ship the loose module graph. `facet/cli/facet.js`
// imports `../../lib/*` and `../../skill-materialize.js` — both ABOVE the npm
// package root, so npm can never ship them — and reads its own `package.json`
// plus two JSON tables relative to `import.meta.url` at import time. The only
// self-contained shape is one bundle, produced here and shipped via `files`.
//
// `prepack` runs this, so `npm pack` / `npm publish` always build first.
//
//   dist/facet.js               esbuild bundle: facet.js + ./helpers + ../../lib/* +
//                               ../../skill-materialize.js + js-yaml (inlined — js-yaml
//                               is a dev-tree dep, not a facet/cli dependency)
//   dist/harness-catalog.json   read by lib/harness-catalog.js at import
//   dist/runtime-profiles.json  read by lib/runtime-profiles.js at import
//   dist/schemas/*.json         read by run-card's loadSchema at validation time
//                               (`new URL("./schemas/<kind>.schema.json", import.meta.url)`)
//                               — inlined into the bundle, so it looks HERE
//   dist/package.json           facet.js reads VERSION from its own package.json
//
// Every asset above is read relative to `import.meta.url`, which after bundling
// is this dist directory — so each one MUST be copied beside the bundle.
//
// esbuild itself is a dev-tree tool, never a published dependency. Resolution
// order: FACET_ESBUILD (binary path) → repo-root node_modules → package-local.

import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkgDir = path.join(repoRoot, "facet", "cli");

const distDir = path.join(pkgDir, "dist");
const bundle = path.join(distDir, "facet.js");

const esbuildBin = [
  process.env.FACET_ESBUILD,
  path.join(repoRoot, "node_modules", "esbuild", "bin", "esbuild"),
  path.join(pkgDir, "node_modules", "esbuild", "bin", "esbuild"),
  path.join(repoRoot, "node_modules", ".bin", "esbuild"),
  path.join(pkgDir, "node_modules", ".bin", "esbuild"),
].find((p) => p && existsSync(p));

// js-yaml ships `exports["."].import` → dist/js-yaml.mjs, which has no default
// export while skill-materialize.js does `import yaml from "js-yaml"` — esbuild
// versions disagree on whether to error there. Pinning the import to the CJS
// entry (which `module.exports` the yaml namespace) makes the bundle stable
// across esbuild versions.
const jsYamlEntry = [
  process.env.FACET_JS_YAML,
  path.join(repoRoot, "node_modules", "js-yaml", "index.js"),
  path.join(pkgDir, "node_modules", "js-yaml", "index.js"),
].find((p) => p && existsSync(p));

// run-card's loadSchema reads `./schemas/<kind>.schema.json` from its OWN
// module URL. Bundled, that URL becomes dist/facet.js — so the schemas must be
// copied to dist/schemas/ or `publish --listing` (and anything else validating
// a run card) dies with ENOENT before it ever reaches the network.
const runCardSchemas = [
  process.env.FACET_RUN_CARD_SCHEMAS,
  path.join(repoRoot, "node_modules", "@finddatatechnology", "run-card", "src", "schemas"),
  path.join(pkgDir, "node_modules", "@finddatatechnology", "run-card", "src", "schemas"),
].find((p) => p && existsSync(p));

if (!esbuildBin) {
  console.error(
    "build-facet-cli: esbuild not found. Expected the repo-root dev tree " +
      "(node_modules/esbuild) or FACET_ESBUILD=<path to esbuild binary>.",
  );
  process.exit(1);
}
if (!jsYamlEntry) {
  console.error(
    "build-facet-cli: js-yaml not found. Expected node_modules/js-yaml next to " +
      "the repo root, or FACET_JS_YAML=<path to js-yaml/index.js>.",
  );
  process.exit(1);
}
if (!runCardSchemas) {
  console.error(
    "build-facet-cli: run-card schemas not found. Expected " +
      "node_modules/@finddatatechnology/run-card/src/schemas, or " +
      "FACET_RUN_CARD_SCHEMAS=<path to that directory>.",
  );
  process.exit(1);
}

// Clear first so a failed build leaves NO stale bundle behind (a stale dist/
// would pack as "success" while shipping an old CLI).
rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

const build = spawnSync(
  esbuildBin,
  [
    path.join(pkgDir, "facet.js"),
    "--bundle",
    "--platform=node",
    "--format=esm",
    "--target=node20",
    "--log-level=warning",
    // Declared runtime `dependencies` (from package.json) must NOT be bundled:
    // they resolve from the installed package at run time. Current facet.js
    // imports @deepseek-ai/* and @finddatatechnology/* at top level (the
    // chat/run --pack lanes); bundling them fails resolution AND duplicates a
    // dep the package already declares. js-yaml is DELIBERATELY not external —
    // it is a transitive of the bundled skill-materialize and is inlined.
    `--alias:js-yaml=${jsYamlEntry}`,
    // better-sqlite3 is a NATIVE CommonJS module. Bundled into an ESM output,
    // esbuild rewrites its internal require("fs") into __require("fs"), which
    // throws "Dynamic require of \"fs\" is not supported" the moment
    // `facet tide status` opens the wave ledger (measured 2026-12-10: the
    // global 0.5.3 bundle broke every tide subcommand this way). It must stay
    // external and be declared as a runtime dependency.
    "--external:better-sqlite3",
    // acpx is a declared runtime dependency (flotilla adapter resolves it by
    // dynamic import at run time with an exact-pin check); bundling it is both
    // wrong and unbuildable (its exports map hides acpx/runtime at build time).
    "--external:acpx",
    `--outfile=${bundle}`,
  ],
  { encoding: "utf8", cwd: repoRoot },
);
if (build.status !== 0) {
  console.error(build.stdout || "");
  console.error(build.stderr || "build-facet-cli: esbuild failed with no output");
  process.exit(build.status ?? 1);
}

// Import-time assets: read via `new URL("./<name>.json", import.meta.url)` in
// the bundled modules, so they must sit beside the bundle — not beside the
// original lib/ source that the bundle no longer has.
for (const name of ["harness-catalog.json", "runtime-profiles.json", "builtin-capabilities.json"]) {
  copyFileSync(path.join(repoRoot, "lib", name), path.join(distDir, name));
}

// run-card's validator resolves its schemas from import.meta.url; after bundling
// that is dist, so mirror `src/schemas/` to `dist/schemas/`.
const schemasDir = path.join(distDir, "schemas");
mkdirSync(schemasDir, { recursive: true });
const schemaFiles = readdirSync(runCardSchemas).filter((name) => name.endsWith(".schema.json"));
for (const name of schemaFiles) {
  copyFileSync(path.join(runCardSchemas, name), path.join(schemasDir, name));
}

// facet.js reads `package.json` next to itself for VERSION.
copyFileSync(path.join(pkgDir, "package.json"), path.join(distDir, "package.json"));

// The dsh profile template (facet-kernel's dsh-profile/) is resolved by the
// bundled dsh.js as `new URL("../dsh-profile/", import.meta.url)` — beside the
// bundle's PARENT, i.e. `<pkg>/dsh-profile/`. Without it, `facet chat --harness
// dsh` dies at materializeDshProfile with ENOENT on any global install
// (measured 2026-12-10 on windows-admin against the published 0.5.3).
const profileSrc = path.join(repoRoot, "packages", "facet-kernel", "dsh-profile");
const profileDst = path.join(pkgDir, "dsh-profile");
if (existsSync(profileSrc)) {
  rmSync(profileDst, { recursive: true, force: true });
  cpSync(profileSrc, profileDst, { recursive: true });
}

// First-party capability guides (facet-capability-skills): the published CLI
// resolves packs from `dist/guides/` (firstPartyPacksRoot looks there first).
// Each guide is a manifest.json + skills/<name>/SKILL.md — copy the whole dir.
const guidesSrc = path.join(repoRoot, "packs");
const guidesDst = path.join(distDir, "guides");
for (const id of ["facet-guide", "tide-guide"]) {
  const from = path.join(guidesSrc, id);
  if (!existsSync(path.join(from, "manifest.json"))) continue;
  const to = path.join(guidesDst, id);
  mkdirSync(to, { recursive: true });
  copyFileSync(path.join(from, "manifest.json"), path.join(to, "manifest.json"));
  for (const s of readdirSync(path.join(from, "skills"), { withFileTypes: true })) {
    if (!s.isDirectory()) continue;
    const sd = path.join(to, "skills", s.name);
    mkdirSync(sd, { recursive: true });
    copyFileSync(path.join(from, "skills", s.name, "SKILL.md"), path.join(sd, "SKILL.md"));
  }
}

const version = JSON.parse(readFileSync(path.join(pkgDir, "package.json"), "utf8")).version;

// Post-build smoke: the ONE thing a stale/naive bundle historically broke —
// loading the tide ledger (better-sqlite3 through the external) — must work
// from the bundle itself. A build that cannot run `tide status` fails HERE
// instead of shipping (2026-12-10: 0.5.3 shipped with "Dynamic require of fs").
const smoke = spawnSync(process.execPath, [bundle, "tide", "status"], {
  encoding: "utf8",
  env: { ...process.env, TIDE_DB: path.join(repoRoot, ".facet-home", "build-smoke-tide.db") },
  timeout: 60_000,
});
const smokeOut = `${smoke.stdout ?? ""}${smoke.stderr ?? ""}`;
if (smoke.status !== 0 || /Dynamic require/.test(smokeOut)) {
  console.error("build-facet-cli: bundled CLI cannot run `facet tide status` — refusing to ship it.");
  console.error(smokeOut.split("\n").slice(-8).join("\n"));
  process.exit(smoke.status ?? 1);
}

console.log(
  `facet cli bundle → facet/cli/dist/facet.js (${(statSync(bundle).size / 1024).toFixed(1)} KiB) ` +
    `v${version}; + harness-catalog.json, runtime-profiles.json, ` +
    `${schemaFiles.length} schema(s), package.json; smoke: facet tide status OK`,
);
