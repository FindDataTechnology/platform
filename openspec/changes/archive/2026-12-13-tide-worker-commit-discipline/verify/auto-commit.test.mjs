// tide-worker-commit-discipline — 裁决 A 的验收（tasks.md 1.2 verify）
// Run: node --test openspec/changes/tide-worker-commit-discipline/verify/auto-commit.test.mjs
//
// 红绿对照（证明这些断言真的在测「有没有交付提交」，不是恒绿）：
//   TIDE_AUTOCOMMIT=off node --test openspec/changes/tide-worker-commit-discipline/verify/auto-commit.test.mjs
//   → CLI 那条红（worktree 有白名单内的改动，但分支上没有 commit）。
//
// 三层证据，一层比一层真：
//   1. planDeliveryCommit（纯函数，无 IO）：白名单过滤先于提交 / 基线脏 /
//      脚手架 / 改名 / change 自己的目录。
//   2. commitDelivery（真 git 进程 + 真盘）：worker 只写文件不 commit → 交付
//      commit 只含白名单文件，越界文件仍留在 worktree。
//   3. 真 CLI（scripts/tide-run-backlog.mjs）：fake facet 演 b7 的 worker 形态
//      （改文件、不 commit）→ gate pass → 分支上出现 `tide(<taskId>): <change> 交付`。
//      只把「外部工具」打桩（facet / openspec / CI 判据），git 与 gate 全真跑。
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  commitDelivery,
  deliverySubject,
  parsePorcelainZ,
  planDeliveryCommit,
  shouldCommitDelivery,
} from "../../../../scripts/tide-run-backlog.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const SCRIPT = path.join(REPO, "scripts", "tide-run-backlog.mjs");

const gitOut = (cwd, args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

function mkRepo({ files = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tide-commit-"));
  const work = path.join(root, "repo");
  fs.mkdirSync(work, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: work });
  for (const [rel, body] of Object.entries(files)) {
    const full = path.join(work, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body);
  }
  execFileSync("git", ["-C", work, "add", "-A"], { stdio: "ignore" });
  execFileSync("git", ["-C", work, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base"], { stdio: "ignore" });
  return { root, work, base: gitOut(work, ["rev-parse", "HEAD"]) };
}

// ── 1. 纯规划：过滤先于提交 ────────────────────────────────────────────────
const WHITELIST = ["lib/allowed.js", "openspec/changes/demo/"];

test("白名单先于提交：越界文件绝不进 commit 计划，且逐条记原因", () => {
  const plan = planDeliveryCommit({
    dirty: ["lib/allowed.js", "lib/outside.js", "web/src/App.tsx"],
    baseline: [],
    whitelist: WHITELIST,
    changeId: "demo",
    taskId: "bl-demo",
  });
  assert.deepEqual(plan.files, ["lib/allowed.js"]);
  assert.deepEqual(plan.pathspec, ["lib/allowed.js"]);
  assert.deepEqual(
    plan.skipped.map((s) => `${s.file}:${s.why}`).sort(),
    ["lib/outside.js:outside_whitelist", "web/src/App.tsx:outside_whitelist"],
  );
});

test("基线脏（并行会话的在途改动）不算本卡交付——即便它在白名单里", () => {
  const plan = planDeliveryCommit({
    dirty: ["lib/allowed.js", "openspec/changes/demo/tasks.md"],
    baseline: new Set(["lib/allowed.js"]),
    whitelist: WHITELIST,
    changeId: "demo",
    taskId: "bl-demo",
  });
  assert.deepEqual(plan.files, ["openspec/changes/demo/tasks.md"]);
  assert.equal(plan.skipped[0].why, "pre_existing_dirt");
});

test("collector 自己的脚手架（.facet* / .e2e-store / node_modules）不进 commit", () => {
  const plan = planDeliveryCommit({
    dirty: [".facet-home/x.json", ".e2e-store-3100/db", "node_modules/pkg/a.js"],
    baseline: [],
    whitelist: ["./"], // 全树范围也不该把脚手架收进来
    changeId: "demo",
    taskId: "bl-demo",
  });
  assert.deepEqual(plan.files, []);
  assert.deepEqual(plan.skipped.map((s) => s.why), ["collector_scratch", "collector_scratch", "collector_scratch"]);
});

test("change 自己的目录（tasks.md 勾选面）恒在范围内", () => {
  const plan = planDeliveryCommit({
    dirty: ["openspec/changes/demo/tasks.md"],
    baseline: [],
    whitelist: ["lib/allowed.js"], // 卡片只声明了代码面
    changeId: "demo",
    taskId: "bl-demo",
  });
  assert.deepEqual(plan.files, ["openspec/changes/demo/tasks.md"]);
  assert.ok(plan.scope.includes("openspec/changes/demo/"));
});

test("改名：pathspec 带原路径（否则 commit 里留副本）；原路径越界就整条不动", () => {
  const inside = planDeliveryCommit({
    dirty: [{ file: "lib/allowed.js", orig: "lib/old-allowed.js", status: "R " }],
    baseline: [],
    whitelist: ["lib/allowed.js", "lib/old-allowed.js"],
    changeId: "demo",
    taskId: "bl-demo",
  });
  assert.deepEqual(inside.files, ["lib/allowed.js"]);
  assert.deepEqual(inside.pathspec, ["lib/allowed.js", "lib/old-allowed.js"]);

  const crossing = planDeliveryCommit({
    dirty: [{ file: "lib/allowed.js", orig: "secrets/key.txt", status: "R " }],
    baseline: [],
    whitelist: ["lib/allowed.js"],
    changeId: "demo",
    taskId: "bl-demo",
  });
  assert.deepEqual(crossing.files, []);
  assert.equal(crossing.skipped[0].why, "rename_from_outside_whitelist");
});

test("subject 带 taskId，可追溯到卡", () => {
  assert.equal(deliverySubject({ taskId: "bl-demo", changeId: "demo" }), "tide(bl-demo): demo 交付");
});

test("只有 pass / env_gated_pending(codeable 已验) 允许提交", () => {
  assert.equal(shouldCommitDelivery({ verdict: "pass" }), true);
  assert.equal(shouldCommitDelivery({ verdict: "env_gated_pending", codeableVerified: true }), true);
  assert.equal(shouldCommitDelivery({ verdict: "env_gated_pending", codeableVerified: false }), false);
  assert.equal(shouldCommitDelivery({ verdict: "block" }), false);
  assert.equal(shouldCommitDelivery({ verdict: "unknown" }), false);
  assert.equal(shouldCommitDelivery(null), false);
});

test("porcelain -z 解析：中文路径与改名都不丢", () => {
  const entries = parsePorcelainZ("?? 中文/文件.js\0R  lib/allowed.js\0lib/old.js\0");
  assert.deepEqual(entries, [
    { file: "中文/文件.js", orig: null, status: "??" },
    { file: "lib/allowed.js", orig: "lib/old.js", status: "R " },
  ]);
});

// ── 2. 真 git：worker 只写文件不 commit → collector 落白名单内的 commit ─────
test("真 git：越界文件不进 commit，白名单文件进 commit，worktree 不留脏", () => {
  const fx = mkRepo({ files: { "lib/allowed.js": "// v0\n", "lib/outside.js": "// v0\n" } });
  // worker 的形态：改两个文件，一个 commit 都不建。
  fs.writeFileSync(path.join(fx.work, "lib/allowed.js"), "// v1\n");
  fs.writeFileSync(path.join(fx.work, "lib/outside.js"), "// v1\n");

  const res = commitDelivery({
    cwd: fx.work,
    taskId: "bl-demo",
    changeId: "demo",
    whitelist: WHITELIST,
    baseline: [],
    gate: { verdict: "pass" },
  });

  assert.equal(res.committed, true, JSON.stringify(res));
  assert.equal(gitOut(fx.work, ["rev-parse", "--short", "HEAD"]), res.sha);
  assert.equal(gitOut(fx.work, ["log", "-1", "--pretty=%s"]), "tide(bl-demo): demo 交付");
  assert.equal(gitOut(fx.work, ["log", "-1", "--pretty=%an"]), "tide-collector", "不依赖本机 git 全局身份");
  assert.deepEqual(gitOut(fx.work, ["show", "--name-only", "--pretty=format:", "HEAD"]).split("\n").filter(Boolean).sort(), ["lib/allowed.js"]);
  // 越界文件「没有」被提交：它还在 worktree 里，且 HEAD 里还是 base 版本
  assert.match(gitOut(fx.work, ["status", "--porcelain=v1"]), /M lib\/outside\.js/);
  assert.equal(gitOut(fx.work, ["show", "HEAD:lib/outside.js"]), "// v0");
  assert.deepEqual(res.skipped.map((s) => s.why), ["outside_whitelist"]);
});

test("真 git：gate 未 pass → 一个 commit 都不建（失败/未判的交付不洗白）", () => {
  const fx = mkRepo({ files: { "lib/allowed.js": "// v0\n" } });
  fs.writeFileSync(path.join(fx.work, "lib/allowed.js"), "// v1\n");
  for (const gate of [{ verdict: "block" }, { verdict: "unknown" }, null]) {
    const res = commitDelivery({ cwd: fx.work, taskId: "bl-demo", changeId: "demo", whitelist: WHITELIST, baseline: [], gate });
    assert.equal(res.committed, false);
    assert.equal(res.reason, "gate_not_passed");
  }
  assert.equal(gitOut(fx.work, ["rev-parse", "HEAD"]), fx.base);
  assert.match(gitOut(fx.work, ["status", "--porcelain=v1"]), /M lib\/allowed\.js/);
});

test("真 git：worktree 干净 → 不建空 commit；只有越界改动 → 同样不建", () => {
  const clean = mkRepo({ files: { "lib/allowed.js": "// v0\n" } });
  const a = commitDelivery({ cwd: clean.work, taskId: "bl-demo", changeId: "demo", whitelist: WHITELIST, baseline: [], gate: { verdict: "pass" } });
  assert.deepEqual([a.committed, a.reason], [false, "nothing_whitelisted"]);
  assert.equal(gitOut(clean.work, ["rev-parse", "HEAD"]), clean.base);

  fs.writeFileSync(path.join(clean.work, "lib/outside.js"), "// 越界\n");
  const b = commitDelivery({ cwd: clean.work, taskId: "bl-demo", changeId: "demo", whitelist: WHITELIST, baseline: [], gate: { verdict: "pass" } });
  assert.deepEqual([b.committed, b.reason], [false, "nothing_whitelisted"]);
  assert.equal(gitOut(clean.work, ["rev-parse", "HEAD"]), clean.base);
  assert.equal(b.skipped[0].why, "outside_whitelist");
});

test("真 git：另一会话已 git add 的文件不被本卡顺手带走（只 commit 点名路径）", () => {
  const fx = mkRepo({ files: { "lib/allowed.js": "// v0\n", "lib/other.js": "// v0\n" } });
  fs.writeFileSync(path.join(fx.work, "lib/allowed.js"), "// 本卡的交付\n");
  // 并行会话的在途改动，且已经进了 index
  fs.writeFileSync(path.join(fx.work, "lib/other.js"), "// 别人的在途\n");
  execFileSync("git", ["-C", fx.work, "add", "lib/other.js"], { stdio: "ignore" });

  const res = commitDelivery({ cwd: fx.work, taskId: "bl-demo", changeId: "demo", whitelist: WHITELIST, baseline: [], gate: { verdict: "pass" } });
  assert.equal(res.committed, true, JSON.stringify(res));
  assert.deepEqual(gitOut(fx.work, ["show", "--name-only", "--pretty=format:", "HEAD"]).split("\n").filter(Boolean), ["lib/allowed.js"]);
  // 别人的暂存项原样留在 index 里（本卡没碰它）
  assert.match(gitOut(fx.work, ["status", "--porcelain=v1"]), /M  lib\/other\.js/);
  assert.equal(gitOut(fx.work, ["show", "HEAD:lib/other.js"]), "// v0");
});

test("真 git：detached HEAD → 不建 commit（不挂在分支上的提交等于没交付）", () => {
  const fx = mkRepo({ files: { "lib/allowed.js": "// v0\n" } });
  execFileSync("git", ["-C", fx.work, "checkout", "-q", "--detach"], { stdio: "ignore" });
  fs.writeFileSync(path.join(fx.work, "lib/allowed.js"), "// v1\n");
  const res = commitDelivery({ cwd: fx.work, taskId: "bl-demo", changeId: "demo", whitelist: WHITELIST, baseline: [], gate: { verdict: "pass" } });
  assert.deepEqual([res.committed, res.reason], [false, "detached_head"]);
  assert.equal(gitOut(fx.work, ["rev-parse", "HEAD"]), fx.base);
  assert.match(gitOut(fx.work, ["status", "--porcelain=v1"]), /M lib\/allowed\.js/);
});

// ── 3. 真 CLI：b7 的形态（改文件、不 commit）端到端 ────────────────────────
// fake facet：改 lib/allowed.js（白名单内）+ lib/outside.js（白名单外）+ 勾
// tasks.md，然后**不 commit**——2026-12-12 b7 的 worker 就是这样收的工。
const CHANGE = "demo-change";
const FAKE_FACET = `#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
const i = process.argv.indexOf("--work");
const work = i >= 0 ? process.argv[i + 1] : process.cwd();
mkdirSync(path.join(work, "lib"), { recursive: true });
writeFileSync(path.join(work, "lib", "allowed.js"), "export const ok = 1;\\n");
writeFileSync(path.join(work, "lib", "outside.js"), "export const nope = 1;\\n");
const tasks = path.join(work, "openspec", "changes", "${CHANGE}", "tasks.md");
try { writeFileSync(tasks, readFileSync(tasks, "utf8").replace("- [ ]", "- [x]")); } catch {}
console.log(JSON.stringify({ ok: true, text: "改了两个文件，没有 commit", stopReason: "end_turn", sessionId: "fake-" + process.pid }));
`;

function cliFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tide-commit-cli-"));
  const work = path.join(root, "repo");
  const changeDir = path.join(work, "openspec", "changes", CHANGE);
  fs.mkdirSync(changeDir, { recursive: true });
  fs.writeFileSync(path.join(changeDir, "proposal.md"), `# 提案：${CHANGE}\n\n## Why\n\nfixture\n`);
  // 唯一声明的改面：lib/allowed.js（列表项带 `/` 才算声明，见 whitelistFor）
  fs.writeFileSync(path.join(changeDir, "tasks.md"), `# 任务：${CHANGE}\n\n- [ ] 1.1 只允许改 lib/allowed.js\n`);
  fs.writeFileSync(path.join(work, "README.md"), "fixture\n");
  execFileSync("git", ["init", "-q"], { cwd: work });
  execFileSync("git", ["-C", work, "add", "-A"], { stdio: "ignore" });
  execFileSync("git", ["-C", work, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "base"], { stdio: "ignore" });
  const base = execFileSync("git", ["-C", work, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();

  // 外部工具打桩：facet（worker 本体）、openspec（strict 判据）、CI（判据文件）
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin, { recursive: true });
  const facet = path.join(bin, "fake-facet.mjs");
  fs.writeFileSync(facet, FAKE_FACET);
  const openspec = path.join(bin, "openspec");
  fs.writeFileSync(openspec, `#!/usr/bin/env node\nconsole.log(JSON.stringify({ items: [{ id: process.argv[3], valid: true }] }));\n`);
  fs.chmodSync(openspec, 0o755);
  const ci = path.join(root, "ci.json");
  fs.writeFileSync(ci, JSON.stringify({ status: "pass", runId: 1, url: "fixture://ci" }));
  const home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  return { root, work, base, bin, facet, ci, home, db: path.join(root, "tide.db") };
}

function runCli(fx) {
  const pathEnv = [fx.bin, path.dirname(process.execPath), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");
  return spawnSync(process.execPath, [
    SCRIPT,
    "--changes", CHANGE,
    "--repo", fx.work,
    "--cwd", fx.work,
    "--harness", "doubao",
    "--limit", "1",
    "--db", fx.db,
    "--allow-in-flight",
    // 本 fixture 判的是「交付有没有落成 commit」，角色包绑定不在判据里。
    "--no-role",
  ], {
    cwd: fx.work,
    encoding: "utf8",
    timeout: 180_000,
    env: {
      ...process.env,
      PATH: pathEnv,
      FACET_BIN: fx.facet,
      FACET_HOME: fx.home,
      // gate 全开（默认），CI 判据来自 verdict 文件，openspec 来自上面的 shim。
      GATE_WIRE_DISABLED: "",
      TIDE_CI_VERDICT_FILE: fx.ci,
      TIDE_CONVERGENCE_ROUNDS: "2",
      TIDE_SESSION_MAX_LIVE: "99",
      TIDE_SESSION_MAX_PER_HOUR: "999",
      // 红绿开关：设 off 时本测试必须变红（证明断言真的在测交付提交）。
      ...(process.env.TIDE_AUTOCOMMIT ? { TIDE_AUTOCOMMIT: process.env.TIDE_AUTOCOMMIT } : {}),
    },
  });
}

test("真 CLI：worker 改文件不 commit → gate pass 后分支上是白名单内的 commit", () => {
  const fx = cliFixture();
  // 开跑前：分支上只有 base（b7 的起点就是这个形态）。
  assert.equal(gitOut(fx.work, ["rev-parse", "HEAD"]), fx.base);
  const r = runCli(fx);
  const ctx = `\n--- stdout ---\n${r.stdout}\n--- stderr ---\n${r.stderr}`;

  assert.match(r.stdout, /✓ 交付提交/, ctx);
  assert.equal(r.status, 0, ctx);

  // 分支上多了一个 commit，subject 带 taskId（收编者据此追到卡）
  assert.equal(gitOut(fx.work, ["log", "-1", "--pretty=%s"]), `tide(bl-${CHANGE}): ${CHANGE} 交付`, ctx);
  assert.equal(gitOut(fx.work, ["rev-list", "--count", "HEAD"]), "2", ctx);
  // 这个 commit 只含白名单内的东西：代码 + change 自己的 tasks.md
  assert.deepEqual(
    gitOut(fx.work, ["show", "--name-only", "--pretty=format:", "HEAD"]).split("\n").filter(Boolean).sort(),
    ["lib/allowed.js", `openspec/changes/${CHANGE}/tasks.md`],
    ctx,
  );
  // 越界文件既不在 commit 里，也还在 worktree 里（显式记录，不是静默吞掉）
  assert.equal(gitOut(fx.work, ["status", "--porcelain=v1"]).includes("?? lib/outside.js"), true, ctx);
  assert.equal(r.stderr.includes("lib/outside.js(outside_whitelist)"), true, ctx);
});
