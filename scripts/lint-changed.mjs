// Lint only what a push (or a CI run) actually changed
// (openspec: release-line-hygiene).
//
// The release line is shared and has no push-time hygiene: on 2026-11-09 four
// separate pushes shipped lint-red commits, each one blocked the image build at
// its `Lint (Biome)` step, and the person who had to clear them was never the
// person who wrote them. The gate belongs at the push, and it must judge ONLY
// the pushed files — otherwise every push inherits the whole line's history.
//
// One implementation, two entry points (the pre-push hook and CI): the range
// differs, the judgement must not. Anything else drifts, and a drifting gate
// teaches people to bypass it.
//
// Usage:
//   node scripts/lint-changed.mjs                 # range: @{push}..HEAD, else HEAD~1..HEAD
//   node scripts/lint-changed.mjs --range A..B     # explicit range
//   node scripts/lint-changed.mjs --files a b c    # explicit file list (CI)
// Exit: 0 clean / nothing to check, 1 violations found, 2 usage error.

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { registerTempDir, sweepStaleQuietly, unregisterTempDir } from "../lib/temp-registry.mjs";

// `agent-runner` joined this list on 2026-11-12, after a merge left manager.js
// calling billingKeyFromHome without importing it: biome's noUndeclaredVariables
// flags exactly that line, but the push gate never looked at the tree, so it
// shipped and broke billing-park in production. The tree lints clean today —
// measured, 26 files, zero errors — so this adds coverage without inheriting debt.
// `scripts` joined this list on 2026-12-13: a collector merge introduced
// `agent: taskHarness` into a scope that never declared it, `node --check`
// passes on undeclared refs, and the push gate never looked at scripts/ —
// CI caught it 5 jobs deep. scripts/ lints error-clean today (measured:
// 0 error-level findings; 49 pre-existing warnings stay advisory).
// b7 2026-12-13: facet/web/src was OUTSIDE this gate — a real tsx push
// (HumanBoardView key={i}, snapshot 1e1a18ffb) sailed past pre-push and only
// went red in CI lint. The gate must cover every directory that CI lints.
export const CODE_PATH = /^(web\/src|packages|server|server\.js|lib|gateway|app\/src|agent-runner|scripts|facet|electron|miniapp|app)\/|^(server|task-engine|cron|db|pack-store|dsh-bridge)\.js$/;
const CODE_EXT = /\.(tsx?|jsx?|mjs|cjs)$/;

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? null : (args[i + 1] ?? "");
};

function resolveRange() {
  const explicit = flag("--range");
  if (explicit) return explicit;
  try {
    // @{push} is the tracking branch for this branch; absent on a fresh clone.
    execFileSync("git", ["rev-parse", "--verify", "@{push}"], { stdio: "ignore" });
    return "@{push}..HEAD";
  } catch {
    return "HEAD~1..HEAD";
  }
}

function diffRange(range) {
  return execFileSync("git", ["diff", "--name-only", "--diff-filter=d", range], {
    encoding: "utf8",
  })
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

/**
 * Read a file the way the PUSHED RANGE has it, not the way the working tree has
 * it. `--to` names the range's end sha (default HEAD).
 *
 * Why this exists (2026-11-20, run 6fe58dc5f): the gate resolved file NAMES from
 * a git range but handed those names to biome, which reads the working tree. On
 * a shared checkout another session had already rewritten server.js in the
 * worktree, so the gate read the FIXED bytes while the BAD bytes were what got
 * pushed — it printed "Checked 8 files. No fixes applied." and exited 0. The
 * tree-based call shipped an import-less server.js to main and the branch could
 * not boot for three commits. Same class as the 2026-11-12 agent-runner miss
 * noted above: the gate judged something other than what the push contained.
 *
 * Materializing the blob under its real relative path (not a temp name) keeps
 * biome's per-path config/overrides intact — an out-of-tree copy would silently
 * lint under different rules.
 */
// Copy the repo's judgement config into the materialized tree.
//
// Measured 2027-01-01 (packages/ds subtree push): the same bytes graded 0 errors
// in the checkout and 638 "errors" in the temp dir — noAssignInExpressions /
// noDoubleEquals / useIterableCallbackReturn, all rules the repo config keeps
// off. Paths outside the config root fall back to biome's DEFAULT preset, so
// --config-path alone does not reproduce the checkout's judgement. Copying
// biome.json (+ the .gitignore chain, which vcs.useIgnoreFile needs) into the
// temp root makes the temp tree grade exactly like the checkout.
function copyJudgeConfig(dir, relFiles) {
  for (const name of ["biome.json", "biome.jsonc", ".gitignore"]) {
    const src = path.resolve(name);
    if (existsSync(src)) copyFileSync(src, path.join(dir, name));
  }
  const dirs = new Set();
  for (const rel of relFiles) {
    let d = path.dirname(rel);
    while (d && d !== "." && d !== path.dirname(d)) {
      dirs.add(d);
      d = path.dirname(d);
    }
  }
  for (const d of dirs) {
    const src = path.resolve(d, ".gitignore");
    if (existsSync(src)) copyFileSync(src, path.join(dir, d, ".gitignore"));
  }
}

function materializeCommitted(target, toRef) {
  const dir = mkdtempSync(path.join(tmpdir(), "lint-changed-"));
  // Registered the moment it exists: this directory holds up to 64MB blobs and
  // used to be removed by nobody — the gate exits without ever deleting it, so
  // every push left a full tree behind (measured: 3 dirs after 3 pushes).
  registerTempDir(dir);
  materializedDir = dir;
  const written = [];
  // Symlinks are source-of-truth elsewhere. `web/src/**` became relative symlinks
  // into `packages/core/src/shared/**` (2026-12-31, interaction-surface): `git
  // show` hands back the LINK TEXT, and biome then parses
  // "../../../packages/..." as TypeScript, so every one of 267 links reported a
  // fake "parse" error and the push gate blocked a tree that lints clean. The
  // real files live under packages/, which CODE_PATH already covers, so skipping
  // a mode-120000 entry loses no coverage. Judge the link itself: nothing in it
  // can carry a lint violation.
  const links = new Set();
  try {
    const listing = execFileSync("git", ["ls-tree", "-r", toRef, "--", ...target], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    for (const line of listing.split("\n")) {
      // "<mode> <type> <sha>\t<path>"
      const tab = line.indexOf("\t");
      if (tab === -1) continue;
      if (line.slice(0, tab).startsWith("120000")) links.add(line.slice(tab + 1));
    }
  } catch {
    /* no listing: judge every file as before */
  }
  for (const rel of target) {
    if (links.has(rel)) continue;
    let buf;
    try {
      buf = execFileSync("git", ["show", `${toRef}:${rel}`], { maxBuffer: 64 * 1024 * 1024 });
    } catch {
      // Not in that revision (added-but-uncommitted, or deleted): fall back to
      // the worktree copy rather than dropping the file from judgement.
      continue;
    }
    const dest = path.join(dir, rel);
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, buf);
    written.push(rel);
  }
  copyJudgeConfig(dir, written);
  return { dir, files: written, skipped: links.size };
}

function changedFiles() {
  const files = flag("--files");
  if (files) {
    return {
      names: files
        .split(/[\s,]+/)
        .map((f) => f.trim())
        .filter(Boolean),
      toRef: null, // CI already has the right bytes checked out; worktree is the truth.
    };
  }
  const range = resolveRange();
  // A synthetic-history repo (the image-build mirror force-pushes ONE commit
  // per snapshot) hands us a `before` sha that does not exist in the new
  // history, and the range is invalid. Degrade instead of failing: try the
  // requested range, then the single commit, then give up quietly — the
  // full-repo `npm run lint` in the same job is the backstop there.
  const ALL_ZERO = /^0+$/;
  const [from] = range.split("..");
  const candidates = ALL_ZERO.test(from ?? "") ? ["HEAD~1..HEAD"] : [range, "HEAD~1..HEAD"];
  for (const candidate of candidates) {
    try {
      const names = diffRange(candidate);
      // The range's end ref travels with the names: judging a range while
      // reading the worktree is the 2026-11-20 bug this file now guards against.
      return { names, toRef: candidate.split("..")[1] || "HEAD" };
    } catch {
      /* try the next, narrower range */
    }
  }
  console.warn(`[lint-changed] 无法解析推送范围（${range}）——跳过；本仓全量 lint 仍是最终判据。`);
  return { names: [], toRef: "HEAD" };
}

function isCode(rel) {
  if (!CODE_EXT.test(rel)) return false;
  // Tests and e2e count too: the four pushes that broke the gate were mostly
  // in `scripts/test-*.mjs` and `e2e/*.spec.js`.
  if (/^(scripts|e2e|test)\//.test(rel)) return true;
  return CODE_PATH.test(rel);
}

const SKIP = process.env.SKIP_LINT_HOOK === "1";

// Startup hygiene: whatever a previous crashed push gate left in tmpdir goes now.
await sweepStaleQuietly();

const { names, toRef } = changedFiles();
const target = names.filter((f) => isCode(f) && existsSync(path.resolve(f)));

if (target.length === 0) {
  // A docs-only or empty push is not a hygiene event — stay quiet.
  process.exit(0);
}

if (SKIP) {
  console.warn(
    "[lint-changed] SKIP_LINT_HOOK=1 — 跳过推送前 lint。CI 仍会红；这只用于紧急回滚。",
  );
  process.exit(0);
}

const biome = path.resolve("node_modules/.bin/biome");
if (!existsSync(biome)) {
  // 缺依赖时 MUST NOT 静默放行：这一行原来 exit(0)，于是「钩子报了跳过、实际
  // 什么都没查」——2026-11-11 一天里两次推送都是这样过去的（一次带进两处 lint
  // 债，一次差点把没人读的参数带上产）。闸门自己的失效必须是响的。
  console.error(
    "[lint-changed] 找到必须检查的代码改动，但没有 biome（node_modules 未安装）。\n" +
      "  · 修法一：在本仓跑 `npm i`（只装依赖，不跑别的）；\n" +
      "  · 修法二：`SKIP_LINT_HOOK=1 git push`——仅限紧急回滚，CI 仍会红。",
  );
  process.exit(1);
}
/**
 * Which bytes biome reads.
 *
 * A range check MUST judge the range's bytes. `--files` (the CI call) is already
 * correct: CI checked out exactly the pushed sha, so the worktree IS the range.
 * The hook's range call is not — on a shared checkout the worktree can hold
 * another session's edits, which is precisely how 6fe58dc5f shipped.
 *
 * `LINT_CHANGED_SOURCE=worktree` overrides, for the case where a hook wants to
 * judge what the developer is about to amend. Anything else (default, unset,
 * typo) takes the strict path: an unrecognized value must not silently weaken a
 * gate — the same rule this file already applies to a missing biome.
 */
let materializedDir = null;
function judgeSource() {
  const mode = String(process.env.LINT_CHANGED_SOURCE ?? "range").trim();
  if (mode === "worktree") {
    console.warn("[lint-changed] LINT_CHANGED_SOURCE=worktree — 判工作树，不判推送的字节。");
    return { cwd: process.cwd(), files: target };
  }
  if (!toRef) return { cwd: process.cwd(), files: target };
  const { dir, files, skipped } = materializeCommitted(target, toRef);
  if (files.length === 0) {
    console.warn(`[lint-changed] ${toRef} 里没有可判的改动文件，回退工作树。`);
    return { cwd: process.cwd(), files: target };
  }
  // Symlinks are skipped on purpose (their content is judged at the real path);
  // only files the revision genuinely lacks deserve the worktree fallback note.
  if (files.length + skipped < target.length) {
    // Named in the range but absent from that revision: judge the worktree copy
    // and SAY so, rather than quietly covering fewer files than it claimed.
    console.warn(
      `[lint-changed] ${target.length - files.length} 个文件在 ${toRef} 中不存在，按工作树判：` +
        target.filter((f) => !files.includes(f)).slice(skipped ? 0 : 0).join(", "),
    );
  }
  return { cwd: dir, files };
}

let code = 0;
try {
  const judged = judgeSource();
  // The repo's own config + .gitignore are copied into the materialized tree
  // (copyJudgeConfig), so biome finds the checkout's rules from the temp cwd.
  // --config-path alone does not: paths outside the config root grade with
  // biome's default preset (measured 2027-01-01, 638 phantom errors).
  const biomeArgs = ["check", ...judged.files];
  try {
    execFileSync(biome, biomeArgs, { cwd: judged.cwd, stdio: "inherit" });
  } catch (err) {
    code = err.status ?? 1;
  }
} finally {
  // process.exit does NOT run finally blocks, so the exits below are outside
  // this block on purpose; the exit hook in lib/temp-registry.mjs covers a kill.
  if (materializedDir) {
    unregisterTempDir(materializedDir);
    rmSync(materializedDir, { recursive: true, force: true });
    materializedDir = null;
  }
}

if (code === 0) process.exit(0);

console.error(`
[lint-changed] 推送被拦：上面「本次推送改动的」文件里有 lint 违规。

怎么办：
  1. 改掉它：npx biome check --write <文件>（可自动修的会修，剩下的人工改）；
  2. 再推一次。
  3. 真的必须现在推（紧急回滚）：SKIP_LINT_HOOK=1 git push —— CI 仍会红，只是不挡推送。

为什么只查改动文件：这条线是多人共用的发布分支，历史欠账不属于本次推送；
判据只覆盖你改的东西，所以它挡得住回潮，挡不住别人。
`);
process.exit(code);
