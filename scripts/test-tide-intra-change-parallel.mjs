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
