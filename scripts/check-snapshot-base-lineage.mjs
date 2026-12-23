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
// 在役基线：三源按序回落（openspec: snapshot-lineage-second-source，F5，2026-12-14）
// ------------------------------------------------------------------
// 为什么（F5 实况）：2026-12-12 02:00 某节点 NotReady → platform 全组 Pending → pod 的
// BUILD-INFO 读不到 → 本闸判不出 → 快照阻塞。平台故障与快照是两个无关系统，不该耦合。
//   ① pod 的 /app/BUILD-INFO.json（--deployed-from-pod）——「线上正在跑什么」的唯一直接读数；
//   ② 快照仓最近快照提交的注释（`snapshot: paas gitee/main <sha>`，gh api；离线回落本地
//      mirror/github ref）——快照是出片源，最近一张快照的 base 是「线上大概率在跑什么」的代理；
//   ③ ArgoCD Application 的 deployed 镜像 tag（kubectl/argocd 读 status.summary.images 里的
//      `platform:sha-*`，再用 gh api 读该快照提交树里 BUILD-INFO.json 的 baseCommit）。
// 按序回落，detail 标 `source=…`；三源都读不到 ⇒ exit 2（判不出不是通过）。
// ② 的已知偏差：最近快照可能比线上更新（已发布未滚动）⇒ 比在役更严，可能把「包含在役、
//    但不含最新快照」的候选判红；它只是 pod 读不到时的代理，不是直接读数。
// ③ 的已知边界：镜像用 digest 钉住时没有 tag，映射不回提交 ⇒ 该源判不出（照实说，不猜）。
//
// 用法
// ----
//   node scripts/check-snapshot-base-lineage.mjs \
//     --deployed d27299665 --candidate mirror/main
//   node scripts/check-snapshot-base-lineage.mjs --deployed-sha 8897e9b --candidate-mirror
//   node scripts/check-snapshot-base-lineage.mjs --deployed-from-pod platform --candidate <sha>
//     （pod 读不到时自动按 ② 快照提交注释 → ③ ArgoCD 回落；--argocd-app 默认 all-services-prod）
//   node scripts/check-snapshot-base-lineage.mjs --json --deployed-from-pod platform --candidate <sha>
//     （--json：stdout 只吐一行 {code, why, losses, source}，人读信息走 stderr；paas_ci_mirror_sync.sh 靠它读三态）
//   node scripts/check-snapshot-base-lineage.mjs --self-test
//
// --candidate-mirror  从 mirror 仓的现 HEAD 读 BUILD-INFO.json 的 baseCommit
//                     （需要本地有 mirror remote；离线时用 --candidate <ref>）
// --deployed-sha <tag> 把镜像 tag 当本地提交解析（本仓的镜像 tag 就是私仓短 sha）
//
// 退出码：0 安全 / 1 会回退 / 2 判不出

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "./lib/entrypoint.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// 快照仓（公开镜像）：镜像 tag 与 snapshot 提交都在这里。env 可覆盖（测试/别的镜像仓）。
const MIRROR_REPO = process.env.SNAPSHOT_MIRROR_REPO ?? "FindDataTechnology/platform";
// 本地可能持有快照仓 ref 的两个 remote 名（本仓历史上叫过 mirror 与 github）。
// SNAPSHOT_MIRROR_REFS 可覆盖（逗号分隔；空串 = 不读本地 ref，夹具用）。
const MIRROR_REFS = (process.env.SNAPSHOT_MIRROR_REFS ?? "mirror/main,github/main")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean)
  .map((r) => (r.startsWith("refs/") ? r : `refs/remotes/${r}`));
const READ_TIMEOUT_MS = 20_000;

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

const firstLine = (s) => String(s ?? "").split("\n").map((l) => l.trim()).filter(Boolean)[0] ?? "";

// 子命令统一读法：timeout 必须有——kubectl 没有 context 时会干等，一卡就是整条出片链。
function run(cmd, argv, { timeout = READ_TIMEOUT_MS } = {}) {
  const r = spawnSync(cmd, argv, { encoding: "utf8", timeout, maxBuffer: 8 << 20 });
  if (r.error) return { ok: false, why: `${cmd}: ${r.error.message}` };
  if (r.status !== 0) return { ok: false, why: firstLine(r.stderr) || `${cmd} exit ${r.status}` };
  return { ok: true, out: r.stdout ?? "" };
}

// ── 源 ①：pod 里正在跑的 BUILD-INFO.json ────────────────────────────────────
// 在役基线从跑着的 pod 现取（2026-11-14 增，AGENTS.md 早已这么写）。两件事促使它必须存在：
//   ① 镜像 tag 来自快照仓，本仓通常没有那个对象 ⇒ `--deployed-sha <tag>` 一律解析不出；
//   ② 「在役基线是哪一笔」只有一处真值——容器里的 `/app/BUILD-INFO.json`。手抄必错：
//      同一天基线变了三次（d27299665 → 08c420927 → 85715e6fa），上午验过的分支 40 分钟后就落后 2 笔。
// 取不到不再直接 exit 2：回落 ②/③（见文件头）。三源都取不到才判不出——绝不把
// 「没有在役工作会丢」与「判不出」混成一个结论（见下面 self-test 的三臂）。
export function baseCommitFromPodOutput(raw) {
  try {
    return JSON.parse(raw)?.baseCommit ?? null;
  } catch {
    return null;
  }
}

export function readPodBase(deploy, { namespace = "fd-prod", context = "cheap" } = {}) {
  const r = spawnSync(
    "kubectl",
    ["--context", context, "-n", namespace, "exec", `deploy/${deploy}`, "-c", deploy, "--", "cat", "/app/BUILD-INFO.json"],
    { encoding: "utf8", timeout: READ_TIMEOUT_MS },
  );
  if (r.error) return { error: `kubectl 不可用（${r.error.message}）` };
  if (r.status !== 0 || !r.stdout) {
    return { error: `pod 读不到 /app/BUILD-INFO.json（${firstLine(r.stderr) || `kubectl exit ${r.status}`}）` };
  }
  const base = baseCommitFromPodOutput(r.stdout);
  if (!base) return { error: "pod 的 BUILD-INFO.json 里没有 baseCommit" };
  return { base, detail: `deploy/${deploy} 的 /app/BUILD-INFO.json` };
}

// ── 源 ②：快照仓最近快照提交的注释 ─────────────────────────────────────────
// 契约在 docs/opensource-release.md:69，两种实际形态都见过（tide-ci-reader 同款）：
//   mirror 侧  "snapshot: paas gitee/main <sha> — …"（或老片的 "snapshot: paas <真sha>"）
//   release 侧 "Platform v1.x.y — … (snapshot of gitee/main <sha>)"
const SNAPSHOT_MSG_RE = /^snapshot: paas (?:\S+\s+)?([0-9a-f]{7,40})(?=\s|$)/;
const RELEASE_MSG_RE = /\(snapshot of \S+ ([0-9a-f]{7,40})\)/;

export function parseSnapshotBaseFromMessage(message) {
  const first = String(message ?? "").split("\n")[0].trim();
  const m = SNAPSHOT_MSG_RE.exec(first) ?? RELEASE_MSG_RE.exec(first);
  return m ? m[1] : null;
}

// commits 按新→旧；跳过没有可解析注释的（docs/merge 提交不是快照，不该占位）。
export function baseFromSnapshotCommits(commits) {
  for (const c of commits ?? []) {
    const base = parseSnapshotBaseFromMessage(c?.message);
    if (base) return { base, snapshotSha: c?.sha ?? null };
  }
  return null;
}

function readSnapshotCommitBase() {
  // 首选 gh api（最新）；本机/CI 都没有 gh 或限流时回落本地 mirror ref（可能是旧的，detail 里明说）。
  const gh = run("gh", ["api", `repos/${MIRROR_REPO}/commits?per_page=20`]);
  if (gh.ok) {
    let commits = null;
    try {
      commits = JSON.parse(gh.out).map((c) => ({ sha: c?.sha ?? null, message: c?.commit?.message ?? "" }));
    } catch {
      commits = null;
    }
    if (commits) {
      const hit = baseFromSnapshotCommits(commits);
      if (hit) {
        return {
          base: hit.base,
          detail: `快照仓 ${MIRROR_REPO} 最近快照 ${String(hit.snapshotSha ?? "?").slice(0, 9)} 的提交注释（gh api）`,
        };
      }
      return { error: `快照仓最近 ${commits.length} 笔提交里没有可解析的 snapshot 注释` };
    }
    return { error: "gh api 的 commits 输出解析不出 JSON" };
  }
  const ghWhy = gh.why;
  for (const ref of MIRROR_REFS) {
    if (!resolve(ref)) continue;
    const out = git("log", "-20", "--format=%H%x09%s", ref);
    if (!out) continue;
    const commits = out.split("\n").filter(Boolean).map((line) => {
      const [sha, ...rest] = line.split("\t");
      return { sha, message: rest.join("\t") };
    });
    const hit = baseFromSnapshotCommits(commits);
    if (hit) {
      return {
        base: hit.base,
        detail: `本地 ${ref} 最近快照 ${String(hit.snapshotSha ?? "?").slice(0, 9)} 的提交注释（离线回落，ref 可能不是最新）`,
      };
    }
  }
  return { error: `快照仓取不到（gh：${ghWhy}；本地也没有可解析的 ${MIRROR_REFS.join(" 或 ")}）` };
}

// ── 源 ③：ArgoCD Application 的 deployed 镜像 tag ──────────────────────────
// status.summary.images 是 Application 实际在跑的镜像清单（ArgoCD 标准字段）。
// 只认 repo 最后一段恰为 `platform` 的 `:sha-<快照提交>`——platform-demo / facet 不是这一片。
export function platformImageFromArgoStatus(status) {
  const images = Array.isArray(status?.summary?.images) ? status.summary.images : [];
  for (const img of images) {
    const m = /(?:^|\/)([^/:\s]+):sha-([0-9a-f]{7,40})$/.exec(String(img ?? "").trim());
    if (m && m[1] === "platform") {
      return {
        tag: `sha-${m[2]}`,
        snapshotSha: m[2],
        image: String(img).trim(),
        revision: status?.sync?.revision ?? null,
      };
    }
  }
  return null;
}

// 快照提交 → 树里 BUILD-INFO.json 的 baseCommit：本地有对象就先本地（离线可用），否则 gh api。
function baseOfSnapshotSha(sha) {
  const local = baseCommitOf(sha);
  if (local) return local;
  const r = run("gh", [
    "api",
    `repos/${MIRROR_REPO}/contents/BUILD-INFO.json?ref=${sha}`,
    "-H",
    "Accept: application/vnd.github.raw",
  ]);
  if (!r.ok) return null;
  try {
    return JSON.parse(r.out)?.baseCommit ?? null;
  } catch {
    return null;
  }
}

export function readArgoBase(app, { namespace = "argocd", context = "cheap" } = {}) {
  const queries = [
    ["kubectl", ["--context", context, "-n", namespace, "get", "application", app, "-o", "json"]],
    ["argocd", ["app", "get", app, "-o", "json"]],
  ];
  let status = null;
  const tried = [];
  for (const [cmd, argv] of queries) {
    const r = run(cmd, argv, { timeout: 15_000 });
    if (!r.ok) {
      tried.push(`${cmd}: ${r.why}`);
      continue;
    }
    try {
      status = JSON.parse(r.out)?.status ?? null;
    } catch {
      status = null;
    }
    if (status) break;
    tried.push(`${cmd}: 输出里没有 status`);
  }
  if (!status) return { error: `ArgoCD 读不到 Application ${app}（${tried.join("；")}）` };
  const img = platformImageFromArgoStatus(status);
  if (!img) {
    return { error: `Application ${app} 的 status.summary.images 里没有 platform:sha-* 镜像（digest 钉住/未同步都映射不回提交）` };
  }
  const base = baseOfSnapshotSha(img.snapshotSha);
  if (!base) return { error: `镜像 ${img.tag} 对应的快照提交读不到 BUILD-INFO.json 的 baseCommit` };
  const rev = img.revision ? ` rev=${String(img.revision).slice(0, 9)}` : "";
  return { base, detail: `Application ${app}（namespace ${namespace}）镜像 ${img.tag}${rev}` };
}

// ── 回落链（纯函数：按序读，第一个读到 base 的源胜出；全失败返回 failures 供拒绝文案用）──
export function firstResolved(attempts) {
  const failures = [];
  for (const a of attempts ?? []) {
    let r;
    try {
      r = a.read();
    } catch (e) {
      r = { error: firstLine(e?.message ?? e) };
    }
    if (r?.base) return { base: r.base, source: a.source, detail: r.detail ?? null, failures };
    failures.push({ source: a.source, why: r?.error ?? "取不到" });
  }
  return { base: null, failures };
}

// 「在役有而候选没有」的 feat/fix —— 这就是操作员真正要看的清单，
// 不是分叉计数（计数里一半是 merge 与 docs，看着吓人、处置方向不同）。
const SHIPPED_TREES = [
  "agent-runner", "lib", "server", "gateway", "web/src", "miniapp",
  "facet", "db.js", "server.js", "task-engine", "cron", "pack-store", "dsh-bridge",
];
export function wouldLose(deployedSha, candidateSha) {
  const out = git("log", "--oneline", `${candidateSha}..${deployedSha}`, "--", ...SHIPPED_TREES);
  if (out === null) return null;
  return out
    .split("\n")
    .filter(Boolean)
    .filter((l) => /\s(feat|fix)(\(|:)/.test(l));
}

export function check(deployed, candidate) {
  if (!deployed) return { code: 2, why: "在役基线解析不出（--deployed / --deployed-sha / --deployed-from-pod 都没给或不可解析）" };
  if (!candidate) return { code: 2, why: "候选基线解析不出（--candidate <ref> 或 --candidate-mirror 都取不到）" };
  // 打错一个 sha 必须判「判不出」，不能判「会回退」：`git merge-base --is-ancestor <垃圾> …`
  // 只是退出非零，于是旧版把「这个对象根本不存在」读成「不是后代」，报出
  // 「在役独有 ? 笔」——与真分叉逐字同形。一次手滑就被告知「你要把线上抹掉」，
  // 而假红正是让人开始无视一道闸的方式（2026-11-14 实历，AGENTS.md 的四臂自证就是要钉它）。
  for (const [label, sha] of [["在役基线", deployed], ["候选基线", candidate]]) {
    const known = git("cat-file", "-e", `${sha}^{commit}`) !== null;
    if (!known) return { code: 2, why: `${label} \`${String(sha).slice(0, 12)}\` 在本仓不是一个提交（打错 sha？）——判不出，不是「会回退」` };
  }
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

// ── self-test：两个方向各证一次 + 打错 sha 两次 + 回落链两臂 ────────────────
function selfTest() {
  // 方向一（应绿）：自己包含自己。
  const self = resolve("HEAD");
  // 方向二（应红）：拿一个互不为祖先的提交对——本仓现成的样本是 merge 双方。
  let green = false, red = false, greenOk = false, redOk = false;
  if (self) {
    const r = check(self, self);
    green = r.code === 0;
    greenOk = green;
  }
  // 用一个已知与 HEAD 分叉的 ref 证红：取任一不是 HEAD 祖先、也不是其后代的 ref。
  const probes = (git("for-each-ref", "--format=%(refname:short)", "refs/remotes/") ?? "")
    .split("\n").filter(Boolean);
  for (const p of probes) {
    const sha = resolve(p);
    if (!sha || sha === self) continue;
    const anc1 = spawnSync("git", ["merge-base", "--is-ancestor", sha, self], { cwd: REPO_ROOT }).status === 0;
    const anc2 = spawnSync("git", ["merge-base", "--is-ancestor", self, sha], { cwd: REPO_ROOT }).status === 0;
    if (!anc1 && !anc2) {
      red = check(self, sha).code === 1;
      redOk = red;
      if (red) break;
    }
  }
  console.log(`self-test: 同基线→${greenOk ? "绿 ✓" : "未证到 ✗"}   分叉基线→${redOk ? "红 ✓" : "未证到 ✗"}`);

  // 三、四臂（AGENTS.md 的四臂自证）：打错 sha 必须是「判不出」，不是「会回退」。
  // 为什么单列：解析不出的输入曾与真分叉逐字同形（都报「在役独有 ? 笔」），一次手滑
  // 就会被告知「你要把线上抹掉」——假红正是让人开始无视一道闸的方式。
  const badDeployed = check(`${self ?? "HEAD"}deadbeef`, self ?? "HEAD");
  const badCandidate = check(self ?? "HEAD", `${self ?? "HEAD"}deadbeef`);
  const typoOk = badDeployed.code === 2 && badCandidate.code === 2;
  console.log(`self-test: 在役基线打错→${badDeployed.code === 2 ? "判不出 ✓" : `✗ (${badDeployed.code})`}   候选基线打错→${badCandidate.code === 2 ? "判不出 ✓" : `✗ (${badCandidate.code})`}`);

  // 五、六臂（snapshot-lineage-second-source 1.1）：回落链本身要能证「会绿」也能证「会拒」——
  // 只证「有代码」不够，F5 的判据就是「pod 不可达时仍判得出」与「三源全无时仍拒」。
  const fallback = firstResolved([
    { source: "pod-build-info", read: () => ({ error: "fixture: pod 不可达" }) },
    { source: "snapshot-commit", read: () => ({ base: self ?? "HEAD", detail: "fixture: 快照提交注释" }) },
    { source: "argocd", read: () => ({ error: "fixture: 不该走到这里" }) },
  ]);
  const fallbackOk = fallback.base === (self ?? "HEAD") && fallback.source === "snapshot-commit";
  const refused = firstResolved([
    { source: "pod-build-info", read: () => ({ error: "fixture: pod 不可达" }) },
    { source: "snapshot-commit", read: () => ({ error: "fixture: 无快照注释" }) },
    { source: "argocd", read: () => ({ error: "fixture: 无 ArgoCD 状态" }) },
  ]);
  const refuseOk = refused.base === null && refused.failures.length === 3;
  console.log(`self-test: pod 不可达→快照提交源 ${fallbackOk ? "✓ (source=snapshot-commit)" : "✗"}   三源全无→判不出 ${refuseOk ? "✓" : "✗"}`);

  return greenOk && redOk && typoOk && fallbackOk && refuseOk ? 0 : 1;
}

// ── CLI ────────────────────────────────────────────────────────────────────
function main() {
  const args = process.argv.slice(2);
  const flag = (n) => args.includes(n);
  const val = (n, d = null) => {
    const i = args.indexOf(n);
    return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : d;
  };
  // --json：stdout 只吐一行 {code, why, losses, source}，人读的进度/诊断一律走 stderr。
  // 调用方（paas_ci_mirror_sync.sh）用 JSON.parse 读三态；本脚本此前没有实现这个开关，
  // stdout 是人读行 → 解析永远失败 → 谱系被当成 unreadable，连续 N 拍后降级跳过闸（连真断也跳过）。
  const jsonMode = flag("--json");
  const emitJson = (code, why) => {
    if (jsonMode) process.stdout.write(`${JSON.stringify({ code, why: String(why ?? ""), losses: [], source: null })}\n`);
  };

  if (flag("--self-test")) {
    process.exit(selfTest());
  }

  // ── 解析输入 ─────────────────────────────────────────────────────────────
  const context = val("--context", "cheap");
  let deployedInfo = null;
  const explicit = val("--deployed");
  const tagSha = val("--deployed-sha");
  if (explicit) {
    // 显式给的一律照办（打错也要报「判不出」，不能悄悄换成别的源）。
    deployedInfo = { base: explicit, source: "explicit", detail: "--deployed" };
  } else if (tagSha) {
    deployedInfo = { base: resolve(tagSha) ?? tagSha, source: "explicit-sha", detail: `--deployed-sha ${tagSha}` };
  } else {
    const podName = val("--deployed-from-pod");
    if (flag("--deployed-from-pod") && !podName) {
      const why = "--deployed-from-pod 缺值（要 deploy 名，例：platform）。判不出不是通过。";
      console.error(`judge   ⊘ ${why}`);
      emitJson(2, why);
      process.exit(2);
    }
    const attempts = [];
    if (podName) {
      attempts.push({
        source: "pod-build-info",
        read: () => readPodBase(podName, { namespace: val("--namespace", "fd-prod"), context }),
      });
    }
    attempts.push({ source: "snapshot-commit", read: readSnapshotCommitBase });
    attempts.push({
      source: "argocd",
      read: () => readArgoBase(val("--argocd-app", "all-services-prod"), { namespace: val("--argocd-namespace", "argocd"), context }),
    });
    const res = firstResolved(attempts);
    for (const f of res.failures) {
      console.error(`  在役基线 ⊘ ${f.source}：${f.why}`);
    }
    if (!res.base) {
      console.error(
        "judge   ⊘ 判不出：在役基线三源都取不到（① pod BUILD-INFO / ② 快照提交注释 / ③ ArgoCD deployed 镜像）。\n" +
        "         判不出不是通过（判不出不是「线上没有东西会丢」）。核一次：\n" +
        `           kubectl -n fd-prod exec deploy/${podName ?? "platform"} -c ${podName ?? "platform"} -- cat /app/BUILD-INFO.json\n` +
        `           gh api repos/${MIRROR_REPO}/commits?per_page=5\n` +
        `           kubectl -n argocd get application ${val("--argocd-app", "all-services-prod")} -o json\n` +
        "         或显式给出基线：--deployed <sha> / --deployed-sha <tag>。",
      );
      emitJson(2, `在役基线三源都取不到（${res.failures.map((f) => f.source).join(" / ")}）`);
      process.exit(2);
    }
    deployedInfo = res;
    (jsonMode ? console.error : console.log)(
      `  在役基线 ${String(deployedInfo.base).slice(0, 9)}   ← source=${deployedInfo.source}（${deployedInfo.detail}）`,
    );
  }

  const deployed = resolve(deployedInfo.base) ?? deployedInfo.base;

  let candidate = val("--candidate");
  if (!candidate && flag("--candidate-mirror")) {
    const mirrorHead = git("rev-parse", "--verify", "--quiet", "mirror/main^{commit}");
    if (mirrorHead) candidate = baseCommitOf("mirror/main") ?? mirrorHead;
  }
  if (candidate) candidate = resolve(candidate) ?? candidate;

  const r = check(deployed, candidate);
  const src = `  [source=${deployedInfo.source}]`;
  const human = jsonMode ? console.error : console.log;
  if (r.code === 0) {
    human(`lineage  ✓ ${r.why}${src}`);
  } else if (r.code === 1) {
    console.error(`✗ ${r.why}${src}\n`);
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
  if (jsonMode) {
    process.stdout.write(`${JSON.stringify({ code: r.code, why: r.why, losses: r.losses ?? [], source: deployedInfo.source })}\n`);
  }
  process.exit(r.code);
}

// 主模块守卫（测试作者纪律：模块顶层禁止副作用）：测试 import 本文件的纯函数时，
// 裸 main() 会把测试自己的 argv 当 CLI 参数跑一遍。
if (isEntrypoint(import.meta.url)) {
  main();
}
