// delivery-push 的红绿对照（openspec: tide-delivery-pushes-lane-branch 1.1）
//
// 卡片的两条 acceptance 都跑本文件：
//   push-after-delivery —— 交付后 `ls-remote origin <branch>` 能查到该 sha；
//                          推失败 → `{pushed:false, reason}`，不抛不阻断；
//                          接线：commitDelivery 成功后写 task.delivery_pushed
//                          （branch+sha+remote），失败写 task.delivery_push_failed。
//   no-force-ever      —— 任何调用都不含 --force/-f（写入口纪律）。
//
// 每条都挡一种「看起来推了」的形态：
//   ① 只信 push 退出 0 —— 远端可能根本没收到那个 commit（复核 ls-remote）
//   ② 非快进被拒后用 force 补一刀 —— 会把别人分支静默覆盖
//   ③ branch 以 `-` 开头 —— `git push origin --force` 会被 git 当开关
//   ④ 推失败抛异常 —— 一次网络抖动炸掉整条 wave
//   ⑤ 只有单测没有 runner 接线 —— 探针没人读，交付仍不上远端
//
// Run: node --test lib/delivery-push.test.js

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DELIVERY_PUSH_EVENT,
  assertNoForceArgv,
  deliveryBranchOf,
  gitEnv,
  isDeliverySha,
  isProtectedBranch,
  isSafeRefName,
  lsRemoteArgv,
  parseLsRemote,
  planDeliveryPush,
  pushArgv,
  pushDeliveredBranch,
} from "./delivery-push.js";

const ENV = gitEnv(process.env);

/** fixture 里的 git 调用（同样清洗 GIT_*，避免写进外层真仓）。 */
function git(args, { cwd } = {}) {
  return execFileSync("git", cwd ? ["-C", cwd, ...args] : args, {
    encoding: "utf8",
    env: ENV,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/**
 * 真 git fixture：一个 bare 远端 + 一个 work 仓（分支 drive/test-lane，HEAD 是
 * delivery commit）。`sha` 是 commitDelivery 会给的 --short，`full` 是远端全量。
 */
function makeFixture({ branch = "drive/test-lane" } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "delivery-push-"));
  const remote = path.join(root, "origin.git");
  const work = path.join(root, "work");
  git(["init", "--bare", "-q", remote]);
  mkdirSync(work);
  git(["init", "-q"], { cwd: work });
  git(["config", "user.name", "tide-test"], { cwd: work });
  git(["config", "user.email", "tide-test@example.invalid"], { cwd: work });
  writeFileSync(path.join(work, "a.txt"), "a\n");
  git(["add", "a.txt"], { cwd: work });
  git(["commit", "-q", "-m", "base"], { cwd: work });
  git(["checkout", "-q", "-b", branch], { cwd: work });
  writeFileSync(path.join(work, "b.txt"), "b\n");
  git(["add", "b.txt"], { cwd: work });
  git(["commit", "-q", "-m", "delivery"], { cwd: work });
  git(["remote", "add", "origin", remote], { cwd: work });
  const full = git(["rev-parse", "HEAD"], { cwd: work }).trim();
  const sha = git(["rev-parse", "--short", "HEAD"], { cwd: work }).trim();
  return { root, remote, work, branch, full, sha, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

// ── push-after-delivery（正例：真 git，真远端）───────────────────────────────

test("push-after-delivery：push origin <branch> 后 ls-remote 在 fixture 远端查到该 sha", () => {
  const fx = makeFixture();
  try {
    const res = planDeliveryPush({ cwd: fx.work, branch: fx.branch, sha: fx.sha, remote: "origin" });
    assert.equal(res.pushed, true, JSON.stringify(res));
    assert.equal(res.sha, fx.full, "结论里的 sha 是远端全量，不是本地 short");

    // 判事的那一环：远端 refs 里真的有这个 commit（不是「push 没报错」）。
    const heads = git(["ls-remote", "origin", `refs/heads/${fx.branch}`], { cwd: fx.work }).trim();
    assert.ok(heads.startsWith(fx.full), `ls-remote 必须查到交付 sha：${heads}`);
    assert.equal(git(["rev-parse", `refs/heads/${fx.branch}`], { cwd: fx.remote }).trim(), fx.full);
  } finally {
    fx.cleanup();
  }
});

test("push-after-delivery：push 失败返回 {pushed:false, reason}，不抛不阻断", () => {
  const fx = makeFixture();
  try {
    git(["remote", "set-url", "origin", path.join(fx.root, "missing.git")], { cwd: fx.work });
    let res = null;
    assert.doesNotThrow(() => {
      res = planDeliveryPush({ cwd: fx.work, branch: fx.branch, sha: fx.sha });
    }, "一次推送失败不该抛到 wave 上");
    assert.equal(res.pushed, false);
    assert.equal(res.reason, "push_failed");
    assert.ok(res.error, "失败必须带 git 的真实拒绝理由");
  } finally {
    fx.cleanup();
  }
});

test("no-force-ever：非快进被远端拒绝时如实失败，远端 sha 不被覆盖（真 git）", () => {
  const fx = makeFixture();
  try {
    // 远端先有交付历史。
    git(["push", "-q", "origin", `${fx.full}:refs/heads/${fx.branch}`], { cwd: fx.work });
    // 本地分叉出一个新 commit（同分支、非快进）。
    git(["reset", "--hard", "-q", "HEAD~1"], { cwd: fx.work });
    writeFileSync(path.join(fx.work, "c.txt"), "c\n");
    git(["add", "c.txt"], { cwd: fx.work });
    git(["commit", "-q", "-m", "diverged delivery"], { cwd: fx.work });
    const localSha = git(["rev-parse", "--short", "HEAD"], { cwd: fx.work }).trim();

    const res = planDeliveryPush({ cwd: fx.work, branch: fx.branch, sha: localSha });
    assert.equal(res.pushed, false, "非快进必须失败，不能 force 出假绿");
    assert.equal(res.reason, "push_failed");
    assert.match(String(res.error), /rejected|non-fast-forward|fetch first/i);

    // 判事的那一环：远端仍是旧 sha——「拒绝」没有被 force 洗成「覆盖」。
    assert.equal(git(["rev-parse", `refs/heads/${fx.branch}`], { cwd: fx.remote }).trim(), fx.full);
  } finally {
    fx.cleanup();
  }
});

// ── no-force-ever（argv 断言）───────────────────────────────────────────────

test("no-force-ever：任何构造出来的 argv 都不含 --force/-f", () => {
  const branches = ["drive/x", "drive/delivery-pushes-lane-branch", "main", "tide/card-1.1"];
  const remotes = ["origin", "gitee"];
  for (const branch of branches) {
    for (const remote of remotes) {
      for (const argv of [
        pushArgv({ cwd: "/repo", branch, remote }),
        lsRemoteArgv({ cwd: "/repo", branch, remote }),
      ]) {
        assert.doesNotThrow(() => assertNoForceArgv(argv), argv.join(" "));
        assert.ok(!argv.includes("-f"), argv.join(" "));
        assert.ok(!argv.some((t) => /^--force/.test(t)), argv.join(" "));
      }
    }
  }
});

test("no-force-ever：真跑路径的每一次 git 调用（成功与失败）都不含强制开关", () => {
  const seen = [];
  const okExec = (cmd, argv) => {
    seen.push([cmd, ...argv]);
    if (argv.includes("push")) return "";
    if (argv.includes("ls-remote")) return `${"a".repeat(40)}\trefs/heads/drive/x\n`;
    throw new Error(`unexpected: ${argv.join(" ")}`);
  };
  planDeliveryPush({ cwd: "/repo", branch: "drive/x", sha: "aaaaaaa", exec: okExec });

  const errExec = (cmd, argv) => {
    seen.push([cmd, ...argv]);
    if (argv.includes("push")) {
      const err = new Error("push rejected");
      err.stderr = "! [rejected] drive/x -> drive/x (non-fast-forward)";
      throw err;
    }
    throw new Error("push 被拒就不该再 ls-remote");
  };
  planDeliveryPush({ cwd: "/repo", branch: "drive/x", sha: "aaaaaaa", exec: errExec });

  assert.ok(seen.length >= 3, "两次真跑至少 push+push+ls-remote 三条调用");
  for (const call of seen) {
    assert.doesNotThrow(() => assertNoForceArgv(call.slice(1)), call.join(" "));
  }
});

test("写入口纪律：以 - 开头的 branch / 非 hex sha 在调 git 之前就被拒", () => {
  let calls = 0;
  const exec = () => {
    calls += 1;
    return "";
  };
  for (const branch of ["--force", "-f", "drive/x --force", "drive/../x"]) {
    const res = planDeliveryPush({ cwd: "/repo", branch, sha: "abcdef1", exec });
    assert.equal(res.pushed, false, String(branch));
    assert.equal(res.reason, "invalid_branch", String(branch));
  }
  const badSha = planDeliveryPush({ cwd: "/repo", branch: "drive/x", sha: "--force", exec });
  assert.equal(badSha.reason, "invalid_sha");
  const badRemote = planDeliveryPush({ cwd: "/repo", branch: "drive/x", sha: "abcdef1", remote: "-evil", exec });
  assert.equal(badRemote.reason, "invalid_remote");
  assert.equal(calls, 0, "参数不合法时一次 git 都不该跑");
});

test("push 退出 0 不算证据：ls-remote 不含该 sha 时 pushed:false(sha_not_on_remote)", () => {
  const otherSha = `${"b".repeat(7)}${"0".repeat(33)}`;
  const exec = (_cmd, argv) => {
    if (argv.includes("push")) return "";
    if (argv.includes("ls-remote")) return `${otherSha}\trefs/heads/drive/x\n`;
    throw new Error(`unexpected: ${argv.join(" ")}`);
  };
  const res = planDeliveryPush({ cwd: "/repo", branch: "drive/x", sha: "abcdef1", exec });
  assert.equal(res.pushed, false);
  assert.equal(res.reason, "sha_not_on_remote");
  assert.equal(res.foundSha, otherSha);
});

test("ls-remote 空输出 = 远端查无（老实说找不到，不猜）", () => {
  assert.deepEqual(parseLsRemote("", { sha: "abcdef1" }), { matched: false, sha: null, ref: null });
});

// ── 接线（commitDelivery 成功后 recordEvent task.delivery_pushed / 失败 *_failed）──

test("接线：commitDelivery 成功后写 task.delivery_pushed（branch+sha+remote）", () => {
  const full = `${"c".repeat(7)}${"0".repeat(33)}`;
  const calls = [];
  const exec = (cmd, argv) => {
    calls.push([cmd, ...argv]);
    if (argv.includes("push")) return "";
    if (argv.includes("ls-remote")) return `${full}\trefs/heads/drive/x\n`;
    throw new Error(`unexpected: ${argv.join(" ")}`);
  };
  const events = [];
  const res = pushDeliveredBranch({
    taskId: "bl-demo--1.1",
    cwd: "/repo",
    delivery: { committed: true, sha: "ccccccc" },
    branch: "drive/x",
    exec,
    recordEvent: (id, kind, opts) => events.push({ id, kind, detail: opts?.detail }),
  });

  assert.equal(res.attempted, true);
  assert.equal(res.event, DELIVERY_PUSH_EVENT.pushed);
  assert.equal(res.event, "task.delivery_pushed");
  assert.deepEqual(events, [
    {
      id: "bl-demo--1.1",
      kind: "task.delivery_pushed",
      detail: { branch: "drive/x", sha: full, remote: "origin" },
    },
  ]);
  assert.ok(calls.some((c) => c.includes("push")), "必须真的调了 push");
});

test("接线：推失败写 task.delivery_push_failed，不抛（ci 面保持 unknown）", () => {
  const exec = (cmd, argv) => {
    if (argv.includes("push")) {
      const err = new Error("boom");
      err.stderr = "fatal: could not read from remote repository";
      throw err;
    }
    throw new Error(`push 拒了就不该再 ls-remote: ${argv.join(" ")}`);
  };
  const events = [];
  let res = null;
  assert.doesNotThrow(() => {
    res = pushDeliveredBranch({
      taskId: "bl-demo--1.1",
      cwd: "/repo",
      delivery: { committed: true, sha: "ddddddd" },
      branch: "drive/x",
      exec,
      recordEvent: (id, kind, opts) => events.push({ id, kind, detail: opts?.detail }),
    });
  });

  assert.equal(res.event, DELIVERY_PUSH_EVENT.failed);
  assert.equal(res.event, "task.delivery_push_failed");
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, "task.delivery_push_failed");
  assert.equal(events[0].detail.branch, "drive/x");
  assert.equal(events[0].detail.sha, "ddddddd");
  assert.equal(events[0].detail.reason, "push_failed");
  assert.match(String(events[0].detail.error), /could not read from remote/);
});

test("接线：没有新交付提交就不推（也不写事件）", () => {
  let calls = 0;
  const res = pushDeliveredBranch({
    taskId: "bl-demo--1.1",
    cwd: "/repo",
    delivery: { committed: false, reason: "gate_not_passed" },
    exec: () => {
      calls += 1;
      return "";
    },
    recordEvent: () => {
      throw new Error("没有交付就不该写事件");
    },
  });
  assert.equal(res.attempted, false);
  assert.equal(res.reason, "no_delivery");
  assert.equal(calls, 0);
});

test("接线：读不到分支（detached）写 delivery_push_failed(no_branch)", () => {
  const events = [];
  const res = pushDeliveredBranch({
    taskId: "bl-demo--1.1",
    cwd: "/repo",
    delivery: { committed: true, sha: "eeeeeee" },
    exec: () => {
      throw new Error("not a symbolic ref");
    },
    recordEvent: (id, kind, opts) => events.push({ id, kind, detail: opts?.detail }),
  });
  assert.equal(res.event, "task.delivery_push_failed");
  assert.equal(events[0].detail.reason, "no_branch");
  assert.equal(events[0].detail.branch, null);
});

test("不推保护分支：main/master 在调 git 之前就拒（protected_branch）", () => {
  let calls = 0;
  const exec = () => {
    calls += 1;
    return "";
  };
  for (const branch of ["main", "master", "refs/heads/main", " MASTER "]) {
    const res = planDeliveryPush({ cwd: "/repo", branch, sha: "abcdef1", exec });
    assert.equal(res.pushed, false, String(branch));
    assert.equal(res.reason, "protected_branch", String(branch));
  }
  assert.equal(calls, 0, "保护分支一次 git 都不该跑");

  const events = [];
  const res = pushDeliveredBranch({
    taskId: "bl-demo--1.1",
    cwd: "/repo",
    delivery: { committed: true, sha: "abcdef1" },
    branch: "main",
    exec,
    recordEvent: (id, kind, opts) => events.push({ kind, detail: opts?.detail }),
  });
  assert.equal(res.event, "task.delivery_push_failed");
  assert.equal(events[0].detail.reason, "protected_branch");
});

test("deliveryBranchOf 真读 worktree 分支（detached 返回 null）", () => {
  const fx = makeFixture();
  try {
    assert.equal(deliveryBranchOf({ cwd: fx.work }), fx.branch);
    git(["checkout", "-q", "--detach"], { cwd: fx.work });
    assert.equal(deliveryBranchOf({ cwd: fx.work }), null);
  } finally {
    fx.cleanup();
  }
});

test("接线（真 git）：分支取自 worktree，交付提交真的进 fixture 远端", () => {
  const fx = makeFixture();
  try {
    const events = [];
    const res = pushDeliveredBranch({
      taskId: "bl-demo--1.1",
      cwd: fx.work,
      delivery: { committed: true, sha: fx.sha },
      exec: execFileSync,
      recordEvent: (id, kind, opts) => events.push({ id, kind, detail: opts?.detail }),
    });
    assert.equal(res.event, "task.delivery_pushed", JSON.stringify(res.push));
    assert.equal(events.length, 1);
    assert.equal(events[0].kind, "task.delivery_pushed");
    assert.equal(events[0].detail.branch, fx.branch);
    assert.equal(events[0].detail.sha, fx.full);
    assert.equal(events[0].detail.remote, "origin");
    assert.equal(git(["rev-parse", `refs/heads/${fx.branch}`], { cwd: fx.remote }).trim(), fx.full);
  } finally {
    fx.cleanup();
  }
});

test("接线（真边界）：commitDelivery 落的 sha 原样经 pushDeliveredBranch 进 fixture 远端", async () => {
  // 上一条用的是手写 sha；这里换成真实的交付提交对象——short sha / committed
  // 字段的形状以 commitDelivery 的产为准，避免「测试自己把形状写死」。
  const { commitDelivery } = await import("../scripts/tide-run-backlog.mjs");
  const fx = makeFixture();
  try {
    writeFileSync(path.join(fx.work, "c.txt"), "c\n");
    const delivery = commitDelivery({
      cwd: fx.work,
      taskId: "bl-demo--1.1",
      changeId: "demo",
      whitelist: ["c.txt"],
      baseline: [],
      gate: { verdict: "pass" },
    });
    assert.equal(delivery.committed, true, JSON.stringify(delivery));

    const events = [];
    const res = pushDeliveredBranch({
      taskId: "bl-demo--1.1",
      cwd: fx.work,
      delivery,
      exec: execFileSync,
      recordEvent: (id, kind, opts) => events.push({ id, kind, detail: opts?.detail }),
    });
    assert.equal(res.push.pushed, true, JSON.stringify(res.push));
    assert.equal(events[0].kind, "task.delivery_pushed");

    const heads = git(["ls-remote", "origin", `refs/heads/${fx.branch}`], { cwd: fx.work }).trim();
    assert.ok(heads.startsWith(delivery.sha), `远端必须含交付提交 ${delivery.sha}：${heads}`);
    assert.equal(events[0].detail.sha, heads.split(/\s+/)[0], "事件里的 sha 是远端全量");
  } finally {
    fx.cleanup();
  }
});

// ── runner 接线（探针有人读：真入口真的调用它）────────────────────────────────

const RUNNER = new URL("../scripts/tide-run-backlog.mjs", import.meta.url);

test("runner 接线：pushDeliveredBranch 在 commitDelivery 之后、settle/regate 之前，且带 delivery+recordEvent", () => {
  const src = readFileSync(RUNNER, "utf8");
  const commit = src.indexOf(": commitDelivery({");
  const push = src.indexOf("pushDeliveredBranch({");
  const settle = src.indexOf('"settled" in outcome');

  assert.ok(commit > 0, "交付提交三元的形状是既有契约（别的测试也钉着 `: commitDelivery({`）");
  assert.ok(push > commit, "推送必须接在交付提交之后");
  assert.ok(settle > push, "推送必须在 settle/regate 分支之前（判据读推送后的远端）");

  const call = src.slice(push, push + 400);
  assert.match(call, /taskId: task\.taskId/);
  assert.match(call, /cwd: taskCwd/);
  assert.match(call, /delivery,/);
  assert.match(call, /recordEvent:/);
  assert.match(
    src.slice(0, push + 400),
    /import \{ pushDeliveredBranch \} from "\.\.\/lib\/delivery-push\.js"/,
    "runner 必须从 lib 导入，不能手搓第二套推送",
  );
  // 只在真有新交付提交时才推：没有 commit 就没有新东西要推。
  assert.match(src.slice(Math.max(0, push - 400), push), /if \(delivery\.committed\)/);
});

// ── 小的纯函数面（构造错误时的兜底）──────────────────────────────────────────

test("isSafeRefName / isDeliverySha 的边界", () => {
  for (const ok of ["origin", "drive/x", "drive/delivery-pushes-lane-branch", "tide/card-1.1"]) {
    assert.equal(isSafeRefName(ok), true, ok);
  }
  for (const bad of ["", "-f", "--force", "a..b", "a//b", "a/", "a.lock", "a b", "a@{1}"]) {
    assert.equal(isSafeRefName(bad), false, bad);
  }
  assert.equal(isDeliverySha("abcdef1"), true);
  assert.equal(isDeliverySha("ABCDEF1234"), true);
  assert.equal(isDeliverySha("abc"), false);
  assert.equal(isDeliverySha(" abcdef1 "), true, "trim 后 7 位 hex 合法");
  assert.equal(isDeliverySha("--force"), false);
});
