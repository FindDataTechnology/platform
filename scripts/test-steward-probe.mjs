// tide-steward-agent-execution 1.1 — 单文件红绿对照（不进仓：本卡白名单只有
// scripts/tide-run-backlog.mjs，测试是这一轮的红绿仪器，随报告贴输出）。
// Run: node --test scripts/test-steward-probe.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const mod = await import(path.join(REPO, "scripts/tide-run-backlog.mjs"));
const {
  STEWARD_PROBE_DEFAULTS,
  stewardAttemptsOf,
  stewardFreshOutput,
  stewardOneShotCall,
  stewardOneShotScript,
  stewardProgressOf,
  stewardTurnDeath,
  runWatchedTurn,
  descendantPidsOf,
} = mod;

// ── ① 判据真的会红（criterion-must-fire-on-real-data）─────────────────────────
test("零产出：窗口到点 + HEAD 没动 + 基线外无新文件 → 判死", () => {
  const progress = stewardProgressOf({ headBefore: "aaa", headAfter: "aaa", filesNow: ["dirty.txt"], baseline: ["dirty.txt"] });
  assert.equal(progress.progressed, false);
  const verdict = stewardTurnDeath({ elapsedMs: 6 * 60 * 1000, windowMs: 6 * 60 * 1000, progress });
  assert.equal(verdict.dead, true);
  assert.equal(verdict.reason, "steward_zero_output");
});

test("窗口没到就绝不判死（不把慢回合当死回合）", () => {
  const progress = stewardProgressOf({ headBefore: "aaa", headAfter: "aaa", filesNow: [], baseline: [] });
  assert.equal(stewardTurnDeath({ elapsedMs: 5_999, windowMs: 60_000, progress }).dead, false);
});

test("真负例：steward 写 notes/steward-merge.md 报 BLOCKED 也算产出（openspec/ 不能被排除）", () => {
  const progress = stewardProgressOf({
    headBefore: "aaa",
    headAfter: "aaa",
    filesNow: ["openspec/changes/x/notes/steward-merge.md"],
    baseline: [],
  });
  assert.equal(progress.progressed, true);
  assert.deepEqual(progress.fresh, ["openspec/changes/x/notes/steward-merge.md"]);
});

test("合并提交（HEAD 动了）算产出，哪怕一个文件都没改", () => {
  const progress = stewardProgressOf({ headBefore: "aaa", headAfter: "bbb", filesNow: [], baseline: [] });
  assert.equal(progress.progressed, true);
  assert.equal(progress.reason, "head_moved");
});

test("采集器脚手架不算产出（.facet-home 之类的自噪不能把死回合救活）", () => {
  assert.deepEqual(stewardFreshOutput({ filesNow: [".facet-home/x", "node_modules/y", ".e2e-store/z"], baseline: [] }), []);
});

test("重派次数装得进 per-turn deadline（装不下就只派 1 次，而不是被 race 截断）", () => {
  assert.equal(stewardAttemptsOf({ maxRedispatch: 1, turnDeadlineMs: 20 * 60 * 1000, windowMs: 6 * 60 * 1000 }), 2);
  assert.equal(stewardAttemptsOf({ maxRedispatch: 1, turnDeadlineMs: 8 * 60 * 1000, windowMs: 6 * 60 * 1000 }), 1);
  assert.equal(stewardAttemptsOf({ maxRedispatch: 0 }), 1);
  assert.equal(STEWARD_PROBE_DEFAULTS.zeroOutputMs, 6 * 60 * 1000);
});

test("盲区补丁：改一个开跑前就脏的文件（不改名不动 HEAD）也算产出", () => {
  const progress = stewardProgressOf({
    headBefore: "aaa",
    headAfter: "aaa",
    filesNow: ["dirty.txt"],
    baseline: ["dirty.txt"],
    newestMtimeMs: 2_000,
    sinceMs: 1_000,
  });
  assert.equal(progress.progressed, true);
  assert.equal(progress.reason, "file_touched");
  // 同一个文件，但 mtime 早于开跑：仍然零产出（不把旧脏当新动作）。
  const stale = stewardProgressOf({ headBefore: "aaa", headAfter: "aaa", filesNow: ["dirty.txt"], baseline: ["dirty.txt"], newestMtimeMs: 500, sinceMs: 1_000 });
  assert.equal(stale.progressed, false);
});

test("真跑采样：真 git 仓里写文件 → files 出现、mtime 前进", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "tide-sample-"));
  const git = (...a) => spawnSync("git", ["-C", repo, ...a], { encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "t@e.test");
  git("config", "user.name", "t");
  fs.writeFileSync(path.join(repo, "a.txt"), "one\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  const clean = mod.stewardOutputSample({ cwd: repo });
  assert.equal(clean.files.length, 0);
  assert.match(clean.head, /^[0-9a-f]{40}$/);
  const since = Date.now() - 1000;
  fs.writeFileSync(path.join(repo, "a.txt"), "two\n");
  const dirty = mod.stewardOutputSample({ cwd: repo });
  assert.deepEqual(dirty.files, ["a.txt"]);
  assert.ok(dirty.newestMtimeMs >= since, "mtime 必须是这次写入");
  const progress = stewardProgressOf({ headBefore: clean.head, headAfter: dirty.head, filesNow: dirty.files, baseline: ["a.txt"], sinceMs: since, newestMtimeMs: dirty.newestMtimeMs });
  assert.equal(progress.progressed, true);
  fs.rmSync(repo, { recursive: true, force: true });
});

// ── ② 探针在真进程上真的开火并真的杀 ──────────────────────────────────────────
test("真跑：零产出子进程在 N 毫秒内被判死且真的被杀掉", async () => {
  const t0 = Date.now();
  const r = await runWatchedTurn({
    command: process.execPath,
    args: ["-e", "process.stdout.write('pid='+process.pid+'\\n');setInterval(()=>{},1000)"],
    timeoutMs: 20_000,
    watch: { windowMs: 400, intervalMs: 60, headBefore: null, baseline: [], sample: () => ({ head: null, files: [] }) },
    killGraceMs: 200,
  });
  const elapsed = Date.now() - t0;
  assert.equal(r.killed?.reason, "steward_zero_output");
  assert.ok(elapsed < 10_000, `判死耗时 ${elapsed}ms 应远小于 20s 的硬超时`);
  const m = /pid=(\d+)/.exec(r.stdout ?? "");
  assert.ok(m, "子进程应回报 pid");
  const pid = Number(m[1]);
  // 真死了：signal 0 探测抛 ESRCH。
  assert.throws(() => process.kill(pid, 0), /ESRCH/);
});

test("真跑：有产出的回合不被杀，正常收尾", async () => {
  const r = await runWatchedTurn({
    command: process.execPath,
    args: ["-e", "setTimeout(()=>{process.stdout.write('done\\n')},600)"],
    timeoutMs: 20_000,
    watch: { windowMs: 300, intervalMs: 60, headBefore: "aaa", baseline: [], sample: () => ({ head: "bbb", files: [] }) },
  });
  assert.equal(r.killed, null);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /done/);
});

test("真跑：只写 notes 的回合也不被杀", async () => {
  const r = await runWatchedTurn({
    command: process.execPath,
    args: ["-e", "setTimeout(()=>{process.stdout.write('notes\\n')},600)"],
    timeoutMs: 20_000,
    watch: {
      windowMs: 300,
      intervalMs: 60,
      headBefore: "aaa",
      baseline: [],
      sample: () => ({ head: "aaa", files: ["openspec/changes/x/notes/steward-merge.md"] }),
    },
  });
  assert.equal(r.killed, null);
  assert.equal(r.code, 0);
});

test("硬超时仍然兜底（探针之外的第二道）", async () => {
  const r = await runWatchedTurn({
    command: process.execPath,
    args: ["-e", "setInterval(()=>{},1000)"],
    timeoutMs: 300,
    killGraceMs: 100,
  });
  assert.equal(r.killed?.reason, "timeout");
});

test("descendantPidsOf 递归收全孙子，不把根算进去", () => {
  const table = ["  10 1", "  11 10", "  12 10", "  13 11", "  20 1"].join("\n");
  assert.deepEqual(new Set(descendantPidsOf(10, table)), new Set([11, 12, 13]));
});

test("真跑：硬超时连 detached 孙进程一起收掉（模拟 ACP/vitest 孤儿）", async () => {
  const script = `
    const { spawn } = require('node:child_process');
    const g = spawn(process.execPath, ['-e', 'process.on("SIGTERM",()=>{});setInterval(()=>{},1000)'], { detached: true, stdio: 'ignore' });
    g.unref();
    process.stdout.write('grand=' + g.pid + '\\n');
    setInterval(()=>{}, 1000);
  `;
  const r = await runWatchedTurn({
    command: process.execPath,
    args: ["-e", script],
    timeoutMs: 500,
    killGraceMs: 250,
  });
  assert.equal(r.killed?.reason, "timeout");
  const m = /grand=(\d+)/.exec(r.stdout ?? "");
  assert.ok(m, "父进程应回报孙进程 pid");
  const grand = Number(m[1]);
  try {
    assert.throws(() => process.kill(grand, 0), /ESRCH/, "detached 孙进程必须随回合超时一起死");
  } finally {
    try { process.kill(grand, "SIGKILL"); } catch { /* already dead */ }
  }
});

// ── ③ prompt 压成单条 Bash 调用 ───────────────────────────────────────────────
test("一次 Bash 调用：生成的脚本是合法 shell（bash -n）", () => {
  const repo = "/tmp/o'brien tide repo";
  const script = stewardOneShotScript({
    change: "tide-steward-agent-execution",
    repo,
    worktree: "/tmp/wt one",
    branch: "tide/sae",
    openspecRoot: "openspec",
    mergeTaskId: "bl-tide-steward-agent-execution--merge",
    dbPath: "/tmp/tide db.sqlite",
  });
  assert.match(script, /STEWARD merge round/);
  assert.match(script, /merge --no-ff/);
  assert.match(script, /openspec validate "\$CH" --strict/);
  assert.match(script, /STEWARD_ALLOW_OWN_ROW/);
  const call = stewardOneShotCall(script);
  assert.ok(call.startsWith("bash -c '"), "调用必须是一条 bash -c");
  const parsed = spawnSync("bash", ["-n"], { input: script, encoding: "utf8" });
  assert.equal(parsed.status, 0, parsed.stderr);
});

test("单引号路径经 stewardOneShotCall 往返不变（不被 shell 吃掉）", () => {
  const repo = "/tmp/o'brien tide";
  const script = stewardOneShotScript({ change: "demo", repo, worktree: "/tmp/w t", branch: "b" });
  // 只取赋值段（前 6 行）+ 回显 $REPO：这是生成文本自己的引号往返，不跑合并。
  const head = `${script.split("\n").slice(0, 6).join("\n")}\nprintf '%s' "$REPO"`;
  const r = spawnSync("bash", ["-c", stewardOneShotCall(head)], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, repo);
  // 纯引号助手本身：一段带单引号的脚本原样执行。
  const tiny = `printf '%s' "a'b"`;
  const t = spawnSync("bash", ["-c", stewardOneShotCall(tiny)], { encoding: "utf8" });
  assert.equal(t.stdout, "a'b");
});

test("归档前写 notes、归档后 file 本卡行（顺序是这个回合的签名）", () => {
  const script = stewardOneShotScript({ change: "demo", mergeTaskId: "bl-demo--merge" });
  const notesAt = script.indexOf("notes/steward-merge.md");
  const archiveAt = script.indexOf("openspec archive");
  const reviewAt = script.indexOf("review-state");
  assert.ok(notesAt > 0 && archiveAt > notesAt, "notes 必须在 archive 之前写");
  assert.ok(reviewAt > archiveAt, "verdict 必须在合并之后 file");
});

// ── ④ 真 CLI：prompt 真的带上那条命令（verification-chain-reaches-the-judge）────
test("真跑 CLI --dry-run：merge 卡的 prompt 恰好一条 bash -c，implement 卡不带", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "tide-prompt-"));
  const changeDir = path.join(repo, "openspec", "changes", "demo");
  fs.mkdirSync(changeDir, { recursive: true });
  fs.writeFileSync(path.join(changeDir, "tasks.md"), "- [ ] 1.1 do it\n");
  fs.writeFileSync(path.join(changeDir, "tasks.yaml"), [
    "tasks:",
    '  - id: "1.1"',
    "    kind: implement",
    "    role: tide-implementer",
    "    change: demo",
    "    files:",
    "      - scripts/demo.mjs",
    "    acceptance:",
    "      - id: a1",
    "        kind: file-contains",
    "        target: scripts/demo.mjs",
    '        expect: "demo"',
    "    cls: codeable",
    "",
  ].join("\n"));
  const git = (...a) => spawnSync("git", ["-C", repo, ...a], { encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "tide@example.test");
  git("config", "user.name", "tide");
  git("add", "-A");
  git("commit", "-qm", "base");
  fs.writeFileSync(path.join(repo, "scripts-demo-placeholder"), "");
  const r = spawnSync(process.execPath, [
    path.join(REPO, "scripts/tide-run-backlog.mjs"),
    "--changes", "demo", "--dry-run", "--repo", repo, "--cwd", repo,
    "--db", path.join(repo, ".tide.db"),
  ], { encoding: "utf8", env: { ...process.env, TIDE_PLAN_DUMP: "1", TIDE_PLAN_PROMPT: "1" }, timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  const prompts = r.stdout.split("\n").filter((l) => l.startsWith("TIDE_PLAN ")).map((l) => JSON.parse(l.slice("TIDE_PLAN ".length)));
  // judge-synthesis（tide-plan-judge-synthesis 1.1）：implement-only 计划多一张
  // 合成判官卡（review-verify），所以是 1.1 + 合成判官 + merge 三张。
  assert.equal(prompts.length, 3, "1.1 + 合成判官 + merge 三张卡");
  const merge = prompts.find((p) => p.merge);
  const impl = prompts.find((p) => !p.merge);
  assert.ok(merge, "merge 卡的 prompt 必须出现");
  assert.equal((merge.prompt.match(/bash -c /g) ?? []).length, 1, "整轮只能有一条 bash -c");
  assert.match(merge.prompt, /Your ENTIRE turn is ONE Bash call/);
  assert.ok(!/Your fixed actions/.test(merge.prompt), "one-shot 模式不能退回多步骤清单");
  assert.ok(!/bash -c /.test(impl.prompt), "implement 卡不受影响");
  fs.rmSync(repo, { recursive: true, force: true });
});
