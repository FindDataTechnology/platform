// tide-blocked-conclusion-flows-back 1.1 — single-file red/green probe.
// Run: node --test scripts/test-tide-blocked-verdict.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

const {
  blockedVerdictOf,
  conclusionSummaryOf,
  isBlockedVerdict,
  repeatedBlockedVerdict,
  trailingBlockedVerdictEvents,
  BLOCKED_VERDICT_EVENT,
  REPEAT_BLOCKED_VERDICT,
} = await import("../lib/blocked-verdict.js");
const {
  appendPreviousRoundConclusion,
  previousRoundConclusionLines,
  previousRoundConclusionOf,
  reclaimAndRegister,
} = await import("./tide-run-backlog.mjs");
const {
  claimTask,
  configureWaveLedgerDb,
  createTask,
  createWave,
  getTask,
  listTaskEvents,
  offerTask,
  settleTask,
  startTask,
} = await import("../lib/wave-ledger.js");

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-blocked-verdict-"));
  configureWaveLedgerDb(path.join(dir, "fleets.db"), { explicit: true });
  return dir;
}

function newTask() {
  const wave = createWave({ capacity: 3, wipMultiplier: 2, customId: `wave-${Date.now()}-${Math.random().toString(16).slice(2)}` });
  const task = createTask({
    taskId: `task-${Math.random().toString(16).slice(2)}`,
    waveId: wave.waveId,
    changeId: "tide-blocked-conclusion-flows-back",
    repo: REPO_ROOT,
    baseSha: "2634ecc89be3d56077aa6f0385ed8ecbd5fec25a",
    branch: "drive/blocked-conclusion-flows-back",
    fileWhitelist: ["lib/blocked-verdict.js"],
    acceptance: ["node --test scripts/test-tide-blocked-verdict.mjs"],
    card: { schema: "run-card/1" },
  });
  offerTask(task.taskId);
  return task;
}

function runSettle(taskId, evidenceRef) {
  const claimed = claimTask(taskId, { agent: "w1" });
  assert.equal(claimed.ok, true, `claim failed: ${claimed.error ?? ""}`);
  startTask(taskId, { agent: "w1" });
  const priorVerdicts = listTaskEvents(taskId).filter((event) => event.kind === BLOCKED_VERDICT_EVENT);
  const settled = settleTask(taskId, { agent: "w1", reason: "ok", evidenceRef });
  return { settled, priorVerdicts };
}

test("blocked 判据：真实 BLOCKED/STOP 形态判真，普通汇报判假", () => {
  assert.equal(isBlockedVerdict("**BLOCKED(pre_existing_dirt)** — 流程卡住"), true);
  assert.equal(isBlockedVerdict("  STOP(conflict): 解冲突后重跑"), true);
  assert.equal(isBlockedVerdict("先说明\nSTOP(no-admit): 没有准入"), true);
  assert.equal(isBlockedVerdict("BLOCKED(): 空标签也算结论"), true);
  assert.equal(isBlockedVerdict("已完成 / DONE: all checks pass"), false);
  assert.equal(isBlockedVerdict("报告里提到 STOP( 但不是行首"), false);
  assert.equal(isBlockedVerdict(null), false);
  assert.deepEqual(blockedVerdictOf("**BLOCKED(x)** — 原因"), {
    conclusion: "**BLOCKED(x)** — 原因",
    text: "**BLOCKED(x)** — 原因",
  });
  assert.equal(conclusionSummaryOf("a  b\n c"), "a b c");
  assert.equal(conclusionSummaryOf("x".repeat(500)).length, 200);
});

test("同结论连续两次判真；中间普通结论打断 streak", () => {
  const verdict = (conclusion) => ({ kind: BLOCKED_VERDICT_EVENT, detail: { conclusion } });
  assert.equal(repeatedBlockedVerdict([verdict("A"), verdict("A")], "A"), true);
  assert.equal(repeatedBlockedVerdict([verdict("A")], "A"), false);
  assert.equal(repeatedBlockedVerdict([verdict("A"), verdict("B")], "B"), false);
  assert.equal(repeatedBlockedVerdict([verdict("A"), verdict("A")], "B"), false);
  assert.equal(repeatedBlockedVerdict([verdict("A"), { kind: "task.blocked_verdict_reset" }, verdict("A")], "A"), false);
  assert.deepEqual(trailingBlockedVerdictEvents([verdict("A"), verdict("B")]), [
    { conclusion: "B", attempt: null, at: null },
  ]);
});

test("真实台账：第一次 BLOCKED 留事件且仍 ready，第二次同结论置 blocked", () => {
  const dir = freshDb();
  try {
    const task = newTask();
    const evidenceRef = { text: "**BLOCKED(pre_existing_dirt)** — 工作树脏，未执行合并" };
    const { settled: first } = runSettle(task.taskId, evidenceRef);
    assert.equal(first.ok, true);
    assert.equal(first.task.status, "ready", "第一次同结论仍留 ready");
    let events = listTaskEvents(task.taskId);
    const firstVerdict = events.filter((event) => event.kind === BLOCKED_VERDICT_EVENT);
    assert.equal(firstVerdict.length, 1);
    assert.equal(firstVerdict[0].detail.conclusion, evidenceRef.text);
    assert.equal(firstVerdict[0].detail.attempt, 1);

    offerTask(task.taskId);
    const { settled: second } = runSettle(task.taskId, evidenceRef);
    assert.equal(second.ok, true);
    assert.equal(second.task.status, "blocked", "同结论第二次必须停手");
    events = listTaskEvents(task.taskId);
    const lastTransition = [...events].reverse().find((event) => event.kind === "task.transition");
    assert.equal(lastTransition.detail.to, "blocked");
    assert.equal(lastTransition.detail.blocked_by, REPEAT_BLOCKED_VERDICT);
    const lastSettled = [...events].reverse().find((event) => event.kind === "task.settled");
    assert.equal(lastSettled.detail.target, "blocked");
    assert.equal(getTask(task.taskId).status, "blocked");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("真实台账：普通 ok 不写 blocked_verdict；不同结论不累计", () => {
  const dir = freshDb();
  try {
    const task = newTask();
    const { settled: first } = runSettle(task.taskId, { text: "已完成 / DONE: all checks pass" });
    assert.equal(first.task.status, "ready");
    assert.equal(listTaskEvents(task.taskId).some((e) => e.kind === BLOCKED_VERDICT_EVENT), false);

    offerTask(task.taskId);
    const { settled: second } = runSettle(task.taskId, { text: "STOP(no-admit): 未过准入" });
    assert.equal(second.task.status, "ready");
    offerTask(task.taskId);
    const { settled: third } = runSettle(task.taskId, { text: "STOP(conflict): 解冲突" });
    assert.equal(third.task.status, "ready", "不同结论不累计");
    assert.equal(listTaskEvents(task.taskId).filter((e) => e.kind === BLOCKED_VERDICT_EVENT).length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("重派路径：真实 deleteTask 清事件后再注册，streak 随 reclaim 带走", () => {
  const dir = freshDb();
  try {
    const task = newTask();
    runSettle(task.taskId, { text: "**BLOCKED(pre_existing_dirt)** — 工作树脏" });
    const trail = listTaskEvents(task.taskId).filter((event) => event.kind === BLOCKED_VERDICT_EVENT);
    assert.equal(trail.length, 1);

    const carried = [];
    const out = reclaimAndRegister(
      [{ taskId: task.taskId, change: "tide-blocked-conclusion-flows-back", card: { taskId: task.taskId } }],
      {
        getTask,
        deleteTask: (id) => ({ ok: true, taskId: id }),
        registerTideCard: () => {},
        offerTask: () => ({ ok: true }),
        recordEvent: (id, kind, opts) => carried.push({ id, kind, ...opts }),
        needsSatisfied: () => true,
        treeChangedSinceOf: () => true,
        listTaskEvents,
      },
    );
    assert.deepEqual(out.reclaimed, [task.taskId]);
    assert.equal(carried.length, 1);
    assert.equal(carried[0].detail.conclusion, trail[0].detail.conclusion);
    assert.equal(carried[0].detail.carried, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("prompt 构造：上一轮结论进 prompt，长文本截到 2000 字，空文本不加段", () => {
  const conclusion = "**BLOCKED(pre_existing_dirt)** — 工作树脏，未执行合并";
  const task = { evidenceRef: { text: conclusion } };
  assert.equal(previousRoundConclusionOf(task), conclusion);
  assert.equal(previousRoundConclusionOf({ evidenceRef: { text: "   " } }), "");
  assert.equal(previousRoundConclusionOf({ evidence_ref: { text: "snake" } }), "snake");
  assert.ok(previousRoundConclusionLines(task).some((line) => line.includes("上一轮结论")));

  const prompt = appendPreviousRoundConclusion("Implement the change.", task);
  assert.match(prompt, /上一轮结论（上一次 attempt 结束时的原文，先读它再动手）/);
  assert.ok(prompt.includes(conclusion));

  const long = "x".repeat(5000);
  const truncated = appendPreviousRoundConclusion("base", { evidenceRef: { text: long } });
  assert.ok(truncated.includes("x".repeat(2000)));
  assert.equal(truncated.includes("x".repeat(2001)), false);
  assert.equal(appendPreviousRoundConclusion("base", null), "base");
});
