// tide-landing-truthful —— 前滚不争 main 分支（openspec: tide-landing-truthful 1.1）
//
// 卡片 acceptance: landing-under-deploy-main（node --test scripts/test-tide-landing-truthful.mjs）
//   A1 正例：临时仓里另有一棵 worktree 占着 main 分支时，泵的 landing 仍把交付提交
//            落进 gitee main，并写 task.delivery_landed；日志无 already used by worktree
//   红对照：同一夹具里旧写法 `worktree add <path> main` 必败（already used by worktree）
//   补充：cherry-pick 场景、TIDE_LAND_ON_MAIN=0 语义、失败具名事件、无 12×5s 空等
//
// Run: node --test scripts/test-tide-landing-truthful.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { accessSync, constants, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { landTaskDelivery } from "./tide-run-backlog.mjs";
import { DELIVERY_LAND_EVENT, gitEnv } from "../lib/delivery-land.js";

// 验收命令在这些 shell 里跑时 PATH 可能不含 git（如 doubao sandbox 的
// connector/override PATH：node 在、/opt/homebrew/bin 不在）。git 必须显式
// 解析，并把它的目录挂回 PATH——landTaskDelivery 内部仍按 "git" 调用。
function resolveGit() {
  const candidates = [
    process.env.TIDE_GIT_BIN,
    ...String(process.env.PATH ?? "").split(path.delimiter).filter(Boolean).map((d) => path.join(d, "git")),
    "/opt/homebrew/bin/git",
    "/usr/local/bin/git",
    "/usr/bin/git",
    "/bin/git",
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch { /* try next */ }
  }
  return "git";
}

const GIT_BIN = resolveGit();
const GIT_DIR = path.dirname(GIT_BIN);
const pathParts = String(process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
if (GIT_DIR && GIT_DIR !== "." && !pathParts.includes(GIT_DIR)) {
  process.env.PATH = [GIT_DIR, ...pathParts].join(path.delimiter);
}

const ENV = gitEnv(process.env);

function git(args, cwd) {
  return execFileSync(GIT_BIN, cwd ? ["-C", cwd, ...args] : args, {
    encoding: "utf8",
    env: ENV,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function gitRaw(args, cwd) {
  return execFileSync(GIT_BIN, cwd ? ["-C", cwd, ...args] : args, {
    encoding: "utf8",
    env: ENV,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/**
 * 真 git fixture：
 *   - gitee.git（bare）作为远端，refs/heads/main 是 gitee main 真源；
 *   - repo 检出 lane 分支并带一个交付提交（delivery.txt）；
 *   - deploy 这棵 worktree 以 [main] 检出（复刻 ~/finddata/paas-tide 占着 main）；
 *   - scenario=cherry-pick 时 gitee/main 先前进一个不相交提交（other.txt）。
 */
function makeFixture({ scenario = "ff" } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "landing-truthful-"));
  const remote = path.join(root, "gitee.git");
  const repo = path.join(root, "repo");
  const deploy = path.join(root, "deploy");
  git(["init", "--bare", "-q", remote]);
  mkdirSync(repo);
  git(["init", "-q", "-b", "main"], repo);
  git(["config", "user.name", "tide-test"], repo);
  git(["config", "user.email", "tide-test@example.invalid"], repo);

  writeFileSync(path.join(repo, "base.txt"), "base\n");
  git(["add", "base.txt"], repo);
  git(["commit", "-q", "-m", "base"], repo);

  git(["remote", "add", "gitee", remote], repo);
  git(["push", "-q", "gitee", "main:refs/heads/main"], repo);

  git(["checkout", "-q", "-b", "drive/test-lane"], repo);
  writeFileSync(path.join(repo, "delivery.txt"), "delivery\n");
  git(["add", "delivery.txt"], repo);
  git(["commit", "-q", "-m", "delivery"], repo);
  const deliverySha = git(["rev-parse", "HEAD"], repo);

  if (scenario === "cherry-pick") {
    git(["checkout", "-q", "main"], repo);
    writeFileSync(path.join(repo, "other.txt"), "other\n");
    git(["add", "other.txt"], repo);
    git(["commit", "-q", "-m", "main advance"], repo);
    git(["push", "-q", "gitee", "main:refs/heads/main"], repo);
    git(["checkout", "-q", "drive/test-lane"], repo);
  }

  // 部署树以 [main] 检出——旧写法 worktree add <path> main 在这一步之后必败。
  git(["worktree", "add", "-q", deploy, "main"], repo);
  const mainBefore = git(["rev-parse", "main"], repo);
  const giteeMainBefore = git(["rev-parse", "gitee/main"], repo);
  const remoteMainBefore = git(["--git-dir", remote, "rev-parse", "refs/heads/main"]);

  return {
    root,
    remote,
    repo,
    deploy,
    deliverySha,
    mainBefore,
    giteeMainBefore,
    remoteMainBefore,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** 跑一次泵的 landing 入口，捕获事件与日志。 */
async function runLanding(fx, overrides = {}) {
  const events = [];
  const logs = [];
  const origLog = console.log;
  const origErr = console.error;
  console.log = (...a) => logs.push(a.join(" "));
  console.error = (...a) => logs.push(a.join(" "));
  try {
    const res = await landTaskDelivery({
      taskId: "bl-test-landing--1.1",
      taskCwd: fx.repo,
      delivery: { committed: true, sha: fx.deliverySha },
      recordTaskEvent: (id, kind, opts) => events.push({ id, kind, detail: opts?.detail }),
      worktreeDir: fx.root,
      ...overrides,
    });
    return { res, events, logs };
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
}

// ============================================================================
// A1 正例：部署树占着 main，landing 仍成功落 main
// ============================================================================

test("A1：部署树以 [main] 检出时，前滚仍成功把交付落进 gitee main 并写 task.delivery_landed", async () => {
  const fx = makeFixture({ scenario: "ff" });
  try {
    const { res, events, logs } = await runLanding(fx);

    assert.equal(res.attempted, true, "landing 必须真的跑起来");
    assert.equal(res.action, "ff", "交付是 gitee/main 的直系后代 → ff");
    assert.equal(res.event, DELIVERY_LAND_EVENT.landed);
    assert.ok(res.mainSha, "必须返回 main 上的新 sha");

    // 判事的那一环：交付提交真的进了远端 main（gitee bare 的 refs/heads/main）
    const remoteMain = git(["--git-dir", fx.remote, "rev-parse", "refs/heads/main"]);
    assert.notEqual(remoteMain, fx.remoteMainBefore, "远端 main 必须前进");
    git(["--git-dir", fx.remote, "merge-base", "--is-ancestor", fx.deliverySha, "refs/heads/main"]);
    assert.equal(git(["rev-parse", "gitee/main"], fx.repo), remoteMain, "本地 gitee/main 追踪 ref 必须同步");

    // 事件：成功写 task.delivery_landed（laneSha + mainSha）
    assert.equal(events.length, 1, "成功只写一条落地事件");
    assert.equal(events[0].kind, "task.delivery_landed");
    assert.equal(events[0].detail.laneSha, fx.deliverySha);
    assert.equal(events[0].detail.mainSha, res.mainSha);
    assert.equal(events[0].detail.via, "ff");

    // 日志不再出现旧失败形态
    const joined = logs.join("\n");
    assert.ok(!joined.includes("already used by worktree"), "日志不得出现 already used by worktree");
    assert.ok(!joined.includes("交付前滚步骤异常"), "日志不得出现旧异常行");

    // 不占 main 分支 / 不弄脏部署树：本地 main 留在原地，部署树工作区干净
    assert.equal(git(["rev-parse", "main"], fx.repo), fx.mainBefore, "本地 main 不被改写（部署树占着它）");
    assert.equal(gitRaw(["status", "--porcelain"], fx.deploy), "", "部署树工作区必须保持干净");

    // 清理：.land-* 临时 worktree 不残留
    assert.deepEqual(readdirSync(fx.root).filter((n) => n.startsWith(".land-")), [], "不得残留 .land-* worktree 目录");
    assert.ok(!git(["worktree", "list"], fx.repo).includes(".land-"), "worktree 列表不得残留 .land-*");
  } finally {
    fx.cleanup();
  }
});

test("A1（cherry-pick）：main 已前进且改动不相交时，detached 落地后 cherry-pick 推回 gitee main", async () => {
  const fx = makeFixture({ scenario: "cherry-pick" });
  try {
    const { res, events, logs } = await runLanding(fx);

    assert.equal(res.attempted, true);
    assert.equal(res.action, "cherry-pick");
    assert.equal(res.event, DELIVERY_LAND_EVENT.landed);

    // 远端 main 前进，且新 main 含交付文件与 gitee main 原有的前进提交
    const remoteMain = git(["--git-dir", fx.remote, "rev-parse", "refs/heads/main"]);
    assert.notEqual(remoteMain, fx.remoteMainBefore);
    assert.equal(gitRaw(["--git-dir", fx.remote, "show", "refs/heads/main:delivery.txt"]), "delivery\n");
    assert.equal(gitRaw(["--git-dir", fx.remote, "show", "refs/heads/main:other.txt"]), "other\n");
    assert.equal(git(["rev-parse", "gitee/main"], fx.repo), remoteMain);

    assert.equal(events.length, 1);
    assert.equal(events[0].kind, "task.delivery_landed");
    assert.equal(events[0].detail.via, "cherry-pick");
    assert.ok(!logs.join("\n").includes("already used by worktree"));
  } finally {
    fx.cleanup();
  }
});

// ============================================================================
// 红对照：旧写法在同一夹具上必败
// ============================================================================

test("红对照：同一夹具里旧写法 `worktree add <path> main` 被 git 拒绝（already used by worktree）", () => {
  const fx = makeFixture({ scenario: "ff" });
  try {
    const legacyPath = path.join(fx.root, ".land-legacy");
    assert.throws(
      () => gitRaw(["worktree", "add", "-q", legacyPath, "main"], fx.repo),
      (err) => /already used by worktree/.test(String(err?.stderr ?? err?.message ?? "")),
      "部署树占着 main 时旧写法必须失败（这就是夹具触发的真实缺陷）"
    );

    // 旧写法失败 → 没有任何东西推进 main：远端 main 仍停在前滚前
    assert.equal(git(["--git-dir", fx.remote, "rev-parse", "refs/heads/main"]), fx.remoteMainBefore);
  } finally {
    fx.cleanup();
  }
});

test("pump 源码：landing 走 --detach 且不再有 12×5s sleep 空等", () => {
  const src = readFileSync(new URL("./tide-run-backlog.mjs", import.meta.url), "utf8");
  assert.ok(src.includes('"worktree", "add", "--detach"'), "landing 必须用 worktree add --detach 借提交");
  assert.ok(!src.includes('execFileSync("sleep"'), "landing 不得再 sleep 轮询空等");
  assert.ok(!/for \(let attempt = 0; attempt < 12/.test(src), "landing 不得保留 12 次重试循环");
});

// ============================================================================
// 补充：关闭开关 / 失败具名事件
// ============================================================================

test("TIDE_LAND_ON_MAIN=0：landing 整段不执行，不建 worktree、不写事件、不动 main", async () => {
  const fx = makeFixture({ scenario: "ff" });
  const orig = process.env.TIDE_LAND_ON_MAIN;
  try {
    process.env.TIDE_LAND_ON_MAIN = "0";
    const { res, events } = await runLanding(fx);
    assert.equal(res.attempted, false);
    assert.equal(res.action, "disabled");
    assert.equal(events.length, 0, "关闭 landing 时不写任何事件");
    assert.equal(git(["--git-dir", fx.remote, "rev-parse", "refs/heads/main"]), fx.remoteMainBefore);
    assert.deepEqual(readdirSync(fx.root).filter((n) => n.startsWith(".land-")), []);
  } finally {
    if (orig === undefined) delete process.env.TIDE_LAND_ON_MAIN;
    else process.env.TIDE_LAND_ON_MAIN = orig;
    fx.cleanup();
  }
});

test("landing 开跑失败：写具名事件 task.delivery_land_failed，不空等重试", async () => {
  const fx = makeFixture({ scenario: "ff" });
  try {
    const started = Date.now();
    const { res, events } = await runLanding(fx, { baseRef: "refs/heads/no-such-base-ref" });
    const elapsed = Date.now() - started;

    assert.equal(res.attempted, true);
    assert.equal(res.action, "failed");
    assert.equal(res.reason, "worktree_add_failed");
    assert.equal(res.event, "task.delivery_land_failed");
    assert.equal(events.length, 1);
    assert.equal(events[0].kind, "task.delivery_land_failed");
    assert.equal(events[0].detail.reason, "worktree_add_failed");
    assert.ok(elapsed < 10_000, `失败必须立即返回，不得空等 60s（实测 ${elapsed}ms）`);
    assert.equal(git(["--git-dir", fx.remote, "rev-parse", "refs/heads/main"]), fx.remoteMainBefore);
  } finally {
    fx.cleanup();
  }
});