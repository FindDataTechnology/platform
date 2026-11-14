#!/usr/bin/env node
// ── 切片基线闸：候选片必须包含「在役片」的基线 ─────────────────────────────
//
// 抓什么
// ------
// 「新片会把线上正在跑的东西回退掉，而没有任何闸会响。」
//
// 2026-11-14 当晚实况（这道闸的第一具样本）：
//   在役片 sha-8897e9b  ← BUILD-INFO baseCommit d27299665（预算软停等 68 笔只在它上面）
//   mirror 新片 ac696af ← BUILD-INFO baseCommit addcf1876
//   d27299665 与 addcf1876 互不为祖先（各自独有 395 / 22 笔），且候选片里
//   `budgetSoftStop` 取不到 —— 一旦滚上去，线上刚验证生效的软停整段消失。
//
// 为什么既有闸都不响
// ------------------
//   • check-release-lines.mjs 只比 gitee↔origin 同一个分支名（两条主干，彼此一致）；
//   • make-public-snapshot.mjs 的 freshness 只问「HEAD 缺 main 多少」（从 main 切必为 0）；
//   • fd-image-coherence-gate 只问「四处引用是不是同一片」。
// 三道都答不了「这片相对线上少了什么」——因为线上基线只写在镜像的 BUILD-INFO 里。
//
// 判据
// ----
//   候选基线 是 在役基线 的后代 ⇒ 0（单调前进，线上没有东西会被丢弃）
//   否则                         ⇒ 1（并列出「在役有而候选没有」的 feat/fix，最多 20 条）
//   取不到输入                   ⇒ 2（判不出，绝不退化成 0）
//
// 用法
// ----
//   node scripts/check-snapshot-base-lineage.mjs \
//     --deployed d27299665 --candidate mirror/main
//   node scripts/check-snapshot-base-lineage.mjs --deployed-from-pod platform --candidate HEAD
//   node scripts/check-snapshot-base-lineage.mjs --self-test
//
// --deployed-from-pod <deploy>  从**在役 pod** 里读 `/app/BUILD-INFO.json` 的 baseCommit
//                     （默认命名空间 fd-prod，`--namespace` 可改，`--container` 可指定）。
//                     这是**首选**口径：在役基线只写在镜像的 BUILD-INFO 里，分支名是意图、
//                     baseCommit 是事实；而它是**活的**（2026-11-14 一天内三次变化），
//                     所以必须在出片那一刻现取，不能沿用几小时前抄下的值。
// --deployed-sha <sha>  仅当该 tag 恰好是本仓的提交名时才可用（解除前缀 `sha-` 会试一次）。
//                     **镜像 tag 一般不是**：它来自快照仓，本仓没有那个对象 —— 那种情况
//                     用 `--deployed-from-pod`，别把「本仓没有这个对象」当成「线上没有基线」。
// --candidate-mirror  从 mirror 仓的现 HEAD 读 BUILD-INFO.json 的 baseCommit
//                     （需要本地有 mirror remote；离线时用 --candidate <ref>）
//
// 退出码：0 安全 / 1 会回退 / 2 判不出（**判不出不是通过，也不是会回退**）

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const val = (n, d = null) => {
  const i = args.indexOf(n);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : d;
};

function git(...argv) {
  const r = spawnSync("git", argv, { cwd: REPO_ROOT, encoding: "utf8" });
  if (r.status !== 0) return null;
  return r.stdout.trim();
}
const resolve = (ref) => git("rev-parse", "--verify", "--quiet", `${ref}^{commit}`);

function baseCommitOf(ref) {
  const raw = git("show", `${ref}:BUILD-INFO.json`);
  if (!raw) return null;
  try {
    return JSON.parse(raw)?.baseCommit ?? null;
  } catch {
    return null;
  }
}

// 「在役有而候选没有」的 feat/fix —— 这就是操作员真正要看的清单，
// 不是分叉计数（计数里一半是 merge 与 docs，看着吓人、处置方向不同）。
const SHIPPED_TREES = [
  "agent-runner", "lib", "server", "gateway", "web/src", "miniapp",
  "facet", "db.js", "server.js", "task-engine", "cron", "pack-store", "dsh-bridge",
];
function wouldLose(deployedSha, candidateSha) {
  const out = git("log", "--oneline", `${candidateSha}..${deployedSha}`, "--", ...SHIPPED_TREES);
  if (out === null) return null;
  return out
    .split("\n")
    .filter(Boolean)
    .filter((l) => /\s(feat|fix)(\(|:)/.test(l));
}

// 从**在役 pod** 读 BUILD-INFO 的 baseCommit。这是首选口径：在役基线只存在于镜像里，
// 而它是活的（2026-11-14 一天内 d27299665 → 08c420927 → 85715e6fa 三次），所以出片那一刻
// 现取。取不到一律 null ⇒ 调用方退 2，不许退化成「没有基线所以没问题」。
function baseCommitFromPod(deploy, namespace, container) {
  if (!deploy) return null;
  const argv = ["-n", namespace, "exec", `deploy/${deploy}`];
  if (container) argv.push("-c", container);
  argv.push("--", "cat", "/app/BUILD-INFO.json");
  const r = spawnSync("kubectl", argv, { encoding: "utf8" });
  if (r.status !== 0 || !r.stdout) return null;
  const start = r.stdout.indexOf("{");
  if (start < 0) return null;
  try {
    return JSON.parse(r.stdout.slice(start))?.baseCommit ?? null;
  } catch {
    return null;
  }
}

function check(deployed, candidate) {
  if (!deployed) return { code: 2, why: "在役基线解析不出（--deployed / --deployed-sha 都没给或不可解析）" };
  if (!candidate) return { code: 2, why: "候选基线解析不出（--candidate <ref> 或 --candidate-mirror 都取不到）" };
  const isAncestor = spawnSync(
    "git",
    ["merge-base", "--is-ancestor", deployed, candidate],
    { cwd: REPO_ROOT },
  ).status === 0;
  if (isAncestor) {
    return { code: 0, why: `候选包含在役基线（${deployed.slice(0, 9)} ⊆ ${candidate.slice(0, 9)}）——单调前进，线上不会丢东西` };
  }
  const losses = wouldLose(deployed, candidate) ?? [];
  const behind = git("rev-list", "--count", `${candidate}..${deployed}`) ?? "?";
  return { code: 1, why: `候选 **不是** 在役基线的后代：在役独有 ${behind} 笔（shipped trees 里的 feat/fix 共 ${losses.length} 笔）`, losses };
}

// ── self-test：三种结局各证一次 ─────────────────────────────────────────────
// 绿、红、判不出都要证。少了「判不出」那一条，「闸判错了」与「输入打错了」长得一模一样。
if (flag("--self-test")) {
  const arms = [];

  // ① 绿：同一基线包含自己。
  const self = resolve("HEAD");
  arms.push(["同基线→绿", Boolean(self) && check(self, self).code === 0]);

  // ② 红：优先用**当晚真实的事故对**当 fixture（在役 d27299665 / 我出的候选 275a13832）。
  //    真实的比造出来的可信：这两个对象只要还在仓里，就永远能重放那次回退。
  const dep = resolve("d27299665");
  const cand = resolve("275a13832");
  if (dep && cand && dep !== cand) {
    arms.push([`事故对 ${dep.slice(0, 9)}⊄${cand.slice(0, 9)}→红`, check(dep, cand).code === 1]);
  } else {
    // 退化为「任一与 HEAD 分叉的远端 ref」。
    let redOk = false;
    for (const p of (git("for-each-ref", "--format=%(refname:short)", "refs/remotes/") ?? "").split("\n").filter(Boolean)) {
      const sha = resolve(p);
      if (!sha || sha === self) continue;
      const anc1 = spawnSync("git", ["merge-base", "--is-ancestor", sha, self], { cwd: REPO_ROOT }).status === 0;
      const anc2 = spawnSync("git", ["merge-base", "--is-ancestor", self, sha], { cwd: REPO_ROOT }).status === 0;
      if (!anc1 && !anc2 && check(self, sha).code === 1) { redOk = true; break; }
    }
    arms.push(["分叉基线→红", redOk]);
  }

  // ③ 判不出：解析不出的输入必须退 2。**端到端**跑一次自己（不是调 check(null)）——
  //    要证的是「打错 sha 时这条命令怎么退」，而不是一个内部函数的返回值。
  //    2026-11-14 实测的缺陷正是这一条：`--deployed not-a-sha` 以前退 1，还说
  //    「在役独有 ? 笔」——一次手误被报成「你要把线上抹掉」。
  const selfPath = fileURLToPath(import.meta.url);
  for (const bad of [["--deployed", "not-a-sha", "--candidate", "HEAD"], ["--deployed", "HEAD", "--candidate", "not-a-sha"]]) {
    const r = spawnSync(process.execPath, [selfPath, ...bad], { cwd: REPO_ROOT, encoding: "utf8" });
    const side = bad[1] === "not-a-sha" ? "在役" : "候选";
    arms.push([`${side}基线打错→判不出(2)`, r.status === 2]);
  }

  for (const [name, ok] of arms) console.log(`  ${ok ? "✓" : "✗"} ${name}`);
  const allOk = arms.every(([, ok]) => ok);
  console.log(`self-test: ${allOk ? `全绿（${arms.length} 项）` : "有未证到的"}`);
  process.exit(allOk ? 0 : 1);
}

// ── 解析输入 ───────────────────────────────────────────────────────────────
// 三态纪律：解析不出 ⇒ 2（判不出），**绝不当成 1（会回退）**。
// 修前实测：`--deployed not-a-sha` 报「✗ 候选不是在役基线的后代：在役独有 ? 笔
// （shipped trees 里的 feat/fix 共 0 笔）」——与真正的分叉逐字同形，一次打错 sha
// 就被告知「这片滚上去会把线上抹掉」。假红会让人开始无视这道闸。
let deployed = null;
let deployedWhy = "";
if (val("--deployed")) {
  deployed = resolve(val("--deployed"));
  deployedWhy = `--deployed ${val("--deployed")} 不是本仓可解析的提交`;
} else if (val("--deployed-sha")) {
  const raw = val("--deployed-sha");
  deployed = resolve(raw) ?? resolve(raw.replace(/^sha-/, ""));
  deployedWhy =
    `--deployed-sha ${raw} 在本仓解析不出。镜像 tag 来自**快照仓**，本仓通常没有那个对象；` +
    `在役基线用 --deployed-from-pod <deployment> 从线上现取（那才是事实口径）`;
} else if (val("--deployed-from-pod")) {
  const deploy = val("--deployed-from-pod");
  const base = baseCommitFromPod(deploy, val("--namespace", "fd-prod"), val("--container"));
  deployed = base ? resolve(base) : null;
  deployedWhy = base
    ? `线上 deployment/${deploy} 的 baseCommit ${base} 在本仓解析不出（候选基线要出在一个含有它的分支上）`
    : `读不到 deployment/${deploy} 的 /app/BUILD-INFO.json（kubectl 不通、pod 不在、或容器名不对）——判不出`;
}
if (!deployed) {
  console.error(`judge   ⊘ 判不出：${deployedWhy || "在役基线没给（--deployed-from-pod 是首选口径）"}（判不出不是通过）`);
  process.exit(2);
}

let candidate = val("--candidate");
if (!candidate && flag("--candidate-mirror")) {
  const mirrorHead = git("rev-parse", "--verify", "--quiet", "mirror/main^{commit}");
  if (mirrorHead) candidate = baseCommitOf("mirror/main") ?? mirrorHead;
}
const candidateRaw = candidate;
candidate = resolve(candidate);
if (!candidate) {
  console.error(`judge   ⊘ 判不出：候选基线 ${candidateRaw ?? "(没给)"} 解析不出（--candidate <ref> 或 --candidate-mirror）——判不出不是通过`);
  process.exit(2);
}

const r = check(deployed, candidate);
if (r.code === 0) {
  console.log(`lineage  ✓ ${r.why}`);
} else if (r.code === 1) {
  console.error(`✗ ${r.why}\n`);
  if (r.losses?.length) {
    console.error("  在役有、候选没有（shipped trees 内）：");
    for (const l of r.losses.slice(0, 20)) console.error(`    ${l}`);
    if (r.losses.length > 20) console.error(`    …另 ${r.losses.length - 20} 条`);
  }
  console.error(
    "\n  这片滚上去会把上面这些从线上抹掉，而三道既有闸都不会红（它们只比「两侧是否一致」与「是否落后 main」）。\n" +
    "  处置：让候选包含在役基线（merge 而不是重切），或确认这些工作确实该退（写清理由再滚）。",
  );
} else {
  console.error(`judge   ⊘ 判不出：${r.why}（判不出不是通过）`);
}
process.exit(r.code);
