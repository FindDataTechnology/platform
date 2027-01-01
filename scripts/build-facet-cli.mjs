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
import { builtinModules } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "./lib/entrypoint.mjs";


// ── Post-build gate: the three exec-type tide subcommands ───────────────────
// 0.5.3/0.5.4 shipped with `tide dispatch|pair-repair|env-round` dead on every
// global install (`Cannot find module <pkg>/facet/cli/scripts/*.mjs`) because
// the build only smoked `tide status` — a subcommand that never touches those
// modules. These three dry/read-only paths each LOAD their inlined module, so
// the build fails here instead of shipping the same breakage again.
//
// argv uses "<db>" as a placeholder the caller replaces with a throwaway ledger.
export const TIDE_EXEC_SMOKES = [
  {
    name: "tide dispatch",
    args: ["tide", "dispatch", "--changes", "__build_smoke__", "--repo", ".", "--cwd", ".", "--db", "<db>", "--dry-run", "--no-role"],
    expectCode: 0,
    expectText: "card(s) planned",
  },
  {
    name: "tide pair-repair",
    args: ["tide", "pair-repair", "__build_smoke__", "--repo", ".", "--cwd", ".", "--db", "<db>", "--dry-run"],
    expectCode: 2,
    expectText: "台账里没有",
  },
  {
    name: "tide env-round",
    args: ["tide", "env-round", "--tails", "--db", "<db>"],
    expectCode: 0,
    expectText: "环境门尾巴",
  },
];

const firstErrorLine = (text) =>
  text.split("\n").map((l) => l.trim()).find((l) => /Error|Cannot|Dynamic require/.test(l)) ?? "(no error line)";

/**
 * Judge ONE smoke run. Returns null when it passes, else the reason — pure on
 * {status, output} so a unit test can drive the red cases (a "Cannot find
 * module" line, a wrong exit, a missing feature string) without a build.
 */
export function smokeFailure({ name, status, output }, { expectCode, expectText }) {
  const text = String(output ?? "");
  if (/Cannot find module|ERR_MODULE_NOT_FOUND/.test(text)) {
    return `${name}: module missing in the bundle — ${firstErrorLine(text)}`;
  }
  if (/Dynamic require of/.test(text)) {
    return `${name}: Dynamic require in the bundle — ${firstErrorLine(text)}`;
  }
  if (status !== expectCode) {
    return `${name}: exit ${status}, expected ${expectCode} — ${firstErrorLine(text)}`;
  }
  if (!text.includes(expectText)) {
    return `${name}: output missing "${expectText}" — ${firstErrorLine(text)}`;
  }
  return null;
}

/**
 * Static companion to the smoke: the shipped bundle must CONTAIN the three
 * inlined modules and must not keep exec'ing a package-external path
 * (`path.join(HOME_DIR, "scripts", …)` — a directory that has never existed).
 * The in-process loaders are the only shipped path; resolveTideScript stays as
 * a source-tree fallback and is not allowed to be the primary call.
 */
export function bundleSelfSufficiencyProblems(bundleText) {
  const text = String(bundleText ?? "");
  const problems = [];
  if (/join\(\s*HOME_DIR\s*,\s*"scripts"/.test(text)) {
    problems.push('bundle still execs path.join(HOME_DIR, "scripts", …) — no such directory ships');
  }
  for (const name of ["tide-run-backlog.mjs", "tide-pair-repair.mjs", "tide-env-round.mjs"]) {
    // Pretty bundles carry `"scripts/x.mjs"()`; minified ones fold the prefix
    // into the loader map as `"x.mjs":()=>…`. Either spelling proves the
    // script module was really inlined.
    const inlined = text.includes(`"scripts/${name}"`) || text.includes(`"${name}":`);
    if (!inlined) problems.push(`bundle does not inline scripts/${name}`);
  }
  return problems;
}

/** Throw when the built bundle fails the self-sufficiency contract. */
export function assertBundleSelfSufficient(bundleText) {
  const problems = bundleSelfSufficiencyProblems(bundleText);
  if (problems.length) {
    throw new Error(`build-facet-cli: bundle is not self-sufficient for the tide exec subcommands:\n  ${problems.join("\n  ")}`);
  }
}

/**
 * Bare packages imported by a built bundle that are NOT declared in
 * facet/cli/package.json. Both bundles run with `--packages=external` (board)
 * or keep heavy/native modules external (facet.js), so every bare import must
 * resolve after `npm i -g @finddatatechnology/facet`; undeclared ones only work
 * in the dev checkout by accident (measured 2026-12-25: shipped board died with
 * `Cannot find package 'multer'` because multer lived only in the repo root).
 */
export function undeclaredBundleDependencies(bundleText, pkg) {
  const declared = new Set([
    ...Object.keys(pkg?.dependencies ?? {}),
    ...Object.keys(pkg?.peerDependencies ?? {}),
  ]);
  const builtins = new Set(builtinModules.flatMap((m) => [m, m.replace(/^node:/, "")]));
  const missing = new Set();
  // Match real static import statements in both pretty and minified bundles —
  // `import {a} from "x";` and `import{a}from"x";` — never random strings in
  // error templates (the minified bundle is one long line, so ^-anchored
  // patterns missed every import after the first).
  for (const match of String(bundleText ?? "").matchAll(/(?:^|;)\s*import\s+(?:[^;'"`]*?\s*from\s*)?["']([^"']+)["']/gm)) {
    const spec = match[1];
    if (!spec || spec.startsWith(".") || spec.startsWith("/") || spec.startsWith("node:") || spec.startsWith("file:")) continue;
    if (spec.startsWith("data:") || spec.startsWith("http:") || spec.startsWith("https:")) continue;
    const name = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
    if (!builtins.has(name) && !declared.has(name)) missing.add(name);
  }
  return [...missing].sort();
}

// ── First-party guide snapshot (tide-portable-onboarding 2.2) ──────────────
// The published CLI resolves guides from `dist/guides/` (firstPartyPacksRoot
// looks there first) and installs each skill as a WHOLE TREE — SKILL.md plus
// `references/**` (facet/cli/facet.js::copySkillAux). A snapshot that copies
// only SKILL.md ships skills whose own bodies point at reference files that
// never left the repo. Keep this list in step with
// facet/cli/facet.js::FIRST_PARTY_GUIDES.
export const FIRST_PARTY_GUIDE_IDS = Object.freeze(["facet-guide", "tide-guide"]);

/** Relative paths of every regular file under `dir` (recursive, sorted). */
export function listFilesRel(dir, prefix = "") {
  const out = [];
  for (const entry of readdirSync(path.join(dir, prefix), { withFileTypes: true })) {
    const rel = path.join(prefix, entry.name);
    if (entry.isDirectory()) out.push(...listFilesRel(dir, rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out.sort();
}

/**
 * Throw unless every file under `fromDir` exists under `toDir` at the same
 * relative path. This is the red-able half of the snapshot: a copy that
 * regresses to SKILL.md-only leaves `references/*.md` missing and fails HERE,
 * instead of shipping a skill whose body points at nothing.
 */
export function assertTreeSnapshotted(fromDir, toDir, label = "") {
  const missing = listFilesRel(fromDir).filter((rel) => !existsSync(path.join(toDir, rel)));
  if (missing.length) {
    throw new Error(
      `build-facet-cli: guide snapshot${label ? ` (${label})` : ""} dropped ${missing.join(", ")} — ` +
        "copy the whole skill tree, references included",
    );
  }
}

/**
 * Snapshot each first-party guide pack into `<guidesRoot>/<id>/`: manifest.json
 * plus every `skills/<name>/` directory recursively (`references/**` included),
 * verified file-by-file. Returns `{ <packId>: [skillName, …] }`.
 */
export function snapshotGuidePacks({ packsRoot, guidesRoot, ids = FIRST_PARTY_GUIDE_IDS } = {}) {
  const copied = {};
  for (const id of ids) {
    const from = path.join(packsRoot, id);
    if (!existsSync(path.join(from, "manifest.json"))) continue;
    const to = path.join(guidesRoot, id);
    mkdirSync(to, { recursive: true });
    copyFileSync(path.join(from, "manifest.json"), path.join(to, "manifest.json"));
    const skills = [];
    for (const entry of readdirSync(path.join(from, "skills"), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const skillFrom = path.join(from, "skills", entry.name);
      const skillTo = path.join(to, "skills", entry.name);
      cpSync(skillFrom, skillTo, { recursive: true });
      assertTreeSnapshotted(skillFrom, skillTo, `${id}/skills/${entry.name}`);
      skills.push(entry.name);
    }
    copied[id] = skills;
  }
  return copied;
}

export function buildCli() {
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkgDir = path.join(repoRoot, "facet", "cli");

const distDir = path.join(pkgDir, "dist");
const bundle = path.join(distDir, "facet.js");
// facet-pack-slim-no-board: the board host bundle + platform SPA are opt-in
// (FACET_BUILD_BOARD=1, local debugging); the published CLI ships core only.
const buildBoard = process.env.FACET_BUILD_BOARD === "1";
const boardOut = path.join(distDir, "board", "index.js");
const boardStageDirs = buildBoard ? [path.dirname(boardOut)] : [];

const esbuildBin = [
  process.env.FACET_ESBUILD,
  path.join(repoRoot, "node_modules", "esbuild", "bin", "esbuild"),
  path.join(pkgDir, "node_modules", "esbuild", "bin", "esbuild"),
  path.join(repoRoot, "node_modules", ".bin", "esbuild"),
  path.join(pkgDir, "node_modules", ".bin", "esbuild"),
  // web/ is the one package that reliably has esbuild (its vite build needs
  // it); a dev tree that skipped the root install still builds the CLI
  // (measured 2026-12-11: the packaging test's `npm pack` died here with the
  // root tree absent, even though web/node_modules had the binary).
  path.join(repoRoot, "node_modules", "@esbuild", process.platform + "-" + process.arch, "bin", "esbuild"),
  path.join(repoRoot, "web", "node_modules", "@esbuild", process.platform + "-" + process.arch, "bin", "esbuild"),
  path.join(repoRoot, "web", "node_modules", ".bin", "esbuild"),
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
    // facet-pack-slim-no-board: keep names readable (stack traces) but drop
    // whitespace/comments so the published core bundle fits the 4 MiB budget.
    "--minify",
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
    // pg is a native-adjacent CommonJS driver: bundled into ESM it throws
    // `Dynamic require of "events" is not supported` (measured 2026-12-25 via
    // `facet tide flow summary|resolve`, whose PG read goes through
    // lib/tide-change-store.js). Keep it external like better-sqlite3; the
    // pg-sync worker already loads it dynamically from the install tree.
    "--external:pg",
    // acpx is a declared runtime dependency (flotilla adapter resolves it by
    // dynamic import at run time with an exact-pin check); bundling it is both
    // wrong and unbuildable (its exports map hides acpx/runtime at build time).
    "--external:acpx",
    // @modelcontextprotocol/sdk is a declared runtime dependency and uses CJS
    // dynamic requires (e.g. require("process")) that break inside an ESM
    // bundle ("Dynamic require of process is not supported"). `facet core mcp`
    // imports it lazily at runtime from the installed package instead.
    "--external:@modelcontextprotocol/sdk",
    "--external:@modelcontextprotocol/sdk/*",
    // yaml is a declared runtime dependency too; its CJS build loads process
    // via a dynamic require, which breaks in the ESM bundle when any lazily
    // imported command family touches capability-revisions (facet work /
    // facet core). Keep it external like better-sqlite3/pg.
    "--external:yaml",
    // srt is resolved at run time via createRequire from the installed
    // package (lib/runtime-sandbox.js); keep it out of the bundle.
    "--external:@anthropic-ai/sandbox-runtime",
    "--external:@anthropic-ai/sandbox-runtime/*",
    `--outfile=${bundle}`,
  ],
  { encoding: "utf8", cwd: repoRoot },
);
if (build.status !== 0) {
  console.error(build.stdout || "");
  console.error(build.stderr || "build-facet-cli: esbuild failed with no output");
  process.exit(build.status ?? 1);
}

if (buildBoard) {
// ── Second entry: the board host (openspec: facet-core-package) ─────────────
// `facet board` serves the core HTTP surface; without a dist/board entry every
// PUBLISHED install could not boot it (boardServerEntry found nothing and told
// the user to run from the repo). boardServerEntry already prefers
// dist/board/index.js — this build step is what puts it there. express stays
// external (declared dependency) for the same native/dep reasons as above.
mkdirSync(path.dirname(boardOut), { recursive: true });
const boardBuild = spawnSync(
  esbuildBin,
  [
    path.join(repoRoot, "facet", "index.js"),
    "--bundle",
    "--platform=node",
    "--format=esm",
    "--target=node20",
    "--log-level=warning",
    "--packages=external",
    `--outfile=${boardOut}`,
  ],
  { encoding: "utf8", cwd: repoRoot },
);
if (boardBuild.status !== 0) {
  console.error(boardBuild.stdout || "");
  console.error(boardBuild.stderr || "build-facet-cli: board bundle failed with no output");
  process.exit(boardBuild.status ?? 1);
}
// Externalized imports must be declared runtime deps: the packaged tarball
// installs only facet/cli/package.json dependencies (npm i -g), so an import
// satisfied only by the repo-root node_modules dies on a clean machine.
{
  const facetPkg = JSON.parse(readFileSync(path.join(pkgDir, "package.json"), "utf8"));
  const problems = [];
  for (const [label, file] of [
    ["dist/facet.js", bundle],
    ["dist/board/index.js", boardOut],
  ]) {
    const missing = undeclaredBundleDependencies(readFileSync(file, "utf8"), facetPkg);
    if (missing.length) problems.push(`${label}: ${missing.join(", ")}`);
  }
  if (problems.length) {
    console.error("build-facet-cli: bundle imports packages not declared in facet/cli/package.json dependencies:");
    for (const p of problems) console.error(`  · ${p}`);
    process.exit(1);
  }
}
// The board bundle is a SECOND root: lib/runtime-profiles.js resolves
// `./runtime-profiles.json` via import.meta.url, which lands beside
// dist/board/index.js — not beside dist/. Without these copies the published
// board entry boots into ENOENT (measured 2026-12-11 running the real build
// for facet-core-package 3.1; the dist/ copies alone were not enough).
for (const name of ["harness-catalog.json", "runtime-profiles.json", "builtin-capabilities.json"]) {
  copyFileSync(path.join(repoRoot, "lib", name), path.join(path.dirname(boardOut), name));
}
// Same second-root problem for dsh-profile.js's TEMPLATE_DIR: it is bundled
// into board/index.js and resolves `dsh-profile-template/` beside itself. The
// board smoke caught the ENOENT on platform-tool-scope.js (2026-12-11).
// tool-discovery.js is the THIRD asset of the same kind: dsh-profile.js reads
// `<here>/server/tool-discovery.js` at patch-write time, so the second root
// needs that one file under server/ too (not the whole dir — it's plain JS
// with no imports, and copying server/ would ship half the app twice).
{
  const tplSrc = path.join(repoRoot, "dsh-profile-template");
  if (existsSync(tplSrc)) {
    cpSync(tplSrc, path.join(path.dirname(boardOut), "dsh-profile-template"), { recursive: true });
  }
  const matcherSrc = path.join(repoRoot, "server", "tool-discovery.js");
  if (existsSync(matcherSrc)) {
    const dst = path.join(path.dirname(boardOut), "server");
    mkdirSync(dst, { recursive: true });
    copyFileSync(matcherSrc, path.join(dst, "tool-discovery.js"));
  }
  // The page shell (2026-12-11, user: "tide 必须是本地优先的"): boardWebDist's
  // FIRST candidate is `dist/board/web/` — a published install has no repo
  // `web/dist` beside it, so without this copy `facet dashboard` ships the API
  // with no SPA at all (measured: dist/ had zero web/ entries; copying the
  // platform SPA there made /tide render 22k chars under ego). Source is the
  // repo's built platform SPA; a checkout that never built web/ gets a clear
  // warning instead of a silently shell-less package.
  const webDistSrc = path.join(repoRoot, "web", "dist");
  const webShellIndex = path.join(webDistSrc, "index.html");
  if (existsSync(webShellIndex)) {
    // 2026-12-20 巡检 #24 例外热补（facet 包瘦身）：平台 SPA 的 domain-demo 素材
    // （5.7M，其中 video-creation/clip-i2v.mp4 演示视频 5.0M）不是 facet 核心组件，
    // 不进 facet npm 包——原样 cpSync 会把整份 web/dist 14M 塞进 dist/board/web。
    // 页面壳与 /assets 照旧（facet board 本地看板仍可开）；domain-demo 缺图时
    // 只影响域方案演示页的插图。
    cpSync(webDistSrc, path.join(path.dirname(boardOut), "web"), {
      recursive: true,
      filter: (src) => {
        const rel = path.relative(webDistSrc, src).split(path.sep).join("/");
        return !(rel === "domain-demo" || rel.startsWith("domain-demo/"));
      },
    });
  } else {
    console.warn("[build-facet-cli] web/dist absent — the published board will serve the API without the page shell (run the web build first; local-first dashboard needs it)");
  }
}
}

// Import-time assets: read via `new URL("./<name>.json", import.meta.url)` in
// the bundled modules, so they must sit beside the bundle — not beside the
// original lib/ source that the bundle no longer has.
for (const name of ["harness-catalog.json", "runtime-profiles.json", "builtin-capabilities.json"]) {
  copyFileSync(path.join(repoRoot, "lib", name), path.join(distDir, name));
}

// pg-sync 的 worker 是 `new Worker(path.join(HERE, "pg-sync-worker.js"))` ——
// 按 import.meta.url 的同目录文件起线程；bundle 里 HERE=dist → 必须把
// lib/pg-sync-worker.js 拷到 dist/ 与 dist/board/（两棵 bundle 都内联了 pg-sync.js）。
// 2026-12-20 巡检 #29 实证：缺它时 PG 后端下 bundle 的每个查询等 120s 超时后回空
// （facet tide blueprint list 全 0、budget status 卡死）。构建冒烟只跑 SQLite
// （TIDE_DB）所以永远抓不到，故在构建期直接断言 worker 已落盘。
for (const dest of [distDir, ...boardStageDirs]) {
  // worker imports ./pg-sync-result.js (shapeResult for multi-statement PG
  // results) — copy both or the worker dies at import time in dist.
  for (const name of ["pg-sync-worker.js", "pg-sync-result.js"]) {
    const src = path.join(repoRoot, "lib", name);
    if (existsSync(src)) copyFileSync(src, path.join(dest, name));
  }
}
// 缺 worker / 空文件不许静默发版：上面既已拷贝，这里逐个复核产物落盘。
for (const dest of [distDir, ...boardStageDirs]) {
  for (const name of ["pg-sync-worker.js", "pg-sync-result.js"]) {
    if (!existsSync(path.join(repoRoot, "lib", name))) continue;
    const out = path.join(dest, name);
    if (!existsSync(out) || statSync(out).size === 0) {
      console.error(`[build-facet-cli] missing ${out} — bundled pg-sync worker would stall PG queries`);
      process.exit(1);
    }
  }
}

// facet-work 的 postgres 后端（work-store.js → pg-wire.js）同样按 import.meta.url
// 起 `new Worker(new URL("./pg-wire-worker.js", import.meta.url))`；bundle 后
// HERE=dist → 把 facet-kernel 的 pg-wire-worker.js 拷到 dist/ 与 dist/board/，
// 否则 `facet work --store postgres://…` 在装上之后每次查询都会 20s 连接超时。
for (const dest of [distDir, ...boardStageDirs]) {
  const src = path.join(repoRoot, "packages", "facet-kernel", "src", "pg-wire-worker.js");
  if (existsSync(src)) {
    copyFileSync(src, path.join(dest, "pg-wire-worker.js"));
  } else {
    console.error(`[build-facet-cli] missing ${src} — facet work postgres store will not connect from the bundle`);
    process.exit(1);
  }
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
// `dist/dsh-profile-template/` serves the same role for the MAIN bundle that
// the board copy above serves the board bundle (2026-12-11).
{
  const tplSrc = path.join(repoRoot, "dsh-profile-template");
  if (existsSync(tplSrc)) cpSync(tplSrc, path.join(distDir, "dsh-profile-template"), { recursive: true });
}
const profileSrc = path.join(repoRoot, "packages", "facet-kernel", "dsh-profile");
const profileDst = path.join(pkgDir, "dsh-profile");
if (existsSync(profileSrc)) {
  rmSync(profileDst, { recursive: true, force: true });
  cpSync(profileSrc, profileDst, { recursive: true });
}

// First-party capability guides (facet-capability-skills): the published CLI
// resolves packs from `dist/guides/` (firstPartyPacksRoot looks there first).
// Snapshot each guide's manifest + skills/<name>/** whole; snapshotGuidePacks
// verifies every source file (SKILL.md, references/**) landed.
const guideSnapshot = snapshotGuidePacks({
  packsRoot: path.join(repoRoot, "packs"),
  guidesRoot: path.join(distDir, "guides"),
});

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

// The Facet Core bridge (facet core / facet work) lazily imports the
// capability family, which touches the external `yaml` package. A bundle that
// inlines a CJS dep with a dynamic require("process") fails HERE (2026-12-27:
// `core status` / `work list` both died with "Dynamic require of process").
const coreSmoke = spawnSync(process.execPath, [bundle, "core", "status"], {
  encoding: "utf8",
  env: { ...process.env, FACET_HOME: path.join(repoRoot, ".facet-home", "build-smoke-core") },
  timeout: 60_000,
});
const coreSmokeOut = `${coreSmoke.stdout ?? ""}${coreSmoke.stderr ?? ""}`;
if (coreSmoke.status !== 0 || /Dynamic require/.test(coreSmokeOut) || !/facet_core_status/.test(coreSmokeOut)) {
  console.error("build-facet-cli: bundled CLI cannot run `facet core status` — refusing to ship it.");
  console.error(coreSmokeOut.split("\n").slice(-8).join("\n"));
  process.exit(coreSmoke.status ?? 1);
}

if (buildBoard) {
// The board bundle inlines lib/*, whose import-time assets (`new URL("./x.json",
// import.meta.url)`) resolve BESIDE the bundle — i.e. dist/board/ — not dist/.
// Mirror the same three JSON tables so the host can boot from its own directory.
for (const name of ["harness-catalog.json", "runtime-profiles.json", "builtin-capabilities.json"]) {
  copyFileSync(path.join(repoRoot, "lib", name), path.join(path.dirname(boardOut), name));
}

// Board entry smoke (openspec: facet-core-package): the second entry must
// actually BOOT. Import it with a throwaway DATA_ROOT and PORT=0, poll
// /api/tide/tasks, then exit. A board bundle missing a core module or express
// fails here instead of shipping a package whose `facet board` cannot start.
// NOTE the endpoint: `/api/config` is the PLATFORM server's route
// (server/routes/misc.js), not facet's — asserting it here failed every build
// with a 404 even when the board was healthy (measured 2026-12-11; the board's
// own read face is /api/tide/tasks).
const boardSmoke = spawnSync(
  process.execPath,
  [
    "--input-type=module",
    "-e",
    `
      process.env.PLATFORM_DATA_DIR = process.env.FACET_BOARD_SMOKE_DATA;
      process.env.PORT = "0";
      process.env.HOST = "127.0.0.1";
      process.env.AUTH_MODE = "none";
      // facet/index.js listens on PORT (0 => random) and LOGS the actual bound
      // port. Capture that line — but the hook must be installed BEFORE the
      // import, because the listening log fires during the import itself (the
      // first version captured after import and never saw it; measured
      // 2026-12-11).
      let listeningLine = null;
      const origLog = console.log;
      console.log = (...a) => {
        const line = a.map(String).join(" ");
        if (line.includes("listening on http://")) listeningLine = line;
        origLog(...a);
      };
      await import(process.env.FACET_BOARD_ENTRY_URL);
      const deadline = Date.now() + 15000;
      let port = null;
      while (Date.now() < deadline && !listeningLine) {
        await new Promise((r) => setTimeout(r, 100));
      }
      console.log = origLog;
      // Parse the bound port by STRING ops: a regex literal here is inside the
      // outer template string, where / unescapes to / and truncates it
      // (SyntaxError: Unexpected identifier; measured 2026-12-11).
      const marker = "listening on http://";
      const at = (listeningLine ?? "").indexOf(marker);
      if (at !== -1) {
        const rest = listeningLine.slice(at + marker.length);
        const digits = (rest.match(/^[^:]+:(\\d+)/) ?? [])[1];
        port = digits ? Number(digits) : null;
      }
      if (!port) { console.error("board smoke: server never logged a listening port"); process.exit(1); }
      const res = await fetch(\`http://127.0.0.1:\${port}/api/tide/tasks\`);
      const ok = res.status === 200;
      console.log("board smoke /api/tide/tasks:", res.status);
      process.exit(ok ? 0 : 1);
    `,
  ],
  {
    encoding: "utf8",
    env: { ...process.env, FACET_BOARD_SMOKE_DATA: path.join(repoRoot, ".facet-home", "build-smoke-board"), FACET_BOARD_ENTRY_URL: new URL(`file://${boardOut}`).href },
    timeout: 60_000,
  },
);
if (boardSmoke.status !== 0) {
  console.error("build-facet-cli: dist/board/index.js cannot boot (GET /api/tide/tasks != 200) — refusing to ship.");
  console.error(`${boardSmoke.stdout ?? ""}${boardSmoke.stderr ?? ""}`.split("\n").slice(-25).join("\n"));
  process.exit(boardSmoke.status ?? 1);
}
}

// Self-sufficiency gate (facet-cli-tide-script-selfsufficiency 4.1): the three
// exec-type subcommands must run FROM THE BUNDLE, not from a scripts/ file.
// Static shape first (the inlined modules are really in there, nothing execs
// HOME_DIR/scripts), then one real run each.
const bundleText = readFileSync(bundle, "utf8");
try {
  assertBundleSelfSufficient(bundleText);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}

const smokeDb = path.join(repoRoot, ".facet-home", "build-smoke-tide.db");
rmSync(smokeDb, { force: true });
const execFailures = [];
for (const smokeCase of TIDE_EXEC_SMOKES) {
  const args = smokeCase.args.map((a) => (a === "<db>" ? smokeDb : a));
  const run = spawnSync(process.execPath, [bundle, ...args], {
    encoding: "utf8",
    cwd: repoRoot,
    env: { ...process.env, TIDE_DB: smokeDb },
    timeout: 120_000,
  });
  const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;
  const failure = smokeFailure({ name: smokeCase.name, status: run.status, output }, smokeCase);
  if (failure) execFailures.push(failure);
}
rmSync(smokeDb, { force: true });
if (execFailures.length) {
  console.error("build-facet-cli: the bundled CLI cannot run the tide exec subcommands — refusing to ship it.");
  for (const failure of execFailures) console.error(`  · ${failure}`);
  process.exit(1);
}

const guideSkillCount = Object.values(guideSnapshot).reduce((n, skills) => n + skills.length, 0);
console.log(
  `facet cli bundle → facet/cli/dist/facet.js (${(statSync(bundle).size / 1024).toFixed(1)} KiB) ` +
    `v${version}; + harness-catalog.json, runtime-profiles.json, ` +
    `${schemaFiles.length} schema(s), package.json, ` +
    `${guideSkillCount} guide skill(s) (whole tree incl. references/); smoke: facet tide status + ` +
    `${TIDE_EXEC_SMOKES.length} exec subcommands OK`,
);
}

// Importable for its pure gates (a test drives smokeFailure /
// bundleSelfSufficiencyProblems); only the real entry builds.
if (isEntrypoint(import.meta.url)) buildCli();
