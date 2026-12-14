#!/usr/bin/env node
// ── probe-false-done: 台账 done 卡在 main 上找不到交付 ───────────────────────
// 2026-12-14 巡检岗 b7：假 done 家族（story-depth / discovery / image-gate 三例实证）
// 的普查探针。形态：merge 在「计划提交的树」上结算 pass，而实施交付 commit 从未
// 进 main——台账全绿、主线无码。
//
// 判据（对每张 24h 内 done 的 implement 卡）：
//   1. collector 交付提交 = `git log --all --grep "tide(<taskId>)"` 最新一条；
//   2. 该提交的实施面文件（scripts|lib|server|facet|packages 前缀）；
//   3. `git cherry <mainRef> <sha>` 以 '+' 开头 = main 里没有等价补丁；
//   4. 复核：交付文件在 mainRef 树里不存在，或与其内容有差异（cherry 的
//      patch-id 对 rebase/改上下文敏感，文件级复核压误报）。
// 输出三态：ok（有等价补丁）/ suspect（无等价补丁且文件缺失或差异）/ no_delivery。
// symbols-absent 类 MUST 分诊后再定罪：先查功能是否以他名存在——
//   git grep <符号本体> <mainRef>；或查同时间窗内其他会话的提交（2026-12-14
//   实证：legacy-card-supersede 的功能由早 20 分钟的 e13a2e61b 以不同提交落地，
//   探针报 symbols-absent 是标准误报形态）。created-file-missing 类可直接定罪。
// exit: 0 = 无 suspect；1 = 有 suspect；2 = 用法/环境错误。
//
// 用法: node scripts/probe-false-done.mjs [--hours 24] [--main gitee/main] [--json]

import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";

const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const hours = Number(arg("--hours", "24"));
const mainRef = arg("--main", "gitee/main");
const asJson = argv.includes("--json");
const DB = process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db");
const IMPL_PREFIX = /^(scripts|lib|server|facet|packages)\//;

const git = (args, opts = {}) => {
  const out = execFileSync("git", args, { encoding: "utf8", maxBuffer: 32 << 20, ...opts });
  return typeof out === "string" ? out.trim() : ""; // stdio:"ignore" returns null
};

let db;
try { db = new DatabaseSync(DB, { readonly: true }); } catch (err) { console.error(`无法打开台账 ${DB}: ${err.message}`); process.exit(2); }

let mainSha;
try { mainSha = git(["rev-parse", mainRef]); } catch { console.error(`mainRef 不可用: ${mainRef}（先 git fetch）`); process.exit(2); }

const sinceMs = Date.now() - hours * 3600_000;
// Only implement-kind done cards: review/verify/merge rows carry no deliverable of their own.
const rows = db.prepare(
  "SELECT task_id, change_id FROM task_ledger WHERE status='done' AND kind='implement' AND updated_at > ?",
).all(sinceMs);

const suspects = []; const ok = []; const noDelivery = []; const warnings = [];
for (const { task_id: taskId, change_id: changeId } of rows) {
  let sha = "";
  try { sha = git(["log", "--all", "--format=%H", "--grep", `tide(${taskId})`, "-1"]); } catch { /* no delivery */ }
  if (!/^[0-9a-f]{40}$/.test(sha)) { noDelivery.push({ taskId, changeId }); continue; }
  let implFiles = [];
  try { implFiles = git(["diff-tree", "--no-commit-id", "--name-only", "-r", sha]).split("\n").filter((f) => IMPL_PREFIX.test(f)); } catch { /* empty */ }
  if (implFiles.length === 0) continue; // spec/notes-only delivery: no implementation surface to check
  const cherry = (() => { try { return git(["cherry", mainRef, sha]); } catch { return "+"; } })();
  const hasEquivalent = cherry.split("\n").some((l) => l.startsWith("-"));
  if (hasEquivalent) { ok.push({ taskId, changeId, sha: sha.slice(0, 9) }); continue; }
  // Unambiguous criterion: a file the delivery CREATED (absent in its parent
  // commit) that is absent from main entirely — the deliverable itself never
  // landed. Modified-file diffs are NOT evidence: main evolves past them, and
  // rebased/cherry-picked collections rewrite both patch-ids and contexts.
  const createdMissing = implFiles.filter((f) => {
    try { git(["cat-file", "-e", `${sha}^:${f}`], { stdio: "ignore" }); return false; } catch { /* created by this commit */ }
    try { git(["cat-file", "-e", `${mainRef}:${f}`], { stdio: "ignore" }); return false; } catch { return true; }
  });
  // Fallback for edit-only deliveries: symbols the delivery NEWLY introduces
  // (functions/consts absent in its parent) that appear NOWHERE in main.
  // Catches edit-only drops (blueprint-story-depth: computeDepth semantics
  // never landed while files pre-existed). Known false positive: a rename in
  // main keeps the behavior under another identifier — such hits land in
  // `why: symbols-absent` for human triage, not as silent truth.
  let symbolsAbsent = [];
  if (createdMissing.length === 0) {
    const inMain = Number(git(["rev-list", "--count", mainRef, "--grep", `tide(${taskId})`]));
    if (inMain === 0) {
      const added = git(["show", sha]).split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
      const names = new Set();
      for (const l of added) {
        const m = l.match(/^\+\s*(?:export\s+)?(?:async\s+)?function\s+(\w{8,})/)
          || l.match(/^\+\s*(?:export\s+)?const\s+(\w{10,})\s*=/)
          || l.match(/^\+\s*case\s+"([\w-]{8,})"/);
        if (m) names.add(m[1]);
      }
      const fresh = [...names].filter((n) => {
        try { git(["grep", "-q", n, `${sha}^`], { stdio: "ignore" }); return false; } catch { return true; }
      });
      symbolsAbsent = fresh.filter((n) => {
        try { git(["grep", "-q", n, mainRef], { stdio: "ignore" }); return false; } catch { return true; }
      });
    }
  }
  if (createdMissing.length > 0) {
    suspects.push({ taskId, changeId, sha: sha.slice(0, 9), why: "created-file-missing", files: createdMissing.slice(0, 5) });
  } else if (symbolsAbsent.length > 0) {
    suspects.push({ taskId, changeId, sha: sha.slice(0, 9), why: "symbols-absent", files: implFiles.slice(0, 3), symbols: symbolsAbsent.slice(0, 4) });
  } else ok.push({ taskId, changeId, sha: sha.slice(0, 9) });
}

const report = { mainRef, mainSha: mainSha.slice(0, 9), windowHours: hours, checked: rows.length, ok: ok.length, noDelivery: noDelivery.length, suspects, warnings };
if (asJson) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`probe-false-done @ ${mainRef.slice(0, 9)} (${mainRef} ${mainSha.slice(0, 9)}), 窗口 ${hours}h：${rows.length} 张 done implement 卡`);
  console.log(`  ok=${ok.length}  no_delivery=${noDelivery.length}  SUSPECT=${suspects.length}  warn(edit-only)=${warnings.length}`);
  for (const s of suspects) console.log(`  ✗ ${s.taskId} (${s.changeId}) 交付 ${s.sha} [${s.why}] ${s.symbols ? "符号: " + s.symbols.join(",") : "文件: " + s.files.join(", ")}`);
}
db.close();
process.exit(suspects.length ? 1 : 0);
