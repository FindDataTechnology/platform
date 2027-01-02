#!/usr/bin/env node
// One-way mirror: paas tree → the standalone facet repo (openspec: facet-own-repo 1.3).
//
// Transitional shape (proposal §2): paas keeps facet/ until phase 3, and
// FindDataTechnology/facet receives the facet-side face plus every build input
// Dockerfile.facet needs while facet still imports gateway/, server/, lib/ and
// root *.js modules:
//   facet/** · packages/** · gateway/** · server/** · lib/** · fd-payments/**
//   scripts/** · rbac/** · packs/** · site-plaza/** · web/** · app/src/** · miniapp/src/**
//   services/search-relay/scoped-token.js · dsh-matrix/prune-control-plane.mjs ·
//   Dockerfile.facet · root runtime JSON/JS
//   .github/workflows/facet-image.yml
// The 2026-12-26 CI failures were the proof: the mirror only carried facet/**,
// so the workflow died on missing scripts/check-facet-image-modules.mjs before
// it could even reach docker build (Dockerfile.facet itself was missing too).
// Private/paas-only files (openspec/, docs/, AGENTS.md, other workflows,
// services/search-relay/keys.json) stay out — the test pins that boundary.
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

const ROOT_IMAGE_FILES = new Set([
  ".dockerignore",
  "Dockerfile.facet",
  "package.json",
  "package-lock.json",
  "requirements-office.txt",
  "platform.bundle.json",
  "mcp.example.json",
  "agents.json",
  "market-catalog.json",
  "market-catalog-skills.json",
  "market-starters.json",
  "market-starters-skills.json",
  "market-annotations.json",
  "builtin-annotations.json",
  "chart-replay-allowlist.json",
  "facet-image-prune.json",
]);

const IN_SCOPE = [
  (p) => p.startsWith("facet/"),
  (p) => p.startsWith("packages/"),
  (p) => p.startsWith("gateway/"),
  (p) => p.startsWith("server/"),
  (p) => p.startsWith("lib/"),
  (p) => p.startsWith("fd-payments/"),
  (p) => p.startsWith("scripts/"),
  (p) => p.startsWith("rbac/"),
  (p) => p.startsWith("packs/"),
  (p) => p.startsWith("site-plaza/"),
  (p) => p.startsWith("web/"),
  // facet/web build runs scripts/check-locales.js, which reads the Expo app's
  // app/src/i18n JSON + scans app/src and miniapp/src source keys.
  (p) => p.startsWith("app/src/"),
  (p) => p.startsWith("miniapp/src/"),
  (p) => p === "services/search-relay/scoped-token.js",
  (p) => p === ".github/workflows/facet-image.yml",
  // Dockerfile.facet 在 builder 阶段跑 `node dsh-matrix/prune-control-plane.mjs --tree /app`
  // 裁掉只经由 @deepseek-ai/dsh 才可达的 426 个包（600MB 未压缩，ability-cloud-split 2.4）。
  // 只镜像这一个自包含脚本（import 全是 node: 内置）；漏了它，独立 facet 仓的镜像构建会
  // 在 prune 步直接 "Cannot find module"——和 2026-12-26 缺 facet-image-prune.json 同一类。
  (p) => p === "dsh-matrix/prune-control-plane.mjs",
  (p) => ROOT_IMAGE_FILES.has(p),
  (p) => /^[^/]+\.js$/.test(p),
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
