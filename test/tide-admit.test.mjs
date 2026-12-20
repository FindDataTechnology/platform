// ── tide-admit.test.mjs ─────────────────────────────────────────────────────
//
// `tide admit` 是合并准入的 CLI 读面（openspec:expose-tide-merge-admission）。
// 判据（三证据：implement done∧gate pass、review pass、verify pass|env_gated_pending）
// 已经活在 `mergeGateFor` 里；这里钉的是「有没有读者」：
//
//   · 真台账（临时 sqlite，真 createTask/settleTask/completeTask/recordReview）
//   · 真 CLI 子进程（scripts/tide.mjs），断言的是退出码 + 输出字节 + task_events
//
// 不用 mock ledger：acceptance 的 `command-succeeds` 要的是这条命令真的绿，
// 而「构造 payload + 断言对象」证明不了 CLI 接线。
//
//   node --test test/tide-admit.test.mjs

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import * as ledger from "../lib/wave-ledger.js";
import { TIDE_GATE_CHECKS } from "../server/tide-task-fields.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TIDE = path.join(REPO, "scripts", "tide.mjs");
const PROBE = path.join(REPO, "scripts", "probe-merge-admission-compliance.mjs");
const CHANGE = "expose-tide-merge-admission";

const tmpDirs = [];
after(() => {
  for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
});

/** Point the in-process ledger at a throwaway sqlite file. */
function freshLedger() {
  const dir = mkdtempSync(path.join(tmpdir(), "tide-admit-"));
  tmpDirs.push(dir);
  const db = path.join(dir, "tide.db");
  ledger.configureWaveLedgerDb(db);
  return { dir, db };
}

/** Waves are ordered by created_at (ms); 5ms apart keeps "newest" unambiguous. */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The real gate shape `completeTask` requires: every required check named. */
function passingGate() {
  return {
    verdict: "pass",
    checks: TIDE_GATE_CHECKS.map((id) => ({ id, status: "pass", reason: null, evidence: {} })),
    missing: [],
  };
}

function newTask(waveId, { taskId, kind = "implement", changeId = CHANGE }) {
  return ledger.createTask({
    taskId,
    waveId,
    changeId,
    kind,
    repo: REPO,
    baseSha: "bcccb831eae305e7c85406c8c64a69df966e0500",
    branch: "tide/dogfood",
    fileWhitelist: ["scripts/tide.mjs"],
    acceptance: [{ id: "a1", kind: "command-succeeds" }],
    deliverable: kind === "implement" ? "required" : "none",
  });
}

/** queued → offered → leased → running → ready (the real transition chain). */
function toReady(taskId, agent = "w1") {
  ledger.offerTask(taskId);
  ledger.claimTask(taskId, { agent });
  ledger.startTask(taskId, { agent });
  const settled = ledger.settleTask(taskId, { agent, reason: "ok" });
  assert.equal(settled.ok, true, `settleTask(${taskId}): ${settled.code ?? settled.error ?? ""}`);
  assert.equal(ledger.getTask(taskId).status, "ready");
}

/** implement card that really finished its gate: done ∧ evidenceRef.verdict=pass. */
function doneImplement(waveId, taskId) {
  newTask(waveId, { taskId, kind: "implement" });
  toReady(taskId);
  const done = ledger.completeTask(taskId, { gate: passingGate() });
  assert.equal(done.ok, true, `completeTask(${taskId}): ${done.code ?? done.error ?? ""}`);
  assert.equal(ledger.getTask(taskId).status, "done");
}

/** review card with a task-scoped verdict row (the shape mergeGateFor reads). */
function reviewVerdict(waveId, taskId, verdict = "pass") {
  newTask(waveId, { taskId, kind: "review" });
  ledger.recordReview(waveId, {
    changeId: CHANGE,
    reviewer: "tide-reviewer",
    verdict,
    reasons: verdict === "block" ? ["2.1 与 spec 不符（夹具）"] : [],
    taskId,
  });
}

/** verify card whose gate says pass (a review verdict row also passes). */
function verifyPass(waveId, taskId) {
  newTask(waveId, { taskId, kind: "verify" });
  ledger.recordReview(waveId, { changeId: CHANGE, reviewer: "tide-verifier", verdict: "pass", taskId });
}

/** verify card left on the explicit env tail: evidenceRef.gateVerdict. */
function verifyEnvGated(waveId, taskId, tails = ["device-tail-1"]) {
  newTask(waveId, { taskId, kind: "verify" });
  ledger.offerTask(taskId);
  ledger.claimTask(taskId, { agent: "v1" });
  ledger.startTask(taskId, { agent: "v1" });
  // One settle only: it closes the claim AND writes the evidence the gate
  // reads (`evidenceRef.gateVerdict`). Settling twice is claim_not_active.
  const settled = ledger.settleTask(taskId, {
    agent: "v1",
    reason: "ok",
    evidenceRef: { gateVerdict: "env_gated_pending", envGatedPending: { taskIds: tails } },
  });
  assert.equal(settled.ok, true, `settleTask(${taskId}): ${settled.code ?? settled.error ?? ""}`);
}

/** The real wrapper, against the throwaway ledger.
 *
 *  `env` carries the archive fixture root when a case needs one: the public
 *  snapshot prunes `openspec/changes/` wholesale (see resolveOpenspecRoots'
 *  seam note), so an admit case whose PREDICATE is "an archived change answers
 *  ｜已归档" must own its archive directory instead of leaning on this repo's —
 *  leaning on it is green locally and red on the only tree CI sees
 *  (measured 2026-12-19, unit shard 3). */
function runAdmit(args, dbFile, env = {}) {
  return spawnSync(process.execPath, [TIDE, "admit", ...args, "--db", dbFile], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, ...env },
  });
}

/** A throwaway repo root that DOES carry an archived change, named exactly like
 *  the real one (`archive/YYYY-MM-DD-<id>`) so `findArchivePath` matches it. */
function archivedChangeFixture(changeId) {
  const root = mkdtempSync(path.join(tmpdir(), "tide-admit-root-"));
  tmpDirs.push(root);
  const archived = path.join(root, "openspec", "changes", "archive", `2026-12-11-${changeId}`);
  mkdirSync(archived, { recursive: true });
  writeFileSync(path.join(archived, "proposal.md"), `# ${changeId}\n`);
  return root;
}

let tideModule = null;
const tide = async () => (tideModule ??= await import("../scripts/tide.mjs"));

// ── 1. 找波次：最近优先 ────────────────────────────────────────────────────

test("sameAdmissionDetail ignores key order and waveId (PG jsonb read order)", async () => {
  const { sameAdmissionDetail } = await tide();
  const prev = { waveId: "wave-old", ok: false, missing: ["x:gate"], evidence: { implement: [{ taskId: "x", gate: "block" }] } };
  // PG jsonb returns keys in a different order than JS insertion order.
  const next = { evidence: { implement: [{ gate: "block", taskId: "x" }] }, missing: ["x:gate"], ok: false, waveId: "wave-new" };
  assert.equal(sameAdmissionDetail(prev, next), true, "unchanged verdict must collapse even when jsonb reorders keys");
  assert.equal(sameAdmissionDetail(prev, { ...next, ok: true }), false, "a changed verdict still writes a new row");
  assert.equal(sameAdmissionDetail(null, next), false);
});

test("findChangeWave 取含该 change 任务行的最近波次，无行返回 null", async () => {
  const { db } = freshLedger();
  const older = ledger.createWave({ customId: "wave-older" });
  newTask(older.waveId, { taskId: "bl-x--1.0" });
  await sleep(5);
  const newer = ledger.createWave({ customId: "wave-newer" });
  newTask(newer.waveId, { taskId: "bl-x--1.1" });
  await sleep(5);
  const unrelated = ledger.createWave({ customId: "wave-other" });
  newTask(unrelated.waveId, { taskId: "bl-y--1.1", changeId: "other-change" });

  const { findChangeWave } = await tide();
  ledger.configureWaveLedgerDb(db);
  const hit = findChangeWave(ledger, CHANGE);
  assert.equal(hit?.waveId, "wave-newer", "同 change 两波：最近的那波赢");
  assert.ok(hit.tasks.some((t) => t.taskId === "bl-x--1.1"));
  assert.equal(findChangeWave(ledger, "change-with-no-rows"), null, "台账没有的 change 必须是 null，不是空 verdict");
});

// ── 1b. PG N+1：按 change 的索引读代替遍历全部波次 ──────────────────────────
// 2026-12-19 实测：一轮 PG drive 打 21,415 次 SQL，其中 21,404 次是
// `SELECT * FROM task_ledger WHERE wave_id = ?`——findChangeWave /
// collectAcrossWaves 先 listWaves()（21,951 波）再逐波 listTaskLedger。

test("PG N+1：findChangeWave / collectAcrossWaves 走 listTaskLedgerByChange（不再列全部波次）", async () => {
  const { db } = freshLedger();
  const older = ledger.createWave({ customId: "wave-index-a" });
  newTask(older.waveId, { taskId: "bl-x--1.0" });
  newTask(older.waveId, { taskId: "bl-z--1.0", changeId: "change-z" });
  await sleep(5);
  const newer = ledger.createWave({ customId: "wave-index-b" });
  newTask(newer.waveId, { taskId: "bl-x--1.1" });
  await sleep(5);
  ledger.createWave({ customId: "wave-index-empty" });
  ledger.configureWaveLedgerDb(db);

  const calls = { listWaves: 0, listTaskLedger: 0, listTaskLedgerByChange: 0 };
  const spy = {
    ...ledger,
    listWaves: (...a) => { calls.listWaves += 1; return ledger.listWaves(...a); },
    listTaskLedger: (...a) => { calls.listTaskLedger += 1; return ledger.listTaskLedger(...a); },
    listTaskLedgerByChange: (...a) => { calls.listTaskLedgerByChange += 1; return ledger.listTaskLedgerByChange(...a); },
  };
  const { findChangeWave, collectAcrossWaves } = await tide();

  const hit = findChangeWave(spy, CHANGE);
  assert.equal(hit?.waveId, "wave-index-b", "最近波次仍是赢家");
  assert.ok(hit.tasks.some((t) => t.taskId === "bl-x--1.1"));
  assert.equal(calls.listWaves, 0, "走索引读后不得再 listWaves 全表");
  assert.equal(calls.listTaskLedgerByChange, 1, "findChangeWave 只查一次 change 行");

  const all = collectAcrossWaves(spy, CHANGE);
  assert.equal(all?.waveId, "wave-index-b");
  assert.equal(all?.waveCount, 2, "跨两波聚合");
  assert.deepEqual(all.tasks.map((t) => t.taskId).sort(), ["bl-x--1.0", "bl-x--1.1"]);
  assert.ok(all.tasks.every((t) => t.changeId === CHANGE), "不得把别的 change 的行卷进来");
  assert.equal(calls.listWaves, 0, "collectAcrossWaves 也不再逐波扫全表");
  assert.equal(calls.listTaskLedgerByChange, 2);
});

test("listTaskLedgerByChange：跨波只返回该 change、created_at DESC（先见即最新）", async () => {
  const { db } = freshLedger();
  const older = ledger.createWave({ customId: "wave-idx-a" });
  newTask(older.waveId, { taskId: "bl-x--1.0" });
  await sleep(5);
  const newer = ledger.createWave({ customId: "wave-idx-b" });
  newTask(newer.waveId, { taskId: "bl-x--1.1" });
  newTask(newer.waveId, { taskId: "bl-other--1.1", changeId: "change-other" });
  ledger.configureWaveLedgerDb(db);

  const rows = ledger.listTaskLedgerByChange(CHANGE);
  assert.deepEqual(rows.map((r) => r.taskId), ["bl-x--1.1", "bl-x--1.0"], "新→旧，且不含别的 change");
  assert.equal(rows[0].changeId, CHANGE);
  assert.equal(rows[0].waveId, "wave-idx-b");
  assert.deepEqual(ledger.listTaskLedgerByChange("change-with-no-rows"), [], "没有行 = 空数组（不是 throw）");
});

test("回退路：没有 listTaskLedgerByChange 的旧 ledger 对象仍逐波可读", async () => {
  const { db } = freshLedger();
  const older = ledger.createWave({ customId: "wave-fb-a" });
  newTask(older.waveId, { taskId: "bl-x--1.0" });
  await sleep(5);
  const newer = ledger.createWave({ customId: "wave-fb-b" });
  newTask(newer.waveId, { taskId: "bl-x--1.1" });
  ledger.configureWaveLedgerDb(db);

  const legacy = {
    listWaves: ledger.listWaves,
    listTaskLedger: ledger.listTaskLedger,
    isMergeAdmissionCard: ledger.isMergeAdmissionCard,
  };
  const { findChangeWave, collectAcrossWaves } = await tide();
  const hit = findChangeWave(legacy, CHANGE);
  assert.equal(hit?.waveId, "wave-fb-b");
  const all = collectAcrossWaves(legacy, CHANGE);
  assert.equal(all?.waveCount, 2);
  assert.deepEqual(all.tasks.map((t) => t.taskId).sort(), ["bl-x--1.0", "bl-x--1.1"]);
});

// ── 2. 三证据齐：exit 0，--json 契约形状 ───────────────────────────────────

test("三证据齐 → exit 0，--json 输出 {ok,changeId,missing,evidence,envGatedPending,verifySource,nextActions}", () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-admit-ok" });
  doneImplement(w.waveId, "bl-x--1.1");
  reviewVerdict(w.waveId, "bl-x--2.1", "pass");
  verifyPass(w.waveId, "bl-x--3.1");

  // The archived fact is judged against an OWNED fixture, not this repo: the
  // public snapshot prunes openspec/changes/ (see runAdmit's note), so leaning
  // on this repo's archive is green locally and red on CI's only tree.
  const r = runAdmit(["--change", CHANGE, "--json"], db, {
    TIDE_OPENSPEC_LOCAL_ROOT: archivedChangeFixture(CHANGE),
  });
  assert.equal(r.status, 0, `exit 应为 0，实得 ${r.status}；stderr=${r.stderr}`);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(
    Object.keys(out).sort(),
    ["archived", "changeId", "envGatedPending", "evidence", "missing", "nextActions", "ok", "verifySource"],
    "--json 的键集就是 spec 承诺的八个（1.2 verifySource / 5.2 nextActions / tide-archived-change-readibility archived）",
  );
  assert.equal(out.ok, true);
  assert.equal(out.changeId, CHANGE);
  // CHANGE is archived in the fixture: the verdict still runs (evidence stays
  // auditable) and `archived` names the landing spot alongside it.
  assert.ok(out.archived && out.archived.path.includes(CHANGE), `archived 应指向归档落点，实得 ${JSON.stringify(out.archived)}`);
  assert.deepEqual(out.missing, []);
  assert.deepEqual(out.envGatedPending, []);
  // 有 verify 行 → 来源就是那一行，回退通道不参与（design 决策 3）
  assert.equal(out.verifySource, "verify-row");
  // 三证据齐 → 没有「已登记未派发」的占位卡可推荐
  assert.deepEqual(out.nextActions, []);
  assert.deepEqual(out.evidence.implement.map((e) => [e.taskId, e.status, e.gate]), [["bl-x--1.1", "done", "pass"]]);
  assert.deepEqual(out.evidence.review.map((e) => [e.taskId, e.verdict]), [["bl-x--2.1", "pass"]]);
  assert.deepEqual(out.evidence.verify.map((e) => [e.taskId, e.verdict]), [["bl-x--3.1", "pass"]]);
});

test("人话模式 exit 0，三段证据逐行列出 taskId 与 verdict", () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-admit-human" });
  doneImplement(w.waveId, "bl-x--1.1");
  reviewVerdict(w.waveId, "bl-x--2.1", "pass");
  verifyPass(w.waveId, "bl-x--3.1");

  const r = runAdmit(["--change", CHANGE], db);
  assert.equal(r.status, 0, `exit 应为 0，实得 ${r.status}；stderr=${r.stderr}`);
  assert.match(r.stdout, /可合/);
  assert.match(r.stdout, /implement\s+bl-x--1\.1\s+status=done gate=pass/);
  assert.match(r.stdout, /review\s+bl-x--2\.1\s+verdict=pass/);
  assert.match(r.stdout, /verify\s+bl-x--3\.1\s+verdict=pass/);
  assert.match(r.stdout, /缺失: （无）/);
});

// ── 3. 缺段：exit 1 且缺段被点名（JSON 与人话同一段） ──────────────────────

test("review 未 pass、verify 无任务行 → exit 1，missing 点名 <taskId>:review 与 verify", () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-admit-missing" });
  doneImplement(w.waveId, "bl-x--1.1");
  reviewVerdict(w.waveId, "bl-x--2.1", "block");

  const r = runAdmit(["--change", CHANGE, "--json"], db);
  assert.equal(r.status, 1, `不可合必须 exit 1，实得 ${r.status}；stderr=${r.stderr}`);
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, false);
  assert.deepEqual(out.missing.sort(), ["bl-x--2.1:review", "verify"]);
  // 人话模式同样点名（spec: 人话输出同段）
  const human = runAdmit(["--change", CHANGE], db);
  assert.equal(human.status, 1);
  assert.match(human.stdout, /不可合/);
  assert.match(human.stdout, /bl-x--2\.1:review/);
  assert.match(human.stdout, /缺失: .*verify/);
  assert.match(human.stdout, /tide admit --change expose-tide-merge-admission/);
});

test("implement 未到 done → missing 点名 <taskId>:gate", () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-admit-gate" });
  newTask(w.waveId, { taskId: "bl-x--1.1", kind: "implement" });
  toReady("bl-x--1.1"); // ready，不是 done；evidenceRef 里没有 pass
  reviewVerdict(w.waveId, "bl-x--2.1", "pass");
  verifyPass(w.waveId, "bl-x--3.1");

  const r = runAdmit(["--change", CHANGE, "--json"], db);
  assert.equal(r.status, 1, `实得 ${r.status}；stderr=${r.stderr}`);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.missing, ["bl-x--1.1:gate"]);
  assert.equal(out.evidence.implement[0].status, "ready");
  assert.equal(out.evidence.implement[0].gate, null);
});

// ── 4. 环境尾巴：verify=env_gated_pending 照合，尾巴进 envGatedPending ─────

test("verify gate=env_gated_pending → exit 0，envGatedPending 列出尾巴", () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-admit-env" });
  doneImplement(w.waveId, "bl-x--1.1");
  reviewVerdict(w.waveId, "bl-x--2.1", "pass");
  verifyEnvGated(w.waveId, "bl-x--3.1", ["device-tail-1", "device-tail-2"]);

  const r = runAdmit(["--change", CHANGE, "--json"], db);
  assert.equal(r.status, 0, `看设备尾巴也算 codeable 层可合，实得 ${r.status}；stderr=${r.stderr}`);
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, true);
  assert.deepEqual(out.envGatedPending.sort(), ["device-tail-1", "device-tail-2"]);
  assert.equal(out.evidence.verify[0].envGatedPending, true);
});

// ── 5. 判定留痕：一条 task.merge_admission，含 missing 与 evidence ─────────

test("判定留痕：写一条 task.merge_admission（missing + evidence 都在 detail 里）", () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-admit-event" });
  doneImplement(w.waveId, "bl-x--1.1");
  reviewVerdict(w.waveId, "bl-x--2.1", "block"); // 缺 review pass → 事件要留 missing
  verifyPass(w.waveId, "bl-x--3.1");

  const r = runAdmit(["--change", CHANGE, "--json"], db);
  assert.equal(r.status, 1, `实得 ${r.status}；stderr=${r.stderr}`);

  const events = ledger.listTaskEvents("bl-x--1.1").filter((e) => e.kind === "task.merge_admission");
  assert.equal(events.length, 1, "一次求值写一条，不重复留痕");
  const detail = events[0].detail;
  assert.equal(detail.changeId, CHANGE);
  assert.equal(detail.ok, false);
  assert.deepEqual(detail.missing, ["bl-x--2.1:review"]);
  assert.deepEqual(detail.evidence.implement.map((e) => e.taskId), ["bl-x--1.1"]);
  assert.deepEqual(detail.evidence.review.map((e) => e.taskId), ["bl-x--2.1"]);
});

// ── 6. 用法错误 / 无任务行：exit 2 ────────────────────────────────────────

test("change 在台账里没有任何任务行 → exit 2", () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-admit-empty" });
  newTask(w.waveId, { taskId: "bl-y--1.1", changeId: "other-change" });

  // A change with no rows AND no archive dir must be a usage error (exit 2).
  // Deliberately not CHANGE: that name is archived in this repo, and an archived
  // change with no rows is honestly 「已归档」 (exit 0), not a usage error.
  const r = runAdmit(["--change", "no-such-change-anywhere-20261219"], db);
  assert.equal(r.status, 2, `无任务行是用法之外的「无从判定」，按 spec exit 2，实得 ${r.status}`);
  assert.match(r.stderr, /没有任何任务行/);
});

test("已归档且无任务行 → exit 0 报已归档（不是用法错误）", () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-admit-archived-empty" });
  newTask(w.waveId, { taskId: "bl-z--1.1", changeId: "other-change" });

  // CHANGE is archived in the OWNED fixture; with no rows the only honest
  // answer is the archive fact, and that is not a usage error.
  const r = runAdmit(["--change", CHANGE, "--json"], db, {
    TIDE_OPENSPEC_LOCAL_ROOT: archivedChangeFixture(CHANGE),
  });
  assert.equal(r.status, 0, `已归档应 exit 0，实得 ${r.status}；stderr=${r.stderr}`);
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, true);
  assert.ok(out.archived && typeof out.archived.path === "string" && out.archived.path.includes(CHANGE));
  assert.deepEqual(out.missing, []);
});

test("缺 --change → exit 2，stderr 给用法", () => {
  const { db } = freshLedger();
  const r = runAdmit([], db);
  assert.equal(r.status, 2, `实得 ${r.status}`);
  assert.match(r.stderr, /--change <change-id>/);
});

// ── 7. merge-admission-compliance 探针：真 git 轨迹 + 真台账 ─────────────
//
// merge-steward-lane 4.2. 判据是「done 的实现卡已合入 HEAD 祖先链，却没有
// detail.ok=true 的 task.merge_admission」。这里用真 git 造两条轨迹：分支已删
// 但留了命名它的 merge commit（可判「已合入」），与分支不存在且无轨迹（block）。
// 绿不是目标——负例必须先红，补一条 ok 事件后才转绿。

const GIT_ID = ["-c", "user.email=t@t", "-c", "user.name=t"];

/** A real repo: base on main, a worker branch merged with --no-ff, branch deleted. */
function mergedRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), "tide-merge-repo-"));
  tmpDirs.push(dir);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  writeFileSync(path.join(dir, "a.txt"), "a\n");
  execFileSync("git", ["-C", dir, "add", "a.txt"]);
  execFileSync("git", ["-C", dir, ...GIT_ID, "commit", "-q", "-m", "base"]);
  execFileSync("git", ["-C", dir, "checkout", "-q", "-b", "tide/demo"]);
  writeFileSync(path.join(dir, "b.txt"), "b\n");
  execFileSync("git", ["-C", dir, "add", "b.txt"]);
  execFileSync("git", ["-C", dir, ...GIT_ID, "commit", "-q", "-m", "worker delivery"]);
  execFileSync("git", ["-C", dir, "checkout", "-q", "main"]);
  execFileSync("git", ["-C", dir, ...GIT_ID, "merge", "-q", "--no-ff", "-m", "Merge branch 'tide/demo' into main", "tide/demo"]);
  // The real cards' branches were deleted after the merge: the probe must fall
  // back to the merge commit's subject, not declare "cannot judge".
  execFileSync("git", ["-C", dir, "branch", "-D", "tide/demo"]);
  return dir;
}

/** A done implement card pointing at a repo/branch (the probe reads the card). */
function doneImplementOn(waveId, taskId, { repo, branch }) {
  ledger.createTask({
    taskId,
    waveId,
    changeId: CHANGE,
    kind: "implement",
    repo,
    baseSha: "deadbeef",
    branch,
    fileWhitelist: ["a.txt"],
    acceptance: [{ id: "a1", kind: "command-succeeds" }],
    deliverable: "required",
    card: { title: CHANGE, source: { tide: { changeId: CHANGE, repo, branch } } },
  });
  toReady(taskId);
  const done = ledger.completeTask(taskId, { gate: passingGate() });
  assert.equal(done.ok, true, `completeTask(${taskId}): ${done.code ?? done.error ?? ""}`);
}

function runProbe(args, dbFile) {
  return spawnSync(process.execPath, [PROBE, ...args, "--db", dbFile], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 60_000,
  });
}

test("探针负例：已合入的 done 卡没有 ok merge_admission → fail 点名；补事件后 pass", () => {
  const { db } = freshLedger();
  const repo = mergedRepo();
  const w = ledger.createWave({ customId: "wave-probe-merge" });
  doneImplementOn(w.waveId, "bl-x--merge", { repo, branch: "tide/demo" });

  const red = runProbe(["--since", "2020-01-01", "--repo", repo], db);
  assert.equal(red.status, 1, `负例必须 exit 1，实得 ${red.status}\nstdout=${red.stdout}\nstderr=${red.stderr}`);
  assert.match(red.stdout, /fail/);
  assert.match(red.stdout, /bl-x--merge/, "fail 必须点名哪张卡");

  // The fix is a recorded verdict — the gate's own or an override WITH a reason.
  ledger.recordTaskEvent("bl-x--merge", "task.merge_admission", {
    detail: { changeId: CHANGE, ok: true, coordinatorOverride: true, overrideReason: "夹具：历史合入补记" },
  });
  const green = runProbe(["--since", "2020-01-01", "--repo", repo], db);
  assert.equal(green.status, 0, `补记后必须 exit 0，实得 ${green.status}\nstdout=${green.stdout}\nstderr=${green.stderr}`);
  assert.match(green.stdout, /pass/);
});

test("探针三态：判不出的卡 → block（exit 2）；无卡可判 → block", () => {
  const { db } = freshLedger();
  const repo = mergedRepo();
  const w = ledger.createWave({ customId: "wave-probe-block" });
  doneImplementOn(w.waveId, "bl-x--merge", { repo, branch: "tide/demo" });
  ledger.recordTaskEvent("bl-x--merge", "task.merge_admission", {
    detail: { changeId: CHANGE, ok: true, overrideReason: "夹具：已判定的那张" },
  });
  // Branch deleted, no merge commit naming it → cannot tell merged from never.
  doneImplementOn(w.waveId, "bl-x--lost", { repo, branch: "tide/lost" });

  const block = runProbe(["--since", "2020-01-01", "--repo", repo], db);
  assert.equal(block.status, 2, `判不出必须 exit 2，实得 ${block.status}\nstdout=${block.stdout}\nstderr=${block.stderr}`);
  assert.match(block.stdout, /block/);
  assert.match(block.stdout, /bl-x--lost/, "block 要点名判不出的卡");

  const empty = runProbe(["--since", "2999-01-01", "--repo", repo], db);
  assert.equal(empty.status, 2, `无卡可判也是 block，实得 ${empty.status}`);
  assert.match(empty.stdout, /判不出不是通过/);
});

// ── 5.2 占位卡未派发：missing 带下一动作（两态） ─────────────────────────────
//
// merge-steward-lane 5.1 让 legacy change 也有了 review/verify 行；但只要没人
// 派发，`missing` 就只是「真」而不「可执行」。两态：占位卡登记了没人捡 →
// 给出派发命令 + 落账命令；三证据齐（或没有占位卡）→ 不给动作。
test("5.2 占位卡已登记未派发 → nextActions 给出派发与落账命令，missing 仍逐段点名", () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-placeholder" });
  doneImplement(w.waveId, "bl-x--1.1");
  // 占位卡由 planning 建出来就是 queued：needs 未满足前 offerTask 不会放行。
  const review = newTask(w.waveId, { taskId: "bl-x--1.1--review", kind: "review" });
  const verify = newTask(w.waveId, { taskId: "bl-x--1.1--verify", kind: "verify" });
  assert.equal(review.status, "queued");
  assert.equal(verify.status, "queued");

  const r = runAdmit(["--change", CHANGE, "--json"], db);
  assert.equal(r.status, 1, `缺 review/verify 必须 exit 1，实得 ${r.status}；stderr=${r.stderr}`);
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, false);
  assert.deepEqual(out.missing.sort(), ["bl-x--1.1--review:review", "bl-x--1.1--verify:verify"], "missing 逐段点名（形状不变）");
  assert.deepEqual(
    out.nextActions.map((a) => [a.stage, a.taskId, a.role, a.status]).sort(),
    [["review", "bl-x--1.1--review", "tide-reviewer", "queued"], ["verify", "bl-x--1.1--verify", "tide-verifier", "queued"]].sort(),
  );
  const reviewAction = out.nextActions.find((a) => a.stage === "review");
  assert.equal(reviewAction.action, `tide dispatch --changes ${CHANGE} --role reviewer`);
  assert.match(reviewAction.filing, /tide review-state bl-x--1\.1--review --verdict pass\|fail/);
  const verifyAction = out.nextActions.find((a) => a.stage === "verify");
  assert.equal(verifyAction.action, `tide dispatch --changes ${CHANGE} --role verifier`);
  assert.match(verifyAction.filing, /tide-regate\.mjs bl-x--1\.1--verify --role verifier/);

  // 人话面同样给下一动作（不是只有 --json 看得到）
  const human = runAdmit(["--change", CHANGE], db);
  assert.equal(human.status, 1);
  assert.match(human.stdout, /下一动作: review 占位卡 bl-x--1\.1--review 已登记未派发/);
  assert.match(human.stdout, /派发: tide dispatch --changes expose-tide-merge-admission --role reviewer/);
  assert.match(human.stdout, /落账: tide review-state bl-x--1\.1--review/);
});

test("5.2 没有占位卡（历史 change）→ 不给动作；占位卡已 settles 也不给", () => {
  const { db } = freshLedger();
  const w = ledger.createWave({ customId: "wave-no-placeholder" });
  doneImplement(w.waveId, "bl-x--1.1");
  // 老形态：根本没有 review/verify 行 → missing 是裸段，没有可派发的行
  const r = runAdmit(["--change", CHANGE, "--json"], db);
  assert.equal(r.status, 1);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.missing.sort(), ["review", "verify"]);
  assert.deepEqual(out.nextActions, [], "没有占位卡就不该编一个派发动作出来");

  // 第二态：占位卡真的被派过（ready）但没留下 verdict → 欠的是结论，不是派发
  const w2 = ledger.createWave({ customId: "wave-placeholder-dispatched" });
  doneImplement(w2.waveId, "bl-y--1.1");
  newTask(w2.waveId, { taskId: "bl-y--1.1--review", kind: "review" });
  toReady("bl-y--1.1--review");
  const r2 = runAdmit(["--change", CHANGE, "--json"], db);
  assert.equal(r2.status, 1);
  const out2 = JSON.parse(r2.stdout);
  assert.ok(out2.missing.includes("bl-y--1.1--review:review"), JSON.stringify(out2.missing));
  assert.deepEqual(out2.nextActions, [], "ready 的卡不再提示派发（欠的是 verdict，不是派发）");
});
