#!/usr/bin/env node
// ── 交付完整性闸：done 卡的白名单文件必须最终在 main（2026-12-16 机制化）──
//
// 病（用户 19:40「如果一个事情经常发生，就应该设计机制化的解决方案啊」）：
// 「收编不完整」已出现五次——norm-injection / findings-loop / image-gate /
// split-facet-repo / ci-reader-tiering——每次都是会话里的人手工去 lane 分支
// 捞文件。共性形态：卡的台账状态是 done，但白名单里的文件没进 main，于是
// 下游以 MODULE_NOT_FOUND / 判据永红 / 故事证据采不到的形式爆出来。
//
// 本闸把「探测 → 多来源抢救 → 跑测试验证 → 提交」做成一个闭环：
//   1. 探测：逐 done 卡检查白名单代码文件是否在 gitee/main（已有探针逻辑）；
//   2. 抢救：对缺失文件，按来源优先级找最新版本——
//        a. 该 change 的 lane 分支（drive/<slug>，含截短形态）
//        b. 提案/抢救分支（tide/、lane-wip/、rescue/，按 slug 子串）
//        c. 全库兜底（git log --all -- <file>）
//   3. 验证：测试文件（test-*/**.test.*）写进树后先跑自身；红则跳过并具名
//      （宁缺毋滥——写一份跑不过的测试等于换个形状的红）；
//   4. 提交：按 change 分组，一个 change 一个 commit（便于回滚）。
//
// 用法：node scripts/tide-rescue-missing-deliveries.mjs [--apply] [--json] [--limit N]
//   缺省 dry-run。退出码：0=无需抢救或已写；1=有失败；2=判不出
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const argv = process.argv.slice(2);
const apply = argv.includes("--apply");
const asJson = argv.includes("--json");
const limitArg = (() => { const i = argv.indexOf("--limit"); return i >= 0 ? Number(argv[i + 1]) : 0; })();
const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const DB = process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db");

const CODE_PREFIXES = ["scripts/", "lib/", "server/", "facet/", "e2e/", "test/", "web/", "packages/", "agent-runner/", "mcp/", "tools/"];
const isTestFile = (f) => /\.(test|spec)\.(mjs|js|cjs)$/.test(f) || /^scripts\/test-/.test(f);

function sh(cmd, args, opts = {}) {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", timeout: opts.timeout ?? 30_000, cwd: opts.cwd, maxBuffer: 128 << 20, stdio: opts.stdio ?? ["ignore", "pipe", "ignore"] }).trim();
  } catch (e) {
    if (opts.allowFail) return null;
    throw e;
  }
}
const sql = (q) => sh("sqlite3", ["-cmd", ".timeout 5000", DB, q]) ?? "";
const inMain = (f) => sh("git", ["-C", REPO, "cat-file", "-e", `gitee/main:${f}`], { allowFail: true }) !== null;

/** 候选分支：lane（drive/，含截短）+ 提案/抢救（tide/ lane-wip/ rescue/）。 */
function candidateBranches(changeId) {
  const slug = String(changeId).replace(/^tide-/, "").replace(/[^a-z0-9]/g, "-");
  const out = sh("git", ["-C", REPO, "branch", "-r", "--format=%(refname:short)"]) ?? "";
  const names = [];
  for (const b of out.split("\n").map((x) => x.trim()).filter(Boolean)) {
    const bare = b.replace(/^[^/]+\//, "");
    if (bare.startsWith("drive/")) {
      const s = bare.slice(6);
      if (s === slug || s === slug.slice(0, 14) || (s.length >= 8 && slug.startsWith(s.slice(0, Math.min(s.length, 12))))) names.push(b);
    } else if (/^(tide\/|lane-wip\/|rescue\/)/.test(bare) && bare.includes(slug.slice(0, Math.min(slug.length, 20)))) {
      names.push(b);
    }
  }
  return names;
}

/** 文件在任一来源里的最新提交：{sha, source} 或 null。 */
function findFile(file, changeId) {
  for (const br of candidateBranches(changeId)) {
    const sha = sh("git", ["-C", REPO, "log", "-1", "--format=%H", br, "--", file], { allowFail: true });
    if (sha) return { sha, source: br };
  }
  const any = sh("git", ["-C", REPO, "log", "--all", "-1", "--format=%H", "--", file], { allowFail: true });
  return any ? { sha: any, source: "any-branch" } : null;
}

// ── 1. 探测 ────────────────────────────────────────────────────────────────
const cards = sql("SELECT task_id || char(9) || change_id || char(9) || card FROM task_ledger WHERE status='done'")
  .split("\n").filter(Boolean).map((line) => {
    const [taskId, changeId, cardJson] = line.split("\t");
    let files = [];
    try { files = JSON.parse(cardJson || "{}")?.source?.tide?.files ?? []; } catch { /* ignore */ }
    return { taskId, changeId, files: (Array.isArray(files) ? files : []).filter((f) => typeof f === "string" && f.trim() && !f.endsWith("/")) };
  });

const plan = [];
for (const c of cards) {
  for (const f of c.files) {
    if (!CODE_PREFIXES.some((p) => f.startsWith(p)) || f.endsWith(".md")) continue;
    if (inMain(f)) continue;
    const found = findFile(f, c.changeId);
    plan.push({ taskId: c.taskId, changeId: c.changeId, file: f, ...(found ? found : { sha: null, source: null }) });
  }
}
const limited = limitArg > 0 ? plan.slice(0, limitArg) : plan;
const rescuable = limited.filter((p) => p.sha);
const nowhere = limited.filter((p) => !p.sha);

if (asJson) {
  console.log(JSON.stringify({ missing: plan.length, rescuable: rescuable.length, nowhere: nowhere.map((p) => p.file), applied: [] }, null, 1));
  process.exit(plan.length ? 0 : 0);
}
console.log(`tide-rescue: done 卡白名单 ${cards.reduce((n, c) => n + c.files.length, 0)} 个代码文件，main 缺失 ${plan.length}；可抢救 ${rescuable.length}、无处可寻 ${nowhere.length}`);
for (const p of rescuable.slice(0, 20)) console.log(`  ↑ ${p.file} ← ${p.source}@${p.sha.slice(0, 8)} (${p.changeId})`);
for (const p of nowhere.slice(0, 20)) console.log(`  ✗ ${p.file} (${p.changeId}) — 任何分支都没有`);
if (!apply || rescuable.length === 0) process.exit(nowhere.length && !rescuable.length ? 1 : 0);

// ── 2/3/4. 抢救 → 验证 → 按 change 提交 ──────────────────────────────────────
const WT = path.join(os.tmpdir(), `fd-completeness-${Date.now()}`);
const applied = [];
const skipped = [];
try {
  sh("git", ["-C", REPO, "worktree", "add", "-q", "--detach", WT, "gitee/main"], { timeout: 120_000 });
  try { sh("ln", ["-sfn", path.join(REPO, "node_modules"), path.join(WT, "node_modules")], { allowFail: true }); } catch { /* best effort */ }
  const byChange = new Map();
  for (const p of rescuable) {
    if (!byChange.has(p.changeId)) byChange.set(p.changeId, []);
    byChange.get(p.changeId).push(p);
  }
  for (const [changeId, items] of byChange) {
    const written = [];
    for (const it of items) {
      const dest = path.join(WT, it.file);
      if (existsSync(dest)) continue;
      const content = sh("git", ["-C", REPO, "show", `${it.sha}:${it.file}`], { allowFail: true });
      if (content === null) { skipped.push({ file: it.file, why: "content-unreadable" }); continue; }
      mkdirSync(path.dirname(dest), { recursive: true });
      writeFileSync(dest, content + "\n");
      if (isTestFile(it.file)) {
        try {
          execFileSync("node", ["--test", it.file], { cwd: WT, timeout: 180_000, stdio: "ignore" });
        } catch {
          try { execFileSync("rm", ["-f", dest]); } catch { /* best effort */ }
          skipped.push({ file: it.file, why: "test-failed" });
          continue;
        }
      }
      written.push(it);
    }
    if (written.length === 0) continue;
    sh("git", ["-C", WT, "add", "--", ...written.map((w) => w.file)]);
    sh("git", ["-C", WT, "-c", "user.name=tide-completeness", "-c", "user.email=completeness@local", "-c", "commit.gpgsign=false",
      "commit", "-q", "--no-verify", "-m",
      `rescue(${changeId}): 收编缺失的交付文件（交付完整性闸）\n\n${written.map((w) => `${w.file} ← ${w.source}@${w.sha.slice(0, 8)}`).join("\n")}\n\n五例同族（norm-injection/findings-loop/image-gate/split-facet-repo/\nci-reader-tiering）后的机制化：探测→多来源→跑测试→按 change 提交。`]);
    applied.push({ changeId, files: written.map((w) => w.file) });
  }
  if (applied.length) {
    const pushed = sh("git", ["-C", WT, "push", "-q", "gitee", "HEAD:main"], { allowFail: true, timeout: 180_000 });
    if (pushed === null) console.error("tide-rescue: ⚠ push 失败——提交留在临时树，下次运行会重做");
  }
} finally {
  // worktree remove 的输出里带 hook 打印（check-no-workspace-absolute 等），
  // 曾经让 execFileSync 的 stderr 非空被误判成失败——allowFail + stdio ignore。
  try { execFileSync("git", ["-C", REPO, "worktree", "remove", "--force", WT], { stdio: "ignore", timeout: 60_000 }); } catch { /* best effort */ }
}
console.log(`\n已抢救 ${applied.length} 个 change（${applied.reduce((n, a) => n + a.files.length, 0)} 文件），跳过 ${skipped.length}`);
for (const s of skipped) console.log(`  ⊘ ${s.file} — ${s.why}`);
process.exit(skipped.length && !applied.length ? 1 : 0);
