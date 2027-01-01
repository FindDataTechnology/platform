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
import { execFileSync, spawnSync } from "node:child_process";
import { accessSync, constants, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { deliveryLandedOnMain, deliveryShaOfTask, landTaskDelivery, mergeAutoRegateDecision } from "./tide-run-backlog.mjs";
import { DELIVERY_LAND_EVENT, gitEnv } from "../lib/delivery-land.js";
import {
  completeTask,
  configureWaveLedgerDb,
  createTask,
  createWave,
  getTask,
  listTaskEvents,
  recordTaskEvent,
  taskTransitionById,
} from "../lib/wave-ledger.js";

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

// ============================================================================
// 1.2：merge 卡收口的硬判据（交付必须在 main）
//   A2 负例：交付不在 main → merge 卡（含自动 regate / steward 确定性收口）
//           不得落 done，保持 ready/blocked。
//   A2 正例：交付是 main 祖先且 gate 全过 → merge 卡可 done。
// 夹具全是真 git 仓（交付提交真进/真未进 main 的两态）+ 真台账（wave-ledger）。
// ============================================================================

function startChangeFixture({ subject = "delivery" } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "landing-merge-"));
  const repo = path.join(root, "repo");
  mkdirSync(repo);
  git(["init", "-q", "-b", "main"], repo);
  git(["config", "user.name", "tide-test"], repo);
  git(["config", "user.email", "tide-test@example.invalid"], repo);
  writeFileSync(path.join(repo, "base.txt"), "base\n");
  git(["add", "base.txt"], repo);
  git(["commit", "-q", "-m", "base"], repo);
  const deliverySha = (() => {
    git(["checkout", "-q", "-b", "drive/lane-1.1"], repo);
    writeFileSync(path.join(repo, "delivery.txt"), "delivery\n");
    git(["add", "delivery.txt"], repo);
    git(["commit", "-q", "-m", subject], repo);
    return git(["rev-parse", "HEAD"], repo);
  })();
  git(["checkout", "-q", "main"], repo);
  return { root, repo, deliverySha };
}

function gitAncestorIn(repo) {
  return (sha, ref) => {
    execFileSync(GIT_BIN, ["-C", repo, "merge-base", "--is-ancestor", sha, ref], {
      stdio: ["ignore", "pipe", "pipe"],
      env: ENV,
      timeout: 10_000,
    });
    return true;
  };
}

function fullGate() {
  return {
    verdict: "pass",
    checks: [
      { id: "file-whitelist", status: "pass" },
      { id: "ci", status: "pass" },
      { id: "acceptance", status: "pass" },
      { id: "openspec", status: "pass" },
    ],
  };
}

function freshMergeLedger({ taskId, changeId, deliverySha, landDelivery = false, repo = null }) {
  const dbFile = path.join(os.tmpdir(), `landing-merge-ledger-${Date.now()}-${Math.random().toString(16).slice(2)}.db`);
  configureWaveLedgerDb(dbFile, { explicit: true });
  const wave = createWave({ capacity: 2 });
  const task = createTask({
    taskId,
    waveId: wave.waveId,
    changeId,
    repo: repo ?? "/tmp/landing-merge-fixture",
    baseSha: "HEAD",
    branch: "drive/lane-1.1",
    fileWhitelist: ["delivery.txt"],
    acceptance: [{ id: "a1", kind: "command-succeeds", command: "true" }],
    kind: "implement",
  });
  taskTransitionById(task.taskId, "ready", { reason: "fixture" });
  if (landDelivery) {
    recordTaskEvent(task.taskId, DELIVERY_LAND_EVENT.landed, { detail: { laneSha: deliverySha, mainSha: deliverySha, via: "ff" } });
  }
  return { dbFile, wave, taskId };
}

test("A2 负例：交付不在 main（无 delivery_landed 事件 / 提交不在谱系）→ 判不了，merge 不放行", () => {
  const fx = startChangeFixture();
  try {
    const changeId = "landing-merge-neg";
    const mergeTaskId = `bl-${changeId}--merge`;
    const ledger = freshMergeLedger({ taskId: `bl-${changeId}--1.1`, changeId, deliverySha: fx.deliverySha, landDelivery: false, repo: fx.repo });

    // ① 没有 delivery_landed：交付从未被记录为落地
    const noEvent = deliveryLandedOnMain({
      changeId,
      tasks: [getTask(`bl-${changeId}--1.1`)],
      readEvents: (id) => listTaskEvents(id, { kinds: [DELIVERY_LAND_EVENT.landed] }),
      isAncestor: gitAncestorIn(fx.repo),
    });
    assert.equal(noEvent.landed, false);
    assert.match(noEvent.reason, /delivery_not_recorded/);

    // ② 有事件但提交只在 lane 分支（不是 main 祖先）
    recordTaskEvent(`bl-${changeId}--1.1`, DELIVERY_LAND_EVENT.landed, { detail: { laneSha: fx.deliverySha, mainSha: fx.deliverySha, via: "ff" } });
    const notLanded = deliveryLandedOnMain({
      changeId,
      tasks: [getTask(`bl-${changeId}--1.1`)],
      readEvents: (id) => listTaskEvents(id, { kinds: [DELIVERY_LAND_EVENT.landed] }),
      isAncestor: gitAncestorIn(fx.repo),
    });
    assert.equal(notLanded.landed, false, "交付只在 lane 分支、不在 main 时不得判 landed");
    assert.match(notLanded.reason, /delivery_not_in_main/);

    // ③ merge 卡自身：gate pass 也不能在没有落地证据时被记为 done
    const mergeTask = createTask({
      taskId: mergeTaskId,
      waveId: ledger.wave.waveId,
      changeId,
      repo: fx.repo,
      baseSha: "HEAD",
      branch: "drive/lane-1.1",
      fileWhitelist: ["delivery.txt"],
      acceptance: [{ id: "admit", kind: "command-succeeds", command: "true" }],
      kind: "review",
    });
    taskTransitionById(mergeTask.taskId, "ready", { reason: "fixture" });
    const proof = deliveryLandedOnMain({
      changeId,
      tasks: [getTask(`bl-${changeId}--1.1`), mergeTask],
      readEvents: (id) => listTaskEvents(id, { kinds: [DELIVERY_LAND_EVENT.landed] }),
      isAncestor: gitAncestorIn(fx.repo),
    });
    assert.equal(proof.landed, false);
    const settle = proof.landed === true ? completeTask(mergeTask.taskId, { gate: fullGate() }) : null;
    assert.equal(settle, null, "交付不在 main 时 merge 卡不得 settle");
    assert.equal(getTask(mergeTask.taskId).status, "ready", "merge 卡保持 ready 等 steward");

    const events = listTaskEvents(mergeTask.taskId, { kinds: ["task.transition"] });
    assert.equal(events.filter((e) => e.detail?.to === "done").length, 0, "merge 卡不得出现 done 迁移");
    rmSync(ledger.dbFile, { force: true });
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("A2 正例：交付已是 main 祖先且 gate 全过 → merge 卡可 done", () => {
  const fx = startChangeFixture();
  try {
    // 交付真的落进 main（fast-forward）
    git(["merge", "--ff-only", "drive/lane-1.1"], fx.repo);
    git(["merge-base", "--is-ancestor", fx.deliverySha, "main"], fx.repo);

    const changeId = "landing-merge-pos";
    const ledger = freshMergeLedger({ taskId: `bl-${changeId}--1.1`, changeId, deliverySha: fx.deliverySha, landDelivery: true, repo: fx.repo });
    const mergeTask = createTask({
      taskId: `bl-${changeId}--merge`,
      waveId: ledger.wave.waveId,
      changeId,
      repo: fx.repo,
      baseSha: "HEAD",
      branch: "drive/lane-1.1",
      fileWhitelist: ["delivery.txt"],
      acceptance: [{ id: "admit", kind: "command-succeeds", command: "true" }],
      kind: "review",
    });
    taskTransitionById(mergeTask.taskId, "ready", { reason: "fixture" });

    const proof = deliveryLandedOnMain({
      changeId,
      tasks: [getTask(`bl-${changeId}--1.1`), mergeTask],
      readEvents: (id) => listTaskEvents(id, { kinds: [DELIVERY_LAND_EVENT.landed] }),
      isAncestor: gitAncestorIn(fx.repo),
    });
    assert.equal(proof.landed, true, JSON.stringify(proof));
    const settle = completeTask(mergeTask.taskId, { gate: fullGate() });
    assert.equal(settle.ok, true, JSON.stringify(settle));
    assert.equal(getTask(mergeTask.taskId).status, "done");

    rmSync(ledger.dbFile, { force: true });
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("A2 正例（老交付形态）：无 delivery_landed 事件时，提交主题 `tide(<taskId>): … 交付` 在 main 上也算落地", () => {
  const taskId = "bl-landing-merge-subject--1.1";
  const fx = startChangeFixture({ subject: `tide(${taskId}): landing-merge-subject 交付` });
  try {
    git(["merge", "--ff-only", "drive/lane-1.1"], fx.repo);
    const sha = deliveryShaOfTask({ repo: fx.repo, taskId });
    assert.equal(sha, fx.deliverySha, "deliveryShaOfTask must read the collector subject");
    const proof = deliveryLandedOnMain({
      changeId: "landing-merge-subject",
      tasks: [{ taskId, kind: "implement", status: "done" }],
      readEvents: () => [],
      resolveSha: (id) => deliveryShaOfTask({ repo: fx.repo, taskId: id }),
      isAncestor: gitAncestorIn(fx.repo),
    });
    assert.equal(proof.landed, true, JSON.stringify(proof));

    // 负例：主题出现但提交只在 lane 分支 → 候选 sha 不算落地
    const fx2 = startChangeFixture({ subject: `tide(${taskId}): landing-merge-subject 交付` });
    try {
      const unlanded = deliveryLandedOnMain({
        changeId: "landing-merge-subject",
        tasks: [{ taskId, kind: "implement", status: "done" }],
        readEvents: () => [],
        resolveSha: (id) => deliveryShaOfTask({ repo: fx2.repo, taskId: id }),
        isAncestor: gitAncestorIn(fx2.repo),
      });
      assert.equal(unlanded.landed, false, "a lane-only subject hit must not count as landed");
      // 主题只查 main 谱系：lane 分支里的同名主题根本不该被读成候选，
      // 因此负例的具名原因是 delivery_not_recorded（无候选）而非 not_in_main。
      assert.match(unlanded.reason, /delivery_not_recorded|delivery_not_in_main/);
    } finally {
      rmSync(fx2.root, { recursive: true, force: true });
    }
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("mergeAutoRegateDecision: 非 merge 照旧；merge 卡无落地证据即拒跑 regate", () => {
  assert.deepEqual(mergeAutoRegateDecision({ steward: false, landing: null }), { run: true, reason: "not_merge_card" });
  assert.equal(mergeAutoRegateDecision({ steward: true, landing: { landed: true } }).run, true);
  const refused = mergeAutoRegateDecision({ steward: true, landing: { landed: false, reason: "delivery_not_recorded:x" } });
  assert.equal(refused.run, false);
  assert.equal(refused.reason, "merge_delivery_not_in_main");
  assert.equal(refused.detail, "delivery_not_recorded:x");
  assert.equal(mergeAutoRegateDecision({ steward: true, landing: null }).detail, "no_landing_proof");
});

test("deliveryLandedOnMain: Q&A 卡（deliverable: none）与 verify-only 计划没有提交可落地，不算欠落地", () => {
  const qa = deliveryLandedOnMain({
    changeId: "qa-change",
    tasks: [{ taskId: "bl-qa-change--1.1", kind: "implement", status: "done", deliverable: "none" }],
    readEvents: () => [],
    isAncestor: () => true,
  });
  assert.equal(qa.landed, true);
  assert.equal(qa.reason, "no_required_delivery");

  // A plan implement row + a Q&A row: only the delivery-bearing one is demanded.
  const mixed = deliveryLandedOnMain({
    changeId: "qa-mixed",
    tasks: [
      { taskId: "bl-qa-mixed--1.1", kind: "implement", status: "done", deliverable: "none" },
      { taskId: "bl-qa-mixed--1.2", kind: "implement", status: "done", deliverable: "required" },
    ],
    readEvents: (id) => (id.endsWith("1.2")
      ? [{ kind: DELIVERY_LAND_EVENT.landed, detail: { laneSha: "a".repeat(40) } }]
      : []),
    isAncestor: (sha, ref) => sha === "a".repeat(40) && ref === "gitee/main",
  });
  assert.equal(mixed.landed, true, JSON.stringify(mixed));
  assert.deepEqual(mixed.delivered.map((d) => d.taskId), ["bl-qa-mixed--1.2"]);

  const none = deliveryLandedOnMain({ changeId: "qa-none", tasks: [], readEvents: () => [], isAncestor: () => true });
  assert.equal(none.landed, true, "verify-only plan: no implement row means nothing owes a commit");
  assert.equal(none.reason, "no_implement_card");
});

test("deliveryLandedOnMain: attempt=0 + prechecked_done（pre-dispatch regate 判 done，从未跑过）的 implement 卡不欠交付", () => {
  // 2026-12-23 实测：P4 1.2/1.3、P3 1.3 attempt=0 且 done（从没被领取，台账里
  // 不可能有它们的交付提交）→ 旧判据 delivery_not_recorded 把 merge 卡永久锁死。
  const pre = deliveryLandedOnMain({
    changeId: "pre-done",
    tasks: [
      { taskId: "bl-pre-done--1.1", kind: "implement", status: "done", deliverable: "required", attempt: 1 },
      { taskId: "bl-pre-done--1.2", kind: "implement", status: "done", deliverable: "required", attempt: 0 },
    ],
    readEvents: (id) => (id.endsWith("1.1")
      ? [{ kind: DELIVERY_LAND_EVENT.landed, detail: { laneSha: "b".repeat(40) } }]
      : [{ kind: "task.prechecked_done", detail: { via: "pre-dispatch regate" } }]),
    isAncestor: (sha, ref) => sha === "b".repeat(40) && ref === "gitee/main",
  });
  assert.equal(pre.landed, true, JSON.stringify(pre));
  assert.deepEqual(pre.delivered.map((d) => d.taskId), ["bl-pre-done--1.1"]);

  // 红对照 ①：真跑过（attempt≥1）的卡没交付仍必须红——不能把这道闸放成永真。
  const ranNoDelivery = deliveryLandedOnMain({
    changeId: "ran-missing",
    tasks: [{ taskId: "bl-ran-missing--1.1", kind: "implement", status: "done", deliverable: "required", attempt: 1 }],
    readEvents: () => [],
    isAncestor: () => true,
  });
  assert.equal(ranNoDelivery.landed, false);
  assert.match(ranNoDelivery.reason, /delivery_not_recorded/);

  // 红对照 ②：attempt≥1 即使有 prechecked_done 也照旧要交付（两个条件缺一不可）。
  const ranButPrechecked = deliveryLandedOnMain({
    changeId: "ran-pre",
    tasks: [{ taskId: "bl-ran-pre--1.1", kind: "implement", status: "done", deliverable: "required", attempt: 2 }],
    readEvents: () => [{ kind: "task.prechecked_done", detail: {} }],
    isAncestor: () => true,
  });
  assert.equal(ranButPrechecked.landed, false);
  assert.match(ranButPrechecked.reason, /delivery_not_recorded/);
});

test("wiring: merge 卡 settle 门在 tide-regate / tide-drive / auto-regate 三处都问同一判据", () => {
  const regate = readFileSync(new URL("./tide-regate.mjs", import.meta.url), "utf8");
  // The judge is imported lazily (static import cost ~70ms on EVERY regate run,
  // measured 12-23), so the wiring assertion reads the dynamic destructure too.
  assert.ok(
    regate.includes("deliveryLandedOnMain(") && /await import\("\.\/tide-run-backlog\.mjs"\)/.test(regate),
    "tide-regate 的 settle 必须走 deliveryLandedOnMain",
  );
  assert.ok(regate.includes("(!isMergeCard || landingProof?.landed === true)"), "tide-regate 的 merge 卡 done 必须有落地证据");

  const drive = readFileSync(new URL("./tide-drive.mjs", import.meta.url), "utf8");
  assert.ok(drive.includes("deliveryLandedOnMain("), "drive 的确定性 merge 收口必须走同一判据");
  assert.ok(drive.includes("if (landing.landed !== true)"), "drive 在交付不在 main 时必须跳过 regate 收口");

  const pump = readFileSync(new URL("./tide-run-backlog.mjs", import.meta.url), "utf8");
  assert.ok(pump.includes("export function deliveryLandedOnMain("), "判据本体在 pump 里，供三处复用");
  assert.ok(pump.includes("merge_delivery_not_in_main"), "auto-regate 对未落地的 merge 卡必须具名跳过");
});

// ============================================================================
// 端到端（真进程）：`node scripts/tide-regate.mjs <merge>` 对真台账真跑。
// 本仓的 change 目录与 openspec CLI 都是真的；台账是临时文件；CI 由
// TIDE_CI_VERDICT_FILE 提供 pass。两态只差「交付事件是否存在」。
// ============================================================================

const REPO_ROOT = new URL("..", import.meta.url).pathname;

function makeE2eLedger({ implementSuffix = "1.1" } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "landing-e2e-"));
  const dbFile = path.join(dir, "tide.db");
  const verdictFile = path.join(dir, "ci.json");
  writeFileSync(verdictFile, JSON.stringify({ status: "pass", runId: 1, url: null, reason: "fixture: CI success" }));
  configureWaveLedgerDb(dbFile, { explicit: true });
  const wave = createWave({ capacity: 2 });
  const changeId = "tide-landing-truthful";
  const baseSha = git(["rev-parse", "HEAD"], REPO_ROOT);
  const implementTaskId = `bl-${changeId}--${implementSuffix}`;
  const mergeTaskId = `bl-${changeId}--merge`;
  const mk = (taskId, kind) => createTask({
    taskId,
    waveId: wave.waveId,
    changeId,
    repo: REPO_ROOT,
    baseSha,
    branch: "drive/landing-truthful",
    fileWhitelist: ["scripts/", "lib/"],
    acceptance: [{ id: "fixture", kind: "command-succeeds", command: "true" }],
    kind,
    card: { source: { tide: { runCwd: REPO_ROOT } } },
  });
  mk(implementTaskId, "implement");
  mk(mergeTaskId, "review");
  taskTransitionById(implementTaskId, "ready", { reason: "fixture" });
  completeTask(implementTaskId, { gate: fullGate() });
  taskTransitionById(mergeTaskId, "ready", { reason: "fixture" });
  // 夹具必须自带一个未跟踪的改动文件：gate 的 file-whitelist/lint 依赖
  // changedFiles（git diff baseSha + untracked）。干净树上 changedFiles=null，
  // 这两项判 unknown → 整闸 unknown，e2e 永远走不到 merge settle 判词。
  // （旧写法靠作者当时脏工作树偶然供电，CI/干净克隆上必红。）
  const fixtureFile = path.join(REPO_ROOT, `tide-landing-e2e-fixture-${process.pid}.md`);
  writeFileSync(fixtureFile, "# e2e fixture (untracked; removed in finally)\n");
  return { dir, dbFile, verdictFile, changeId, implementTaskId, mergeTaskId, fixtureFile };
}

// 公开快照 CI 不装 openspec CLI（workflow 没有全局安装步骤）：gate 的 openspec
// 探针回 unknown → 整个闸 unknown → e2e 两个用例 exit 2 全红（2026-12-23 unit
// shard 8/8 实测）。e2e 判的是 merge 落地判据，不是 openspec 校验本身：PATH 上
// 找不到 openspec 时把最小 validate 桩放进 fx.dir/bin 前置到 PATH，只对夹具
// change 回 valid:true；本机装了真 CLI 时 PATH 原样不动。
function e2ePathWithOpenspecStub(fx) {
  const dirs = String(process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const hasReal = dirs.some((d) => {
    try { accessSync(path.join(d, "openspec"), constants.X_OK); return true; } catch { return false; }
  });
  if (hasReal) return process.env.PATH ?? "";
  const binDir = path.join(fx.dir, "bin");
  mkdirSync(binDir, { recursive: true });
  writeFileSync(path.join(binDir, "openspec"), [
    "#!/bin/sh",
    "# fixture stub: gate openspec probe only needs a JSON verdict for the fixture change",
    'if [ "$1" = "validate" ]; then',
    '  printf \'{"items":[{"id":"%s","valid":true}]}\\n\' "$2"',
    "  exit 0",
    "fi",
    "exit 0",
    "",
  ].join("\n"), { mode: 0o755 });
  return `${binDir}${path.delimiter}${process.env.PATH ?? ""}`;
}

function runE2eRegate(fx, taskId) {
  const res = spawnSync(process.execPath, [
    new URL("./tide-regate.mjs", import.meta.url).pathname,
    taskId,
    "--role", "coordinator", "--override-reason", "fixture: e2e merge landing gate",
    "--db", fx.dbFile,
  ], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 120_000,
    env: {
      ...process.env,
      PATH: e2ePathWithOpenspecStub(fx),
      TIDE_DB: fx.dbFile,
      TIDE_CI_VERDICT_FILE: fx.verdictFile,
      TIDE_WAIVE_EVAL: "1",
    },
  });
  return { code: res.status, out: `${res.stdout ?? ""}${res.stderr ?? ""}` };
}

test("end-to-end 负例：真进程 regate 对 merge 卡，gate pass 但交付无落地证据 → 卡不 done", () => {
  // 用一个没有交付历史的 task id：本仓真实的 1.1 交付已经在 gitee/main 上，
  // 拿它当负例会被主题读法正确识别为已落地（那是真阳性，不是假收口）。
  const fx = makeE2eLedger({ implementSuffix: "e2e-no-such-delivery" });
  try {
    const r = runE2eRegate(fx, fx.mergeTaskId);
    assert.equal(r.code, 0, `gate must pass; got ${r.code}:\n${r.out}`);
    assert.match(r.out, /merge settle refused/, r.out);
    assert.equal(getTask(fx.mergeTaskId).status, "ready", "merge 卡保持 ready");
  } finally {
    rmSync(fx.fixtureFile, { force: true });
    rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("end-to-end 正例：真进程 regate 对 merge 卡，交付 laneSha 是 gitee/main 祖先 → done", () => {
  const fx = makeE2eLedger();
  let tempMainRef = null;
  try {
    // 公开快照 CI 的 preview checkout 可能只有 origin/main 或仅 HEAD，没有 gitee
    // 远端（2026-12-23 CI shard8 实测）。tide-regate 的 deliveryLandedOnMain 按
    // [gitee/main, origin/main, main] 逐个试 ref；完全没有 main 引用时给夹具临时
    // 造一个指向 HEAD 的 gitee/main，测完即删，避免依赖 CI checkout 的 ref 形状。
    const mainRef = ["gitee/main", "origin/main", "main"].find((ref) => {
      try { git(["rev-parse", "--verify", `${ref}^{commit}`], REPO_ROOT); return true; } catch { return false; }
    });
    if (!mainRef) {
      tempMainRef = "refs/remotes/gitee/main";
      git(["update-ref", tempMainRef, "HEAD"], REPO_ROOT);
    }
    const mainSha = git(["rev-parse", mainRef ?? "gitee/main"], REPO_ROOT);
    recordTaskEvent(fx.implementTaskId, DELIVERY_LAND_EVENT.landed, {
      detail: { laneSha: mainSha, mainSha, via: "ff" },
    });
    const r = runE2eRegate(fx, fx.mergeTaskId);
    assert.equal(r.code, 0, `gate must pass; got ${r.code}:\n${r.out}`);
    assert.match(r.out, /settled → done/, r.out);
    assert.equal(getTask(fx.mergeTaskId).status, "done");
  } finally {
    if (tempMainRef) {
      try { git(["update-ref", "-d", tempMainRef], REPO_ROOT); } catch { /* best effort */ }
    }
    rmSync(fx.fixtureFile, { force: true });
    rmSync(fx.dir, { recursive: true, force: true });
  }
});
