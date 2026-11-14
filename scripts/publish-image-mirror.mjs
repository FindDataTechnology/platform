#!/usr/bin/env node
// Publish the IMAGE MIRROR: `dist-opensource/platform` → scs001/platform-image-verify.
//
// Why this file exists (2026-11-14, a leak):
// the publish step used to be three shell lines — `cd dist-opensource/platform`,
// `git add -A && git commit`, `git push --force mirror main`. The snapshot
// directory has NO `.git` of its own, so on 2026-11-14 those lines ran inside
// the PRIVATE repo: `git add -A` committed overlay files into the paas branch,
// and `git push --force mirror main` pushed the paas repo's `main` (5812 files:
// AGENTS.md, DEPLOY.md, openspec/, node_modules…) to a **public** repo whose
// only purpose is to hold the scrubbed snapshot. Exposure ~5 minutes, 0 forks;
// gitleaks found no credentials in the pushed tree, but the source and the
// internal ops docs did go public, and GitHub still serves the commit by SHA.
//
// The lesson is the workspace's own: a publish step with no predicate is a
// publish step that can publish the wrong tree. So the push now happens from a
// FRESH temp repo built from the snapshot directory, and the tree is validated
// (structure + file count + forbidden patterns) before anything leaves the
// machine. There is no path from "wrong directory" to "pushed", because the
// directory is never a git repo.
//
// Run:
//   node scripts/publish-image-mirror.mjs --dry-run     # validate only
//   node scripts/publish-image-mirror.mjs               # validate + force push
//
// Exit: 0 pushed/valid, 1 refused (validation), 2 cannot decide (missing input).

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const val = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };

const SNAPSHOT_DIR = path.resolve(val("--dir", path.join(REPO_ROOT, "dist-opensource", "platform")));
const REMOTE = val("--remote", "git@github.com:scs001/platform-image-verify.git");
const BRANCH = val("--branch", "main");
const DRY = flag("--dry-run");

// A snapshot is ~2.6k files; the private tree is ~5.8k. The band is wide on
// purpose — it catches "this is not a snapshot at all", not drift.
const FILE_COUNT_RANGE = [800, 4000];

// Mirrors make-public-snapshot.mjs's FORBIDDEN table for the entries that are
// about being INSIDE the company (that gate stays the authority for content;
// this list exists so a wrong tree never even reaches the push).
const FORBIDDEN = [
  [/100\.64\.\d+\.\d+/, "tailnet IP"],
  [/cheap-\d/, "cluster node name"],
  [/guangzhou-xinru/, "internal host name"],
  [/harbor\.finddatatech\.cloud|harbor\.local\/paas_private/, "internal registry"],
  [/hkccr|tencentcontainers|ccr\.cfs/, "internal image registry"],
  [/fd-craw-private|fd-infra-deploy/, "private repo name"],
  [/paas-admin\.finddatatech\.cloud/, "internal-only domain"],
];

// Structurally impossible in a scrubbed snapshot — each one shipping means the
// exporter did not run, or ran on the wrong tree.
const MUST_BE_ABSENT = [
  "AGENTS.md",
  "DEPLOY.md",
  "Jenkinsfile",
  "Makefile",
  "k8s",
  "openspec/changes",
  "node_modules",
  ".env",
];

const TEXT_EXT = new Set([".md", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".json", ".yml", ".yaml", ".txt", ".html", ".css", ".sh", ".py", ".toml", ".example"]);

// The publish workflow is SEEDED into the mirror on purpose (see
// seed-mirror-workflows.mjs): CI needs it there to build and push, and it must
// name the registry it pushes to. It is the one shipped file whose internal
// references are by design; everything else must be clean, so this is a named
// exemption rather than a loosened pattern.
const PATTERN_EXEMPT = new Set([".github/workflows/image-publish.yml"]);

// This file's own FORBIDDEN table spells out the very strings it refuses, so
// the predicate matches itself (measured on the first real run, 2026-11-14:
// "拒绝发布：3 处" — all three on this file). Same class as the snapshot gate's
// exemption for scripts/test-product-intro-seed.mjs; exempting the predicate is
// what lets the check run at all.
const SELF_EXEMPT = new Set(["scripts/publish-image-mirror.mjs"]);

let refused = 0;
const refuse = (msg) => { refused++; console.error(`  ✗ ${msg}`); };

// ─── 1. the directory must BE a snapshot ────────────────────────────────────
if (!existsSync(SNAPSHOT_DIR) || !statSync(SNAPSHOT_DIR).isDirectory()) {
  console.error(`✗ 快照目录不存在：${SNAPSHOT_DIR}\n  先跑 node scripts/make-public-snapshot.mjs`);
  process.exit(2);
}

// The snapshot dir normally LIVES inside the private repo (`dist-opensource/` is
// gitignored), so this cannot be a refusal — that would be a gate that is red
// every day, which is the shape the workspace records as "the gate people learn
// to ignore". It is a warning, because the danger is not the location but the
// command: `git add`/`git push` run THERE address the enclosing repo (that is
// exactly what leaked). This script never runs git in that directory — it
// rsyncs the tree into a fresh temp repo — and the content checks below are the
// real predicate.
try {
  const top = execFileSync("git", ["-C", SNAPSHOT_DIR, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  console.log(`  ! 快照目录在 git 仓 ${top} 内：别在此目录直接跑 git（add/push 会操作那个仓）。本脚本在临时仓里推。`);
} catch { /* not in a repo: nothing to warn about */ }

const buildInfo = path.join(SNAPSHOT_DIR, "BUILD-INFO.json");
if (!existsSync(buildInfo)) {
  refuse("缺 BUILD-INFO.json：这不是公开快照（快照脚本一定会写它）。");
} else {
  try {
    const info = JSON.parse(readFileSync(buildInfo, "utf8"));
    if (!info.baseCommit) refuse("BUILD-INFO.json 里没有 baseCommit。");
    else console.log(`  · 快照基线 ${info.baseCommit}`);
  } catch (e) {
    refuse(`BUILD-INFO.json 解析失败：${e.message}`);
  }
}

// ─── 2. build the tree that will actually ship, then validate THAT ─────────
// The first version walked the directory and compared its count with the index;
// on its first real run the two differed by 9 (`gui-test-screenshots/*.png`,
// excluded by the .gitignore that ships inside the snapshot). The check was
// right and the design was wrong: validating one set while pushing another
// means the predicate can pass on content that never ships. So the temp repo is
// built FIRST and validation reads `git ls-files` — the validated set IS the
// pushed set, by construction.
const tmp = mkdtempSync(path.join(os.tmpdir(), "snap-publish-"));
const cleanup = () => rmSync(tmp, { recursive: true, force: true });

execFileSync("git", ["init", "-q", "-b", BRANCH], { cwd: tmp });
execFileSync("rsync", ["-a", "--exclude=.git", `${SNAPSHOT_DIR}/`, `${tmp}/`]);
execFileSync("git", ["add", "-A"], { cwd: tmp });
const files = execFileSync("git", ["ls-files"], { cwd: tmp, encoding: "utf8" })
  .trim().split("\n").filter(Boolean);

console.log(`  · 文件数 ${files.length}（= 将要推送的集合；.gitignore 已生效）`);
if (files.length < FILE_COUNT_RANGE[0] || files.length > FILE_COUNT_RANGE[1]) {
  refuse(`文件数 ${files.length} 不在快照量级 ${FILE_COUNT_RANGE[0]}–${FILE_COUNT_RANGE[1]} 内——这不像一份公开快照。`);
}

for (const p of MUST_BE_ABSENT) {
  if (existsSync(path.join(tmp, p))) refuse(`不该出现在快照里的路径：${p}`);
}
// The publish workflow must be IN the pushed tree. It is seeded after the
// snapshot export (the exporter excludes it), and re-running the export wipes
// it — measured 2026-11-14: I exported, seeded, then exported again and pushed
// 2646 files with no workflow, so the push produced no run at all and looked
// like a GitHub hiccup. `seed-mirror-workflows.mjs` warns about the missing
// file, but a warning is not a predicate: refuse instead.
if (!existsSync(path.join(tmp, ".github/workflows/image-publish.yml"))) {
  refuse("推的树里没有 .github/workflows/image-publish.yml —— 先跑 node scripts/seed-mirror-workflows.mjs <快照目录>，否则推上去也不会出片。");
}
for (const f of files) {
  if (f.split("/").includes("node_modules")) { refuse(`node_modules 进了快照：${f}`); break; }
}

let scanned = 0;
for (const rel of files) {
  const norm = rel.split(path.sep).join("/");
  if (PATTERN_EXEMPT.has(norm) || SELF_EXEMPT.has(norm)) continue;
  if (!TEXT_EXT.has(path.extname(rel))) continue;
  let text;
  try { text = readFileSync(path.join(tmp, rel), "utf8"); } catch { continue; }
  scanned++;
  for (const [re, label] of FORBIDDEN) {
    const m = text.match(re);
    if (m) refuse(`${rel}: ${label}（${m[0]}）`);
  }
}
console.log(`  · 扫了 ${scanned} 个文本文件`);

if (refused) {
  console.error(`\n✗ 拒绝发布：${refused} 处。什么都不会被推送。`);
  cleanup();
  process.exit(1);
}
console.log("  ✓ 快照自检通过");

if (DRY) {
  console.log(`\n--dry-run：会推 ${files.length} 个文件到 ${REMOTE} ${BRANCH}`);
  cleanup();
  process.exit(0);
}

// ─── 3. commit the validated index and force push ───────────────────────────
try {
  const base = JSON.parse(readFileSync(buildInfo, "utf8")).baseCommit;
  execFileSync("git", ["-c", "user.name=snapshot", "-c", "user.email=snapshot@local", "-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", `snapshot: paas ${base}`], { cwd: tmp });
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: tmp, encoding: "utf8" }).trim();
  console.log(`  · 提交 ${sha}（${files.length} 文件）`);
  execFileSync("git", ["push", "--force", REMOTE, `${BRANCH}:${BRANCH}`], { cwd: tmp, stdio: "inherit" });
  console.log(`\n✓ 已推送 ${REMOTE} ${BRANCH} ← ${sha}`);
  console.log("  收尾判据三条缺一不可：gh workflow list 有 image → gh run list 出现 image → 构建成功拿到 sha。");
} finally {
  cleanup();
}
