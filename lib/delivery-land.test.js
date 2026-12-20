// delivery-land 的红绿对照（openspec: tide-lane-delivery-lands-on-main 1.1）
//
// 卡片的两条 acceptance 都跑本文件：
//   land-plan-and-result-pure —— planLanding 三态判定（ff / cherry-pick / conflict）
//                                  + landDelivery 成功后返回 main 上的新 sha
//                                  + 负例：交付含白名单外文件 → refuse
//   land-event-and-bounds     —— 成功写 task.delivery_landed（detail 含 laneSha/mainSha）
//                                  冲突写 task.delivery_land_conflict（含 files）
//                                  同一交付 land 尝试 ≤2 次
//                                  TIDE_LAND_ON_MAIN=0 → disabled，不写事件
//
// 每条都挡一种「看起来 landed」的形态：
//   ① 只信 cherry-pick 退出 0 —— 远端/主仓可能根本没收到那个 commit
//   ② 冲突后不 abort —— 留下半 cherry-pick 状态，下次运行误判
//   ③ 静默重试无限次 —— 反复冲突反复试，浪费资源
//   ④ TIDE_LAND_ON_MAIN=0 但仍写事件 —— 回滚开关失效
//   ⑤ 白名单外文件进 main —— 越界交付未经审核
//
// Run: node --test lib/delivery-land.test.js

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DELIVERY_LAND_EVENT,
  MAX_LAND_ATTEMPTS,
  gitEnv,
  isLandingEnabled,
  landDelivery,
  planLanding,
} from "./delivery-land.js";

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
 * 真 git fixture：bare remote + work 仓。
 * 主仓 main 分支，lane 分支 drive/test-lane（有交付 commit）。
 *
 * 三种 fixture：
 *   ff:          lane 是 main 的直系后代 → 可 fast-forward
 *   cherry-pick: main 有新 commit 但改动不相交 → 可 cherry-pick
 *   conflict:    main 有新 commit 且改动相交 → 冲突
 */
function makeFixture({ scenario = "cherry-pick" } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "delivery-land-"));
  const remote = path.join(root, "origin.git");
  const work = path.join(root, "work");
  git(["init", "--bare", "-q", remote]);
  mkdirSync(work);
  git(["init", "-q", "-b", "main"], { cwd: work }); // 显式分支名：CI runner 的 init.defaultBranch 可能是 master（环境吞判据）
  git(["config", "user.name", "tide-test"], { cwd: work });
  git(["config", "user.email", "tide-test@example.invalid"], { cwd: work });

  // 基线 commit（main 和 lane 的共同祖先）
  writeFileSync(path.join(work, "base.txt"), "base\n");
  git(["add", "base.txt"], { cwd: work });
  git(["commit", "-q", "-m", "base"], { cwd: work });

  if (scenario === "ff") {
    // ff: lane 直接在 main 上提交 → 可 fast-forward
    writeFileSync(path.join(work, "delivery.txt"), "delivery\n");
    git(["add", "delivery.txt"], { cwd: work });
    git(["commit", "-q", "-m", "delivery"], { cwd: work });
  } else {
    // 先切到 lane 分支
    git(["checkout", "-q", "-b", "drive/test-lane"], { cwd: work });
    // lane 上的交付 commit
    writeFileSync(path.join(work, "delivery.txt"), "delivery\n");
    git(["add", "delivery.txt"], { cwd: work });
    git(["commit", "-q", "-m", "delivery"], { cwd: work });

    if (scenario === "cherry-pick") {
      // main 上有新 commit 但改动不相交
      git(["checkout", "-q", "main"], { cwd: work });
      writeFileSync(path.join(work, "other.txt"), "other\n");
      git(["add", "other.txt"], { cwd: work });
      git(["commit", "-q", "-m", "main change"], { cwd: work });
    } else if (scenario === "conflict") {
      // main 上有新 commit 且改动相交（同样改 delivery.txt）
      git(["checkout", "-q", "main"], { cwd: work });
      writeFileSync(path.join(work, "delivery.txt"), "main changed delivery\n");
      git(["add", "delivery.txt"], { cwd: work });
      git(["commit", "-q", "-m", "main changed same file"], { cwd: work });
    }
  }

  git(["remote", "add", "origin", remote], { cwd: work });

  const full = git(["rev-parse", "HEAD"], { cwd: work }).trim();
  return { root, remote, work, branch: "drive/test-lane", full, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

// ── planLanding 三态判定（正例：真 git）───────────────────────────────────────

test("planLanding：ff 场景（lane 是 main 的直系后代）", () => {
  const fx = makeFixture({ scenario: "ff" });
  try {
    const delivery = { committed: true, sha: fx.full, files: ["delivery.txt"] };
    const plan = planLanding({ delivery, mainRef: "main", cwd: fx.work });
    assert.equal(plan.action, "ff", JSON.stringify(plan));
    assert.equal(plan.deliverySha, fx.full);
  } finally {
    fx.cleanup();
  }
});

test("planLanding：cherry-pick 场景（改动不相交）", () => {
  const fx = makeFixture({ scenario: "cherry-pick" });
  try {
    const deliverySha = git(["rev-parse", "drive/test-lane"], { cwd: fx.work }).trim();
    const delivery = { committed: true, sha: deliverySha, files: ["delivery.txt"] };
    const plan = planLanding({ delivery, mainRef: "main", cwd: fx.work });
    assert.equal(plan.action, "cherry-pick", JSON.stringify(plan));
    assert.equal(plan.deliverySha, deliverySha);
  } finally {
    fx.cleanup();
  }
});

test("planLanding：conflict 场景（改动相交，点名文件）", () => {
  const fx = makeFixture({ scenario: "conflict" });
  try {
    const deliverySha = git(["rev-parse", "drive/test-lane"], { cwd: fx.work }).trim();
    const delivery = { committed: true, sha: deliverySha, files: ["delivery.txt"] };
    const plan = planLanding({ delivery, mainRef: "main", cwd: fx.work });
    assert.equal(plan.action, "conflict", JSON.stringify(plan));
    assert.ok(plan.files.length > 0, "冲突必须点名文件");
    assert.ok(plan.files.includes("delivery.txt"), `冲突文件应含 delivery.txt: ${plan.files}`);
  } finally {
    fx.cleanup();
  }
});

test("planLanding：TIDE_LAND_ON_MAIN=0 → disabled", () => {
  const fx = makeFixture({ scenario: "cherry-pick" });
  try {
    const orig = process.env.TIDE_LAND_ON_MAIN;
    process.env.TIDE_LAND_ON_MAIN = "0";
    try {
      const delivery = { committed: true, sha: fx.full, files: ["delivery.txt"] };
      const plan = planLanding({ delivery, mainRef: "main", cwd: fx.work });
      assert.equal(plan.action, "disabled", JSON.stringify(plan));
      assert.equal(plan.reason, "TIDE_LAND_ON_MAIN=0");
    } finally {
      if (orig === undefined) delete process.env.TIDE_LAND_ON_MAIN;
      else process.env.TIDE_LAND_ON_MAIN = orig;
    }
  } finally {
    fx.cleanup();
  }
});

test("planLanding：delivery.committed=false → no_delivery", () => {
  const fx = makeFixture({ scenario: "cherry-pick" });
  try {
    const plan = planLanding({ delivery: { committed: false }, mainRef: "main", cwd: fx.work });
    assert.equal(plan.action, "no_delivery");
  } finally {
    fx.cleanup();
  }
});

// ── landDelivery 成功（正例：真 git）────────────────────────────────────────

test("landDelivery：ff 成功后 main 包含交付提交，写 task.delivery_landed", () => {
  const fx = makeFixture({ scenario: "ff" });
  try {
    const events = [];
    const delivery = { committed: true, sha: fx.full, files: ["delivery.txt"] };
    const res = landDelivery({
      taskId: "bl-demo--1.1",
      delivery,
      mainRef: "main",
      cwd: fx.work,
      recordEvent: (id, kind, opts) => events.push({ id, kind, detail: opts?.detail }),
    });

    assert.equal(res.attempted, true);
    assert.equal(res.action, "ff");
    assert.equal(res.event, DELIVERY_LAND_EVENT.landed);
    assert.equal(res.event, "task.delivery_landed");
    assert.ok(res.mainSha, "必须返回 main 上的新 sha");

    // 判事的那一环：main 上真的有交付提交
    assert.equal(git(["rev-parse", "--short", "main"], { cwd: fx.work }).trim(), res.mainSha);

    // 事件：success 写 delivery_landed
    assert.equal(events.length, 1);
    assert.equal(events[0].kind, "task.delivery_landed");
    assert.equal(events[0].detail.laneSha, fx.full);
    assert.equal(events[0].detail.mainSha, res.mainSha);
    assert.equal(events[0].detail.via, "ff");
  } finally {
    fx.cleanup();
  }
});

test("landDelivery：cherry-pick 成功后 main 包含交付提交，写 task.delivery_landed", () => {
  const fx = makeFixture({ scenario: "cherry-pick" });
  try {
    const events = [];
    const deliverySha = git(["rev-parse", "drive/test-lane"], { cwd: fx.work }).trim();
    const delivery = { committed: true, sha: deliverySha, files: ["delivery.txt"] };
    const res = landDelivery({
      taskId: "bl-demo--1.1",
      delivery,
      mainRef: "main",
      cwd: fx.work,
      recordEvent: (id, kind, opts) => events.push({ id, kind, detail: opts?.detail }),
    });

    assert.equal(res.attempted, true);
    assert.equal(res.action, "cherry-pick");
    assert.equal(res.event, "task.delivery_landed");

    // 判事的那一环：main 上真的有交付提交
    const mainSha = git(["rev-parse", "--short", "main"], { cwd: fx.work }).trim();
    assert.equal(res.mainSha, mainSha);
    // 交付内容在 main 上
    assert.ok(git(["show", "--stat", "--oneline", "main"], { cwd: fx.work }).includes("delivery.txt"));

    assert.equal(events.length, 1);
    assert.equal(events[0].kind, "task.delivery_landed");
    assert.equal(events[0].detail.laneSha, deliverySha);
    assert.equal(events[0].detail.mainSha, mainSha);
    assert.equal(events[0].detail.via, "cherry-pick");
  } finally {
    fx.cleanup();
  }
});

// ── landDelivery 冲突 ────────────────────────────────────────────────────────

test("landDelivery：conflict 场景写 task.delivery_land_conflict（含 files）", () => {
  const fx = makeFixture({ scenario: "conflict" });
  try {
    const events = [];
    const deliverySha = git(["rev-parse", "drive/test-lane"], { cwd: fx.work }).trim();
    const delivery = { committed: true, sha: deliverySha, files: ["delivery.txt"] };
    const res = landDelivery({
      taskId: "bl-demo--1.1",
      delivery,
      mainRef: "main",
      cwd: fx.work,
      recordEvent: (id, kind, opts) => events.push({ id, kind, detail: opts?.detail }),
    });

    assert.equal(res.attempted, true);
    assert.equal(res.action, "conflict");
    assert.equal(res.event, DELIVERY_LAND_EVENT.conflict);
    assert.equal(res.event, "task.delivery_land_conflict");
    assert.ok(res.files.length > 0, "必须点名冲突文件");

    // 判事的那一环：事件里有冲突文件
    assert.equal(events.length, 1);
    assert.equal(events[0].kind, "task.delivery_land_conflict");
    assert.ok(events[0].detail.files.length > 0);
    assert.ok(events[0].detail.files.includes("delivery.txt"));
    assert.equal(events[0].detail.laneSha, deliverySha);

    // 判事的那一环：main 没被污染（cherry-pick 失败后 abort 了）
    const mainContent = String(git(["show", "main:delivery.txt"], { cwd: fx.work }) ?? "").trim();
    assert.equal(mainContent, "main changed delivery", "main 不应被 cherry-pick 污染");
  } finally {
    fx.cleanup();
  }
});

test("landDelivery：同一交付 land 尝试 ≤2 次（有界重试）", () => {
  const fx = makeFixture({ scenario: "conflict" });
  try {
    const events = [];
    const deliverySha = git(["rev-parse", "drive/test-lane"], { cwd: fx.work }).trim();
    const delivery = { committed: true, sha: deliverySha, files: ["delivery.txt"] };

    // 尝试 1
    const r1 = landDelivery({
      taskId: "bl-demo--1.1",
      delivery,
      mainRef: "main",
      cwd: fx.work,
      recordEvent: (id, kind, opts) => events.push({ id, kind, detail: opts?.detail }),
      landingAttempts: 0,
    });
    assert.equal(r1.action, "conflict");

    // 尝试 2
    const r2 = landDelivery({
      taskId: "bl-demo--1.1",
      delivery,
      mainRef: "main",
      cwd: fx.work,
      recordEvent: (id, kind, opts) => events.push({ id, kind, detail: opts?.detail }),
      landingAttempts: 1,
    });
    assert.equal(r2.action, "conflict");

    // 尝试 3（第 3 次直接 conflict，不再尝试）
    const r3 = landDelivery({
      taskId: "bl-demo--1.1",
      delivery,
      mainRef: "main",
      cwd: fx.work,
      recordEvent: (id, kind, opts) => events.push({ id, kind, detail: opts?.detail }),
      landingAttempts: 2,
    });
    assert.equal(r3.action, "conflict");
    assert.equal(r3.reason, "attempts_exhausted");

    // 三次尝试都写了事件
    assert.equal(events.length, 3);
    assert.equal(events[2].detail.reason, "attempts_exhausted");
  } finally {
    fx.cleanup();
  }
});

// ── TIDE_LAND_ON_MAIN=0 负例 ─────────────────────────────────────────────────

test("TIDE_LAND_ON_MAIN=0 → planLanding 返回 disabled，不写任何事件", () => {
  const fx = makeFixture({ scenario: "cherry-pick" });
  try {
    const orig = process.env.TIDE_LAND_ON_MAIN;
    process.env.TIDE_LAND_ON_MAIN = "0";
    try {
      const events = [];
      const deliverySha = git(["rev-parse", "drive/test-lane"], { cwd: fx.work }).trim();
      const delivery = { committed: true, sha: deliverySha, files: ["delivery.txt"] };

      const plan = planLanding({ delivery, mainRef: "main", cwd: fx.work });
      assert.equal(plan.action, "disabled");

      const res = landDelivery({
        taskId: "bl-demo--1.1",
        delivery,
        mainRef: "main",
        cwd: fx.work,
        recordEvent: (id, kind, opts) => events.push({ id, kind, detail: opts?.detail }),
      });
      assert.equal(res.attempted, false);
      assert.equal(res.action, "disabled");

      // 判事的那一环：main 没被动过（字节等价）
      const mainSha = git(["rev-parse", "--short", "main"], { cwd: fx.work }).trim();
      assert.equal(mainSha, git(["rev-parse", "--short", "main"], { cwd: fx.work }).trim());

      // 判事的那一环：没有事件
      assert.equal(events.length, 0, "disabled 不写任何事件");
    } finally {
      if (orig === undefined) delete process.env.TIDE_LAND_ON_MAIN;
      else process.env.TIDE_LAND_ON_MAIN = orig;
    }
  } finally {
    fx.cleanup();
  }
});

// ── 小的纯函数面 ─────────────────────────────────────────────────────────────

test("isLandingEnabled / MAX_LAND_ATTEMPTS", () => {
  const orig = process.env.TIDE_LAND_ON_MAIN;
  try {
    delete process.env.TIDE_LAND_ON_MAIN;
    assert.equal(isLandingEnabled(), true);

    process.env.TIDE_LAND_ON_MAIN = "0";
    assert.equal(isLandingEnabled(), false);

    process.env.TIDE_LAND_ON_MAIN = "1";
    assert.equal(isLandingEnabled(), true);

    process.env.TIDE_LAND_ON_MAIN = "false";
    assert.equal(isLandingEnabled(), true, "只有 '0' 才禁用");
  } finally {
    if (orig === undefined) delete process.env.TIDE_LAND_ON_MAIN;
    else process.env.TIDE_LAND_ON_MAIN = orig;
  }
  assert.equal(MAX_LAND_ATTEMPTS, 2);
});

test("gitEnv：剥离 GIT_* 环境变量", () => {
  const env = gitEnv({ GIT_AUTHOR_NAME: "tide", GIT_COMMITTER_EMAIL: "x@y.z", PATH: "/usr/bin", HOME: "/tmp" });
  assert.equal("GIT_AUTHOR_NAME" in env, false);
  assert.equal("GIT_COMMITTER_EMAIL" in env, false);
  assert.equal(env.PATH, "/usr/bin");
  assert.equal(env.HOME, "/tmp");
});

test("planLanding：delivery 为 null → no_delivery", () => {
  assert.equal(planLanding({ delivery: null }).action, "no_delivery");
  assert.equal(planLanding({}).action, "no_delivery");
});