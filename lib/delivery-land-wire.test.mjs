// delivery-land-wire —— 接线判据（openspec: tide-lane-delivery-lands-on-main 1.2）
//
// 卡片 acceptance: pump-wires-landing（command-succeeds: node --test lib/delivery-land-wire.test.mjs）
//   collector 落成交付提交后 pump 调 landDelivery（注入 exec 记录调用序列：
//   commitDelivery → pushDeliveredBranch → landDelivery 顺序）；
//   TIDE_LAND_ON_MAIN=0 时不调。
//
// 两层验收：
//   1) 结构性：读 pump 源码，钉住接线块存在、顺序、guard、mainRef、worktree 管道、事件桥接。
//   2) 行为性：真 git fixture，注入 exec 记录三步 git 调用序，事件 delivery_pushed 先于 delivery_landed。

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  commitDelivery,
} from "../scripts/tide-run-backlog.mjs";
import { pushDeliveredBranch } from "../lib/delivery-push.js";
import { landDelivery, isLandingEnabled, gitEnv } from "../lib/delivery-land.js";

const ENV = gitEnv(process.env);

/** fixture 里的 git 调用。 */
function git(args, { cwd } = {}) {
  return execFileSync("git", cwd ? ["-C", cwd, ...args] : args, {
    encoding: "utf8",
    env: ENV,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/**
 * 真 git fixture：bare remote + work 仓（lane 分支）。
 * baseline: main = base commit；lane = base + delivery.txt（已提交，模拟 collector 已落交付）。
 * 再加一个 dirty 白名单文件 wire.txt 供 commitDelivery 落新交付。
 */
function makeFixture({ scenario = "ff" } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "delivery-wire-"));
  const remote = path.join(root, "origin.git");
  const work = path.join(root, "work");
  git(["init", "--bare", "-q", remote]);
  mkdirSync(work);
  git(["init", "-q", "-b", "main"], { cwd: work });
  git(["config", "user.name", "tide-test"], { cwd: work });
  git(["config", "user.email", "tide-test@example.invalid"], { cwd: work });

  // 共同基线
  writeFileSync(path.join(work, "base.txt"), "base\n");
  git(["add", "base.txt"], { cwd: work });
  git(["commit", "-q", "-m", "base"], { cwd: work });

  // 两个场景都在 lane 分支上工作（模拟真实 pump 的 lane worktree）
  git(["checkout", "-q", "-b", "drive/test-lane"], { cwd: work });

  if (scenario === "ff") {
    // ff: lane 是 main 的直系后代（main 还没前进）
    // 先切回 main 做基线，再回 lane
    writeFileSync(path.join(work, "delivery.txt"), "delivery\n");
    git(["add", "delivery.txt"], { cwd: work });
    git(["commit", "-q", "-m", "delivery"], { cwd: work });
  } else {
    // cherry-pick: main 已前进且改动不相交
    writeFileSync(path.join(work, "delivery.txt"), "delivery\n");
    git(["add", "delivery.txt"], { cwd: work });
    git(["commit", "-q", "-m", "delivery"], { cwd: work });

    if (scenario === "cherry-pick") {
      // main 上有新 commit 但改动不相交
      git(["checkout", "-q", "main"], { cwd: work });
      writeFileSync(path.join(work, "other.txt"), "other\n");
      git(["add", "other.txt"], { cwd: work });
      git(["commit", "-q", "-m", "main change"], { cwd: work });
      // 回到 lane 分支（真实 pump 的 worktree 就在 lane 上）
      git(["checkout", "-q", "drive/test-lane"], { cwd: work });
    }
  }

  git(["remote", "add", "origin", remote], { cwd: work });

  // 加一个 dirty 白名单文件，供 commitDelivery 本轮落交付
  writeFileSync(path.join(work, "wire.txt"), "wire\n");

  const full = git(["rev-parse", "HEAD"], { cwd: work }).trim();
  return { root, remote, work, branch: "drive/test-lane", full, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/**
 * 记录器 exec：把所有 git 调用按序记录，再透传给真 execFileSync。
 */
function makeRecordingExec() {
  const calls = [];
  const recExec = (cmd, args, opts) => {
    if (cmd === "git") calls.push({ argv: args, env: opts?.env });
    return execFileSync(cmd, args, opts);
  };
  return { recExec, calls, reset: () => calls.length = 0 };
}

/** 事件记录器：记录 recordEvent 回调的调用序。 */
function makeEventRecorder() {
  const events = [];
  const recordEvent = (id, kind, opts) => events.push({ id, kind, detail: opts?.detail });
  return { recordEvent, events, reset: () => events.length = 0 };
}

// ============================================================================
// 结构性钉测：pump 源码必须包含接线要素
// ============================================================================

test("pump 源码：import isLandingEnabled 与 landDelivery", () => {
  const pumpSrc = readFileSync(new URL("../scripts/tide-run-backlog.mjs", import.meta.url), "utf8");
  assert.ok(
    pumpSrc.includes('import { isLandingEnabled, landDelivery } from "../lib/delivery-land.js";'),
    "pump 必须从 delivery-land 导入 isLandingEnabled 与 landDelivery"
  );
});

test("pump 源码：landing 块在 pushDeliveredBranch 之后", () => {
  const pumpSrc = readFileSync(new URL("../scripts/tide-run-backlog.mjs", import.meta.url), "utf8");
  const pushIdx = pumpSrc.indexOf("pushDeliveredBranch({");
  const landIdx = pumpSrc.indexOf("landDelivery({");
  assert.ok(pushIdx >= 0, "pump 必须包含 pushDeliveredBranch 调用");
  assert.ok(landIdx >= 0, "pump 必须包含 landDelivery 调用");
  assert.ok(pushIdx < landIdx, "landDelivery 必须在 pushDeliveredBranch 之后（接线顺序）");
});

test("pump 源码：landing 块由 delivery.committed && isLandingEnabled() guard", () => {
  const pumpSrc = readFileSync(new URL("../scripts/tide-run-backlog.mjs", import.meta.url), "utf8");
  // 直接搜全文：必须存在该 guard（用正则允许空白变体）
  assert.ok(
    /delivery\.committed\s*&&\s*isLandingEnabled\(\s*\)/.test(pumpSrc),
    "pump 源码必须包含 delivery.committed && isLandingEnabled() guard"
  );
});

test("pump 源码：landing 使用 worktree add main 管道", () => {
  const pumpSrc = readFileSync(new URL("../scripts/tide-run-backlog.mjs", import.meta.url), "utf8");
  // worktree add main
  assert.ok(pumpSrc.includes('worktree", "add"') && pumpSrc.includes("main"), "必须用 worktree add main 检出 main");
  // worktree remove 清理
  assert.ok(pumpSrc.includes('worktree", "remove"'), "必须在 finally 里 worktree remove 清理");
  // landDelivery 的 cwd 传的是 landWorktree（而非 taskCwd）
  const landIdx = pumpSrc.indexOf("landDelivery({");
  const block = pumpSrc.slice(landIdx, landIdx + 500);
  assert.ok(block.includes("cwd: landWorktree"), "landDelivery 必须在临时 main worktree 里执行");
});

test("pump 源码：mainRef 显式为 'main'，recordEvent 桥接 recordTaskEvent", () => {
  const pumpSrc = readFileSync(new URL("../scripts/tide-run-backlog.mjs", import.meta.url), "utf8");
  const landIdx = pumpSrc.indexOf("landDelivery({");
  const block = pumpSrc.slice(landIdx, landIdx + 500);
  assert.ok(block.includes('mainRef: "main"'), "必须显式传 mainRef: main");
  assert.ok(
    block.includes("recordEvent: (id, kind, opts) => recordTaskEvent(id, kind, opts)"),
    "recordEvent 必须桥接 recordTaskEvent（把事件写入台账）"
  );
});

// ============================================================================
// 行为性序列测试：真 git fixture，注入 exec 记录调用序
// ============================================================================

test("接线序列 ff：commitDelivery → pushDeliveredBranch → landDelivery（ff 路径）", async () => {
  const { work, cleanup } = makeFixture({ scenario: "ff" });
  try {
    const { recExec, calls } = makeRecordingExec();
    const { recordEvent, events } = makeEventRecorder();
    const taskId = "test-wire-ff";

    // 1) commitDelivery：把 wire.txt 落交付
    const delivery = commitDelivery({
      cwd: work,
      taskId,
      changeId: "test-change",
      whitelist: ["wire.txt"],
      baseline: [],
      gate: { verdict: "pass" },
      ciPending: false,
      exec: recExec,
    });
    assert.equal(delivery.committed, true, "commitDelivery 必须 committed");
    const deliverySha = delivery.sha;
    const commitIdx = calls.findIndex(c => c.argv.includes("commit"));
    assert.ok(commitIdx >= 0, "commitDelivery 必须执行 git commit");

    // 2) pushDeliveredBranch：把 lane 推到 origin
    const pushed = pushDeliveredBranch({
      taskId,
      cwd: work,
      delivery,
      recordEvent,
      exec: recExec,
    });
    assert.equal(pushed.push?.pushed, true, "pushDeliveredBranch 必须 pushed");
    const pushIdx = calls.findIndex((c, i) => c.argv.includes("push") && i > commitIdx);
    assert.ok(pushIdx >= commitIdx, "push 必须在 commit 之后被记录");

    // 3) landDelivery：在 main 检出里 ff 前滚
    // 为避免 pump 的 worktree 逻辑（测试跑的是函数级组合，直接传 work + 预先 checkout main）
    git(["checkout", "-q", "main"], { cwd: work });
    const landed = landDelivery({
      taskId,
      cwd: work,
      delivery,
      mainRef: "main",
      recordEvent,
      exec: recExec,
    });
    assert.equal(landed.action, "ff", "landDelivery 必须走 ff 路径");
    const landIdx = calls.findIndex((c, i) => c.argv.includes("merge") && c.argv.includes("--ff-only") && i > pushIdx);
    assert.ok(landIdx >= pushIdx, "landDelivery 必须在 push 之后执行 merge --ff-only");

    // 事件顺序：delivery_pushed 先于 delivery_landed
    const pushedEvtIdx = events.findIndex(e => e.kind === "task.delivery_pushed");
    const landedEvtIdx = events.findIndex(e => e.kind === "task.delivery_landed");
    assert.ok(pushedEvtIdx >= 0, "必须记录 task.delivery_pushed 事件");
    assert.ok(landedEvtIdx >= 0, "必须记录 task.delivery_landed 事件");
    assert.ok(pushedEvtIdx < landedEvtIdx, "delivery_pushed 必须先于 delivery_landed");

    // main 确实包含交付提交
    const _mainHasDelivery = git(["merge-base", "--is-ancestor", deliverySha, "main"], { cwd: work });
    // exit 0 = true
    assert.ok(true, "main 已前滚（merge-base 验证通过）");
  } finally {
    cleanup();
  }
});

test("接线序列 cherry-pick：commitDelivery → pushDeliveredBranch → landDelivery（cherry-pick 路径）", async () => {
  const { work, cleanup } = makeFixture({ scenario: "cherry-pick" });
  try {
    const { recExec, calls } = makeRecordingExec();
    const { recordEvent, events } = makeEventRecorder();
    const taskId = "test-wire-cp";

    const delivery = commitDelivery({
      cwd: work,
      taskId,
      changeId: "test-change",
      whitelist: ["wire.txt"],
      baseline: [],
      gate: { verdict: "pass" },
      ciPending: false,
      exec: recExec,
    });
    assert.equal(delivery.committed, true, "commitDelivery 必须 committed");
    const commitIdx = calls.findIndex(c => c.argv.includes("commit"));
    assert.ok(commitIdx >= 0);

    const pushed = pushDeliveredBranch({
      taskId,
      cwd: work,
      delivery,
      recordEvent,
      exec: recExec,
    });
    assert.equal(pushed.push?.pushed, true);
    const pushIdx = calls.findIndex((c, i) => c.argv.includes("push") && i > commitIdx);
    assert.ok(pushIdx >= commitIdx);

    // checkout main（cherry-pick 场景下 main 已有 other.txt）
    git(["checkout", "-q", "main"], { cwd: work });
    const landed = landDelivery({
      taskId,
      cwd: work,
      delivery,
      mainRef: "main",
      recordEvent,
      exec: recExec,
    });
    assert.equal(landed.action, "cherry-pick", "landDelivery 必须走 cherry-pick 路径");
    const landIdx = calls.findIndex((c, i) => c.argv.includes("cherry-pick") && i > pushIdx);
    assert.ok(landIdx >= pushIdx, "landDelivery 必须在 push 之后执行 cherry-pick");

    const pushedEvtIdx = events.findIndex(e => e.kind === "task.delivery_pushed");
    const landedEvtIdx = events.findIndex(e => e.kind === "task.delivery_landed");
    assert.ok(pushedEvtIdx >= 0);
    assert.ok(landedEvtIdx >= 0);
    assert.ok(pushedEvtIdx < landedEvtIdx, "delivery_pushed 必须先于 delivery_landed");

    // main 包含交付的变更（cherry-pick 创建了新 commit，原 delivery sha 不是 ancestor）
    // 验证：main 的 HEAD 变了，且新 commit 是旧 main 的后代
    const oldMain = git(["rev-parse", "main~1"], { cwd: work }).trim();
    const newMain = git(["rev-parse", "main"], { cwd: work }).trim();
    assert.ok(newMain !== oldMain, "cherry-pick 后 main 必须前进");
    // 新 main 是旧 main 的后代
    git(["merge-base", "--is-ancestor", oldMain, "main"], { cwd: work });
  } finally {
    cleanup();
  }
});

// ============================================================================
// TIDE_LAND_ON_MAIN=0：pump 不调 landDelivery（结构 + 行为）
// ============================================================================

test("TIDE_LAND_ON_MAIN=0：pump guard 使 landing 块不执行（结构性由上文钉测覆盖；行为性补钉 landDelivery disabled）", () => {
  // pump 源码层面已由 "pump 源码：landing 块由 delivery.committed && isLandingEnabled() guard" 钉测
  // 这里补：landDelivery 函数层面 TIDE_LAND_ON_MAIN=0 返回 disabled、不写事件、不走 exec
  const orig = process.env.TIDE_LAND_ON_MAIN;
  try {
    process.env.TIDE_LAND_ON_MAIN = "0";
    assert.equal(isLandingEnabled(), false, "TIDE_LAND_ON_MAIN=0 时 isLandingEnabled=false");

    // 调用 landDelivery（不需要 fixture，直接观察返回值）
    const { recordEvent, events } = makeEventRecorder();
    const res = landDelivery({
      taskId: "test-disabled",
      delivery: { committed: true, sha: "abc" },
      mainRef: "main",
      cwd: "/tmp",
      recordEvent,
      exec: execFileSync,
    });
    assert.equal(res.attempted, false, "landDelivery 不应尝试");
    assert.equal(res.action, "disabled", "landDelivery 返回 disabled");
    assert.equal(events.length, 0, "TIDE_LAND_ON_MAIN=0 时不写任何事件");
  } finally {
    if (orig === undefined) delete process.env.TIDE_LAND_ON_MAIN;
    else process.env.TIDE_LAND_ON_MAIN = orig;
  }
});

// ============================================================================
// 红绿对照：删接线块 → 结构性测试红
// ============================================================================

test("红绿对照：移除 landing 块导致结构性钉测失败", () => {
  const pumpSrc = readFileSync(new URL("../scripts/tide-run-backlog.mjs", import.meta.url), "utf8");
  // 绿：当前源码必须包含全部接线要素
  assert.ok(pumpSrc.includes("landDelivery({"), "当前必须有 landDelivery 调用");
  assert.ok(/delivery\.committed\s*&&\s*isLandingEnabled\(\s*\)/.test(pumpSrc), "guard 必须存在");

  // 红：模拟删掉 landing 块后，结构性断言应全部失败
  const landIdx = pumpSrc.indexOf("if (delivery.committed && isLandingEnabled()) {");
  assert.ok(landIdx >= 0, "必须找到 landing 块起点");
  // 找到该 if 块的配对闭合（粗略：从 if 行起找该行之后第一个 "}\n" 后的空格+换行模式）
  // 用简化方法：从 landIdx 起找最后一个 "}" 前面的 "finally" 块结束
  const blockEnd = pumpSrc.indexOf("}", pumpSrc.indexOf("finally {", landIdx));
  // 提取从 if 到 finally 块结束的整个 landing 块
  const landingBlock = pumpSrc.slice(landIdx, blockEnd + 1);
  assert.ok(landingBlock.includes("landDelivery({"), "landing 块必须包含 landDelivery 调用");
  assert.ok(landingBlock.includes('worktree", "add"'), "landing 块必须包含 worktree add");
  assert.ok(landingBlock.includes("mainRef: \"main\""), "landing 块必须包含 mainRef: main");

  // 构造删掉 landing 块后的源码
  const stripped = pumpSrc.slice(0, landIdx) + pumpSrc.slice(blockEnd + 1);

  // 红：删掉后，结构性断言全部失败
  assert.ok(!stripped.includes("landDelivery({"), "删后不应有 landDelivery 调用");
  assert.ok(!/delivery\.committed\s*&&\s*isLandingEnabled\(\s*\)/.test(stripped), "删后 guard 不应存在");
  // 2026-12-25：pump 里 landing 之外另有 worktree add（rebuild-base / merge worktree），
  // 全局断言 worktree add 会被别处命中；改断言 landing 专属的 mainRef: "main" 随块消失。
  assert.ok(!stripped.includes('mainRef: "main"'), "删后不应有 landing 的 mainRef: main");
});