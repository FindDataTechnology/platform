#!/usr/bin/env node
// ── 同 change 卡级并发（openspec: tide-intra-change-parallel 1.1）─────────────
//
// 三组判据（acceptance.yaml A1/A2/A3 的 A1/A2 面）：
//   1. 正例：同 change 两张 needs 已满足、白名单不相交的卡 → 真台账两张都 claim
//      成功（并发 > 1），策略上限在第 4 张上生效；
//   2. 负例：白名单相交的两卡不并行（第二张 claim 具名拒绝 change_conflict）；
//   3. 红对照：把「change 有 running 卡即整 change 跳过」的旧写法装回选卡器，
//      正例必须变红——证明测试判的是本次修好的行为，而不是恒过的空壳。
//
// 边界：本测试真跑 better-sqlite3 台账（createWave/createTask/offerTask/claimTask
// 全是生产函数），不是构造 payload 断言对象。选卡侧读的是 `listActiveClaimSlices`
// 的真实行形状。
//
//   node --test scripts/test-tide-intra-change-parallel.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

const {
  configureWaveLedgerDb,
  createTask,
  createWave,
  getTask,
  listTaskEvents,
  offerTask,
  claimTask,
  startTask,
  settleTask,
  listActiveClaimSlices,
  intraChangeClaimVerdict,
  isTideCard,
} = await import("../lib/wave-ledger.js");
const { resolveChangeBatchPolicy } = await import("../lib/tide-policy.js");
const { planIntraChangeAdmission } = await import("./tide-run-backlog.mjs");

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tide-intra-change-"));
configureWaveLedgerDb(path.join(tmpRoot, "fleet.db"), { explicit: true });

let waveSeq = 0;
function freshWave() {
  waveSeq += 1;
  return createWave({ capacity: 8, customId: `intra-${process.pid}-${waveSeq}-${Date.now()}` }).waveId;
}

function card({ waveId, taskId, changeId, files = [], needs = [], kind = "implement", cardFields = {} }) {
  createTask({
    taskId,
    waveId,
    changeId,
    repo: tmpRoot,
    baseSha: "deadbeef",
    branch: "drive/test",
    fileWhitelist: files,
    acceptance: [{ id: `${taskId}-ok`, kind: "command-succeeds", target: "true" }],
    kind,
    needs,
    card: {
      source: {
        tide: {
          changeId,
          files,
          needs,
          kind,
          ...cardFields,
        },
      },
    },
  });
  const offered = offerTask(taskId);
  assert.equal(offered.ok, true, `offer ${taskId}: ${offered.code ?? ""}`);
  return getTask(taskId);
}

/** 把一张卡推到 running（= 真占一个槽）：claim + start，current 行留在台账。 */
function claimAndRun(taskId, agent) {
  const claimed = claimTask(taskId, { agent });
  assert.equal(claimed.ok, true, `claim ${taskId}: ${claimed.code ?? ""} ${claimed.error ?? ""}`);
  const started = startTask(taskId, { agent });
  assert.equal(started.ok, true, `start ${taskId}: ${started.code ?? ""}`);
}

function policyFor(changeId, override = null) {
  return resolveChangeBatchPolicy({ repoDir: tmpRoot, changeId, changeOverride: override, env: {}, home: tmpRoot });
}

/** 真并发 claim：在独立 node 进程里跑生产 claimTask（同库、同事务闸）。 */
function claimInChild({ dbFile, taskId, agent }) {
  const childUrl = pathToFileURL(path.resolve(import.meta.dirname, "../lib/wave-ledger.js")).href;
  const code = `
(async () => {
  const m = await import(${JSON.stringify(childUrl)});
  m.configureWaveLedgerDb(${JSON.stringify(dbFile)}, { explicit: true });
  const r = m.claimTask(${JSON.stringify(taskId)}, { agent: ${JSON.stringify(agent)} });
  process.stdout.write(JSON.stringify({ ok: r.ok, code: r.code ?? null }));
})().catch((e) => { console.error(e?.stack ?? e); process.exit(1); });
`;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (b) => { out += b; });
    child.stderr.on("data", (b) => { err += b; });
    child.on("close", (status) => {
      if (status !== 0) return reject(new Error(`child claim failed (${status}): ${err}`));
      try { resolve(JSON.parse(out.trim())); } catch (e) { reject(new Error(`child claim bad output: ${out} ${e}`)); }
    });
  });
}

test("A1 正例：同 change 白名单不相交的卡真并行进 running（并发 > 1）", () => {
  const waveId = freshWave();
  const changeId = "intra-a1";
  card({ waveId, taskId: "intra-a1--1.1", changeId, files: ["lib/a.js"] });
  card({ waveId, taskId: "intra-a1--1.2", changeId, files: ["lib/b.js"] });
  claimAndRun("intra-a1--1.1", "slot-1");
  claimAndRun("intra-a1--1.2", "slot-2");
  const running = listActiveClaimSlices({ repo: tmpRoot }).filter((s) => s.changeId === changeId);
  assert.equal(running.length, 2, `两卡必须同时在跑；实际 ${JSON.stringify(running)}`);
  assert.equal(getTask("intra-a1--1.2").status, "running");
});

test("A1 真并发（两进程）：同 change 不相交两卡各自由独立 claim 进程领到", async () => {
  const dbFile = path.join(tmpRoot, "fleet.db");
  const waveId = freshWave();
  const changeId = "intra-proc";
  card({ waveId, taskId: "intra-proc--1.1", changeId, files: ["lib/p1.js"] });
  card({ waveId, taskId: "intra-proc--1.2", changeId, files: ["lib/p2.js"] });
  const [a, b] = await Promise.all([
    claimInChild({ dbFile, taskId: "intra-proc--1.1", agent: "proc-1" }),
    claimInChild({ dbFile, taskId: "intra-proc--1.2", agent: "proc-2" }),
  ]);
  assert.deepEqual([a.ok, a.code], [true, null], JSON.stringify(a));
  assert.deepEqual([b.ok, b.code], [true, null], JSON.stringify(b));
  const running = listActiveClaimSlices({ repo: tmpRoot }).filter((s) => s.changeId === changeId);
  assert.equal(running.length, 2, `两进程必须都落 claim；实际 ${JSON.stringify(running)}`);
});

test("A1 上限：默认策略 3，第 4 张 claim 被 change_concurrency_cap 具名拒绝", () => {
  const waveId = freshWave();
  const changeId = "intra-cap";
  const policy = policyFor(changeId);
  assert.equal(policy.maxConcurrentCardsPerChange, 3, "默认上限必须是 3（lib/tide-policy.js）");
  for (const n of [1, 2, 3, 4]) {
    card({ waveId, taskId: `intra-cap--1.${n}`, changeId, files: [`lib/cap-${n}.js`] });
  }
  claimAndRun("intra-cap--1.1", "cap-1");
  claimAndRun("intra-cap--1.2", "cap-2");
  claimAndRun("intra-cap--1.3", "cap-3");
  const fourth = claimTask("intra-cap--1.4", { agent: "cap-4" });
  assert.equal(fourth.ok, false);
  assert.equal(fourth.code, "change_concurrency_cap");
  assert.equal(fourth.active, 3);
  assert.equal(fourth.maxConcurrentCardsPerChange, 3);
});

test("A2 负例：白名单相交的卡不并行（serialize，第二张 change_conflict）", () => {
  const waveId = freshWave();
  const changeId = "intra-a2";
  card({ waveId, taskId: "intra-a2--1.1", changeId, files: ["lib/shared.js"] });
  card({ waveId, taskId: "intra-a2--1.2", changeId, files: ["lib/shared.js", "lib/other.js"] });
  claimAndRun("intra-a2--1.1", "ser-1");
  const second = claimTask("intra-a2--1.2", { agent: "ser-2" });
  assert.equal(second.ok, false, "白名单相交必须拒绝并行");
  assert.equal(second.code, "change_conflict");
  assert.deepEqual(second.intersecting, ["lib/shared.js"]);
  assert.equal(getTask("intra-a2--1.2").status, "offered", "被拒的卡留 offered，等第一张 done");
  // 前一张 settle 后，第二张才能领——serialize 的另一半。
  const settled = settleTask("intra-a2--1.1", { agent: "ser-1", reason: "ok" });
  assert.equal(settled.ok, true);
  claimAndRun("intra-a2--1.2", "ser-2");
  assert.equal(getTask("intra-a2--1.2").status, "running");
});

test("A2 负例（不同 change 不互相挡）：同文件白名单但 change 不同，可并行", () => {
  const waveId = freshWave();
  card({ waveId, taskId: "intra-other--1.1", changeId: "intra-other-a", files: ["lib/x.js"] });
  card({ waveId, taskId: "intra-other--1.2", changeId: "intra-other-b", files: ["lib/x.js"] });
  claimAndRun("intra-other--1.1", "o-1");
  claimAndRun("intra-other--1.2", "o-2");
});

test("收窄面：直接 createTask 的旧行没有 source.tide，不参与新闸（保留原簇锁语义）", () => {
  const waveId = freshWave();
  const changeId = "intra-legacy";
  createTask({
    taskId: "intra-legacy--1.1",
    waveId,
    changeId,
    repo: tmpRoot,
    baseSha: "deadbeef",
    branch: "drive/test",
    fileWhitelist: ["lib/legacy.js"],
    acceptance: [{ id: "legacy-ok", kind: "command-succeeds", target: "true" }],
    card: { schema: "run-card/1" },
  });
  createTask({
    taskId: "intra-legacy--1.2",
    waveId,
    changeId,
    repo: tmpRoot,
    baseSha: "deadbeef",
    branch: "drive/test",
    fileWhitelist: ["lib/legacy.js"],
    acceptance: [{ id: "legacy-ok-2", kind: "command-succeeds", target: "true" }],
    card: { schema: "run-card/1" },
  });
  assert.equal(offerTask("intra-legacy--1.1").ok, true);
  assert.equal(offerTask("intra-legacy--1.2").ok, true);
  claimAndRun("intra-legacy--1.1", "legacy-1");
  // 同 change、同白名单，但两行都不是 tide 卡：新闸不参与 ⇒ 第二张照旧能领。
  claimAndRun("intra-legacy--1.2", "legacy-2");
  const legacy = { taskId: "legacy-row", fileWhitelist: ["lib/legacy.js"], card: { schema: "run-card/1" } };
  assert.equal(isTideCard(legacy.card), false);
  const tide = { taskId: "tide-row", card: { source: { tide: { files: ["lib/x.js"] } } } };
  assert.equal(isTideCard(tide.card), true);
  const verdict = intraChangeClaimVerdict({
    task: { taskId: "legacy-row", changeId: "legacy", fileWhitelist: ["lib/legacy.js"] },
    peers: [{ taskId: "legacy-peer", changeId: "legacy", status: "running", fileWhitelist: ["lib/legacy.js"] }],
  });
  // 纯裁决本身仍保守（它不读 card）；「谁参与」由 claimTask 的 isTideCard 收窄。
  assert.equal(verdict.ok, false);
  assert.equal(verdict.code, "change_conflict");
});

test("策略真读：change 级 override 改上限（白名单内），第 2 张按 1 的上限拒绝", () => {
  const waveId = freshWave();
  const changeId = "intra-override";
  const override = { maxConcurrentCardsPerChange: 1 };
  const policy = policyFor(changeId, override);
  assert.equal(policy.maxConcurrentCardsPerChange, 1);
  assert.equal(policy.conflictPolicy, "serialize");
  card({ waveId, taskId: "intra-override--1.1", changeId, files: ["lib/o1.js"], cardFields: { intraChangePolicy: override } });
  card({ waveId, taskId: "intra-override--1.2", changeId, files: ["lib/o2.js"], cardFields: { intraChangePolicy: override } });
  claimAndRun("intra-override--1.1", "ov-1");
  const second = claimTask("intra-override--1.2", { agent: "ov-2" });
  assert.equal(second.ok, false);
  assert.equal(second.code, "change_concurrency_cap");
  assert.equal(second.maxConcurrentCardsPerChange, 1);
  // 被拒的覆盖必须点名：tide-policy 不把 conflictPolicy 放进 change 白名单。
  const rejected = policyFor(changeId, { conflictPolicy: "merge-card" });
  assert.ok(rejected.overrideRejected.includes("conflictPolicy"));
  assert.equal(rejected.conflictPolicy, "serialize");
});

test("策略真读：<repo>/.tide/policy.json 的 change 具名 profile 生效，且不改仓库 profile 选择器", () => {
  const repo = fs.mkdtempSync(path.join(tmpRoot, "repo-"));
  fs.mkdirSync(path.join(repo, ".tide"), { recursive: true });
  fs.writeFileSync(path.join(repo, ".tide", "policy.json"), JSON.stringify({
    version: 1,
    profile: "ui",
    profiles: {
      ui: { batch: { maxConcurrentCardsPerChange: 2 } },
      "intra-profile": { batch: { maxConcurrentCardsPerChange: 1 } },
    },
  }));
  // No change id → repo selector wins (ui).
  const res = resolveChangeBatchPolicy({ repoDir: repo, env: {}, home: tmpRoot });
  assert.equal(res.maxConcurrentCardsPerChange, 2);
  assert.equal(res.profile, "ui");
  assert.equal(res.conflictPolicy, "serialize");
  // Change id WITH a profile → that profile wins.
  const byChange = resolveChangeBatchPolicy({ repoDir: repo, changeId: "intra-profile", env: {}, home: tmpRoot });
  assert.equal(byChange.maxConcurrentCardsPerChange, 1);
  assert.equal(byChange.profile, "intra-profile");
  // Change id WITHOUT a profile → repo selector is preserved (not erased).
  const noProfile = resolveChangeBatchPolicy({ repoDir: repo, changeId: "some-other-change", env: {}, home: tmpRoot });
  assert.equal(noProfile.maxConcurrentCardsPerChange, 2);
  assert.equal(noProfile.profile, "ui");
});

test("选卡预演（真台账行）：同拍放行不相交的两张、挡住相交的那张，旧写法则一张都不放", () => {
  const waveId = freshWave();
  const changeId = "intra-plan";
  card({ waveId, taskId: "intra-plan--1.1", changeId, files: ["lib/p1.js"] });
  card({ waveId, taskId: "intra-plan--1.2", changeId, files: ["lib/p2.js"] });
  const third = card({ waveId, taskId: "intra-plan--1.3", changeId, files: ["lib/p1.js"] });
  claimAndRun("intra-plan--1.1", "plan-1");
  const offers = [getTask("intra-plan--1.2"), getTask("intra-plan--1.3")];
  const activeSlices = listActiveClaimSlices({ repo: tmpRoot }).filter((s) => s.changeId === changeId);
  assert.equal(activeSlices.length, 1, "台账里必须真有第一张在跑");
  const plan = planIntraChangeAdmission({
    offers,
    activeSlices,
    policyOf: () => policyFor(changeId),
    verdictOf: intraChangeClaimVerdict,
  });
  assert.deepEqual(plan.admitted.map((o) => o.taskId), ["intra-plan--1.2"]);
  assert.deepEqual(plan.deferred.map((d) => [d.taskId, d.reason]), [["intra-plan--1.3", "change_conflict"]]);
  // 旧写法逐字复述：sliceRound/drive 的 in-flight 守卫对「change 有 running 卡
  // 或活 runner」整 change 跳过。同一批真行喂给旧规则，正例必须一张都不放。
  const legacyInFlight = (change) => activeSlices.some((s) => s.changeId === change);
  const legacyAdmitted = offers.filter((o) => !legacyInFlight(o.changeId));
  assert.equal(legacyAdmitted.length, 0, "旧写法必须一张都不放——红对照");
  // merge 卡不吃批内上限：它在任何在跑卡存在时仍可被选。
  const mergeOffer = { ...third, taskId: "bl-intra-plan--merge", kind: "review", card: { source: { tide: { role: "tide-steward", files: ["openspec/changes/intra-plan/"] } } } };
  const withMerge = planIntraChangeAdmission({
    offers: [mergeOffer],
    activeSlices,
    policyOf: () => policyFor(changeId),
    verdictOf: intraChangeClaimVerdict,
  });
  assert.deepEqual(withMerge.admitted.map((o) => o.taskId), ["bl-intra-plan--merge"]);
});

test("裁决事件可读：被拒的第 4 张有 change_concurrency_cap 的 claim 事件路径", () => {
  const waveId = freshWave();
  const changeId = "intra-events";
  const override = { maxConcurrentCardsPerChange: 1 };
  card({ waveId, taskId: "intra-events--1.1", changeId, files: ["lib/e1.js"], cardFields: { intraChangePolicy: override } });
  card({ waveId, taskId: "intra-events--1.2", changeId, files: ["lib/e2.js"], cardFields: { intraChangePolicy: override } });
  claimAndRun("intra-events--1.1", "ev-1");
  const rejected = claimTask("intra-events--1.2", { agent: "ev-2" });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.maxConcurrentCardsPerChange, 1);
  // 被拒这件事必须有可读路径：卡仍 offered，且第一张的 claim 行还在台账里。
  assert.equal(getTask("intra-events--1.2").status, "offered");
  assert.equal(listActiveClaimSlices({ repo: tmpRoot }).filter((s) => s.changeId === changeId).length, 1);
  assert.ok(listTaskEvents("intra-events--1.1").some((e) => e.kind === "task.claimed"));
});

test("接线：runner 在交付提交之后、前滚 main 之前真调小步集成，并把冲突改成 blocked", () => {
  const pumpSrc = fs.readFileSync(path.resolve(import.meta.dirname, "tide-run-backlog.mjs"), "utf8");
  assert.ok(
    pumpSrc.includes("const integrated = integrateDelivery({"),
    "runner 必须直接接入小步合入器（不是只活在 lib 里，也不在接线处重造一份判定）",
  );
  const integrateIdx = pumpSrc.indexOf("const integrated = integrateDelivery({");
  const landIdx = pumpSrc.indexOf("landTaskDelivery({");
  assert.ok(integrateIdx > 0, "runner 必须有小步集成接线块");
  assert.ok(landIdx > integrateIdx, "小步集成必须排在前滚 main 之前（批内先合，收口再落 main）");
  assert.match(pumpSrc, /await Promise\.all\(toDispatch\.map\(\(task\) => dispatchOneCard\(task\)\)\)/, "同 change admitted 卡必须真并发派发（Promise.all），不能顺序 await");
  assert.match(pumpSrc, /workbenchRef: dispatchConcurrent \?/, "并发派卡的 claim workbenchRef 必须按卡区分，否则 workbench_busy 会误挡");
  assert.match(pumpSrc, /withLandingLock\(\(\) => landTaskDelivery\(/, "并发落 main 必须经 landing 串行锁");
  assert.ok(
    pumpSrc.includes("blockTaskForIntegrationConflict(task.taskId"),
    "冲突必须走台账写面把该卡标 blocked（不是只打印一行）",
  );
  // 集成冲突挡住的那张卡不许绕过集成分支直接前滚 main（那会让批在 main 上
  // 先落地、冲突面被掩盖）。
  assert.ok(
    pumpSrc.includes("if (integrationBlocked)") && pumpSrc.includes("本轮跳过 main 前滚"),
    "集成 blocked 的卡必须跳过 main 前滚，且理由具名",
  );
  const conflictIdx = pumpSrc.indexOf('if (integrated.action === "conflict" || integrated.action === "failed")');
  const flagIdx = pumpSrc.indexOf("integrationBlocked = true;", conflictIdx);
  assert.ok(conflictIdx > 0 && flagIdx > conflictIdx, "集成冲突/失败必须无条件跳过 main 前滚（done 卡同样不绕过集成分支）");
  const blockIdx = pumpSrc.indexOf('if (integrated.action === "conflict") {', conflictIdx);
  assert.ok(blockIdx > conflictIdx, "只有真冲突才把卡改判 blocked；集成器自身失败只具名，不冤枉卡");
});

// ── 1.2：卡 done 即小步合入 drive/<change>（真 git + 真台账）──────────────
//
// 判据（spec Scenario「首张卡 done 即合入」）：
//   正例：首张卡 done（其余卡仍在跑）→ 交付进入 drive/<change>，台账出现
//         task.delivery_integrated；分支真的前进了（判事的一环是真 ref，不是返回值）。
//   冲突：交付与分支改动相交 → 分支不动（点名为证据），卡标 blocked 并留
//         task.delivery_integrated_conflict（具名 files）。
//
// 不是构造 payload 断言对象：真跑 git（bare 远端 + 两棵 worktree），真跑
// better-sqlite3 台账（createTask/offer/claim/settle/blockTaskForIntegrationConflict
// 全是生产函数）。

const { execFileSync } = await import("node:child_process");
const { integrateDelivery, driveBranchFor } = await import("../lib/delivery-land.js");
const { blockTaskForIntegrationConflict, completeTask, recordTaskEvent } = await import("../lib/wave-ledger.js");

function resolveGitBin() {
  const candidates = [
    process.env.TIDE_GIT_BIN,
    ...String(process.env.PATH ?? "").split(path.delimiter).filter(Boolean).map((d) => path.join(d, "git")),
    "/opt/homebrew/bin/git",
    "/usr/local/bin/git",
    "/usr/bin/git",
    "/bin/git",
  ].filter(Boolean);
  for (const candidate of candidates) {
    try { fs.accessSync(candidate, fs.constants.X_OK); return candidate; } catch { /* next */ }
  }
  return "git";
}
const GIT_BIN = resolveGitBin();
const GIT_ENV = (() => {
  const e = { ...process.env };
  for (const k of Object.keys(e)) if (k.startsWith("GIT_")) delete e[k];
  return e;
})();
function gitIn(args, cwd = null) {
  return execFileSync(GIT_BIN, cwd ? ["-C", cwd, ...args] : args, {
    encoding: "utf8",
    env: GIT_ENV,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

/**
 * 真 git fixture：一个 bare 远端当 drive 分支的真源，一棵 lane worktree 带交付，
 * 一棵 main 检出推进基线。
 *   scenario=disjoint：lane 交付 lib/first.js，drive 分支已有一个 lib/other.js 提交 → 可合
 *   scenario=conflict：lane 交付 lib/first.js，drive 分支已改同一文件 → 冲突
 */
function makeDriveFixture({ scenario = "disjoint" } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tide-intra-drive-"));
  const remote = path.join(root, "origin.git");
  const repo = path.join(root, "repo");
  const lane = path.join(root, "lane");
  const changeId = "tide-intra-drive-fixture";
  const branch = driveBranchFor(changeId);
  gitIn(["init", "--bare", "-q", remote]);
  fs.mkdirSync(repo);
  gitIn(["init", "-q", "-b", "main"], repo);
  gitIn(["config", "user.name", "tide-test"], repo);
  gitIn(["config", "user.email", "tide-test@example.invalid"], repo);
  fs.writeFileSync(path.join(repo, "base.txt"), "base\n");
  gitIn(["add", "base.txt"], repo);
  gitIn(["commit", "-q", "-m", "base"], repo);
  gitIn(["remote", "add", "origin", remote], repo);
  gitIn(["push", "-q", "origin", "main:refs/heads/main"], repo);

  // 集成分支先有一个提交（模拟「前一张卡已经合入」）。
  // 用 bare 远端建分支（不在主仓检出它）：主仓的集成是 via ref，lane 才检出它。
  gitIn(["push", "-q", "origin", "main:refs/heads/" + branch], repo);
  const driveWork = path.join(root, "drivework");
  fs.mkdirSync(driveWork);
  gitIn(["init", "-q", "-b", branch], driveWork);
  gitIn(["config", "user.name", "tide-test"], driveWork);
  gitIn(["config", "user.email", "tide-test@example.invalid"], driveWork);
  gitIn(["fetch", "-q", remote, `refs/heads/${branch}`], driveWork);
  gitIn(["reset", "-q", "--hard", "FETCH_HEAD"], driveWork);
  if (scenario === "conflict") {
    fs.mkdirSync(path.join(driveWork, "lib"), { recursive: true });
    fs.writeFileSync(path.join(driveWork, "lib", "first.js"), "from first card\n");
  } else {
    fs.mkdirSync(path.join(driveWork, "lib"), { recursive: true });
    fs.writeFileSync(path.join(driveWork, "lib", "other.js"), "from first card\n");
  }
  gitIn(["add", "-A"], driveWork);
  gitIn(["commit", "-q", "-m", "first card delivery"], driveWork);
  gitIn(["push", "-q", remote, `${branch}:refs/heads/${branch}`], driveWork);
  const driveBefore = gitIn(["rev-parse", "HEAD"], driveWork);
  gitIn(["fetch", "-q", remote, `refs/heads/${branch}:refs/heads/${branch}`], repo);

  // lane worktree：交付第二张卡（disjoint 改别的文件；conflict 改同一文件）。
  gitIn(["worktree", "add", "-q", "-b", "tide/lane-fixture", lane, "main"], repo);
  gitIn(["config", "user.name", "tide-lane"], lane);
  gitIn(["config", "user.email", "tide-lane@example.invalid"], lane);
  fs.mkdirSync(path.join(lane, "lib"), { recursive: true });
  fs.writeFileSync(path.join(lane, "lib", "first.js"), scenario === "conflict" ? "from second card\n" : "second card\n");
  gitIn(["add", "lib/first.js"], lane);
  gitIn(["commit", "-q", "-m", "second card delivery"], lane);
  const deliverySha = gitIn(["rev-parse", "HEAD"], lane);

  return {
    root,
    remote,
    repo,
    driveWork,
    lane,
    branch,
    changeId,
    driveBefore,
    deliverySha,
    driveBranch: () => gitIn(["rev-parse", `refs/heads/${branch}`], repo),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function integrationCard({ waveId, taskId, changeId, files }) {
  card({ waveId, taskId, changeId, files });
  return getTask(taskId);
}

test("A3 正例：首张 done 即合入 drive/<change>（真 ref 前进 + 具名事件），不等其余卡", () => {
  const fx = makeDriveFixture({ scenario: "disjoint" });
  try {
    const waveId = freshWave();
    integrationCard({ waveId, taskId: "intra-a3--1.1", changeId: fx.changeId, files: ["lib/first.js"] });
    // 第二张卡还在跑：证明小步合入不等全卡 done。
    integrationCard({ waveId, taskId: "intra-a3--1.2", changeId: fx.changeId, files: ["lib/second.js"] });
    claimAndRun("intra-a3--1.1", "a3-1");
    claimAndRun("intra-a3--1.2", "a3-2");
    assert.equal(getTask("intra-a3--1.2").status, "running", "第二张必须仍在跑（不是「全卡 done 才第一次合」）");

    // 交付 = 第一张卡 done 的提交；把第一张卡推到 ready 后再写 blocked 判定。
    settleTask("intra-a3--1.1", { agent: "a3-1", reason: "ok" });
    assert.equal(getTask("intra-a3--1.1").status, "ready");

    const events = [];
    const res = integrateDelivery({
      taskId: "intra-a3--1.1",
      changeId: fx.changeId,
      delivery: { committed: true, sha: fx.deliverySha, files: ["lib/first.js"] },
      cwd: fx.repo,
      remote: fx.remote,
      recordEvent: (id, kind, opts) => {
        events.push({ id, kind, detail: opts?.detail });
        recordTaskEvent(id, kind, opts);
      },
    });
    assert.equal(res.action, "cherry-pick", JSON.stringify(res));
    // 判事的一环：drive 分支真的前进了，且新 tip 含第二张卡的交付文件。
    const driveAfter = fx.driveBranch();
    assert.notEqual(driveAfter, fx.driveBefore, "drive/<change> ref 必须前进");
    assert.equal(gitIn(["show", `${fx.branch}:lib/first.js`], fx.repo), "second card", "交付字节必须真进分支");
    assert.ok(gitIn(["show", `${fx.branch}:lib/other.js`], fx.repo).length > 0, "前一张卡的交付必须还在（增量合并）");

    // 台账：具名事件可读（不是只活在返回值里）。
    assert.equal(events.length, 1);
    assert.equal(events[0].kind, "task.delivery_integrated");
    assert.equal(events[0].detail.branch, fx.branch);
    assert.equal(events[0].detail.via, "cherry-pick");
    assert.ok(listTaskEvents("intra-a3--1.1").some((e) => e.kind === "task.delivery_integrated"), "事件必须落进真台账");
    // 第二张卡不受影响。
    assert.equal(getTask("intra-a3--1.2").status, "running");

    // 幂等重放：同一交付再合一次 = already，不再移动 ref。
    const again = integrateDelivery({
      taskId: "intra-a3--1.1",
      changeId: fx.changeId,
      delivery: { committed: true, sha: fx.deliverySha, files: ["lib/first.js"] },
      cwd: fx.repo,
      recordEvent: () => {},
    });
    assert.equal(again.action, "already", JSON.stringify(again));
    assert.equal(fx.driveBranch(), driveAfter, "重放不得再次推进 ref");
  } finally {
    fx.cleanup();
  }
});

test("A3 冲突：交付与集成分支相交 → 分支不动（具名文件）、卡标 blocked、冲突事件可读", () => {
  const fx = makeDriveFixture({ scenario: "conflict" });
  try {
    const waveId = freshWave();
    integrationCard({ waveId, taskId: "intra-a3c--1.1", changeId: fx.changeId, files: ["lib/first.js"] });
    claimAndRun("intra-a3c--1.1", "a3c-1");
    settleTask("intra-a3c--1.1", { agent: "a3c-1", reason: "ok" });
    assert.equal(getTask("intra-a3c--1.1").status, "ready");

    const res = integrateDelivery({
      taskId: "intra-a3c--1.1",
      changeId: fx.changeId,
      delivery: { committed: true, sha: fx.deliverySha, files: ["lib/first.js"] },
      cwd: fx.repo,
      recordEvent: (id, kind, opts) => recordTaskEvent(id, kind, opts),
    });
    assert.equal(res.action, "conflict", JSON.stringify(res));
    assert.ok((res.files ?? []).includes("lib/first.js"), `冲突文件必须点名 lib/first.js；实际 ${JSON.stringify(res.files)}`);
    // 判事的一环：分支没动，也没留下 cherry-pick 中断态。
    assert.equal(fx.driveBranch(), fx.driveBefore, "冲突时分支必须不动");
    assert.equal(gitIn(["status", "--porcelain"], fx.repo), "", "冲突后不得留下中断态");

    // 卡标 blocked 并具名：事件 + 状态机两条读面都要有。
    const blocked = blockTaskForIntegrationConflict("intra-a3c--1.1", {
      branch: fx.branch,
      files: res.files,
      laneSha: fx.deliverySha,
      error: res.reason,
    });
    assert.equal(blocked.ok, true, JSON.stringify(blocked));
    assert.equal(blocked.transitioned, true);
    assert.equal(getTask("intra-a3c--1.1").status, "blocked");
    const conflictEvent = listTaskEvents("intra-a3c--1.1").find((e) => e.kind === "task.delivery_integrated_conflict");
    assert.ok(conflictEvent, "必须有一条具名冲突事件");
    assert.deepEqual(conflictEvent.detail.files, ["lib/first.js"]);
    assert.equal(conflictEvent.detail.branch, fx.branch);
    assert.ok(listTaskEvents("intra-a3c--1.1").some((e) => e.kind === "task.transition" && e.detail?.from === "ready" && e.detail?.to === "blocked"), "ready→blocked 必须留 transition 事件");
  } finally {
    fx.cleanup();
  }
});

test("A3 生产形态：lane 的 drive/<change> 就是集成分支 → 合入器验祖先链后记「已集成」，不重复合并", () => {
  const fx = makeDriveFixture({ scenario: "disjoint" });
  try {
    // 把 lane 切到集成分支上（复刻 drive 派发的真实形态）。
    gitIn(["checkout", "-q", fx.branch], fx.lane);
    // 交付就在这条分支上产生（lane 的 HEAD 即集成分支 HEAD）。
    fs.writeFileSync(path.join(fx.lane, "lib", "first.js"), "committed on the drive branch\n");
    gitIn(["add", "lib/first.js"], fx.lane);
    gitIn(["commit", "-q", "-m", "delivery on drive branch"], fx.lane);
    const onBranchSha = gitIn(["rev-parse", "HEAD"], fx.lane);
    const events = [];
    const res = integrateDelivery({
      taskId: "intra-a3p--1.1",
      changeId: fx.changeId,
      delivery: { committed: true, sha: onBranchSha },
      cwd: fx.lane,
      recordEvent: (id, kind, opts) => events.push({ id, kind, detail: opts?.detail }),
    });
    assert.equal(res.action, "already", JSON.stringify(res));
    assert.equal(res.branch, fx.branch);
    assert.equal(events.length, 1, "必须且只写一条已集成事件");
    assert.equal(events[0].kind, "task.delivery_integrated");
    assert.equal(events[0].detail.via, "lane_is_integration_branch");
    // 不同 change → 不同分支名（不会串到别人的集成线上）。
    assert.notEqual(driveBranchFor("tide-intra-other"), fx.branch);
  } finally {
    fx.cleanup();
  }
});

test("A3 done 是既成事实：集成冲突不翻案 done，但事件照写（blocked:false 可读）", () => {
  const fx = makeDriveFixture({ scenario: "conflict" });
  try {
    const waveId = freshWave();
    integrationCard({ waveId, taskId: "intra-a3d--1.1", changeId: fx.changeId, files: ["lib/first.js"] });
    claimAndRun("intra-a3d--1.1", "a3d-1");
    settleTask("intra-a3d--1.1", { agent: "a3d-1", reason: "ok" });
    // 直接给一个 pass gate 让 completeTask 把卡推进 done（与生产同一条写面）。
    const done = completeTask("intra-a3d--1.1", {
      gate: {
        verdict: "pass",
        checks: [
          { id: "file-whitelist", status: "pass" },
          { id: "ci", status: "not_applicable" },
          { id: "acceptance", status: "pass" },
          { id: "openspec", status: "pass" },
        ],
      },
    });
    assert.equal(done.ok, true, JSON.stringify(done));
    assert.equal(getTask("intra-a3d--1.1").status, "done");

    const res = blockTaskForIntegrationConflict("intra-a3d--1.1", {
      branch: fx.branch,
      files: ["lib/first.js"],
      laneSha: fx.deliverySha,
      error: "cherry_pick_failed",
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, "done_is_terminal");
    assert.equal(getTask("intra-a3d--1.1").status, "done", "done 不得被集成冲突翻案");
    assert.ok(listTaskEvents("intra-a3d--1.1").some((e) => e.kind === "task.delivery_integrated_conflict"), "事件仍必须可读");
  } finally {
    fx.cleanup();
  }
});

test("A3 护栏：drive 分支正被一棵脏工作树检出 → 不合、不改别人工作树，具名 holder_dirty", () => {
  const fx = makeDriveFixture({ scenario: "disjoint" });
  try {
    // 另开一棵工作树检出集成分支，并留一个未提交改动（= 正在干活的 lane）。
    const holder = path.join(fx.root, "holder");
    gitIn(["worktree", "add", "-q", holder, fx.branch], fx.repo);
    fs.writeFileSync(path.join(holder, "wip.txt"), "lane in flight\n");
    const holderHead = gitIn(["rev-parse", "HEAD"], holder);

    const events = [];
    const res = integrateDelivery({
      taskId: "intra-a3h--1.1",
      changeId: fx.changeId,
      delivery: { committed: true, sha: fx.deliverySha },
      cwd: fx.repo,
      recordEvent: (id, kind, opts) => events.push({ id, kind, detail: opts?.detail }),
    });
    assert.equal(res.action, "failed", JSON.stringify(res));
    assert.equal(res.reason, "holder_dirty");
    // 判事的一环：分支没前进；那棵工作树的 HEAD 与未提交文件都没被动过。
    assert.equal(fx.driveBranch(), fx.driveBefore, "分支必须不动");
    assert.equal(gitIn(["rev-parse", "HEAD"], holder), holderHead, "持有者的 HEAD 不得被推进");
    assert.equal(gitIn(["status", "--porcelain"], holder), "?? wip.txt", "在途文件必须原样保留");
    assert.equal(events.length, 1);
    assert.equal(events[0].kind, "task.delivery_integrated_failed");
    assert.equal(events[0].detail.reason, "holder_dirty");
  } finally {
    fx.cleanup();
  }
});

// ── 1.2 补：失败路径不许静默（ref CAS 连抢不上）────────────────────────────
//
// 合入器的每条失败路径都必须落具名事件：`ref_race_exhausted` 曾经只返回
// `action:"failed"` 而不写台账——读者看到「分支没动」，却没有任何一条事件说明
// 为什么。这里用注入 exec 真走一遍「每拍 update-ref 都被别人抢先」的有界重试，
// 断言：①重试有界（3 次就停，不无限重试）；②事件真的记了，且具名 reason。
test("A3 护栏：ref CAS 连续被抢 → 有界重试后 ref_race_exhausted 具名落痕（不静默）", () => {
  let updateRefCalls = 0;
  const exec = (_bin, args = []) => {
    // gexec 的形状是 ["-C", cwd, <sub>, ...]；丢掉前导定位参数再按子命令模拟。
    const joined = args.slice(2).join(" ");
    if (joined === "branch --show-current") return "lane-work\n";
    if (/^rev-parse --verify --quiet refs\/heads\/drive\//.test(joined)) return "tipship\n";
    if (joined === "rev-parse HEAD") return "newtip\n";
    if (/^rev-parse \S+\^$/.test(joined)) return "baseship\n";
    if (/^merge-base --is-ancestor /.test(joined)) throw new Error("not an ancestor");
    if (/^show /.test(joined)) throw new Error("no patch-id source"); // → 不是重放
    if (/^worktree add /.test(joined)) return "";
    if (joined === "worktree list --porcelain") return ""; // 没有持有者
    if (/^worktree remove /.test(joined)) return "";
    if (/cherry-pick /.test(joined)) return ""; // 内容不相交，合得进去
    if (/^update-ref /.test(joined)) {
      updateRefCalls += 1;
      const err = new Error("cannot lock ref");
      // 真 git 的文案：别人先把分支推进了，CAS 的旧值对不上。
      err.stderr = "error: cannot lock ref 'refs/heads/drive/intra-race': is at 1111111 but expected 2222222";
      throw err;
    }
    throw new Error(`unexpected git call in mock: ${joined}`);
  };

  const events = [];
  const res = integrateDelivery({
    taskId: "intra-race--1.1",
    changeId: "intra-race",
    delivery: { committed: true, sha: "deliverysha" },
    cwd: "/nonexistent-mock-tree",
    exec,
    recordEvent: (id, kind, opts) => events.push({ id, kind, detail: opts?.detail }),
  });

  assert.equal(res.action, "failed", JSON.stringify(res));
  assert.equal(res.reason, "ref_race_exhausted", JSON.stringify(res));
  assert.equal(updateRefCalls, 3, "有界重试：MAX_INTEGRATE_ATTEMPTS=3，不许无限重试");
  assert.equal(events.length, 1, `失败必须且只落一条事件（实测 ${JSON.stringify(events)}）`);
  assert.equal(events[0].id, "intra-race--1.1");
  assert.equal(events[0].kind, "task.delivery_integrated_failed");
  assert.equal(events[0].detail.reason, "ref_race_exhausted", "事件必须具名到这一条失败路径");
  assert.equal(events[0].detail.branch, "drive/intra-race");
  assert.equal(events[0].detail.laneSha, "deliverysha");
});

// ── 1.2 补：tasks.yaml `policy:` 必须真到得了 claim 闸 ───────────────────────
//
// 读面（intraChangePolicyOf / intraPolicyFor）只认卡面 `source.tide.intraChangePolicy`。
// 建卡时若没人把 tasks.yaml 的 `policy:` 搬上卡面，这份 change 级覆盖就是死声明：
// 声明上限 1，claim 闸却按默认 3 放行。本用例正反两向：
//   正例：声明上限 1 → 卡面带戳 → 第二张被 change_concurrency_cap 拒，上限读作 1；
//   对照：同一形状未声明 → 无戳 → 第二张照常并行（默认 3），证明差异来自声明，
//         不是分支/change 名的巧合。
test("策略真读：tasks.yaml 卡上 `policy:` 经建卡落到 card.source.tide.intraChangePolicy，claim 闸按它判", async () => {
  const { intraChangePolicyStampOf, intraChangePolicyForPlan, planTaskEntryOf } = await import("./tide-run-backlog.mjs");
  const plan = {
    tasks: [
      { id: "1.1", kind: "implement", files: ["lib/a.js"], policy: { batch: { maxConcurrentCardsPerChange: 1 } } },
      { id: "1.2", kind: "implement", files: ["lib/b.js"] },
      { id: "1.3", kind: "implement", files: ["lib/c.js"], policy: "not-an-object" },
      { id: "1.4", kind: "implement", files: ["lib/d.js"], policy: { batch: { maxConcurrentCardsPerChange: "two" } } },
    ],
  };

  const stamp = intraChangePolicyStampOf(planTaskEntryOf(plan, "1.1"));
  assert.deepEqual(stamp, { batch: { maxConcurrentCardsPerChange: 1 } });
  assert.equal(intraChangePolicyStampOf(planTaskEntryOf(plan, "1.2")), null, "未声明不许凭空造覆盖");
  assert.equal(intraChangePolicyStampOf(planTaskEntryOf(plan, "1.3")), null, "形状不认（字符串）不搬");
  assert.equal(intraChangePolicyStampOf(planTaskEntryOf(plan, "1.4")), null, "上限不是正数不搬（交下层默认）");
  assert.equal(intraChangePolicyStampOf(planTaskEntryOf(plan, "9.9")), null, "找不到条目 = 无声明");
  // change 级摊平：声明在任一卡上 → 整个 change 生效；上限取最严的一份。
  assert.deepEqual(intraChangePolicyForPlan(plan), { batch: { maxConcurrentCardsPerChange: 1 } });
  assert.deepEqual(
    intraChangePolicyForPlan({ tasks: [{ id: "1", policy: { maxConcurrentCardsPerChange: 3 } }, { id: "2", policy: { maxConcurrentCardsPerChange: 2 } }] }),
    { batch: { maxConcurrentCardsPerChange: 2 } },
    "多份声明取最严，不许被宽的一份抬回去",
  );
  assert.equal(intraChangePolicyForPlan({ tasks: [{ id: "1" }, { id: "2" }] }), null, "整个 change 无声明 → 不写戳");
  assert.equal(intraChangePolicyForPlan(null), null);

  // 正例：声明在 1.1、摊平后两张卡都带戳 → 第二张按上限 1 被拒。
  const declaredChange = "intra-policy-declared";
  const waveId = freshWave();
  const planStamp = intraChangePolicyForPlan({ tasks: [
    { id: "1.1", policy: { batch: { maxConcurrentCardsPerChange: 1 } } },
    { id: "1.2" },
  ] });
  card({ waveId, taskId: "intra-pd--1.1", changeId: declaredChange, files: ["lib/a.js"], cardFields: { intraChangePolicy: planStamp } });
  card({ waveId, taskId: "intra-pd--1.2", changeId: declaredChange, files: ["lib/b.js"], cardFields: { intraChangePolicy: planStamp } });
  claimAndRun("intra-pd--1.1", "pd-1");
  const blockedClaim = claimTask("intra-pd--1.2", { agent: "pd-2" });
  assert.equal(blockedClaim.ok, false, "声明上限 1，第二张必须被拒");
  assert.equal(blockedClaim.code, "change_concurrency_cap");
  assert.equal(blockedClaim.maxConcurrentCardsPerChange, 1, "生效上限必须来自卡面声明，不是硬编码 3");

  // 旧写法（只给声明了的那张卡打戳、其余不写）在真实 claim 上放行——这正是
  // 「声明等于没写」的现场，留作对照，证明上一个断言判的是摊平这件事。
  const halfStamped = "intra-policy-half";
  card({ waveId, taskId: "intra-ph--1.1", changeId: halfStamped, files: ["lib/a.js"], cardFields: { intraChangePolicy: planStamp } });
  card({ waveId, taskId: "intra-ph--1.2", changeId: halfStamped, files: ["lib/b.js"] });
  claimAndRun("intra-ph--1.1", "ph-1");
  const leaked = claimTask("intra-ph--1.2", { agent: "ph-2" });
  assert.equal(leaked.ok, true, "只戳一张卡时，第二张按默认 3 照领（= 声明泄漏，摊平修的就是它）");

  // 对照：同一形状但整个 change 未声明 → 默认上限 3，第二张照常领到。
  const undeclaredChange = "intra-policy-undeclared";
  card({ waveId, taskId: "intra-pu--1.1", changeId: undeclaredChange, files: ["lib/a.js"] });
  card({ waveId, taskId: "intra-pu--1.2", changeId: undeclaredChange, files: ["lib/b.js"] });
  claimAndRun("intra-pu--1.1", "pu-1");
  const parallelClaim = claimTask("intra-pu--1.2", { agent: "pu-2" });
  assert.equal(parallelClaim.ok, true, `未声明的同形状必须照默认并行（${parallelClaim.code ?? ""}）`);
});
